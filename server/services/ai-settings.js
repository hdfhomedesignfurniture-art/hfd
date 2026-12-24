/* HFD AI image provider settings.
 *
 * Provider selection, per-provider model overrides and optional API keys are
 * stored server-side only. The browser receives a sanitised view (never a full
 * key) and every mutation goes through authenticated admin endpoints.
 *
 * Resolution order:
 *   1. server/.data/ai-settings.json (saved from the admin dashboard)
 *   2. environment variables in server/.env
 *   3. safe free-provider defaults
 *
 * Tests and throwaway processes can set AI_SETTINGS_DISABLE_FILE=1 or point
 * AI_SETTINGS_FILE at a temporary path to keep runs deterministic.
 */
const fs = require("node:fs");
const path = require("node:path");

const PROVIDER_IDS = ["auto", "pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"];
const KEY_PROVIDERS = new Set(["stablehorde", "gemini", "meltflex"]);
const DEFAULT_MODELS = {
  pollinations: "sana",
  stablehorde: "AbsoluteReality",
  gemini: "gemini-nano-banana-2.1",
  meltflex: "",
  fal: "fal-ai/nano-banana-2/edit",
  cloudflare: "@cf/black-forest-labs/flux-2-klein-4b"
};
const ANONYMOUS_HORDE_KEY = "0000000000";

function settingsPath() {
  const override = String(process.env.AI_SETTINGS_FILE || "").trim();
  if (override) return path.resolve(override);
  return path.join(__dirname, "..", ".data", "ai-settings.json");
}

function fileEnabled() {
  if (String(process.env.AI_SETTINGS_DISABLE_FILE || "") === "1") return false;
  if (process.env.AI_SETTINGS_FILE) return true;
  // `npm test` and NODE_ENV=test must not pick up a developer's saved keys.
  if (process.env.NODE_ENV === "test" || process.env.npm_lifecycle_event === "test") return false;
  return true;
}

function readFileSettings() {
  if (!fileEnabled()) return {};
  try {
    const raw = fs.readFileSync(settingsPath(), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("HFD AI settings file is unreadable:", error.message);
    return {};
  }
}

function cleanString(value, max = 200) {
  return String(value || "").trim().slice(0, max);
}

function cleanProvider(value) {
  const id = cleanString(value, 40).toLowerCase();
  return PROVIDER_IDS.includes(id) ? id : "";
}

function envModel(provider) {
  if (provider === "pollinations") return cleanString(process.env.POLLINATIONS_IMAGE_MODEL, 120) || DEFAULT_MODELS.pollinations;
  if (provider === "stablehorde") return cleanString(process.env.STABLEHORDE_MODELS, 200) || DEFAULT_MODELS.stablehorde;
  if (provider === "gemini") return cleanString(process.env.GEMINI_IMAGE_MODEL, 120) || DEFAULT_MODELS.gemini;
  if (provider === "meltflex") return "";
  if (provider === "fal") return cleanString(process.env.FAL_IMAGE_MODEL, 180) || DEFAULT_MODELS.fal;
  if (provider === "cloudflare") return DEFAULT_MODELS.cloudflare;
  return "";
}

function envKey(provider) {
  if (provider === "gemini") return cleanString(process.env.GEMINI_API_KEY, 500);
  if (provider === "stablehorde") return cleanString(process.env.STABLEHORDE_API_KEY, 500);
  if (provider === "meltflex") return cleanString(process.env.MELTFLEX_API_KEY, 500);
  if (provider === "fal") return cleanString(process.env.FAL_KEY, 500);
  if (provider === "cloudflare") return cleanString(process.env.CLOUDFLARE_API_TOKEN, 500);
  return "";
}

/** Read the effective, server-only configuration. Never return this object to a client. */
function getAiSettings() {
  const file = readFileSettings();
  const savedModels = file.models && typeof file.models === "object" ? file.models : {};
  const savedKeys = file.keys && typeof file.keys === "object" ? file.keys : {};

  const provider = cleanProvider(file.provider)
    || cleanProvider(process.env.AI_IMAGE_PROVIDER)
    || "auto";

  const models = {};
  const sources = {};
  const keys = {};
  for (const id of ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"]) {
    const savedModel = cleanString(savedModels[id], 120);
    models[id] = id === "cloudflare" ? DEFAULT_MODELS.cloudflare : (savedModel || envModel(id));
    sources[id] = id === "cloudflare" ? "default" : (savedModel ? "admin" : (envModel(id) === DEFAULT_MODELS[id] ? "default" : "env"));

    const savedKey = id === "cloudflare" ? "" : cleanString(savedKeys[id], 500);
    if (savedKey) {
      keys[id] = savedKey;
      sources[id + "Key"] = "admin";
    } else {
      const fromEnv = envKey(id);
      if (fromEnv) {
        keys[id] = fromEnv;
        sources[id + "Key"] = "env";
      } else if (id === "stablehorde") {
        keys[id] = ANONYMOUS_HORDE_KEY;
        sources[id + "Key"] = "anonymous";
      } else {
        keys[id] = "";
        sources[id + "Key"] = "none";
      }
    }
  }

  return { provider, models, keys, sources, updatedAt: cleanString(file.updatedAt, 40) || null };
}

function keyHint(value) {
  const key = cleanString(value, 500);
  if (!key) return "";
  if (key.length <= 8) return "••••";
  return "••••" + key.slice(-4);
}

/** Safe for JSON responses and logs: never contains a full secret. */
function getPublicAiSettings() {
  const settings = getAiSettings();
  const keys = {};
  for (const id of ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"]) {
    const value = settings.keys[id] || "";
    const source = settings.sources[id + "Key"] || "none";
    keys[id] = {
      required: ["gemini", "meltflex", "fal", "cloudflare"].includes(id),
      hasKey: Boolean(value),
      anonymous: id === "stablehorde" && source === "anonymous",
      source,
      hint: id === "pollinations" || id === "fal" || id === "cloudflare" || source === "anonymous" ? "" : keyHint(value)
    };
  }
  return {
    provider: settings.provider,
    models: { ...settings.models },
    keys,
    updatedAt: settings.updatedAt,
    defaults: { ...DEFAULT_MODELS }
  };
}

function writeSettingsFile(next) {
  const target = settingsPath();
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const body = JSON.stringify(next, null, 2) + "\n";
  const temporary = path.join(directory, `.ai-settings-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(temporary, body, { mode: 0o600 });
  fs.renameSync(temporary, target);
  try { fs.chmodSync(target, 0o600); } catch { /* Windows may ignore POSIX modes. */ }
}

/**
 * Save settings from the admin dashboard.
 * `apiKey` is written to disk when provided; an empty value keeps the current
 * key and `clearKey` removes it. The saved key is never echoed back.
 */
function saveAiSettings(patch = {}) {
  const provider = cleanProvider(patch.provider);
  if (!provider) {
    throw Object.assign(new Error("Choose a valid AI image provider."), { status: 400 });
  }

  const file = readFileSettings();
  const next = {
    provider,
    models: file.models && typeof file.models === "object" ? { ...file.models } : {},
    keys: file.keys && typeof file.keys === "object" ? { ...file.keys } : {},
    updatedAt: new Date().toISOString()
  };

  const model = cleanString(patch.model, 120);
  if (model && provider !== "auto" && provider !== "cloudflare") next.models[provider] = model;

  if (patch.clearKey) {
    if (provider === "cloudflare") {
      throw Object.assign(new Error("Cloudflare credentials are environment-only. Configure CLOUDFLARE_API_TOKEN in server/.env."), { status: 400 });
    }
    if (provider === "auto" || !KEY_PROVIDERS.has(provider)) {
      const message = provider === "fal"
        ? "FAL_KEY is managed only in server/.env."
        : "Keys are only used by Stable Horde, Google Gemini or MeltFlex.";
      throw Object.assign(new Error(message), { status: 400 });
    }
    delete next.keys[provider];
  }

  const apiKey = cleanString(patch.apiKey, 500);
  if (apiKey) {
    if (provider === "cloudflare") {
      throw Object.assign(new Error("Cloudflare credentials are environment-only. Configure CLOUDFLARE_API_TOKEN in server/.env; do not save it through the admin form."), { status: 400 });
    }
    if (provider === "auto") {
      throw Object.assign(new Error("Choose Stable Horde or Google Gemini before saving an API key."), { status: 400 });
    }
    if (!KEY_PROVIDERS.has(provider)) {
      if (provider === "fal") throw Object.assign(new Error("FAL_KEY is server-only. Configure it in server/.env; do not save it through the admin form."), { status: 400 });
      throw Object.assign(new Error("Pollinations' free Classic API does not use an API key."), { status: 400 });
    }
    if (provider === "gemini" && !/^[A-Za-z0-9._-]{20,}$/.test(apiKey)) {
      throw Object.assign(new Error("That does not look like a valid Gemini API key."), { status: 400 });
    }
    if (provider === "stablehorde" && !/^[A-Za-z0-9_-]{5,}$/.test(apiKey)) {
      throw Object.assign(new Error("That does not look like a valid Stable Horde API key."), { status: 400 });
    }
    if (provider === "meltflex" && !/^mf_sk_[A-Za-z0-9_-]{8,}$/.test(apiKey)) {
      throw Object.assign(new Error("That does not look like a valid MeltFlex API key. It should start with mf_sk_."), { status: 400 });
    }
    next.keys[provider] = apiKey;
  }

  const previousProvider = cleanProvider(file.provider);
  if (!next.models[provider] && provider !== "auto" && provider !== "cloudflare") next.models[provider] = envModel(provider);
  if (previousProvider && previousProvider !== provider && !next.models[previousProvider]) {
    next.models[previousProvider] = envModel(previousProvider);
  }

  writeSettingsFile(next);
  return getPublicAiSettings();
}

module.exports = {
  PROVIDER_IDS,
  DEFAULT_MODELS,
  ANONYMOUS_HORDE_KEY,
  getAiSettings,
  getPublicAiSettings,
  saveAiSettings,
  keyHint,
  settingsPath
};
