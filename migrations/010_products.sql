-- 010_products.sql
-- Products and services list (per business) and optional product pictures on invoices.
-- A product is only a shortcut for filling in an invoice line: a line keeps its own copy of the
-- text, price, tax rate and picture, so changing or deleting a product never alters an invoice.
-- Safe to run more than once.
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (description is null or char_length(description) <= 1000),
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0),
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0 and tax_rate <= 100),
  image_thumb text check (image_thumb is null or (image_thumb like 'data:image/%' and length(image_thumb) <= 60000)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists products_business_idx on public.products(business_id, lower(name));

alter table public.products enable row level security;

drop policy if exists "own products" on public.products;
create policy "own products" on public.products
  for select using (
    exists (select 1 from public.businesses b where b.id = business_id and b.owner_id = auth.uid())
  );
-- Writes go through the server (service role), which checks ownership.

alter table public.invoice_items
  add column if not exists product_id uuid references public.products(id) on delete set null,
  add column if not exists image_thumb text;

do $$ begin
  alter table public.invoice_items add constraint invoice_items_image_thumb_check
    check (image_thumb is null or (image_thumb like 'data:image/%' and length(image_thumb) <= 60000));
exception when duplicate_object then null; end $$;

alter table public.invoices
  add column if not exists show_pictures boolean not null default false;
