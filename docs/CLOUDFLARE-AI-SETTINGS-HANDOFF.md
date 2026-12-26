# AI Provider Trial-and-Error Handoff

## Purpose

This document records the provider trials, failed attempts, root causes, fixes,
and later switching instructions for HFD's AI image providers.

It is meant to prevent a later agent from repeating the same investigation.

## What Was Going Wrong

The admin connection test returned:

```text
Cloudflare rejected the image request format. Verify the prompt and all reference images.
```

This message was misleading.

The `POST /api/admin/ai-settings/test` route does not send a prompt or an
image. It calls `CloudflareImageProvider.testConnection()`, which performs a
GET request to the Cloudflare model-catalog endpoint.

The actual Cloudflare response was:

```json
{
  "success": false,
  "errors": [
    {
      "code": 9106,
      "message": "Authentication failed (status: 400)"
    }
  ]
}
```

The backend classified every HTTP 400 or 422 from Cloudflare as an image
request-format error. Therefore, the displayed message described a prompt or
image problem even though the real problem was authentication.

The environment file also contained duplicate Cloudflare entries. The backend
loads the first occurrence of a variable, so the first token was selected.
That token was not valid for the account.

## Trial-and-Error Ledger

This is the complete troubleshooting sequence for the Cloudflare issue.

| Trial | Result | Conclusion |
| --- | --- | --- |
| Test the admin connection endpoint | HTTP 400 with “rejected the image request format” | The message was misleading; the test does not send a prompt or image. |
| Inspect the actual Cloudflare response | HTTP 400, `Authentication failed (status: 400)` | The failure was authentication, not multipart formatting. |
| Inspect the backend classifier | HTTP 400/422 was mapped to the image-format message | The backend hid the real authentication detail. |
| Inspect root `.env` | Duplicate account ID and token entries | The environment loader keeps the first occurrence. |
| Test the first token | Authentication failed | It was not a valid Cloudflare token for the account. |
| Test the second token with the second account ID | HTTP 401 | The token/account pair did not authenticate. |
| Test the second token with the first account ID | HTTP 401 | The token was not valid for either tested account context. |
| Verify the newly created token with `/tokens/verify` | HTTP 200, status `active` | The token itself was valid and active. |
| Query the model catalog with the newly created token | HTTP 200; FLUX.2 Klein was returned | The token had Workers AI access and the model was available. |
| Run the backend's fresh-process Cloudflare test | Success | The backend loaded the corrected environment and authenticated. |

The first token was a short non-Cloudflare-format value. The second token was
longer but still failed authentication in both account contexts. The exact
values are intentionally omitted from this report.

The token that was shared in chat must be treated as exposed. It should be
rotated before production use. A later agent must not echo or write the token
into logs or documentation.

## What Was Fixed

The following fixes were applied:

1. A valid Cloudflare API token was created for account
   `c3883c25543aa23554d7f126208cd4d7`.
2. The token was granted:
   - `Workers AI - Read`
   - `Workers AI - Edit`
3. The root `.env` was updated with one account ID and one API token.
4. Duplicate `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` entries were
   removed.
5. The backend was tested in a fresh Node process.

The fresh-process test succeeded:

```text
Cloudflare authenticated and the configured FLUX.2 Klein model is available.
No image was generated.
```

The model-catalog request also returned HTTP 200 and found:

```text
@cf/black-forest-labs/flux-2-klein-4b
```

The real token value is intentionally not recorded in this document. It remains
only in the active root `.env` file.

## Provider-by-Provider Trial and Error

### `auto`

`auto` is the default routing mode.

- Text-to-image: Stable Horde.
- Uploaded/reference image editing:
  - Cloudflare if the Cloudflare account/token are configured.
  - Stable Horde otherwise.
- Paid providers are never selected by `auto`.
- A Cloudflare quota, authentication, request, or network failure does not
  silently fall back to Stable Horde.

The provider catalog description contains older wording saying Cloudflare is
“never selected automatically,” but the actual routing code and the current
README use the behavior above. The actual routing code is authoritative.

### Stable Horde: probabilistic community queue

Stable Horde is not a guaranteed instant provider. It is a shared community
queue with worker availability, queue position, and wait-time estimates that
can change.

Important behavior:

- Anonymous key `0000000000` works without an account.
- A registered free key raises priority.
- Queue position and `wait_time` are provider-reported estimates, not promises.
- The default model is `AbsoluteReality`.
- The provider supports text-to-image and one reference image.
- Multiple selected product references are not supported by Stable Horde.
- The default wait limit is 300 seconds (`STABLEHORDE_MAX_WAIT_MS`), clamped
  between 1 and 600 seconds.
- The default polling interval is 5 seconds, clamped between 50 ms and 30
  seconds.

Observed and tested queue outcomes:

1. A normal completed job returns a generated image.
2. A queue position of 42 with an estimated wait of 300 seconds was simulated
   in a test. The provider timed out with HTTP 504 and category `queue`.
3. On timeout, the backend attempts to cancel the Stable Horde job so it does
   not consume more server time.
4. `is_possible === false` means no worker is currently available for the
   selected model. The backend cancels and returns a retryable queue error.
5. A status-read 429 or 5xx can be retried without resubmitting the expensive
   generation.
6. A status-read 404 is retried twice before the backend gives up.
7. After repeated status errors, the backend cancels and reports the provider
   failure.

This is the “probability queue” behavior: a request can be accepted, then wait
for an available community worker. It may finish, time out, be cancelled, or
fail because the selected model has no available worker.

Stable Horde error categories:

- `auth`: API key rejected.
- `rate`: HTTP 429, retryable.
- `request`: HTTP 400 or invalid prompt/source.
- `overload`: HTTP 5xx, retryable.
- `queue`: timeout or no worker, retryable.
- `cancelled`: provider cancelled the job.
- `provider`: worker fault or unknown provider failure.
- `network`/`timeout`: connection or status-read failure.

The connection test only checks Stable Horde performance/status and optional
account access. It does not generate an image.

### Cloudflare

Cloudflare is an image-to-image testing provider fixed to:

```text
@cf/black-forest-labs/flux-2-klein-4b
```

It requires:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`
- Workers AI Read and Edit permissions

Cloudflare behavior:

- Supports one source/room image plus up to three product references.
- Inputs are resized to fit 512×512 and sent as JPEG multipart fields.
- The HFD daily cap defaults to 5 and accepts 0–5.
- The daily cap is HFD's internal cap, not Cloudflare's account-wide neuron
  allocation.
- Authentication, model-catalog, and local validation calls do not consume the
  HFD generation cap.
- A submitted generation POST consumes the cap even if Cloudflare rejects it.
- Network failures with uncertain outcomes keep the reservation to prevent
  duplicate spending.

Cloudflare error categories:

- `configuration`: missing account ID/token or invalid daily limit.
- `auth`: token rejected.
- `permission`: token lacks account/Workers AI access.
- `model`: configured model not found.
- `quota`: exhausted account quota/billing.
- `rate`: HTTP 429.
- `request`: HTTP 400/422.
- `network`/`timeout`: request could not be completed reliably.
- `usage_ledger`: local cap file lock/read/write problem.

The earlier 400 was misclassified as `request`. The actual response was
authentication failure. The backend should preserve the upstream authentication
detail in future fixes rather than presenting it as prompt/image formatting.

### Gemini

Gemini is an opt-in paid/credentialed provider.

- API key: `GEMINI_API_KEY`
- Model: `GEMINI_IMAGE_MODEL`
- Fallback models: `GEMINI_IMAGE_FALLBACK_MODELS`
- The admin test calls the model catalog.
- It does not silently fall back to another provider in `auto`.

Known error distinctions:

- 401: credential rejected.
- 403 with billing/quota wording: billing or project access.
- 404: model unavailable.
- 400 with credential wording: authentication.
- 429:
  - per-minute/per-second throttle: retryable.
  - daily/free-tier quota: non-retryable until quota changes.
- 408/5xx: retryable overload or timeout.
- Safety-policy rejection: request blocked.

Do not assume that a 429 is retryable. Gemini's code distinguishes a
per-minute throttle from a daily quota or a project with limit 0.

### MeltFlex

MeltFlex is a paid provider with one room-photo reference.

- API key: `MELTFLEX_API_KEY`
- One room photo only.
- Multiple product references are rejected.
- The source is compressed and resized before submission.
- The model is fixed to `1K · quick`.

Error categories:

- `auth`: invalid API key.
- `billing`: insufficient credits or inactive subscription.
- `rate`: HTTP 429, retryable.
- `overload`: HTTP 5xx, retryable.
- `request`: invalid image or prompt.
- `network`/`timeout`: connection failure.
- `no_image`: provider returned no usable image.

### fal.ai

fal.ai is a paid durable-queue provider.

- API key: `FAL_KEY`
- Server-only key; it cannot be entered through the admin form.
- Model: `FAL_IMAGE_MODEL`, default `fal-ai/nano-banana-2/edit`
- Supports room and selected product references.
- Uses a durable queue and can resume an existing request.

Important failure behavior:

- A submission timeout is `submission_unknown`; HFD does not resubmit because
  the original request may have reached fal.
- Check fal usage before retrying an uncertain submission.
- Cancellation failure is reported as uncertain because the provider request
  may still finish and incur a charge.
- Queue status is checked without resubmitting the generation.
- Pricing estimation failure is logged and generation continues.

Error categories include:

- `billing`: balance exhausted.
- `auth`: invalid/revoked key.
- `permission`/`provider_access`: model or account access denied.
- `model`: endpoint unavailable.
- `rate`: HTTP 429.
- `submission_unknown`: request outcome uncertain.
- `cancellation_uncertain`: cancellation could not be confirmed.
- `generation`: provider could not generate the image.
- `no_image`: completed request had no image URL.

## Current Environment Variables

The current backend loads `server/.env` first and falls back to the root `.env`.
The root `.env` is currently the active fallback file because
`server/.env` does not exist.

The required Cloudflare variables are:

```env
CLOUDFLARE_ACCOUNT_ID=<32-character account ID>
CLOUDFLARE_API_TOKEN=<Cloudflare API token>
CLOUDFLARE_AI_DAILY_REQUEST_LIMIT=5
```

Rules:

- Keep only one occurrence of each Cloudflare variable.
- Do not add the token to browser code or admin settings.
- The token must belong to the account ID.
- The token must have both Workers AI Read and Workers AI Edit permissions.
- Restart the backend after changing `.env`.

The backend's environment loader gives existing process environment variables
precedence. If a process was started before `.env` changed, restart it.

## How the Connection Test Works

The admin test:

1. Authenticates the admin.
2. Sends `provider`, `model`, and optional `apiKey` to
   `/api/admin/ai-settings/test`.
3. For Cloudflare, calls the model-catalog endpoint:

```text
GET /accounts/{accountId}/ai/models/search
```

4. Checks that the configured model appears in the result.

It does **not** generate an image. It does not send a prompt or reference image.
The 400 response was therefore not caused by a malformed prompt or image.

The actual image-generation request is separate. It sends a multipart request
containing:

- `prompt`
- `input_image_0` through `input_image_3`

The source/room image is first, followed by selected product references.

## Switching Providers

Provider selection is controlled by the admin AI settings or by
`AI_IMAGE_PROVIDER`.

Supported provider IDs:

- `auto`
- `stablehorde`
- `gemini`
- `meltflex`
- `fal`
- `cloudflare`

### Admin panel

In the admin panel:

1. Open the AI provider settings.
2. Select the provider.
3. Save the settings.
4. Use **Test connection** to verify the provider.

### Environment fallback

Set this in the active `.env` file:

```env
AI_IMAGE_PROVIDER=cloudflare
```

Then restart the backend.

`auto` behavior:

- Uses Cloudflare for image-to-image requests when Cloudflare is configured.
- Falls back to Stable Horde only when Cloudflare is not configured.
- Does not silently switch providers after a Cloudflare quota or request error.

For a provider change to take effect, restart the backend when the provider is
set through `.env`. The admin settings file can override the environment
provider.

## Switching Models

### Cloudflare model

Cloudflare is currently fixed to:

```text
@cf/black-forest-labs/flux-2-klein-4b
```

The admin model field is disabled for Cloudflare. Changing the model through
the admin UI is not supported.

The model is defined in:

```text
server/services/providers/cloudflare.js
```

It is used by:

- The model-catalog test
- The image-generation endpoint
- The provider description

To switch to another Cloudflare model, update the `MODEL` constant in that file,
then verify that the new model:

- Supports the required image-editing/multipart input.
- Accepts the `prompt` field.
- Accepts the `input_image_0` through `input_image_3` fields.
- Returns an image in a format the backend can parse.

After changing the model, update the Cloudflare provider tests and
documentation. Do not assume that another Workers AI model has the same
multipart schema.

### Other providers

For providers whose model field is enabled in the admin panel:

- Stable Horde: model preferences are configurable.
- Gemini: model and fallback models are configurable.
- fal.ai: model is configurable through the admin setting or
  `FAL_IMAGE_MODEL`.
- MeltFlex: the model is fixed by the provider integration.

The admin model field is disabled for `auto`, `meltflex`, and `cloudflare`.

## Safe Verification Commands

Use a fresh backend process to verify the Cloudflare configuration:

```powershell
node -e "const path=require('node:path'); const runtime=require('./server/services/runtime'); runtime.loadEnv(path.join(process.cwd(),'server','.env'),path.join(process.cwd(),'.env')); const {CloudflareImageProvider}=require('./server/services/providers/cloudflare'); CloudflareImageProvider.testConnection().then(r=>console.log(r.message)).catch(e=>console.log(e.status,e.category,e.message));"
```

This command does not print the token.

To verify a token directly with Cloudflare, use the token verification endpoint,
but never paste the token into documentation or logs:

```text
GET /accounts/{accountId}/tokens/verify
```

## Security Note

The token previously shared in chat should be treated as exposed. A later
agent should not echo it, write it into documentation, or include it in logs.
If the token is changed again, update only the active `.env` file and restart
the backend.
