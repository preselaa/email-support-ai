# Set up your support app

Do the steps in order. You don't need to code. Where a step says "copy", copy it exactly.

**Two rules**

- Paste keys only into Supabase or into the app. Never into a chat, and never into GitHub. This repo is public.
- Nothing here changes support@presela.com. That inbox stays exactly as it is. You use it with **Paste an Email** (see the end of step 10).

**What you need:** a Supabase account, a GitHub login for this repo, your phone, your Reign login, your Shopify login, and an account at console.anthropic.com.

Buttons move sometimes. Lines marked **(not checked)** come from memory or from the screens themselves, not from a current help page. If a button has a different name, look for the closest one.

---

## Already done for Presela (Dec 30, 2026)

For the Presela project (`hlhnbdgstbrhlhojadsy`), Claude already did **steps 1, 4 and 5** and half of step 3, through the Supabase connection. So for Presela you only do:

1. **Step 2** (turn off sign-ups, make your login, set the app's address).
2. **Step 3**, the one line with your email.
3. **Step 6** (open the app and scan the code).
4. Then steps 9 and 10.

Setting up a brand-new Supabase project instead? Do every step.

---

## Step 1. Supabase: the project and the database

1. Log in at supabase.com. Open the project whose address starts with `hlhnbdgstbrhlhojadsy`. It is named **AI Customer Support**.
   - Starting fresh? Click **New project** and name it `support ai`. Then read "New project" at the bottom of this page.
2. On the left, click **SQL Editor**, then make a new query.
3. Open [supabase/migrations/001_init.sql](supabase/migrations/001_init.sql) here on GitHub. Click the copy button. Paste it in Supabase and click **Run**.
4. Do the same with [supabase/migrations/002_safe_launch.sql](supabase/migrations/002_safe_launch.sql).
5. Do the same with [supabase/migrations/003_settings_in_database.sql](supabase/migrations/003_settings_in_database.sql).
6. Do the same with [supabase/migrations/004_security_fixes.sql](supabase/migrations/004_security_fixes.sql).
7. Do the same with [supabase/migrations/005_teach_and_check.sql](supabase/migrations/005_teach_and_check.sql).

All five files are safe to run twice. If you ever run the first or second one again, run the fourth one again after it. The second one shuts the old "no login" test mode. The third one makes the app's two secret passwords inside the database and locks them in Supabase's **Vault**. Nobody types them and nobody sees them. The fourth one lets you open your store after login, and clears the warnings from Supabase's own security check.

## Step 2. Your login

There is no "create account" button in the app. That is on purpose: only people you let in get in. So you make your own login here, once. **Keep this order.**

1. **Turn off sign-ups first.** In Supabase open **Authentication → Sign In / Providers**. Turn **Allow new users to sign up** off. Click **Save**.
2. **Make your login.** Open **Authentication → Users → Add user → Create new user**. (not checked)
   - Email: your own email. Best is the one you use for Supabase, because then "Forgot password" emails can reach you.
   - Password: long, at least 12 characters.
   - Tick **Auto Confirm User**. Without it the app will not let you in as the owner.
3. **Tell Supabase where the app lives.** Open **Authentication → URL Configuration**.
   - Site URL: `https://preselaa.github.io/email-support-ai/`
   - Redirect URLs: add the same address.
   - Click **Save**.

Good to know: Supabase's own mailer only writes to people on your Supabase team, and only 2 emails an hour. For a helper, see "Add a helper" below.

## Step 3. Say who the owner is

Open the **SQL Editor**, make a new query, paste this line, put the email of the login you made in step 2 between the quote marks, and click **Run**:

```sql
update app_config set owner_email = lower('YOUR-LOGIN-EMAIL'), app_url = 'https://preselaa.github.io/email-support-ai/';
```

That is all. The app notices within a minute. The email is not a secret. It only says which login becomes the owner.

There are **no secrets to type** any more. The key that locks your saved keys, and the worker's password, were made in step 1 and live in the Vault. Leave them alone: if the first one is ever deleted, every key and inbox has to be entered again.

## Step 4. Put the server part online

The app's server part is four small programs in this repo: `process-inbox`, `take-action`, `store-admin` and `mail-oauth`.

**For Presela this is done.** All four are online. Each one loads its code from one fixed version of this repo, so it can't change by itself.

**After a code change, or on a new project,** pick one way:

**Way A: ask Claude.** With Supabase connected in Claude, say "put the support app's server code online again". This is how Presela's was done.

**Way B: in the browser**

1. The new code must be on the `main` branch first.
2. In Supabase open **Project Settings → Integrations**. Under **GitHub Integration** click **Authorize GitHub**, then **Authorize Supabase**.
3. Pick the repo `preselaa/email-support-ai`. Working directory: `.`
4. Turn on **Deploy to production**. Leave **Automatic branching** off. Click **Enable integration**.
5. It deploys when `main` changes. (not checked)

It runs the database files from step 1 again by itself. That is fine. Supabase's help page does not say if this way costs money. If it asks you to pay, stop and use another way.

**Way C: with the command line** (for someone who has a terminal)

```
npx supabase login
npx supabase link --project-ref hlhnbdgstbrhlhojadsy
npx supabase functions deploy
```

**Check:** under **Edge Functions** you see all four names. Open each one's settings. **Verify JWT** must be **off** for all four. The app checks the login itself.

## Step 5. Check mail every minute

**For Presela this is done.** On a new project:

1. Open [supabase/cron.sql](supabase/cron.sql). Copy all of it into a new query in the **SQL Editor**.
2. Near the top, change one thing. Keep the quote marks: `YOUR-PROJECT-REF` becomes the first part of your Supabase address.
3. Click **Run**. There is no secret in this file, so you can keep the query.

**Check:** wait two minutes, then run this. `200` means it works. `401` means step 1's third file was not run. `404` means step 4 is not done.

```sql
select status_code, created from net._http_response order by id desc limit 3;
```

**Good to know:** a free Supabase project goes to sleep when nobody uses it for about a week. Then the app shows "NetworkError". This every-minute check should keep it awake. If it ever sleeps anyway, open supabase.com, open the project and click **Restore**. It takes a few minutes.

## Step 6. Open the app

1. GitHub Pages is already on for this repo. (On a copy of the repo: **Settings → Pages → Deploy from a branch**, branch `main`, folder `/ (root)`, **Save**.)
2. Open https://preselaa.github.io/email-support-ai/
   - Still see the old screen with "Create account"? Hold Shift and press reload, or open it in a private window.
3. Log in with the email and password from step 2.
4. The app shows a square code picture. On your phone, install **Google Authenticator** (or Authy). Tap **+**, scan the picture, and type the 6 numbers.
5. You should see your store, **Presela**. If you see "No access yet", the email in step 3 is not exactly your login email.
6. Open **Settings** and pick your time zone.

Made a new Supabase project? Do "New project" at the bottom first.

## Step 7. Gmail, one-time setup (only for the Connect Gmail button)

Want it simpler? Use **Gmail with app password** on the Connect page and skip this step. In your Google Account search for **App passwords**. It only shows when 2-Step Verification is on.

**First pick the kind. You cannot change it later.**

| Inbox | Kind | Good to know |
|---|---|---|
| Your own Gmail | **Personal** | Only works for the one Google account that made it. So be logged in as **that inbox** when you make it |
| Google Workspace (your own domain) | **Internal** | Works for everyone in that Workspace |
| Somebody else's Gmail | Don't | Google wants a long review and a yearly security check. Use an app password |

1. Log in to Google as the inbox you want to connect.
2. **Personal:** open https://console.cloud.google.com/auth/overview/personal and follow it. It makes the project and the sign-in client together.
   **Internal:** open https://console.cloud.google.com, make a project named `support ai`, open **Google Auth Platform**, click **Get started**, and pick **Internal** under Audience. (not checked)
3. Search the top bar for **Gmail API**. Open it and click **Enable**. (not checked)
4. Open **Data Access → Add or remove scopes**. Add these two and nothing else, then save: (not checked)
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/gmail.send`
5. Open **Clients**. If there is no client yet, click **Create client** and pick **Web application**. Under **Authorized redirect URIs** add exactly:
   `https://hlhnbdgstbrhlhojadsy.supabase.co/functions/v1/mail-oauth`
6. Copy the **Client ID** and **Client secret**. In Supabase open **Edge Functions → Secrets** and add them as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Click **Save**.
7. In the app: **Connect → Connect Gmail**.

**If the sign-in dies every 7 days:** the Google app is an *External* one that is still in **Testing**. Open **Audience** and click **Publish app**, then connect again. Personal and Internal don't have this problem. When you reconnect, the app carries on where it stopped.

## Step 8. Outlook, one-time setup (only for the Connect Outlook button)

Outlook, Hotmail and Microsoft 365 don't take app passwords any more, so this is the only way.

1. Open https://entra.microsoft.com and log in.
2. Go to **Identity → Applications → App registrations → New registration**.
3. Name: `Support AI`. Under **Supported account types** pick **Accounts in any organizational directory and personal Microsoft accounts**. Click **Register**.
4. Click **Authentication → Add a platform → Web**. Redirect URI, exactly:
   `https://hlhnbdgstbrhlhojadsy.supabase.co/functions/v1/mail-oauth`
   Click **Configure**.
5. Click **API permissions → Add a permission → Microsoft Graph → Delegated permissions**. Tick `Mail.Read`, `Mail.Send`, `offline_access` and `User.Read`. Click **Add permissions**. (not checked)
6. Click **Certificates & secrets → Client secrets → New client secret**. Copy the **Value** right away. It is shown once.
7. On **Overview** copy the **Application (client) ID**.
8. In Supabase open **Edge Functions → Secrets** and add both as `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`. Click **Save**.
9. In the app: **Connect → Connect Outlook**.

**Put a reminder in your calendar.** That secret stops working after the time you picked, 24 months at most. Then make a new one and replace it in Supabase.

## Step 9. Connect the AI, Shopify and Reign

In the app open **Connect** and press **Set up** on each one. A key is tested first and only saved if it works.

- **AI (Claude).** At console.anthropic.com make an API key. Set a low monthly spend limit there too. This is separate from your Claude Max plan. The app has its own limit as well: $20 a month, in **Settings**.
- **Shopify.** The app shows the clicks. The permissions are `read_orders`, `write_orders` and `read_customers`. Add `read_all_orders` if you want orders older than 60 days. Shopify may ask you to request access to customer data first.
- **Reign.** In Reign: **Developers → API Keys → Create key**. Tick only **read**, **refunds** and **subscriptions**. Don't see Developers? Ask Reign to turn on API keys. Start with a **sandbox** key (`reign_test_`) if they give you one. It moves no real money.

## Step 10. Test it, then go live

1. Make a new free Gmail just for testing, with an app password. (Yahoo works too, but Yahoo may not let a brand-new account make an app password.)
2. **Connect → Gmail with app password.**
3. From another email, send it 5 pretend customer emails. Wait two minutes. Drafts show under **Needs You**.
4. Approve one. Check that it arrived, in the same thread.
5. With the sandbox key, try one refund and one cancel. Make sure the app shows proof.
6. Open **Setup checklist**. It asks every service again each time you open it. Fix what is not green.
7. Swap the Reign key for the live one. The first time, refund a small amount you would give back anyway, and look inside Reign that it is really there.

**support@presela.com**

Atomic Mail has no way to connect an app yet. So:

1. Copy the customer's whole email from Atomic, with the **From:** line.
2. In the app open **Paste an Email**, paste it, and press the green button.
3. Read the reply. Press **Copy reply**, and send it yourself from Atomic.
4. Press **I sent it**, so the numbers stay right.

If the paste has no From: line, the app asks who sent it. Type the address you see in Atomic, not one from inside the email.

---

## Add a second store

1. In the app click the store name at the top left, then **Add a store**. Fill in the name and support email.
2. Do step 9 and connect an inbox for that store. Each store has its own keys, inbox, playbook, people and numbers.
3. One inbox can only belong to one store. The app refuses it twice, because both stores would answer the same email.

Steps 1 to 8 are done once, for all stores. A second store needs no new Supabase project and no new server code.

## Add a helper

Settings → People → **Invite**. A **Helper** can read and answer emails. Only an **Owner** can refund, cancel, change keys or invite.

Supabase will usually not send the invitation email, because the helper is not on your Supabase team. The app tells you when that happens. Then make their login by hand like your own in step 2, with exactly the address you invited, and give them the password in person.

## Phone alerts (optional)

1. Install the free app **ntfy** on your phone.
2. Subscribe to a topic with a name nobody can guess, like `presela-` plus 12 random letters. Anyone who knows the name can read the alerts.
3. In the app: **Settings → Phone alerts**. Type the same name. Press **Send a test alert**.

Alerts never hold customer details.

## Separate worker

You most likely don't need this. Use it only if an inbox **connects** fine, but **Health** keeps saying that reading it times out.

It is the same mail checker, running on a computer that is always on:

1. Install Node.js 22 or newer. Download this repo.
2. Give it the same secrets as in steps 7 and 8, if you did those. Plus `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (the secret key, from **Settings → API Keys**) and `SUPABASE_DB_URL` (press **Connect** at the top of Supabase).
3. Run `npm install`, then `npm run worker`.

It can run next to the schedule from step 5. Nothing gets answered twice. If an inbox does not connect at all, this won't help. Use Paste mode for it.

## If something goes wrong

| What you see | What to do |
|---|---|
| "No access yet" | The email in step 3 must be exactly your login email, and the user must be confirmed (step 2) |
| "NetworkError" when you open the app | The Supabase project is asleep. Open supabase.com, open the project, click **Restore**, wait a few minutes |
| "permission denied for table stores" | Run the fourth file in step 1. (Already done for Presela.) Still there? You see an old copy of the page: hold Shift and press reload |
| "KEYS_ENCRYPTION_KEY is missing" | Run the third file in step 1 |
| "Email check is running" is not green | Do the check at the end of step 5 |
| "Not sure it went through" | Press **Check**. Never do it again by hand first |
| "Not sure this reply went out" | Look in the Sent folder, then pick **It was sent** or **Send again** |
| The checklist says the second code is off | Run `update app_config set require_mfa = true;` in the SQL Editor |
| Lost your phone | In the SQL Editor run `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'YOUR-EMAIL');` Then log in and scan a new code. (not checked) |
| Stop everything right now | Press **Pause AI**. To stop reading mail too: `select cron.unschedule('process-inbox');` |

## New project

Only if the old Supabase project is gone:

1. In Supabase open **Settings → API Keys** and copy the **publishable** key. It starts with `sb_publishable_`. Never the secret one.
2. On GitHub open `js/config.js`, press the pencil, and change the address and the publishable key to your new ones. Commit.
3. Everywhere this page says `hlhnbdgstbrhlhojadsy`, use the first part of your new address.
