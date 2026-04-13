-- Activity / note log per book (human-in-the-loop audit trail)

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
