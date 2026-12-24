# HFD — Full-stack handoff

This delivery extends the supplied HFD storefront rather than replacing its design.

## Implemented in this delivery
- Supabase browser client initialization using the existing publishable key.
- Real Supabase email/password signup and login; Google and Facebook OAuth calls through Supabase.
- Product catalogue loading from `public.products`, with the original static 71-product catalogue retained as a fallback.
- Admin dashboard at `/admin.html`, protected by the Supabase profile role and database RLS.
- Store logo updates in Admin → Settings → Store Logo; upload a PNG (up to 5 MB) from `M:\HDF\Logo`. The Node server must be running, and its `images` folder must be writable.
- Database-driven categories and subcategories with full admin CRUD, images, active status and guarded deletion.
- Product create/update/delete, active/hidden status, price, stock quantity, colour variants, size variants, CM/M measurement units, gallery URLs and image uploads to `hfd-product-media`.
- Permanent, database-generated product IDs that admins cannot supply or change.
- One-click import of the existing 71 catalogue items into Supabase.
- User-scoped wishlist and cart persistence, including one cart row per product/colour/size variant.
- Top Selling homepage section above Shop by Category, backed by real order-item sales with an honest newest-product fallback.
- Quantity controls on product, cart and checkout with stock limiting, live totals and backend validation.
- Database-backed checkout with order-item snapshots, readable order numbers, duplicate-submission protection and an expanded admin orders view.
- Repeatable database migrations for the full upgrade.
- First-admin owner bootstrap instructions and a dedicated upgrade guide at `docs/DATABASE-DRIVEN-UPGRADE.md`.
- Preserved existing AI chat, room designer and visual-search backend code.
- Added an administrator-managed ambient music queue with direct audio URLs, secure 25 MB MP3/WAV/OGG uploads, and a shared customer player. Apply `supabase/migrations/202612170002_music_management.sql` and `supabase/migrations/202612170003_music_url_queue.sql`.

## Required before the live store is production-ready
Follow `docs/ADMIN-FIRST-ADMIN-AND-SETUP.md`. The database migrations and first-admin role assignment must be executed by the project owner. Google and Facebook credentials must be configured in Supabase. Confirm stock, shipping, payment provider, tax, return policy and customer contact details before accepting orders. Payment gateway integration is not included in the supplied source and must not be assumed active.

## Local run
Node.js 20+:
```bash
npm install
npm test
npm start
```
The site can be run from any folder; the server resolves the project root from `server/app.js` rather than the old `Downloads` path. On Windows you can also double-click `start-hfd.cmd` in the project root, which changes into its own folder and starts the server automatically.

`npm start` now opens `http://127.0.0.1:3000` in the default browser automatically. It is duplicate-safe and verifies both the AI Studio jobs API and music upload route before reusing an existing HFD process; for a stale HFD process, stop only that verified instance with `npm run stop`, then start again. Set `HFD_NO_BROWSER=1` in `server/.env` to keep the launcher headless. Use `npm run doctor` for a read-only diagnosis. Port-conflict handling and the local-server troubleshooting checklist are in `docs/LOCAL-SERVER-STABILITY.md`.

## Private configuration
The supplied project archive already contained `server/.env`; it has been retained for the owner's local environment. It contains private credentials. Do not upload this ZIP to a public repository, send it to third parties, or publish the `.env` file. Rotate any key if this archive has been shared outside your trusted team. Browser `supabase/config.js` contains only the public publishable key; the database RLS policies are essential.

## Ambient music
After applying both music migrations, open **Admin Dashboard → Music Management** to add direct HTTPS MP3/WAV/OGG URLs or attach multiple MP3/WAV/OGG files (25 MB maximum each). Uploads are signature-checked, previewable, and added to the queue only after the private Supabase upload and database insert both succeed. The private `hfd-music` bucket is configured by the migration; public playback uses short-lived signed URLs for active, published tracks. Use **Delete** to remove a URL or its uploaded Storage file. Playlist assignment is not required. YouTube, Spotify, SoundCloud, and webpage URLs are rejected.

Music starts only after a visitor chooses **Enable Music** or presses Play. The player remembers consent, volume, mute, current track, and position, and refreshes the queue between tracks. HFD uses traditional multi-page navigation, so the browser unloads the audio element while changing pages; the next page restores the saved position and attempts normal browser playback. Autoplay restrictions may pause that resume, in which case the visitor must press Play. Seamless, uninterrupted playback across page loads is not guaranteed.

## Verification performed for this handoff
- Automated project tests pass.
- JavaScript syntax checks pass for the newly changed files.
- Local HTTP checks return 200 for the homepage/admin dashboard and `/api/health`.
- External OAuth, live Supabase SQL execution, real image upload, payment flow and physical-device browser testing require owner credentials and deployment environment; they are not claimed as completed.
