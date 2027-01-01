-- Replies sent from the app also get a copy in the inbox's Sent folder, so the mail app shows them in the thread.
alter table outbox add column if not exists saved_to_sent_at timestamptz;
