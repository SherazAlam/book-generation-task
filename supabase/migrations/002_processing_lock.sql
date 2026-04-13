-- Run if you already created `books` without these columns (Supabase SQL editor)

alter table books add column if not exists processing_lock boolean not null default false;
alter table books add column if not exists processing_operation text;
