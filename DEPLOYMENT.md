# Deploying Vegas Paradise to the Internet (GitHub + Supabase + Vercel)

Vegas Paradise supports **Vercel Serverless** (no credit card required on Hobby tier) as well as persistent Node hosts like Render or Railway.

## Option A: Deploy on Vercel (Recommended — No Credit Card Required)

1. Go to **vercel.com** and sign in with your GitHub account.
2. Click **Add New → Project** and import `prankurpaarijat-gif/vegas-paradise`.
3. Under **Environment Variables**, add the 3 keys from your local `.env`:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Click **Deploy** — Vercel serves `public/` via CDN and routes `/api/*` to `api/index.js` automatically using `vercel.json`.

## Option B: Deploy on Render (Free Web Service)

If Render asks for a card on Blueprint, use **New → Web Service** instead of Blueprint and make sure **Free ($0 / month)** is selected as the Instance Type:
- **Start Command:** `node server/index.js`
- **Environment Variables:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
