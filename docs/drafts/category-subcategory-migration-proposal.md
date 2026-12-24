# Category/subcategory additive migration proposal

**Status: review draft only.** No database connection was made, and no SQL was
executed or applied. Do not treat either SQL file as production-ready. The
live schema and application consumers must be re-verified before any rollout.

## Files

- [Migration draft](./category-subcategory-additive-migration-DRAFT.sql)
- [Read-only post-deployment checks](./category-subcategory-post-deployment-verification-DRAFT.sql)

## Proposed scope and safety

The migration draft adds `public.subcategories` only when absent and adds the
nullable `products.subcategory_id` only when absent. It keeps existing
`categories` rows and IDs intact, verifies rather than replaces the validated
`products.category_id` foreign key, and adds a parent FK plus product-to-child
FKs using `ON DELETE RESTRICT`. Existing FKs are checked by source and
referenced columns, update/delete actions, match mode, validation state, and
deferrability; a conflicting constraint name or definition raises an exception.

The product-to-child composite FK additionally checks that a product's selected
subcategory belongs to its selected category. The new column is nullable and
has no backfill. The script does not insert categories/subcategories, change
legacy product values, deactivate categories, modify `attributes`, or install a
product sync trigger. Therefore an existing product with a NULL child link
cannot lose `attributes.subcategory` due to this migration.

The migration contains no product/category data `INSERT`, `UPDATE`, or
`DELETE`; it does not rewrite legacy category values or attributes, delete or
replace existing category rows, or drop/replace existing policies or
constraints. It keeps the existing `products.category_id` relationship and
requires `products.subcategory_id` to remain a nullable UUID.

The draft also adds case-insensitive, per-parent uniqueness for child name and
slug, lookup/sort indexes, active/sort fields, timestamps and an `updated_at`
trigger, plus RLS/grants for the normalized child table. Existing indexes are
checked for table, access method, uniqueness, validity, key columns or
expressions, and partial-index predicate before reuse. The timestamp function
is created only if its signature is absent; if present, its return type,
language, body, volatility, security mode, and fixed search path must match.
The existing timestamp trigger is checked for enabled BEFORE UPDATE row
semantics, the exact function target, and absence of a WHEN clause or arguments.
Unexpected definitions fail rather than being replaced.

Preflight checks stop if the expected tables, UUID types, or validated category
FK are missing. The existence check for `public.hfd_has_role(text[])` is only a
prerequisite and **does not establish that the RLS policies are safe**. Before
any deployment, the database owner/security reviewer must inspect the actual
live definition and effective privileges and verify all of the following:

- The helper derives roles only from a trusted, server-controlled role source;
  users cannot assign or alter their own role through table grants, policies,
  API paths, or caller-controlled claims.
- For the policy call `hfd_has_role(ARRAY['admin'])`, authorization is scoped
  to the current request identity (`auth.uid()`), checks only the requested
  trusted roles, and cannot return true based on an unauthenticated or
  caller-selected identity. Review behavior when `auth.uid()` is NULL.
- Because `required_roles` is caller-supplied text, verify that arbitrary
  direct/RPC calls cannot turn the helper into an authorization bypass or
  expose sensitive role information; the policies themselves must continue to
  pass the fixed `ARRAY['admin']` value.
- If `SECURITY DEFINER` is used, the owner is a trusted non-login/controlled
  role with only the necessary access, the function uses a fixed safe
  `search_path` (and schema-qualified object references), and it does not
  expose a role-escalation or data-disclosure path. If it is not
  `SECURITY DEFINER`, verify that its invoker permissions and profile-table
  RLS behavior work without recursion or unintended access.
- The function's volatility, language, body, owner, and referenced objects are
  reviewed—not inferred from its name or existence.
- Effective `EXECUTE` privileges are intentional for `anon` and
  `authenticated`, because the new read/admin policies invoke the helper.
  Inspect explicit and inherited grants (including default `PUBLIC` execute),
  revoke excess grants if appropriate through a separately reviewed change,
  and verify no untrusted role can replace the function or its dependencies.
- Review every existing `public.subcategories` policy and the effective table
  grants as well. This draft never drops or replaces a policy; PostgreSQL
  permissive policies combine with OR, so a pre-existing broad policy can
  defeat the intended role checks even when this helper is safe. The draft
  skips an existing policy with either expected name and does not certify its
  definition.

The read-only verification SQL reports the helper definition, security
attributes, and effective `EXECUTE` status for `anon` and `authenticated`;
those outputs still require human security review. The migration does not
attempt to infer or certify authorization safety.

The transaction makes the DDL atomic if an error occurs before commit. The
policy setup is additive: it does not drop existing policies. Nothing in this
draft migrates data values.

### Statement groups and why they are safe

1. **Transaction and preflight block:** checks that the already-reviewed
   `categories`/`products` tables, UUID identifiers, and validated,
   non-deferrable `products.category_id -> categories.id` FK with `NO ACTION`
   on update and `RESTRICT` on delete still exist. It checks only that
   `hfd_has_role(text[])` exists; existence is not authorization validation.
   It raises an error instead of repairing or guessing an unexpected schema.
2. **`CREATE TABLE IF NOT EXISTS subcategories`:** creates an empty normalized
   child table with UUID ID, parent ID, text metadata, active state, order, and
   timestamps. It does not insert or edit category rows. The following shape
   check refuses a partial/unexpected pre-existing table.
3. **Parent FK block:** adds `subcategories.category_id -> categories.id` with
   `ON DELETE RESTRICT`; an existing incompatible FK causes an error, never a
   drop/replace.
4. **Unique/index statements:** enforce case-insensitive child slugs/names per
   parent, support the composite FK, sorting, and product lookups. Before
   creating or reusing each named index, its table, btree method, uniqueness,
   validity, key columns/expressions, and predicate are checked. Indexes add
   no classification data.
5. **Product column and FK/check block:** adds nullable UUID
   `products.subcategory_id`; existing rows remain NULL. The direct FK uses
   `ON DELETE RESTRICT`; the composite FK prevents a child from belonging to a
   different parent. A check disallows a non-NULL child with NULL
   `category_id`. The existing category FK is never changed.
6. **Timestamp function/trigger:** creates the helper only if the zero-argument
   signature does not exist; an existing helper must match the expected
   trigger-returning PL/pgSQL body and safe invoker/search-path settings or the
   migration stops without replacing it. An existing trigger must be an
   enabled BEFORE UPDATE row trigger on `subcategories` targeting that helper.
   No trigger touches products or legacy JSON.
7. **RLS/grants/policies:** allows public reads only for active children of
   active parents and allows admin management through the existing role
   helper. Existing policies are not removed.
8. **PostgREST notification and commit:** refreshes the API schema cache after
   the additive DDL succeeds.

## Three known live products: before/after preview

The proposed migration intentionally performs no product updates. All three
legacy category/subcategory values remain as supplied. Because
`subcategory_id` is absent before migration, its new value is NULL afterwards.
For 1001 and 1002, the audit did not state the actual `category_id` values;
those values are preserved unchanged rather than assumed. Product 1003's
confirmed NULL `category_id` remains NULL.

| Product | Before: legacy category / `attributes.subcategory` | Before `category_id` | After legacy values | After `category_id` | After `subcategory_id` | Review result |
|---|---|---|---|---|---|---|
| 1001 | `tables` / `side-table` | unchanged; value not supplied in audit | unchanged | unchanged | NULL | Known intended pair; no child row is seeded or linked automatically. |
| 1002 | `bedrooms` / `beds` | unchanged; value not supplied in audit | unchanged | unchanged | NULL | Known intended pair; no child row is seeded or linked automatically. |
| 1003 | `seating` / `arm-chair` | NULL | unchanged | NULL | NULL | Parent `seating` is absent from the confirmed live categories; leave unresolved and report it. Do not infer or assign a parent. |

This is the safe structural result, not a completed data migration. A separate
reviewed seed/backfill must decide which category and child records to create
and link. The existing admin UI can create dynamic taxonomy rows after the
application is made compatible.

## Unmatched legacy values

The repository's 71-product seed SQL is **not evidence that these products are
live**. Its distinct category/subcategory pairs include the following values
for which migration `202612070001_shop_by_items_hierarchy.sql` does not choose a
canonical child mapping (or leaves the legacy child without a child ID):

- `bedroom`: `bench`, `dresser`, `vanity`, `wardrobe`
- `accessories`: `basket`, `bowl`, `clock`, `cushion`, `decor`, `throw`, `tray`
- `dining-room`: `cart`
- `living-room`: `cabinet`, `shelf`
- `dining-room`: `cabinet`, `sideboard`
- `lighting`: `chandelier`, `pendant`, `sconce`
- `mirrors`: `mirror`
- `tv-units`: `tv`

`living-room / table` is conditionally routed using product-name text
(`coffee`, `side`, `console`, `dining`) in that migration. That heuristic is
not an approved mapping rule and should be reviewed per product, not treated
as a safe global mapping. Even when a parent is inferred, leaving the child
unmapped would make the old trigger's behavior destructive on update.

For the **confirmed live** inventory, the audit supplied only `side-table`,
`beds`, and `arm-chair`; these are recognizable intended pairs. However,
`seating` is not present in the confirmed category rows, and the proposed
schema-only migration creates no child records, so none of these will be
assigned a new `subcategory_id` by this draft. The post-deployment read-only
report query lists actual unresolved product labels without guessing.

## Rollback and data preservation

Before commit, a failed transaction rolls back its DDL. After a successful
deployment, rolling back by dropping the new table/column can destroy
subcategory records or product links written by the updated application.
Prefer a forward fix or leave unused additive schema in place.

If a later rollback is unavoidable, first stop writes and export/back up
`subcategories`, `products.category_id`, `products.subcategory_id`,
`products.category`, and `products.attributes` (including
`attributes.subcategory`). Do not drop the table/column until all new references
and any newer taxonomy metadata are preserved and the application no longer
depends on them. This draft itself does not change legacy values, but future
application/backfill changes may.

## Consumer review and required application work

The SQL structures are compatible with normalized category tables, but the
current application is not fully dynamic. Required work before enabling
arbitrary categories:

- **Admin category/subcategory CRUD:** `assets/js/admin.js` writes normalized
  `categories` and `subcategories`, which aligns with this schema. Its preferred
  `public.category` projection is an optional read path; it falls back to the
  normalized tables. Ensure the UI loads only real rows for CRUD and surfaces
  RLS/constraint errors.
- **Product create/update APIs:** `server/app.js` resolves values through the
  fixed `assets/js/hfd-categories.js` tree and rejects categories outside the
  seven-item catalogue. Validate category and subcategory IDs/slug against
  live normalized rows, enforce parent-child consistency and active-state
  policy, and accept dynamic children. Preserve existing legacy text when an
  update omits a new child; current payload construction deletes
  `attributes.subcategory` whenever no canonical child is resolved.
- **Excel import/template:** `server/app.js` and
  `server/services/product-excel.js` start from the fixed canonical catalogue,
  filter unknown rows, and validate against the seven categories. Make the
  database hierarchy the source for template dropdowns and import validation,
  including dynamically added values. Review Excel named-range/column handling
  for more categories than the current fixed list.
- **Storefront category navigation:** `assets/js/hfd-shell.js` can consume
  runtime categories, but `assets/js/store.js` still uses fixed canonical
  category lists/aliases in category cards and filters. Use normalized active
  categories/subcategories as the source, preserving legacy category strings
  as a compatibility fallback.
- **Product detail links:** `product.html?id=...` is already ID-based. Keep it
  that way; use the live parent/child labels for breadcrumbs and generic
  `shop.html?category=...&subcategory=...` URLs for dynamic taxonomy rather
  than requiring a dedicated HTML page per child.
- **AI Designer filters:** `assets/js/ai-designer.js` derives filters from the
  loaded products' text values. Use resolved live category/subcategory IDs and
  labels so dynamic values work consistently and stale legacy text does not
  create duplicate filters.
- **`public.category` compatibility table:** current `assets/js/admin.js`,
  `assets/js/hfd-supabase.js`, and `server/app.js` try this projection first,
  but each has a normalized-table fallback. The inspected consumers do not
  prove it is required. This proposal therefore does not create it; if a future
  consumer proves it necessary, review it as a separate migration.

## Read-only post-deployment verification

Use the statements in
[the verification SQL draft](./category-subcategory-post-deployment-verification-DRAFT.sql)
only after deployment. They inspect columns/FK actions, preview products
1001-1003, list unresolved legacy values, detect invalid parent-child links,
and verify indexes. The queries make no writes and were not executed here.

## Readiness gate

Before production use, independently re-check the live schema, FK names/types,
RLS behavior and grants; review generated SQL with the database owner; decide
and approve any category/subcategory seed/backfill mapping; implement and test
the frontend/backend changes above; and take a recoverable database backup.
