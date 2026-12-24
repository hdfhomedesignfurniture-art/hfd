# HFD AI Database Design — Current State and Roadmap

Status: **Archived historical schema design. The legacy project/room implementation has been removed locally; `202612240001_remove_legacy_hfd_designer.sql` reverses only its project-specific schema objects and remains unapplied.**

The schema definitions below describe historical migrations and proposals, not active application code. No live database change was made.

## 1. Existing database baseline

### Current authoritative migrations

The repository contains additive migrations under `supabase/migrations/`, applied manually by the site owner. Live application status is **not machine-tracked**; verify in Supabase before relying on any feature.

| Selected migration | Purpose |
|---|---|
| `202612010001_initial_hfd_schema.sql` | Base schema: `profiles`, `products`, wishlist, orders/order_items, legacy AI tables, role triggers, RLS, storage buckets. |
| `202612020001_storefront_admin.sql` | `cart_items` with owner RLS. |
| `202612030001_production_readiness.sql` | `shipping_settings`, order payment/shipping fields. |
| `202612040001_seed_hfd_catalogue.sql` | Optional seed of 71 products. Do **not** run on a real catalog unless intentionally desired. |
| `202612050001_database_driven_upgrade.sql` | Categories/subcategories, product category fields, cart/order upgrades, top-selling function. |
| `202612060001_account_addresses_skus.sql` | Permanent SKUs, addresses, guest-order claim function. |
| `202612070001_shop_by_items_hierarchy.sql` | Canonical shop-by-items hierarchy and legacy product remap. |
| `202612080001_centralized_category_and_flexible_size.sql` | `category` projection table, `size_text`. |
| `202612090001_product_import_manual_sku.sql` | Keeps manual SKU on insert, immutable SKU on update. |
| `202612100001_ai_studio_hero_banners_color_variants.sql` | Active `ai_creations` table, owner RLS, color-variant GIN index. |
| `202612110001_hero_banners.sql` | `hero_banners`, public/admin RLS, ensures public bucket exists. |
| `202612120001_product_size_variants.sql` | `products.size_variants` JSONB with validation/index. |
| `202612150001_ai_generation_jobs.sql` and follow-ups | Durable, owner-scoped image-generation queue, provider recovery, and trace metadata. |
| `202612180001_ai_architect_projects_rooms.sql` | New owner-scoped project and room records; local only until manually applied. |
| `202612190001_ai_project_file_intelligence.sql` | Private project file metadata, processing queue/claim function, and additive file MIME allowlist entries; local only until manually applied. |

### Reuse, do not duplicate

- **Identity:** `auth.users` + `profiles.id`; role is `profiles.role` (`customer|employee|admin`). There is no `user_roles` table and email is not a primary key.
- **Admin checks:** `hfd_has_role('admin')` in RLS; server uses `getAuthUser()` / `getProfile()` / `requireAdmin()` from `server/services/supabase-admin.js`.
- **Products:** single `public.products` table. Product identity is `products.id`; SKU is generated/permanent. Variants/colors live in `products.attributes` JSONB and `products.size_variants`.
- **Saved AI concepts:** active table is `public.ai_creations`. Do not build the platform against the legacy optional `ai_designs` schema in `server/database/ai-designs-schema.sql`.
- **Storage:** `hfd-product-media` (public) and `hfd-ai-private` (private). AI outputs/uploads belong in `hfd-ai-private` with owner-scoped policies.
- **Orders/checkout:** `POST /api/orders` already handles DB-side pricing, stock, size variants, shipping, idempotency, and cart cleanup. AI product handoff should reuse this flow later, not create a second order system.

### Confirmed gaps

The local project/file foundation provides project/room identity and file metadata/processing state. The following still have no tables:

- Room versions with immutable design history or approved geometry.
- Persistent normalized page records separate from the bounded file analysis JSON.
- Authoritative geometry, wall segments, openings, or furniture placement.
- HFD credit wallets/transactions/reservations.
- HFD subscription plans/subscriptions.
- Durable processing jobs for floor-plan analysis, geometry, scene rendering, or export (image-generation jobs already exist).
- Database-backed provider usage/cost analytics.
- Verified payment-event ledger for AI subscriptions.
- A separate immutable room-version table; the current local boundary and measurement review versions are nested in `ai_project_rooms.room_spec`.

## 2. Current implementation and proposed additive schema

New user-owned tables reference `public.profiles(id)` to match the existing schema, include timestamps, and enforce owner isolation with RLS. No `drop`, `truncate`, or destructive data rewrite is allowed.

### A. Project and room model

#### `ai_projects` — implemented in the new local migration

One customer-managed design scope. File records are stored in the separate `ai_project_files` table; no floor-plan approval status is implied.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Project ID. |
| `user_id` | uuid FK to `profiles.id` | Set from verified server identity. |
| `project_type` | text | `residential` or `commercial`, defaults to `residential`. |
| `name` | text | Project name. |
| `description` | text | Optional project notes, maximum 1,000 characters. |
| `status` | text | `active` or `archived`; no floor-plan approval status is implied. |
| `created_at` / `updated_at` | timestamptz | Server/database timestamps. |

RLS: owner-only select/insert/update. Customer deletion is not granted; projects are archived instead.

#### `ai_project_rooms` — implemented in the new local migration

Each room belongs to a project and the same authenticated owner. It stores `id`, `project_id`, `user_id`, name, room type, active/archive status, an initially empty `room_spec`, and timestamps. Its composite foreign key prevents attaching a room to another customer's project. It does not claim that geometry or dimensions have been detected or approved.

#### Current room review state — local implementation, no new migration

The local API stores review data under `room_spec.architecturalReview`:

- `segmentation.current` stores a versioned polygon, coordinate space, source details, original proposal, computed coordinate area, and customer-review/approval metadata. Previous versions are retained in a bounded history (up to 50 entries).
- `measurements.current` stores versioned measurement items, declared units, normalized values, and explicit customer confirmation metadata. Previous versions are retained in a bounded history (up to 50 entries).
- Boundary edits invalidate a previously confirmed calculated area so it must be reviewed again.
- Updates are owner-scoped and use `updated_at` optimistic concurrency. They require the `ai_project_rooms` table from the pending project migration.
- The current customer UI edits DXF-derived boundary candidates, accepts manually entered width/length/ceiling height, and lets a customer confirm an extracted dimension against its saved source file/page/entity. The API rechecks that the exact candidate exists in a file owned by the same project/customer and stores canonical source provenance. It does not automatically detect rooms or provide vertex dragging/splitting/merging.
- Only explicitly confirmed measurements are passed into a project-linked AI Designer request. Approved polygon geometry is persisted but is not yet supplied to the AI Designer prompt.

These are JSONB application records, not a new normalized schema. The separate `ai_rooms` and `ai_room_versions` tables later in this document remain proposed designs and are not created by this implementation.

#### `ai_project_files` — implemented locally; migration not applied

The additive table stores bounded metadata for a private original, review state, and asynchronous processing. It does not store a public URL. Originals and page derivatives use the existing private `hfd-ai-private` bucket with a user/project/file-prefixed path.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | File record. |
| `project_id`, `user_id` | uuid FK pair | Composite FK ties the file to its project owner. |
| `room_id` | uuid nullable | Composite FK ties an optional room assignment to the same project and owner. |
| `original_name`, `mime_type`, `extension` | text | Sanitized display name and validated type metadata. |
| `size_bytes` | bigint | 1 byte to 25 MiB. |
| `sha256` | text | Content hash; unique per project/owner for duplicate prevention. |
| `storage_path` | text unique | Private path, never returned as a public/signed URL by the file API. |
| `status`, `stage` | text | `queued`, `processing`, `needs_review`, `failed`, or `cancelled`; detail is separate. |
| `classification`, `classification_confidence`, `classification_evidence` | text/numeric/jsonb | Evidence-based suggestion or customer-selected correction; not an approval. |
| `analysis` | jsonb | Extracted PDF text/annotations/previews, OCR text/word boxes/recognition confidence with page/source coordinates, source-linked explicit dimension candidates, customer-consented unverified vision boundary/opening-location suggestions, CAD entity summaries/units, and tentative closed-shape candidates. OCR and vision confidence are not measurement verification; vision-generated opening widths are discarded. |
| `error_code`, `error_message` | text nullable | Customer-safe processing status. |
| `cancel_requested_at`, `worker_id`, `lease_expires_at`, `attempt_count` | timestamp/uuid/integer | Durable queue cancellation, claim lease, recovery, and retry bound. |
| `created_at`, `updated_at`, `completed_at` | timestamptz | Server/database lifecycle times. |

RLS permits authenticated owners to read only their file metadata; writes and queue operations run through the server using its service-role client. The claim function uses `FOR UPDATE SKIP LOCKED`, a 90-second renewable lease, and a 10-attempt limit. Never expose the private storage path to a browser as an access capability.

Uploads accept PDF/DXF/DWG/JPG/PNG/WebP/HEIC/HEIF up to five files per request and 25 MiB per file. The bucket remains private; only its MIME allowlist is additively extended. PDF native text and English/Arabic Tesseract.js OCR are recorded separately; OCR models are cached outside customer-file storage. A separate customer-confirmed action may send a page preview to the configured vision provider; only boundary/opening-location suggestions are retained, never its estimated widths. Explicit unit-bearing text and CAD dimensions remain customer-confirmation suggestions, not measured/approved geometry. DXF closed polylines are review candidates, not room boundaries. DWG processing remains paused pending GPL converter licensing and worker-isolation review; the original is preserved.

#### `ai_rooms`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Room ID. |
| `project_id` | uuid FK | Parent project. |
| `user_id` | uuid FK | Owner. |
| `name` | text | Customer-editable. |
| `room_type` | text | Living/Bedroom/Master Bedroom/Dining/Kitchen/Bathroom/Other. |
| `status` | text | `DETECTED`, `CORRECTED`, `APPROVED`, `ARCHIVED`. |
| `geometry` | jsonb | Polygon, wall segments, openings, units, coordinate system. |
| `dimensions` | jsonb | Width/length/height, unit, source (`USER_CONFIRMED`/`DETECTED`/`UNKNOWN`). |
| `area_m2` | numeric null | Computed only from confirmed geometry. |
| `approved_at` | timestamptz null | Required before final placement. |

Important: `geometry` is authoritative and independent of any generated image. Unknown measurements must be represented as `UNKNOWN`, never guessed.

#### `ai_room_versions`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Version ID. |
| `room_id` | uuid FK `ai_rooms` | Parent room. |
| `user_id` | uuid FK | Owner. |
| `version_number` | integer | Monotonic per room. |
| `style`, `palette`, `materials`, `lighting`, `budget_range` | text/jsonb | Design preferences. |
| `instructions` | text | Customer brief. |
| `generation_settings` | jsonb | View mode, aspect ratio, image size, provider policy. |
| `output_creation_id` | uuid null FK `ai_creations(id)` | Links to existing saved concept. |
| `status` | text | `DRAFT`, `GENERATING`, `COMPLETED`, `FAILED`, `APPROVED`. |

Changing one room version must not mutate another room or its approved geometry.

#### `ai_selected_products`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Selection ID. |
| `room_version_id` | uuid FK | Parent version. |
| `user_id` | uuid FK | Owner. |
| `product_id` | text FK `products(id)` | Real HFD product, never invented. |
| `color_variant` | jsonb null | Selected real variant. |
| `size_variant` | jsonb null | Selected real variant. |
| `quantity` | integer | Default 1. |
| `bounding_box` | jsonb null | Real-scale placement from geometry engine. |
| `rotation_deg` | numeric | Default 0. |
| `fit_status` | text | `FITS`, `WARNING`, `DOES_NOT_FIT`. |
| `snapshot` | jsonb | ID/name/SKU/image/dimensions/color/material/price at selection time. |

The live link uses `product_id`; the snapshot preserves the real appearance/data the customer selected.

#### `ai_geometry_validations`

Stores deterministic validation results, not AI opinions: `warnings`, `blocked_openings`, `overlaps`, `clearance_issues`, `validated_at`.

### B. Credit system

#### `ai_credit_wallets`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Wallet ID. |
| `user_id` | uuid unique FK | One wallet per authenticated account. |
| `balance` | integer not null check >= 0 | Available credits. |
| `total_earned` | integer not null default 0 | Lifetime earned. |
| `total_spent` | integer not null default 0 | Lifetime spent. |
| `created_at` / `updated_at` | timestamptz | Timestamps. |

Never keyed by email. Never written directly by browser clients.

#### `ai_credit_transactions`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Transaction ID. |
| `user_id` | uuid FK | Owner. |
| `transaction_type` | text | `FREE_GRANT`, `SUBSCRIPTION_GRANT`, `PURCHASE`, `USAGE`, `REFUND`, `ADMIN_ADJUSTMENT`, `EXPIRATION`. |
| `amount` | integer | Signed or type-directed; document convention in RPCs. |
| `balance_before` / `balance_after` | integer | Audit trail. |
| `reference_id` | uuid null | Job/subscription/reservation/payment ID. |
| `description` | text | Human-readable, no secrets. |
| `idempotency_key` | text unique | Prevents duplicate grants/charges. |
| `created_at` | timestamptz | Timestamp. |

#### `ai_credit_reservations`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Reservation ID. |
| `user_id` | uuid FK | Owner. |
| `operation` | text | `FLOOR_PLAN_ANALYSIS`, `ROOM_DESIGN_GENERATION`, `REFINEMENT`, `FINAL_IMAGE`. |
| `amount` | integer | Reserved credits. |
| `status` | text | `RESERVED`, `FINALIZED`, `REFUNDED`, `EXPIRED`. |
| `reference_id` | uuid | Job/creation ID. |
| `idempotency_key` | text unique | Duplicate-safe. |
| `expires_at` | timestamptz | Safety expiry for stuck jobs. |

### C. Subscriptions and payments

#### `ai_plans`

`id`, `name`, `description`, `price`, `currency`, `monthly_credits`, `billing_interval`, `features jsonb`, `is_active`, timestamps. Seed values are configurable; do not hardcode in frontend.

#### `ai_subscriptions`

`id`, `user_id`, `plan_id`, `provider`, `external_subscription_id`, `status`, `current_period_start`, `current_period_end`, `cancel_at_period_end`, timestamps. Owner RLS; admin read all. Writes only through server after verified payment.

#### `ai_payment_events`

`id`, `provider`, `event_id unique`, `event_type`, `payload_hash`, `signature_verified boolean`, `status`, `subscription_id null`, `created_at`. This provides idempotent webhook processing and evidence that credits were granted only after verification.

### D. Jobs and analytics

#### `ai_jobs`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Job ID. |
| `user_id` | uuid FK | Owner. |
| `project_id` / `room_id` | uuid null FK | Scope. |
| `type` | text | PDF_PROCESSING, FLOOR_PLAN_ANALYSIS, ROOM_DETECTION, IMAGE_GENERATION, IMAGE_EDITING, SCENE_RENDER, EXPORT. |
| `status` | text | `PENDING`, `QUEUED`, `PROCESSING`, `COMPLETED`, `FAILED`, `CANCELLED`. |
| `idempotency_key` | text unique | Duplicate prevention and billing linkage. |
| `payload` / `result` | jsonb | Metadata only; no raw secrets. |
| `attempts` / `max_attempts` | integer | Safe retry policy. |
| `error_code` / `error_message` | text null | Customer-safe summaries. |

#### `ai_usage_events`

`id`, `user_id`, `project_id`, `job_id`, `provider`, `model`, `operation`, `input_tokens`, `output_tokens`, `image_count`, `actual_cost`, `cost_currency`, `execution_ms`, `success`, `error_code`, `created_at`. Admin-only read; no prompts, images, or keys. This replaces/augments the current JSONL-only telemetry with queryable analytics while preserving metadata-only privacy.

## 3. Required atomic database functions

These must be `security definer` with tightly controlled grants and explicit authorization checks.

1. `hfd_ai_grant_initial_credits(p_user_id uuid, p_amount integer, p_idempotency_key text)`
   - Creates wallet if absent.
   - Grants exactly once per eligible account using unique idempotency key.
   - Returns granted/skipped status.

2. `hfd_ai_reserve_credits(p_user_id uuid, p_amount integer, p_operation text, p_reference_id uuid, p_idempotency_key text)`
   - Locks wallet row.
   - Rejects insufficient balance.
   - Inserts reservation and decrements available balance atomically.
   - Returns reservation ID.

3. `hfd_ai_finalize_credits(p_reservation_id uuid, p_reference_id uuid)`
   - Marks reservation finalized and records `USAGE` transaction.
   - Idempotent for the same reference.

4. `hfd_ai_refund_credits(p_reservation_id uuid, p_reason text)`
   - Marks reservation refunded and restores balance.
   - Records `REFUND` transaction. Never double-refunds.

5. `hfd_ai_grant_subscription_credits(p_subscription_id uuid, p_event_id text)`
   - Called only from verified payment webhook/server flow.
   - Idempotent per subscription period.

6. `hfd_ai_record_usage_event(...)`
   - Server-only insert into `ai_usage_events`.

## 4. RLS and authorization policy

- Owner policies: `auth.uid() = user_id` for all user-owned AI tables.
- Admin policies: `hfd_has_role('admin')` for read/all management where required.
- Service-role only: job workers, credit functions, payment events, usage events.
- Revoke direct client `UPDATE` on `balance`, `total_earned`, `total_spent`, `status` of reservations/subscriptions, and `signature_verified`.
- Storage:
  - New floor-plan uploads and generated outputs use `hfd-ai-private`.
  - Object paths begin with `<user_id>/...`.
  - Policies restrict select/insert/update/delete to path owner; admin read allowed via role.
- No policy may trust a `user_id` supplied in request JSON; server derives it from verified bearer token.

## 5. Proposed migration files (not created/applied)

| Proposed file | Contents |
|---|---|
| `202612130001_ai_projects_geometry.sql` | Projects, files, rooms, versions, selected products, validations, RLS, indexes. |
| `202612130002_ai_credits.sql` | Wallets, transactions, reservations, atomic RPCs, RLS/grants. |
| `202612140001_ai_subscriptions_payments.sql` | Plans, subscriptions, payment events, RLS, initial plan seed gated by config. |
| `202612150001_ai_jobs_usage.sql` | Jobs, usage events, RLS/admin read, indexes. |
| `202612150002_ai_admin_analytics_views.sql` | Read-only admin views for KPIs; no sensitive fields. |

Execution rules:

- Verify live schema first; do not assume docs reflect production.
- Back up the Supabase project before applying anything.
- Apply one migration at a time, in filename order, after owner approval.
- Do not run `202612040001_seed_hfd_catalogue.sql` unless explicitly intended.
- Validate RLS with two test users and one admin before enabling UI flows.
- Rollback scripts must be prepared but must never delete real project/credit/payment records without approval.

## 6. Relationship to AI Studio

`ai_creations` remains the source of truth for generated concept artifacts and signed URLs. `ai_room_versions.output_creation_id` links a structured room design version to one or more existing creations. The platform must not copy generation logic or storage paths into a second parallel table.
