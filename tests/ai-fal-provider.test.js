const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.AI_SETTINGS_DISABLE_FILE = "1";

const AISettings = require("../server/services/ai-settings");
const AIProviders = require("../server/services/ai-image");
const { FalImageProvider } = require("../server/services/providers/fal");

function response(payload, status = 200, headers = { "content-type": "application/json" }) {
  return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status, headers });
}

function imageFetchStub({ onSubmit, onStatus, onResult, onCancel, onOutput } = {}) {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = String(init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (url.hostname === "api.fal.ai") {
      return response({
        status: "complete",
        currency: "USD",
        pricing: "account",
        confidence: "exact",
        estimated_at: "2026-12-15T00:00:00Z",
        items: [{ status: "complete", confidence: "exact", cost_total: "0.025" }]
      });
    }
    if (url.hostname === "queue.fal.run" && method === "POST") return onSubmit(url, init);
    if (url.hostname === "queue.fal.run" && url.pathname.endsWith("/status")) return onStatus(url, init);
    if (url.hostname === "queue.fal.run" && url.pathname.endsWith("/cancel")) return onCancel(url, { ...init, method });
    if (url.hostname === "queue.fal.run" && /\/requests\/[^/]+$/.test(url.pathname)) return onResult(url, init);
    if (url.hostname === "v3b.fal.media") return onOutput(url, init);
    return response({ error: `Unexpected test URL: ${url.href}` }, 404);
  };
}

test("fal sends private room and product references through its durable image-edit queue", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousModel = process.env.FAL_IMAGE_MODEL;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  process.env.FAL_IMAGE_MODEL = "fal-ai/nano-banana-2/edit";
  const jpeg = Buffer.from([255, 216, 255, 224, 0, 0, 0]);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  let submitCount = 0;
  let submittedBody;
  let submittedHeaders;
  let providerJob;
  global.fetch = imageFetchStub({
    onSubmit: (_url, init) => {
      submitCount += 1;
      submittedBody = JSON.parse(init.body);
      submittedHeaders = init.headers;
      return response({ request_id: "fal-request-1", queue_position: 2 }, 200);
    },
    onStatus: () => response({ status: "COMPLETED" }),
    onResult: () => response({ images: [{ url: "https://v3b.fal.media/output.png" }], description: "Generated room" }),
    onCancel: () => response({}),
    onOutput: (_url, init) => {
      assert.equal(init.headers.Authorization, "Key test-fal-secret");
      return new Response(png, { headers: { "content-type": "image/png" } });
    }
  });

  try {
    const generated = await FalImageProvider.generateImage({
      prompt: "Place the selected HFD sofa into the room.",
      images: [
        { buffer: jpeg, mimeType: "image/jpeg" },
        { buffer: png, mimeType: "image/png" }
      ],
      aspectRatio: "auto",
      imageSize: "1K",
      onProviderJob: async value => { providerJob = value; }
    });

    assert.equal(submitCount, 1);
    assert.equal(submittedBody.prompt, "Place the selected HFD sofa into the room.");
    assert.equal(submittedBody.image_urls.length, 2);
    assert.match(submittedBody.image_urls[0], /^data:image\/jpeg;base64,/);
    assert.match(submittedBody.image_urls[1], /^data:image\/png;base64,/);
    assert.equal(submittedBody.aspect_ratio, "auto");
    assert.equal(submittedBody.resolution, "1K");
    assert.equal(submittedBody.num_images, 1);
    assert.equal(submittedHeaders["X-Fal-No-Retry"], "1");
    assert.equal(submittedHeaders["X-Fal-Store-IO"], "0");
    const lifecycle = JSON.parse(submittedHeaders["X-Fal-Object-Lifecycle-Preference"]);
    assert.equal(lifecycle.expiration_duration_seconds, 3600);
    assert.equal(lifecycle.initial_acl.default, "forbid");
    assert.equal(providerJob.jobId, "fal-request-1");
    assert.equal(providerJob.pricing.amount, 0.025);
    assert.equal(generated.provider, "fal");
    assert.equal(generated.model, "fal-ai/nano-banana-2/edit");
    assert.equal(generated.mimeType, "image/png");
    assert.match(generated.dataUrl, /^data:image\/png;base64,/);
    assert.equal(generated.meta.pricing.amount, 0.025);
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
    if (previousModel === undefined) delete process.env.FAL_IMAGE_MODEL; else process.env.FAL_IMAGE_MODEL = previousModel;
  }
});

test("fal pricing lookup does not block image generation and is saved asynchronously", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  let resolvePricing;
  const pricingSaved = new Promise(resolve => { resolvePricing = resolve; });
  const baseFetch = imageFetchStub({
    onSubmit: () => response({ request_id: "fal-pricing-delay" }),
    onStatus: () => response({ status: "COMPLETED" }),
    onResult: () => response({ images: [{ url: "https://v3b.fal.media/output.png" }] }),
    onCancel: () => response({}),
    onOutput: () => new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { "content-type": "image/png" } })
  });
  global.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "api.fal.ai") {
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
    return baseFetch(input, init);
  };
  try {
    const startedAt = Date.now();
    const result = await FalImageProvider.generateImage({
      prompt: "Preserve the room and selected furniture.",
      images: [{ buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" }],
      onPricing: resolvePricing
    });
    const generationMs = Date.now() - startedAt;
    assert.ok(generationMs < 1000, `generation waited ${generationMs}ms for pricing`);
    const pricing = await Promise.race([
      pricingSaved,
      new Promise((_, reject) => setTimeout(() => reject(new Error("async pricing callback did not run")), 2500))
    ]);
    assert.equal(pricing.amount, 0.025);
    assert.equal(result.provider, "fal");
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
  }
});

test("fal cancellation cancels the existing queue request without resubmitting", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  let submitCount = 0;
  let cancelCount = 0;
  let cancelMethod = "";
  global.fetch = imageFetchStub({
    onSubmit: () => {
      submitCount += 1;
      return response({ request_id: "fal-request-cancel" });
    },
    onStatus: () => response({ status: "IN_PROGRESS" }),
    onCancel: (_url, init) => {
      cancelCount += 1;
      cancelMethod = init.method;
      return response({});
    },
    onResult: () => response({}),
    onOutput: () => response("unexpected", 500)
  });

  try {
    await assert.rejects(
      () => FalImageProvider.generateImage({
        prompt: "Edit this room.",
        images: [
          { buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" },
          { buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" }
        ],
        onProgress: async () => false
      }),
      error => error.category === "cancelled" && error.providerCancellationConfirmed === true
    );
    assert.equal(submitCount, 1);
    assert.equal(cancelCount, 1);
    assert.equal(cancelMethod, "PUT");
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
  }
});

test("fal provider resumes an accepted request without submitting another paid request", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  let submitCount = 0;
  global.fetch = imageFetchStub({
    onSubmit: () => { submitCount += 1; return response({ request_id: "unexpected" }); },
    onStatus: () => response({ status: "COMPLETED" }),
    onResult: () => response({ images: [{ url: "https://v3b.fal.media/output.png" }] }),
    onOutput: () => new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { "content-type": "image/png" } })
  });

  try {
    const resumed = await FalImageProvider.resumeImageGeneration({
      jobId: "already-accepted",
      modelOverride: "fal-ai/nano-banana-2/edit"
    });
    assert.equal(submitCount, 0);
    assert.equal(resumed.meta.jobId, "already-accepted");
    assert.equal(resumed.provider, "fal");
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
  }
});

test("fal submit errors are not automatically retried", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  let submitCount = 0;
  global.fetch = imageFetchStub({
    onSubmit: () => {
      submitCount += 1;
      return response({ error: "temporary" }, 503);
    },
    onStatus: () => response({ status: "COMPLETED" }),
    onResult: () => response({}),
    onOutput: () => response("unexpected", 500)
  });

  try {
    await assert.rejects(
      () => FalImageProvider.generateImage({
        prompt: "Edit this room.",
        images: [
          { buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" },
          { buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" }
        ]
      }),
      error => error.status === 503
    );
    assert.equal(submitCount, 1);
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
  }
});

test("fal maps safe provider error categories without exposing raw response details", async () => {
  const previousKey = process.env.FAL_KEY;
  const previousFetch = global.fetch;
  process.env.FAL_KEY = "test-fal-secret";
  const cases = [
    {
      status: 403,
      payload: { detail: "User is locked. Reason: Exhausted balance. Top up at provider-only-marker." },
      category: "billing",
      message: /balance is exhausted/i
    },
    {
      status: 403,
      payload: { detail: "The API key does not have permission to access this model." },
      category: "permission",
      message: /denied permission/i
    },
    {
      status: 401,
      payload: { detail: "Invalid API key." },
      category: "auth",
      message: /invalid or inactive/i
    },
    {
      status: 403,
      payload: { detail: "The API key is invalid or inactive." },
      category: "auth",
      message: /invalid or inactive/i
    },
    {
      status: 404,
      payload: { detail: "Model endpoint not found." },
      category: "model",
      message: /could not find or serve/i
    }
  ];

  try {
    for (const item of cases) {
      global.fetch = imageFetchStub({
        onSubmit: () => response(item.payload, item.status)
      });
      await assert.rejects(
        () => FalImageProvider.generateImage({
          prompt: "Edit the room.",
          images: [{ buffer: Buffer.from([255, 216, 255]), mimeType: "image/jpeg" }]
        }),
        error => {
          assert.equal(error.status, item.status);
          assert.equal(error.category, item.category);
          assert.match(error.message, item.message);
          assert.doesNotMatch(error.message, /provider-only-marker|test-fal-secret|User is locked/i);
          return true;
        }
      );
    }
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
  }
});

test("fal credentials remain server-environment-only and are never returned by settings APIs", () => {
  const previousKey = process.env.FAL_KEY;
  const previousModel = process.env.FAL_IMAGE_MODEL;
  process.env.FAL_KEY = "test-fal-secret-do-not-return";
  process.env.FAL_IMAGE_MODEL = "fal-ai/nano-banana-2/edit";
  try {
    const settings = AISettings.getAiSettings();
    const publicSettings = AISettings.getPublicAiSettings();
    assert.equal(settings.keys.fal, "test-fal-secret-do-not-return");
    assert.equal(settings.models.fal, "fal-ai/nano-banana-2/edit");
    assert.equal(publicSettings.keys.fal.hasKey, true);
    assert.equal(publicSettings.keys.fal.hint, "");
    assert.doesNotMatch(JSON.stringify(publicSettings), /test-fal-secret-do-not-return/);
    assert.throws(
      () => AISettings.saveAiSettings({ provider: "fal", apiKey: "test-fal-secret-do-not-return" }),
      /FAL_KEY is server-only/
    );
    assert.equal(AIProviders.resolveProvider({ providerOverride: "fal" }).describe().provider, "fal");
    assert.equal(AIProviders.resolveProvider({ providerOverride: "auto", images: [] }).describe().provider, "pollinations");
  } finally {
    if (previousKey === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previousKey;
    if (previousModel === undefined) delete process.env.FAL_IMAGE_MODEL; else process.env.FAL_IMAGE_MODEL = previousModel;
  }
});

test("fal job recovery migration resumes existing provider requests without new tables", () => {
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612160001_fal_provider_job_recovery.sql"), "utf8");
  assert.match(migration, /create or replace function public\.claim_ai_generation_job/);
  assert.match(migration, /provider in \('stablehorde','fal'\) and provider_job_id is not null/);
  assert.doesNotMatch(migration, /create table/i);
});
