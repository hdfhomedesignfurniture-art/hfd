const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const usageFile = path.join(os.tmpdir(), `hfd-ai-usage-${process.pid}-${Date.now()}.log`);
process.env.AI_USAGE_LOG_FILE = usageFile;
process.env.AI_SETTINGS_DISABLE_FILE = "1";

const { createServer } = require("../server/app");
const { HFDChatProvider, normalizeStructured, parseJsonObject } = require("../server/services/chat-provider");
const AIUsage = require("../server/services/ai-usage");

function withEnv(values, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...headers }
  });
}

test.after(() => {
  try { fs.unlinkSync(usageFile); } catch { /* already gone */ }
});

/* ------------------------------------------------------------------ */
/* Gemini free-tier chat + structured output                           */
/* ------------------------------------------------------------------ */
test("free Gemini chat returns a normalised structured response and sends the key in a header", async () => {
  const originalFetch = global.fetch;
  let captured = null;
  global.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse(200, {
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              reply: "The Aria bed is EGP 34,700.",
              intent: "product_discovery",
              quickReplies: ["Show bedroom ideas"],
              links: [
                { label: "Shop", href: "shop.html" },
                { label: "Bad external link", href: "https://example.com" }
              ]
            })
          }]
        },
        finishReason: "STOP"
      }]
    });
  };
  try {
    await withEnv({
      GEMINI_API_KEY: "test-gemini-key-1234567890",
      OPENAI_API_KEY: undefined,
      AI_CHAT_PROVIDER: "auto",
      SUPABASE_URL: undefined,
      SUPABASE_SECRET_KEY: undefined
    }, async () => {
      const result = await HFDChatProvider.reply({
        messages: [{ role: "user", content: "Recommend a bed" }],
        siteRoot: null
      });
      assert.equal(result.provider, "gemini");
      assert.equal(result.freeTier, true);
      assert.match(result.model, /gemini-/);
      assert.equal(result.reply, "The Aria bed is EGP 34,700.");
      assert.equal(result.structured.intent, "product_discovery");
      assert.deepEqual(result.structured.quickReplies, ["Show bedroom ideas"]);
      assert.deepEqual(result.structured.links, [{ label: "Shop", href: "shop.html" }]);
      assert.match(captured.url, /\/models\/.+:generateContent$/);
      assert.equal(captured.init.headers["x-goog-api-key"], "test-gemini-key-1234567890");
      assert.equal("Authorization" in captured.init.headers, false);
      const body = JSON.parse(captured.init.body);
      assert.equal(body.generationConfig.responseMimeType, "application/json");
      assert.ok(body.generationConfig.responseSchema);
      assert.equal(body.contents[0].role, "user");
      assert.doesNotMatch(captured.url, /test-gemini-key/);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("Gemini quota failures are reported as a clear non-retryable quota error", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => jsonResponse(429, {
    error: {
      code: 429,
      message: "Quota exceeded for gemini-3.5-flash-lite. limit: 0, free tier.",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "17s" }]
    }
  }, { "Retry-After": "17" });
  try {
    await withEnv({
      GEMINI_API_KEY: "test-gemini-key-1234567890",
      OPENAI_API_KEY: undefined,
      AI_CHAT_PROVIDER: "gemini",
      SUPABASE_URL: undefined,
      SUPABASE_SECRET_KEY: undefined
    }, async () => {
      await assert.rejects(
        () => HFDChatProvider.reply({ messages: [{ role: "user", content: "Hello" }], siteRoot: null }),
        error => error.status === 429
          && error.category === "quota"
          && error.retryable === false
          && /free-tier quota/i.test(error.message)
      );
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("malformed structured output becomes a safe plain reply and external links are rejected", () => {
  assert.equal(parseJsonObject("not json"), null);
  const parsed = parseJsonObject('```json\n{"reply":"Hi","links":[{"label":"x","href":"https://evil.test"}]}\n```');
  const result = normalizeStructured(parsed, "fallback");
  assert.equal(result.reply, "Hi");
  assert.deepEqual(result.structured.links, []);
  assert.equal(result.structured.intent, "general");

  const plain = normalizeStructured(null, "Plain text answer");
  assert.equal(plain.reply, "Plain text answer");
  assert.deepEqual(plain.structured.quickReplies, []);
});

test("chat health description never exposes a key and prefers Gemini free tier", async () => {
  await withEnv({
    GEMINI_API_KEY: "test-gemini-key-1234567890",
    OPENAI_API_KEY: "sk-test-openai-key",
    AI_CHAT_PROVIDER: "auto"
  }, async () => {
    const described = HFDChatProvider.describe();
    assert.equal(described.provider, "gemini");
    assert.equal(described.configured, true);
    assert.equal(described.freeTier, true);
    assert.equal(described.geminiKeyConfigured, true);
    assert.doesNotMatch(JSON.stringify(described), /test-gemini-key|sk-test-openai/);
  });
});

/* ------------------------------------------------------------------ */
/* Persistent, privacy-conscious usage log                             */
/* ------------------------------------------------------------------ */
test("usage log records metadata only and summarises outcomes", () => {
  try { fs.unlinkSync(usageFile); } catch { /* first run */ }
  AIUsage.record({
    surface: "room-designer",
    provider: "stablehorde",
    model: "AbsoluteReality",
    outcome: "success",
    durationMs: 1234,
    userId: "user-secret-id",
    prompt: "private customer prompt",
    image: "data:image/png;base64,secret"
  });
  AIUsage.record({
    surface: "chat",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    outcome: "error",
    category: "rate",
    status: 429,
    durationMs: 90,
    userId: "user-secret-id"
  });
  const summary = AIUsage.summary();
  assert.equal(summary.total, 2);
  assert.equal(summary.success, 1);
  assert.equal(summary.errors, 1);
  assert.equal(summary.byProvider.stablehorde, 1);
  assert.equal(summary.byProvider.gemini, 1);
  assert.equal(summary.bySurface.chat, 1);
  assert.equal(summary.byCategory.rate, 1);
  const stored = fs.readFileSync(usageFile, "utf8");
  assert.doesNotMatch(stored, /private customer prompt|data:image|user-secret-id|test-gemini-key/);
  assert.match(stored, /"userRef":"[a-f0-9]{12}"/);
});

/* ------------------------------------------------------------------ */
/* Experimental provider-status dashboard + health endpoint            */
/* ------------------------------------------------------------------ */
test("admin page ships the experimental provider-status dashboard", () => {
  const html = fs.readFileSync(path.join(__dirname, "../admin.html"), "utf8");
  ["ai-provider-dashboard", "ai-dashboard-routing", "ai-dashboard-providers", "ai-dashboard-recent", "ai-status-refresh"]
    .forEach(id => assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`));
  assert.match(html, /Experimental/);
  const source = fs.readFileSync(path.join(__dirname, "../assets/js/admin.js"), "utf8");
  assert.match(source, /function renderAiDashboard\(/);
  assert.match(source, /ai-dashboard-recent/);
});

test("public health reports chat provider status without secrets", async () => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(typeof body.aiChatConfigured, "boolean");
    assert.equal(typeof body.aiChat, "object");
    assert.equal("apiKey" in body, false);
    assert.doesNotMatch(JSON.stringify(body), /test-gemini-key|sk-test-openai/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
