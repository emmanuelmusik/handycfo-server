-- Blocking and reporting of people you message (App Store guideline 1.2).
alter table public.contacts add column if not exists blocked boolean not null default false;

create table if not exists public.message_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  reported_user_id uuid references auth.users(id) on delete set null,
  reason text,
  created_at timestamptz not null default now()
);
-- Only the server (service role) reads or writes reports.
alter table public.message_reports enable row level security;
