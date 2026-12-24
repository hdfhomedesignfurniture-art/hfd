# HFD AI Chat Engine - setup

The HFD storefront chatbot has a secure server-side chat endpoint. The floating HFD AI Assistant launcher has been removed from the storefront pages, so customers no longer see a chat button. The `/api/chat` endpoint, the secure server configuration, and the reusable widget code in `assets/js/store.js` remain available if the launcher is added back later. The browser never receives a provider key.

## Enable AI chat

1. Open a terminal in the `HFD` project folder.
2. Copy `server/.env.example` to `server/.env` if you have not already done so.
3. Add a provider key to `server/.env`. The recommended option is a free-tier Gemini key:

   ```env
   AI_CHAT_PROVIDER=auto
   GEMINI_API_KEY=your_real_private_gemini_key
   GEMINI_CHAT_MODEL=gemini-3.5-flash-lite
   AI_CHAT_TIMEOUT_MS=45000
   ```

   `auto` uses Gemini when `GEMINI_API_KEY` is present (or a Gemini key is saved in the admin dashboard) and never starts a paid OpenAI call on its own. Set `AI_CHAT_PROVIDER=openai` explicitly, or `AI_CHAT_ALLOW_PAID=1`, to use OpenAI. An admin can also save a Gemini key under **Settings → AI Image Generation**; the same server-side key is reused for chat. Keys are never returned to the browser.

4. Start or restart the site:

   ```bash
   node server/app.js
   ```

5. The floating assistant button is intentionally removed from the storefront. Call `POST /api/chat` directly, or re-add the widget markup to a page if you want the bottom-right launcher back.

## Free-tier rationale and limits

Gemini's text models have a genuine free tier: no payment method or billing account is required for the listed Flash/Flash-Lite models. Google applies per-project RPM, TPM and RPD limits rather than a fixed public number, and daily quotas reset at midnight Pacific. As of December 2026 the free-tier text models include `gemini-3.5-flash-lite` (default here, higher daily quota), `gemini-3.8-flash`, `gemini-3.6-flash` and `gemini-3.1-flash-lite`. Model availability can change; check Google AI Studio before deploying a new default.

Gemini **image** models are not on the free API tier. The chat engine therefore only calls free text models and never switches to a paid image model. If a 429 is a per-minute rate limit it returns a retryable `rate` error; if it is a daily/free-tier quota or `limit: 0` it returns a non-retryable `quota` message. A missing key returns a clear `503` configuration error.

## API

`POST /api/chat`

Request JSON:

```json
{
  "messages": [
    { "role": "user", "content": "Can you recommend a bed?" }
  ]
}
```

The server validates message roles and lengths, limits the conversation context to 12 messages, applies the existing per-IP request limiter, and builds context from the live Supabase product catalogue. The reply is grounded in HFD product names and listed prices.

The endpoint returns:

```json
{
  "reply": "The Aria bed is EGP 34,700.",
  "structured": {
    "intent": "product_discovery",
    "quickReplies": ["Show bedroom ideas"],
    "links": [{ "label": "Shop", "href": "shop.html" }]
  },
  "provider": "gemini",
  "model": "gemini-3.5-flash-lite",
  "freeTier": true
}
```

`structured` is normalised on the server. Unknown intents become `general`, and links are limited to a safe allowlist of internal HFD pages so the model cannot invent external URLs. If a provider returns plain text instead of JSON, `reply` is still returned with an empty structure.

## Configuration

- `AI_CHAT_PROVIDER` - `auto` (default, free Gemini only), `gemini` or `openai`.
- `AI_CHAT_ALLOW_PAID` - set to `1` to let `auto` fall back to OpenAI when configured. Default `0`.
- `GEMINI_API_KEY` - private server-side key; free text tier is sufficient for chat.
- `GEMINI_CHAT_MODEL` - free text model name (default `gemini-3.5-flash-lite`).
- `GEMINI_CHAT_FALLBACK_MODELS` - optional comma-separated models tried only when the configured model is unavailable (HTTP 404).
- `OPENAI_API_KEY` - optional alternative provider, server-side only.
- `OPENAI_CHAT_MODEL` - OpenAI chat model name (default `gpt-4.1-mini`).
- `AI_CHAT_TIMEOUT_MS` - provider timeout in milliseconds (default `45000`).
- `AI_REQUESTS_PER_15_MIN` - shared per-IP request limit for AI endpoints (default `8`).

`GET /api/health` reports `aiChat.provider`, `aiChat.model`, `aiChat.configured` and `aiChat.freeTier` without exposing a key.

## Usage logging

Chat and image requests append metadata-only JSON Lines to `server/.data/ai-usage.log` (git-ignored, mode `0600`). A line records the surface, provider, model, outcome, error category, status, duration and a truncated hashed user reference for signed-in requests. Prompts, replies, images, API keys and raw user IDs are never logged. Set `AI_USAGE_LOG_DISABLE=1` to disable, or `AI_USAGE_LOG_FILE` to use another private path. The admin **Settings → AI Provider Status (Experimental)** panel shows recent activity.

## Existing features preserved

- AI Room Designer continues to use `/api/designs/generate` and `/api/designs/refine`.
- Visual Search continues to use `/api/visual-search`.
- Existing product catalogue, cart, wishlist, account flow, and social-auth UI are not replaced.
- Chat history is kept in the current browser page session only. It is not persisted to a customer profile or sent with account identifiers.

## Security and production notes

- Never put the API key in HTML, CSS, or browser JavaScript.
- Keep `server/.env` private and do not commit it.
- Use HTTPS in production.
- The current login/register experience is documented as a browser-only demo; do not treat it as production identity verification.
- The chat endpoint currently provides product discovery and guidance. It does not create orders, access customer account records, or run room-design/image-search actions automatically.
- Free-tier prompts may be used by Google to improve its products. Do not send confidential customer data through the free tier; use a paid project with a spend cap if that is required.
