-- 011_income_recurring.sql
-- 1) Income that is not an invoice (cash sale, interest, refund received, ...), with a category.
-- 2) Repeating (weekly / monthly / yearly) income and expenses. A repeating item is a template; the
--    server creates the real entries when they are due. Entries stay even if the template is deleted.
-- 3) Monthly income for the reports = paid invoices + recorded income.
-- Safe to run more than once.
create table if not exists public.recurring_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind text not null check (kind in ('income', 'expense')),
  name text not null check (char_length(name) between 1 and 200),
  category text not null check (char_length(category) between 1 and 60),
  amount numeric(12,2) not null check (amount > 0 and amount < 1000000000),
  vat_amount numeric(12,2) not null default 0 check (vat_amount >= 0),
  frequency text not null check (frequency in ('weekly', 'monthly', 'yearly')),
  start_date date not null,
  next_date date not null,
  end_date date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists recurring_items_business_idx on public.recurring_items(business_id, kind);

create table if not exists public.income_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  income_date date not null default current_date,
  amount numeric(12,2) not null check (amount > 0 and amount < 1000000000),
  description text not null check (char_length(description) between 1 and 200),
  category text not null default 'Other' check (char_length(category) between 1 and 60),
  recurring_id uuid references public.recurring_items(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists income_entries_business_idx on public.income_entries(business_id, income_date);

alter table public.expenses
  add column if not exists recurring_id uuid references public.recurring_items(id) on delete set null;

-- A repeating item can create each date only once, even if the job runs twice.
create unique index if not exists expenses_recurring_once on public.expenses(recurring_id, expense_date) where recurring_id is not null;
create unique index if not exists income_recurring_once on public.income_entries(recurring_id, income_date) where recurring_id is not null;

alter table public.recurring_items enable row level security;
alter table public.income_entries enable row level security;

do $$ begin
  create policy "own recurring items" on public.recurring_items
    for select using (exists (select 1 from public.businesses b where b.id = business_id and b.owner_id = auth.uid()));
exception when duplicate_object then null; end $$;
-- Repeating items are written by the server only (it checks ownership and creates the entries).

do $$ begin
  create policy "own income entries" on public.income_entries
    for all using (exists (select 1 from public.businesses b where b.id = business_id and b.owner_id = auth.uid()))
    with check (exists (select 1 from public.businesses b where b.id = business_id and b.owner_id = auth.uid()));
exception when duplicate_object then null; end $$;

create or replace view public.business_monthly_income with (security_invoker = true) as
select business_id, month, sum(income) as income from (
  select business_id, date_trunc('month', issue_date)::date as month, sum(amount) as income
  from public.invoices where status = 'Paid'
  group by business_id, date_trunc('month', issue_date)
  union all
  select business_id, date_trunc('month', income_date)::date as month, sum(amount) as income
  from public.income_entries
  group by business_id, date_trunc('month', income_date)
) u group by business_id, month;
