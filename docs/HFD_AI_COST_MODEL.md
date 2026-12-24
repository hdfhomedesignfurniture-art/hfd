# HFD AI Cost Model — Phase 0 Discovery Baseline

Status: **planning baseline**. No prices, keys, provider modes, or environment values were changed. All credit values below are the experimental values supplied in the implementation brief and must be confirmed by the owner before production use.

## 1. Two separate cost layers

The platform must keep these strictly separate:

1. **Internal provider cost** — what HFD actually pays a provider or cloud vendor. Recorded in `ai_usage_events`/metadata logs for internal monitoring.
2. **Customer credits** — an HFD business abstraction. A customer credit is not equal to a provider API unit or currency amount.

Do not display internal provider cost to customers. Do not use provider cost as the sole determinant of customer credits without an owner-approved pricing decision.

## 2. Existing provider posture

| Provider | Current role in code/docs | Cost posture | Auto use |
|---|---|---|---|
| Pollinations | Keyless `sana` text-to-image; `auto` T2I route. | Documented as free in current code/docs, but current pricing must be re-verified before any production “free” claim. | Yes, for T2I in `auto`. |
| Stable Horde | Free community image-to-image queue; `auto` I2I route. | Free queue, no guaranteed SLA; queue time can exceed synchronous timeout. Dimensions should be multiples of 64. | Yes, for I2I in `auto`. |
| Gemini (Google) | Chat free-tier-first; image generation via `ai-provider.js`. | Chat may be free tier if configured key has quota. Image generation must be treated as paid unless current pricing explicitly confirms otherwise. | Chat: auto free-first. Image: explicit only. |
| OpenAI | Optional chat adapter; `OPENAI_API_KEY`. | Paid/opt-in in current policy. | No auto. |
| MeltFlex | Paid third-party room visualizer/API, external iframe on `ai.html`. | Provider-side credits; README notes approximately 10 credits/image. | No auto; explicit only. |
| Anthropic Claude | Not implemented. | Unknown until approved/configured. | No. |
| Paymob | Payment provider intended by env names; current webhook is generic shared-secret, not a complete verified integration. | Processing fees are provider-side and must be confirmed. | N/A. |
| Supabase/Storage/Compute | Existing infrastructure. | Ongoing project cost; not attributed per AI operation today. | N/A. |

**Policy:** `auto` must never silently fall back to a paid provider. A paid operation requires explicit user/admin intent and confirmed configuration.

## 3. Experimental customer credit pricing

These are values from the brief, not provider costs. Store them in `ai_plans`/admin configuration, never in frontend constants.

| Operation | Credits |
|---|---:|
| Floor plan analysis | 15 |
| Room design generation | 25 |
| Design refinement | 10 |
| Final image generation | 30 |
| Initial free grant | 100 per eligible authenticated user |

Experimental plans:

| Plan | Monthly credits |
|---|---:|
| FREE | 100 |
| BASIC | 500 |
| PRO | 1,500 |
| PREMIUM | 4,000 |

Plan prices, currency, features, and billing interval must be owner-configured in the database/admin UI. Do not hardcode prices in `ai.html`, `assets/js/ai-designer.js`, or other browser code.

## 4. Reservation and settlement lifecycle

Every paid operation follows this order:

1. **Estimate** credits from server-side configuration.
2. **Display** the estimate before the user confirms the action.
3. **Check** balance using an atomic DB function.
4. **Reserve** credits atomically with an idempotency key.
5. **Execute** the operation (job/provider call).
6. **Finalize** on success, recording a `USAGE` transaction.
7. **Refund** the full reservation on failure, cancellation, or timeout.
8. **Expire** stale reservations after a configured TTL.

Rules:

- Never charge for failed operations.
- Never deduct twice for retried jobs with the same idempotency key.
- Never grant credits repeatedly on logout/login.
- Never activate subscription credits from a frontend success message.
- Budget checks must happen server-side before provider calls.
- Client-supplied prices, credits, or balances are ignored.

## 5. Maximum spend and circuit breakers

Add configurable controls (owner/admin only) before enabling any paid provider:

| Control | Purpose |
|---|---|
| Per-provider daily/monthly spend cap | Hard stop before provider spend exceeds approved budget. |
| Per-operation max attempts | Prevent indefinite retries of expensive image generation. |
| Per-user cooldown | Limit abusive repeated generations. |
| Paid-mode confirmation | Require explicit admin/user opt-in before a paid route. |
| Provider health cooldown | Temporarily disable a provider after repeated quota/auth failures. |
| Queue timeout | Refund/expire reservations for long-running free jobs such as Stable Horde. |
| Alert threshold | Notify owner at configurable spend percentage. |

Current rate limiting is process-local (`AI_REQUESTS_PER_15_MIN`) and must not be treated as a durable billing control.

## 6. Internal telemetry schema

Record metadata only:

- `provider`
- `model`
- `operation`
- `input_tokens`
- `output_tokens`
- `image_count`
- `actual_cost` + `cost_currency`
- `user_id`
- `project_id`
- `job_id`
- `execution_ms`
- `success` / `error_code`
- `created_at`

Do **not** record:

- raw prompts or design briefs
- images or base64 payloads
- API keys/tokens
- full file contents
- service-role credentials
- raw webhook payloads (store a hash only)

The existing `server/services/ai-usage.js` JSONL log already follows a metadata-only model with hashed user references. The proposed `ai_usage_events` table must preserve the same privacy boundary while enabling admin filtering.

## 7. Example scenarios

### Free provider operation

- Provider cost: potentially zero, subject to current provider pricing verification.
- Customer credits: whatever the owner configures for the operation. If the owner wants free generation, set operation price to 0 and display “Free”.
- Current site does not yet have HFD credits; this is a target behavior for Phase 7.

### Paid explicit operation

- User/admin explicitly selects paid provider/model.
- Server shows estimated credits and, if applicable, a paid-provider notice.
- Credits are reserved before the request and finalized only after success.
- Provider cost is logged internally, never shown as customer credits.

### Failed or timed-out operation

- Reservation is refunded in full.
- Usage event records `success=false` and an error code.
- UI reports failure accurately; no image is shown as successful.
- Retry uses the same idempotency key where safe, or a new explicitly confirmed key.

### Subscription payment

- Payment event is verified by provider signature/HMAC.
- Event ID is stored once; duplicate webhooks are ignored.
- Credits are granted only after verification and only once per period.
- Failed/cancelled payments grant nothing.

## 8. Required owner decisions before production

1. Confirm whether experimental credit prices become production prices.
2. Confirm whether currently free Pollinations/Stable Horde generation should cost customer credits.
3. Confirm plan prices/currencies and FREE-plan behavior.
4. Confirm which paid providers, if any, are enabled.
5. Confirm daily/monthly spend caps and alert thresholds.
6. Confirm Paymob capabilities: one-time payments, recurring billing, refunds.
7. Confirm whether subscription renewals are automatic or manually initiated.
8. Re-verify current provider pricing before any “free” claim is displayed.

## 9. Phase 0 status

- No cost changes implemented.
- No provider mode changed.
- No keys or env values changed.
- No billing/subscription activated.
- Prior provider policy remains: free-first `auto`, no automatic paid fallback.
