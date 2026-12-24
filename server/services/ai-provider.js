/* HFD AI image provider.
 *
 * All image generation goes through Google's Gemini Developer API
 * (generativelanguage.googleapis.com). The API key lives only in server/.env
 * and is never exposed to the browser. The model is configuration-driven so a
 * newer Nano Banana model can be adopted without touching application code;
 * the fallback list keeps deployments working when a key cannot access the
 * configured default.
 *
 * Reliability:
 *  - Transient failures (rate limits, overload, gateway errors, timeouts) are
 *    retried with exponential backoff and jitter.
 *  - Retry-After (header or Google RetryInfo) is always honoured.
 *  - Duplicate in-flight requests are de-duplicated and a concurrency cap
 *    protects both this server and the provider quota.
 *  - Errors are classified (auth, billing/quota, rate, model, overload,
 *    safety) so the studio shows an accurate message and never a fake image.
 */
const crypto = require("node:crypto");
const { getAiSettings } = require("./ai-settings");

const DEFAULT_MODEL = "gemini-nano-banana-2.1";
const FALLBACK_MODELS = ["gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-2.5-flash-image"];
const SUPPORTED_INPUT = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
const MAX_INLINE_BYTES = 7 * 1024 * 1024;

function apiKey() {
  const settings = getAiSettings();
  return String(settings.keys.gemini || process.env.GEMINI_API_KEY || "").trim();
}

function baseUrl() {
  return String(process.env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
}

function configuredModel() {
  const settings = getAiSettings();
  return String(settings.models.gemini || process.env.GEMINI_IMAGE_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
}

function modelCandidates() {
  const configured = configuredModel();
  const extra = String(process.env.GEMINI_IMAGE_FALLBACK_MODELS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return [...new Set([configured, ...extra, ...FALLBACK_MODELS].filter(Boolean))];
}

function providerLabel(model) {
  return model || configuredModel();
}

function isConfigured() {
  return Boolean(apiKey());
}

function timeoutMs() {
  const value = Number(process.env.AI_REQUEST_TIMEOUT_MS || 180000);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 300000) : 180000;
}

function maxAttempts() {
  const value = Number(process.env.GEMINI_MAX_ATTEMPTS || 3);
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 1), 5) : 3;
}

function maxConcurrency() {
  const value = Number(process.env.GEMINI_MAX_CONCURRENCY || 3);
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 1), 12) : 3;
}

function configuredError(message, status = 503) {
  return Object.assign(new Error(message), { status });
}

function normalisePart(part) {
  if (!part || typeof part !== "object") return null;
  if (typeof part.text === "string" && part.text.trim()) return { text: part.text.trim().slice(0, 12000) };
  const buffer = part.image || part.buffer;
  if (buffer && Buffer.isBuffer(buffer) && buffer.length) {
    const mimeType = String(part.mimeType || part.mime_type || "image/jpeg").toLowerCase();
    if (!SUPPORTED_INPUT.has(mimeType)) throw configuredError("Unsupported reference image format. Upload JPG, PNG, WebP or HEIC; PDF and DWG files must first be converted to an image.", 415);
    if (buffer.length > MAX_INLINE_BYTES) throw configuredError("Each reference image must be 7 MB or smaller.", 413);
    return { inline_data: { mime_type: mimeType, data: buffer.toString("base64") } };
  }
  return null;
}

function extractImage(payload) {
  const candidate = payload?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  for (const part of parts) {
    if (part?.inlineData?.data) {
      return { data: part.inlineData.data, mimeType: part.inlineData.mimeType || part.inlineData.mime_type || "image/png" };
    }
    if (part?.inline_data?.data) {
      return { data: part.inline_data.data, mimeType: part.inline_data.mime_type || part.inline_data.mimeType || "image/png" };
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Provider error classification                                              */
/* -------------------------------------------------------------------------- */

function googleErrorInfo(payload) {
  const error = payload?.error || {};
  const details = Array.isArray(error.details) ? error.details : [];
  const reasonEntry = details.find(entry => entry && (entry.reason || entry.errorInfo?.reason));
  const retryEntry = details.find(entry => entry && entry.retryDelay);
  const quotaEntry = details.find(entry => entry && Array.isArray(entry.violations) && entry.violations.length);
  const violations = Array.isArray(quotaEntry?.violations) ? quotaEntry.violations : [];
  return {
    message: String(error.message || ""),
    status: String(error.status || ""),
    reason: String(reasonEntry?.reason || reasonEntry?.errorInfo?.reason || ""),
    retryDelay: String(retryEntry?.retryDelay || ""),
    quotaIds: violations.map(entry => String(entry.quotaId || "")).filter(Boolean).join(","),
    quotaMetric: String(violations[0]?.quotaMetric || "")
  };
}

function retryAfterSeconds(response, payload) {
  const header = response?.headers?.get?.("retry-after");
  if (header) {
    const numeric = Number(header);
    if (Number.isFinite(numeric) && numeric >= 0) return Math.min(Math.ceil(numeric), 90);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(90, Math.ceil((date - Date.now()) / 1000)));
  }
  const info = googleErrorInfo(payload);
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(info.retryDelay);
  if (match) return Math.min(Math.ceil(Number(match[1])), 90);
  return null;
}

function classifyError(payload, status, model) {
  const info = googleErrorInfo(payload);
  const haystack = `${info.status} ${info.reason} ${info.quotaIds} ${info.message}`.toLowerCase();
  const make = (category, message, extra = {}) => Object.assign(
    configuredError(message, status || 502),
    { category, providerStatus: status, retryable: false, ...extra }
  );

  if (status === 401) {
    return make("auth", "The AI image service rejected the configured credentials. Check GEMINI_API_KEY in server/.env.");
  }
  if (status === 403) {
    if (/billing|quota|credit|payment|plan/i.test(haystack)) {
      return make("billing", "The Gemini project cannot generate images because billing, quota or plan access is disabled. Enable billing/quota for the project and retry.");
    }
    return make("auth", "The configured Gemini API key does not have permission to use this image model.");
  }
  if (status === 404) {
    return make("model", "The configured Gemini image model is unavailable for this API key.");
  }
  if (status === 400) {
    if (/api[\s_-]?key|credential|unauthenticated/i.test(haystack)) {
      return make("auth", "The AI image service rejected the configured credentials. Check GEMINI_API_KEY in server/.env.");
    }
    return make("request", info.message
      ? `The AI image service rejected the request: ${info.message.slice(0, 240)}`
      : "The AI image service rejected the request. Change the prompt or reference image and try again.");
  }
  if (status === 429) {
    // Google returns HTTP 429 for three different situations:
    //   1. a per-minute/per-second throttle that clears on its own (retryable);
    //   2. a daily/free-tier quota that only resets later (not retryable now);
    //   3. a project with no image quota at all, e.g. a free-tier daily limit
    //      of 0 because billing is not enabled (never fixes itself on retry).
    // Retrying (2)/(3) burns time and hides the real problem, so classify them
    // as quota and tell the operator what to change.
    const perMinute = /per[\s_-]?minute|per[\s_-]?second|requests? per (?:minute|second)|rate[\s_-]?limit|too many requests/i.test(haystack);
    const daily = /per[\s_-]?day|daily|per[\s_-]?day limit/i.test(`${info.quotaIds} ${info.message}`);
    const quotaSignal = /quota|billing|credit|free tier|plan|exceeded your current quota/i.test(haystack);
    // `limit: 0` (seen as "Generate content requests per day limit exceeded on
    // Free Tier") means this model is not on the free tier at all.
    const zeroLimit = /limit:\s*0(?:\D|$)/i.test(info.message);
    if (zeroLimit || (quotaSignal && (daily || !perMinute))) {
      const modelNote = model ? ` for ${model}` : "";
      const message = zeroLimit
        ? `The Gemini project has no image-generation quota${modelNote}: its daily free-tier limit is 0. Enable billing in Google AI Studio or use a project/API key that has image quota.`
        : `The Gemini image quota${modelNote} is exhausted (daily/free-tier limit). Check quota and billing in Google AI Studio; it does not recover by retrying immediately.`;
      return make("quota", message);
    }
    if (perMinute) {
      return make("rate", "The AI image service is receiving too many requests right now (rate limit). Wait a few seconds and try again.", { retryable: true });
    }
    return make("rate", "The AI image service is rate-limited right now. Wait a few seconds and try again.", { retryable: true });
  }
  if (status === 408) {
    return make("timeout", "The AI image service took too long to respond. Please retry.", { retryable: true });
  }
  if ([500, 502, 503, 504].includes(status) || /unavailable|overloaded|internal/i.test(haystack)) {
    return make("overload", "The AI image model is temporarily overloaded. Please retry in a moment.", { retryable: true });
  }
  if (/safety|blocked|policy|prohibited/i.test(haystack)) {
    return make("safety", "This request was blocked by the AI safety policy. Try a different image or prompt.");
  }
  return make("provider", info.message
    ? `The AI image service could not complete the request: ${info.message.slice(0, 240)}`
    : `The AI image service returned HTTP ${status}.`);
}

function networkError(error) {
  const timeout = error?.name === "TimeoutError" || error?.name === "AbortError" || /timed? ?out/i.test(error?.message || "");
  return Object.assign(
    configuredError(timeout
      ? "The AI image service took too long to respond. Please retry."
      : "The AI image service could not be reached. Check the server's internet connection and retry.",
    timeout ? 504 : 502),
    { category: timeout ? "timeout" : "network", retryable: true }
  );
}

/* -------------------------------------------------------------------------- */
/* Retry, concurrency and de-duplication                                      */
/* -------------------------------------------------------------------------- */

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function backoffMs(attempt, retryAfter) {
  if (retryAfter !== null && retryAfter !== undefined) {
    return Math.min(retryAfter * 1000, 30000);
  }
  const base = Math.min(800 * (2 ** (attempt - 1)), 8000);
  const jitter = base * (0.6 + Math.random() * 0.8);
  return Math.round(jitter);
}

let activeRequests = 0;
const waiting = [];

async function acquireSlot() {
  const limit = maxConcurrency();
  if (activeRequests < limit) {
    activeRequests += 1;
    return;
  }
  await new Promise(resolve => waiting.push(resolve));
  activeRequests += 1;
}

function releaseSlot() {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waiting.shift();
  if (next) next();
}

function dedupeKey({ prompt, images = [], aspectRatio, imageSize, modelOverride }) {
  const hash = crypto.createHash("sha256");
  hash.update(String(prompt || ""));
  hash.update(`|aspect:${String(aspectRatio || "")}|size:${String(imageSize || "")}`);
  hash.update(`|models:${modelOverride || modelCandidates().join(",")}`);
  for (const image of images) {
    const buffer = image?.image || image?.buffer;
    hash.update("|image:");
    if (Buffer.isBuffer(buffer)) hash.update(buffer);
    else hash.update(String(buffer || ""));
    hash.update(`:${String(image?.mimeType || image?.mime_type || "")}`);
  }
  return hash.digest("hex");
}

const inFlight = new Map();
const usage = {
  startedAt: new Date().toISOString(),
  requests: 0,
  generated: 0,
  failed: 0,
  deduped: 0,
  retries: 0,
  inFlight: 0,
  models: {},
  lastError: null
};

function recordModel(model, outcome) {
  const key = providerLabel(model);
  if (!usage.models[key]) usage.models[key] = { attempts: 0, success: 0, failure: 0 };
  usage.models[key].attempts += 1;
  usage.models[key][outcome] += 1;
}

function usageSnapshot() {
  return JSON.parse(JSON.stringify({ ...usage, inFlight: inFlight.size, active: activeRequests, maxConcurrency: maxConcurrency() }));
}

/* -------------------------------------------------------------------------- */
/* Request execution                                                          */
/* -------------------------------------------------------------------------- */

async function postGenerate(model, body) {
  const response = await fetch(`${baseUrl()}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs())
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function requestModel({ model, prompt, images, aspectRatio, imageSize }) {
  const parts = [{ text: String(prompt || "").trim().slice(0, 12000) }];
  for (const image of images) {
    const part = normalisePart(image);
    if (part) parts.push(part);
  }
  if (!parts[0].text) throw configuredError("Describe what you want the AI to create.", 400);

  const generationConfig = { responseModalities: ["TEXT", "IMAGE"] };
  const imageConfig = {};
  if (aspectRatio && String(aspectRatio).toLowerCase() !== "auto") imageConfig.aspectRatio = String(aspectRatio).slice(0, 12);
  if (imageSize) imageConfig.imageSize = String(imageSize).slice(0, 8);
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;

  const body = { contents: [{ role: "user", parts }], generationConfig };
  const attempts = maxAttempts();
  let attempt = 0;
  let retryCount = 0;

  while (true) {
    attempt += 1;
    let response;
    let payload;
    try {
      ({ response, payload } = await postGenerate(model, body));
    } catch (raw) {
      const error = networkError(raw);
      error.model = model;
      recordModel(model, "failure");
      const canRetry = error.retryable && attempt < attempts && !(error.category === "timeout" && attempt >= 2);
      if (!canRetry) { error.retryCount = retryCount; throw error; }
      usage.retries += 1;
      retryCount += 1;
      await sleep(backoffMs(attempt, null));
      continue;
    }

    // Some older models reject imageConfig fields. Retry once without the
    // optional output sizing instead of failing the whole request.
    if (!response.ok && response.status === 400 && generationConfig.imageConfig
      && /imageConfig|image_config|aspect|imageSize|unknown field|invalid json/i.test(JSON.stringify(payload))) {
      delete generationConfig.imageConfig;
      retryCount += 1;
      try {
        ({ response, payload } = await postGenerate(model, body));
      } catch (raw) {
        const error = networkError(raw);
        error.model = model;
        recordModel(model, "failure");
        const canRetry = error.retryable && attempt < attempts && !(error.category === "timeout" && attempt >= 2);
        if (!canRetry) { error.retryCount = retryCount; throw error; }
        usage.retries += 1;
        retryCount += 1;
        await sleep(backoffMs(attempt, null));
        continue;
      }
    }

    if (!response.ok) {
      const error = classifyError(payload, response.status, model);
      error.model = model;
      const wait = retryAfterSeconds(response, payload);
      if (wait !== null) error.retryAfterSeconds = wait;
      recordModel(model, "failure");
      const canRetry = error.retryable && attempt < attempts;
      if (!canRetry) { error.retryCount = retryCount; throw error; }
      usage.retries += 1;
      retryCount += 1;
      await sleep(backoffMs(attempt, wait));
      continue;
    }

    const image = extractImage(payload);
    if (!image?.data) {
      const text = (payload?.candidates?.[0]?.content?.parts || [])
        .map(part => part?.text || "").join(" ").trim();
      const error = configuredError(
        text
          ? `The AI service replied without an image: ${text.slice(0, 200)}`
          : "The AI service did not return an image. Check model access and API billing.",
        502
      );
      error.category = "no_image";
      error.model = model;
      error.retryCount = retryCount;
      recordModel(model, "failure");
      throw error;
    }
    recordModel(model, "success");
    return { dataUrl: `data:${image.mimeType};base64,${image.data}`, mimeType: image.mimeType, model, retryCount };
  }
}

const GeminiImageProvider = {
  isConfigured,
  configuredModel,
  providerLabel,
  modelCandidates,
  usage: usageSnapshot,

  /** Generate or edit one image. `images` accepts { buffer, mimeType } items. */
  async generateImage({ prompt, images = [], aspectRatio, imageSize, modelOverride } = {}) {
    if (!isConfigured()) {
      throw configuredError("AI image generation is not configured yet. Add GEMINI_API_KEY to server/.env and restart the server.");
    }

    // Identical simultaneous requests share one provider call. Sequential
    // requests still generate a fresh image, so retrying after a failure works.
    const key = dedupeKey({ prompt, images, aspectRatio, imageSize, modelOverride });
    const existing = inFlight.get(key);
    if (existing) {
      usage.deduped += 1;
      return existing;
    }

    const run = (async () => {
      await acquireSlot();
      usage.requests += 1;
      usage.inFlight = inFlight.size;
      try {
        const candidates = modelOverride
          ? [String(modelOverride), ...modelCandidates().filter(model => model !== modelOverride)]
          : modelCandidates();
        let lastError = null;
        let retryCount = 0;
        for (const model of candidates) {
          try {
            const result = await requestModel({ model, prompt, images, aspectRatio, imageSize });
            usage.generated += 1;
            return { ...result, retryCount: retryCount + (result.retryCount || 0), provider: "gemini" };
          } catch (error) {
            lastError = error;
            retryCount += error.retryCount || 0;
            // Only a model-not-found / unavailable response should move on to
            // the next candidate. Auth, quota, rate, safety and validation
            // errors are final (rate/quota belong to the whole project).
            if (error.providerStatus !== 404 && error.category !== "model") {
              error.retryCount = retryCount;
              throw error;
            }
            if (model !== candidates[candidates.length - 1]) retryCount += 1;
          }
        }
        if (lastError) lastError.retryCount = retryCount;
        throw lastError || configuredError("No Gemini image model is available for this API key.", 503);
      } catch (error) {
        usage.failed += 1;
        usage.lastError = {
          at: new Date().toISOString(),
          category: error.category || "unknown",
          status: error.status || error.providerStatus || null,
          message: String(error.message || "").slice(0, 240)
        };
        throw error;
      } finally {
        usage.inFlight = inFlight.size;
        releaseSlot();
      }
    })();

    inFlight.set(key, run);
    try {
      return await run;
    } finally {
      inFlight.delete(key);
    }
  },

  /** Backwards-compatible single-image editing helper. */
  async editImage({ image, mimeType, filename, prompt, aspectRatio } = {}) {
    return this.generateImage({
      prompt,
      images: [{ image, mimeType: mimeType || "image/jpeg", filename }],
      aspectRatio
    });
  },

  describe() {
    return {
      provider: "gemini",
      label: "Google Gemini (paid quota required)",
      configured: isConfigured(),
      requiresKey: true,
      supportsImageToImage: true,
      maxInputImages: 6,
      model: configuredModel(),
      fallbacks: modelCandidates().slice(1),
      maxAttempts: maxAttempts(),
      maxConcurrency: maxConcurrency(),
      freeTier: "Gemini image models require a billed project/quota; the free tier currently returns limit: 0.",
      usage: usageSnapshot()
    };
  },

  /** Lightweight credential/permission check used by the admin dashboard. */
  async testConnection({ apiKey: overrideKey, model } = {}) {
    const key = String(overrideKey || apiKey()).trim();
    if (!key) throw configuredError("Add a Gemini API key first.", 400);
    const response = await fetch(`${baseUrl()}/models`, {
      method: "GET",
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(30000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = classifyError(payload, response.status, model || configuredModel());
      throw error;
    }
    const names = (Array.isArray(payload?.models) ? payload.models : [])
      .map(item => String(item?.name || "").replace(/^models\//, ""))
      .filter(Boolean);
    const target = String(model || configuredModel()).trim();
    const imageModels = names.filter(name => /image/i.test(name));
    return {
      ok: true,
      provider: "gemini",
      model: target,
      modelAvailable: names.includes(target),
      models: imageModels.slice(0, 25),
      message: names.includes(target)
        ? `Connected to Gemini. ${target} is available for this key.`
        : `Connected to Gemini, but ${target} was not listed for this key. Choose one of the image models shown.`
    };
  }
};

module.exports = { GeminiImageProvider, DEFAULT_MODEL, FALLBACK_MODELS, usageSnapshot };
