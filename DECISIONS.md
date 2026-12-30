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
