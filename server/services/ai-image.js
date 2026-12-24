/* HFD AI image provider registry.
 *
 * Free-first routing:
 *   - `pollinations` is the default for text-to-image (no key, fast-ish).
 *   - `stablehorde` is the default for uploaded/reference images because the
 *     free Pollinations Classic API cannot do image-to-image.
 *   - paid providers are used only when explicitly selected by an admin.
 *
 * Auto mode never falls back to a paid provider: if the selected free service
 * is rate-limited or its queue is full, the request fails with a clear message.
 */
const { GeminiImageProvider } = require("./ai-provider");
const { PollinationsImageProvider } = require("./providers/pollinations");
const { StableHordeImageProvider } = require("./providers/stablehorde");
const { MeltFlexImageProvider } = require("./providers/meltflex");
const { FalImageProvider } = require("./providers/fal");
const { CloudflareImageProvider } = require("./providers/cloudflare");
const { getAiSettings } = require("./ai-settings");
const AIUsage = require("./ai-usage");

const PROVIDERS = {
  pollinations: PollinationsImageProvider,
  stablehorde: StableHordeImageProvider,
  gemini: GeminiImageProvider,
  meltflex: MeltFlexImageProvider,
  fal: FalImageProvider,
  cloudflare: CloudflareImageProvider
};

const CATALOG = [
  {
    id: "auto",
    label: "Free auto (recommended)",
    description: "Uses Pollinations for text-to-image and Stable Horde when an uploaded photo needs editing. Never uses a paid provider.",
    requiresKey: false,
    supportsTextToImage: true,
    supportsImageToImage: true,
    free: true
  },
  {
    id: "pollinations",
    label: "Pollinations Classic",
    description: "No signup or key. One free image every 45 seconds per server IP, 768px maximum, text-to-image only.",
    requiresKey: false,
    supportsTextToImage: true,
    supportsImageToImage: false,
    free: true
  },
  {
    id: "stablehorde",
    label: "Stable Horde",
    description: "Free community queue. Supports text-to-image and image-to-image; jobs can take several minutes. Anonymous key works, a free account key raises priority.",
    requiresKey: false,
    supportsTextToImage: true,
    supportsImageToImage: true,
    free: true
  },
  {
    id: "gemini",
    label: "Google Gemini",
    description: "Highest quality and fastest, but image models need a billed Google AI Studio project/quota. Not free.",
    requiresKey: true,
    supportsTextToImage: true,
    supportsImageToImage: true,
    free: false
  },
  {
    id: "meltflex",
    label: "MeltFlex AI",
    description: "Photorealistic room redesign from an uploaded photo. Uses the HFD MeltFlex account and consumes its credits.",
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    free: false
  },
  {
    id: "fal",
    label: "fal.ai",
    description: "Paid image editing with fal-ai/nano-banana-2/edit. Supports a room photo plus selected HFD product references; fal is used only when explicitly selected.",
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    free: false
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI (testing)",
    description: "Optional testing provider using FLUX.2 Klein 4B. Requires a server-side Cloudflare account ID and API token; uses a configurable HFD daily request cap and is never selected automatically.",
    requiresKey: true,
    supportsTextToImage: false,
    supportsImageToImage: true,
    free: false
  }
];

function selectedProviderId() {
  return getAiSettings().provider || "auto";
}

function providerFor(id) {
  return PROVIDERS[String(id || "").trim()] || null;
}

/** Resolve the provider for a request. `images` selects the free editing path in auto mode. */
function resolveProvider({ images = [], providerOverride } = {}) {
  const selected = String(providerOverride || selectedProviderId()).trim();
  if (selected !== "auto") {
    const provider = providerFor(selected);
    if (provider) return provider;
  }
  return Array.isArray(images) && images.length
    ? StableHordeImageProvider
    : PollinationsImageProvider;
}

function recordProviderTimings({ timings, outcome, error, usage = {}, providerId, model, jobId, providerJobId } = {}) {
  const operations = {
    providerSubmitMs: "provider_job_submission",
    queueWaitMs: "provider_queue_wait",
    processingMs: "provider_image_processing",
    imageDownloadMs: "provider_image_download"
  };
  for (const [field, operation] of Object.entries(operations)) {
    const durationMs = Number(timings?.[field]);
    if (!Number.isFinite(durationMs) || durationMs <= 0) continue;
    AIUsage.record({
      surface: usage.surface || "image",
      operation,
      requestId: usage.requestId,
      sourcePage: usage.sourcePage,
      jobId,
      providerJobId,
      startedAt: new Date(Date.now() - durationMs).toISOString(),
      endedAt: new Date().toISOString(),
      provider: providerId,
      model,
      outcome,
      category: error?.category || "",
      retryCount: 0,
      durationMs,
      userId: usage.userId,
      errorDetails: error ? { name: error.name || "Error", category: error.category || "provider" } : undefined
    });
  }
}

async function generateImage(options = {}) {
  const provider = resolveProvider(options);
  const providerId = provider.describe().provider;
  const startedAt = new Date().toISOString();
  const start = process.hrtime.bigint();
  const usage = options.usage && typeof options.usage === "object" ? options.usage : {};
  let resultJobId = "";
  try {
    const result = await provider.generateImage(options);
    resultJobId = String(result.meta?.jobId || "");
    recordProviderTimings({ timings: result.meta?.timings, outcome: "success", usage, providerId, model: result.model || provider.describe().model, jobId: usage.jobId || resultJobId, providerJobId: resultJobId });
    AIUsage.record({
      surface: usage.surface || "image",
      operation: "provider_image_generation",
      requestId: usage.requestId,
      sourcePage: usage.sourcePage,
      jobId: usage.jobId || result.meta?.jobId,
      providerJobId: result.meta?.jobId,
      startedAt,
      endedAt: new Date().toISOString(),
      provider: result.provider || providerId,
      model: result.model || provider.describe().model,
      outcome: "success",
      retryCount: result.retryCount || 0,
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      userId: usage.userId
    });
    return { ...result, provider: result.provider || providerId };
  } catch (error) {
    resultJobId = String(error.jobId || "");
    const failedModel = error.model || options.modelOverride || provider.describe().model;
    recordProviderTimings({ timings: error.timings, outcome: "error", error, usage, providerId, model: failedModel, jobId: usage.jobId || resultJobId, providerJobId: resultJobId });
    AIUsage.record({
      surface: usage.surface || "image",
      operation: "provider_image_generation",
      requestId: usage.requestId,
      sourcePage: usage.sourcePage,
      jobId: usage.jobId || error.jobId,
      providerJobId: error.jobId,
      startedAt,
      endedAt: new Date().toISOString(),
      provider: error.provider || providerId,
      model: failedModel,
      outcome: "error",
      category: error.category || "provider",
      status: error.upstreamStatus || error.status,
      retryCount: error.retryCount || 0,
      errorDetails: {
        name: error.name || "Error",
        category: error.category || "provider",
        status: error.upstreamStatus || error.status,
        code: error.code || ""
      },
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      userId: usage.userId
    });
    error.provider = error.provider || providerId;
    throw error;
  }
}

async function resumeImageGeneration({ provider: providerId, jobId, model, onProgress, usage = {} } = {}) {
  const provider = providerFor(providerId);
  if (!provider || typeof provider.resumeImageGeneration !== "function") {
    throw Object.assign(new Error("This provider cannot resume an interrupted generation job safely."), {
      status: 409,
      category: "resume_unsupported",
      provider: providerId
    });
  }
  const startedAt = new Date().toISOString();
  const start = process.hrtime.bigint();
  try {
    const result = await provider.resumeImageGeneration({ jobId, modelOverride: model, onProgress, maxWaitMs: 0 });
    AIUsage.record({
      surface: usage.surface || "image",
      operation: "provider_job_resume",
      requestId: usage.requestId,
      sourcePage: usage.sourcePage,
      jobId: usage.jobId || jobId,
      providerJobId: jobId,
      startedAt,
      endedAt: new Date().toISOString(),
      provider: result.provider || providerId,
      model: result.model || provider.describe().model,
      outcome: "success",
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      userId: usage.userId
    });
    recordProviderTimings({ timings: result.meta?.timings, outcome: "success", usage, providerId, model: result.model || provider.describe().model, jobId: usage.jobId || jobId, providerJobId: jobId });
    return result;
  } catch (error) {
    AIUsage.record({
      surface: usage.surface || "image",
      operation: "provider_job_resume",
      requestId: usage.requestId,
      sourcePage: usage.sourcePage,
      jobId: usage.jobId || jobId,
      providerJobId: jobId,
      startedAt,
      endedAt: new Date().toISOString(),
      provider: providerId,
      model: provider.describe().model,
      outcome: "error",
      category: error.category || "provider",
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      userId: usage.userId,
      errorDetails: { name: error.name || "Error", category: error.category || "provider" }
    });
    throw error;
  }
}

async function cancelGeneration({ provider: providerId, jobId, model } = {}) {
  const provider = providerFor(providerId);
  if (!provider || typeof provider.cancelJob !== "function") return false;
  return provider.cancelJob(jobId, model);
}

function providerSummary(provider) {
  const meta = CATALOG.find(item => item.id === provider.describe().provider) || {};
  return { ...meta, ...provider.describe() };
}

function describe() {
  const settings = getAiSettings();
  const active = resolveProvider({ images: [] });
  const activeDescription = active.describe();
  return {
    mode: settings.provider,
    provider: activeDescription.provider,
    configured: activeDescription.configured,
    model: activeDescription.model,
    supportsTextToImage: activeDescription.supportsTextToImage !== false,
    supportsImageToImage: activeDescription.supportsImageToImage,
    freeTier: activeDescription.freeTier,
    routes: {
      textToImage: settings.provider === "auto"
        ? "pollinations"
        : (activeDescription.supportsTextToImage === false ? null : activeDescription.provider),
      imageToImage: settings.provider === "auto" ? "stablehorde" : (activeDescription.supportsImageToImage ? activeDescription.provider : null)
    },
    providers: ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"].map(id => providerSummary(PROVIDERS[id]))
    // Key hints and saved state are only returned by the authenticated admin
    // endpoint, never by the public health response.
  };
}

function catalog() {
  return CATALOG.map(item => {
    if (item.id === "auto") {
      return { ...item, configured: true, anonymous: true };
    }
    const description = PROVIDERS[item.id].describe();
    return {
      ...item,
      configured: description.configured,
      model: description.model,
      anonymous: description.anonymous,
      maxWaitSeconds: description.maxWaitSeconds,
      freeTier: description.freeTier
    };
  });
}

async function testConnection({ provider, model, apiKey } = {}) {
  const id = String(provider || selectedProviderId()).trim();
  if (id === "auto") {
    const active = resolveProvider({ images: [] });
    return active.testConnection({ model, apiKey });
  }
  const implementation = providerFor(id);
  if (!implementation) {
    throw Object.assign(new Error("Choose a valid AI image provider."), { status: 400, category: "request" });
  }
  if (typeof implementation.testConnection !== "function") {
    throw Object.assign(new Error("This provider does not support connection tests."), { status: 400, category: "request" });
  }
  return implementation.testConnection({ model, apiKey });
}

function usage() {
  return {
    pollinations: PollinationsImageProvider.describe().usage,
    stablehorde: StableHordeImageProvider.describe().usage,
    gemini: GeminiImageProvider.usage(),
    meltflex: MeltFlexImageProvider.describe().usage,
    fal: FalImageProvider.describe().usage,
    cloudflare: CloudflareImageProvider.describe().usage
  };
}

module.exports = {
  CATALOG,
  PROVIDERS,
  selectedProviderId,
  resolveProvider,
  generateImage,
  resumeImageGeneration,
  cancelGeneration,
  describe,
  catalog,
  testConnection,
  usage
};
