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
  tier_buff_active boolean not null default false,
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

-- 7. Atomic Single-Call Game Round Settlement (1 round-trip for wager + optional payout + snapshot)
create or replace function public.vp_play_round(
  p_user_id uuid,
  p_game_id text,
  p_wager bigint,
  p_payout bigint,
  p_round_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof public.vp_profiles%rowtype;
  v_xp_gain bigint;
  v_tier_mult numeric;
  v_final_payout bigint;
  v_buff_applied boolean;
  v_bal_after_wager bigint;
  v_bal_final bigint;
  v_suffix text;
  v_buff_note text;
  v_ledger jsonb;
begin
  if p_wager is null or p_wager <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p_payout is null or p_payout < 0 then
    raise exception 'INVALID_PAYOUT';
  end if;

  select * into v_prof from public.vp_profiles where id = p_user_id for update;
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND';
  end if;
  if v_prof.balance < p_wager then
    raise exception 'INSUFFICIENT_FUNDS';
  end if;

  v_tier_mult := case
    when not coalesce(v_prof.tier_buff_active, false) then 1.0
    when v_prof.xp >= 400000 then 3.5
    when v_prof.xp >= 150000 then 2.5
    when v_prof.xp >= 60000 then 2.0
    when v_prof.xp >= 20000 then 1.5
    when v_prof.xp >= 5000 then 1.25
    else 1.0
  end;

  if p_payout > p_wager and v_tier_mult > 1.0 then
    v_final_payout := round(p_payout * v_tier_mult)::bigint;
    v_buff_applied := true;
    v_buff_note := format(' [⚡ %sx Tier Buff]', v_tier_mult);
  else
    v_final_payout := p_payout;
    v_buff_applied := false;
    v_buff_note := '';
  end if;

  v_xp_gain := greatest(1, floor(p_wager * 0.25)::bigint);
  v_bal_after_wager := v_prof.balance - p_wager;
  v_bal_final := v_bal_after_wager + v_final_payout;
  v_suffix := case when p_round_id is not null and p_round_id <> '' then format(' (#%s)', p_round_id) else '' end;

  update public.vp_profiles
    set balance = v_bal_final,
        xp = xp + v_xp_gain,
        total_wagered = total_wagered + p_wager,
        games_played = games_played + 1,
        total_earned = total_earned + v_final_payout,
        total_won_from_games = total_won_from_games + v_final_payout,
        biggest_win = greatest(biggest_win, v_final_payout),
        updated_at = now()
    where id = p_user_id
    returning * into v_prof;

  insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description, game_id)
  values (
    p_user_id, 'GAME_WAGER', 'game', -p_wager, v_bal_after_wager, v_prof.vault_balance,
    format('Wager in %s%s', p_game_id, v_suffix), p_game_id
  );

  if v_final_payout > 0 then
    insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description, game_id)
    values (
      p_user_id, 'GAME_PAYOUT', 'game', v_final_payout, v_bal_final, v_prof.vault_balance,
      format('Payout from %s%s%s', p_game_id, v_suffix, v_buff_note), p_game_id
    );
  end if;

  select coalesce(jsonb_agg(row_to_json(l)), '[]'::jsonb)
  into v_ledger
  from (
    select id, type, category, amount, balance_after, vault_after, description, game_id, created_at
    from public.vp_ledger
    where user_id = p_user_id
    order by created_at desc
    limit 60
  ) l;

  return jsonb_build_object(
    'profile', row_to_json(v_prof),
    'ledger', v_ledger,
    'effective_payout', v_final_payout,
    'tier_multiplier', v_tier_mult,
    'tier_buff_applied', v_buff_applied
  );
end;
$$;

revoke all on function public.vp_play_round(uuid, text, bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.vp_play_round(uuid, text, bigint, bigint, text) to service_role;

-- 8. Atomic Single-Call Multi-Step Round Start (wager + vp_rounds + snapshot)
create or replace function public.vp_start_round(
  p_user_id uuid,
  p_game_id text,
  p_wager bigint,
  p_round_id text,
  p_round_state jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof public.vp_profiles%rowtype;
  v_xp_gain bigint;
  v_bal_after bigint;
  v_suffix text;
  v_ledger jsonb;
begin
  if p_wager is null or p_wager <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p_round_id is null or p_round_id = '' or p_round_state is null then
    raise exception 'INVALID_ROUND';
  end if;

  select * into v_prof from public.vp_profiles where id = p_user_id for update;
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND';
  end if;
  if v_prof.balance < p_wager then
    raise exception 'INSUFFICIENT_FUNDS';
  end if;

  v_xp_gain := greatest(1, floor(p_wager * 0.25)::bigint);
  v_bal_after := v_prof.balance - p_wager;
  v_suffix := format(' (#%s)', p_round_id);

  update public.vp_profiles
    set balance = v_bal_after,
        xp = xp + v_xp_gain,
        total_wagered = total_wagered + p_wager,
        games_played = games_played + 1,
        updated_at = now()
    where id = p_user_id
    returning * into v_prof;

  insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description, game_id)
  values (
    p_user_id, 'GAME_WAGER', 'game', -p_wager, v_bal_after, v_prof.vault_balance,
    format('Wager in %s%s', p_game_id, v_suffix), p_game_id
  );

  insert into public.vp_rounds (id, user_id, game_id, state, updated_at)
  values (p_round_id, p_user_id, p_game_id, p_round_state, now())
  on conflict (id) do update
    set state = excluded.state,
        updated_at = excluded.updated_at;

  select coalesce(jsonb_agg(row_to_json(l)), '[]'::jsonb)
  into v_ledger
  from (
    select id, type, category, amount, balance_after, vault_after, description, game_id, created_at
    from public.vp_ledger
    where user_id = p_user_id
    order by created_at desc
    limit 60
  ) l;

  return jsonb_build_object(
    'profile', row_to_json(v_prof),
    'ledger', v_ledger
  );
end;
$$;

revoke all on function public.vp_start_round(uuid, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.vp_start_round(uuid, text, bigint, text, jsonb) to service_role;

-- 9. Atomic Single-Call Payout Settlement (credits payout + updates vp_rounds + returns profile + ledger)
create or replace function public.vp_settle_payout(
  p_user_id uuid,
  p_game_id text,
  p_payout bigint,
  p_round_id text default null,
  p_round_state jsonb default null,
  p_apply_buff boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof public.vp_profiles%rowtype;
  v_tier_mult numeric;
  v_final_payout bigint;
  v_buff_applied boolean;
  v_bal_final bigint;
  v_suffix text;
  v_buff_note text;
  v_ledger jsonb;
begin
  if p_payout is null or p_payout <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;

  select * into v_prof from public.vp_profiles where id = p_user_id for update;
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  v_tier_mult := case
    when not coalesce(v_prof.tier_buff_active, false) then 1.0
    when v_prof.xp >= 400000 then 3.5
    when v_prof.xp >= 150000 then 2.5
    when v_prof.xp >= 60000 then 2.0
    when v_prof.xp >= 20000 then 1.5
    when v_prof.xp >= 5000 then 1.25
    else 1.0
  end;

  if coalesce(p_apply_buff, true) and v_tier_mult > 1.0 then
    v_final_payout := round(p_payout * v_tier_mult)::bigint;
    v_buff_applied := true;
    v_buff_note := format(' [⚡ %sx Tier Buff]', v_tier_mult);
  else
    v_final_payout := p_payout;
    v_buff_applied := false;
    v_buff_note := '';
  end if;

  v_bal_final := v_prof.balance + v_final_payout;
  v_suffix := case when p_round_id is not null and p_round_id <> '' then format(' (#%s)', p_round_id) else '' end;

  update public.vp_profiles
    set balance = v_bal_final,
        total_earned = total_earned + v_final_payout,
        total_won_from_games = total_won_from_games + v_final_payout,
        biggest_win = greatest(biggest_win, v_final_payout),
        updated_at = now()
    where id = p_user_id
    returning * into v_prof;

  insert into public.vp_ledger (user_id, type, category, amount, balance_after, vault_after, description, game_id)
  values (
    p_user_id, 'GAME_PAYOUT', 'game', v_final_payout, v_bal_final, v_prof.vault_balance,
    format('Payout from %s%s%s', p_game_id, v_suffix, v_buff_note), p_game_id
  );

  if p_round_id is not null and p_round_id <> '' and p_round_state is not null then
    insert into public.vp_rounds (id, user_id, game_id, state, updated_at)
    values (p_round_id, p_user_id, p_game_id, p_round_state, now())
    on conflict (id) do update
      set state = excluded.state,
          updated_at = excluded.updated_at;
  end if;

  select coalesce(jsonb_agg(row_to_json(l)), '[]'::jsonb)
  into v_ledger
  from (
    select id, type, category, amount, balance_after, vault_after, description, game_id, created_at
    from public.vp_ledger
    where user_id = p_user_id
    order by created_at desc
    limit 60
  ) l;

  return jsonb_build_object(
    'profile', row_to_json(v_prof),
    'ledger', v_ledger,
    'effective_payout', v_final_payout,
    'tier_multiplier', v_tier_mult,
    'tier_buff_applied', v_buff_applied
  );
end;
$$;

revoke all on function public.vp_settle_payout(uuid, text, bigint, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.vp_settle_payout(uuid, text, bigint, text, jsonb, boolean) to service_role;

-- 10. 2-Player Friends Multiplayer Rooms (Blackjack & Baccarat)
create table if not exists public.vp_multiplayer_rooms (
  id uuid primary key default gen_random_uuid(),
  host_user_id uuid not null references public.vp_profiles(id) on delete cascade,
  guest_user_id uuid not null references public.vp_profiles(id) on delete cascade,
  game_id text not null check (game_id in ('royal-blackjack', 'golden-baccarat')),
  status text not null default 'pending' check (status in ('pending', 'active', 'ended', 'declined')),
  ended_reason text,
  ended_by uuid references public.vp_profiles(id) on delete set null,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vp_mp_distinct_players check (host_user_id <> guest_user_id)
);

create index if not exists idx_vp_mp_rooms_host_status on public.vp_multiplayer_rooms (host_user_id, status);
create index if not exists idx_vp_mp_rooms_guest_status on public.vp_multiplayer_rooms (guest_user_id, status);
create index if not exists idx_vp_mp_rooms_updated on public.vp_multiplayer_rooms (updated_at desc);
alter table public.vp_multiplayer_rooms enable row level security;

-- 11. Friend Live Spectate Activity Stream
create table if not exists public.vp_spectate_sessions (
  user_id uuid primary key references public.vp_profiles(id) on delete cascade,
  game_id text,
  status text not null default 'idle' check (status in ('idle', 'playing')),
  live_state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_vp_spectate_status on public.vp_spectate_sessions (status, updated_at desc);
alter table public.vp_spectate_sessions enable row level security;
