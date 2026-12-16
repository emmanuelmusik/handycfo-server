-- 008_business_logo.sql
-- Company logo for invoices. Only a small thumbnail (a data: URL, made in the
-- app at ~240px) is stored; the original upload is never kept.
-- Safe to run more than once.
alter table public.businesses
  add column if not exists logo_thumb text;

do $$ begin
  alter table public.businesses add constraint businesses_logo_thumb_check
    check (logo_thumb is null or (logo_thumb like 'data:image/%' and length(logo_thumb) <= 120000));
exception when duplicate_object then null; end $$;

comment on column public.businesses.logo_thumb is 'Thumbnail of the company logo as a data: URL (PNG or JPEG, max ~240px), printed on invoices.';
