const test = require("node:test");
const assert = require("node:assert/strict");

const { GeminiImageProvider } = require("../server/services/ai-provider");

const IMAGE_PART = { inlineData: { data: Buffer.from("fake-png-bytes").toString("base64"), mimeType: "image/png" } };

function response(status, payload, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[String(name).toLowerCase()] ?? null },
    json: async () => payload
  };
}

function withEnv(values, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test("retries a rate-limited request after Retry-After and then returns the image", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return response(429, { error: { status: "RESOURCE_EXHAUSTED", message: "Too many requests. Please retry." } }, { "retry-after": "0" });
    }
    return response(200, { candidates: [{ content: { parts: [IMAGE_PART] } }] });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "3" }, async () => {
      const result = await GeminiImageProvider.generateImage({ prompt: "sofa", images: [] });
      assert.equal(result.provider, "gemini");
      assert.match(result.dataUrl, /^data:image\/png;base64,/);
      assert.equal(calls, 2);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("does not retry an exhausted project quota and reports quota accurately", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return response(429, {
      error: { status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota, please check your plan and billing details." }
    });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "3" }, async () => {
      await assert.rejects(
        () => GeminiImageProvider.generateImage({ prompt: "sofa", images: [] }),
        error => {
          assert.equal(error.category, "quota");
          assert.equal(error.status, 429);
          assert.match(error.message, /quota|billing/i);
          assert.doesNotMatch(error.message, /fake|placeholder/i);
          return true;
        }
      );
      assert.equal(calls, 1);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("treats a zero daily free-tier limit as a quota/billing problem, not a rate limit", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return response(429, {
      error: {
        status: "RESOURCE_EXHAUSTED",
        message: "You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-nano-banana-2.1, description: Generate content requests per day limit exceeded on Free Tier.",
        details: [{
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }]
        }]
      }
    });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "3" }, async () => {
      await assert.rejects(
        () => GeminiImageProvider.generateImage({ prompt: "sofa", images: [] }),
        error => {
          assert.equal(error.category, "quota");
          assert.equal(error.retryable, false);
          assert.match(error.message, /free-tier limit is 0|billing/i);
          assert.doesNotMatch(error.message, /wait a few seconds/i);
          return true;
        }
      );
      assert.equal(calls, 1, "quota errors must not be retried");
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("classifies a per-minute rate limit as retryable and stops after max attempts", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return response(429, {
      error: {
        status: "RESOURCE_EXHAUSTED",
        message: "Quota exceeded for quota metric 'Generate requests per minute' and limit 'Generate requests per minute per user'.",
        details: [{ retryDelay: "0s" }]
      }
    });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "2" }, async () => {
      await assert.rejects(
        () => GeminiImageProvider.generateImage({ prompt: "bed", images: [] }),
        error => error.category === "rate" && error.status === 429
      );
      assert.equal(calls, 2);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("retries an overloaded model and succeeds", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return response(503, { error: { status: "UNAVAILABLE", message: "Model is overloaded." } });
    return response(200, { candidates: [{ content: { parts: [IMAGE_PART] } }] });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "3" }, async () => {
      const result = await GeminiImageProvider.generateImage({ prompt: "table", images: [] });
      assert.match(result.dataUrl, /^data:image\/png/);
      assert.equal(calls, 2);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("never fabricates an image when the provider returns only text", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => response(200, {
    candidates: [{ content: { parts: [{ text: "I cannot create that image." }] } }]
  });
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_ATTEMPTS: "1" }, async () => {
      await assert.rejects(
        () => GeminiImageProvider.generateImage({ prompt: "chair", images: [] }),
        error => error.category === "no_image" && /without an image/i.test(error.message)
      );
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("de-duplicates identical simultaneous requests into one provider call", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 25));
    return response(200, { candidates: [{ content: { parts: [IMAGE_PART] } }] });
  };
  try {
    await withEnv({ GEMINI_API_KEY: "test-key", GEMINI_MAX_CONCURRENCY: "3" }, async () => {
      const [first, second] = await Promise.all([
        GeminiImageProvider.generateImage({ prompt: "same input", images: [], aspectRatio: "1:1" }),
        GeminiImageProvider.generateImage({ prompt: "same input", images: [], aspectRatio: "1:1" })
      ]);
      assert.equal(calls, 1);
      assert.equal(first.dataUrl, second.dataUrl);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("usage tracking records requests, generation and failures without secrets", async () => {
  const snapshot = GeminiImageProvider.usage();
  assert.ok(snapshot.requests >= 1);
  assert.ok(snapshot.generated >= 1);
  assert.ok(snapshot.failed >= 1);
  assert.ok(Array.isArray(Object.keys(snapshot.models)));
  assert.doesNotMatch(JSON.stringify(snapshot), /test-key/);
});
