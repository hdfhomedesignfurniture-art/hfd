const { createFalClient } = require("@fal-ai/client");
const { getAiSettings } = require("../ai-settings");
const AIStudio = require("../ai-studio");
const AIUsage = require("../ai-usage");

const DEFAULT_MODEL = "fal-ai/nano-banana-2/edit";
const FAL_QUEUE_URL = "https://queue.fal.run";
const FAL_PRICING_URL = "https://api.fal.ai/v1/models/pricing/estimate?expand=account_pricing";
const SUBMIT_TIMEOUT_MS = 30000;
const STATUS_POLL_MS = 2500;
const PROGRESS_UPDATE_MS = 15000;
const usage = { requests: 0, generated: 0, failed: 0, lastError: null };

function configuration() {
  const settings = getAiSettings();
  return {
    apiKey: String(settings.keys.fal || process.env.FAL_KEY || "").trim(),
    model: String(settings.models.fal || process.env.FAL_IMAGE_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL
  };
}

function providerError(message, status = 502, category = "provider", extra = {}) {
  return Object.assign(new Error(message), { status, category, retryable: false, ...extra });
}

function falErrorDetail(payload) {
  const values = [
    payload?.detail,
    payload?.message,
    payload?.error,
    payload?.error?.message
  ];
  return values.filter(value => typeof value === "string").join(" ").toLowerCase();
}

function classifyFalError(status, payload, model) {
  const detail = falErrorDetail(payload);
  if (status === 402 || /exhausted balance|balance.{0,30}exhausted|insufficient.{0,30}(?:balance|credit|funds)|(?:balance|credit).{0,30}(?:exhausted|insufficient)/.test(detail)) {
    return providerError(
      "Fal rejected the request because the account balance is exhausted. Add funds at fal.ai/dashboard/billing, then retry.",
      status,
      "billing"
    );
  }
  if (status === 429) {
    return providerError("Fal is rate-limiting image requests. Wait before retrying.", status, "rate", { retryAfterSeconds: 30 });
  }
  if (status >= 500) {
    return providerError(`Fal is temporarily unavailable (HTTP ${status}). Retry later.`, status, "provider");
  }
  if (status === 404 || /(?:model|endpoint).{0,40}(?:not found|unavailable|not available|does not exist|not enabled)/.test(detail)) {
    return providerError(`Fal could not find or serve the selected model endpoint "${model}". Confirm it is available to this account.`, status, "model");
  }
  if (/(?:invalid.{0,30}(?:api )?key|(?:api )?key.{0,30}(?:invalid|expired|revoked)|revoked|unauthenticated|authentication failed|credential.{0,20}(?:invalid|expired))/.test(detail) || status === 401) {
    return providerError("Fal rejected the API key as invalid or inactive. Verify its status in the Fal dashboard.", status, "auth");
  }
  if (/permission|not authorized|access denied|forbidden|model.{0,30}(?:restricted|not allowed|not enabled)/.test(detail)) {
    return providerError(`Fal denied permission to use model "${model}". Review the key's API permissions and model access in the Fal dashboard.`, status, "permission");
  }
  if (status === 403) {
    return providerError(
      `Fal denied this request (HTTP 403). Check account billing, access to "${model}", and the API key's permissions in the Fal dashboard.`,
      status,
      "provider_access"
    );
  }
  return providerError(`Fal rejected the image request (HTTP ${status}). Check the model input and selected references.`, status, "request");
}

function validateModel(model) {
  const value = String(model || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}$/.test(value) || value.includes("..")) {
    throw providerError("The configured fal model endpoint ID is invalid.", 400, "configuration");
  }
  return value;
}

function clientFor(apiKey) {
  return createFalClient({
    credentials: apiKey,
    fetch: globalThis.fetch,
    retry: { maxRetries: 0 }
  });
}

function normalizeAspectRatio(value) {
  const supported = new Set(["auto", "21:9", "16:9", "3:2", "4:3", "5:4", "1:1", "4:5", "3:4", "2:3", "9:16", "4:1", "1:4", "8:1", "1:8"]);
  const ratio = String(value || "auto").trim();
  return supported.has(ratio) ? ratio : "auto";
}

function normalizeResolution(value) {
  const resolution = String(value || "1K").trim().toUpperCase();
  return ["0.5K", "1K", "2K", "4K"].includes(resolution) ? resolution : "1K";
}

function toDataUri(image) {
  const buffer = image?.buffer || image?.image;
  const mimeType = String(image?.mimeType || image?.mime_type || "").toLowerCase();
  if (!Buffer.isBuffer(buffer) || !buffer.length || !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    throw providerError("fal requires valid JPG, PNG, or WebP room and product reference images.", 415, "request");
  }
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

function readEstimate(payload) {
  const item = Array.isArray(payload?.items) ? payload.items[0] : null;
  const rawAmount = item?.cost_total;
  const amount = rawAmount === null || rawAmount === undefined ? null : Number(rawAmount);
  return {
    status: String(item?.status || payload?.status || "unavailable"),
    amount: Number.isFinite(amount) ? amount : null,
    currency: String(payload?.currency || ""),
    confidence: String(item?.confidence || payload?.confidence || ""),
    pricing: String(payload?.pricing || ""),
    estimatedAt: String(payload?.estimated_at || ""),
    reason: item?.error?.message ? String(item.error.message).slice(0, 180) : ""
  };
}

async function estimatePrice({ apiKey, model, resolution }) {
  let response;
  try {
    response = await fetch(FAL_PRICING_URL, {
      method: "POST",
      headers: { Authorization: `Key ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [{
          endpoint_id: model,
          input: {
            prompt: "HFD room design cost estimate only",
            num_images: 1,
            output_format: "png",
            resolution
          }
        }]
      }),
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    return {
      status: "unavailable",
      amount: null,
      currency: "",
      confidence: "",
      pricing: "",
      estimatedAt: "",
      httpStatus: 0,
      reason: "fal pricing estimate could not be reached."
    };
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    if ([401, 402, 403, 404, 429].includes(response.status) || response.status >= 500) {
      throw classifyFalError(response.status, payload, model);
    }
    return {
      status: "unavailable",
      amount: null,
      currency: "",
      confidence: "",
      pricing: "",
      estimatedAt: "",
      httpStatus: response.status,
      reason: `fal pricing estimate unavailable (HTTP ${response.status}).`
    };
  }
  const payload = await response.json().catch(() => ({}));
  return { ...readEstimate(payload), httpStatus: response.status };
}

function imageInput({ prompt, images, aspectRatio, resolution }) {
  const imageUrls = (Array.isArray(images) ? images : []).map(toDataUri);
  return {
    prompt: String(prompt || "").trim().slice(0, 12000),
    image_urls: imageUrls,
    aspect_ratio: normalizeAspectRatio(aspectRatio),
    resolution: normalizeResolution(resolution),
    num_images: 1,
    output_format: "png",
    limit_generations: true
  };
}

async function submitRequest({ model, apiKey, input }) {
  let response;
  try {
    // The SDK's queue.submit hardcodes transport retries; submit once so an
    // ambiguous network failure cannot silently create duplicate paid jobs.
    response = await fetch(`${FAL_QUEUE_URL}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
        "X-Fal-No-Retry": "1",
        "X-Fal-Store-IO": "0",
        "X-Fal-Object-Lifecycle-Preference": JSON.stringify({
          expiration_duration_seconds: 3600,
          initial_acl: { default: "forbid", rules: [] }
        })
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS)
    });
  } catch (error) {
    throw providerError(
      "The connection to fal was interrupted before HFD received a request ID. The submission outcome is uncertain; check fal usage before retrying.",
      error?.name === "TimeoutError" || error?.name === "AbortError" ? 504 : 502,
      "submission_unknown"
    );
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = classifyFalError(response.status, payload, model);
    if (response.status === 429) {
      error.retryAfterSeconds = Number(response.headers.get("retry-after")) || 30;
    }
    throw error;
  }
  const requestId = String(payload?.request_id || "").trim();
  if (!requestId) throw providerError("fal accepted the request without returning a request ID; HFD cannot safely track it.", 502, "submission_unknown");
  return { requestId, queuePosition: Number(payload.queue_position) || 0 };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function downloadGeneratedImage(url, apiKey) {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw providerError("fal returned an invalid generated-image URL.", 502, "no_image");
  }
  const headers = host === "fal.media" || host.endsWith(".fal.media")
    ? { Authorization: `Key ${apiKey}` }
    : {};
  const source = await AIStudio.downloadImage(url, { timeoutMs: 30000, headers });
  const mimeType = AIStudio.detectImageMime(source);
  if (!mimeType || !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    throw providerError("fal returned a file that is not a supported image.", 502, "no_image");
  }
  return { dataUrl: `data:${mimeType};base64,${source.toString("base64")}`, mimeType };
}

async function waitForResult({ client, model, apiKey, requestId, onProgress }) {
  const queueStartedAt = Date.now();
  let firstProcessingAt = null;
  let lastProgressAt = 0;
  let lastProgressState = "";
  while (true) {
    const status = await client.queue.status(model, { requestId });
    const state = String(status?.status || "").toUpperCase();
    if (state === "IN_QUEUE" || state === "IN_PROGRESS") {
      if (state === "IN_PROGRESS" && firstProcessingAt === null) firstProcessingAt = Date.now();
      const shouldReport = state !== lastProgressState || Date.now() - lastProgressAt >= PROGRESS_UPDATE_MS;
      if (typeof onProgress === "function" && shouldReport) {
        const message = state === "IN_QUEUE"
          ? `Waiting in fal's queue${Number.isFinite(Number(status.queue_position)) ? ` (position ${status.queue_position})` : ""}.`
          : "fal is generating your room design.";
        const shouldContinue = await onProgress({ provider: "fal", jobId: requestId, message, queuePosition: status.queue_position });
        if (shouldContinue === false) {
          try {
            await client.queue.cancel(model, { requestId });
            throw providerError("Generation was cancelled by the customer.", 409, "cancelled", {
              jobId: requestId,
              providerCancellationConfirmed: true
            });
          } catch (error) {
            if (error.category === "cancelled") throw error;
            throw providerError(
              "Cancellation was requested, but fal did not confirm it. The provider request may still finish and incur a charge.",
              502,
              "cancellation_uncertain",
              { jobId: requestId, providerCancellationConfirmed: false }
            );
          }
        }
        lastProgressState = state;
        lastProgressAt = Date.now();
      }
      await delay(STATUS_POLL_MS);
      continue;
    }
    if (state !== "COMPLETED") {
      throw providerError("fal returned an unknown queue status. The existing request was not resubmitted.", 502, "provider", { jobId: requestId });
    }
    if (status.error || status.error_type) {
      throw providerError("fal could not generate this image. Review the prompt and reference images, then retry if appropriate.", 502, "generation", { jobId: requestId });
    }

    const result = await client.queue.result(model, { requestId });
    const image = Array.isArray(result?.data?.images) ? result.data.images[0] : null;
    if (!image?.url) throw providerError("fal completed the request without returning an image URL.", 502, "no_image", { jobId: requestId });
    const downloadStartedAt = Date.now();
    const downloaded = await downloadGeneratedImage(image.url, apiKey);
    const completedAt = Date.now();
    return {
      ...downloaded,
      description: String(result.data.description || ""),
      timings: {
        queueWaitMs: Math.max(0, (firstProcessingAt || completedAt) - queueStartedAt),
        processingMs: firstProcessingAt ? Math.max(0, downloadStartedAt - firstProcessingAt) : 0,
        imageDownloadMs: Math.max(0, completedAt - downloadStartedAt)
      }
    };
  }
}

async function generateImage({
  prompt,
  images = [],
  aspectRatio,
  imageSize,
  onProgress,
  onProviderJob,
  onPricing,
  modelOverride,
  resumeJobId,
  usage: usageContext = {}
} = {}) {
  const { apiKey, model: configured } = configuration();
  if (!apiKey) throw providerError("fal is not configured. Set FAL_KEY in server/.env and restart the HFD server and worker.", 503, "configuration");
  const model = validateModel(modelOverride || configured);
  let input;
  let pricing = null;
  let pricingPromise = Promise.resolve(null);
  let providerSubmitMs = 0;
  if (!resumeJobId) {
    input = imageInput({ prompt, images, aspectRatio, resolution: imageSize });
    if (!input.prompt) throw providerError("Describe the design you want.", 400, "request");
    if (!Array.isArray(images) || !images.length) throw providerError("fal image editing requires at least one image reference.", 400, "request");
    pricingPromise = AIUsage.measure(
      { ...usageContext, provider: "fal", model },
      "provider_pricing_estimate",
      () => estimatePrice({ apiKey, model, resolution: input.resolution })
    )
      .catch(error => {
        console.warn("fal pricing estimate failed; continuing with image generation:", error.message);
        return null;
      });
    usage.requests += 1;
  }
  const client = clientFor(apiKey);
  let requestId = String(resumeJobId || "");
  let queuePosition = 0;
  if (!requestId) {
    try {
      const submitStartedAt = Date.now();
      const submitted = await submitRequest({ model, apiKey, input });
      providerSubmitMs = Date.now() - submitStartedAt;
      requestId = submitted.requestId;
      queuePosition = submitted.queuePosition;
      if (typeof onProviderJob === "function") {
        try {
          pricing = await Promise.race([pricingPromise, delay(200).then(() => null)]);
          await onProviderJob({ provider: "fal", jobId: requestId, pricing });
        } catch (error) {
          try {
            await client.queue.cancel(model, { requestId });
            error.providerCancellationConfirmed = true;
          } catch {
            error.providerCancellationConfirmed = false;
          }
          throw error;
        }
      }
      if (typeof onPricing === "function") {
        void pricingPromise.then(value => {
          if (value && value !== pricing) return onPricing(value);
          return undefined;
        }).catch(error => console.warn("fal pricing estimate could not be saved:", error.message));
      }
    } catch (error) {
      usage.failed += 1;
      usage.lastError = { at: new Date().toISOString(), category: error.category || "provider", status: error.status || null };
      throw error;
    }
  }

  try {
    const generated = await waitForResult({ client, model, apiKey, requestId, onProgress });
    usage.generated += 1;
    if (!pricing) pricing = await Promise.race([pricingPromise, delay(50).then(() => null)]);
    return {
      dataUrl: generated.dataUrl,
      mimeType: generated.mimeType,
      model,
      provider: "fal",
      meta: {
        jobId: requestId,
        queuePosition,
        timings: {
          providerSubmitMs,
          queueWaitMs: generated.timings.queueWaitMs,
          processingMs: generated.timings.processingMs,
          imageDownloadMs: generated.timings.imageDownloadMs
        },
        pricing: pricing || undefined
      }
    };
  } catch (error) {
    usage.failed += 1;
    usage.lastError = { at: new Date().toISOString(), category: error.category || "provider", status: error.status || null };
    throw error;
  };
}

async function resumeImageGeneration({ jobId, modelOverride, onProgress } = {}) {
  return generateImage({ modelOverride, onProgress, resumeJobId: jobId });
}

async function cancelJob(jobId, modelOverride) {
  const { apiKey, model: configured } = configuration();
  if (!apiKey || !jobId) return false;
  try {
    await clientFor(apiKey).queue.cancel(validateModel(modelOverride || configured), { requestId: String(jobId) });
    return true;
  } catch {
    return false;
  }
}

async function testConnection({ apiKey: overrideKey, model: modelOverride } = {}) {
  if (overrideKey) throw providerError("FAL_KEY is server-only. Configure it in server/.env; do not enter it in the admin form.", 400, "configuration");
  const { apiKey, model: configured } = configuration();
  if (!apiKey) throw providerError("Set FAL_KEY in server/.env before testing the fal connection.", 503, "configuration");
  const model = validateModel(modelOverride || configured);
  const pricing = await estimatePrice({ apiKey, model, resolution: "1K" });
  if (!pricing.httpStatus) throw providerError("Could not reach fal to test the connection.", 502, "network");
  if (pricing.httpStatus >= 400) throw providerError(`fal connection test returned HTTP ${pricing.httpStatus}.`, pricing.httpStatus, "provider");
  return {
    ok: true,
    provider: "fal",
    message: pricing.status === "complete"
      ? "fal credentials and the selected model endpoint are available. No image was generated."
      : "fal credentials responded successfully. No image was generated; the endpoint did not return a price estimate.",
    pricing
  };
}

function describe() {
  const { apiKey, model } = configuration();
  return {
    provider: "fal",
    label: "fal.ai",
    configured: Boolean(apiKey),
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    maxInputImages: 14,
    model,
    freeTier: "Paid fal.ai Model API; pricing is estimated from fal's account pricing endpoint when available. Room and selected product images are sent to fal for processing.",
    usage: JSON.parse(JSON.stringify(usage))
  };
}

const FalImageProvider = {
  id: "fal",
  isConfigured: () => Boolean(configuration().apiKey),
  configuredModel: () => configuration().model,
  generateImage,
  resumeImageGeneration,
  cancelJob,
  describe,
  testConnection
};

module.exports = { FalImageProvider, estimatePrice, validateModel, imageInput };
