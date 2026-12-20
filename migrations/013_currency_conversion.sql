-- 013_currency_conversion.sql
-- Every money entry keeps its original amount and currency, plus the exchange rate used and the amount
-- in the business currency (amount_base). Totals and reports add up amount_base, so mixed currencies
-- are never added together unconverted. Entries without amount_base fall back to amount (as before).
alter table public.expenses
  add column if not exists exchange_rate numeric(14,6),
  add column if not exists amount_base numeric(12,2);

alter table public.income_entries
  add column if not exists currency text check (currency is null or currency in ('EUR','USD','GBP')),
  add column if not exists exchange_rate numeric(14,6),
  add column if not exists amount_base numeric(12,2);

alter table public.invoices
  add column if not exists exchange_rate numeric(14,6),
  add column if not exists amount_base numeric(12,2);

-- Everything already in the business currency converts 1:1.
update public.expenses e set exchange_rate = 1, amount_base = e.amount
  from public.businesses b where b.id = e.business_id and e.currency::text = b.currency::text and e.amount_base is null;
update public.invoices i set exchange_rate = 1, amount_base = i.amount
  from public.businesses b where b.id = i.business_id and i.currency::text = b.currency::text and i.amount_base is null;
update public.income_entries set exchange_rate = 1, amount_base = amount where amount_base is null;

create or replace view public.business_monthly_income with (security_invoker = true) as
select business_id, month, sum(income) as income from (
  select business_id, date_trunc('month', issue_date)::date as month, sum(coalesce(amount_base, amount)) as income
  from public.invoices where status = 'Paid'
  group by business_id, date_trunc('month', issue_date)
  union all
  select business_id, date_trunc('month', income_date)::date as month, sum(coalesce(amount_base, amount)) as income
  from public.income_entries
  group by business_id, date_trunc('month', income_date)
) u group by business_id, month;

create or replace view public.business_monthly_expenses as
select business_id, date_trunc('month', expense_date)::date as month, sum(coalesce(amount_base, amount)) as expenses
from public.expenses
group by business_id, date_trunc('month', expense_date);
