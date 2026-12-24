# HFD Live Configuration and Launch Checklist

This document lists the settings that must be applied in the Supabase
dashboard and the provider consoles. Nothing in this file changes the database
or exposes a secret.

Project: `https://hcvlcrfunwcifcxhclvn.supabase.co`

## 1. Supabase authentication URLs

Open **Supabase Dashboard → Authentication → URL Configuration**.

### Site URL

Use the real storefront origin (no page name, no trailing slash):

| Environment | Site URL |
| --- | --- |
| Local development | `http://localhost:3000` |
| Production | `https://your-hfd-domain.example` |

Replace the production value with the final HFD domain before launch.

### Redirect URLs

Add every origin/page that can receive an auth redirect:

```
http://localhost:3000/**
http://127.0.0.1:3000/**
https://your-hfd-domain.example/**
```

Remove old localhost entries, old project URLs and any previous-project domains
that are no longer used. The storefront requests
`<current page origin>/account.html` as its redirect target, so the allow-list
must include `/account.html` on each origin.

### Email confirmation template

Open **Authentication → Email Templates → Confirm signup**.

- The confirmation button/link must use `{{ .ConfirmationURL }}`.
- Do not replace it with a hard-coded localhost or old-project URL.
- Keep the HFD wording and branding.

Repeat the same check for **Reset password** and **Magic link** templates.

### Why Gmail confirmation showed “This site can't be reached”

A confirmation email built with an old `localhost` or previous-project link
cannot resolve on a phone or another computer. Updating **Site URL** and the
**Redirect URLs**, then re-sending a new confirmation email, fixes the link.
Test with a brand-new account after saving the settings.

## 2. Google sign-in

1. In **Google Cloud Console → APIs & Services → Credentials**, create an OAuth
   client ID of type **Web application**.
2. Add the authorised JavaScript origin:
   `https://hcvlcrfunwcifcxhclvn.supabase.co`
3. Add the authorised redirect URI:
   `https://hcvlcrfunwcifcxhclvn.supabase.co/auth/v1/callback`
4. Copy the client ID and client secret.
5. In **Supabase → Authentication → Providers → Google**, enable the provider,
   paste the client ID and secret, and save.
6. Add the storefront `/account.html` URL to the Supabase redirect allow-list
   (section 1).
7. Test with a new Google account in a private window.

The storefront now sends `prompt=select_account` so the visitor can choose the
correct Google account.

## 3. Facebook sign-in

“This feature is currently unavailable” means Supabase is not allowed to use
Facebook for this project, or the Meta app is incomplete. It is not a storefront
CSS/JavaScript problem.

1. In **Meta for Developers → My Apps**, create/select the HFD app.
2. Add the **Facebook Login** product.
3. In **Facebook Login → Settings → Valid OAuth Redirect URIs**, add:
   `https://hcvlcrfunwcifcxhclvn.supabase.co/auth/v1/callback`
4. In **App Settings → Basic**, set the app domain to the HFD domain and add
   the privacy-policy URL. Complete any Data Use Checkup / app-review items Meta
   requires.
5. Copy the **App ID** and **App Secret**.
6. In **Supabase → Authentication → Providers → Facebook**, enable the provider,
   paste the App ID and App Secret, and save.
7. Keep the app in **Live** mode after Meta approves the permissions, or add
   test users while it is in development mode.
8. Add the storefront `/account.html` URL to the Supabase redirect allow-list
   (section 1).
9. Test with a new Facebook account in a private window.

Until both console settings and Supabase provider settings are complete, the
storefront shows an honest error and suggests email/password instead of
pretending social login works.

## 4. Shipping configuration (already corrected live)

The live `shipping_settings` row was malformed (three shifted zones with zero
fees). It now contains the 27 Egyptian governorates with an initial fee table:

| Band | Governorates | Initial fee |
| --- | --- | --- |
| Cairo / Giza | Cairo, Giza | EGP 120 |
| Alexandria / Delta / Canal | Alexandria, Qalyubia, Dakahlia, Sharqia, Gharbia, Monufia, Beheira, Kafr El Sheikh, Damietta, Port Said, Ismailia, Suez | EGP 140–210 |
| Upper Egypt / Frontier | Faiyum, Beni Suef, Minya, Asyut, Sohag, Qena, Luxor, Aswan, Red Sea, New Valley, Matrouh, North Sinai, South Sinai | EGP 180–360 |

- `free_shipping_threshold` is `25000` EGP.
- `default_fee` is `0`; a governorate must be selected before checkout can be
  submitted.
- Fees are configurable from **Admin → Shipping** or the
  `PUT /api/admin/shipping-settings` endpoint.
- The server validates the governorate, recalculates the fee and total, and
  stores the governorate, zone id, fee and estimate on the order.

Review the initial fees with the delivery partner before launch. No shopping
flow assumes free shipping.

## 5. Delivery estimate

- The server calculates `estimated_delivery_date` as **28 calendar days from the
  order's database `created_at` timestamp**.
- After insert, the server re-reads `created_at` and updates the estimate so it
  cannot be shifted by the browser clock or request pre-processing time.
- The estimate is stored on the order and repeated in the shipping address
  snapshot.
- It appears on the confirmation, in My Account order history and in the admin
  order view.
- The 28-day value is a constant in `server/app.js` (`estimatedDeliveryDate`)
  and `assets/js/store.js` (`ESTIMATED_DELIVERY_DAYS`) so it can be made
  configurable later.

## 6. Visual search

The storefront already supports photo-library upload and camera capture with
preview, retake/remove and confirm. Recognition is intentionally disabled until
a provider is configured.

Add to `server/.env`:

```
VISUAL_SEARCH_ENDPOINT=https://your-visual-search-provider.example/search
VISUAL_SEARCH_API_KEY=...
VISUAL_SEARCH_TIMEOUT_MS=45000
```

The provider must accept a multipart field named `image` and return:

```json
{ "matches": [{ "productId": "existing-hfd-product-id" }] }
```

Until then `POST /api/visual-search` returns HTTP 503 with an explicit
“not activated yet” message. Only products that already exist in the HFD
catalogue can be returned.

## 7. Data backup and cleanup (approval required)

A non-destructive export was written to:

```
backups/hfd-live-export-2026-12-03T21-27-04.json
```

It contains the current rows of `products`, `profiles`, `orders`, `order_items`,
`cart_items`, `wishlist_items`, `shipping_settings`, `ai_*` tables and a storage
path listing. `auth.users` is not exposed through the REST API; export it from
the Supabase dashboard if password/account history is required.

Current live counts:

| Table | Rows |
| --- | --- |
| products | 3 |
| profiles | 3 |
| orders | 0 |
| order_items | 0 |
| cart_items | 2 |
| wishlist_items | 0 |
| ai_designs / ai_conversations / ai_messages | 0 |
| shipping_settings | 1 |

No destructive cleanup has been executed. The proposed cleanup, after owner
approval, is:

```sql
-- Run only after a fresh backup and explicit owner approval.
begin;

delete from public.order_items;
delete from public.orders;
delete from public.cart_items;
delete from public.wishlist_items;
delete from public.products;

-- Do NOT restart or reset the products id sequence. New products must receive
-- brand-new permanent ids and old ids must never be reused.

commit;
```

Preserved by this plan:

- schema, constraints, indexes and RLS policies
- categories / subcategories (once the pending migration is applied)
- accounts, `auth.users`, profiles and roles
- storage buckets and existing files
- shipping settings

Sales figures are derived from orders, so clearing orders resets sales to zero
without dropping a table. There are currently no separate sales or test-payment
tables in the live project.

## 8. Pending database migration

The live project does not yet have the `categories` / `subcategories` tables or
the newer product columns. The admin now falls back to the distinct
`products.category` values that already exist, so the product form remains
usable. Apply the migration when a database owner is available:

```
supabase/migrations/202612050001_database_driven_upgrade.sql
```

Until it is applied, category/subcategory ids cannot be stored and permanent
product ids rely on the existing live `products` table definition. Do not reset
the project to apply it; run the migration additively.
