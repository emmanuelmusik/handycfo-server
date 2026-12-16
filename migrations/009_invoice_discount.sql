-- 009_invoice_discount.sql
-- Discounts. On the whole invoice: a percentage or a fixed amount. On each line: a percentage.
-- Both are taken off before tax.
alter table public.invoices
  add column if not exists discount_type text,
  add column if not exists discount_value numeric(12,2) not null default 0;

do $$ begin
  alter table public.invoices add constraint invoices_discount_type_check
    check (discount_type is null or discount_type in ('percent','amount'));
exception when duplicate_object then null; end $$;

alter table public.invoice_items
  add column if not exists discount_percent numeric(5,2) not null default 0;

do $$ begin
  alter table public.invoice_items add constraint invoice_items_discount_percent_check
    check (discount_percent >= 0 and discount_percent <= 100);
exception when duplicate_object then null; end $$;
