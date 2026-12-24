const { getAiSettings } = require("../ai-settings");

const API_BASE = "https://www.meltflexai.com/api/v1";
const REQUEST_TIMEOUT_MS = 180000;
const MAX_INLINE_IMAGE_BYTES = 3.1 * 1024 * 1024;

const usage = {
  startedAt: new Date().toISOString(),
  requests: 0,
  generated: 0,
  creditsUsed: 0,
  failed: 0,
  lastError: null
};

function providerError(message, status = 502, category = "provider", extra = {}) {
  return Object.assign(new Error(message), { status, category, retryable: false, ...extra });
}

function apiKey(overrideKey) {
  if (overrideKey) return String(overrideKey).trim();
  const settings = getAiSettings();
  return String(settings.keys.meltflex || process.env.MELTFLEX_API_KEY || "").trim();
}

function responseError(status, payload) {
  const detail = String(payload?.error?.message || payload?.error || payload?.message || "").replace(/\s+/g, " ").slice(0, 240);
  if (status === 401 || status === 403) {
    return providerError("MeltFlex rejected the API key. Check the key in AI settings.", status, "auth");
  }
  if (status === 402) {
    return providerError("MeltFlex has insufficient credits or an inactive subscription. Check the MeltFlex account.", 402, "billing");
  }
  if (status === 429) {
    return providerError("MeltFlex is rate-limiting requests. Wait a moment and retry.", 429, "rate", { retryable: true, retryAfterSeconds: 30 });
  }
  if (status >= 500) {
    return providerError("MeltFlex is temporarily unavailable. Please retry in a moment.", 503, "overload", { retryable: true, retryAfterSeconds: 15 });
  }
  return providerError(detail ? `MeltFlex rejected the request: ${detail}` : `MeltFlex returned HTTP ${status}.`, status, "provider");
}

function decodeImage(value) {
  const match = String(value || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/i);
  if (!match) return null;
  const buffer = Buffer.from(match[2], "base64");
  return buffer.length ? { buffer, mimeType: match[1].toLowerCase() } : null;
}

async function prepareSource(buffer, mimeType) {
  if (buffer.length <= MAX_INLINE_IMAGE_BYTES) return { buffer, mimeType };
  let sharp;
  try {
    sharp = require("sharp");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw providerError("This room photo is too large for MeltFlex's request limit. Install the optional sharp package or upload an image smaller than 3.1 MB.", 413, "request");
  }
  const compressed = await sharp(buffer)
    .rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
  if (compressed.length > MAX_INLINE_IMAGE_BYTES) {
    throw providerError("This room photo is too large for MeltFlex's request limit after compression. Upload a smaller image.", 413, "request");
  }
  return { buffer: compressed, mimeType: "image/jpeg" };
}

async function generateImage({ prompt, images = [] } = {}) {
  const cleanPrompt = String(prompt || "").trim().slice(0, 8000);
  if (!cleanPrompt) throw providerError("Describe the interior design you want.", 400, "request");
  if (Array.isArray(images) && images.length > 1) {
    throw providerError("MeltFlex accepts one room photo per request and cannot use multiple product references. Choose a provider that supports multiple references.", 422, "unsupported");
  }
  const first = Array.isArray(images) ? images[0] : null;
  const source = first?.buffer || first?.image;
  const mimeType = String(first?.mimeType || "").toLowerCase();
  if (!Buffer.isBuffer(source) || !source.length || !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    throw providerError("MeltFlex needs a JPG, PNG or WebP room photo. Upload a room photo and try again.", 400, "request");
  }
  const prepared = await prepareSource(source, mimeType);

  const key = apiKey();
  if (!key) throw providerError("MeltFlex is not configured. Add a MeltFlex API key in admin AI settings.", 503, "configuration");

  usage.requests += 1;
  let response;
  try {
    response = await fetch(`${API_BASE}/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: cleanPrompt,
        image: `data:${prepared.mimeType};base64,${prepared.buffer.toString("base64")}`,
        resolution: "1K",
        designLevel: "quick",
        variations: 1
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    const failure = providerError(
      timeout ? "MeltFlex took too long to finish the design. Please retry." : "Could not reach MeltFlex. Check the server's internet connection.",
      timeout ? 504 : 502,
      timeout ? "timeout" : "network",
      { retryable: true }
    );
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: failure.category, status: failure.status, message: failure.message };
    throw failure;
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    const error = responseError(response.ok ? 502 : response.status, payload);
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category, status: error.status, message: error.message };
    throw error;
  }

  const image = decodeImage(payload.image || payload.images?.[0]);
  if (!image) {
    const error = providerError("MeltFlex did not return a usable image. Please retry.", 502, "no_image");
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category, status: error.status, message: error.message };
    throw error;
  }

  usage.generated += 1;
  const creditsUsed = Number(payload.creditsUsed) || 10;
  usage.creditsUsed += creditsUsed;
  return {
    dataUrl: `data:${image.mimeType};base64,${image.buffer.toString("base64")}`,
    mimeType: image.mimeType,
    model: "MeltFlex AI",
    provider: "meltflex",
    meta: { creditsUsed }
  };
}

function describe() {
  const configured = Boolean(apiKey());
  return {
    provider: "meltflex",
    label: "MeltFlex AI",
    configured,
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    maxInputImages: 1,
    model: "1K · quick",
    freeTier: "Paid MeltFlex account required; typically 10 credits per generated image. Room photos are sent to MeltFlex.",
    usage: JSON.parse(JSON.stringify(usage))
  };
}

async function testConnection({ apiKey: overrideKey } = {}) {
  const key = apiKey(overrideKey);
  if (!key) throw providerError("Add a MeltFlex API key before testing the connection.", 400, "configuration");
  let response;
  try {
    response = await fetch(`${API_BASE}/credits`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw providerError("Could not reach MeltFlex. Check the server's internet connection.", 502, "network");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw responseError(response.status, payload);
  return {
    ok: true,
    provider: "meltflex",
    message: "Connected to MeltFlex. The API key is valid."
  };
}

const MeltFlexImageProvider = {
  id: "meltflex",
  isConfigured: () => Boolean(apiKey()),
  configuredModel: () => "1K · quick",
  generateImage,
  describe,
  testConnection
};

module.exports = { MeltFlexImageProvider };
