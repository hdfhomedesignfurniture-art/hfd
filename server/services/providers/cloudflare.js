"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { getAiSettings } = require("../ai-settings");
const AIStudio = require("../ai-studio");

const PROVIDER_ID = "cloudflare";
const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const API_BASE = "https://api.cloudflare.com/client/v4";
const DEFAULT_DAILY_REQUEST_LIMIT = 5;
const MAX_DAILY_REQUEST_LIMIT = 5;
const MAX_INPUT_IMAGES = 4;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_PROMPT_LENGTH = 14000;
const REQUEST_TIMEOUT_MS = 120000;
const usage = { requests: 0, generated: 0, failed: 0, lastError: null };

function providerError(message, status = 502, category = "provider", extra = {}) {
  return Object.assign(new Error(message), { status, category, provider: PROVIDER_ID, retryable: false, ...extra });
}

function credentials() {
  const settings = getAiSettings();
  return {
    token: String(settings.keys.cloudflare || process.env.CLOUDFLARE_API_TOKEN || "").trim(),
    accountId: String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim()
  };
}

function dailyRequestLimit() {
  const raw = String(process.env.CLOUDFLARE_AI_DAILY_REQUEST_LIMIT || "").trim();
  if (!raw) return { valid: true, limit: DEFAULT_DAILY_REQUEST_LIMIT };
  if (!/^(0|[1-9]\d*)$/.test(raw)) return { valid: false, limit: null };
  const limit = Number(raw);
  return Number.isSafeInteger(limit) && limit <= MAX_DAILY_REQUEST_LIMIT
    ? { valid: true, limit }
    : { valid: false, limit: null };
}

function requireCredentials() {
  const { token, accountId } = credentials();
  if (!/^[a-f0-9]{32}$/i.test(accountId)) {
    throw providerError("Cloudflare is not configured. Set CLOUDFLARE_ACCOUNT_ID in server/.env.", 503, "configuration");
  }
  if (!token) {
    throw providerError("Cloudflare is not configured. Set CLOUDFLARE_API_TOKEN in server/.env.", 503, "configuration");
  }
  return { token, accountId };
}

function usageFilePath() {
  const configured = String(process.env.CLOUDFLARE_AI_USAGE_FILE || "").trim();
  return configured
    ? path.resolve(configured)
    : path.join(__dirname, "..", "..", ".data", "cloudflare-ai-usage.json");
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withUsageLock(callback) {
  const target = usageFilePath();
  const directory = path.dirname(target);
  const lockPath = `${target}.lock`;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 5000;
  let handle;

  while (!handle) {
    try {
      handle = await fs.open(lockPath, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        const lockStat = await fs.stat(lockPath);
        if (Date.now() - lockStat.mtimeMs > 30000) await fs.unlink(lockPath);
      } catch (statError) {
        if (statError.code !== "ENOENT") throw statError;
      }
      if (Date.now() >= deadline) {
        throw providerError("Cloudflare's daily usage ledger is busy. Please retry shortly.", 503, "usage_ledger");
      }
      await wait(50);
    }
  }

  try {
    return await callback(target);
  } finally {
    await handle.close();
    try {
      await fs.unlink(lockPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

async function reserveDailyRequest(limit) {
  return withUsageLock(async target => {
    let previous = { date: "", requests: 0, reservationIds: [] };
    try {
      const content = await fs.readFile(target, "utf8");
      previous = JSON.parse(content);
      if (!previous || typeof previous !== "object"
        || typeof previous.date !== "string"
        || !Number.isSafeInteger(previous.requests)
        || previous.requests < 0
        || (previous.reservationIds !== undefined
          && (!Array.isArray(previous.reservationIds) || previous.reservationIds.some(id => typeof id !== "string")))) {
        throw providerError("Cloudflare's daily usage ledger is invalid; refusing generation until it is repaired.", 503, "usage_ledger");
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        if (error instanceof SyntaxError) {
          throw providerError("Cloudflare's daily usage ledger is unreadable; refusing generation until it is repaired.", 503, "usage_ledger");
        }
        throw error;
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const used = previous.date === today ? previous.requests : 0;
    const reservationIds = previous.date === today ? previous.reservationIds || [] : [];
    if (used >= limit) {
      const resetsAt = Date.parse(`${today}T00:00:00Z`) + 86400000;
      throw providerError(
        `Cloudflare's HFD daily testing limit of ${limit} generation request(s) has been reached. It resets at 00:00 UTC; no alternate provider was used.`,
        429,
        "quota",
        { retryAfterSeconds: Math.max(1, Math.ceil((resetsAt - Date.now()) / 1000)) }
      );
    }

    const reservationId = crypto.randomUUID();
    const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({
        date: today,
        requests: used + 1,
        reservationIds: [...reservationIds, reservationId]
      }) + "\n", { mode: 0o600 });
      try {
        await fs.chmod(temporary, 0o600);
      } catch (error) {
        if (process.platform !== "win32") throw error;
      }
      await fs.rename(temporary, target);
    } catch (error) {
      try {
        await fs.unlink(temporary);
      } catch (cleanupError) {
        if (cleanupError.code !== "ENOENT") throw cleanupError;
      }
      throw error;
    }
    return { date: today, id: reservationId, used: used + 1, limit };
  });
}

async function releaseDailyRequest(reservation) {
  return withUsageLock(async target => {
    let current;
    try {
      current = JSON.parse(await fs.readFile(target, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") {
        throw providerError("Cloudflare's daily usage ledger disappeared while releasing an unsubmitted request.", 503, "usage_ledger");
      }
      if (error instanceof SyntaxError) {
        throw providerError("Cloudflare's daily usage ledger became unreadable while releasing an unsubmitted request.", 503, "usage_ledger");
      }
      throw error;
    }
    if (!current || typeof current !== "object"
      || typeof current.date !== "string"
      || !Number.isSafeInteger(current.requests)
      || current.requests < 0
      || !Array.isArray(current.reservationIds)) {
      throw providerError("Cloudflare's daily usage ledger is invalid; the unsubmitted request reservation could not be released.", 503, "usage_ledger");
    }
    if (current.date !== reservation.date) return false;
    if (!current.reservationIds.includes(reservation.id)) {
      throw providerError("The unsubmitted request's reservation was missing from Cloudflare's daily usage ledger.", 503, "usage_ledger");
    }
    const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const ledger = {
      ...current,
      requests: Math.max(0, current.requests - 1),
      reservationIds: current.reservationIds.filter(id => id !== reservation.id)
    };
    try {
      await fs.writeFile(temporary, JSON.stringify(ledger) + "\n", { mode: 0o600 });
      try {
        await fs.chmod(temporary, 0o600);
      } catch (error) {
        if (process.platform !== "win32") throw error;
      }
      await fs.rename(temporary, target);
    } catch (error) {
      try {
        await fs.unlink(temporary);
      } catch (cleanupError) {
        if (cleanupError.code !== "ENOENT") throw cleanupError;
      }
      throw error;
    }
    return true;
  });
}

function describe() {
  const { token, accountId } = credentials();
  const limit = dailyRequestLimit();
  return {
    provider: PROVIDER_ID,
    label: "Cloudflare Workers AI (testing)",
    configured: Boolean(token && /^[a-f0-9]{32}$/i.test(accountId) && limit.valid && limit.limit > 0),
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    maxInputImages: MAX_INPUT_IMAGES,
    model: MODEL,
    dailyRequestLimit: limit.limit,
    freeTier: `Optional testing provider. HFD allows ${limit.valid ? limit.limit : "no"} generation requests per UTC day by default; Cloudflare's 10,000-Neuron free allocation is account-wide and may also be used by other services.`,
    usage: JSON.parse(JSON.stringify(usage))
  };
}

function getImageBuffer(reference, index) {
  const buffer = Buffer.isBuffer(reference?.buffer)
    ? reference.buffer
    : Buffer.isBuffer(reference?.image) ? reference.image : null;
  if (!buffer?.length) {
    throw providerError(`Reference image ${index + 1} is empty or missing. All selected images must be included.`, 400, "request");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw providerError(`Reference image ${index + 1} exceeds the 25 MB input limit.`, 413, "request");
  }
  const detected = AIStudio.detectImageMime(buffer);
  const declared = String(reference.mimeType || "").toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(detected) || (declared && declared !== detected)) {
    throw providerError(`Reference image ${index + 1} is not a valid JPG, PNG or WebP image. No image was omitted.`, 415, "request");
  }
  return buffer;
}

async function resizeReference(buffer, index, sharp) {
  try {
    const { data, info } = await sharp(buffer, { limitInputPixels: 50000000 })
      .rotate()
      .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 92 })
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height || info.width > 512 || info.height > 512 || !data.length) {
      throw new Error("invalid resized dimensions");
    }
    return data;
  } catch {
    throw providerError(`Reference image ${index + 1} could not be decoded and resized. No image was omitted.`, 415, "request");
  }
}

function upstreamError(status, payload) {
  const details = [
    ...(Array.isArray(payload?.errors) ? payload.errors.map(item => item?.message || item) : []),
    ...(Array.isArray(payload?.messages) ? payload.messages : []),
    payload?.message,
    payload?.error
  ].filter(Boolean).join(" ").toLowerCase();

  if (/quota|neuron|daily|billing|exhausted|allocation|insufficient balance|credit limit/.test(details)) {
    return providerError("Cloudflare reports an exhausted usage quota or billing restriction. Check Workers AI usage in the Cloudflare dashboard; no alternate provider was used.", status === 429 ? 429 : 402, "quota");
  }
  if (status === 401) return providerError("Cloudflare rejected the API token. Check that CLOUDFLARE_API_TOKEN is active and scoped to this account.", 401, "auth");
  if (status === 403) return providerError("Cloudflare denied this request. Check the token's Workers AI permissions and account access.", 403, "permission");
  if (status === 404) return providerError("Cloudflare could not find the configured Workers AI model for this account.", 404, "model");
  if (status === 402) {
    return providerError("Cloudflare reports an exhausted usage quota or billing restriction. Check Workers AI usage in the Cloudflare dashboard; no alternate provider was used.", status === 429 ? 429 : 402, "quota");
  }
  if (status === 429) return providerError("Cloudflare is rate-limiting Workers AI requests. Wait before trying again.", 429, "rate", { retryAfterSeconds: 30 });
  if (status === 400 || status === 422) return providerError("Cloudflare rejected the image request format. Verify the prompt and all reference images.", status, "request");
  if (status >= 500) return providerError("Cloudflare Workers AI is temporarily unavailable. Please try again later.", 503, "overload");
  return providerError(`Cloudflare Workers AI returned HTTP ${status}. Check the provider configuration and request.`, status, "provider");
}

async function readJsonResponse(response) {
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (contentType.startsWith("image/")) {
    const image = Buffer.from(await response.arrayBuffer());
    if (image.length > MAX_RESPONSE_BYTES) throw providerError("Cloudflare returned an image that exceeds the response size limit.", 502, "response");
    return { binaryImage: image, binaryMimeType: contentType.split(";")[0] };
  }
  const body = await response.text();
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw providerError("Cloudflare returned a response that exceeds the size limit.", 502, "response");
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

function imageFromResponse(payload) {
  if (payload?.binaryImage) {
    const detected = AIStudio.detectImageMime(payload.binaryImage);
    if (!["image/jpeg", "image/png", "image/webp"].includes(detected) || detected !== payload.binaryMimeType) {
      throw providerError("Cloudflare returned an image in an unsupported or inconsistent format.", 502, "no_image");
    }
    return { buffer: payload.binaryImage, mimeType: detected };
  }
  let encoded = payload?.result?.image || payload?.image;
  if (typeof encoded !== "string") {
    throw providerError("Cloudflare did not return a generated image.", 502, "no_image");
  }
  const dataUrl = encoded.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/i);
  const declaredMime = dataUrl ? dataUrl[1].toLowerCase() : "";
  if (dataUrl) encoded = dataUrl[2];
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw providerError("Cloudflare returned an image in an unsupported format.", 502, "no_image");
  }
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length || buffer.length > MAX_RESPONSE_BYTES) {
    throw providerError("Cloudflare returned an empty or oversized image.", 502, "no_image");
  }
  const mimeType = AIStudio.detectImageMime(buffer);
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType) || (declaredMime && declaredMime !== mimeType)) {
    throw providerError("Cloudflare returned an image in an unsupported or inconsistent format.", 502, "no_image");
  }
  return { buffer, mimeType };
}

async function generateImage({ prompt, images = [], modelOverride } = {}) {
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) throw providerError("Describe the room design you want.", 400, "request");
  if (cleanPrompt.length > MAX_PROMPT_LENGTH) throw providerError("The design prompt is too long for Cloudflare Workers AI. Shorten it and try again.", 400, "request");
  if (modelOverride && modelOverride !== MODEL) {
    throw providerError("Cloudflare testing is fixed to @cf/black-forest-labs/flux-2-klein-4b.", 400, "model");
  }
  if (!Array.isArray(images) || images.length < 1) {
    throw providerError("Cloudflare image generation requires a room or source reference image; text-only generation is not supported.", 400, "request");
  }
  if (images.length > MAX_INPUT_IMAGES) {
    throw providerError(`Cloudflare accepts at most ${MAX_INPUT_IMAGES} reference images. Remove unneeded references; no selected image was omitted.`, 422, "unsupported");
  }

  const { token, accountId } = requireCredentials();
  const limitConfig = dailyRequestLimit();
  if (!limitConfig.valid) {
    throw providerError("CLOUDFLARE_AI_DAILY_REQUEST_LIMIT must be an integer from 0 to 5.", 503, "configuration");
  }
  if (limitConfig.limit === 0) {
    throw providerError("Cloudflare image generation is disabled because CLOUDFLARE_AI_DAILY_REQUEST_LIMIT is set to 0.", 429, "quota");
  }

  const inputs = images.map((reference, index) => getImageBuffer(reference, index));
  let sharp;
  try {
    sharp = require("sharp");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw providerError("Cloudflare image preparation requires the optional sharp package. Install project dependencies and restart the server.", 503, "dependency");
  }
  const resized = await Promise.all(inputs.map((buffer, index) => resizeReference(buffer, index, sharp)));
  let form;
  try {
    form = new FormData();
    form.append("prompt", cleanPrompt);
    resized.forEach((buffer, index) => {
      form.append(`input_image_${index}`, new Blob([buffer], { type: "image/jpeg" }), `reference-${index}.jpg`);
    });
  } catch {
    throw providerError("Could not prepare Cloudflare's image request. No generation request was submitted.", 500, "request");
  }

  const reservation = await reserveDailyRequest(limitConfig.limit);
  let response;
  let payload;
  let request;
  try {
    request = fetch(`${API_BASE}/accounts/${accountId}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: "network", status: 502 };
    try {
      await releaseDailyRequest(reservation);
    } catch (releaseError) {
      throw providerError(
        "Cloudflare's generation request was not submitted, but HFD could not release its daily quota reservation.",
        503,
        "usage_ledger",
        { cause: releaseError }
      );
    }
    throw providerError("Could not submit the Cloudflare generation request. No request reached the provider and the daily reservation was released.", 502, "network");
  }
  usage.requests += 1;
  try {
    response = await request;
    payload = await readJsonResponse(response);
  } catch (error) {
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category || "network", status: error.status || 502 };
    if (error?.provider === PROVIDER_ID) throw error;
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    throw providerError(
      timeout ? "Cloudflare Workers AI took too long to respond. The reserved daily usage slot was kept to prevent duplicate spending." : "Could not reach Cloudflare Workers AI. The reserved daily usage slot was kept because the request outcome is unknown.",
      timeout ? 504 : 502,
      timeout ? "timeout" : "network"
    );
  }

  if (!response.ok || payload?.success === false) {
    const error = upstreamError(response.ok ? 502 : response.status, payload);
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category, status: error.status };
    throw error;
  }

  try {
    const image = imageFromResponse(payload);
    usage.generated += 1;
    usage.lastError = null;
    return {
      dataUrl: `data:${image.mimeType};base64,${image.buffer.toString("base64")}`,
      mimeType: image.mimeType,
      model: MODEL,
      provider: PROVIDER_ID,
      meta: { inputImageCount: resized.length, dailyRequestsUsed: reservation.used, dailyRequestLimit: reservation.limit }
    };
  } catch (error) {
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category || "no_image", status: error.status || 502 };
    throw error;
  }
}

async function testConnection() {
  const { token, accountId } = requireCredentials();
  let response;
  try {
    response = await fetch(
      `${API_BASE}/accounts/${accountId}/ai/models/search?search=${encodeURIComponent(MODEL)}&per_page=100`,
      { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(20000) }
    );
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    throw providerError(
      timeout ? "Cloudflare's model catalog check timed out." : "Could not reach Cloudflare's Workers AI model catalog.",
      timeout ? 504 : 502,
      timeout ? "timeout" : "network"
    );
  }
  const payload = await readJsonResponse(response);
  if (!response.ok || payload?.success === false) throw upstreamError(response.ok ? 502 : response.status, payload);
  const models = Array.isArray(payload?.result) ? payload.result : Array.isArray(payload?.data) ? payload.data : [];
  const found = models.some(item => [item?.id, item?.name, item?.model, item?.model_id, item?.modelId]
    .some(value => String(value || "") === MODEL));
  if (!found) {
    throw providerError("The Cloudflare token authenticated, but @cf/black-forest-labs/flux-2-klein-4b was not found in this account's model catalog.", 404, "model");
  }
  return {
    ok: true,
    provider: PROVIDER_ID,
    message: "Cloudflare authenticated and the configured FLUX.2 Klein model is available. No image was generated."
  };
}

const CloudflareImageProvider = {
  id: PROVIDER_ID,
  generateImage,
  describe,
  testConnection
};

module.exports = { CloudflareImageProvider, MODEL, MAX_INPUT_IMAGES };
