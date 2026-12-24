const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("../server/app");
const { createCanvas } = require("@napi-rs/canvas");
let server, base, previousRequestLimit;
test.before(async () => {
  previousRequestLimit = process.env.AI_REQUESTS_PER_15_MIN;
  process.env.AI_REQUESTS_PER_15_MIN = "100";
  server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (previousRequestLimit === undefined) delete process.env.AI_REQUESTS_PER_15_MIN;
  else process.env.AI_REQUESTS_PER_15_MIN = previousRequestLimit;
});
test("AI Studio page is served with the shared studio client", async () => { const response = await fetch(`${base}/ai.html`); assert.equal(response.status, 200); const html = await response.text(); assert.match(html, /HFD AI ROOM DESIGNER/); assert.match(html, /AI Room Designer/); assert.match(html, /assets\/js\/ai-designer\.js/); assert.match(html, /assets\/css\/ai-designer\.css/); });
test("AI Studio page embeds the customer-provided MeltFlex widget alongside the room designer", async () => {
  const html = await (await fetch(`${base}/ai.html`)).text();
  assert.match(html, /id="meltflex-visualizer"/);
  assert.match(html, /src="https:\/\/widget\.meltflexai\.com\/n7bZi-moBoYVQOsRM5pZoCXI"/);
  assert.match(html, /title="AI Furniture Visualizer by MeltFlex"/);
  assert.match(html, /allow="clipboard-write"/);
});
test("health endpoint reports configuration without exposing secrets", async () => { const response = await fetch(`${base}/api/health`); assert.equal(response.status, 200); const body = await response.json(); assert.equal(body.ok, true); assert.equal(typeof body.aiConfigured, "boolean"); assert.equal("apiKey" in body, false); });
test("generation endpoint rejects missing image", async () => { const form = new FormData(); form.append("prompt", "Make this room modern"); const response = await fetch(`${base}/api/designs/generate`, { method: "POST", body: form }); assert.equal(response.status, 400); const body = await response.json(); assert.match(body.error, /image/i); });
test("AI Room Designer page contains the room-design workflow controls only", async () => {
  const html = await (await fetch(`${base}/ai.html`)).text();
  [
    "studio-workspace", "studio-source-zone", "studio-source-file",
    "studio-product-picker", "studio-product-category", "studio-product-subcategory", "studio-product-search", "studio-selected-products", "studio-room-type", "studio-style",
    "studio-palette", "studio-room-width", "studio-room-length", "studio-room-height",
    "studio-dimension-unit",
    "studio-view-mode", "studio-prompt", "studio-generate",
    "studio-external-processing-consent",
    "studio-refine", "studio-download", "studio-download-pdf",
    "studio-products-used", "studio-history", "studio-history-grid"
  ].forEach(id => assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`));
  // Feet unit, manual door/window inputs, and layout notes must be completely removed.
  assert.doesNotMatch(html, /value=["']ft["']|>Feet\s*\(ft\)</i);
  assert.match(html, /value=["']m["']>Meters \(m\)</);
  assert.match(html, /value=["']cm["']>Centimeters \(cm\)</);
  [
    "studio-door-wall", "studio-door-position", "studio-door-width",
    "studio-window-wall", "studio-window-position", "studio-window-width",
    "studio-layout-notes"
  ].forEach(id => assert.doesNotMatch(html, new RegExp(`id=["']${id}["']`), `removed field #${id} still present`));
  assert.doesNotMatch(html, /data-setting-group=["']openings["']/);
  assert.doesNotMatch(html, /Layout\s*\/\s*placement notes/i);
  // Room-only scope: unrelated tool workflows must not be present on the AI Room Designer page.
  ["product-photography", "reference-transformation", "product-360", "background-editor"]
    .forEach(tool => assert.doesNotMatch(html, new RegExp(`data-tool="${tool}"`), `unexpected tool ${tool}`));
  assert.match(html, /id="studio-view-mode"/);
  assert.match(html, /the list stays open for multiple selections/i);
  assert.match(html, /Their catalogue images guide generation/i);
  assert.match(html, /AI cannot guarantee exact product reproduction or placement/i);
  assert.match(html, /external AI image-generation provider/i);
  assert.doesNotMatch(html, /processed securely on the HFD server/i);
  assert.match(html, /id="studio-product-category"/);
  assert.doesNotMatch(html, /<input[^>]+id="studio-source-file"[^>]*multiple/i);
  assert.doesNotMatch(html, /automatically detects doors and windows/i);
  assert.doesNotMatch(html, /detected doors and windows/i);
  assert.doesNotMatch(html, /detected doors\/windows/i);
});
test("room designer client reports server connection failures clearly", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  assert.match(client, /The HFD server is not reachable\. Your request can be safely retried\./);
  assert.doesNotMatch(client, /Analyzing floor plan doors\/windows/i);
  assert.doesNotMatch(client, /Detected \$\{doorsCount\} door\(s\)/);
});
test("product search results use compact bounded rows with catalogue details and selection state", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const stylesheet = fs.readFileSync(path.join(__dirname, "../assets/css/ai-designer.css"), "utf8");
  assert.match(client, /class="studio-product-hit/);
  assert.match(client, /product\.description/);
  assert.match(client, /product\.subcategory/);
  assert.match(client, /colorSummary/);
  assert.match(client, /aria-pressed="\$\{selected \? "true" : "false"\}"/);
  assert.match(client, /state\.productPickerOpen = true/);
  assert.match(client, /const shouldShow = Boolean\(query \|\| category \|\| subcategory \|\| state\.productPickerOpen\)/);
  assert.match(client, /product\.subcategory === subcategory/);
  assert.match(client, /if \(!state\.productPickerOpen\) return;[\s\S]*state\.productPickerOpen = false/);
  assert.match(client, /addProduct\(btn\.dataset\.productId\);/);
  assert.doesNotMatch(client, /addProduct\([^\n]*\);\s*renderProductResults\(\);\s*\$\("#studio-product-results"\)\.hidden = true/);
  assert.match(stylesheet, /\.studio-product-hit\{[^}]*display:grid/);
  assert.match(stylesheet, /\.studio-product-hit-image\{[^}]*width:96px;height:86px/);
  assert.match(stylesheet, /\.studio-product-hit-image img\{[^}]*object-fit:contain/);
  assert.match(stylesheet, /@media\(max-width:640px\)\{.*?\.studio-product-hit-image\{width:70px;height:70px\}/s);
  assert.doesNotMatch(stylesheet, /\.studio-product-option/);
});
test("document renderer converts PDF and DXF uploads without manual export", async () => {
  const { buildPresentationPdf } = require("../server/services/pdf-presentation");
  const { processDocument } = require("../server/services/document-renderer");
  const pdf = await buildPresentationPdf({ title: "Test drawing", prompt: "Living room floor plan" });
  const pdfResult = await processDocument(pdf, "application/pdf", "floor-plan.pdf");
  assert.equal(pdfResult.format, "PDF");
  assert.ok(pdfResult.pageCount >= 1);
  assert.equal(pdfResult.buffer?.subarray(0, 2).toString("hex"), "ffd8");
  const dxf = "0\r\nSECTION\r\n2\r\nHEADER\r\n9\r\n$INSUNITS\r\n70\r\n4\r\n0\r\nENDSEC\r\n0\r\nSECTION\r\n2\r\nENTITIES\r\n0\r\nLINE\r\n8\r\nWALLS\r\n10\r\n0\r\n20\r\n0\r\n11\r\n5000\r\n21\r\n0\r\n0\r\nTEXT\r\n8\r\nANNOTATIONS\r\n10\r\n1000\r\n20\r\n1000\r\n40\r\n300\r\n1\r\n5.000 m\r\n0\r\nENDSEC\r\n0\r\nEOF\r\n";
  const dxfResult = await processDocument(Buffer.from(dxf), "application/dxf", "floor-plan.dxf");
  assert.equal(dxfResult.format, "DXF");
  assert.deepEqual(dxfResult.layers.sort(), ["ANNOTATIONS", "WALLS"]);
  assert.match(dxfResult.text, /5\.000 m/);
  assert.equal(dxfResult.buffer?.subarray(0, 2).toString("hex"), "ffd8");
});
test("static storefront homepage remains available", async () => { const response = await fetch(`${base}/index.html`); assert.equal(response.status, 200); assert.match(await response.text(), /HFD Home Furniture Designs/); });
test("server implementation files and environment secrets are not exposed as static assets", async () => {
  const response = await fetch(`${base}/server/app.js`);
  assert.equal(response.status, 404);
});
test("legacy image generation stops before the provider when external-generation consent is missing", async () => {
  const previousProvider = process.env.AI_IMAGE_PROVIDER;
  const originalFetch = global.fetch;
  process.env.AI_IMAGE_PROVIDER = "stablehorde";
  let providerCalled = false;
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input instanceof Request ? input.url : String(input?.url || input));
    if (url.startsWith("https://stablehorde.net/")) providerCalled = true;
    return originalFetch(input, init);
  };
  try {
    const form = new FormData();
    const png = createCanvas(2, 2).toBuffer("image/png");
    form.append("image", new Blob([png], { type: "image/png" }), "room.png");
    form.append("prompt", "Create a modern living room");
    const response = await fetch(`${base}/api/designs/generate`, { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /external AI image-generation processing/i);
    assert.equal(providerCalled, false);
  } finally {
    global.fetch = originalFetch;
    if (previousProvider === undefined) delete process.env.AI_IMAGE_PROVIDER;
    else process.env.AI_IMAGE_PROVIDER = previousProvider;
  }
});

test("valid image upload uses the free provider with explicit per-generation consent", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousProvider = process.env.AI_IMAGE_PROVIDER;
  const previousInterval = process.env.STABLEHORDE_POLL_INTERVAL_MS;
  const previousSettingsDisabled = process.env.AI_SETTINGS_DISABLE_FILE;
  const originalFetch = global.fetch;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
  delete process.env.GEMINI_API_KEY;
  process.env.AI_IMAGE_PROVIDER = "stablehorde";
  process.env.STABLEHORDE_POLL_INTERVAL_MS = "20";
  process.env.AI_SETTINGS_DISABLE_FILE = "1";
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input instanceof Request ? input.url : String(input?.url || input));
    if (url === "https://stablehorde.net/api/v2/generate/async") {
      return new Response(JSON.stringify({ id: "test-job", kudos: 1 }), { status: 202, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://stablehorde.net/api/v2/generate/check/")) {
      return new Response(JSON.stringify({ done: true, processing: 1, finished: 1, queue_position: 0 }), { headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://stablehorde.net/api/v2/generate/status/")) {
      if (init?.method === "DELETE") return new Response(JSON.stringify({}), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ generations: [{ img: "https://images.example.test/job.jpg", censored: false }] }), { headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://images.example.test/job.jpg") {
      return new Response(jpeg, { headers: { "Content-Type": "image/jpeg" } });
    }
    return originalFetch(input, init);
  };
  try {
    const form = new FormData();
    const png = createCanvas(2, 2).toBuffer("image/png");
    form.append("image", new Blob([png], { type: "image/png" }), "room.png");
    form.append("prompt", "Create a modern living room");
    form.append("preferences", JSON.stringify({ roomType: "Living Room", style: "Modern" }));
    form.append("externalProcessingConsent", "true");
    form.append("externalProcessingPurpose", "ai-image-generation");
    const response = await fetch(`${base}/api/designs/generate`, { method: "POST", body: form });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.provider, "stablehorde");
    assert.match(body.image, /^data:image\/jpeg;base64,/);
  } finally {
    global.fetch = originalFetch;
    if (previousKey !== undefined) process.env.GEMINI_API_KEY = previousKey;
    if (previousProvider === undefined) delete process.env.AI_IMAGE_PROVIDER; else process.env.AI_IMAGE_PROVIDER = previousProvider;
    if (previousInterval === undefined) delete process.env.STABLEHORDE_POLL_INTERVAL_MS; else process.env.STABLEHORDE_POLL_INTERVAL_MS = previousInterval;
    if (previousSettingsDisabled === undefined) delete process.env.AI_SETTINGS_DISABLE_FILE; else process.env.AI_SETTINGS_DISABLE_FILE = previousSettingsDisabled;
  }
});
test("AI Studio requires the signed-in HFD account before queuing provider work", async () => {
  const previousProvider = process.env.AI_IMAGE_PROVIDER;
  const previousMeltFlex = process.env.MELTFLEX_API_KEY;
  const originalFetch = global.fetch;
  process.env.AI_IMAGE_PROVIDER = "meltflex";
  process.env.MELTFLEX_API_KEY = "mf_sk_test_key12345678";
  let providerCalled = false;
  const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,1]);
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : String(input?.url || input);
    if (url.startsWith("https://www.meltflexai.com/") || url.includes(":generateContent")) {
      providerCalled = true;
    }
    return originalFetch(input, init);
  };
  try {
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "floorplan.png");
    form.append("tool", "room-designer");
    const response = await fetch(`${base}/api/ai-studio/jobs`, {
      method: "POST",
      headers: {
        "Idempotency-Key": `auth-check-${Date.now()}`,
        "X-HFD-Generation-Action": "generate-click",
        "X-HFD-Source-Page": "/ai.html"
      },
      body: form
    });
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.match(body.error, /sign in/i);
    assert.equal(providerCalled, false);
  } finally {
    global.fetch = originalFetch;
    if (previousProvider === undefined) delete process.env.AI_IMAGE_PROVIDER; else process.env.AI_IMAGE_PROVIDER = previousProvider;
    if (previousMeltFlex === undefined) delete process.env.MELTFLEX_API_KEY; else process.env.MELTFLEX_API_KEY = previousMeltFlex;
  }
});
test("AI Studio rejects job submission without an explicit Generate action", async () => {
  const form = new FormData();
  form.append("tool", "room-designer");
  const response = await fetch(`${base}/api/ai-studio/jobs`, {
    method: "POST",
    headers: { "Idempotency-Key": `missing-action-${Date.now()}` },
    body: form
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Click Generate/);
});
test("short /ai route resolves to standalone AI Studio", async () => {
  const response = await fetch(`${base}/ai`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /HFD AI ROOM DESIGNER/);
});
test("storefront no longer ships hardcoded products and the database seed contains 71 records", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const source = fs.readFileSync(path.join(__dirname, "../assets/js/products.js"), "utf8");
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612040001_seed_hfd_catalogue.sql"), "utf8");
  assert.match(source, /window\.HFD_PRODUCTS\s*=\s*\[\s*\]/);
  assert.equal((migration.match(/\('(?:[^']|'')+',\s*'(?:[^']|'')+'/g) || []).length, 71);
});
test("shared search component includes camera picker, preview, and confirmation controls", async () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../assets/js/store.js"), "utf8");
  assert.match(source, /hfd-visual-search-trigger/);
  assert.match(source, /data-visual-library/);
  assert.match(source, /data-visual-camera/);
  assert.match(source, /capture=\\?"environment/);
  assert.match(source, /hfd-visual-preview/);
  assert.match(source, /Confirm &amp; search externally/);
  assert.match(source, /external visual-search provider/);
  assert.match(source, /\/api\/visual-search/);
});
test("visual search endpoint validates image and clearly reports unconfigured provider", async () => {
  const previousEndpoint = process.env.VISUAL_SEARCH_ENDPOINT;
  const previousKey = process.env.VISUAL_SEARCH_API_KEY;
  delete process.env.VISUAL_SEARCH_ENDPOINT;
  delete process.env.VISUAL_SEARCH_API_KEY;
  try {
    const form = new FormData();
    const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
    form.append("image", new Blob([png], { type: "image/png" }), "sample.png");
    form.append("externalSearchConsent", "true");
    form.append("externalSearchPurpose", "visual-product-search");
    const response = await fetch(`${base}/api/visual-search`, { method: "POST", body: form });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /VISUAL_SEARCH_ENDPOINT/);
  } finally {
    if (previousEndpoint !== undefined) process.env.VISUAL_SEARCH_ENDPOINT = previousEndpoint;
    if (previousKey !== undefined) process.env.VISUAL_SEARCH_API_KEY = previousKey;
  }
});
test("visual search refuses external image processing without per-search consent", async () => {
  const previousEndpoint = process.env.VISUAL_SEARCH_ENDPOINT;
  const previousKey = process.env.VISUAL_SEARCH_API_KEY;
  const originalFetch = global.fetch;
  process.env.VISUAL_SEARCH_ENDPOINT = "https://visual-search.example.test/match";
  process.env.VISUAL_SEARCH_API_KEY = "test-visual-search-key";
  let providerCalled = false;
  global.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input instanceof Request ? input.url : String(input?.url || input));
    if (url === process.env.VISUAL_SEARCH_ENDPOINT) providerCalled = true;
    return originalFetch(input, init);
  };
  try {
    const form = new FormData();
    const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
    form.append("image", new Blob([png], { type: "image/png" }), "sample.png");
    const response = await fetch(`${base}/api/visual-search`, { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /external visual-search provider/i);
    assert.equal(providerCalled, false);
  } finally {
    global.fetch = originalFetch;
    if (previousEndpoint === undefined) delete process.env.VISUAL_SEARCH_ENDPOINT;
    else process.env.VISUAL_SEARCH_ENDPOINT = previousEndpoint;
    if (previousKey === undefined) delete process.env.VISUAL_SEARCH_API_KEY;
    else process.env.VISUAL_SEARCH_API_KEY = previousKey;
  }
});
test("all existing pages with a search trigger load the shared search script", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  const pages = fs.readdirSync(root).filter(name => name.endsWith(".html"));
  const searchable = pages.filter(name => fs.readFileSync(path.join(root, name), "utf8").includes("data-search-open"));
  assert.equal(searchable.length, 41);
  assert.ok(searchable.includes("ai.html"));
  searchable.forEach(name => {
    const html = fs.readFileSync(path.join(root, name), "utf8");
    assert.match(html, /assets\/js\/store\.js/);
  });
});

test("camera menu closes when clicking elsewhere in the search dialog", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../assets/js/store.js"), "utf8");
  assert.match(source, /Dismiss the camera menu when the user clicks elsewhere/);
  assert.match(source, /!event\.target\.closest\("\.hfd-visual-search-menu"\)/);
  assert.match(source, /setMenuOpen\(false\)/);
});

test("removing or rejecting an image clears stale preview state", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../assets/js/store.js"), "utf8");
  assert.match(source, /confirmButton\.disabled = true/);
  assert.match(source, /if \(!isImage\)\s*\{\s*clearPreview\(\)/);
  assert.match(source, /if \(file\.size > 20 \* 1024 \* 1024\)\s*\{\s*clearPreview\(\)/);
});

test("visual search rejects unsupported multipart image content", async () => {
  const form = new FormData();
  form.append("image", new Blob(["not an image"], { type: "image/png" }), "fake.png");
  const response = await fetch(`${base}/api/visual-search`, { method: "POST", body: form });
  assert.equal(response.status, 415);
  assert.match((await response.json()).error, /supported image/i);
});

test("API rejects non-multipart image submissions", async () => {
  const response = await fetch(`${base}/api/visual-search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: "fake" }) });
  assert.equal(response.status, 415);
});

test("static file server blocks path traversal", async () => {
  const response = await fetch(`${base}/%2e%2e/server/app.js`);
  assert.ok([403, 404].includes(response.status));
});

test("oversized image requests receive a clean 413 response", async () => {
  const form = new FormData();
  const oversized = new Uint8Array(21 * 1024 * 1024);
  // A valid PNG signature makes the request pass multipart parsing; the body
  // limit is checked before image decoding/provider invocation.
  oversized.set([137, 80, 78, 71, 13, 10, 26, 10]);
  form.append("image", new Blob([oversized], { type: "image/png" }), "large.png");
  const response = await fetch(`${base}/api/visual-search`, { method: "POST", body: form });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /larger than 20 MB/i);
});
