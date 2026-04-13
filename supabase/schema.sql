-- Run in Supabase SQL Editor (Dashboard → SQL → New query)

create extension if not exists "pgcrypto";

create table if not exists books (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  notes_on_outline_before text,
  outline text,
  notes_on_outline_after text,
  status_outline_notes text,
  chapter_count int not null default 5 check (chapter_count >= 1 and chapter_count <= 100),
  workflow_phase text not null default 'draft',
  pause_reason text,
  final_review_notes text,
  final_review_notes_status text,
  book_output_status text,
  final_draft_text text,
  final_draft_format text default 'txt',
  processing_lock boolean not null default false,
  processing_operation text,
  notify_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists chapters (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references books (id) on delete cascade,
  chapter_index int not null check (chapter_index >= 1),
  title text,
  content text,
  chapter_summary text,
  chapter_notes text,
  chapter_notes_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (book_id, chapter_index)
);

create index if not exists chapters_book_id_idx on chapters (book_id);

create table if not exists book_logs (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references books (id) on delete cascade,
  created_at timestamptz not null default now(),
  category text not null default 'general',
  message text not null,
  detail text,
  meta jsonb
);

create index if not exists book_logs_book_id_created_idx on book_logs (book_id, created_at desc);

create or replace function set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists books_updated_at on books;
create trigger books_updated_at
  before update on books
  for each row execute procedure set_updated_at();

drop trigger if exists chapters_updated_at on chapters;
create trigger chapters_updated_at
  before update on chapters
  for each row execute procedure set_updated_at();
