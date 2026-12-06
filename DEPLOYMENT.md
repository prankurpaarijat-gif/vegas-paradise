# Deploying Vegas Paradise to the Internet (GitHub + Supabase + Render)

Vegas Paradise runs a zero-dependency Node.js server (`node server/index.js`) backed by **Supabase** PostgreSQL & Auth.

## 1. Cloud Database (Supabase)

Your Supabase schema (`supabase/schema.sql`) is already applied to project `nebwdswmuvmnaduztugj` (`https://nebwdswmuvmnaduztugj.supabase.co`).

## 2. Deploy Live on Render (Free Web Service)

Use **New → Web Service** (selecting the **Free ($0 / month)** instance type directly):

1. In Render, click **New → Web Service** and connect `prankurpaarijat-gif/vegas-paradise`.
2. Configure:
   - **Runtime:** `Node`
   - **Build Command:** *(leave empty)*
   - **Start Command:** `node server/index.js`
   - **Instance Type:** `Free` (`$0 / month`)
3. Add the 3 Environment Variables from your local `.env`:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Click **Deploy Web Service**.

*(A `render.yaml` Blueprint and `Procfile` are also included in the repository.)*
