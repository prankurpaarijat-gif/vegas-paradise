-- Vegas Paradise Cloud Database Schema (Supabase / PostgreSQL)
-- Run this in your Supabase SQL Editor before deploying.

create extension if not exists pgcrypto;

-- 1. Player Profiles
create table if not exists public.vp_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  display_name text not null,
  balance bigint not null default 10000 check (balance >= 0),
  vault_balance bigint not null default 0 check (vault_balance >= 0),
  xp bigint not null default 1200 check (xp >= 0),
  total_earned bigint not null default 10000,
  total_wagered bigint not null default 0,
  total_won_from_games bigint not null default 0,
  games_played integer not null default 0,
  biggest_win bigint not null default 0,
  daily_streak integer not null default 0,
  last_daily_claim_at timestamptz,
  redeemed_promos jsonb not null default '[]'::jsonb,
  waitlisted_games jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Point Ledger
create table if not exists public.vp_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.vp_profiles(id) on delete cascade,
  type text not null,
  category text not null,
  amount bigint not null,
  balance_after bigint not null,
  vault_after bigint not null,
  description text not null,
  game_id text,
  created_at timestamptz not null default now()
);

create index if not exists idx_vp_ledger_user_created
  on public.vp_ledger (user_id, created_at desc);

-- 3. Friendships & Requests
create table if not exists public.vp_friendships (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references public.vp_profiles(id) on delete cascade,
  to_user_id uuid not null references public.vp_profiles(id) on delete cascade,
  status text not null check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vp_no_self_friend check (from_user_id <> to_user_id)
);

create unique index if not exists idx_vp_friendship_pair
  on public.vp_friendships (
    least(from_user_id, to_user_id),
    greatest(from_user_id, to_user_id)
  );

create index if not exists idx_vp_friendships_from on public.vp_friendships (from_user_id);
create index if not exists idx_vp_friendships_to on public.vp_friendships (to_user_id);

-- 4. Atomic Point Donation RPC (Friend-to-Friend, service_role only)
create or replace function public.vp_donate_points(
  p_from_user_id uuid,
  p_to_user_id uuid,
  p_amount bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender public.vp_profiles%rowtype;
  v_recipient public.vp_profiles%rowtype;
  v_is_friend boolean;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p_from_user_id = p_to_user_id then
    raise exception 'SELF_DONATION';
  end if;

  select exists(
    select 1 from public.vp_friendships
    where status = 'accepted'
      and ((from_user_id = p_from_user_id and to_user_id = p_to_user_id)
        or (from_user_id = p_to_user_id and to_user_id = p_from_user_id))
  ) into v_is_friend;

  if not v_is_friend then
    raise exception 'NOT_FRIENDS';
  end if;

  -- Lock rows in deterministic UUID order to avoid deadlocks
  if p_from_user_id < p_to_user_id then
    select * into v_sender from public.vp_profiles where id = p_from_user_id for update;
    select * into v_recipient from public.vp_profiles where id = p_to_user_id for update;
  else
    select * into v_recipient from public.vp_profiles where id = p_to_user_id for update;
    select * into v_sender from public.vp_profiles where id = p_from_user_id for update;
  end if;

  if v_sender.id is null or v_recipient.id is null then
    raise exception 'PROFILE_NOT_FOUND';
  end if;
  if v_sender.balance < p_amount then
    raise exception 'INSUFFICIENT_FUNDS';
  end if;

  update public.vp_profiles
    set balance = balance - p_amount, updated_at = now()
    where id = p_from_user_id
    returning * into v_sender;

  update public.vp_profiles
    set balance = balance + p_amount,
        total_earned = total_earned + p_amount,
        updated_at = now()
    where id = p_to_user_id
    returning * into v_recipient;

  insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description)
  values (
    p_from_user_id, 'DONATION_SENT', 'social', -p_amount, v_sender.balance, v_sender.vault_balance,
    format('Donated %s PP to %s (@%s)', p_amount, v_recipient.display_name, v_recipient.username)
  );

  insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description)
  values (
    p_to_user_id, 'DONATION_RECEIVED', 'social', p_amount, v_recipient.balance, v_recipient.vault_balance,
    format('Gift of %s PP from %s (@%s)', p_amount, v_sender.display_name, v_sender.username)
  );

  return jsonb_build_object(
    'amount', p_amount,
    'sender_balance', v_sender.balance,
    'recipient_balance', v_recipient.balance
  );
end;
$$;

revoke all on function public.vp_donate_points(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.vp_donate_points(uuid, uuid, bigint) to service_role;

-- 5. Enable Row Level Security (Server uses service_role key; policies protect direct client reads)
alter table public.vp_profiles enable row level security;
alter table public.vp_ledger enable row level security;
alter table public.vp_friendships enable row level security;

drop policy if exists "Public leaderboard read" on public.vp_profiles;
create policy "Public leaderboard read" on public.vp_profiles
  for select
  to authenticated, anon
  using (true);

drop policy if exists "Own ledger read" on public.vp_ledger;
create policy "Own ledger read" on public.vp_ledger
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Own friendships read" on public.vp_friendships;
create policy "Own friendships read" on public.vp_friendships
  for select
  to authenticated
  using ((select auth.uid()) = from_user_id or (select auth.uid()) = to_user_id);

-- 6. Active Serverless Game Rounds (service_role only; keeps hidden mines/hole cards/crash points private)
create table if not exists public.vp_rounds (
  id text primary key,
  user_id uuid not null references public.vp_profiles(id) on delete cascade,
  game_id text not null,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_vp_rounds_user_game on public.vp_rounds (user_id, game_id);
alter table public.vp_rounds enable row level security;
