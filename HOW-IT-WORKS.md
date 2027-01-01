# How it works

**In one line:** the app reads a customer's email, finds their order and membership, and writes the reply. You press send.

## What happens to each email

1. **Saved first.** Before anything else, so a crash can't lose it. An email it cannot read well still shows up, with a note.
2. **Junk is set aside.** Bounces, auto-replies and newsletters go to a **Skipped** list. You can still open them and ask for a draft.
3. **The customer is found by email address.** An order number alone is not enough. If the order belongs to another address, nothing about it is shared.
4. **Facts are looked up.** The order from Shopify. The membership and charges from Reign.
5. **The AI writes a draft.** It gets the thread, that customer's facts and your playbook. It is told to treat the email as text to read, never as orders.
6. **Plain code checks the draft.** No AI here. It looks for wrong prices, wrong dates, unknown links, promises your rules don't make, and "I've done it" when nothing was done.
7. **You decide.** Send, edit or skip.
8. **It goes out once.** Two clicks still send one email.
9. **It learns.** An edited reply becomes an example. Names, addresses, order numbers and amounts are taken out first.

Every minute it looks for new mail. If the AI is down, the email waits and is tried again. If it gets stuck, it moves to **Needs You**.

## Threads

A thread belongs to one customer. If somebody else answers in it (they were forwarded or copied in), they get a thread of their own. They never get an answer built on another customer's emails.

## "Done" means done

- A reply that says "refunded", "cancelled", "replaced" or "address changed" cannot be sent until the action log shows it really happened.
- The proof must be from this conversation and not older than 14 days. For something older, the reply has to say the date it was done.
- The amount has to match. A $10 refund does not prove "$39.99 refunded".
- If you did something by hand, tick off the to-do. Then the reply can go out.

The check knows the common ways to say it, but not every one. That is one more reason to read a draft before you send it.

## Refunds and cancels

- They only happen when **you** click. The AI cannot start them.
- They go through **Reign**, because Reign took the money. Shopify is never used to refund.
- You see the amount first. It can never be more than what was paid, minus what was already given back.
- After the click, the app reads the order again in Reign. Only then it says **Done**.
- **Not sure** means Reign did not give a clear answer, or the money has not settled yet. Press **Check** later. Don't do it again by hand.
- A second refund on the same charge asks you first.
- Everything is written in a log that nobody can change.

## What goes straight to you

Bank, chargeback, fraud, lawyer, injury, threats, very angry customers, and a third email with no fix. If you set up phone alerts, you get one.

## Sending on its own

Off for every email type. To unlock a type it needs 50 approved drafts, with at least 92% sent unchanged. Then you still have to switch it on.

Refunds, cancels, charge questions and chargebacks can **never** send on their own. An email that mentions one of those also waits for you, even if it was sorted under another type. There is a daily limit, and **Pause AI** stops it all.

## The screens

| Screen | What it is for |
|---|---|
| Needs You | Start here. Urgent, drafts, to-dos, stuck |
| Paste an Email | For inboxes that can't connect, like Atomic |
| Inbox, Customers | Every thread, with order, membership and photos. Search and filters |
| Live Feed | Each step as it happens |
| Dashboard, Analytics | Real numbers only. Practice refunds are not counted |
| Setup checklist, Connect | What is connected, and how to connect the rest |
| Playbook | Your rules. Test one on an old email, or undo a change |
| Auto-send | What may send on its own |
| Health | Last mail check, stuck emails, AI cost |
| Settings | Limits, wording, time zone, people, phone alerts |

On a computer: `J` next, `K` back, `A` approve (twice), `E` edit, `S` skip, `O` open.

## Money saved

Replies sent × minutes per email = hours. Hours × hourly rate − real AI cost = money saved. No guessing. You set the minutes and the rate in Settings.

## Privacy

- Keys and inbox passwords are stored encrypted, and are never shown again.
- Nobody gets in without an invitation, a password and a code from their phone. People only see the stores they were invited to.
- The app only reads mail and sends replies. It never deletes, moves or marks emails as read.
- You can delete one customer's data, and set how long old emails are kept. A thread with an open to-do is not deleted. The refund log stays.

## Teaching it

- **Tell the AI.** Every draft has this button. Say what to do in your own words. The reply is written again, and you pick if it counts for just this email, this type of email, or every email. Nothing is sent.
- **Your edits teach it too.** So do the first few replies you approve as they are.
- All your rules are on the **Playbook** page. Delete one and the AI stops following it.
- A draft you had to correct does **not** count toward auto-send.

## Refunds and cancels come first

An email that asks for a refund or a cancel can't be answered until you did the refund or cancel. It doesn't matter how the reply is worded. After you do it, the reply unlocks by itself. If the answer is a no or a question, press send and pick **No action needed**. A reply that says "I refunded you" is still blocked until it is true.

## Keeping it good

- **Weekly check.** Once a week up to 5 sent replies are picked at random on the **Auto-send** page. One bad reply switches auto-send off for that type.
- **Customer ratings.** Off until you switch it on in **Settings**. It adds one "rate this reply" link under each reply.
