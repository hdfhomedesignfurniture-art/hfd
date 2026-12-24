# HFD database-driven upgrade — apply, configure and verify

This guide covers the additive database-driven upgrade and the category read model used by the storefront and admin.

The migration is **additive and idempotent**. It never resets the database and never deletes products, customers, profiles, orders or order items. Existing product IDs such as `#1005` are preserved.

---

## 1. What the upgrade adds

| Area | Change |
| --- | --- |
| Categories | New `categories` and `subcategories` tables with admin-only RLS, public active-only reads, image, description, sort order and active flag. |
| Category read model | `public.category` projects normalized category rows for storefront/admin reads; triggers keep it in sync with `categories` and `subcategories`. |
| Category seeds | Existing storefront categories are inserted if missing. Products are linked to category rows using their existing `products.category` text. Legacy text is kept in sync by a trigger. |
| Product IDs | `hfd_product_id_seq` plus a trigger issue permanent `#1000+` IDs. Admins cannot supply or change an ID. Existing IDs are retained and deleted IDs are never reused. |
| Measurement | `products.size_value` (numeric) and `products.size_unit` (`CM` or `M`), separate from the S/M/L/XL variant list in `products.attributes.sizes`. |
| Cart | `cart_items.item_key` allows one row per product + colour + size variant. Existing duplicate rows are merged first. `id`, `unit_price` and `created_at` are added. |
| Orders | `idempotency_key` (unique when present), readable `order_number`, `admin_note`, `city`, `discount` and `shipping_status`. Historical orders receive stable legacy numbers. |
| Order items | Snapshot columns `product_image`, `subtotal`, `sku`, `size_unit`, `category_name` and `product_details`. |
| Top Selling | `public.hfd_top_selling(limit)` aggregates units sold from non-cancelled, non-refunded orders and exposes no customer data. |

---

## 2. Before you run SQL

1. Take a Supabase backup: **Dashboard → Database → Backups**, or export the `products`, `profiles`, `orders` and `order_items` tables.
2. Confirm you are in the correct Supabase project. The project URL must match `SUPABASE_URL` in `server/.env`.
3. Do **not** run `202612040001_seed_hfd_catalogue.sql` unless you intentionally want to add the 71-item demo catalogue. It is not required for this upgrade.
4. Keep `server/.env` and any secret/service-role key out of screenshots and chat messages.

---

## 3. Apply the migrations in Supabase

Open **Supabase Dashboard → SQL Editor → New query**. Run these files in this exact order, one file per query:

1. `supabase/migrations/202612010001_initial_hfd_schema.sql`
2. `supabase/migrations/202612020001_storefront_admin.sql`
3. `supabase/migrations/202612030001_production_readiness.sql`
4. `supabase/migrations/202612050001_database_driven_upgrade.sql`
5. `supabase/migrations/202612060001_account_addresses_skus.sql`
6. `supabase/migrations/202612070001_shop_by_items_hierarchy.sql`
7. `supabase/migrations/202612080001_centralized_category_and_flexible_size.sql`

Steps for each file:

1. Open the file in a text editor and copy its **entire** contents.
2. Paste it into the SQL Editor.
3. Click **Run** and wait for “Success”.
4. Run the verification query below before moving to the next file.

If a project already has one of these migrations applied, skip that file. Re-running is safe, but skipping saves time.

### Verification query

Run this after the seventh migration:

```sql
select 'categories' as item, count(*)::text as value from public.categories
union all
select 'category read model', count(*)::text from public.category
union all
select 'subcategories', count(*)::text from public.subcategories
union all
select 'products', count(*)::text from public.products
union all
select 'products missing category link', count(*)::text
  from public.products where category_id is null
union all
select 'product size units', string_agg(distinct size_unit, ', ')
  from public.products
union all
select 'orders', count(*)::text from public.orders
union all
select 'order items', count(*)::text from public.order_items
union all
select 'products missing SKU', count(*)::text
  from public.products where sku is null or btrim(sku) = ''
union all
select 'saved addresses', count(*)::text from public.addresses;
```

Expected:

- `categories` includes the seven active canonical parents plus any kept legacy rows (which are inactive).
- `subcategories` includes exactly the fourteen canonical children: Poufs, Sofa, Arm Chair, Dining Chair, Ottomans, Bench, Beds, Nightstands, Console, Side Table, Coffee Table, Dining Table, Table Lamp, Vases & Pots.
- `products` is unchanged from before the migration.
- `products missing category link` may be greater than zero only for products whose legacy `category` was empty. Open **Admin → Products** and assign those products a category.
- `product size units` contains `CM` and/or `M`, never a null.
- `products missing SKU` is `0`; every product has a permanent `HFD-######` SKU.
- `saved addresses` starts at `0` and grows only for signed-in customers.

Confirm the exact Shop by Items hierarchy:

```sql
select c.sort_order, c.name as category, coalesce(
  string_agg(s.name, ', ' order by s.sort_order) filter (where s.id is not null),
  '(none)'
) as subcategories
from public.categories c
left join public.subcategories s
  on s.category_id = c.id and s.is_active
where c.is_active
group by c.id, c.sort_order, c.name
order by c.sort_order;

-- These should return 0 active legacy room rows.
select count(*) as active_legacy_categories
from public.categories
where is_active
  and lower(slug) in (
    'bedroom','living-room','dining-room','children-bedrooms',
    'outdoor','lighting','accessories','table','tv-unit','mirror'
  );
```

The first query should list exactly: Seating, Bedrooms, TV Units, Mirrors, Tables, Side Boards, Decoration, with the children shown in the delivery report.

Check the new objects directly:

```sql
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'cart_items'
order by ordinal_position;

select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'orders'
order by ordinal_position;

select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'order_items'
order by ordinal_position;
```

Confirm RLS is still enabled:

```sql
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('categories','subcategories','products','cart_items','orders','order_items');
```

Every row should show `rowsecurity = true`.

### If the migration reports an error

The file starts with `begin;` and ends with `commit;`, so a failed run rolls back as a whole. Fix the reported cause and run the whole file again. Do not run only the second half.

Most likely causes:

- A previous partial run created a constraint with a different name. The file already handles the known product/subcategory and size constraints; if a different custom constraint conflicts, inspect it in **Database → Tables** and remove only that conflicting constraint.
- A category name/slug already exists with different capitalisation. The unique indexes use `lower(...)`, so the seed inserts skip duplicates.

---

## 4. Configure Supabase Auth and Gmail/Google redirects

These settings are external to the code and must be set by the project owner.

### 4.1 Supabase URL configuration

In **Supabase Dashboard → Authentication → URL Configuration**:

- **Site URL**: your final HTTPS site, for example `https://hfd.example.com`.
- **Redirect URLs**: add every origin and page used by the site, for example:

```text
https://hfd.example.com
https://hfd.example.com/**
http://localhost:3000
http://localhost:3000/**
```

Keep the Supabase callback URL available while testing Google login.

### 4.2 Google Cloud Console

In **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client IDs** (the Web application client used by Supabase):

- **Authorised JavaScript origins**:
  - `https://<project-ref>.supabase.co`
  - `https://hfd.example.com`
  - `http://localhost:3000`
- **Authorised redirect URIs**:
  - `https://<project-ref>.supabase.co/auth/v1/callback`

Then in **Supabase → Authentication → Sign In / Providers → Google**:

1. Enable Google.
2. Paste the Google **Client ID** and **Client secret**.
3. Save.

The frontend calls `supabase.auth.signInWithOAuth` and passes an absolute `redirectTo` for the current page. After confirmation, Supabase appends the session to the redirect URL, so the link must be listed in **Redirect URLs**.

### 4.3 Gmail confirmation-link behaviour

Do not disable email verification. Instead:

1. In **Authentication → Email Templates → Confirm signup**, keep the confirmation link using `{{ .ConfirmationURL }}`.
2. The application passes `emailRedirectTo` as an absolute page URL (for example `https://hfd.example.com/account.html`) when signing up.
3. Add that exact origin to **Redirect URLs**.
4. Send a real test signup to a Gmail address, open the message in Gmail, and confirm that the link lands on the live site rather than `localhost`.

If a Gmail link still points at `localhost`, the Site URL or Redirect URLs are wrong, or the account was created before those settings were saved. Create a new test account after saving the settings.

---

## 5. What to verify in the admin dashboard

Open `/admin.html` with an admin account.

### Categories

1. Go to **Categories**.
2. Add a category with name, slug, description, image and active status.
3. Add a subcategory under that category.
4. Edit the category and subcategory.
5. Deactivate/reactivate both.
6. Try deleting a category that has products: it must be blocked with a clear message.
7. Try deleting a category that has subcategories: it must be blocked.
8. Delete an empty category or subcategory: confirm the dialog, then verify it disappears.

Public pages read only active categories and subcategories. Inactive categories remain visible in admin.

### Products

1. Click **Add New Product**.
2. Confirm there is **no editable product-ID field** on a new product.
3. Choose a category, then confirm the subcategory list filters to that category.
4. Set a size value and unit (`CM` or `M`), plus any S/M/L/XL variants in **Sizes**.
5. Save. The success message must show the database-assigned ID such as `#1006`.
6. Edit the product and confirm the ID is read-only and does not change.
7. Set the product **Inactive**, save, and confirm it is hidden on the storefront but still visible in admin.
8. Confirm the product appears on the correct storefront collection and product page after activation.

### Orders

1. Open **Orders**.
2. Confirm the table shows order number, customer name/email/phone, date, products, address, total, payment, shipping method and status.
3. Use search and the status/payment filters.
4. Click **View details** and verify items, variants, images, snapshot totals, notes and address.
5. Change status/payment and confirm the change persists after refresh.

---

## 6. Storefront verification

1. **Top Selling** appears above **Shop by Category** on the homepage.
2. With no orders, the section shows an honest newest-product fallback and says so.
3. After real orders exist, the section shows products ranked by units sold.
4. Product, cart and checkout quantity controls accept only whole numbers of 1 or more.
5. The `+` button stops at available stock; `−` stops at 1.
6. Typing `0`, a decimal or text resets to a valid value with a message.
7. Line totals, subtotal, shipping and order total update immediately.
8. Cart quantities survive a refresh and a sign-in.
9. Checkout cannot submit a duplicate order. A repeated submission with the same idempotency key returns the existing order instead of creating another.
10. Invalid, fractional, zero and over-stock quantities are rejected by `/api/orders` even if the browser is bypassed.

---

## 7. Automated test coverage

Run:

```bash
npm test
```

The suite includes assertions for:

- Core schema, RLS and customer role trigger.
- No service-role key in browser configuration.
- Production-readiness and database-driven migrations.
- Categories, permanent ID trigger, order snapshots and idempotency.
- Dynamic admin category selects and no client-supplied product ID.
- Top Selling positioned above Shop by Category.
- Absolute auth redirect helpers.

The current suite passes **36/36**.

---

## 8. Remaining owner actions and known limitations

- **The SQL migration must be applied manually.** The supplied environment has no database password, Management API token, Supabase CLI, `psql` or Docker, so the agent cannot execute DDL remotely.
- Before the migration is applied, the server and admin UI fall back to the older schema. In that mode:
  - Category CRUD is unavailable.
  - Order-item snapshots and database-level idempotency are not persisted.
  - Duplicate submissions are still blocked within the running server process, but not across multiple server processes.
  - The numeric measurement field is not persisted.
- **Google OAuth and Gmail delivery are external.** Follow section 4 and test with a new account.
- **Payment processing is not included.** Cash-on-delivery is recorded as unpaid. Do not treat order creation as payment.
- **Two placeholder links remain in `about.html`**: `YOUR_GOOGLE_PLAY_LINK` and `YOUR_APP_STORE_LINK`. Replace them with the real store listings.
- Existing products with no legacy category (`#1003` in the current live data) need a category assigned in admin.
- The 71-product demo seed is optional and is not applied automatically.
- Test the final HTTPS domain, email delivery, image upload and checkout on a real device before launch.
