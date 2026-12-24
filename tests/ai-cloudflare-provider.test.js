"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");

const settingsFile = path.join(os.tmpdir(), `hfd-cloudflare-settings-${process.pid}-${Date.now()}.json`);
const usageFile = path.join(os.tmpdir(), `hfd-cloudflare-usage-${process.pid}-${Date.now()}.json`);
process.env.AI_SETTINGS_FILE = settingsFile;
const previousUsageLogDisable = process.env.AI_USAGE_LOG_DISABLE;
process.env.AI_USAGE_LOG_DISABLE = "1";

const { CloudflareImageProvider, MODEL } = require("../server/services/providers/cloudflare");
const AISettings = require("../server/services/ai-settings");
const AIProviders = require("../server/services/ai-image");
const AIStudio = require("../server/services/ai-studio");
const AIUsage = require("../server/services/ai-usage");
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "cloudflare-test-token-not-a-real-credential";
const ENV_KEYS = ["AI_IMAGE_PROVIDER", "GEMINI_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_AI_DAILY_REQUEST_LIMIT", "CLOUDFLARE_AI_USAGE_FILE"];

function snapshotEnv(keys) {
  return Object.fromEntries(keys.map(key => [key, process.env[key]]));
}

function restoreEnv(keys, previous) {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
}

function mockResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function image(width, height, format = "png") {
  let pipeline = sharp({
    create: { width, height, channels: 3, background: { r: 120, g: 90, b: 60 } }
  });
  if (format === "jpeg") pipeline = pipeline.jpeg();
  else if (format === "webp") pipeline = pipeline.webp();
  else pipeline = pipeline.png();
  return {
    buffer: await pipeline.toBuffer(),
    mimeType: format === "jpeg" ? "image/jpeg" : `image/${format}`
  };
}

function configure(env = {}) {
  for (const file of [usageFile, `${usageFile}.lock`]) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  process.env.CLOUDFLARE_ACCOUNT_ID = ACCOUNT_ID;
  process.env.CLOUDFLARE_API_TOKEN = TOKEN;
  process.env.CLOUDFLARE_AI_USAGE_FILE = usageFile;
  process.env.CLOUDFLARE_AI_DAILY_REQUEST_LIMIT = "5";
  Object.assign(process.env, env);
}

test.after(() => {
  for (const file of [settingsFile, usageFile, `${usageFile}.lock`]) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  if (previousUsageLogDisable === undefined) delete process.env.AI_USAGE_LOG_DISABLE;
  else process.env.AI_USAGE_LOG_DISABLE = previousUsageLogDisable;
});

test("AI usage events identify the process that emitted them", () => {
  const previous = process.env.AI_USAGE_LOG_DISABLE;
  process.env.AI_USAGE_LOG_DISABLE = "1";
  try {
    const event = AIUsage.record({ operation: "test_process_id" });
    assert.equal(event.processId, process.pid);
  } finally {
    if (previous === undefined) delete process.env.AI_USAGE_LOG_DISABLE;
    else process.env.AI_USAGE_LOG_DISABLE = previous;
  }
});

test("Cloudflare sends one room and two product references as distinct resized multipart fields", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  const room = await image(1200, 900, "jpeg");
  const productOne = await image(900, 1200, "png");
  const productTwo = await image(700, 700, "webp");
  const productThree = await image(640, 480, "png");
  const generated = await image(512, 512, "png");
  let captured;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return mockResponse(200, { success: true, result: { image: generated.buffer.toString("base64") } });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });

  const prompt = "Keep the room composition. Use the supplied products and preserve their colors and materials.";
  const result = await CloudflareImageProvider.generateImage({
    prompt,
    images: [room, productOne, productTwo],
    modelOverride: MODEL
  });

  assert.equal(captured.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`);
  assert.equal(captured.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(captured.init.body.get("prompt"), prompt);
  assert.equal(captured.init.body.get("input_image_3"), null);
  for (let index = 0; index < 3; index += 1) {
    const input = captured.init.body.get(`input_image_${index}`);
    assert.ok(input, `missing input_image_${index}`);
    assert.equal(input.type, "image/jpeg");
    const metadata = await sharp(Buffer.from(await input.arrayBuffer())).metadata();
    assert.ok(metadata.width <= 512 && metadata.height <= 512);
  }
  assert.equal(result.provider, "cloudflare");
  assert.equal(result.model, MODEL);
  assert.equal(result.meta.inputImageCount, 3);
  assert.equal(AIStudio.validateGeneratedImage(result.dataUrl.split(",")[1], result.mimeType), "image/png");

  const longPrompt = "x".repeat(9000);
  await CloudflareImageProvider.generateImage({
    prompt: longPrompt,
    images: [room, productOne, productTwo, productThree]
  });
  assert.equal(captured.init.body.get("prompt"), longPrompt);
  assert.ok(captured.init.body.get("input_image_3"));
});

test("Cloudflare rejects missing, excess, invalid and text-only references before making a request", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(500, {});
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });
  const valid = await image(64, 64);
  const invalid = { buffer: Buffer.from("not an image"), mimeType: "image/png" };

  await assert.rejects(() => CloudflareImageProvider.generateImage({ prompt: "Design", images: [] }), /requires a room or source reference image/);
  await assert.rejects(() => CloudflareImageProvider.generateImage({ prompt: "Design", images: [valid, valid, valid, valid, valid] }), /at most 4 reference images/);
  await assert.rejects(() => CloudflareImageProvider.generateImage({ prompt: "Design", images: [valid, invalid] }), /Reference image 2 is not a valid/);
  assert.equal(fetchCount, 0);
});

test("Cloudflare does not reserve a daily request when local multipart preparation fails", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  const originalFormData = global.FormData;
  configure();
  const source = await image(64, 64);
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(200, {});
  };
  global.FormData = class {
    constructor() {
      throw new Error("simulated local preparation failure");
    }
  };
  t.after(() => {
    global.fetch = originalFetch;
    global.FormData = originalFormData;
    restoreEnv(ENV_KEYS, previous);
  });

  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design", images: [source] }),
    error => error.category === "request" && /No generation request was submitted/.test(error.message)
  );
  assert.equal(fetchCount, 0);
  assert.equal(fs.existsSync(usageFile), false);
});

test("Cloudflare daily request limit persists across calls and does not retry quota failures", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure({ CLOUDFLARE_AI_DAILY_REQUEST_LIMIT: "2" });
  const generated = await image(64, 64);
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(200, { success: true, result: { image: generated.buffer.toString("base64") } });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
    try { fs.unlinkSync(usageFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
  });

  await CloudflareImageProvider.generateImage({ prompt: "Design", images: [generated] });
  await CloudflareImageProvider.generateImage({ prompt: "Design once more", images: [generated] });
  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design beyond the cap", images: [generated] }),
    error => error.category === "quota" && error.status === 429
  );
  assert.equal(fetchCount, 2);
});

test("Cloudflare safely distinguishes permission failures without exposing the API token", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  const generated = await image(64, 64);
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(403, { errors: [{ message: `Forbidden token=${TOKEN}` }] });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
    try { fs.unlinkSync(usageFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
  });

  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design", images: [generated] }),
    error => error.status === 403 && error.category === "permission" && !error.message.includes(TOKEN)
  );
  assert.equal(fetchCount, 1);
  const usageLedger = JSON.parse(fs.readFileSync(usageFile, "utf8"));
  assert.equal(usageLedger.date, new Date().toISOString().slice(0, 10));
  assert.equal(usageLedger.requests, 1);
  assert.equal(usageLedger.reservationIds.length, 1);
});

test("Cloudflare releases its reservation when fetch throws before submission", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  const source = await image(64, 64);
  global.fetch = () => { throw new Error("simulated synchronous fetch failure"); };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
    try { fs.unlinkSync(usageFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
  });

  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design", images: [source] }),
    error => error.category === "network" && /No request reached the provider/.test(error.message)
  );
  const ledger = JSON.parse(fs.readFileSync(usageFile, "utf8"));
  assert.equal(ledger.requests, 0);
  assert.deepEqual(ledger.reservationIds, []);
});

test("Cloudflare keeps the reservation when a rejected fetch has an ambiguous outcome", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  const source = await image(64, 64);
  global.fetch = () => Promise.reject(new Error("simulated ambiguous network failure"));
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
    try { fs.unlinkSync(usageFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
  });

  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design", images: [source] }),
    error => error.category === "network" && /outcome is unknown/.test(error.message)
  );
  const ledger = JSON.parse(fs.readFileSync(usageFile, "utf8"));
  assert.equal(ledger.requests, 1);
  assert.equal(ledger.reservationIds.length, 1);
});

test("Cloudflare quota responses stop without retries or provider fallback", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  const source = await image(64, 64);
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(429, { errors: [{ message: "Daily neuron quota exhausted" }] });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });

  await assert.rejects(
    () => CloudflareImageProvider.generateImage({ prompt: "Design", images: [source] }),
    error => error.status === 429 && error.category === "quota" && error.retryable === false
  );
  assert.equal(fetchCount, 1);
});

test("Cloudflare connection check verifies model-catalog access without generating an image", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  let captured;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return mockResponse(200, { success: true, result: [{ id: MODEL }] });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });

  const result = await CloudflareImageProvider.testConnection();
  assert.equal(result.ok, true);
  assert.match(result.message, /No image was generated/);
  assert.match(captured.url, /\/ai\/models\/search\?/);
  assert.equal(captured.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(fs.existsSync(usageFile), false);
});

test("Cloudflare model-catalog authentication failures do not reserve generation quota", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  const originalFetch = global.fetch;
  configure();
  let captured;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return mockResponse(401, { errors: [{ message: "Invalid authentication" }] });
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });

  await assert.rejects(
    () => CloudflareImageProvider.testConnection(),
    error => error.status === 401 && error.category === "auth"
  );
  assert.match(captured.url, /\/ai\/models\/search\?/);
  assert.equal(fs.existsSync(usageFile), false);
});

test("Cloudflare model and credentials stay environment-controlled in admin settings", () => {
  const previous = snapshotEnv(ENV_KEYS);
  configure();
  try {
    const saved = AISettings.saveAiSettings({ provider: "cloudflare", model: "another-model" });
    assert.equal(saved.models.cloudflare, MODEL);
    assert.equal(saved.keys.cloudflare.required, true);
    assert.equal(saved.keys.cloudflare.hasKey, true);
    assert.equal(saved.keys.cloudflare.hint, "");
    assert.doesNotMatch(JSON.stringify(saved), new RegExp(TOKEN));
    assert.throws(
      () => AISettings.saveAiSettings({ provider: "cloudflare", apiKey: TOKEN }),
      /environment-only/
    );
    assert.throws(
      () => AISettings.saveAiSettings({ provider: "cloudflare", clearKey: true }),
      /environment-only/
    );
  } finally {
    restoreEnv(ENV_KEYS, previous);
  }
});

test("selected Cloudflare uses Cloudflare credentials only and never falls back to Gemini", async t => {
  const previous = snapshotEnv(ENV_KEYS);
  configure({ CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_API_TOKEN: "" });
  process.env.GEMINI_API_KEY = "gemini-test-key-that-must-not-be-used";
  AISettings.saveAiSettings({ provider: "cloudflare" });
  let fetchCount = 0;
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCount += 1;
    return mockResponse(200, {});
  };
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(ENV_KEYS, previous);
  });

  assert.equal(AIProviders.selectedProviderId(), "cloudflare");
  assert.equal(AIProviders.resolveProvider({}).describe().provider, "cloudflare");
  await assert.rejects(
    () => AIProviders.generateImage({ prompt: "Design", images: [{ buffer: Buffer.from("reference") }] }),
    error => error.category === "configuration" && /CLOUDFLARE_ACCOUNT_ID/.test(error.message) && !/GEMINI_API_KEY/.test(error.message)
  );
  assert.equal(fetchCount, 0);

  process.env.CLOUDFLARE_ACCOUNT_ID = ACCOUNT_ID;
  await assert.rejects(
    () => CloudflareImageProvider.testConnection(),
    error => error.category === "configuration" && /CLOUDFLARE_API_TOKEN/.test(error.message)
  );
  assert.equal(fetchCount, 0);
});
