# HFD — Database-driven product catalogue

## What changed
- The storefront no longer ships a hardcoded JavaScript product catalogue.
- `assets/js/hfd-supabase.js` fetches active products from `public.products`.
- Category pages, featured products, product details, related products, wishlist/cart lookups, and the AI room designer use the fetched catalogue.
- The HFD chat backend now reads active product names, categories, prices, and descriptions from Supabase instead of reading a local JavaScript file.
- Admin product create/edit is persisted through the authenticated server endpoints `POST /api/admin/products` and `PATCH /api/admin/products/:id`. The browser never writes product rows and never holds the service-role key.
- Product images are uploaded to the public `hfd-product-media` storage bucket; the saved row records the public URLs.
- Every product gets a permanent SKU. When the SKU migration is applied the database generates it; on an un-migrated database the server derives and stores it in `attributes.sku` so products still work.
- Product Management includes **Download Excel Template** and **Import Excel**. The template is generated from the live category source (with the canonical hierarchy as fallback), includes Instructions and Categories & Subcategories worksheets, and adds dropdowns for Category, Subcategory and Status. Imports are previewed and validated before anything is saved, then saved in batches through the same authenticated product pipeline. Failed rows and image errors can be downloaded as an Excel error report.
- Product colour variants are managed in the admin product form (name, swatch/hex, optional variation SKU, active toggle, one main image and extra images per colour). Variants are stored in `products.attributes.color_variants` and their images in the public `hfd-product-media` bucket, so they work for new and existing products without a destructive schema change. The storefront swaps the product gallery when a colour is selected and the AI Studio passes the exact colour-specific catalogue photo to Gemini, flagging any colour that has no dedicated photo.
- The AI Room Designer is now the **HFD AI Creative Studio** (`ai.html`): Product Photography, Room Designer, Reference Transformation, 360° Product Content and Background Editor, plus My Designs history, compare/refine, downloads and a branded PDF presentation. Image generation is free by default: `auto` routes text-to-image to Pollinations Classic and photo edits to Stable Horde. Both need no payment or purchased credits. Optional paid Gemini remains available only when explicitly selected. Keys stay on the server (dashboard or `server/.env`); the browser never receives a key. Saved creations live in the private `hfd-ai-private` Storage bucket with metadata in `ai_creations`.
- The homepage hero is managed in Admin → **Hero Banner Ads**: desktop/mobile images, title, eyebrow, description, button label/destination, active toggle, ordering and optional start/end scheduling. The storefront fetches active, in-window banners from `/api/hero-banners` and falls back to the static hero when none exist.
- The original 71 catalogue records are supplied by the seed migration.

## Required Supabase steps
Apply the pending migrations in this order in Supabase Dashboard → SQL Editor (or with the Supabase CLI):

1. `supabase/migrations/202612050001_database_driven_upgrade.sql` — category tables, permanent product IDs, size columns, order snapshots.
2. `supabase/migrations/202612060001_account_addresses_skus.sql` — permanent `sku` column, SKU sequence and guard trigger.
3. `supabase/migrations/202612070001_shop_by_items_hierarchy.sql` — canonical Shop-by-Items category/subcategory hierarchy.
4. `supabase/migrations/202612080001_centralized_category_and_flexible_size.sql` — central `category` projection, ten subcategory fields and free-text `size_text`.
5. `supabase/migrations/202612090001_product_import_manual_sku.sql` — lets a new product keep a validated manual SKU from the Excel import while keeping SKUs permanent on update and enforcing `upper(sku)` uniqueness at the database level.
6. `supabase/migrations/202612100001_ai_studio_hero_banners_color_variants.sql` — `ai_creations` history with owner/admin RLS, `hero_banners` with public-read/admin-write RLS and scheduling checks, and a GIN index for `products.attributes.color_variants`.
7. `supabase/migrations/202612110001_hero_banners.sql` — independent `hero_banners` table, storage policies and scheduling constraints, fully decoupled from AI Studio.
8. `supabase/migrations/202612120001_product_size_variants.sql` — native `products.size_variants` JSONB column and GIN index for per-size labels, width/depth/height in cm, individual prices and availability. It backfills from `attributes.size_variants`, so the admin, product page, cart and checkout work before and after the migration.

If the original catalogue has not been seeded yet, also run `supabase/migrations/202612040001_seed_hfd_catalogue.sql`. It preserves existing rows with matching IDs (`ON CONFLICT DO NOTHING`), so admin-created or edited records are not overwritten.

Until these migrations are applied the app stays functional: the server omits missing optional columns, allocates `#1001`-style IDs itself, stores the SKU in `attributes.sku`, and the template/import falls back to the canonical category hierarchy. Colour variants and hero banners continue to work through `attributes` and the graceful `available: false` API responses. The native unique SKU index is the final database guard once migration 5 is applied; the server also re-checks SKUs before every import batch and never overwrites an existing product.

## Verify
1. Open Supabase → Table Editor → `products` and confirm the catalogue rows exist.
2. Start the project with `npm start` (or `npm run start:prod` where applicable).
3. Open the storefront and check Home, category pages, and a product details link.
4. In Admin Dashboard. create a product with an image. It should appear in the admin list immediately and on the storefront after the page reloads, with a permanent SKU.
5. Edit the product and save; confirm the change appears in Supabase, the admin list and the storefront. The SKU must remain unchanged.
6. Download the Excel template from Product Management and confirm it contains Products, Instructions and Categories & Subcategories worksheets plus the Category/Subcategory/Status dropdowns.
7. Fill in one product per category (including TV Units, Mirrors and Side Boards with a blank subcategory), use Import Excel, review the preview totals, confirm, then check that the new products appear in Supabase and on the storefront with images and SKUs.
8. Add one invalid parent/child pair and one duplicate SKU to the workbook; the preview must mark them invalid and download the Import Error Report with row numbers and reasons.
9. Edit a product's structured colours, add a main image and an extra image for one colour, save, then select that colour on the storefront product page. The gallery must switch to the colour-specific images.
10. Open Admin → Hero Banner Ads, create a banner with desktop (and optional mobile) images, preview it, reorder/enable/disable it, and confirm the homepage carousel shows only active, in-window banners.
11. Open `ai.html`, run a room design with a catalogue product and colour, then check the result, compare slider, products used, download and PDF presentation. The history appears under My Designs for signed-in users.
12. Ensure the server `.env` contains `SUPABASE_URL` and `SUPABASE_SECRET_KEY` so product writes, AI chat, AI Studio and hero banners can reach their services. AI image generation works out of the box with the free `AI_IMAGE_PROVIDER=auto` route; add `STABLEHORDE_API_KEY` (optional free key) or `GEMINI_API_KEY` (paid option) only if you want them. Keys can also be saved from Settings → AI Image Generation, which writes `server/.data/ai-settings.json` on the server. Never expose these values to browser code.

## Automated verification
`npm test` covers template generation, worksheet contents, dropdown named ranges, workbook parsing, error reports, route protection, admin UI markup, the Gemini provider configuration, AI Studio tools/prompting/colour variants, hero banner API protection, and the AI Studio/hero migration. Live end-to-end verification against Supabase can be run with:

```bash
node scripts/verify-product-import-e2e.js
```

It signs in as the configured administrator, downloads the template, previews 12 rows (8 valid, 4 invalid), imports in batches, verifies the real Supabase rows and public read access for all seven categories, downloads the error report, creates and edits a manual product to confirm its SKU never changes, checks pre-existing products are untouched, then deletes only the test products it created. You can also run it with `npm run verify:import`.

## Important
- Keep Supabase Row Level Security enabled. The existing policies allow public reads of active products and authenticated administrator reads; product writes go through the server, which verifies the caller's administrator role.
- Never put the Supabase secret/service-role key in browser files.
- If the product table is empty before running the seed migration, the storefront will correctly show no products rather than silently using a hardcoded fallback.
- Hero banners and AI Studio history require their migrations before they can store data. Until then `/api/hero-banners` and `/api/ai-studio/creations` return `available: false` instead of failing, and the homepage keeps the static hero.
- Free image generation: Pollinations Classic allows one image every 45 seconds per server IP and is text-to-image only; Stable Horde is a shared free queue that supports image-to-image but can take several minutes. The studio reports those limits and never replaces a failure with a fake image or a paid fallback. Gemini (paid) requires a billed quota on the configured `GEMINI_API_KEY`; per-minute throttles are retried automatically with backoff and `Retry-After`, while daily/free-tier quota exhaustion (including a daily `limit: 0` when billing is off) is reported as a quota/billing problem instead of retrying. Check `GET /api/health` for the active provider, routing, model and usage counters.
