-- REVIEW DRAFT ONLY - NOT PRODUCTION-READY AND NOT EXECUTED.
-- Do not apply until the live schema has been re-verified, this proposal is
-- reviewed, and the application compatibility work described in the companion
-- proposal is complete.
--
-- This is intentionally schema-only. It does not seed categories or
-- subcategories, backfill product IDs, change category/status values, or
-- synchronize legacy product attributes.

begin;

-- Stop rather than guessing if the reviewed prerequisites have changed.
do $preflight$
declare
  category_id_type text;
  product_category_id_type text;
  category_id_att smallint;
  product_category_id_att smallint;
  category_fk_count integer;
begin
  if to_regclass('public.categories') is null then
    raise exception 'Required table public.categories is missing; stop and review dependencies.';
  end if;
  if to_regclass('public.products') is null then
    raise exception 'Required table public.products is missing; stop and review dependencies.';
  end if;

  select data_type into category_id_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'categories' and column_name = 'id';
  select data_type into product_category_id_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'products' and column_name = 'category_id';

  if category_id_type is distinct from 'uuid'
     or product_category_id_type is distinct from 'uuid' then
    raise exception 'Expected UUID categories.id and products.category_id; stop and review the live schema.';
  end if;

  select attnum into category_id_att from pg_attribute
  where attrelid = 'public.categories'::regclass
    and attname = 'id' and not attisdropped;
  select attnum into product_category_id_att from pg_attribute
  where attrelid = 'public.products'::regclass
    and attname = 'category_id' and not attisdropped;

  select count(*) into category_fk_count
  from pg_constraint fk
  where fk.conrelid = 'public.products'::regclass
    and fk.contype = 'f'
    and (
      fk.conname = 'products_category_id_fkey'
      or product_category_id_att = any(fk.conkey)
    );

  if category_fk_count <> 1 or exists (
    select 1
    from pg_constraint fk
    where fk.conrelid = 'public.products'::regclass
      and fk.contype = 'f'
      and (
        fk.conname = 'products_category_id_fkey'
        or product_category_id_att = any(fk.conkey)
      )
      and not (
        fk.confrelid = 'public.categories'::regclass
        and fk.conkey = array[product_category_id_att]::smallint[]
        and fk.confkey = array[category_id_att]::smallint[]
        and fk.confupdtype = 'a'
        and fk.confdeltype = 'r'
        and fk.confmatchtype = 's'
        and fk.convalidated
        and not fk.condeferrable
        and not fk.condeferred
      )
  ) then
    raise exception 'Expected exactly the validated, non-deferrable products.category_id -> categories.id FK with NO ACTION on update and RESTRICT on delete; an existing named or column-matching FK has a different definition.';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'categories'
      and column_name = 'is_active' and data_type = 'boolean'
  ) then
    raise exception 'Expected public.categories.is_active boolean for the child read policy.';
  end if;

  if to_regprocedure('public.hfd_has_role(text[])') is null then
    raise exception 'Required public.hfd_has_role(text[]) is missing; review the RLS policy dependency.';
  end if;
  -- Existence is only a prerequisite, not proof of authorization safety.
  -- Review its SECURITY DEFINER behavior, trusted role source, fixed search
  -- path, auth.uid() scoping, and EXECUTE grants as documented in the proposal.
end;
$preflight$;

-- Create the normalized child table only if absent. The existing categories
-- table and all its rows/IDs are deliberately untouched.
create table if not exists public.subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null,
  name text not null,
  slug text not null,
  description text,
  image_url text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

-- Refuse an unexpected pre-existing partial/incompatible table rather than
-- silently reshaping or overwriting it.
do $shape_check$
declare
  missing_columns text[];
begin
  select pg_catalog.array_agg(required.column_name order by required.column_name)
  into missing_columns
  from (values
    ('id'), ('category_id'), ('name'), ('slug'), ('description'), ('image_url'),
    ('is_active'), ('sort_order'), ('created_at'), ('updated_at')
  ) as required(column_name)
  where not exists (
    select 1 from information_schema.columns actual
    where actual.table_schema = 'public'
      and actual.table_name = 'subcategories'
      and actual.column_name = required.column_name
  );

  if missing_columns is not null then
    raise exception 'public.subcategories has an unexpected shape; missing columns: %', missing_columns;
  end if;

  if exists (
    select 1
    from (values
      ('id', 'uuid'), ('category_id', 'uuid'), ('name', 'text'), ('slug', 'text'),
      ('description', 'text'), ('image_url', 'text'), ('is_active', 'boolean'),
      ('sort_order', 'integer'), ('created_at', 'timestamp with time zone'),
      ('updated_at', 'timestamp with time zone')
    ) as expected(column_name, data_type)
    join information_schema.columns actual
      on actual.table_schema = 'public'
     and actual.table_name = 'subcategories'
     and actual.column_name = expected.column_name
    where actual.data_type <> expected.data_type
  ) then
    raise exception 'public.subcategories has unexpected column types; stop and review the existing table.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.subcategories'::regclass and contype = 'p'
  ) then
    raise exception 'public.subcategories has no primary key; stop and review the existing table.';
  end if;
end;
$shape_check$;

-- Give each child a stable relationship to its parent. An existing FK must
-- already be the expected validated RESTRICT FK; this draft never drops one.
do $subcategory_parent_fk$
declare
  category_att smallint;
  category_id_att smallint;
  expected_fk record;
  existing_fk_count integer;
begin
  select attnum into category_att
  from pg_attribute
  where attrelid = 'public.subcategories'::regclass
    and attname = 'category_id' and not attisdropped;

  select attnum into category_id_att
  from pg_attribute
  where attrelid = 'public.categories'::regclass
    and attname = 'id' and not attisdropped;

  select *
  into expected_fk
  from pg_constraint
  where conrelid = 'public.subcategories'::regclass
    and conname = 'subcategories_category_id_fkey';

  if found then
    if expected_fk.contype <> 'f'
       or expected_fk.confrelid <> 'public.categories'::regclass
       or expected_fk.conkey <> array[category_att]::smallint[]
       or expected_fk.confkey <> array[category_id_att]::smallint[]
       or expected_fk.confupdtype <> 'a'
       or expected_fk.confdeltype <> 'r'
       or expected_fk.confmatchtype <> 's'
       or not expected_fk.convalidated
       or expected_fk.condeferrable
       or expected_fk.condeferred then
      raise exception 'Constraint subcategories_category_id_fkey exists with a definition other than FOREIGN KEY (category_id) REFERENCES public.categories(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE; stop without replacing it.';
    end if;
  end if;

  select count(*) into existing_fk_count
  from pg_constraint fk
  where fk.conrelid = 'public.subcategories'::regclass
    and fk.contype = 'f'
    and category_att = any(fk.conkey);

  if exists (
    select 1
    from pg_constraint fk
    where fk.conrelid = 'public.subcategories'::regclass
      and fk.contype = 'f'
      and category_att = any(fk.conkey)
      and not (
        fk.confrelid = 'public.categories'::regclass
        and fk.conkey = array[category_att]::smallint[]
        and fk.confkey = array[category_id_att]::smallint[]
        and fk.confupdtype = 'a'
        and fk.confdeltype = 'r'
        and fk.confmatchtype = 's'
        and fk.convalidated
        and not fk.condeferrable
        and not fk.condeferred
      )
  ) or existing_fk_count > 1 then
    raise exception 'An incompatible or duplicate FK involving subcategories.category_id exists; do not replace it automatically.';
  elsif existing_fk_count = 0 then
    alter table public.subcategories
      add constraint subcategories_category_id_fkey
      foreign key (category_id) references public.categories(id)
      on update no action on delete restrict not deferrable;
  end if;
end;
$subcategory_parent_fk$;

-- Case-insensitive per-parent uniqueness permits the same child slug/name
-- under different categories while preventing duplicates within one parent.
-- Existing names are checked against their catalog definitions before reuse.
do $index_definitions$
declare
  expected record;
  index_oid oid;
  actual record;
  key_position integer;
  actual_key text;
  actual_predicate text;
begin
  for expected in
    select * from (values
      ('subcategories_category_slug_key', 'subcategories', true,
        array['category_id', 'lower(slug)']::text[], null::text,
        'create unique index subcategories_category_slug_key on public.subcategories using btree (category_id, pg_catalog.lower(slug))'),
      ('subcategories_category_name_key', 'subcategories', true,
        array['category_id', 'lower(name)']::text[], null::text,
        'create unique index subcategories_category_name_key on public.subcategories using btree (category_id, pg_catalog.lower(name))'),
      ('subcategories_category_id_id_key', 'subcategories', true,
        array['category_id', 'id']::text[], null::text,
        'create unique index subcategories_category_id_id_key on public.subcategories using btree (category_id, id)'),
      ('subcategories_category_sort_idx', 'subcategories', false,
        array['category_id', 'sort_order', 'name']::text[], null::text,
        'create index subcategories_category_sort_idx on public.subcategories using btree (category_id, sort_order, name)')
    ) as definitions(index_name, table_name, is_unique, key_definitions, predicate, create_statement)
  loop
    index_oid := to_regclass(pg_catalog.format('public.%I', expected.index_name));

    if index_oid is null then
      execute expected.create_statement;
      index_oid := to_regclass(pg_catalog.format('public.%I', expected.index_name));
    end if;

    select i.indrelid, i.indisunique, i.indisvalid, i.indisready,
           i.indislive, i.indnatts, i.indnkeyatts, i.indpred,
           am.amname, i.indisprimary
    into actual
    from pg_index i
    join pg_class idx on idx.oid = i.indexrelid
    join pg_am am on am.oid = idx.relam
    where i.indexrelid = index_oid;

    if not found then
      raise exception 'Index public.% could not be resolved as an index.', expected.index_name;
    end if;

    if actual.indrelid <> to_regclass(pg_catalog.format('public.%I', expected.table_name))
       or actual.amname <> 'btree'
       or actual.indisunique <> expected.is_unique
       or not actual.indisvalid
       or not actual.indisready
       or not actual.indislive
       or actual.indisprimary
       or actual.indnatts <> cardinality(expected.key_definitions)
       or actual.indnkeyatts <> cardinality(expected.key_definitions) then
      raise exception 'Index public.% has an incompatible table, access method, uniqueness, validity, or key-column count.', expected.index_name;
    end if;

    for key_position in 1..cardinality(expected.key_definitions) loop
      actual_key := pg_catalog.pg_get_indexdef(index_oid, key_position, true);
      if actual_key is distinct from expected.key_definitions[key_position] then
        raise exception 'Index public.% has incompatible key %: expected %, found %.',
          expected.index_name, key_position, expected.key_definitions[key_position], actual_key;
      end if;
    end loop;

    actual_predicate := pg_catalog.pg_get_expr(actual.indpred, actual.indrelid, true);
    if expected.predicate is null then
      if actual.indpred is not null then
        raise exception 'Index public.% must not have a predicate; found %.',
          expected.index_name, actual_predicate;
      end if;
    elsif actual.indpred is null
       or pg_catalog.lower(pg_catalog.regexp_replace(actual_predicate, '[[:space:]()]', '', 'g'))
          <> pg_catalog.lower(pg_catalog.regexp_replace(expected.predicate, '[[:space:]()]', '', 'g')) then
      raise exception 'Index public.% has an incompatible predicate: expected %, found %.',
        expected.index_name, expected.predicate, actual_predicate;
    end if;
  end loop;
end;
$index_definitions$;

-- Add only the nullable relationship column. Existing product rows receive
-- NULL; category text and attributes.subcategory remain untouched.
alter table public.products
  add column if not exists subcategory_id uuid;

do $product_column_check$
declare
  actual_type text;
  nullable_value text;
begin
  select data_type, is_nullable into actual_type, nullable_value
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'products'
    and column_name = 'subcategory_id';

  if actual_type is distinct from 'uuid'
     or nullable_value is distinct from 'YES' then
    raise exception 'products.subcategory_id must be nullable UUID; stop and review the live column.';
  end if;
end;
$product_column_check$;

-- Keep the direct FK (for consumers relating product to subcategory) and the
-- composite FK (to ensure the selected subcategory belongs to category_id).
-- Both use RESTRICT. The CHECK prevents MATCH SIMPLE from accepting a child
-- when the product has no parent category.
do $product_subcategory_constraints$
declare
  category_att smallint;
  subcategory_att smallint;
  subcategory_parent_att smallint;
  subcategory_id_att smallint;
  named_fk record;
  direct_fk_count integer;
  composite_fk_count integer;
begin
  select attnum into category_att from pg_attribute
  where attrelid = 'public.products'::regclass and attname = 'category_id' and not attisdropped;
  select attnum into subcategory_att from pg_attribute
  where attrelid = 'public.products'::regclass and attname = 'subcategory_id' and not attisdropped;
  select attnum into subcategory_parent_att from pg_attribute
  where attrelid = 'public.subcategories'::regclass and attname = 'category_id' and not attisdropped;
  select attnum into subcategory_id_att from pg_attribute
  where attrelid = 'public.subcategories'::regclass and attname = 'id' and not attisdropped;

  select * into named_fk
  from pg_constraint
  where conrelid = 'public.products'::regclass
    and conname = 'products_subcategory_id_fkey';

  if found then
    if named_fk.contype <> 'f'
       or named_fk.confrelid <> 'public.subcategories'::regclass
       or named_fk.conkey <> array[subcategory_att]::smallint[]
       or named_fk.confkey <> array[subcategory_id_att]::smallint[]
       or named_fk.confupdtype <> 'a'
       or named_fk.confdeltype <> 'r'
       or named_fk.confmatchtype <> 's'
       or not named_fk.convalidated
       or named_fk.condeferrable
       or named_fk.condeferred then
      raise exception 'Constraint products_subcategory_id_fkey exists with a definition other than FOREIGN KEY (subcategory_id) REFERENCES public.subcategories(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE; stop without replacing it.';
    end if;
  else
    if exists (
      select 1 from pg_constraint fk
      where fk.conrelid = 'public.products'::regclass
        and fk.contype = 'f'
        and subcategory_att = any(fk.conkey)
        and not (
          fk.confrelid = 'public.subcategories'::regclass
          and fk.conkey = array[category_att, subcategory_att]::smallint[]
          and fk.confkey = array[subcategory_parent_att, subcategory_id_att]::smallint[]
          and fk.confupdtype = 'a'
          and fk.confdeltype = 'r'
          and fk.confmatchtype = 's'
          and fk.convalidated
          and not fk.condeferrable
          and not fk.condeferred
        )
    ) then
      raise exception 'An unexpected FK involving products.subcategory_id exists; do not replace it automatically.';
    end if;
    alter table public.products
      add constraint products_subcategory_id_fkey
      foreign key (subcategory_id) references public.subcategories(id)
      on update no action on delete restrict not deferrable;
  end if;

  select * into named_fk
  from pg_constraint
  where conrelid = 'public.products'::regclass
    and conname = 'products_category_subcategory_fkey';

  if found then
    if named_fk.contype <> 'f'
       or named_fk.confrelid <> 'public.subcategories'::regclass
       or named_fk.conkey <> array[category_att, subcategory_att]::smallint[]
       or named_fk.confkey <> array[subcategory_parent_att, subcategory_id_att]::smallint[]
       or named_fk.confupdtype <> 'a'
       or named_fk.confdeltype <> 'r'
       or named_fk.confmatchtype <> 's'
       or not named_fk.convalidated
       or named_fk.condeferrable
       or named_fk.condeferred then
      raise exception 'Constraint products_category_subcategory_fkey exists with a definition other than FOREIGN KEY (category_id, subcategory_id) REFERENCES public.subcategories(category_id, id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE; stop without replacing it.';
    end if;
  else
    if exists (
      select 1 from pg_constraint fk
      where fk.conrelid = 'public.products'::regclass
        and fk.contype = 'f'
        and category_att = any(fk.conkey)
        and subcategory_att = any(fk.conkey)
    ) then
      raise exception 'An unexpected composite product category/subcategory FK exists; do not replace it automatically.';
    end if;
    alter table public.products
      add constraint products_category_subcategory_fkey
      foreign key (category_id, subcategory_id)
      references public.subcategories(category_id, id)
      on update no action on delete restrict not deferrable;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_subcategory_requires_category_check'
      and contype = 'c'
  ) then
    alter table public.products
      add constraint products_subcategory_requires_category_check
      check (subcategory_id is null or category_id is not null);
  end if;

  select count(*) into direct_fk_count
  from pg_constraint fk
  where fk.conrelid = 'public.products'::regclass
    and fk.contype = 'f'
    and fk.confrelid = 'public.subcategories'::regclass
    and fk.conkey = array[subcategory_att]::smallint[]
    and fk.confkey = array[subcategory_id_att]::smallint[]
    and fk.confupdtype = 'a' and fk.confdeltype = 'r'
    and fk.confmatchtype = 's' and fk.convalidated
    and not fk.condeferrable and not fk.condeferred;

  select count(*) into composite_fk_count
  from pg_constraint fk
  where fk.conrelid = 'public.products'::regclass
    and fk.contype = 'f'
    and fk.confrelid = 'public.subcategories'::regclass
    and fk.conkey = array[category_att, subcategory_att]::smallint[]
    and fk.confkey = array[subcategory_parent_att, subcategory_id_att]::smallint[]
    and fk.confupdtype = 'a' and fk.confdeltype = 'r'
    and fk.confmatchtype = 's' and fk.convalidated
    and not fk.condeferrable and not fk.condeferred;

  if direct_fk_count <> 1 or composite_fk_count <> 1 or exists (
    select 1
    from pg_constraint fk
    where fk.conrelid = 'public.products'::regclass
      and fk.contype = 'f'
      and subcategory_att = any(fk.conkey)
      and not (
        (fk.confrelid = 'public.subcategories'::regclass
         and fk.conkey = array[subcategory_att]::smallint[]
         and fk.confkey = array[subcategory_id_att]::smallint[]
         and fk.confupdtype = 'a' and fk.confdeltype = 'r'
         and fk.confmatchtype = 's' and fk.convalidated
         and not fk.condeferrable and not fk.condeferred)
        or
        (fk.confrelid = 'public.subcategories'::regclass
         and fk.conkey = array[category_att, subcategory_att]::smallint[]
         and fk.confkey = array[subcategory_parent_att, subcategory_id_att]::smallint[]
         and fk.confupdtype = 'a' and fk.confdeltype = 'r'
         and fk.confmatchtype = 's' and fk.convalidated
         and not fk.condeferrable and not fk.condeferred)
      )
  ) then
    raise exception 'The products subcategory foreign keys do not match exactly one validated direct FK and one validated composite FK; no existing constraint was replaced.';
  end if;
end;
$product_subcategory_constraints$;

-- Index FK lookups and category/subcategory listing without changing product
-- values. category_id's existing index/FK are not replaced.
do $product_index_definitions$
declare
  expected record;
  index_oid oid;
  actual record;
  key_position integer;
  actual_key text;
  actual_predicate text;
begin
  for expected in
    select * from (values
      ('products_subcategory_id_idx', array['subcategory_id']::text[],
        'create index products_subcategory_id_idx on public.products using btree (subcategory_id) where subcategory_id is not null'),
      ('products_category_subcategory_idx', array['category_id', 'subcategory_id']::text[],
        'create index products_category_subcategory_idx on public.products using btree (category_id, subcategory_id) where subcategory_id is not null')
    ) as definitions(index_name, key_definitions, create_statement)
  loop
    index_oid := to_regclass(pg_catalog.format('public.%I', expected.index_name));

    if index_oid is null then
      execute expected.create_statement;
      index_oid := to_regclass(pg_catalog.format('public.%I', expected.index_name));
    end if;

    select i.indrelid, i.indisunique, i.indisvalid, i.indisready,
           i.indislive, i.indnatts, i.indnkeyatts, i.indpred,
           am.amname, i.indisprimary
    into actual
    from pg_index i
    join pg_class idx on idx.oid = i.indexrelid
    join pg_am am on am.oid = idx.relam
    where i.indexrelid = index_oid;

    if not found then
      raise exception 'Index public.% could not be resolved as an index.', expected.index_name;
    end if;

    if actual.indrelid <> 'public.products'::regclass
       or actual.amname <> 'btree'
       or actual.indisunique
       or not actual.indisvalid
       or not actual.indisready
       or not actual.indislive
       or actual.indisprimary
       or actual.indnatts <> cardinality(expected.key_definitions)
       or actual.indnkeyatts <> cardinality(expected.key_definitions) then
      raise exception 'Index public.% has an incompatible table, access method, uniqueness, validity, or key-column count.', expected.index_name;
    end if;

    for key_position in 1..cardinality(expected.key_definitions) loop
      actual_key := pg_catalog.pg_get_indexdef(index_oid, key_position, true);
      if actual_key is distinct from expected.key_definitions[key_position] then
        raise exception 'Index public.% has incompatible key %: expected %, found %.',
          expected.index_name, key_position, expected.key_definitions[key_position], actual_key;
      end if;
    end loop;

    actual_predicate := pg_catalog.pg_get_expr(actual.indpred, actual.indrelid, true);
    if actual.indpred is null
       or pg_catalog.lower(pg_catalog.regexp_replace(actual_predicate, '[[:space:]()]', '', 'g'))
          <> 'subcategory_idisnotnull' then
      raise exception 'Index public.% has an incompatible predicate; expected subcategory_id IS NOT NULL, found %.',
        expected.index_name, actual_predicate;
    end if;
  end loop;
end;
$product_index_definitions$;

-- Maintain the new table's updated_at on its own writes. No product trigger is
-- installed, so NULL subcategory_id can never remove legacy JSON attributes.
do $subcategory_timestamp_function$
declare
  function_oid oid := to_regprocedure('public.hfd_subcategories_touch_updated_at()');
  existing_function record;
begin
  if function_oid is null then
    execute $create_function$
      create function public.hfd_subcategories_touch_updated_at()
      returns trigger
      language plpgsql
      set search_path = ''
      as $touch$
      begin
        new.updated_at := pg_catalog.now();
        return new;
      end;
      $touch$
    $create_function$;
  else
    select p.prorettype, l.lanname, p.prosecdef, p.provolatile, p.proconfig,
           pg_catalog.regexp_replace(pg_catalog.lower(p.prosrc), '[[:space:]]+', '', 'g') as normalized_source,
           pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_arguments
    into existing_function
    from pg_proc p
    join pg_language l on l.oid = p.prolang
    where p.oid = function_oid;

    if existing_function.prorettype <> 'trigger'::regtype
       or existing_function.lanname <> 'plpgsql'
       or existing_function.prosecdef
       or existing_function.provolatile <> 'v'
       or not coalesce(existing_function.proconfig @> array['search_path=""']::text[], false)
       or existing_function.normalized_source <> 'beginnew.updated_at:=pg_catalog.now();returnnew;end;'
       or existing_function.identity_arguments <> '' then
      raise exception 'Function public.hfd_subcategories_touch_updated_at() already exists with an incompatible definition or security configuration; it was not replaced.';
    end if;
  end if;
end;
$subcategory_timestamp_function$;

do $subcategory_timestamp_trigger$
declare
  existing_trigger record;
begin
  select tgtype, tgfoid, tgenabled, tgqual, tgnargs, tgargs,
         tgconstraint, tgnewtable, tgoldtable, tgisinternal
  into existing_trigger
  from pg_trigger
  where tgrelid = 'public.subcategories'::regclass
    and tgname = 'hfd_subcategories_touch_updated_at';

  if found then
    if existing_trigger.tgisinternal
       or existing_trigger.tgtype <> 19
       or existing_trigger.tgfoid <> to_regprocedure('public.hfd_subcategories_touch_updated_at()')
       or existing_trigger.tgenabled <> 'O'
       or existing_trigger.tgqual is not null
       or existing_trigger.tgnargs <> 0
       or existing_trigger.tgargs <> ''::bytea
       or existing_trigger.tgconstraint <> 0
       or existing_trigger.tgnewtable is not null
       or existing_trigger.tgoldtable is not null then
      raise exception 'Trigger public.subcategories.hfd_subcategories_touch_updated_at exists but is not an enabled BEFORE UPDATE FOR EACH ROW trigger targeting public.hfd_subcategories_touch_updated_at() without a WHEN clause or arguments.';
    end if;
  else
    create trigger hfd_subcategories_touch_updated_at
      before update on public.subcategories
      for each row execute function public.hfd_subcategories_touch_updated_at();
  end if;
end;
$subcategory_timestamp_trigger$;

-- Keep normalized category/subcategory reads available to the storefront and
-- admin. Existing policies are not dropped or replaced.
alter table public.subcategories enable row level security;
grant select on public.subcategories to anon, authenticated;
grant insert, update, delete on public.subcategories to authenticated;

do $subcategory_policies$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'subcategories'
      and policyname = 'subcategories_public_read'
  ) then
    execute $policy$
      create policy subcategories_public_read on public.subcategories
      for select to anon, authenticated
      using (
        (is_active and exists (
          select 1 from public.categories c
          where c.id = category_id and c.is_active
        ))
        or public.hfd_has_role(array['admin']::text[])
      )
    $policy$;
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'subcategories'
      and policyname = 'subcategories_admin_all'
  ) then
    execute $policy$
      create policy subcategories_admin_all on public.subcategories
      for all to authenticated
      using (public.hfd_has_role(array['admin']::text[]))
      with check (public.hfd_has_role(array['admin']::text[]))
    $policy$;
  end if;
end;
$subcategory_policies$;

-- Refresh PostgREST's schema cache after the additive DDL commits.
notify pgrst, 'reload schema';

commit;
