-- READ-ONLY VERIFICATION QUERIES - do not run as part of the migration.
-- These queries make no writes. Run only after an approved deployment.

-- 1. Confirm required columns exist and remain nullable/defaulted as expected.
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'subcategories' and column_name in
      ('id', 'category_id', 'name', 'slug', 'is_active', 'sort_order', 'created_at', 'updated_at'))
    or (table_name = 'products' and column_name in ('category_id', 'subcategory_id'))
  )
order by table_name, ordinal_position;

-- 2. Confirm parent/product foreign keys are validated and use RESTRICT.
select
  conrelid::regclass as source_table,
  conname,
  confrelid::regclass as target_table,
  pg_catalog.pg_get_constraintdef(oid) as definition,
  convalidated,
  condeferrable,
  condeferred
from pg_constraint
where contype = 'f'
  and conrelid in ('public.subcategories'::regclass, 'public.products'::regclass)
  and (
    confrelid = 'public.categories'::regclass
    or confrelid = 'public.subcategories'::regclass
  )
order by source_table::text, conname;

-- 2a. Inspect the full helper definition and ACLs used by the RLS policies.
-- Presence and effective EXECUTE alone do not establish authorization safety;
-- review the body, owner, role source, identity scoping, search_path, and
-- explicit/default PUBLIC grants against the checklist in the proposal.
select
  p.oid::regprocedure as signature,
  pg_catalog.pg_get_userbyid(p.proowner) as function_owner,
  l.lanname as language,
  p.prosecdef as security_definer,
  p.provolatile as volatility,
  p.proconfig as function_settings,
  pg_catalog.pg_get_functiondef(p.oid) as full_definition,
  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
  coalesce((
    select pg_catalog.array_agg(
      case when acl.grantee = 0 then 'PUBLIC'
           else grantee.rolname end || ':' || acl.privilege_type
        || case when acl.is_grantable then ':grantable' else '' end
      order by acl.grantee, acl.privilege_type
    )
    from pg_catalog.aclexplode(
      coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
    ) acl
    left join pg_roles grantee on grantee.oid = acl.grantee
  ), array[]::text[]) as effective_acl_entries
from pg_proc p
join pg_language l on l.oid = p.prolang
where p.oid = to_regprocedure('public.hfd_has_role(text[])');

-- 2b. Review all subcategory policies: permissive policies combine with OR.
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename = 'subcategories'
order by policyname;

-- 2c. Confirm the timestamp trigger's timing, event, row level, and function.
select
  t.tgname,
  pg_catalog.pg_get_triggerdef(t.oid, true) as trigger_definition,
  t.tgtype = 19 as is_before_update_row_trigger,
  t.tgfoid = to_regprocedure('public.hfd_subcategories_touch_updated_at()') as targets_expected_function,
  t.tgenabled = 'O' as enabled_for_origin,
  t.tgqual is null as has_no_when_clause,
  t.tgnargs = 0 and t.tgargs = ''::bytea as has_no_arguments,
  t.tgconstraint = 0 as is_not_a_constraint_trigger,
  t.tgnewtable is null and t.tgoldtable is null as has_no_transition_tables,
  not t.tgisinternal as is_user_trigger
from pg_trigger t
where t.tgrelid = 'public.subcategories'::regclass
  and t.tgname = 'hfd_subcategories_touch_updated_at';

-- 3. Preview the three audited products. Legacy values and current category
-- IDs should be unchanged; subcategory_id is expected to remain NULL until an
-- explicitly reviewed mapping/backfill is approved.
select
  p.id,
  p.category as legacy_category,
  p.attributes ->> 'subcategory' as legacy_subcategory,
  p.category_id,
  p.subcategory_id,
  c.slug as referenced_category_slug,
  s.slug as referenced_subcategory_slug,
  (p.attributes ->> 'subcategory') is not null as legacy_subcategory_preserved
from public.products p
left join public.categories c on c.id = p.category_id
left join public.subcategories s on s.id = p.subcategory_id
where p.id in ('1001', '1002', '1003')
order by p.id;

-- 4. Report unresolved legacy product labels without guessing aliases. Rows
-- stay in products.category and attributes.subcategory; this result is a
-- review queue, not a deletion or migration instruction.
select
  p.category as legacy_category,
  p.attributes ->> 'subcategory' as legacy_subcategory,
  count(*) as product_count,
  pg_catalog.array_agg(p.id order by p.id) as product_ids
from public.products p
left join public.subcategories s
  on s.id = p.subcategory_id
 and s.category_id = p.category_id
where nullif(pg_catalog.btrim(p.attributes ->> 'subcategory'), '') is not null
  and (
    p.category_id is null
    or p.subcategory_id is null
    or s.id is null
  )
group by p.category, p.attributes ->> 'subcategory'
order by p.category, p.attributes ->> 'subcategory';

-- 5. Find dangling or mismatched normalized links. Expected result: no rows.
select
  p.id,
  p.category_id,
  p.subcategory_id,
  s.category_id as subcategory_parent_id
from public.products p
left join public.subcategories s on s.id = p.subcategory_id
where (p.subcategory_id is not null and s.id is null)
   or (p.subcategory_id is not null and p.category_id is distinct from s.category_id)
   or (p.subcategory_id is not null and p.category_id is null)
order by p.id;

-- 6. Verify named indexes against their expected complete key/predicate
-- shapes. A false definition_matches value or missing row needs review.
with expected as (
  select * from (values
    ('subcategories_category_slug_key', 'subcategories', true,
      array['category_id', 'lower(slug)']::text[], null::text),
    ('subcategories_category_name_key', 'subcategories', true,
      array['category_id', 'lower(name)']::text[], null::text),
    ('subcategories_category_id_id_key', 'subcategories', true,
      array['category_id', 'id']::text[], null::text),
    ('subcategories_category_sort_idx', 'subcategories', false,
      array['category_id', 'sort_order', 'name']::text[], null::text),
    ('products_subcategory_id_idx', 'products', false,
      array['subcategory_id']::text[], 'subcategory_id IS NOT NULL'),
    ('products_category_subcategory_idx', 'products', false,
      array['category_id', 'subcategory_id']::text[], 'subcategory_id IS NOT NULL')
  ) as definitions(index_name, table_name, expected_unique, expected_keys, expected_predicate)
),
actual as (
  select
    e.*,
    idx.oid as index_oid,
    i.indrelid,
    i.indisunique,
    i.indisvalid,
    i.indisready,
    i.indislive,
    i.indnatts,
    i.indnkeyatts,
    i.indpred,
    i.indisprimary,
    am.amname,
    case when i.indexrelid is not null then array(
      select pg_catalog.pg_get_indexdef(i.indexrelid, keys.key_no, true)
      from generate_series(1, i.indnkeyatts) as keys(key_no)
      order by keys.key_no
    ) end as actual_keys,
    pg_catalog.pg_get_expr(i.indpred, i.indrelid, true) as actual_predicate,
    pg_catalog.pg_get_indexdef(i.indexrelid) as index_definition
  from expected e
  left join pg_class idx
    on idx.relnamespace = 'public'::regnamespace
   and idx.relname = e.index_name
  left join pg_index i on i.indexrelid = idx.oid
  left join pg_am am on am.oid = idx.relam
)
select
  index_name,
  table_name,
  index_definition,
  actual_keys,
  actual_predicate,
  (
    index_oid is not null
    and indrelid = to_regclass('public.' || table_name)
    and amname = 'btree'
    and indisunique = expected_unique
    and indisvalid
    and indisready
    and indislive
    and not indisprimary
    and indnatts = cardinality(expected_keys)
    and indnkeyatts = cardinality(expected_keys)
    and actual_keys = expected_keys
    and (
      (expected_predicate is null and indpred is null)
      or (
        expected_predicate is not null
        and indpred is not null
        and pg_catalog.lower(pg_catalog.regexp_replace(actual_predicate, '[[:space:]()]', '', 'g'))
            = pg_catalog.lower(pg_catalog.regexp_replace(expected_predicate, '[[:space:]()]', '', 'g'))
      )
    )
  ) as definition_matches
from actual
order by table_name, index_name;
