-- HFD product import: allow a validated manual SKU for NEW products.
--
-- The original SKU guard always generated a SKU on insert, which was correct
-- for products created from the admin form. The Excel importer may also supply
-- a manual SKU, so this migration keeps the permanence rules while accepting
-- a non-empty SKU on insert. The existing unique index on upper(sku) remains the
-- database-level guarantee that two products can never share a SKU.
--
-- Safe to run after:
--   202612060001_account_addresses_skus.sql
--
-- This migration is additive and idempotent. It does not modify or delete any
-- product, order, customer or category row.

begin;

create extension if not exists pgcrypto;
create sequence if not exists public.hfd_product_sku_seq start with 1001;

create or replace function public.hfd_guard_product_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- A SKU is permanent once assigned.
    new.sku := old.sku;
    return new;
  end if;

  -- A manual SKU supplied by the authenticated importer is preserved. The
  -- unique index below rejects a duplicate even under concurrent writes, and
  -- the server re-checks the catalogue before every insert.
  if new.sku is not null and btrim(new.sku) <> '' then
    new.sku := btrim(new.sku);
    return new;
  end if;

  if new.id ~ '[0-9]' then
    new.sku := 'HFD-' || lpad(regexp_replace(new.id, '[^0-9]', '', 'g'), 6, '0');
  else
    new.sku := 'HFD-' || lpad(nextval('public.hfd_product_sku_seq')::text, 6, '0');
  end if;

  return new;
end;
$$;

drop trigger if exists hfd_product_sku_guard on public.products;
create trigger hfd_product_sku_guard
before insert or update on public.products
for each row execute function public.hfd_guard_product_sku();

create unique index if not exists products_sku_key on public.products (upper(sku));

commit;
