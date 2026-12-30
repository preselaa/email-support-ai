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
