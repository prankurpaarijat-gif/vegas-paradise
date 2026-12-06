# Deploying Vegas Paradise to the Internet (GitHub + Supabase + Render)

Vegas Paradise runs a zero-dependency Node.js backend (authoritative game RNG, point ledger, accounts, leaderboard, friend requests, and point donations) and automatically connects to **Supabase** when cloud environment variables are set.

## 1. Set Up the Cloud Database (Supabase)

1. Create a free project at Supabase.
2. Open **SQL Editor** and run the full contents of [`supabase/schema.sql`](./supabase/schema.sql).
   - Creates `vp_profiles`, `vp_ledger`, `vp_friendships`, Row Level Security policies, and the atomic `vp_donate_points` RPC function.
3. In **Authentication → Providers → Email**, disable email confirmation if you want instant sign-up & play without waiting for a confirmation link.
4. Copy your **Project URL**, **Anon Key**, and **Service Role Key** from **Project Settings → API**.

## 2. Push to GitHub

Install Git (`git-scm.com`) and push this folder to a new GitHub repository:

```powershell
cd C:\Users\prank\.gemini\antigravity\scratch\vegas-paradise
git init
git add .
git commit -m "Initial Vegas Paradise release"
git branch -M main
git remote add origin https://github.com/<your-username>/vegas-paradise.git
git push -u origin main
```

## 3. Deploy Live from GitHub (Render Blueprint)

1. Create a free account on Render and click **New → Blueprint** (or **New → Web Service**).
2. Connect your GitHub repository (`vegas-paradise`) — `render.yaml` is automatically detected.
3. Set the environment variables:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Deploy! Render runs `node server/index.js` and exposes your live public HTTPS URL.
