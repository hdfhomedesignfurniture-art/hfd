# HFD production setup — required owner actions

This archive contains the storefront integration, Supabase authentication wiring, admin dashboard, product CRUD, public product-image storage and cart/wishlist database tables. It cannot activate a live Supabase project or OAuth providers without the project owner's actions and credentials.

## 1. Apply database migrations in order

In Supabase Dashboard → SQL Editor, run these files in order:

1. `supabase/migrations/202612010001_initial_hfd_schema.sql`
2. `supabase/migrations/202612020001_storefront_admin.sql`
3. `supabase/migrations/202612030001_production_readiness.sql`
4. `supabase/migrations/202612050001_database_driven_upgrade.sql`
5. `supabase/migrations/202612060001_account_addresses_skus.sql`
6. `supabase/migrations/202612070001_shop_by_items_hierarchy.sql`

The first migration enables RLS and creates the profiles, products, orders, wishlist and AI tables plus the `hfd-product-media` and `hfd-ai-private` buckets. The second adds per-user cart storage. The third adds shipping settings and cart option snapshots. The fourth adds database-driven categories/subcategories, permanent product IDs, measurement units, variant-aware cart rows, order idempotency, readable order numbers and item snapshots. The fifth adds permanent human-readable product SKUs, the customer saved-address book with owner-only RLS, order-item SKU snapshots and verified-email claiming of guest orders. The sixth enforces the exact Shop by Items hierarchy (Seating, Bedrooms, TV Units, Mirrors, Tables, Side Boards, Decoration and their fourteen children), maps existing products onto it and deactivates the legacy room rows without deleting them.

All six files are additive and safe to re-run. They never reset the database and never delete products, customers or orders. If your project already ran one or more of these files, skip it and continue with the next file. See `docs/DATABASE-DRIVEN-UPGRADE.md` for the complete upgrade, verification and Google Auth instructions.

## 2. Create the first administrator safely

1. Create your own account through the HFD website's Register page.
2. In Supabase Dashboard → Authentication → Users, copy the UUID for that account.
3. As the project owner, execute this one-time SQL in SQL Editor, replacing the UUID:

```sql
update public.profiles
set role = 'admin'
where id = 'YOUR_AUTH_USER_UUID';
```

4. Sign in to the website and open `/admin.html`.

Never expose a service-role/secret key in browser code. Never accept an admin role from public signup metadata. The dashboard checks the signed-in user's protected `profiles.role`, and RLS independently blocks non-admin product writes and media uploads.

## 3. Import catalogue and manage inventory

Open `/admin.html`, choose **Import existing 71-product catalogue**, then edit each product's stock count, prices, colours and gallery. This seeds the current website catalogue into Supabase while retaining its existing product IDs. The import initializes stock to zero intentionally: enter verified stock counts before accepting sales. Admin image uploads use the public `hfd-product-media` bucket.

## 4. Supabase Auth provider configuration

In Authentication → URL Configuration, set the local site URL (for example `http://localhost:3000`) and add your deployed site URL to Redirect URLs.

For Google and Facebook OAuth, enable each provider in Authentication → Sign In / Providers and enter the credentials issued by Google Cloud and Meta. The site buttons call Supabase OAuth; they are not simulated.

## 5. Server secrets and AI

Copy `server/.env.example` to `server/.env`. Add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (server-side secret key only), and `OPENAI_API_KEY` if you want HFD AI chat/room design. Configure `VISUAL_SEARCH_ENDPOINT` and `VISUAL_SEARCH_API_KEY` for visual search. Never commit `.env`.

## 6. Run locally

Node.js 20+:

```bash
npm install
npm test
npm start
```

Open `http://localhost:3000`.

## Important production checks

- Configure Supabase Auth email templates, SMTP, rate limits and allowed redirect URLs.
- Set real Google Play / Apple App Store links and business contact/social URLs where placeholders remain.
- Configure and test payment processing before enabling paid checkout. Do not treat a client-side cart or an order insert as a payment.
- Confirm stock counts, delivery rates, tax/accounting and return policies with the business owner.
- Test OAuth redirects on the final HTTPS domain and camera upload on physical iOS/Android devices.
- The project has existing AI chat, room-design and visual-search endpoints. They remain dependent on the provider credentials described above.
