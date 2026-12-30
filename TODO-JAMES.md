# Your to-do list

Only you can do these. The clicks are in [SETUP.md](SETUP.md).

## Before anything else

- [ ] **Find the Supabase login** that has the project starting with `hlhnbdgstbrhlhojadsy`. It is not in the account linked to Claude. Not there any more? Make a new one called `support ai`.
- [ ] **Run the two database files** (step 1). Until then the old test mode may still let strangers read that database.
- [ ] **Merge the new code** into `main` on GitHub, when you are happy with it.

## Set it up

- [ ] Turn off sign-ups, **then** make your login (step 2). In that order.
- [ ] Add the 4 secrets (step 3).
- [ ] Put the server part online (step 4).
- [ ] Start the every-minute check (step 5).
- [ ] Turn on GitHub Pages and log in (step 6).

## Keys. Paste them only into the app

- [ ] **Claude key** from console.anthropic.com, with a low monthly limit.
- [ ] **Shopify** app with `read_orders`, `write_orders`, `read_customers`.
- [ ] **Reign** key with only read, refunds and subscriptions. Ask Reign for a sandbox key too, and to turn on API keys if you don't see Developers.

## Test it for real

None of this could be tested while building. It worked against fake versions only. So please check each one:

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
