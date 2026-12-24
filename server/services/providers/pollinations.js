/* Pollinations Classic image provider.
 *
 * Free, no signup and no API key: https://image.pollinations.ai/prompt/...
 * The Classic API is deliberately rate-limited to one image every 45 seconds
 * per IP and only serves the `sana` model. It is text-to-image only, so room
 * photo edits are routed to Stable Horde by the `auto` provider.
 *
 * We deliberately do not use the paid gen.pollinations.ai key even when one is
 * present in the environment: a zero-balance key must not produce a fake
 * "configured" state or an accidental paid fallback.
 */
const crypto = require("node:crypto");

const DEFAULT_BASE = "https://image.pollinations.ai";
const FREE_INTERVAL_SECONDS = 45;
const FREE_MODEL = "sana";

const usage = {
  startedAt: new Date().toISOString(),
  requests: 0,
  generated: 0,
  failed: 0,
  rateLimited: 0,
  lastError: null
};

function providerError(message, status = 502, category = "provider", extra = {}) {
  return Object.assign(new Error(message), { status, category, retryable: false, ...extra });
}

function baseUrl() {
  return String(process.env.POLLINATIONS_CLASSIC_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

function timeoutMs() {
  const value = Number(process.env.POLLINATIONS_TIMEOUT_MS || process.env.AI_REQUEST_TIMEOUT_MS || 120000);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 180000) : 120000;
}

function model(override) {
  return String(override || process.env.POLLINATIONS_IMAGE_MODEL || FREE_MODEL).trim() || FREE_MODEL;
}

function dimensions(aspectRatio) {
  const ratio = String(aspectRatio || "4:3");
  const map = {
    "1:1": [768, 768],
    "4:3": [768, 576],
    "3:4": [576, 768],
    "3:2": [768, 512],
    "2:3": [512, 768],
    "16:9": [768, 432],
    "9:16": [432, 768]
  };
  return map[ratio] || [768, 576];
}

function imageMime(buffer, contentType) {
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("image/")) return type;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

function retryAfter(response, text) {
  const header = response?.headers?.get?.("retry-after");
  if (header) {
    const numeric = Number(header);
    if (Number.isFinite(numeric) && numeric >= 0) return Math.min(Math.ceil(numeric), 90);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(90, Math.ceil((date - Date.now()) / 1000)));
  }
  const match = /retry after\s+(\d+)\s*s/i.exec(text || "");
  if (match) return Math.min(Number(match[1]), 90);
  return null;
}

function parseError(text) {
  try {
    const parsed = JSON.parse(text || "{}");
    return {
      code: String(parsed?.error?.code || parsed?.code || ""),
      message: String(parsed?.error?.message || parsed?.message || "")
    };
  } catch {
    return { code: "", message: String(text || "").replace(/\s+/g, " ").slice(0, 240) };
  }
}

function classify(status, text, wait) {
  const info = parseError(text);
  const haystack = `${info.code} ${info.message}`.toLowerCase();
  if (status === 402 || status === 429 || /free_limit|rate.?limit/.test(haystack)) {
    return providerError(
      `Pollinations' free tier allows one image every ${FREE_INTERVAL_SECONDS} seconds. Wait for the free slot and try again.`,
      429,
      "rate",
      { retryable: true, retryAfterSeconds: wait || FREE_INTERVAL_SECONDS }
    );
  }
  if (status === 403) {
    return providerError(
      "This Pollinations model is not included in the free Classic API. Use the free `sana` model or choose Stable Horde for image editing.",
      403,
      "auth"
    );
  }
  if ([500, 502, 503, 504].includes(status) || /unavailable|overload|at its limit/.test(haystack)) {
    return providerError(
      "Pollinations' free image service is busy right now. Wait a moment and retry; no paid fallback was used.",
      503,
      "overload",
      { retryable: true, retryAfterSeconds: wait || 10 }
    );
  }
  return providerError(
    info.message
      ? `Pollinations could not generate the image: ${info.message}`
      : `Pollinations returned HTTP ${status}.`,
    status >= 400 ? status : 502,
    "provider"
  );
}

async function generateImage({ prompt, images = [], aspectRatio, modelOverride } = {}) {
  const cleanPrompt = String(prompt || "").trim().slice(0, 4000);
  if (!cleanPrompt) throw providerError("Describe what you want the AI to create.", 400, "request");
  if (Array.isArray(images) && images.length) {
    throw providerError(
      "Pollinations' free Classic API is text-to-image only. Choose Stable Horde or Free auto to edit an uploaded room photo.",
      400,
      "unsupported"
    );
  }

  const [width, height] = dimensions(aspectRatio);
  const selectedModel = model(modelOverride);
  const seed = crypto.randomInt(1, 2147483647);
  const url = `${baseUrl()}/prompt/${encodeURIComponent(cleanPrompt)}`
    + `?width=${width}&height=${height}&model=${encodeURIComponent(selectedModel)}&seed=${seed}&nologo=true`;

  usage.requests += 1;
  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Accept: "image/jpeg,image/png,image/webp,application/json" },
      signal: AbortSignal.timeout(timeoutMs())
    });
  } catch (raw) {
    usage.failed += 1;
    const timeout = raw?.name === "TimeoutError" || raw?.name === "AbortError" || /timed? ?out/i.test(raw?.message || "");
    const error = providerError(
      timeout
        ? "Pollinations took too long to respond. Please retry."
        : "Pollinations could not be reached. Check the server's internet connection and retry.",
      timeout ? 504 : 502,
      timeout ? "timeout" : "network",
      { retryable: true }
    );
    usage.lastError = { at: new Date().toISOString(), category: error.category, message: error.message };
    throw error;
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const wait = retryAfter(response, text);
    const error = classify(response.status, text, wait);
    usage.failed += 1;
    if (error.category === "rate") usage.rateLimited += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category, status: response.status, message: error.message };
    throw error;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const mimeType = imageMime(buffer, response.headers.get("content-type"));
  if (!buffer.length || !mimeType) {
    usage.failed += 1;
    const error = providerError("Pollinations did not return a usable image. Please try again.", 502, "no_image");
    usage.lastError = { at: new Date().toISOString(), category: error.category, message: error.message };
    throw error;
  }

  usage.generated += 1;
  return {
    dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
    mimeType,
    model: selectedModel,
    provider: "pollinations"
  };
}

function describe() {
  return {
    provider: "pollinations",
    label: "Pollinations Classic (free, no key)",
    configured: true,
    requiresKey: false,
    supportsImageToImage: false,
    maxInputImages: 0,
    model: model(),
    freeTier: `Free, no signup: one image every ${FREE_INTERVAL_SECONDS}s per server IP, 768px maximum, text-to-image only.`,
    usage: JSON.parse(JSON.stringify(usage))
  };
}

async function testConnection() {
  let response;
  try {
    response = await fetch(`${baseUrl()}/models`, { signal: AbortSignal.timeout(20000) });
  } catch (raw) {
    throw providerError(
      "Could not reach Pollinations. Check the server's internet connection.",
      502,
      "network"
    );
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const error = classify(response.status, text, retryAfter(response, text));
    throw error;
  }
  let models = [];
  try { models = JSON.parse(text); } catch { /* keep empty */ }
  return {
    ok: true,
    provider: "pollinations",
    model: model(),
    models: Array.isArray(models) ? models : [],
    message: `Connected to the free Pollinations Classic API. Model: ${model()}.`
  };
}

const PollinationsImageProvider = {
  id: "pollinations",
  isConfigured: () => true,
  configuredModel: model,
  generateImage,
  describe,
  testConnection
};

module.exports = { PollinationsImageProvider, FREE_INTERVAL_SECONDS, FREE_MODEL };
