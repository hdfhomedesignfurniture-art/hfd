# HFD AI Testing Plan — Archived

Status: **Historical test plan. Project-specific tests were removed with the legacy HFD Designer/AI Architect code; the shared AI Studio and storefront tests remain.**

## 1. Test command and current baseline

- Command: `npm test`
- Expands to: `node --test tests/*.test.js` (`package.json:13`)
- Historical test counts below are snapshots from the former project implementation and are not the current baseline.

## 2. Existing test coverage

| Test file | Current coverage |
|---|---|
| `tests/ai-designer.test.js` | AI page/route, room-only UI, MeltFlex embed, health safety, generate validation, free-provider routing, MeltFlex explicit flow, opening analysis prompt, visual-search UI/validation, static safety, catalog integrity. |
| `tests/ai-free-providers.test.js` | Pollinations/Stable Horde/MeltFlex routing, rate-limit mapping, queue timeout/cancel, admin AI settings auth/masking, health disclosure. |
| `tests/ai-phase1.test.js` | Gemini chat normalization, quota/rate errors, structured output safety, provider health, metadata-only usage log, experimental admin AI dashboard wiring. |
| `tests/ai-provider.test.js` | Gemini image retries, quota classification, overload handling, no fabricated image, request dedupe, usage counters, no secrets. |
| `tests/ai-studio.test.js` | Tool registry, settings allowlist, product/variant summaries, prompt constraints, floor-plan normalization, reference handling, secure routes, migration contract. |
| `tests/ai-generation-jobs.test.js` | Idempotent image-generation job submissions, queue states, owner isolation, and worker claim/recovery contracts. |
| `tests/chat-engine.test.js` | Chat validation, missing-key behavior, product grounding, response extraction, launcher removal from storefront. |
| `tests/hero-banners.test.js` | Migration contract, image specs/dimension parsing, admin/public flow with fake Supabase, UI wiring. |
| `tests/product-import.test.js` | Excel template, validation, parser, error report, server routes/auth, admin UI, SKU safety, migration contract. |
| `tests/product-size-variants.test.js` | Size-variant migration/additive contract, admin UI, catalog mapping, storefront/cart/checkout wiring, server validation, AI button styling. |
| `tests/server-stability.test.js` | Package scripts, PORT parsing, health identity, launcher safety, error boundary, crash guards, Windows netstat parser. |
| `tests/social-auth-ui.test.js` | Google/Facebook controls on login/register, no fake OAuth or client secrets. |
| `tests/supabase-schema.test.js` | Broad static/schema/UI contracts: roles/RLS, migrations, catalog, SKU immutability, auth safety, checkout/admin/search wiring. |

### Already protected

- Existing static storefront pages remain served.
- Server implementation files and environment secrets are not static assets.
- AI keys are not exposed in health, admin, or browser paths.
- `auto` does not silently use a paid provider.
- Room designer remains room-only and no longer claims automatic door/window detection.
- Failed network requests show a clear HFD-server-offline message.
- Saved creation endpoints require auth and are user-scoped.
- Project and room endpoints are owner-scoped; generation context must match an active room owned by that customer.
- Product IDs/SKUs and DB-driven catalog contracts are guarded.

### Known gaps

Remaining automated coverage gaps:

- Live authenticated upload/list/preview/download against Supabase Storage, queue claims, cancellation/recovery, and multipage PDF fixture processing.
- Full authoritative geometry/measurement validation, including room splitting/merging, extracted-measurement provenance confirmation, and product-fit checks. The current polygon review and manually entered measurements are partial.
- Credit wallets/reservation/refund/concurrency.
- Subscriptions and payment webhook HMAC/idempotency.
- Durable jobs for floor-plan processing, geometry, scene rendering, and export (image generation has its own queue).
- True 2D editor or 3D scene consistency.
- Live Supabase RLS/Storage with real users.
- Admin AI analytics KPIs.
- Real provider end-to-end cost/latency under load.

## 3. Test layers

1. **Unit tests** — pure functions: geometry, pricing, reservation math, normalization, prompt builders.
2. **Contract/static tests** — files contain required endpoints/UI IDs, migrations have expected additive clauses, no secrets in browser code.
3. **Integration tests with fakes** — mocked Supabase/providers/storage for routes and jobs.
4. **Live/manual checks** — real Supabase project, real storage policies, real provider sandbox/sample PDF, real payment test mode.
5. **Regression suite** — all 189 tests must remain green after every phase.

## 4. Phase test plan

### Phase 1 — AI foundation hardening

- Provider capability/health metadata tests.
- Config drift tests for `.env.example` vs referenced names (names only).
- Usage metadata privacy test still passes.
- Module seam tests for orchestrator/tool interfaces.
- Secret-leak static scan across browser assets.

### Phase 2 — private project files/extraction

- Reject mismatched file signatures, unsupported extensions, empty/oversized files, and repeated content.
- Enforce project and optional room owner relationships; private originals never become public URLs.
- Verify PDF page previews/text and DXF source handles/units with fixtures and real Storage policies.
- Verify English/Arabic OCR text, page/source provenance, word bounding boxes, and recognition-confidence wording on a generated image fixture; separately test explicit unit extraction and unconfirmed status.
- Manual bilingual smoke check passes text through independent English/Arabic models; Arabic label text was partially recognized, but the Arabic numeric dimension was misread. Do not rely on OCR dimensions until customer confirmation and further accuracy testing.
- Require explicit external-processing consent before vision analysis; ensure stored review output omits model-estimated opening widths and remains unapproved.
- Keep visual room segmentation and persisted geometry approval explicitly unavailable until those workflows exist.
- Ensure CAD candidates remain unverified and source-linked.
- Boundary tests cover invalid coordinate spaces, duplicate/degenerate points, self-intersection rejection, version history, owner isolation, saved-source matching/provenance, and approved-measurement context. Browser viewport/accessibility behavior and live optimistic-concurrency races still need manual/integration coverage.
- Verify cancellation, expired lease recovery, bounded retry, and DWG blocked messaging.

### Phase 3 — Geometry engine

- Unit conversions: m/cm.
- Polygon boundary containment.
- Wall collision.
- Door/blocked-opening detection.
- Door swing area.
- Furniture overlap.
- Rotation and clearance zones.
- Non-fitting product warnings.
- Approved geometry cannot be changed by image prompt alone.

### Phase 4 — Product intelligence

- `searchProducts()` returns only active real products.
- `getProductDetails()` preserves ID/SKU/image/dimensions/color/material/price.
- `getAvailableColors()` / `getProductVariants()` use real variant data.
- `checkProductAvailability()` honors stock/active status.
- `calculateRoomFit()` uses geometry engine, not image content.
- `compareProducts()` / `getRelatedProducts()` never invent IDs.
- Selected product links remain to `product.html?id=...`.

### Phase 5 — AI agent

- Tool-call trace is recorded and ordered.
- Agent refuses to invent products/prices.
- Agent refuses to alter approved geometry without explicit approval.
- Agent does not make purchases or deduct credits without a valid reservation.
- Refinement preserves source room version and product links.
- Version history is immutable per room.

### Phase 6 — 2D/3D rendering

- 2D and 3D views load from the same room/project record.
- Product placement uses real dimensions where assets exist.
- Missing 3D assets are labeled as approximations.
- AI photorealistic image is labeled as presentation, not measured CAD.
- Front/Top/Side modes preserve the same room spec and selected products.

### Phase 7 — Credits

- New user grant exactly once (Scenario A).
- Insufficient balance blocks operation.
- Reservation is atomic under concurrent requests.
- Success finalizes once.
- Failure refunds once (Scenario E).
- Out-of-credits state shows subscription options (Scenario F).
- Idempotency key prevents double charge.
- Failed operation never leaves a charged reservation.

### Phase 8 — Subscriptions/payments

- Plans are loaded from DB, not frontend constants.
- Subscription activation requires verified webhook signature.
- Duplicate webhook does not duplicate credits.
- Failed/cancelled payment grants nothing (Scenario G).
- Upgrade/downgrade rules tested.
- Renewal/expiration tested.
- No admin secret/client key exposure.

### Phase 9 — Admin AI management

- Normal customer gets 401/403 for admin AI endpoints (Scenario H).
- Admin can view provider status without seeing full keys.
- Analytics filters work by date/user/provider/operation.
- Manual credit adjustment/refund requires admin and writes an audit transaction.
- Usage table contains no prompts/images/keys.

### Phase 10 — Security/production

- Re-run all existing and new tests.
- RLS tests with two users + one admin for every new table/bucket.
- Storage path ownership tests.
- Prompt-injection fixtures attempt product/geometry fabrication.
- Rate-limit/circuit-breaker behavior tested.
- Mobile/tablet/desktop smoke checks.
- Real sample PDF and one real provider sandbox smoke test.

## 5. Critical acceptance scenarios

| Scenario | Acceptance criteria |
|---|---|
| A — free credits once | New registered user has wallet with 100 credits; logout/login does not add more; duplicate grant event is ignored. |
| B — PDF upload/analysis | PDF stored privately, pages processed, structured rooms shown as unapproved, missing scale asks for reference measurement. |
| C — real furniture + dimensions | User selects real HFD products; fit uses product dimensions; no invented SKU/price/color; warnings shown when product does not fit. |
| D — generation charged correctly | Estimate displayed, credits reserved before call, finalized once after success, transaction recorded. |
| E — failed generation refunded | Provider failure/timeout leaves balance unchanged and reservation `REFUNDED`; UI shows failure. |
| F — out of credits | UI blocks paid action and shows subscription options; no provider call made. |
| G — subscription after verified payment | Credits granted only after verified Paymob webhook; frontend success alone never grants credits. |
| H — isolation | Normal customer cannot read another user's projects/files/credits/jobs or access AI admin dashboard. |

## 6. Manual verification checklist

Owner must complete these before production claims:

- Apply migrations in documented order after DB backup.
- Verify RLS policies with real users and admin.
- Verify private storage path policies for `hfd-ai-private`.
- Confirm which migrations are actually live; docs are not proof.
- Configure provider keys only in server env/admin settings.
- Re-verify current provider pricing before displaying “free”.
- Configure Paymob test credentials and webhook signature verification.
- Test real PDF with known dimensions and one with unknown scale.
- Test mobile/tablet/desktop and camera upload where applicable.
- Record actual test date, command, and pass count in the phase report.

## 7. Reporting rule

At the end of each phase, report:

- Tests executed with exact command.
- Pass/fail counts.
- Any skipped/manual-only tests and why.
- Screenshots or logs for manual checks where safe.
- No secret values in reports.
