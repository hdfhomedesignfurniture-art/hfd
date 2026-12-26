const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { StableHordeImageProvider } = require("../server/services/providers/stablehorde");
const { MeltFlexImageProvider } = require("../server/services/providers/meltflex");

test("single-reference providers reject requests that would drop later images", async () => {
  const images = [
    { buffer: Buffer.from([1]), mimeType: "image/jpeg" },
    { buffer: Buffer.from([2]), mimeType: "image/jpeg" }
  ];
  await assert.rejects(
    StableHordeImageProvider.generateImage({ prompt: "Keep the room", images }),
    error => error.status === 422 && /one visual reference image/i.test(error.message)
  );
  await assert.rejects(
    MeltFlexImageProvider.generateImage({ prompt: "Keep the room", images }),
    error => error.status === 422 && /one room photo/i.test(error.message)
  );
});

test("AI generation jobs enforce user ownership and atomic worker claims", () => {
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612150001_ai_generation_jobs.sql"), "utf8");
  const leaseMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612160002_prevent_duplicate_ai_job_claims.sql"), "utf8");
  const traceMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612170001_ai_generation_job_trace_metadata.sql"), "utf8");
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  assert.match(migration, /alter table public\.ai_generation_jobs enable row level security/i);
  assert.match(migration, /using \(user_id = auth\.uid\(\)\)/i);
  assert.match(migration, /grant select on public\.ai_generation_jobs to authenticated/i);
  assert.match(migration, /grant all on public\.ai_generation_jobs to service_role/i);
  assert.match(migration, /limit 1\s+for update skip locked/i);
  assert.match(leaseMigration, /status = 'queued'\s+and \(worker_id is null or lease_expires_at < now\(\)\)/i);
  assert.match(migration, /unique \(user_id, idempotency_key\)/i);
  assert.match(traceMigration, /add column if not exists session_id uuid/i);
  assert.match(traceMigration, /add column if not exists request_id uuid/i);
  assert.match(traceMigration, /add column if not exists source_page text/i);
  assert.match(traceMigration, /add column if not exists retry_of uuid/i);
  for (const status of [
    "queued", "analyzing", "searching_products", "preparing_prompt",
    "generating_image", "processing_image", "saving_result",
    "completed", "failed", "cancelled"
  ]) {
    assert.match(migration, new RegExp(`'${status}'`));
    assert.match(client, new RegExp(`\\b${status}\\b`));
  }
});

test("AI Studio progress identifies the provider, model and safe API key hint in use", () => {
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const helper = client.match(/function providerModelLabel\(job\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const keyHelper = client.match(/function apiKeyLabel\(job\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.ok(helper, "providerModelLabel helper is missing");
  assert.ok(keyHelper, "apiKeyLabel helper is missing");
  const label = new Function(`${helper}; return providerModelLabel;`)();
  const keyLabel = new Function(`${keyHelper}; return apiKeyLabel;`)();
  assert.equal(label({ provider: "stablehorde", model: "AbsoluteReality" }), "AI provider: stablehorde · Model: AbsoluteReality");
  assert.equal(label({ provider: "gemini" }), "AI provider: gemini");
  assert.equal(label({}), "");
  assert.equal(keyLabel({ apiKeyHint: "••••1234", apiKeySource: "env" }), "API key: ••••1234 (env)");
  assert.equal(keyLabel({ apiKeyHint: "anonymous", apiKeySource: "anonymous" }), "API key: anonymous (anonymous)");
  assert.equal(keyLabel({ apiKeyHint: "none", apiKeySource: "none" }), "API key: none");
});

test("AI Studio generation is gated by a trusted Generate click and idempotent submission", () => {
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "../server/app.js"), "utf8");
  const submitStart = client.indexOf("async function submitGeneration(event)");
  const submitEnd = client.indexOf("\n  function ", submitStart + 1);
  const submit = client.slice(submitStart, submitEnd);
  const uploadHandler = client.match(/sourceInput\?\.addEventListener\("change", \(\) => \{[\s\S]*?\n    \}\);/)?.[0] || "";
  const missingView = client.match(/function generateMissingView\(mode\) \{[\s\S]*?\n  \}/)?.[0] || "";
  const initStart = client.indexOf("async function init()");
  const initEnd = client.indexOf("\n  if (document.readyState", initStart);
  const init = client.slice(initStart, initEnd);
  assert.match(submit, /!event\?\.isTrusted \|\| event\.currentTarget\?\.id !== "studio-generate"/);
  assert.match(submit, /if \(state\.busy\) return/);
  assert.match(submit, /busy\("Queuing your room design/);
  assert.match(client, /"Idempotency-Key": state\.pendingJobKey/);
  assert.match(client, /"Idempotency-Key": state\.pendingRetryKey/);
  assert.match(client, /pendingRetryIdempotencyKey\(jobId, state\.pendingRetryKey\)/);
  assert.match(client, /JSON\.stringify\(\{ jobId, key \}\)/);
  assert.match(client, /parsed\?\.jobId === jobId/);
  assert.match(uploadHandler, /setSourceFile\(file\)/);
  assert.doesNotMatch(uploadHandler, /generateForView|startStudioJob/);
  assert.match(missingView, /Click Generate to submit a new request/);
  assert.doesNotMatch(missingView, /generateForView|startStudioJob/);
  assert.match(client, /\$\("#studio-generate"\)\?\.addEventListener\("click", submitGeneration\)/);
  assert.match(client, /externalProcessingConsent"\s*,\s*\$\("#studio-external-processing-consent"\)\?\.checked/);
  assert.match(client, /externalProcessingPurpose"\s*,\s*"ai-image-generation"/);
  assert.match(client, /clearGenerationConsent\(\)/);
  assert.match(client, /externalProcessingPurpose: "ai-image-generation"/);
  assert.match(app, /fields\.externalProcessingConsent !== "true" \|\| fields\.externalProcessingPurpose !== "ai-image-generation"/);
  assert.match(app, /body\?\.externalProcessingConsent !== true \|\| body\?\.externalProcessingPurpose !== "ai-image-generation"/);
  assert.match(app, /appendField\("externalProcessingConsent"/);
  assert.match(app, /externalProcessingConsent,\s*parentCreationId,/);
  assert.match(client, /\["GET", "HEAD"\]\.includes\(method\) && response\.status === 401/);
  assert.equal((client.match(/await startStudioJob\(form\)/g) || []).length, 1);
  assert.equal((client.match(/retryStudioJob\(state\.pendingRetryJobId\)/g) || []).length, 1);
  assert.match(init, /await restoreActiveStudioJob\(\)/);
  assert.doesNotMatch(init, /startStudioJob|generateForView|retryStudioJob/);
  const refinement = client.match(/async function refineResult\(\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.match(refinement, /Refinement:/);
  assert.doesNotMatch(refinement, /generateForView|startStudioJob|retryStudioJob/);
});

test("Stable Horde retries a rate-limited status read without submitting another generation", async () => {
  const names = [
    "STABLEHORDE_BASE_URL",
    "STABLEHORDE_POLL_INTERVAL_MS",
    "STABLEHORDE_API_KEY",
    "AI_SETTINGS_FILE"
  ];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const originalFetch = global.fetch;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  let submissions = 0;
  let checks = 0;

  process.env.STABLEHORDE_BASE_URL = "https://stablehorde.test/api/v2";
  process.env.STABLEHORDE_POLL_INTERVAL_MS = "50";
  process.env.STABLEHORDE_API_KEY = "0000000000";
  delete process.env.AI_SETTINGS_FILE;
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : String(input?.url || input);
    if (url.endsWith("/generate/async")) {
      submissions += 1;
      return new Response(JSON.stringify({ id: "queued-job" }), { status: 202 });
    }
    if (url.endsWith("/generate/check/queued-job")) {
      checks += 1;
      if (checks === 1) return new Response("{}", { status: 429, headers: { "Retry-After": "0" } });
      return new Response(JSON.stringify({ done: true, processing: 1 }), { status: 200 });
    }
    if (url.endsWith("/generate/status/queued-job")) {
      return new Response(JSON.stringify({ generations: [{ img: "https://images.test/result.jpg" }] }), { status: 200 });
    }
    if (url === "https://images.test/result.jpg") {
      return new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const result = await StableHordeImageProvider.generateImage({
      prompt: "A calm living room",
      maxWaitMs: 0,
      modelOverride: "test-model"
    });
    assert.equal(result.provider, "stablehorde");
    assert.equal(result.model, "test-model");
    assert.equal(submissions, 1);
    assert.equal(checks, 2);
  } finally {
    global.fetch = originalFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});
