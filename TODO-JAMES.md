# Your to-do list

Only you can do these. The clicks are in [SETUP.md](SETUP.md).

## Already done for you (Dec 30, 2026)

- [x] The Supabase project **AI Customer Support** was asleep. That was the "NetworkError". It is awake again.
- [x] The database is upgraded. Strangers can't read it any more.
- [x] The server part is online (4 programs) and the every-minute check runs.
- [x] Login fix: after logging in, the app would have said "permission denied for table stores". Fixed before your first login.
- [x] Supabase's security warnings are fixed, except three that are safe to leave (DECISIONS.md says why). No clicks needed.
- [x] The app's secret passwords were made inside the database. You never type them.
- [x] The new app is on `main`, so https://preselaa.github.io/email-support-ai/ shows it.

## Do these now. About 5 minutes

- [ ] In Supabase: **turn off sign-ups, then make your login**, then set the app's address (SETUP.md, step 2). In that order.
- [ ] **Say who the owner is** (SETUP.md, step 3): one line with your login email. Or tell Claude the email and it does that line for you. An email is not a key, so that is fine in chat.
- [ ] **Open the app, log in, scan the code** with your phone (step 6).

## Keys. Paste them only into the app

- [ ] **Claude key** from console.anthropic.com, with a low monthly limit.
- [ ] **Shopify** app with `read_orders`, `write_orders`, `read_customers`.
- [ ] **Reign** key with only read, refunds and subscriptions. Ask Reign for a sandbox key too, and to turn on API keys if you don't see Developers.

## Test it for real

The Supabase side is now tested on your real project. The rest could not be reached while building and only worked against fake versions. So please check each one:

- [ ] A test Gmail with an app password: send 5 pretend emails, approve one, check that it arrives in the same thread.
- [ ] A real AI draft, on that test inbox.
- [ ] A photo sent to the test inbox shows in the thread.
- [ ] One refund and one cancel with the Reign **sandbox** key.
- [ ] One order found in your real Shopify.
- [ ] After a small **live** refund: look in Reign that the money really went back, and look in Shopify. If Shopify does not change by itself, the app reminds you.
- [ ] A phone alert (Settings → Send a test alert).
- [ ] Paste mode with a few real emails. Compare its replies to what you would say.
- [ ] Gmail or Outlook buttons, only if you will use them (steps 7 and 8).

## Decide

- [ ] **How long to keep emails.** Now: for ever. Change it in Settings.
- [ ] **AI limit.** Now: $20 a month for each store.
- [ ] **Your playbook rules.** Read them once. The refund rule says "30-day money back". The tracking rule says "ships within 24 hours, delivery 3–5 business days". Make sure both are true.
