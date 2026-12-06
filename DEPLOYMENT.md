# Deploying Vegas Paradise to the Internet (GitHub + Supabase + Vercel)

Vegas Paradise runs on **Vercel Serverless** (Hobby tier — no credit card required) backed by **Supabase** PostgreSQL & Auth.

## 1. Cloud Database (Supabase)

Your Supabase schema (`supabase/schema.sql`) is already applied to project `nebwdswmuvmnaduztugj` (`https://nebwdswmuvmnaduztugj.supabase.co`).

## 2. Deploy Live on Vercel (No Credit Card Required)

1. Go to **vercel.com** and click **Continue with GitHub**.
2. Click **Add New → Project** and import `prankurpaarijat-gif/vegas-paradise`.
3. Open **Environment Variables** and add the 3 keys from your local `.env`:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Click **Deploy** — Vercel serves `public/` via CDN and routes `/api/*` to `api/index.js` automatically via `vercel.json`.
