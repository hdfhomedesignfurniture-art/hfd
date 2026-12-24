# HFD AI Implementation Plan

Status: **This is an archived roadmap. The legacy HFD Designer/AI Architect local implementation has been removed; standalone AI Studio and shared storefront infrastructure remain. The new project-schema cleanup migration has not been applied.**

The historical plan below does not describe the current project code or a replacement implementation. No live Supabase operations, provider purchases, or subscription changes were performed.

### Current code after cleanup

- `ai.html`, the standalone AI Studio routes, shared generation worker, creation history, and private shared storage remain.
- Project/room fields are rejected by AI Studio generation; the standalone room-design flow continues to use direct image uploads and selected catalogue products.
- `202612240001_remove_legacy_hfd_designer.sql` explicitly removes only the legacy project schema objects. It preserves shared AI creations, generation jobs, profiles, storefront/payment data, and the private AI bucket.
- The cleanup migration remains unapplied; apply it only through the authorized database process. No live data or bucket operations were performed.

## 0. Safety and baseline

### Completed in Phase 0

- Full project discovery: frontend, backend, Supabase schema/auth, AI services, tests, docs.
- Read `package.json`: Node built-in HTTP server, Supabase JS, ExcelJS, optional Sharp.
- Mapped existing routes, middleware, storage buckets, RLS/roles, AI providers, and test coverage.
- Confirmed no git repository; created a source backup at `backups/phase0-20261215` excluding `node_modules`, local `.env`, and runtime logs.
- Created these five Phase 0 documents:
  - `docs/HFD_AI_ARCHITECTURE.md`
  - `docs/HFD_AI_IMPLEMENTATION_PLAN.md`
  - `docs/HFD_AI_DATABASE_DESIGN.md`
  - `docs/HFD_AI_COST_MODEL.md`
  - `docs/HFD_AI_TESTING_PLAN.md`
- Verified full suite after the project/room changes on 2026-12-17: `npm test` — **189 pass / 0 fail**.

### Safety rules for all later phases

- Do not rebuild or replace the existing website.
- Do not remove existing working functionality.
- Do not change brand identity unnecessarily.
- Do not duplicate backend services, catalog tables, or auth structures.
- Do not change existing API keys or environment values without approval.
- Do not expose secrets in frontend code, logs, reports, or browser-visible endpoints.
- Do not run live migrations or seed data without owner approval and DB backup.
- Do not activate paid provider usage or subscriptions without explicit authorization.
- Keep existing free-first/no-paid-fallback provider policy unless explicitly changed.

## Phase sequence and approval gates

### Phase 0 — Discovery and documentation

**Status:** Complete.

**Exit criteria:** Discovery report presented, five docs created, backup created, no production changes.

**Gate:** User confirms implementation approach before Phase 1 starts.

---

### Phase 1 — AI foundation hardening (proposed, not started)

**Scope:**

- Formalize module seams without changing existing behavior.
- Add provider capability/health metadata and configuration validation.
- Extend usage telemetry schema while preserving metadata-only privacy.
- Add internal AI tool interfaces for later agent use.
- Add unit tests for module contracts and config drift.

**Explicitly out of scope for Phase 1:**

- PDF upload/analysis.
- Credits/subscriptions/payments.
- 3D rendering.
- Geometry engine.
- New UI rewrite.

**Files likely touched:**

- `server/services/ai-image.js`
- `server/services/ai-settings.js`
- `server/services/ai-usage.js`
- `server/app.js` only for health/config additions.
- New `server/services/ai-orchestrator.js` and tool-interface files.
- New tests under `tests/`.

**Exit criteria:**

- All existing tests still pass.
- New tests pass.
- Health/admin diagnostics remain secret-safe.
- No provider key/routing behavior changes without approval.

**Gate:** Review provider policy and module seams before Phase 2.

---

### Phase 2 — Private project files and supported extraction (partial)

**Implemented locally:**

- Owner-scoped, bounded uploads for supported plan/reference formats into the existing private bucket.
- Durable queue/lease/claim/cancel/retry lifecycle for per-project file records.
- PDF source-page extraction and page previews; DXF source-linked entities, layer/unit summaries and low-confidence closed-shape candidates.
- Customer review UI for page text/previews, classifications, and project-room assignment.

**Remaining:**

- Live Supabase migration/RLS/storage verification by the owner.
- Raster segmentation, confirmed room models, and persisted customer approvals for geometry/measurements.
- DWG processing after converter license and isolation clearance.

**Critical rule:** Never silently invent missing measurements or represent suggestions as approved geometry.

**Gate:** Verify the migrations and private storage policies with the owner before production use or any live file uploads.

---

### Phase 3 — Geometry and measurement engine (partial)

**Implemented locally:**

- Validated customer-reviewed polygons for supported coordinate spaces; reject duplicate/degenerate/self-intersecting polygons.
- Persist versioned boundary proposals/approvals and manually entered measurement reviews in existing `ai_project_rooms.room_spec`, with owner checks and optimistic concurrency.
- Invalidate a confirmed calculated area when its boundary changes.
- Add approved measurement context to project-linked AI Designer jobs; unconfirmed measurements are excluded.
- Confirm extracted dimension candidates while verifying project/file ownership and retaining page/entity provenance.

**Still required:**

**Scope:**

- Define coordinate system, room polygons, wall segments, openings, furniture bounding boxes, rotation, and clearance zones.
- Validate metric/cm/m inputs.
- Validate furniture fit against room dimensions and openings.
- Produce warnings for non-fitting products.
- Keep geometry independent of generated images.
- Extend review beyond the current extracted-dimension candidate shape; add graphical vertex editing and room split/merge; provide a complete Design Brief and stage-approval workflow.

**Exit criteria (not yet met):**

- Geometry unit tests cover boundaries, doors, clearances, rotation, and overlap.
- UI displays warnings and cannot silently relocate approved geometry.

**Gate:** Review coordinate model and validation rules before Phase 4.

---

### Phase 4 — HFD product intelligence

**Scope:**

- Backend tools: `searchProducts()`, `getProductDetails()`, `getProductDimensions()`, `getAvailableColors()`, `getProductVariants()`, `checkProductAvailability()`, `calculateRoomFit()`, `compareProducts()`, `getRelatedProducts()`.
- No duplicate product catalog.
- Preserve product ID/SKU/image/dimensions/color/material/price linkage.
- Add product compare/selection and total furniture cost UI.

**Exit criteria:**

- Product tools pass tests against real schema contract.
- AI recommendations can cite only actual HFD product records.
- Selected products remain linked to original IDs.

**Gate:** Review product-tool output and catalog schema compatibility before Phase 5.

---

### Phase 5 — AI design agent and generation workflow

**Scope:**

- Agent orchestrates tool calls, approved geometry, product selection, generation requests, refinement, and save steps.
- Maintain traceable agent action records.
- Add per-room versions and revision history.
- Keep generation prompts structured and constrained.

**Exit criteria:**

- Agent cannot invent products or change approved geometry without authorization.
- Room version tests pass.
- Generation failure paths are clear and do not claim success.

**Gate:** Review agent safety trace before Phase 6.

---

### Phase 6 — 2D/3D scene and photorealistic rendering

**Scope:**

- Add true 2D plan viewer.
- Add Three.js or Babylon.js interactive 3D viewer.
- Use approved geometry and product dimensions for placement.
- Clearly distinguish geometrically verified placement from AI image approximation.
- Add photorealistic presentation generation as a separate output.

**Exit criteria:**

- 2D and 3D views derive from the same room/project record.
- Product assets or fallback representations are clearly labeled.
- No claim of exact dimensions for AI-generated images.

**Gate:** Review 3D asset strategy and hosting size before Phase 7.

---

### Phase 7 — Credit wallet and usage billing

**Scope:**

- Add `ai_credit_wallets` and `ai_credit_transactions` tables.
- Add atomic grant/reserve/finalize/refund RPCs.
- Add configurable default free grant and per-operation prices.
- Show estimates before paid actions.
- Keep provider cost telemetry separate from customer credits.

**Exit criteria:**

- Scenarios A, D, E, F pass.
- No double spend under concurrent requests.
- Failed operations refund reservations.

**Gate:** Review credit economics before Phase 8.

---

### Phase 8 — Subscriptions and payment integration

**Scope:**

- Add `ai_plans` and `ai_subscriptions`.
- Add admin-configurable plans.
- Add server-side checkout/session creation with replaceable provider adapter.
- Add verified Paymob webhooks with signature/HMAC verification and idempotency.
- Renewal/cancellation/expiration handling.

**Exit criteria:**

- Scenario G passes.
- Credits are granted only after verified payment.
- No frontend success message can activate credits.

**Gate:** Payment provider credentials and webhook URL must be owner-approved before live testing.

---

### Phase 9 — Admin AI management and analytics

**Scope:**

- AI overview KPIs.
- Provider status/error monitoring.
- Credit pricing/adjustments/refunds.
- Plan/subscription management.
- Usage/cost analytics filters.
- Job monitoring.

**Exit criteria:**

- Admin authorization tests pass.
- No secret key material displayed.
- Analytics use metadata only.

**Gate:** Review analytics definitions before production preparation.

---

### Phase 10 — Security, optimization, production preparation

**Scope:**

- Full security regression.
- RLS/storage validation.
- Performance/load checks.
- Documentation reconciliation.
- Production checklist.

**Exit criteria:**

- Scenarios A–H pass.
- Existing 136-test baseline remains green plus new tests.
- Migration execution checklist verified manually by owner.
- No unresolved high-severity security issue.

## Reporting template for each phase

At the end of each phase, report:

1. What was inspected.
2. What was implemented.
3. Files created.
4. Files modified.
5. Database migrations created.
6. Tests executed.
7. Test results.
8. Remaining issues.
9. Required manual configuration.
10. Estimated next-phase requirements.

## Current required decision

Phase 0 is ready for review. Phase 1 must not begin until the discovery report and this implementation approach are confirmed.
