# Presela Support AI

AI customer service for Presela. The goal is zero support reps: the AI reads every email to support@presela.com, looks up the order, follows your playbook, and replies. Only real problems come to you.

**Current state:** the dashboard is built and runs on demo data. The next phase connects Atomic Mail, the AI model, Shopify, ParcelPanel and Reign.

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
index.html        app shell
css/styles.css    styling
js/data.js        demo data + playbook defaults (replace with Supabase)
js/app.js         views, live feed, charts, actions
```

## Phase 1: connect it (next)

1. **Atomic Mail**: connect support@presela.com through the hosted MCP server (`https://mcp.atomicmail.ai/mcp`) or JMAP with an inbox API key.
2. **Worker**: every minute, fetch new emails → AI categorizes → Shopify + ParcelPanel lookup → reply or draft → write an event row.
3. **Supabase**: tables `emails`, `customers`, `tickets`, `events`, `replies`, `playbook_examples`. Realtime on `events` powers the live feed.
4. **Playbook**: load your first 100 real emails + replies into `playbook_examples`.

Secrets go in `.env` (never commit): `ATOMIC_MAIL_API_KEY`, `ANTHROPIC_API_KEY`, `SHOPIFY_ADMIN_TOKEN`, `PARCELPANEL_API_KEY`, `REIGN_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`.

## Phase 2: zero-rep features

- Instant VIP cancels through Reign (the biggest chargeback preventer)
- Auto refunds under the limit through Shopify
- Chargeback alerts (Ethoca/Verifi) auto-refund before disputes land
- Proactive "your order is delayed" emails before customers ask
- Post-delivery CSAT rating link in every reply
- Facebook/Instagram comment and DM replies with the same playbook
- Phone push/SMS on escalations
- Weekly report: top issues, products to kill, refund rate
