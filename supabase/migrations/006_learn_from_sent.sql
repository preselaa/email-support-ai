-- Support AI: learn from replies written in the mail app (Jan 1, 2027).
-- Run AFTER 005_teach_and_check.sql. Safe to run twice. Deletes nothing.
-- How far the Sent folder has been read. Not granted to the browser, like the other position.
alter table mail_connections add column if not exists sent_cursor jsonb;
