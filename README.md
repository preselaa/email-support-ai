# Presela Support AI

Reads customer emails, finds the order and membership, and writes the reply. You approve it. Refunds and cancels only happen when you click. Works for more than one store.

| Read this | For |
|---|---|
| [SETUP.md](SETUP.md) | Setting it up, click by click |
| [TODO-JAMES.md](TODO-JAMES.md) | What only the owner can do |
| [HOW-IT-WORKS.md](HOW-IT-WORKS.md) | What it does, in plain words |
| [DECISIONS.md](DECISIONS.md) | What was chosen, and why |

**Look around first:** open the page and click **Look at the demo**. Everything in it is made up.

**This repo is public. Never put a key or a real customer email in it.**

## What is tested, and what is not

The code is tested with made-up emails against fake versions of every service, a real mail protocol on a local server, a real Postgres database, and a real browser at computer and phone size.

**Not tested yet, because it could not be reached while building:**

- A real Supabase project, including login, the schedule, photo storage and live updates there
- Reading an inbox (IMAP) from inside Supabase's edge functions
- Real Yahoo, Gmail or Outlook inboxes
- Reign, live or sandbox
- A real Shopify store
- A real answer from the Claude API
- Real phone alerts

So start with a test inbox and a sandbox key. The list is in [TODO-JAMES.md](TODO-JAMES.md).

## For developers

```
index.html, css/, js/            the dashboard. No build step
vendor/                          bundled libraries (nothing loads from other sites except the font)
supabase/migrations/             001 = first tables, 002 = safe-launch upgrade. Both can be run twice
supabase/functions/_shared/      all the logic, shared by four thin functions
supabase/cron.sql                the every-minute schedule. Its secret lives in the Vault
worker/run.ts                    optional separate mail worker
docs/REIGN-API-NOTES.md          what the app uses of Reign's API
tests/                           unit and flow tests. tests/ui = browser tests
```

```
npm install
npm test             # needs Node 22+. The real-Postgres tests are skipped unless one runs on 127.0.0.1:54329 (or set TEST_PG_URL)
npm run test:ui      # needs Chrome
```

Type check: `deno check index.ts` inside each function folder.

To run it locally, serve the folder on any port and open it. To change the Supabase project, edit `js/config.js` (publishable key only).
