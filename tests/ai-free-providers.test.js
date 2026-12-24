const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const settingsFile = path.join(os.tmpdir(), `hfd-ai-settings-${process.pid}-${Date.now()}.json`);
process.env.AI_SETTINGS_FILE = settingsFile;

const AIProviders = require("../server/services/ai-image");
const AISettings = require("../server/services/ai-settings");
const { PollinationsImageProvider } = require("../server/services/providers/pollinations");
const { StableHordeImageProvider } = require("../server/services/providers/stablehorde");
const { MeltFlexImageProvider } = require("../server/services/providers/meltflex");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

function restoreEnv(keys, previous) {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
}

function response(status, body, contentType = "application/json") {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return new Response(buffer, { status, headers: { "Content-Type": contentType } });
}

function snapshotEnv(keys) {
  return Object.fromEntries(keys.map(key => [key, process.env[key]]));
}

test.after(() => {
  try { fs.unlinkSync(settingsFile); } catch { /* already gone */ }
});

/* ------------------------------------------------------------------ */
/* Provider routing                                                    */
/* ------------------------------------------------------------------ */
test("auto routing uses Pollinations for text and Stable Horde for uploaded photos", async () => {
  const previous = snapshotEnv(["AI_IMAGE_PROVIDER"]);
  delete process.env.AI_IMAGE_PROVIDER;
  try {
    assert.equal(AIProviders.resolveProvider({ images: [] }).describe().provider, "pollinations");
    assert.equal(AIProviders.resolveProvider({ images: [{ image: PNG }] }).describe().provider, "stablehorde");
    process.env.AI_IMAGE_PROVIDER = "gemini";
    assert.equal(AIProviders.resolveProvider({ images: [] }).describe().provider, "gemini");
  } finally {
    restoreEnv(["AI_IMAGE_PROVIDER"], previous);
  }
});

test("MeltFlex sends an uploaded room photo to its API and returns the generated image", async () => {
  const originalFetch = global.fetch;
  const previous = snapshotEnv(["AI_IMAGE_PROVIDER", "MELTFLEX_API_KEY"]);
  process.env.AI_IMAGE_PROVIDER = "meltflex";
  process.env.MELTFLEX_API_KEY = "mf_sk_test_key12345678";
  let captured = null;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return response(200, {
      success: true,
      image: `data:image/png;base64,${PNG.toString("base64")}`,
      creditsUsed: 10
    });
  };
  try {
    assert.equal(AIProviders.resolveProvider({ images: [{ image: PNG }] }).describe().provider, "meltflex");
    const result = await MeltFlexImageProvider.generateImage({
      prompt: "Redesign this room in warm Scandinavian style.",
      images: [{ buffer: PNG, mimeType: "image/png" }]
    });
    const body = JSON.parse(captured.init.body);
    assert.equal(captured.url, "https://www.meltflexai.com/api/v1/generate");
    assert.equal(captured.init.headers.Authorization, "Bearer mf_sk_test_key12345678");
    assert.match(body.image, /^data:image\/png;base64,/);
    assert.equal(body.prompt, "Redesign this room in warm Scandinavian style.");
    assert.equal(body.resolution, "1K");
    assert.equal(result.provider, "meltflex");
    assert.equal(result.meta.creditsUsed, 10);
    assert.match(result.dataUrl, /^data:image\/png;base64,/);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(["AI_IMAGE_PROVIDER", "MELTFLEX_API_KEY"], previous);
  }
});

test("MeltFlex reports credit exhaustion and does not substitute another provider", async () => {
  const originalFetch = global.fetch;
  const previous = snapshotEnv(["AI_IMAGE_PROVIDER", "MELTFLEX_API_KEY"]);
  process.env.AI_IMAGE_PROVIDER = "meltflex";
  process.env.MELTFLEX_API_KEY = "mf_sk_test_key12345678";
  global.fetch = async () => response(402, { error: "Not enough credits" });
  try {
    await assert.rejects(
      () => AIProviders.generateImage({ prompt: "restyle", images: [{ image: PNG, mimeType: "image/png" }] }),
      error => error.status === 402 && error.category === "billing" && /insufficient credits/i.test(error.message)
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(["AI_IMAGE_PROVIDER", "MELTFLEX_API_KEY"], previous);
  }
});

test("MeltFlex connection check validates the key without generating an image", async () => {
  const originalFetch = global.fetch;
  let requestUrl = "";
  global.fetch = async (url, init) => {
    requestUrl = String(url);
    assert.equal(init.headers.Authorization, "Bearer mf_sk_test_key12345678");
    return response(200, { credits: 85 });
  };
  try {
    const result = await MeltFlexImageProvider.testConnection({ apiKey: "mf_sk_test_key12345678" });
    assert.equal(requestUrl, "https://www.meltflexai.com/api/v1/credits");
    assert.equal(result.ok, true);
  } finally {
    global.fetch = originalFetch;
  }
});

/* ------------------------------------------------------------------ */
/* Pollinations Classic (free, no key)                                 */
/* ------------------------------------------------------------------ */
test("Pollinations returns a real data URL and never sends an API key", async () => {
  const originalFetch = global.fetch;
  let captured = null;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return response(200, JPEG, "image/jpeg");
  };
  try {
    const result = await PollinationsImageProvider.generateImage({
      prompt: "photorealistic living room",
      images: [],
      aspectRatio: "4:3"
    });
    assert.match(result.dataUrl, /^data:image\/jpeg;base64,/);
    assert.equal(result.provider, "pollinations");
    assert.match(captured.url, /^https:\/\/image\.pollinations\.ai\/prompt\//);
    assert.match(captured.url, /model=sana/);
    assert.match(captured.url, /width=768&height=576/);
    assert.equal(captured.init.method, "GET");
    assert.equal("Authorization" in (captured.init.headers || {}), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("Pollinations free-limit responses become an accurate retryable rate error", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => response(402, {
    status: 402,
    success: false,
    error: {
      code: "FREE_LIMIT",
      message: "Free limit reached: 1 image every 45 seconds per IP. Retry after 41s, or get unlimited images with a key."
    }
  });
  try {
    await assert.rejects(
      () => PollinationsImageProvider.generateImage({ prompt: "a bed", images: [] }),
      error => error.status === 429
        && error.category === "rate"
        && error.retryable === true
        && error.retryAfterSeconds === 41
        && /one image every 45 seconds/i.test(error.message)
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("Pollinations refuses image-to-image instead of silently ignoring the photo", async () => {
  await assert.rejects(
    () => PollinationsImageProvider.generateImage({ prompt: "redesign", images: [{ image: PNG }] }),
    error => error.status === 400 && error.category === "unsupported" && /text-to-image only/i.test(error.message)
  );
});

/* ------------------------------------------------------------------ */
/* Stable Horde (free, T2I + I2I)                                      */
/* ------------------------------------------------------------------ */
test("Stable Horde sends image-to-image input and returns the generated image", async () => {
  const originalFetch = global.fetch;
  const previous = snapshotEnv(["STABLEHORDE_MAX_WAIT_MS", "STABLEHORDE_POLL_INTERVAL_MS"]);
  process.env.STABLEHORDE_POLL_INTERVAL_MS = "20";
  let submitted = null;
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input instanceof Request ? input.url : String(input?.url || input));
    if (url.endsWith("/generate/async")) {
      submitted = JSON.parse(String(init.body));
      return response(202, { id: "job-success", kudos: 2 });
    }
    if (url.includes("/generate/check/")) {
      return response(200, { done: true, finished: 1, processing: 1, queue_position: 0, wait_time: 0 });
    }
    if (url.includes("/generate/status/")) {
      return response(200, { generations: [{ img: "https://images.example.test/result.png", censored: false }] });
    }
    if (url === "https://images.example.test/result.png") {
      return response(200, PNG, "image/png");
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  try {
    const result = await StableHordeImageProvider.generateImage({
      prompt: "warm modern living room",
      images: [{ image: PNG, mimeType: "image/png" }],
      aspectRatio: "1:1"
    });
    assert.match(result.dataUrl, /^data:image\/png;base64,/);
    assert.equal(result.provider, "stablehorde");
    assert.equal(submitted.source_processing, "img2img");
    assert.ok(submitted.source_image && submitted.source_image.length > 0);
    assert.deepEqual(submitted.models, ["AbsoluteReality"]);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(["STABLEHORDE_MAX_WAIT_MS", "STABLEHORDE_POLL_INTERVAL_MS"], previous);
  }
});

test("Stable Horde reports a free-queue timeout clearly and cancels the job", async () => {
  const originalFetch = global.fetch;
  const previous = snapshotEnv(["STABLEHORDE_MAX_WAIT_MS", "STABLEHORDE_POLL_INTERVAL_MS"]);
  process.env.STABLEHORDE_MAX_WAIT_MS = "1200";
  process.env.STABLEHORDE_POLL_INTERVAL_MS = "50";
  let cancelled = false;
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input instanceof Request ? input.url : String(input?.url || input));
    if (url.endsWith("/generate/async")) return response(202, { id: "job-timeout", kudos: 1 });
    if (url.includes("/generate/check/")) {
      return response(200, { done: false, is_possible: true, queue_position: 42, wait_time: 300 });
    }
    if (url.includes("/generate/status/") && init?.method === "DELETE") {
      cancelled = true;
      return response(200, {});
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  try {
    await assert.rejects(
      () => StableHordeImageProvider.generateImage({ prompt: "a sofa", images: [] }),
      error => error.status === 504
        && error.category === "queue"
        && error.retryable === true
        && /free queue/i.test(error.message)
    );
    assert.equal(cancelled, true);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(["STABLEHORDE_MAX_WAIT_MS", "STABLEHORDE_POLL_INTERVAL_MS"], previous);
  }
});

/* ------------------------------------------------------------------ */
/* Admin settings storage and secret handling                          */
/* ------------------------------------------------------------------ */
test("saved AI keys are masked, server-only and removable", () => {
  const previous = snapshotEnv(["STABLEHORDE_API_KEY"]);
  delete process.env.STABLEHORDE_API_KEY;
  try {
    const saved = AISettings.saveAiSettings({
      provider: "stablehorde",
      model: "AbsoluteReality",
      apiKey: "freekey-1234567890"
    });
    assert.equal(saved.provider, "stablehorde");
    assert.equal(saved.models.stablehorde, "AbsoluteReality");
    assert.equal(saved.keys.stablehorde.hasKey, true);
    assert.equal(saved.keys.stablehorde.source, "admin");
    assert.match(saved.keys.stablehorde.hint, /7890$/);
    assert.doesNotMatch(JSON.stringify(saved), /freekey-1234567890/);
    assert.doesNotMatch(fs.readFileSync(settingsFile, "utf8"), /README|apiKey/);

    const cleared = AISettings.saveAiSettings({ provider: "stablehorde", clearKey: true });
    assert.equal(cleared.keys.stablehorde.source, process.env.STABLEHORDE_API_KEY ? "env" : "anonymous");
    assert.equal(cleared.keys.stablehorde.anonymous, !process.env.STABLEHORDE_API_KEY);
  } finally {
    restoreEnv(["STABLEHORDE_API_KEY"], previous);
    try { fs.unlinkSync(settingsFile); } catch { /* ignore */ }
  }
});

test("AI settings endpoints require an authenticated administrator", async () => {
  const { createServer } = require("../server/app");
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = await fetch(`${base}/api/admin/ai-settings`);
    assert.ok([401, 403].includes(get.status), `unexpected GET status ${get.status}`);
    const put = await fetch(`${base}/api/admin/ai-settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "pollinations" })
    });
    assert.ok([401, 403].includes(put.status), `unexpected PUT status ${put.status}`);
    const test = await fetch(`${base}/api/admin/ai-settings/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "pollinations" })
    });
    assert.ok([401, 403].includes(test.status), `unexpected test status ${test.status}`);
    const body = await get.text();
    assert.doesNotMatch(body, /freekey-1234567890/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("public health describes the free providers without leaking a key", async () => {
  const { createServer } = require("../server/app");
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.aiProvider.mode, "auto");
    const ids = body.aiProvider.providers.map(provider => provider.id);
    assert.deepEqual(ids, ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"]);
    assert.equal(body.aiProvider.routes.imageToImage, "stablehorde");
    assert.equal("apiKey" in body, false);
    assert.doesNotMatch(JSON.stringify(body), /freekey-1234567890/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("MeltFlex keys are accepted and masked in admin settings", () => {
  const saved = AISettings.saveAiSettings({
    provider: "meltflex",
    apiKey: "mf_sk_test_key12345678"
  });
  assert.equal(saved.provider, "meltflex");
  assert.equal(saved.keys.meltflex.hasKey, true);
  assert.equal(saved.keys.meltflex.required, true);
  assert.doesNotMatch(JSON.stringify(saved), /mf_sk_test_key12345678/);
  assert.throws(
    () => AISettings.saveAiSettings({ provider: "meltflex", apiKey: "not-a-meltflex-key" }),
    /start with mf_sk_/
  );
});
