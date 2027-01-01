# Decisions

What was chosen and why. When something was unclear, the safest option won.

## Different from the first plan

- **Cancel code 999, not 888.** The plan said 888 for a customer cancel. Reign's own API file says 888 is for Reign's own cancellation form, and that apps should send **999** for a cancel the customer asked for. The app sends 999.
- **Login is always on.** You once asked for login built but switched off while testing. The newer plan says login on, and the data is real customer email in a public web app. So there is no "no login" mode any more. To look around without a login, use the demo.
- **iCloud can't be connected.** iCloud only sends through port 587, and Supabase blocks that port. Use Paste mode.
- **ParcelPanel is not connected.** Tracking comes from Shopify. The old app showed ParcelPanel as if it worked. That is gone.

## Money

- **Refunds only through Reign.** Reign takes the payment. A Shopify refund would show "refunded" while the customer gets nothing.
- **"Pending" is not "done".** Reign can accept a refund that has not settled. The app shows "not sure" until the money shows on the order.
- **Try again uses the same one-time key,** and only for 23 hours, because Reign remembers a key for 24. A "not sure" refund can't be dismissed in the first 24 hours.
- **A second refund on one charge needs its own yes.** So a double click can never refund twice.
- **Sandbox refunds don't count** in your numbers. They also stop counting as proof once a live key is in.
- **The wide `write` permission is refused.** A key with it could do much more than this app needs.

## Replies

- **No way around a false "done".** If a reply says something was done and nothing shows it, it can't be sent or copied. Change the wording, do the action, or tick off the to-do.
- **Proof lasts 14 days, in the same conversation.** Otherwise an old refund would let a new "I've refunded you" through. An older one is fine if the reply says the date.
- **Cancelling a membership does not prove an order was cancelled.** There is a separate to-do for that.
- **An unclear send counts as "not sure",** never as "not sent". Sending twice is worse than asking you.

## Email

- **Gmail and Outlook only get "read" and "send".** Not "change". So Google and Microsoft themselves block any delete, move or mark-as-read.
- **One thread, one customer.** A customer who writes from two addresses gets two threads. That is a bit less handy, but nobody ever sees another person's order. You can link an order by hand.
- **No readable sender?** The email is still saved and shown to you. The app does not guess an address.
- **Paste mode asks who sent it** when there is no From: line. An address inside the text proves nothing.
- **Atomic's "for agents" plug is kept but not set up.** It is a different product from your inbox.
- **One inbox, one store.**

## People

- **Owner needs a confirmed email and the second code.** Otherwise anyone who signs up with your address first would own the app.
- **Helpers can send replies, not move money.**

## Other

- **Phone alerts use ntfy.** It is free and needs no account or phone number. Alerts never hold customer details.
- **AI model: `claude-sonnet-5-6`.** Checked against Claude's model list on Dec 30, 2026. Change it with the `AI_MODEL` secret.
- **Mail reading runs inside Supabase.** The separate worker is only a backup, because Supabase could not be tested from here.
- **Old refund records prove nothing.** The old app marked Shopify refunds as done, but no money moved. The new one ignores them.

## Setup and going online (Dec 30, 2026)

- **No secrets to type.** The key that locks saved keys and the worker's password are made by the database itself and kept in Supabase Vault. Typing them by hand was the riskiest step for someone who doesn't code, and the old schedule had the password in plain text. If a function secret with the same name is set, the key from the secret still wins, so moving it can never swap the key that locks saved keys.
- **Owner email and app address live in the database** (`app_config`). The app reads them again every minute.
- **Putting the server online.** Supabase's command line needs a personal access token, and that must never go through a chat. So each of the four functions on Supabase is one line that loads the packaged code (`dist/functions/`) from one fixed commit of this repo. A fixed commit can't change, and Supabase copies the code when it is deployed, so GitHub being down later doesn't matter. A test fails if `dist/functions` doesn't match the source.
- **What was changed on the live Supabase project:** the upgrade files 002 and 003, the extensions `pg_cron` and `pg_net`, the four functions, the every-minute schedule, and the app's address. Nothing was deleted. The old open test mode was closed. No real email, order or membership was touched, and no key was entered.
- **The old project was not gone, it was asleep.** Free Supabase projects pause after about a week without use. The every-minute check should keep it awake. No plan was bought or upgraded.

## Supabase's security and performance checks (Dec 30, 2026)

Every change below was made on the live project one at a time. After each one, a self-test ran as an owner with the code, an owner without it, a stranger and someone not logged in, and the every-minute check had to come back OK. The self-test always ends in an error on purpose, so nothing it makes is kept.

**Fixed** (`supabase/migrations/004_security_fixes.sql`)

- **Logged-in members could not read `stores`.** Not on Supabase's list. The self-test found it. New Supabase projects don't let logged-in people read a new table unless you say so, and 002 forgot this one table. The first login would have failed with "permission denied for table stores". The tests missed it because the test database used the old Supabase defaults. It now uses the new ones, and one test checks every table the page asks for.
- **Fixed search_path** on `claim_jobs`, `action_log_locked`, `seed_store_playbook` and `touch_updated_at`.
- **`is_member` and `mfa_ok` can't be run without logging in.**
- **The `profiles` rule** looks up the login once, not once per row. Same rule, same result.

**Left alone, on purpose**

- **`is_member` and `mfa_ok` can still be run by people who are logged in.** The read rule on 18 tables asks both, so without them nobody sees anything after login. They only answer "are you in this store?" and "did you use your code?" about the person asking.
- **`pg_net` stays in `public`.** Postgres can't move it. The only way is to delete it and make it again. That also deletes its two tables (waiting calls and saved answers), and the every-minute check depends on it. Only its name is registered in `public`: all its parts already live in their own `net` area, which the page can't reach. New projects get it in the right place (`supabase/cron.sql`).
- **`app_config`, `store_credentials` and `store_secrets` have no rules.** That is the lock. Only the server part can read them.
- **`profiles` and `playbook_templates` stay closed after login.** The page never reads them.
- **Performance hints (some links without an index, some indexes not used yet).** The database is empty, so nothing has been used yet and nothing is slow. Look again when there are thousands of emails.

## Teaching, refund lock and checks (Jan 1, 2027)

- **Auto-send needs 92% unchanged** (was 90%), over the last 50 reviewed drafts of that type.
- **The refund lock is plain code, not AI.** It looks at the type of email and at the action log. The old word check stays as a second lock, and "No action needed" can't get past it.
- **For a refund email, a cancel alone also opens the lock.** An order that already shipped may get no refund while the membership is still cancelled.
- **Lessons win over the playbook, never over the hard rules** (no made-up facts, no order details to the wrong person).
- **Only an owner can teach for next time.** Helpers can only steer one email.
- **Ratings are off by default,** because they add a link to emails customers see. The link holds a signed thread number, no email address, and works for 30 days.

## Inbox clarity (Jan 1, 2027)
- "Needs reply" means the customer wrote last and the thread was not skipped. "Replied" means we wrote last.
- After a reply, a person can send more messages. Each one is keyed to the message it follows, so a double click sends once.
- An extra message skips the "refund or cancel first" lock (that was decided on the first reply), but it still cannot claim a refund or cancel that has no proof. It changes no stats and teaches nothing.
- While the page is open and visible, it asks the server to check the inbox every 20 seconds, then redraws only what changed.
- A refresh returns to the same screen and email (kept for that browser tab only).
- Replies sent from the owner's own mail app are read from the Sent folder (read only, IMAP inboxes). They mark the thread answered and become examples, scrubbed of names, addresses and amounts. The first time, up to the last 500 sent emails are read. Only replies to a real customer email count. They do not count toward unlocking auto-send.
- Tapping a Live Feed line opens its email, or the screen that fixes the problem.

- Replies sent from the app did not show in the mail app: the server now adds the missing copy to the Sent folder (never sends anything).
- If Shopify refuses to show orders, drafts are still written without order details. The screen never shows a draft that was written for an earlier email.
- Analytics has Today / Yesterday / 7 days / 30 days / All time. Emails: refunds and cancels done or ticked off in the app. Reign: its dashboard totals (New York days, up to 12 months).
- A read-only Reign key is accepted. With it the app cannot refund or cancel; buttons become to-dos.
- One dropped mail connection no longer raises an alert: only 10 minutes without a working check, or a refused login.
- Orders and memberships are looked up again when a thread is opened, and by themselves for threads that had none.
- The Shopify test also reads an order, so it can't say Connected while orders are blocked.
- A Reign charge counts as paid only with a Shopify order number, a refund or a dispute on it. Others show as planned or not gone through, and can't be refunded.
