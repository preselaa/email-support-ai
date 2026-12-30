# Reign API notes

Read from Reign's own API description on Dec 30, 2026: https://docs.reign.com (file: https://docs.reign.com/v1.json, error list: https://docs.reign.com/errors/).
Only what the app uses is listed. If Reign changes something, this page and `supabase/functions/_shared/reign.ts` are the two places to update.

## Basics

| Thing | Value |
|---|---|
| Live address | `https://api.reign.com` (keys start `reign_live_`) |
| Sandbox address | `https://api.reign-sandbox.com` (keys start `reign_test_`, no real money) |
| Login | `Authorization: Bearer <key>` |
| Money | whole cents: `{ "amount": 3999, "currency": "USD" }` |
| Lists | `data` + `nextPageToken`; pass it back as `pageToken` |
| Errors | JSON with a `code`. The app reads `code`, not the text |
| Changes | every POST needs an `Idempotency-Key` (a UUID). Same key within 24 hours = Reign replays the first answer and runs nothing twice |

Key permissions the app needs: **read, refunds, subscriptions**. The app refuses a key that has the wide `write` permission.

## Calls the app makes

| What for | Call |
|---|---|
| Test the key | `GET /v1/me` → name, scopes, mode (live/test) |
| Find the customer | `GET /v1/customers?email=…` (Reign matches "contains", so the app keeps only the exact email) |
| Their memberships | `GET /v1/customers/{customerId}/subscriptions` → id (`sub_…`), status, price, nextBillingAt |
| Their charges | `GET /v1/customers/{customerId}/orders` → total, refundedAmount, voidedAmount, canceledAmount, chargedBack, shopifyOrderNumber, subscriptionId |
| Read one order back | `GET /v1/orders/{orderId}` |
| Refund | `POST /v1/orders/{orderId}/refund` with `{ "amount": {amount, currency}, "reason": "…" }` → `outcome`: refunded, voided or pending; `warnings` may hold `shopify_not_updated` |
| Cancel one membership | `POST /v1/customers/{customerId}/subscriptions/cancel` with `{ "reasonCode": 999, "subscriptionIds": ["sub_…"] }` → `canceled[]`, `notUpdated[]` |

## Things that differ from the first plan

- **Cancel reason code.** The plan said 888 for a customer cancel. Reign's file says 888 is for Reign's own cancellation form and tells API callers to send **999 (Manual)** for a cancel the shopper asked for. The app sends 999.
- **Which memberships get cancelled.** Without `subscriptionIds`, Reign cancels every membership the customer has. The app always sends exactly one id and refuses to call without one.

## When Reign is not sure (OUTCOME_UNKNOWN, timeouts, 5xx)

Reign's advice for refunds: wait at least five minutes before reading the order, and do not refund again just because the total has not moved, because some bank refunds settle late.

What the app does: marks the action **"Not sure"**, never retries by itself, and shows it under Needs You. The **Check** button reads the order (or membership) again. **Try again** reuses the same Idempotency-Key and is only offered inside 23 hours, while Reign still remembers the key.

## Refund answers, and what the app shows

| Reign says | What it means | The app shows |
|---|---|---|
| `refunded` | The money went back | Done, after reading the order again |
| `voided` | A same-day refund. Reign puts it under `voidedAmount`, not `refundedAmount` | Done. The app counts both amounts |
| `pending` | Reign took the refund, but the money has not settled. It can take up to 14 days, and Reign refuses another refund until then | "Not sure", with a note to check later. Not done |
| nothing clear | We cannot know | "Not sure" |

## Finding a customer

`email` is a "contains" search with up to 500 results a page. A short address can match many others, so the app keeps paging until it finds the exact one. If it still cannot be sure after 10 pages, it says so instead of "no customer".

Membership states that still charge: `active`, `paused`, `salvage` (the last charge failed and is being tried again). The app shows no Cancel button for `canceled`, `never_enrolled` or `never_approved`.

## Limits

- Keys with `refunds` but not `write` have daily refund count and amount limits. Over the limit Reign answers `REFUND_CAP_EXCEEDED` (429). The app shows it as "try tomorrow or refund inside Reign".
- `REFUND_PERMISSION_OFF` (403): a Reign admin has to enable refunds for the key.
