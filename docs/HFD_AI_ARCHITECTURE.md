# HFD AI Architecture — Current State

Status: **Archived historical architecture. The legacy HFD Designer/AI Architect local implementation has been removed; standalone AI Studio and shared storefront infrastructure remain. The new project-schema cleanup migration has not been applied.**

Sections describing project/room routes and processing below refer to the pre-cleanup implementation, not current code. No live Supabase, storage, provider, or API-key operations were performed.

## 1. Existing architecture

### Runtime

- Node.js built-in `http` server, no Express/Fastify.
- Entry point: `server/app.js`, launched by `server/start.js` and stopped by `server/stop.js`.
- Node engine: `>=20.0.0` (`package.json`).
- Runtime dependencies are intentionally small:
  - `@supabase/supabase-js`
  - `exceljs`
  - `pdfjs-dist`, `dxf-parser`, and `@napi-rs/canvas` for existing PDF/DXF extraction and rendering.
  - optional `sharp` is used elsewhere for HEIC conversion.

### Frontend

- Static, server-rendered HTML pages with vanilla JS modules loaded via `<script>` tags.
- Shared runtime scripts:
  - `assets/js/hfd-shell.js` — header/search/visual-search shell behavior.
  - `assets/js/store.js` — catalog rendering, cart, wishlist, checkout, chat widget.
  - `assets/js/products.js` and `assets/js/hfd-categories.js` — normalized catalog data.
  - `assets/js/hfd-supabase.js`, `assets/js/supabase-auth.js`, `supabase/config.js` — Supabase browser client/auth.
  - `assets/js/hfd-social.js` — central social links.
- Shared CSS design systems:
  - `assets/css/store.css`
  - `assets/css/hfd-premium.css`
  - `assets/css/admin-dashboard.css`
  - `assets/css/ai-designer.css`
- AI surface:
  - `ai.html` is room-only: room photo/floor-plan reference, HFD product picker, room spec, style/preferences, front/top/side generation, refinement, saved history, image/PDF download.
  - The former multi-project/room dashboard and its dedicated client are no longer shipped.
  - `assets/js/ai-designer.js` posts to `/api/ai-studio/jobs` and `/api/ai-studio/creations`.
  - The MeltFlex iframe is a third-party visualizer, not an HFD backend module.

### Backend

- Single dispatcher in `server/app.js` with explicit method/path checks and a global `safeHandler` error boundary.
- Shared request controls:
  - Security headers.
  - IP rate limiting (`AI_REQUESTS_PER_15_MIN`, process-local).
  - `checkOrigin` on many mutating routes.
  - Manual multipart parser, image magic-byte validation, 25 MB per-file / 70 MB combined AI limits.
- Auth:
  - Browser uses Supabase publishable/anon config.
  - Server verifies `Authorization: Bearer <token>` via `getAuthUser()`.
  - Admin gate uses `profiles.role === "admin"` via `getProfile()` / `requireAdmin()`.
- Important existing routes:
  - `GET /api/health`
  - `POST /api/chat`
  - `POST /api/visual-search`
  - `POST /api/ai-studio/jobs` and authenticated job list/status/cancel/retry routes
  - `GET /api/ai-studio/creations` and creation get/download/PDF/delete routes
  - Legacy project routes have been removed.
  - `POST /api/designs/generate`, `POST /api/designs/refine` (legacy)
  - `POST /api/orders` (effective checkout endpoint)
  - `POST /api/payments/webhook`
  - admin settings/products/import/orders/hero-banners/shipping routes

### Existing AI services

| Service | Current responsibility |
|---|---|
| `server/services/ai-image.js` | Provider registry and free-first `auto` routing; Pollinations T2I, Stable Horde I2I, explicit Gemini/MeltFlex. |
| `server/services/ai-provider.js` | Gemini image provider with retries, backoff, dedupe, quota/rate classification. |
| `server/services/providers/*` | Pollinations, Stable Horde, MeltFlex adapters. |
| `server/services/ai-settings.js` | Server-only provider/key/model settings, masked public hints, admin save/test helpers. |
| `server/services/ai-usage.js` | Metadata-only JSONL usage log with hashed user reference. |
| `server/services/ai-studio.js` | Tool registry, prompt composition, room spec, reference images, creation persistence, signed URLs. |
| `server/services/room-geometry.js` | Shared room-label, polygon, and boundary-candidate helpers used by AI Studio document inputs. |
| `server/services/chat-provider.js` | Free-first chat routing, Gemini/OpenAI adapters, structured output normalization. |
| `server/services/pdf-presentation.js` | Branded PDF presentation for saved AI creations. |
| `server/services/visual-search-provider.js` | External visual-search adapter requiring endpoint/key. |

### Existing data/storage

- Supabase Auth with `profiles.role` (`customer|employee|admin`), role-protection trigger, and `hfd_has_role()`.
- Core tables: `profiles`, `products`, `cart_items`, `wishlist_items`, `orders`, `order_items`, `addresses`, `shipping_settings`, `categories`, `subcategories`, `category`, `hero_banners`, `ai_creations`.
- Existing durable image-generation queue: `ai_generation_jobs`, with idempotency, leases, cancellation, retry, and owner-scoped routes.
- Historical project-schema migrations remain in the migration history. `202612240001_remove_legacy_hfd_designer.sql` reverses only those project-specific objects and is unapplied.
- Legacy/optional AI tables from the initial migration exist: `ai_designs`, `ai_conversations`, `ai_messages`.
- Storage buckets:
  - `hfd-product-media` — public.
  - `hfd-ai-private` — private, used by AI Studio.
- Existing migration set is additive but **live application status is not machine-tracked**; docs state it must be verified manually.

## 2. Target modular architecture

The target platform must be added as modules inside the existing seams, not by replacing the current website, server, catalog, auth, or provider configuration.

| Module | Target responsibility | Existing seam to reuse |
|---|---|---|
| AI Orchestrator | Coordinates workflows, tool calls, approvals, and step state. | `server/app.js` route handlers + service layer. |
| AI Provider Manager | Provider discovery, model selection, timeout/retry/rate/fallback policy, health. | `ai-image.js`, `ai-settings.js`, `ai-provider.js`, `chat-provider.js`, `providers/*`. |
| Floor Plan Processing Engine | PDF/PNG/JPG/JPEG upload validation, page conversion, OCR/text/vector extraction, private storage. | Existing multipart/image handling, Supabase Storage, `pdf-presentation.js` only produces PDFs today. |
| Room Detection Engine | Detect room boundaries, labels, walls, openings, symbols; require customer approval. | `ai-studio.js` floor-plan analysis helpers exist but are prompt-based and non-authoritative. |
| Geometry and Measurement Engine | Coordinate system, polygons, wall segments, openings, furniture bounding boxes, clearance validation. | Currently absent; room spec is numeric text only. |
| Product Intelligence Engine | Backend tools wrapping real HFD catalog queries and fit checks. | `products` table, `productSummary()`, storefront catalog normalization. |
| AI Design Agent | Multi-step reasoning using backend tools, not browser clicking. | Existing prompt composition + chat/provider adapters. |
| Image Generation Engine | Room visualization, refinement, product-reference workflows. | `ai-image.js`, `ai-studio.js`, provider adapters. |
| 3D Scene Engine | 2D plan, interactive 3D scene, photorealistic presentation as distinct modes. | No current 3D engine or assets; must be added separately. |
| Credit Management System | Wallet, atomic reservation/finalization/refund, ledger. | No HFD credit ledger exists today. |
| Subscription Management System | Plans, entitlements, renewal/cancellation, monthly grants. | No current plans/subscriptions table. |
| AI Usage and Cost Monitoring | Provider/model/token/image/cost metrics separate from customer credits. | `ai-usage.js` metadata log. |
| Background Job Processing | Durable async jobs for PDF, analysis, generation, rendering, export. | Durable image-generation jobs already exist; PDF/floor-plan analysis, geometry, rendering, and export jobs do not. |

### Layering

```text
Static HFD pages / AI Studio UI
        |
        | HTTPS + Supabase session
        v
Node backend dispatcher (app.js)
        |
        +-- auth/admin helpers (supabase-admin.js)
        +-- AI Orchestrator / AI Design Agent
        +-- Provider Manager (ai-image.js, ai-settings.js, providers/*)
        +-- Floor Plan + Geometry + Product Intelligence services
        +-- Credits / Subscriptions / Usage services
        +-- Background Job service
        v
Supabase Auth | Postgres/RLS | Storage | External AI/payment providers
```

## 3. Key data flows

### Existing room-design generation

1. Browser posts multipart form to `/api/ai-studio/jobs` after an authenticated Generate action.
2. Server validates origin/rate/body/files.
3. Server validates the optional project/room belongs to the authenticated user and resolves active HFD product references from Supabase.
4. Optional floor-plan opening analysis runs through configured vision model; result is structured guidance, not guaranteed geometry.
5. Prompt is composed with room spec, product identity, and view instruction.
6. `AIProviders.generateImage()` selects provider and returns image data.
7. An AI worker persists the image for authenticated users into `hfd-ai-private`; the queue can resume supported provider jobs.
8. Response includes image, normalized product summaries, prompt used, and disclaimer.

### Retired project foundation (historical)

The former project dashboard, owner-scoped APIs, file queue/worker, and project tables have been removed from the local application. Their earlier migrations remain as history; the new cleanup migration removes only those project-specific database objects. AI Studio no longer accepts project/room/file identifiers and continues to save standalone creations and generation jobs.

### Historical target project workflow

This earlier proposal is archived and is not an active replacement implementation.

1. User authenticates with existing Supabase Auth.
2. User uploads PDF/image; original stored privately; job record created.
3. Floor plan job extracts pages/text/vector/image content and proposes rooms/geometry.
4. User reviews/corrects measurements and approves geometry.
5. User selects room, style, preferences, and real HFD products.
6. Agent checks catalog facts and geometry fit.
7. Credits are estimated, reserved atomically, then finalized or refunded.
8. Visualization jobs produce 2D/3D/photorealistic outputs.
9. Project versions are saved independently per room.
10. Export builds branded PDF with product IDs, SKUs, dimensions, colors, prices, and links.

## 4. Security and configuration boundaries

- Provider API keys must remain server-side in `server/.env` or server-controlled settings; never in browser JS.
- Browser receives only Sanitized public health/config, never raw keys.
- All authenticated identity must come from verified Supabase tokens, never client-supplied `user_id`.
- Admin operations must use existing `profiles.role` checks and `adminGate`.
- Storage access must remain owner-scoped via RLS and private buckets.
- Usage logs must remain metadata-only; no prompts, images, raw user IDs, or keys.
- New migrations must be additive, idempotent, and never delete customer/project data.
- No destructive database migration or live billing/subscription activation without explicit approval.

### Configuration names only

The following are already present or referenced; no values were read or printed:

- Supabase: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
- AI: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `MELTFLEX_API_KEY`, `STABLEHORDE_API_KEY`, `AI_IMAGE_PROVIDER`, `AI_CHAT_PROVIDER`, `AI_CHAT_ALLOW_PAID`, model/timeouts/concurrency variables.
- Visual search: `VISUAL_SEARCH_ENDPOINT`, `VISUAL_SEARCH_API_KEY`.
- Payment: `PAYMENT_PROVIDER`, `PAYMENT_MODE`, `PAYMENT_WEBHOOK_SECRET`, Paymob variables.
- Runtime: `PORT`, `HOST`, `NODE_ENV`, `HFD_NO_BROWSER`, `SITE_URL`.

Known config drift: `PAYMENT_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `STABLEHORDE_POLL_INTERVAL_MS`, and some Paymob names are referenced in code but not consistently documented in `.env.example`.

## 5. Provider strategy

- Keep `auto` free-first. Current behavior: Pollinations for text-to-image, Stable Horde for image-to-image; no silent paid fallback.
- Gemini image generation, MeltFlex, and OpenAI paid usage remain explicit/opt-in.
- Anthropic Claude is optional and must be added as a clean adapter only when approved/configured.
- Do not claim a provider is free unless current pricing confirms it.
- Do not retry expensive image generation indefinitely.
- Provider cost tracking is internal telemetry; customer credits are a separate business abstraction.

## 6. Audit conclusion and current boundary

The current application includes a storefront, Supabase auth/catalog/storage, admin dashboard, provider manager, standalone room-design studio, saved creation history, PDF presentation export, and durable AI Studio generation jobs. The former project-specific application code has been removed locally; its database cleanup migration is pending and no live database was modified.

The active database project reference and live write path are not verified; no migrations were applied. The platform remains incomplete; generated images are concepts, not measured plans or verified furniture placement. Continue additively along existing seams, preserve provider and storage configuration, and verify migrations against the live database before deployment.
