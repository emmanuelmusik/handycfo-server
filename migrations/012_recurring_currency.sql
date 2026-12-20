-- 012_recurring_currency.sql: a repeating expense can have its own currency (empty = the business currency).
alter table public.recurring_items add column if not exists currency text check (currency is null or currency in ('EUR','USD','GBP'));
