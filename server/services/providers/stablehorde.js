/* Stable Horde (AI Horde) image provider.
 *
 * A genuinely free, community-run inference queue. No account or payment is
 * required: the public anonymous key `0000000000` works, and a free registered
 * key raises priority. It supports both text-to-image and image-to-image, so it
 * is the default for uploaded room photos.
 *
 * Trade-off: anonymous jobs can wait several minutes in the shared queue. The
 * provider reports that clearly instead of pretending a paid service failed.
 */
const { getAiSettings } = require("../ai-settings");

const DEFAULT_BASE = "https://stablehorde.net/api/v2";
const ANONYMOUS_KEY = "0000000000";
const DEFAULT_MODEL = "AbsoluteReality";

const usage = {
  startedAt: new Date().toISOString(),
  requests: 0,
  generated: 0,
  failed: 0,
  timedOut: 0,
  lastQueuePosition: null,
  lastWaitSeconds: null,
  lastError: null
};

function providerError(message, status = 502, category = "provider", extra = {}) {
  return Object.assign(new Error(message), { status, category, retryable: false, ...extra });
}

function baseUrl() {
  return String(process.env.STABLEHORDE_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

function apiKey() {
  const settings = getAiSettings();
  return String(settings.keys.stablehorde || process.env.STABLEHORDE_API_KEY || ANONYMOUS_KEY).trim() || ANONYMOUS_KEY;
}

function isAnonymous() {
  return apiKey() === ANONYMOUS_KEY;
}

function clientAgent() {
  return String(process.env.STABLEHORDE_CLIENT_AGENT || "HFD-Website:1.0:studio@hfd.local").trim();
}

function models() {
  const settings = getAiSettings();
  const configured = String(settings.models.stablehorde || DEFAULT_MODEL)
    .split(",").map(value => value.trim()).filter(Boolean);
  return configured.length ? configured : [DEFAULT_MODEL];
}

function maxWaitMs() {
  const value = Number(process.env.STABLEHORDE_MAX_WAIT_MS || 300000);
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 1000), 600000) : 300000;
}

function denoisingStrength() {
  const value = Number(process.env.STABLEHORDE_DENOISING_STRENGTH || 0.6);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0.1), 1) : 0.6;
}

function requestTimeoutMs() {
  const value = Number(process.env.STABLEHORDE_REQUEST_TIMEOUT_MS || 60000);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 120000) : 60000;
}

function pollIntervalMs() {
  const value = Number(process.env.STABLEHORDE_POLL_INTERVAL_MS || 5000);
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 50), 30000) : 5000;
}

function headers(extra = {}) {
  return {
    "Content-Type": "application/json",
    apikey: apiKey(),
    "Client-Agent": clientAgent(),
    ...extra
  };
}

function dimensions(aspectRatio) {
  const ratio = String(aspectRatio || "4:3");
  // Stable Horde expects multiples of 64.
  const map = {
    "1:1": [512, 512],
    "4:3": [512, 384],
    "3:4": [384, 512],
    "3:2": [576, 384],
    "2:3": [384, 576],
    "16:9": [640, 448],
    "9:16": [448, 640]
  };
  return map[ratio] || [512, 384];
}

function imageMime(buffer, contentType) {
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("image/")) return type;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

function errorMessage(payload, fallback) {
  return String(payload?.message || payload?.error || fallback || "").replace(/\s+/g, " ").slice(0, 300);
}

function classify(status, payload) {
  const message = errorMessage(payload, "");
  if (status === 401 || status === 403) {
    return providerError(
      "Stable Horde rejected the API key. Clear the saved key to use the free anonymous queue, or add a valid free key.",
      401,
      "auth"
    );
  }
  if (status === 429) {
    return providerError(
      "Stable Horde is rate-limiting this server right now. Wait a moment and retry.",
      429,
      "rate",
      { retryable: true, retryAfterSeconds: 30 }
    );
  }
  if (status === 400) {
    return providerError(
      message ? `Stable Horde rejected the request: ${message}` : "Stable Horde rejected the request. Change the prompt or source image and try again.",
      400,
      "request"
    );
  }
  if (status >= 500) {
    return providerError("Stable Horde is temporarily unavailable. Please retry in a moment.", 503, "overload", { retryable: true, retryAfterSeconds: 15 });
  }
  return providerError(message ? `Stable Horde could not generate the image: ${message}` : `Stable Horde returned HTTP ${status}.`, 502, "provider");
}

async function prepareSource(images) {
  const first = Array.isArray(images) ? images[0] : null;
  if (!first) return null;
  const buffer = first.image || first.buffer;
  if (!buffer || !Buffer.isBuffer(buffer) || !buffer.length) return null;
  try {
    const sharp = require("sharp");
    return await sharp(buffer)
      .rotate()
      .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
  } catch {
    return buffer;
  }
}

async function submit(body) {
  let response;
  try {
    response = await fetch(`${baseUrl()}/generate/async`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs())
    });
  } catch (raw) {
    const timeout = raw?.name === "TimeoutError" || raw?.name === "AbortError" || /timed? ?out/i.test(raw?.message || "");
    throw providerError(
      timeout ? "Stable Horde took too long to accept the job. Please retry." : "Could not reach Stable Horde. Check the server's internet connection.",
      timeout ? 504 : 502,
      timeout ? "timeout" : "network",
      { retryable: true }
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw classify(response.status, payload);
  const id = String(payload.id || "").trim();
  if (!id) throw providerError("Stable Horde did not return a job id. Please retry.", 502, "provider");
  return { id, kudos: Number(payload.kudos || 0) };
}

async function getJson(pathname) {
  const response = await fetch(`${baseUrl()}${pathname}`, {
    method: "GET",
    headers: headers(),
    signal: AbortSignal.timeout(requestTimeoutMs())
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function cancelJob(id) {
  try {
    const response = await fetch(`${baseUrl()}/generate/status/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: headers(),
      signal: AbortSignal.timeout(15000)
    });
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}

function queueError(id, check) {
  const position = Number(check?.queue_position);
  const wait = Number(check?.wait_time);
  const detail = Number.isFinite(position) && position > 0
    ? ` The free queue position was ${position}.`
    : "";
  return providerError(
    `Stable Horde's free queue did not finish within ${Math.round(maxWaitMs() / 1000)} seconds.${detail} The job was cancelled so it does not use more server time; retry when the queue is shorter.`,
    504,
    "queue",
    { retryable: true, retryAfterSeconds: 60, jobId: id, queuePosition: Number.isFinite(position) ? position : null, waitSeconds: Number.isFinite(wait) ? wait : null }
  );
}

async function waitForJob(id, { maxWaitMs: waitLimit = maxWaitMs(), onProgress } = {}) {
  const startedAt = Date.now();
  const deadline = waitLimit > 0 ? startedAt + waitLimit : Infinity;
  let nextPollDelay = pollIntervalMs();
  let lastCheck = null;
  let firstProcessingAt = null;
  let lastProgressAt = 0;
  let lastProgressMessage = "";
  let consecutiveNotFound = 0;
  let consecutiveStatusErrors = 0;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(nextPollDelay, Math.max(0, deadline - Date.now()))));
    if (Date.now() >= deadline) break;
    let response;
    let payload;
    try {
      ({ response, payload } = await getJson(`/generate/check/${encodeURIComponent(id)}`));
    } catch {
      // Status reads are safe to retry; do not resubmit the expensive generation.
      nextPollDelay = Math.min(Math.max(pollIntervalMs(), nextPollDelay * 2), 30000);
      continue;
    }
    if (!response.ok) {
      if (response.status === 404 && consecutiveNotFound++ < 2) continue;
      if (response.status === 429 || response.status >= 500) {
        consecutiveStatusErrors += 1;
        if (consecutiveStatusErrors < 3) {
          const retryAfter = Number(response.headers.get("retry-after")) * 1000;
          nextPollDelay = Math.min(
            Math.max(pollIntervalMs(), nextPollDelay * 2, Number.isFinite(retryAfter) ? retryAfter : 0),
            30000
          );
          continue;
        }
      }
      await cancelJob(id);
      throw classify(response.status, payload);
    }
    consecutiveStatusErrors = 0;
    consecutiveNotFound = 0;
    lastCheck = payload;
    const position = Number(payload.queue_position);
    const wait = Number(payload.wait_time);
    if (Number.isFinite(position)) usage.lastQueuePosition = position;
    if (Number.isFinite(wait)) usage.lastWaitSeconds = wait;

    if (payload.cancelled || payload.cancelled_at || payload.state === "cancelled") {
      throw providerError("Stable Horde cancelled this generation job before it produced an image.", 502, "cancelled", { jobId: id });
    }
    if (payload.faulted) {
      throw providerError("Stable Horde could not complete this job (a worker faulted). Please retry.", 502, "provider");
    }
    if (payload.done) {
      const completedAt = Date.now();
      return {
        check: payload,
        timings: {
          queueWaitMs: firstProcessingAt ? firstProcessingAt - startedAt : completedAt - startedAt,
          processingMs: firstProcessingAt ? completedAt - firstProcessingAt : 0
        }
      };
    }
    if (payload.is_possible === false) {
      await cancelJob(id);
      throw providerError(
        "No Stable Horde worker is currently available for the selected model. Try again later or choose a different free model in AI settings.",
        503,
        "queue",
        { retryable: true, retryAfterSeconds: 60 }
      );
    }
    const processing = Number(payload.processing || 0);
    nextPollDelay = position > 0 && processing <= 0
      ? Math.min(Math.max(pollIntervalMs(), nextPollDelay * 1.5), 30000)
      : pollIntervalMs();
    if (processing > 0 && firstProcessingAt === null) firstProcessingAt = Date.now();
    const message = position > 0
      ? `Waiting for Stable Horde's queue (position ${position}${Number.isFinite(wait) && wait > 0 ? `, about ${Math.round(wait)} seconds estimated` : ""}).`
      : (processing > 0 ? "Stable Horde is generating your image." : "Stable Horde accepted your job and is preparing a worker.");
    if (typeof onProgress === "function"
      && (message !== lastProgressMessage || Date.now() - lastProgressAt >= 15000)) {
      let keepGoing;
      try {
        keepGoing = await onProgress({
          jobId: id,
          provider: "stablehorde",
          status: "generating",
          message,
          queuePosition: Number.isFinite(position) ? position : null,
          waitSeconds: Number.isFinite(wait) ? wait : null
        });
      } catch (error) {
        error.providerCancellationConfirmed = await cancelJob(id);
        throw error;
      }
      lastProgressMessage = message;
      lastProgressAt = Date.now();
      if (keepGoing === false) {
        const providerCancelled = await cancelJob(id);
        throw providerError(
          providerCancelled
            ? "Generation was cancelled."
            : "Cancellation was requested, but Stable Horde did not confirm cancellation.",
          409,
          "cancelled",
          { jobId: id, providerCancellationConfirmed: providerCancelled }
        );
      }
    }
  }
  const providerCancelled = await cancelJob(id);
  const error = queueError(id, lastCheck);
  const timedOutAt = Date.now();
  error.timings = {
    queueWaitMs: firstProcessingAt ? firstProcessingAt - startedAt : timedOutAt - startedAt,
    processingMs: firstProcessingAt ? timedOutAt - firstProcessingAt : 0
  };
  error.providerCancellationConfirmed = providerCancelled;
  usage.timedOut += 1;
  throw error;
}

async function downloadImage(url) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch {
    throw providerError("Stable Horde generated an image but it could not be downloaded. Please retry.", 502, "network", { retryable: true });
  }
  if (!response.ok) {
    throw providerError(`Stable Horde generated an image but the download failed (HTTP ${response.status}). Please retry.`, 502, "network", { retryable: true });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const mimeType = imageMime(buffer, response.headers.get("content-type"));
  if (!buffer.length || !mimeType) {
    throw providerError("Stable Horde did not return a usable image. Please retry.", 502, "no_image");
  }
  return { buffer, mimeType };
}

async function resultForJob(id, checkResult, { modelOverride } = {}) {
  const check = checkResult.check || checkResult;
  let statusResponse;
  let statusPayload;
  try {
    ({ response: statusResponse, payload: statusPayload } = await getJson(`/generate/status/${encodeURIComponent(id)}`));
  } catch {
    throw providerError("Stable Horde finished the job but its status could not be read. Please retry.", 502, "network", { retryable: true, jobId: id });
  }
  if (!statusResponse.ok) throw classify(statusResponse.status, statusPayload);
  const generations = Array.isArray(statusPayload.generations) ? statusPayload.generations : [];
  const usable = generations.find(item => item && item.img && !item.censored);
  if (!usable) {
    const censored = generations.some(item => item?.censored);
    throw providerError(
      censored
        ? "Stable Horde's safety filter blocked this image. Try a different prompt or source photo."
        : "Stable Horde finished the job without returning an image. Please retry.",
      502,
      censored ? "safety" : "no_image",
      { jobId: id }
    );
  }
  const downloadStartedAt = Date.now();
  const image = await downloadImage(String(usable.img));
  usage.generated += 1;
  return {
    dataUrl: `data:${image.mimeType};base64,${image.buffer.toString("base64")}`,
    mimeType: image.mimeType,
    model: modelOverride || models()[0],
    provider: "stablehorde",
    meta: {
      jobId: id,
      queuePosition: Number.isFinite(Number(check?.queue_position)) ? Number(check.queue_position) : undefined,
      waitSeconds: Number.isFinite(Number(check?.wait_time)) ? Number(check.wait_time) : undefined,
      timings: {
        ...(checkResult.timings || {}),
        imageDownloadMs: Date.now() - downloadStartedAt
      },
      anonymous: isAnonymous()
    }
  };
}

async function generateImage({ prompt, images = [], aspectRatio, onProgress, onProviderJob, maxWaitMs: waitLimit, modelOverride } = {}) {
  const cleanPrompt = String(prompt || "").trim().slice(0, 4000);
  if (!cleanPrompt) throw providerError("Describe what you want the AI to create.", 400, "request");
  if (Array.isArray(images) && images.length > 1) {
    throw providerError("Stable Horde accepts one visual reference image per request. Choose a provider that supports multiple references for this design.", 422, "unsupported");
  }

  const selectedModel = String(modelOverride || models()[0]).trim();
  const [width, height] = dimensions(aspectRatio);
  const body = {
    prompt: cleanPrompt,
    params: {
      width,
      height,
      steps: 24,
      sampler_name: "k_euler",
      cfg_scale: 7,
      n: 1,
      karras: true
    },
    models: [selectedModel],
    r2: true,
    shared: false,
    nsfw: false,
    censor_nsfw: true
  };

  const source = await prepareSource(images);
  if (source) {
    body.source_image = source.toString("base64");
    body.source_processing = "img2img";
    body.denoising_strength = denoisingStrength();
  }

  usage.requests += 1;
  let job;
  const submitStartedAt = Date.now();
  let providerSubmitMs = 0;
  try {
    job = await submit(body);
    providerSubmitMs = Date.now() - submitStartedAt;
    if (typeof onProviderJob === "function") {
      try {
        await onProviderJob({ provider: "stablehorde", jobId: job.id });
      } catch (error) {
        error.providerCancellationConfirmed = await cancelJob(job.id);
        throw error;
      }
    }
    const checked = await waitForJob(job.id, { maxWaitMs: waitLimit === 0 ? 0 : (waitLimit || maxWaitMs()), onProgress });
    const result = await resultForJob(job.id, checked, { modelOverride: selectedModel });
    result.meta.timings.providerSubmitMs = providerSubmitMs;
    return result;
  } catch (error) {
    usage.failed += 1;
    if (job?.id && error.category === "cancelled" && !error.providerCancellationConfirmed) {
      error.providerCancellationConfirmed = await cancelJob(job.id);
    }
    if (job?.id && !error.jobId) error.jobId = job.id;
    if (job?.id) {
      error.timings = { providerSubmitMs, ...(error.timings || {}) };
    }
    usage.lastError = {
      at: new Date().toISOString(),
      category: error.category || "unknown",
      status: error.status || null,
      message: String(error.message || "").slice(0, 240)
    };
    throw error;
  }
}

async function resumeImageGeneration({ jobId, modelOverride, onProgress, maxWaitMs: waitLimit = 0 } = {}) {
  const result = await waitForJob(String(jobId || ""), { maxWaitMs: waitLimit, onProgress });
  return resultForJob(String(jobId || ""), result, { modelOverride });
}

function describe() {
  return {
    provider: "stablehorde",
    label: "Stable Horde (free community queue)",
    configured: true,
    requiresKey: false,
    supportsImageToImage: true,
    maxInputImages: 1,
    anonymous: isAnonymous(),
    model: models()[0],
    models: models(),
    maxWaitSeconds: Math.round(maxWaitMs() / 1000),
    freeTier: `Free, no payment: shared community queue (anonymous key or a free registered key). Jobs can wait several minutes; image-to-image is supported.`,
    usage: JSON.parse(JSON.stringify(usage))
  };
}

async function testConnection({ apiKey: overrideKey, model } = {}) {
  const key = String(overrideKey || apiKey()).trim() || ANONYMOUS_KEY;
  const anonymous = key === ANONYMOUS_KEY;
  const requestHeaders = { apikey: key, "Client-Agent": clientAgent() };

  let response;
  try {
    response = await fetch(`${baseUrl()}/status/performance`, {
      headers: requestHeaders,
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw providerError("Could not reach Stable Horde. Check the server's internet connection.", 502, "network");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw classify(response.status, payload);

  let kudos = null;
  if (!anonymous) {
    const user = await fetch(`${baseUrl()}/find_user`, {
      headers: requestHeaders,
      signal: AbortSignal.timeout(20000)
    }).catch(() => null);
    if (user && (user.status === 401 || user.status === 403)) {
      throw providerError("Stable Horde rejected this API key. Check it on stablehorde.net or clear it to use the anonymous queue.", 401, "auth");
    }
    if (user && user.ok) {
      const userPayload = await user.json().catch(() => ({}));
      const value = Number(userPayload?.kudos);
      if (Number.isFinite(value)) kudos = value;
    }
  }

  return {
    ok: true,
    provider: "stablehorde",
    model: String(model || models()[0]),
    anonymous,
    kudos,
    workers: Number(payload.worker_count || 0),
    queuedRequests: Number(payload.queued_requests || 0),
    message: anonymous
      ? `Connected to the free Stable Horde queue using the anonymous key. ${Number(payload.worker_count || 0)} image workers online; anonymous jobs may wait.`
      : `Connected to Stable Horde with the saved free key. ${Number(payload.worker_count || 0)} image workers online.`
  };
}

const StableHordeImageProvider = {
  id: "stablehorde",
  isConfigured: () => true,
  configuredModel: () => models()[0],
  generateImage,
  cancelJob,
  resumeImageGeneration,
  describe,
  testConnection,
  isAnonymous
};

module.exports = { StableHordeImageProvider, ANONYMOUS_KEY, DEFAULT_MODEL };
