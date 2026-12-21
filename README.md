# Presela Support AI

AI customer service for Presela. The goal is zero support reps: the AI reads every email to support@presela.com, looks up the order, follows your playbook, and replies. Only real problems come to you.

**Current state:** dashboard + full Supabase backend built. Runs on demo data until you add keys.

## Run it

Open `index.html` in a browser, or turn on GitHub Pages (Settings → Pages → Deploy from branch `main`, root folder).

## Screens

| Screen | What it does |
|---|---|
| Dashboard | KPIs (emails today, AI resolved, drafts, escalated, customers, avg response), automated vs manual chart, categories, products causing tickets, money saved |
| Live Feed | Real-time stream: received → categorized → order found → **email sent** / escalated |
| Inbox | Every email with filters, order/tracking/VIP context, AI steps, AI reply |
| Approvals | Drafts to approve/edit/reject. "Send & teach AI" saves your edit as the new example |
| Escalations | Chargeback threats, angry customers, refunds over the limit |
| Customers | Full timeline and lifetime value per customer |
| Analytics | Response time, CSAT, busiest hours, refunds and VIP cancels |
| Playbook | Rule + example reply per category. This is what the AI follows |
| Automations | Auto-send / Draft / Human switch per category |
| Integrations | Atomic Mail, AI, Shopify, ParcelPanel, Reign, Supabase, alerts |
| Settings | Auto-refund limit, escalation phone, signature, tone |

## Structure

```
index.html                     app shell (+ hidden login screen)
css/styles.css                 styling
js/config.js                   Supabase URL + anon key, REQUIRE_AUTH switch
js/data.js                     demo data (used when config.js is empty)
js/backend.js                  Supabase data, realtime live feed, actions
js/auth.js                     login / sign up / forgot + reset password
supabase/migrations/001_init.sql   all tables, stats views, security, realtime
supabase/functions/process-inbox   worker: reads email → saves thread → AI draft
supabase/functions/take-action     runs only when you click Send / Skip / Take action
supabase/cron.sql              runs the worker every minute
supabase/dev_open_access.sql   testing without login (turn off later)
```

## Safety rules built in

- Every email type starts on **Draft**. Nothing sends unless you switch a type to Auto.
- Refunds, VIP cancels, replacements, address changes **never run on their own**. Only `take-action` runs them, and only when you click.
- Even on Auto, the AI won't send if confidence is under 80%, the customer is angry, or the type has an action.
- **Pause AI** stops all drafting and sending. Emails still get saved so nothing is lost.

## Set up Supabase (one time)

1. **Database:** SQL Editor → paste `supabase/migrations/001_init.sql` → Run. (It creates your first store, "Presela". If you ran an older version, wipe the project's public tables and run this one.)
2. **Test without login:** also run `supabase/dev_open_access.sql`. (Run `dev_close_access.sql` before real volume.) API keys stay locked even in test mode.
3. **Dashboard:** put your **Project URL** and **anon key** in `js/config.js` (Project Settings → API). The dashboard switches from demo to live data. Never put the service_role key there.
4. **Functions:** install the Supabase CLI, then
   ```
   supabase link --project-ref YOUR-REF
   cp .env.example .env   # set SETUP_TOKEN (any password you pick) and ANTHROPIC_API_KEY
   supabase secrets set --env-file .env
   supabase functions deploy process-inbox --no-verify-jwt
   supabase functions deploy take-action --no-verify-jwt
   supabase functions deploy store-admin --no-verify-jwt
   ```
   (`--no-verify-jwt` is needed because the new publishable keys are not JWTs. The functions check your setup password or login themselves.)
5. **Worker schedule:** edit and run `supabase/cron.sql`. It checks every active store each minute.
6. **Connect the store:** open the dashboard → **Stores & Keys** → enter the setup password → **Set up** next to Email, Shopify and AI. Each one saves and tests right away.
7. **Auth emails (when login is on):** Authentication → URL Configuration → set Site URL to your dashboard URL.

## Where each key comes from

| What | Where to find it | Where it goes |
|---|---|---|
| Supabase URL + anon key | Supabase → Project Settings → API | `js/config.js` |
| Setup password | You make it up | Supabase secret `SETUP_TOKEN` |
| Anthropic API key | console.anthropic.com → API keys | Supabase secret `ANTHROPIC_API_KEY` (shared) or per store |
| Atomic Mail inbox key | dashboard.atomicmail.ai → the inbox → Connect | Stores & Keys → Email |
| Shopify Client ID + Secret | Shopify admin → Settings → Apps → Develop apps → Dev Dashboard → your app → Settings (scopes: read_orders, write_orders, read_customers) | Stores & Keys → Shopify |
| Reign | No public API confirmed yet | optional |

## Add another store

Stores & Keys → **Add store** (name + support email). It gets its own copy of the playbook, its own numbers and live feed, and its own keys. Switch stores from the top of the sidebar. The worker picks it up automatically once its inbox is connected.

## Turn login on later

Run `supabase/dev_close_access.sql`, then set `REQUIRE_AUTH: true` in `js/config.js`. Visit `yoursite/#login` anytime to test the login screen.

## Money saved (real math, no AI)

`support_stats` view: replies sent in 30 days × minutes per email ÷ 60 = hours saved. Hours × rep hourly rate − AI cost = money saved. Change the rate and minutes in Settings.

## Not yet proven against the real services

The Atomic Mail (MCP) and Shopify (client credentials) connections are tested against mock servers only. The **Test** buttons on Stores & Keys show the exact error if a real service answers differently.

## Phase 2: zero-rep features

- Instant VIP cancels through Reign (the biggest chargeback preventer)
- Auto refunds under the limit through Shopify
- Chargeback alerts (Ethoca/Verifi) auto-refund before disputes land
- Proactive "your order is delayed" emails before customers ask
- Post-delivery CSAT rating link in every reply
- Facebook/Instagram comment and DM replies with the same playbook
- Phone push/SMS on escalations
- Weekly report: top issues, products to kill, refund rate
