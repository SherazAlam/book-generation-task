-- Optional per-book reviewer inbox for AI completion emails

alter table books add column if not exists notify_email text;
