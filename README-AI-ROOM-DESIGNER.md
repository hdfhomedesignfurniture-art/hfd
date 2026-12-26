# HFD AI Room Designer — setup and deployment

This project keeps the existing HFD storefront and adds `ai.html` as a new page. The frontend is plain HTML/CSS/vanilla JavaScript and reuses `assets/js/products.js`, `assets/js/store.js`, the current product detail routes, and the existing cart/wishlist localStorage formats.

## Run locally

Requirements: Node.js 20 or newer and the dependencies declared in `package.json`. The fal provider uses the already-installed `@fal-ai/client` for queue status, results, and cancellation.

1. Open a terminal in the `HFD` project folder.
2. Copy `server/.env.example` to `server/.env`.
3. (Optional) Add private keys to `server/.env`. The default free providers need **no key and no payment**:

   ```env
   AI_IMAGE_PROVIDER=auto
   # Optional: a free Stable Horde account key raises queue priority.
   STABLEHORDE_API_KEY=
   # Optional paid fallback, only used when explicitly selected in the dashboard.
   GEMINI_API_KEY=
   # Optional paid fal.ai image-edit provider; never put this in frontend code.
   FAL_KEY=
   FAL_IMAGE_MODEL=fal-ai/nano-banana-2/edit
   # Optional Cloudflare testing provider; never selected by auto.
   CLOUDFLARE_ACCOUNT_ID=
   CLOUDFLARE_API_TOKEN=
   CLOUDFLARE_AI_DAILY_REQUEST_LIMIT=5
   ```

4. Start the site:

   ```bash
   node server/app.js
   ```

5. Open `http://localhost:3000/ai.html`.
6. In the admin dashboard, open **Settings → AI Image Generation** to choose a provider, test the connection and optionally save a key. Saved keys are written to `server/.data/ai-settings.json` (mode `0600`) on the server only.

Keys must remain on the server. Never put them in `ai.html`, `assets/js/ai-designer.js`, `server/.env.example`, or any other public asset. The server excludes `/server/` from static-file serving and never returns a saved key to the browser (only a masked hint such as `••••7890`).

## AI image generation

The designer submits an authenticated generation job only after a trusted click on **Generate**. Opening the studio, restoring saved state, uploading files, selecting a view, or editing a refinement note does not submit a generation job. Retries are staged first and submitted only after another **Generate** click; image-generation POSTs are not automatically retried. The server validates the user, inputs and selected HFD products, stores private inputs, and returns a job ID; a separate persistent worker calls the provider registry in `server/services/ai-image.js`, saves the generated result and updates the job. The browser displays persisted stage updates and can restore the job after a refresh or navigation. Provider choice and model are pinned when the job is queued. Idempotency keys prevent duplicate job creation after repeated clicks or an uncertain client connection. A customer-initiated retry creates a new attempt and may incur provider-managed usage.

### Providers

| Provider | Cost | Key | Text-to-image | Image-to-image | Input reference images |
| --- | --- | --- | --- | --- | --- |
| `auto` (default) | Free | None | Stable Horde | Cloudflare when configured, otherwise Stable Horde | Cloudflare accepts up to four images; Stable Horde accepts one |
| `stablehorde` | Free | Optional | Yes | Yes | One image; cannot receive the floor plan and selected product photos together |
| `gemini` | Paid | Required | Yes | Yes | Up to six images are sent inline |
| `meltflex` | Paid | Required | No | Yes | One image; room photo only |
| `fal` | Paid; fal account pricing applies | Required (`FAL_KEY`) | No | Yes | Room and selected HFD product references are sent inline |
| `cloudflare` | Optional testing; Cloudflare account quota/billing applies | Required (`CLOUDFLARE_API_TOKEN`) | No in HFD | Yes | One source/room image plus up to three selected product images |

The free providers are chosen because they do **not** require purchased credits or an automatically billed account:

- **Stable Horde** (`https://stablehorde.net/api/v2`) is a community-run free inference queue. The anonymous key `0000000000` requires no account or payment and supports both text-to-image and image-to-image. Background jobs can remain queued beyond an HTTP request timeout; the worker continues checking the same provider job, with backoff during status errors, until it completes, is cancelled, or the provider reports a terminal failure. Registering a free account key raises priority.
- **Gemini** remains available for operators who already pay for a billed Google project. It is never selected automatically, and an exhausted free quota is never hidden by silently switching to a paid call.
- **fal.ai Nano Banana 2 Edit** (`fal-ai/nano-banana-2/edit`) is an opt-in paid image-edit provider. It receives the room and selected HFD product references as private inline data URIs, submits one durable queue request, and the server copies the resulting image into HFD's private storage. fal's temporary result is configured with a one-hour expiry and private ACL; HFD downloads it using the server-side `FAL_KEY`. The integration requests a pricing estimate, but it is not a guaranteed or final bill; fal account pricing and actual usage remain authoritative. fal is not selected by `auto`; choose it explicitly in the admin provider setting. Video generation is not included.
- **Cloudflare Workers AI FLUX.2 Klein 4B** (`@cf/black-forest-labs/flux-2-klein-4b`) is the recommended free testing provider for uploaded 2D-to-3D room conversion. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` only in `server/.env`; the token needs Workers AI Read and Edit permissions and is never saved or returned by the admin settings API. When configured, `auto` uses Cloudflare for image-to-image requests and Stable Horde only as a fallback if Cloudflare is not configured. HFD keeps the room/source first, then each selected product image, and rejects requests exceeding four references or containing an invalid/missing selected image. Inputs are decoded and resized to fit within 512×512 before being sent as separate `input_image_0` through `input_image_3` multipart fields. HFD allows at most five requests per UTC day by default (`CLOUDFLARE_AI_DAILY_REQUEST_LIMIT`, configurable from 0 to 5) and persists its internal counter in `server/.data/cloudflare-ai-usage.json` across server restarts. The counter reserves a slot immediately before the actual image-inference POST; health, authentication and model-catalog checks and local validation do not consume it. A submitted POST counts even if Cloudflare rejects it with an HTTP error such as 401. A synchronous failure before submission releases the reservation; ambiguous network outcomes retain it to avoid duplicate spending. UTC rollover is applied on the next reservation, not by resetting the ledger at midnight. Cloudflare's 10,000-Neuron daily free allocation is shared across the account, so usage from other services also consumes it; Cloudflare remains the authority on quota and billing. Cloudflare does not retry quota failures and does not fall back to another provider.

If a free provider is rate-limited, overloaded, or its queue is too long, the API returns a specific retryable error. The studio does not fake a result or substitute a stock image.

### Room-reference fidelity and current limits

Room-design requests accept JPG, PNG, JPEG, WebP, HEIC, TIFF, BMP, SVG, PDF, DWG and DXF files up to 25 MB. The server renders original documents automatically: PDF.js renders every PDF page, extracts text and annotation data, and produces a bounded room-reference image; DXF is parsed with entity/layer/dimension/text extraction and rendered; DWG is parsed by the bundled LibreDWG WASM converter, including actual entities, layers and embedded thumbnails whenever available. Raster formats are normalized by Sharp. The extracted text, dimensions, annotations, layer names and CAD metadata are included as authoritative source context in the room-design prompt. No manual export or conversion is required before upload.

The server validates the room boundary, requested Front/Top/Side view, and each selected product image before generation. A selected colour without a matching product photo is rejected. Product-photo download failures are errors, not silent omissions. Provider input-image limits are enforced: Stable Horde and MeltFlex take one image, so they cannot process a room reference plus multiple product references in one request. Those requests are rejected rather than sent with partial references; select Gemini when its configured model and quota support the required images.

Generative image models cannot guarantee exact product identity, geometry, camera compliance, or absence of all text/watermarks. The prompt explicitly prohibits text, logos, signatures and watermarks, but the result is not independently vision-verified. `AbsoluteReality` is the configured Stable Horde model name, not a hardcoded image overlay; changing models requires an administrator configuration decision.

MeltFlex can be selected in the admin dashboard under **Settings → AI Image Generation**. It uses the existing room-photo upload and design prompt, and sends that photo to `https://www.meltflexai.com` for generation. Each design typically uses 10 credits from the HFD MeltFlex account; an active subscription and API key are required. Input images are sent inline, so the provider compresses images above 3.1 MB with `sharp` (if installed) or returns a clear size error. The key can be entered in admin settings or supplied as `MELTFLEX_API_KEY` in `server/.env`. MeltFlex is never used by `auto` and is not enabled by default.

fal.ai can be selected in the same admin provider setting, but its API key is intentionally not accepted or stored through the admin UI. Configure `FAL_KEY` in the server environment and restart the server and worker through the normal deployment process. `FAL_IMAGE_MODEL` defaults to `fal-ai/nano-banana-2/edit`; model changes must be compatible with the endpoint's input and output schema. fal submissions are not automatically retried because a timeout can leave the paid request's outcome uncertain.

The AI page also embeds the MeltFlex Furniture Visualizer at `https://widget.meltflexai.com/n7bZi-moBoYVQOsRM5pZoCXI`. The iframe runs directly in the visitor's browser and does not use the HFD API key or image-generation backend. Its MeltFlex embed account includes 10 free designs. For local testing, the embed must allow the `localhost` domain and the page must be opened at `http://localhost:3000/ai.html`; configure the production domain in MeltFlex before deployment.

### Configuration

Environment fallbacks in `server/.env` (the admin dashboard overrides them):

- `AI_IMAGE_PROVIDER` (default `auto`)
- `STABLEHORDE_API_KEY` (optional; blank uses the anonymous queue)
- `STABLEHORDE_MODELS` (default `AbsoluteReality`, comma-separated preferences)
- `STABLEHORDE_MAX_WAIT_MS` (default `300000`, clamped to 1–600 seconds for synchronous provider calls; durable jobs do not use this request-bound wait limit)
- `STABLEHORDE_DENOISING_STRENGTH` (default `0.6` for photo edits)
- `GEMINI_API_KEY`, `GEMINI_IMAGE_MODEL`, `GEMINI_IMAGE_FALLBACK_MODELS`, `GEMINI_MAX_ATTEMPTS`, `GEMINI_MAX_CONCURRENCY` (paid option only)
- `MELTFLEX_API_KEY` (optional; paid MeltFlex API key, kept server-side)
- `FAL_KEY` (optional; paid fal.ai key, environment-only and never returned to the browser)
- `FAL_IMAGE_MODEL` (default `fal-ai/nano-banana-2/edit`)
- `CLOUDFLARE_ACCOUNT_ID` (required for Cloudflare image editing; 32-character account ID)
- `CLOUDFLARE_API_TOKEN` (required for Cloudflare image editing; Workers AI Read and Edit permissions)
- `CLOUDFLARE_AI_DAILY_REQUEST_LIMIT` (default `5`, allowed range `0` to `5`)
- `AI_REQUEST_TIMEOUT_MS` (default `180000`)
- `AI_REQUESTS_PER_15_MIN` (default `8`)
- `PORT` (default `3000`)

The admin endpoints `GET/PUT /api/admin/ai-settings` and `POST /api/admin/ai-settings/test` require an authenticated administrator. `GET /api/health` exposes provider status, routing and usage counters but never a key. The admin **Settings → AI Provider Status (Experimental)** panel shows the same routing, per-provider readiness and the recent activity log.

### Usage log

AI activity is recorded as metadata-only JSON Lines in `server/.data/ai-usage.log` (mode `0600`, git-ignored). Entries include request/job/provider-job IDs, operation, timestamps, duration, provider/model, outcome, retry count, safe error metadata and a truncated SHA-256 reference for a signed-in user. Prompts, images, API keys and raw customer identifiers are never written. Set `AI_USAGE_LOG_DISABLE=1` to disable file logging, or `AI_USAGE_LOG_FILE=C:\path\to\ai-usage.log` to move it. For production, configure persistent log storage/collection for both the web process and worker; the experimental dashboard shows only the current process's recent entries.

### Quota, rate limits and retries

The server distinguishes the situations providers report so the studio never shows a misleading message:

- **Pollinations free limit (HTTP 402/429)** → retryable `rate` error explaining the 45-second limit and returning `Retry-After`/`retryAfterSeconds`.
- **Stable Horde queue/status** → durable jobs continue against the same provider job beyond the HTTP request lifetime. Provider rate limits and transient status-read errors use bounded backoff; explicit customer cancellation is sent to the provider when supported.
- **Overload, timeouts and network errors** → retried/retryable with a clear message.
- **Auth (401/403), bad requests, unsupported image-to-image and safety blocks** → reported immediately without retrying.
- **Gemini per-minute throttle** → retried with backoff, jitter and `Retry-After`; **daily/free-tier quota or `limit: 0`** is non-retryable and reported as a billing/quota problem.

Identical simultaneous Gemini requests are de-duplicated into one provider call. Usage counters are exposed through `GET /api/health` (`aiProvider.usage`). API keys are never logged.

### HEIC / HEIF

JPG, PNG and WebP are supported directly. HEIC/HEIF is accepted and converted to PNG when the optional `sharp` image processor is installed and the host's libvips build supports HEIF decoding. To enable it, run `npm install sharp` in this folder. Otherwise, the API returns a clear error and the customer can upload JPG/PNG/WebP instead.

## HFD product integration

The Shop This Look section uses the real `HFD_PRODUCTS` catalogue in `assets/js/products.js`. Product cards link to the existing `product.html?id=...` page. Add to Cart uses the current `hfd-cart` item structure (`key`, `id`, `color`, `size`, `qty`); Wishlist uses the existing `hfd-wishlist` product-ID array. Recommendations are labelled **AI-suggested HFD match** and are ranked using room type and selected style/preferences. They are not claimed to be exact visual matches from computer-vision analysis.

## Saved designs and account linkage

Saved AI Studio creations are linked to the authenticated Supabase user through `public.ai_creations` and the private `hfd-ai-private` Storage bucket (`supabase/migrations/202612100001_ai_studio_hero_banners_color_variants.sql`). The server resolves the user from the existing HFD Supabase session's `Authorization: Bearer <access_token>` header, and every list/get/download/delete query is scoped to that user ID. RLS policies provide a second layer of protection. Generation jobs and saved designs require a signed-in account.

Apply both the AI Studio migration and the job migration below to the live Supabase project before generation and saved designs work in production. They are additive and do not modify existing catalogue or order data.

## Separate HFD Designer photo and floor-plan workflows

The `hfd-designer.html`, `hfd-designer-photo.html`, and `hfd-designer-floor-plan.html` pages use the separate `/api/designer/*` service, not the AI Studio job tables. The current schema is defined by `supabase/migrations/202612250001_hfd_designer_new_architecture.sql`; the follow-up `supabase/migrations/202612250002_hfd_designer_persistence.sql` creates any missing Designer tables and adds missing columns without dropping tables, rows, policies, or other HFD data. It covers the four project/asset/room/generation tables plus the access and subscription tables referenced by the application.

The floor-plan page automatically restores the most recently active project from session storage after a refresh, using authenticated `GET /api/designer/projects/{id}` to restore its preview, room geometry, configurations, and selected products. There is no customer-facing saved-project picker; the saved-project APIs and stored project data remain intact. Room PATCH updates, including each room's palette and exact selected hex colors, are scoped by room, project, and authenticated user.

Predefined palette selections and custom colors are included in room configuration persistence and generation requests. The native color picker supports up to six custom colors per room; generation prompts include the selected hex values, including separately for each room in multi-room requests. Photo workflow color preferences are saved in the authenticated photo project's metadata with `PATCH /api/designer/projects/{id}` and restored from that project after refresh. Floor-plan color controls require an active room, and only reliable room polygons are selectable.

Before applying the follow-up migration, inspect `information_schema.columns`, `pg_policies`, and table row counts in the target Supabase project, and take a database backup. Apply it in staging first, then apply only the reviewed Designer migration SQL in production. Do not use a bulk migration push when `202612240001_remove_legacy_hfd_designer.sql` is pending; that legacy removal migration is explicitly out of scope and must remain unapplied. Existing partial tables with missing ownership or relationship values require manual review/backfill before they can safely serve existing rows. The migration does not infer owners or rewrite those rows. Without the required Designer schema, APIs return `DESIGNER_SCHEMA_PENDING`.

The storefront/admin category tables are a separate dependency: apply `202612050001_database_driven_upgrade.sql` and then `202612080001_centralized_category_and_flexible_size.sql` (after their documented prerequisites) to create the normalized category tables and the `public.category` read model. `products.category` remains the legacy text value synchronized with the normalized category IDs; it is not a replacement for the category-management schema.

Photo and floor-plan generation returns an accepted job immediately instead of keeping the browser request open while the free provider queue runs. The page polls `GET /api/designer/generations/{id}` for the completed preview or a visible failure. The generation runs in the web-server process, so keep that process running until the job finishes.

### Permanent AI project deletion

Apply `supabase/migrations/202612200001_ai_project_deletion.sql` followed by `supabase/migrations/202612220001_ai_project_deletion_outbox.sql` through the project's normal Supabase migration workflow before enabling permanent project deletion. The first migration grants owner-scoped row deletion; the second adds the atomic database delete and durable private-file cleanup queue. The existing AI project-file worker processes and retries queued cleanup jobs. The server reports a migration-required error rather than deleting the project if the required outbox functions are unavailable.

## Durable AI generation jobs

The job table, owner-only read policy, idempotency constraint and atomic worker-claim function are defined in `supabase/migrations/202612150001_ai_generation_jobs.sql`. Apply it after the AI Studio migration using the Supabase SQL editor or the project's normal migration workflow. It references the existing `profiles` and `ai_creations` tables and reuses the private `hfd-ai-private` bucket; it does not add an HFD credit ledger or expose the service-role key to the browser. For durable fal queue recovery after a worker restart, apply `supabase/migrations/202612160001_fal_provider_job_recovery.sql`, then apply `supabase/migrations/202612160002_prevent_duplicate_ai_job_claims.sql`. Apply `supabase/migrations/202612170001_ai_generation_job_trace_metadata.sql` for validated auth session IDs, correlation IDs, allowlisted source-page paths and retry-parent IDs on new jobs. The latest migrations prevent a second worker from claiming a still-leased queued job and add trace metadata without changing existing jobs. They create no new job table.

`npm start` starts the web server and one AI Studio worker using the same environment and credentials. Keep one worker until `supabase/migrations/202612160002_prevent_duplicate_ai_job_claims.sql` has been applied; after that, multiple workers can safely claim separate jobs. If your hosting platform runs workers separately, keep a continuously supervised worker process alongside the web server:

```bash
npm start
npm run worker:ai-studio
```

The web server queues jobs and the workers claim them with database row locking and renewable leases. Without a running worker, jobs remain queued. The workers resume supported Stable Horde and fal queue requests and saved intermediate results, and they do not automatically resubmit an image request whose outcome is uncertain, to avoid duplicate provider usage. Customers can explicitly retry a failed job.

Persisted stages are `queued`, `analyzing`, `searching_products`, `preparing_prompt`, `generating_image`, `processing_image`, `saving_result`, `completed`, `failed` and `cancelled`. The browser checks active jobs every three seconds and backs off during transient connection errors; it displays the worker's saved stage message rather than inventing a percentage.

Input images are stored privately for job recovery. HEIC/HEIF sources are converted to JPEG before storage when `sharp` and its decoder support the format; unsupported images fail with a visible error. Provider results and final creations remain in the existing private bucket.

No HFD-side credits are reserved or refunded: provider-managed billing/credits remain authoritative. A retry or a provider request that succeeded before a worker interruption can still consume provider usage; the job UI warns before a customer retries.

The job queue and row security have automated static and provider-mock tests, but deployment still requires applying the migrations and running both supervised processes. Validate authenticated job creation, customer isolation, persistence and cancellation against the production Supabase project before launch.

## Security and production notes

- Keep the API key in server environment variables only.
- Serve the website over HTTPS in production.
- Configure an authenticated customer session, per-user quotas, persistent job tracking, the always-on worker and private image storage before public launch.
- The current demo login is not identity verification; do not treat it as production authentication.
- The default free providers are rate-limited community services. Review their terms, availability and content policies before enabling the feature for customers, and keep the queue timeout realistic. If you enable Gemini, review Google's pricing, model availability and data terms first.
- Sample room and inspiration imagery are remote Unsplash image URLs, consistent with the existing site's use of remote furniture photography. Replace them with approved HFD-owned/licensed images if required by your brand.

## Tests

Run:

```bash
npm test
```

Tests cover serving the new page and existing homepage, health status, API validation, the required designer workspace controls, authenticated job submission, job migration ownership/idempotency/claim invariants, provider routing, mocked Pollinations/Stable Horde responses, queue/rate-limit handling, admin key masking and admin authorization. The suite does not call a live provider or a production Supabase project, so it is deterministic and free.

## Visual product search from the website search bar

The shared HFD search dialog includes a camera shortcut on every page that has the existing search button. Customers can choose an existing photo or invoke the device camera (where supported), preview it, remove/replace it, and confirm it. Existing text search and product search behavior remain unchanged.

The visual-search frontend posts the confirmed image to `POST /api/visual-search`. Recognition is deliberately not simulated. To activate real visual matching, configure these server-only variables in `server/.env`:

- `VISUAL_SEARCH_ENDPOINT`: HTTPS endpoint for your chosen visual-search service.
- `VISUAL_SEARCH_API_KEY`: private bearer token for that service.
- `VISUAL_SEARCH_TIMEOUT_MS`: optional request timeout (default 45000).

The configured provider must accept a multipart form field named `image` and return JSON in this format:

```json
{
  "matches": [
    { "productId": "an-existing-hfd-product-id" }
  ]
}
```

Returned IDs are matched against the existing HFD product catalogue in the browser; only actual catalogue items are displayed. Do not place provider credentials in HTML or frontend JavaScript. The endpoint/key are intentionally left blank until a provider is selected and credentials are supplied.

## HFD AI Chat Engine

The storefront assistant setup, secure chat API, configuration, and limits are documented in [README-AI-CHAT-ENGINE.md](README-AI-CHAT-ENGINE.md). The chat feature is separate from image generation and visual search, so those existing workflows remain independently configured.
