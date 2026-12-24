# HFD Upgrade Report — 2026-12-03

Scope: storefront, admin dashboard, shared navigation, visual search entry
points, notifications, checkout/delivery messaging, shipping configuration and
non-destructive backup. Existing branding, data, accounts, RLS and storage were
preserved.

## Files changed

### New files

- `assets/css/hfd-premium.css` — warm beige/cream/charcoal/bronze design layer,
  refined typography, cards, buttons, sticky category sidebar, larger animated
  notifications, social-icon rotation and reduced-motion handling.
- `assets/js/hfd-shell.js` — shared storefront shell: curated primary/mobile
  navigation, camera visual-search entry point, sticky/collapsible category
  sidebar, active category highlighting, cart/wishlist counter animations.
- `docs/LIVE-CONFIG-AND-LAUNCH-CHECKLIST.md` — Supabase, Google, Facebook,
  email, shipping, visual-search and cleanup instructions.
- `docs/UPGRADE-REPORT-2026-12-03.md` — this report.
- `backups/hfd-live-export-2026-12-03T21-27-04.json` — non-destructive logical
  export of the live rows and storage path listing.

### Updated files

- `assets/js/store.js` — server-date delivery estimate, longer/pausable
  notifications, camera entry point, richer search matching, checkout shipping
  notes.
- `assets/js/admin.js` — category fallback from existing products when the
  `categories` table is unavailable; derived categories are never written as
  real category ids.
- `assets/js/hfd-supabase.js` — validated Google/Facebook OAuth request and
  Google account chooser.
- `assets/js/social-auth-ui.js` — honest, actionable provider/redirect/popup
  errors instead of silent failure.
- `server/app.js` — `/api/shipping-settings` now returns `server_date`; order
  estimate is recalculated from the database `created_at` and persisted.
- `account.html` — order history cards with placed date, total, payment status,
  delivery address and estimate; clearer order-placed confirmation.
- `checkout.html` — estimate copy now says 28 calendar days from the date the
  order is placed.
- `login.html`, `register.html` — realistic social sign-in note.
- All 38 storefront HTML pages — `hfd-premium.css` loaded after `store.css`;
  `hfd-shell.js` loaded before `store.js`.

Storefront pages updated: `about`, `accessories`, `account`, `ai`, `arm-chair`,
`bed`, `bedroom`, `bench`, `blog-detail`, `blog`, `cart`, `checkout`,
`children-bedrooms`, `coffee-table`, `console`, `contact`, `dining-chair`,
`dining-room`, `dining-table`, `index`, `lighting`, `living-room`, `login`,
`mirrors`, `nightstand`, `not-found`, `ottomans`, `outdoor`, `poufs`, `product`,
`register`, `shop`, `side-table`, `sofa`, `table-lamp`, `tv-units`,
`vases-pots`, `wishlist`.

## Implemented

- Premium visual system with warm palette, editorial serif headings, polished
  cards/buttons/forms, subtle shadows and responsive spacing.
- Header navigation now carries HFD logo, text search, camera visual search,
  Home, Shop, AI Room Designer, About, Contact, Login/My Account, Favorites and
  Cart live counters.
- Left category sidebar on shop/collection pages: Bedroom, Children Bedrooms,
  Living Room, Dining Room, Outdoor; sticky on desktop, collapsible on mobile,
  active highlight and “Shop all” link.
- Camera visual-search entry point added to every storefront search control.
  Existing upload/camera, preview, remove and confirm flow retained. Only real
  HFD catalogue products can be displayed, and an unconfigured provider returns
  HTTP 503 with an explicit message.
- Notifications: larger, higher contrast, iconized, animated, hover-pausable,
  longer defaults for errors, capped stack and mobile-readable layout.
- Social shortcut icons rotate on hover/focus/touch-open and stop under
  `prefers-reduced-motion`.
- Checkout already collected full name, phone, email, governorate, city/area,
  street, building, optional apartment/floor, full address, delivery notes,
  optional geolocation and payment method. The upgrade adds server-date estimate
  messaging and clearer shipping notes.
- Delivery estimate is 28 calendar days from the order’s database creation
  timestamp and is shown in checkout, confirmation, My Account and admin orders.
- Shipping fees are calculated per governorate before confirmation, included in
  the automatic total, validated by the backend, and saved on the order.
- Admin category selector uses live categories/subcategories when present and
  falls back to distinct values already stored on products. Category ids are
  only written when they are real database ids.
- Permanent product ID display is read-only in admin; new ids are assigned by
  the database and edits never send a replacement id.
- Account order history redesigned as readable cards with estimate and address.

## Database changes

No tables were dropped, no project reset, no account/auth changes and no
destructive cleanup. One live configuration row was corrected:

- `public.shipping_settings` (`id = default`): 27 governorate zones with initial
  fees, 28-day ETA text, standard delivery option, EGP currency,
  `free_shipping_threshold = 25000`, `default_fee = 0`.

A timestamped backup was exported before any future cleanup. The pending
`202612050001_database_driven_upgrade.sql` migration is **not applied** live
because no database owner/CLI/DB password is available in this environment.

## Tests and verification

- `npm test` — 44/44 passing.
- `node --check` — passed for every modified JavaScript file.
- Browser-verified:
  - curated header navigation and active state;
  - camera button opens search with the visual-search menu ready;
  - text search returns a real live product;
  - sticky category sidebar and active category highlight;
  - premium toast styling and social-icon rotation;
  - visual-search preview/remove/confirm and explicit 503 provider message;
  - checkout shows 28 governorate options, Cairo/Giza fees, automatic total and
    the server-date estimate;
  - invalid governorate rejected with HTTP 400 before order creation;
  - `/api/shipping-settings` returns 27 zones, Cairo fee 120 and `server_date`.
- Not verified here (requires owner-side config or a physical device):
  real Google/Facebook login, Gmail confirmation delivery, camera capture
  permission prompt, payment completion, authenticated admin screens, a real
  order creation end to end, and an actual mobile viewport screenshot.

## Remaining owner actions

1. Apply the categories/product migration with a database owner (additive, no
   reset).
2. Configure Supabase Site URL, redirect allow-list and email templates; re-test
   confirmation with a new Gmail account.
3. Enable and test Google and Facebook providers using the exact console values
   in `docs/LIVE-CONFIG-AND-LAUNCH-CHECKLIST.md`.
4. Review the initial governorate fee table and free-shipping threshold with the
   delivery partner.
5. Configure `VISUAL_SEARCH_ENDPOINT` and `VISUAL_SEARCH_API_KEY` to activate
   recognition.
6. Approve the backup and cleanup plan before any products/orders/cart cleanup.
7. Decide whether the three current live products are placeholders; if they are
   removed, keep the product-ID sequence intact so ids are never reused.
