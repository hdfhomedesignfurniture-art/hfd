const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { GeminiImageProvider, DEFAULT_MODEL, FALLBACK_MODELS } = require("../server/services/ai-provider");
const AIStudio = require("../server/services/ai-studio");
const AIProviders = require("../server/services/ai-image");
const AIUsage = require("../server/services/ai-usage");
const { getAuthContext } = require("../server/services/supabase-admin");
const {
  createServer,
  verifyStudioParentCreation
} = require("../server/app");

let server;
let base;

test.before(async () => {
  server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

test("AI performance measurements retain safe stage metadata and redact error messages", async () => {
  const previousDisabled = process.env.AI_USAGE_LOG_DISABLE;
  process.env.AI_USAGE_LOG_DISABLE = "1";
  const requestId = `performance-test-${Date.now()}`;
  try {
    const result = await AIUsage.measure({
      requestId,
      jobId: "provider-job-123",
      surface: "ai-studio",
      sourcePage: "/ai.html",
      provider: "stablehorde",
      model: "test-model",
      userId: "private-customer-id",
      sessionId: "private-session-id"
    }, "test_stage", async () => "complete");
    assert.equal(result, "complete");
    let event = AIUsage.summary().recent.find(item => item.requestId === requestId && item.operation === "test_stage");
    assert.ok(event.startedAt);
    assert.ok(event.endedAt);
    assert.ok(event.durationMs >= 0);
    assert.equal(event.jobId, "provider-job-123");
    assert.equal(event.sourcePage, "/ai.html");
    assert.equal(event.userRef.length, 12);
    assert.equal(event.retryCount, 0);
    assert.equal(event.errorDetails, null);
    assert.equal(event.sessionId, undefined);
    assert.doesNotMatch(JSON.stringify(event), /private-customer-id/);
    assert.doesNotMatch(JSON.stringify(event), /private-session-id/);

    await assert.rejects(() => AIUsage.measure({ requestId }, "failed_stage", async () => {
      throw Object.assign(new Error("private prompt and signed URL"), { status: 400, code: "BAD_INPUT" });
    }));
    event = AIUsage.summary().recent.find(item => item.requestId === requestId && item.operation === "failed_stage");
    assert.equal(event.outcome, "error");
    assert.equal(event.errorDetails.status, 400);
    assert.equal(event.errorDetails.code, "BAD_INPUT");
    assert.doesNotMatch(JSON.stringify(event), /private prompt|signed URL/);
  } finally {
    if (previousDisabled === undefined) delete process.env.AI_USAGE_LOG_DISABLE;
    else process.env.AI_USAGE_LOG_DISABLE = previousDisabled;
  }
});

test("AI Studio trace session ID is read only after Supabase verifies the bearer token", async () => {
  const sessionId = "550e8400-e29b-41d4-a716-446655440000";
  const token = `header.${Buffer.from(JSON.stringify({ session_id: sessionId })).toString("base64url")}.signature`;
  let verifiedToken = "";
  const context = await getAuthContext({
    headers: { authorization: `Bearer ${token}` }
  }, {
    auth: {
      getUser: async suppliedToken => {
        verifiedToken = suppliedToken;
        return { data: { user: { id: "customer-123" } }, error: null };
      }
    }
  });
  assert.equal(verifiedToken, token);
  assert.deepEqual(context, { user: { id: "customer-123" }, sessionId });
});

/* ------------------------------------------------------------------ */
/* Gemini provider                                                     */
/* ------------------------------------------------------------------ */
test("Gemini provider is configuration-driven and fails clearly without a key", async () => {
  const previous = process.env.GEMINI_API_KEY;
  const previousSettingsDisabled = process.env.AI_SETTINGS_DISABLE_FILE;
  delete process.env.GEMINI_API_KEY;
  process.env.AI_SETTINGS_DISABLE_FILE = "1";
  try {
    assert.equal(GeminiImageProvider.isConfigured(), false);
    const description = GeminiImageProvider.describe();
    assert.equal(description.provider, "gemini");
    assert.equal(description.configured, false);
    assert.equal(description.model, DEFAULT_MODEL);
    assert.ok(description.fallbacks.length >= 1);
    await assert.rejects(
      () => GeminiImageProvider.generateImage({ prompt: "test", images: [] }),
      error => error.status === 503 && /GEMINI_API_KEY/.test(error.message)
    );
  } finally {
    if (previous === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous;
    if (previousSettingsDisabled === undefined) delete process.env.AI_SETTINGS_DISABLE_FILE;
    else process.env.AI_SETTINGS_DISABLE_FILE = previousSettingsDisabled;
  }
});

test("Gemini provider honours GEMINI_IMAGE_MODEL and appends extra fallbacks", () => {
  const previousModel = process.env.GEMINI_IMAGE_MODEL;
  const previousFallbacks = process.env.GEMINI_IMAGE_FALLBACK_MODELS;
  const previousSettingsDisabled = process.env.AI_SETTINGS_DISABLE_FILE;
  process.env.GEMINI_IMAGE_MODEL = "gemini-3-pro-image";
  process.env.GEMINI_IMAGE_FALLBACK_MODELS = "custom-image-model, gemini-3-pro-image";
  process.env.AI_SETTINGS_DISABLE_FILE = "1";
  try {
    assert.equal(GeminiImageProvider.configuredModel(), "gemini-3-pro-image");
    const candidates = GeminiImageProvider.modelCandidates();
    assert.equal(candidates[0], "gemini-3-pro-image");
    assert.ok(candidates.includes("custom-image-model"));
    assert.ok(candidates.includes(FALLBACK_MODELS[0]));
    assert.equal(new Set(candidates).size, candidates.length);
  } finally {
    if (previousModel === undefined) delete process.env.GEMINI_IMAGE_MODEL;
    else process.env.GEMINI_IMAGE_MODEL = previousModel;
    if (previousFallbacks === undefined) delete process.env.GEMINI_IMAGE_FALLBACK_MODELS;
    else process.env.GEMINI_IMAGE_FALLBACK_MODELS = previousFallbacks;
    if (previousSettingsDisabled === undefined) delete process.env.AI_SETTINGS_DISABLE_FILE;
    else process.env.AI_SETTINGS_DISABLE_FILE = previousSettingsDisabled;
  }
});

/* ------------------------------------------------------------------ */
/* AI Studio service                                                   */
/* ------------------------------------------------------------------ */
test("AI Studio exposes exactly the five HFD creative tools and forgiving aliases", () => {
  assert.deepEqual(Object.keys(AIStudio.TOOLS).sort(), [
    "background-editor",
    "product-360",
    "product-photography",
    "reference-transformation",
    "room-designer"
  ]);
  assert.equal(AIStudio.toolDefinition("photography").key, "product-photography");
  assert.equal(AIStudio.toolDefinition("room").key, "room-designer");
  assert.equal(AIStudio.toolDefinition("reference").key, "reference-transformation");
  assert.equal(AIStudio.toolDefinition("360").key, "product-360");
  assert.equal(AIStudio.toolDefinition("background").key, "background-editor");
  assert.equal(AIStudio.toolDefinition("not-a-tool"), null);
});

test("studio settings are whitelisted, bounded, and remove manual openings/feet unit", () => {
  const clean = AIStudio.cleanSettings({
    roomType: "Bedroom",
    style: "Japandi",
    palette: "Neutral",
    dimensionUnit: "ft",
    doorWall: "Front wall",
    windowWall: "Left wall",
    layoutNotes: "Removed field",
    customColor: "#cbb79a",
    materials: "Oak, Velvet",
    lighting: "Warm ambient",
    naturalLight: "Maximise natural light",
    furnitureDensity: "Balanced",
    budget: "Value-conscious",
    mood: "Calm and restful",
    aspectRatio: "4:3",
    imageSize: "2K",
    keep: "walls and windows",
    unknown: "should be dropped",
    nested: { bad: true },
    tooLong: "x".repeat(600)
  });
  assert.equal(clean.roomType, "Bedroom");
  assert.equal(clean.style, "Japandi");
  assert.equal(clean.dimensionUnit, "m");
  assert.equal(clean.doorWall, undefined);
  assert.equal(clean.windowWall, undefined);
  assert.equal(clean.layoutNotes, undefined);
  assert.equal(clean.customColor, "#cbb79a");
  assert.equal(clean.materials, "Oak, Velvet");
  assert.equal(clean.lighting, "Warm ambient");
  assert.equal(clean.naturalLight, "Maximise natural light");
  assert.equal(clean.furnitureDensity, "Balanced");
  assert.equal(clean.budget, "Value-conscious");
  assert.equal(clean.mood, "Calm and restful");
  assert.equal(clean.unknown, undefined);
  assert.equal(clean.nested, undefined);
  assert.equal(clean.tooLong, undefined);
  assert.equal(AIStudio.cleanSettings({ dimensionUnit: "cm" }).dimensionUnit, "cm");
  assert.deepEqual(AIStudio.cleanSettings("not-json"), {});
});

test("quick room preferences reach the server-generated prompt", () => {
  const html = fs.readFileSync(path.join(__dirname, "../ai.html"), "utf8");
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const styles = [...html.matchAll(/data-studio-style="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(styles, [
    "Modern", "Contemporary", "Minimalist", "Scandinavian", "Industrial", "Classic",
    "Modern Classic", "Luxury", "Japandi", "Bohemian", "Mediterranean", "Rustic",
    "Transitional", "Art Deco"
  ]);
  for (const room of ["Living Room", "Bedroom", "Kitchen", "Bathroom", "Dining Room", "Home Office", "Kids Room", "Outdoor / Garden", "Exterior / Facade", "Other"]) {
    assert.ok(html.includes(`<option value="${room}"`), `room category ${room} should be available with a stable generation value`);
  }
  for (const material of ["Natural wood", "Oak", "Walnut", "Marble", "Natural stone", "Concrete", "Glass", "Metal", "Fabric", "Leather", "Velvet", "Ceramic"]) {
    assert.ok(html.includes(`value="${material}"`), `material ${material} should be selectable`);
  }
  for (const id of [
    "studio-room-type", "studio-style", "studio-palette", "studio-material-options",
    "studio-lighting-mood", "studio-natural-light", "studio-furniture-density",
    "studio-budget-range", "studio-atmosphere", "studio-selection-summary"
  ]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(client, /materials,?\s*lighting:/);
  assert.match(client, /naturalLight:/);
  assert.match(client, /furnitureDensity:/);
  assert.match(client, /budget:/);
  assert.match(client, /mood:/);
  assert.match(html, /value="Soft natural" data-hfd-guidance-en="Soft natural" data-hfd-guidance-ar="إضاءة طبيعية ناعمة"/);
  assert.match(html, /value="Living Room" data-hfd-guidance-en="Living Room" data-hfd-guidance-ar="غرفة معيشة"/);
  assert.match(client, /selectedLabel\("studio-room-type"\)/);
  const settings = AIStudio.cleanSettings({
    style: "Japandi",
    palette: "Earthy",
    materials: "Oak, Linen",
    lighting: "Warm ambient",
    naturalLight: "Maximise natural light",
    furnitureDensity: "Balanced",
    budget: "Flexible",
    mood: "Calm and restful"
  });
  const prompt = AIStudio.composePrompt("room-designer", { settings, hasSourceImage: true });
  for (const value of ["Japandi", "Earthy", "Oak, Linen", "Warm ambient", "Maximise natural light", "Balanced", "Flexible", "Calm and restful"]) {
    assert.ok(prompt.includes(value), `prompt should include ${value}`);
  }
});

test("colour variants drive the product summary and reference lookup", () => {
  const product = {
    id: 77,
    name: "HFD Lounge Chair",
    category: "seating",
    price: "12500",
    currency: "EGP",
    sku: "HFD-000077",
    attributes: {
      subcategory: "arm-chair",
      colors: [{ name: "Sand", hex: "#d8c7a9" }],
      color_variants: [
        { name: "Sand", hex: "#d8c7a9", image: "https://cdn.example.com/sand.jpg", active: true },
        { name: "Olive", hex: "#6b7355", images: ["https://cdn.example.com/olive-1.jpg"], active: true },
        { name: "Retired", hex: "#000000", active: false }
      ]
    }
  };
  const olive = AIStudio.variantFor(product, "olive");
  assert.equal(olive.name, "Olive");
  assert.equal(olive.images[0], "https://cdn.example.com/olive-1.jpg");
  assert.equal(AIStudio.variantFor(product, "missing"), null);

  const summary = AIStudio.productSummary(product, "Olive");
  assert.equal(summary.name, "HFD Lounge Chair");
  assert.equal(summary.colorName, "Olive");
  assert.equal(summary.hex, "#6b7355");
  assert.equal(summary.sku, "HFD-000077");
  assert.equal(summary.price, 12500);
});

test("product selections preserve multiple IDs, colours, and sizes in a bounded shape", () => {
  const selections = AIStudio.parseProductSelections(JSON.stringify([
    { id: "sofa-1", color: "Sand", sizeVariantId: "large" },
    { id: "chair-2", colorName: "Olive", size_variant_id: "compact" },
    { id: "sofa-1", color: "Duplicate" },
    { id: "table-3" },
    { id: "lamp-4" },
    { id: "extra-5" }
  ]));
  assert.deepEqual(selections, [
    { id: "sofa-1", color: "Sand", sizeVariantId: "large" },
    { id: "chair-2", color: "Olive", sizeVariantId: "compact" },
    { id: "table-3", color: "", sizeVariantId: "" },
    { id: "lamp-4", color: "", sizeVariantId: "" }
  ]);
  assert.deepEqual(
    AIStudio.parseProductSelections(undefined, '["chair-2","sofa-1"]', '{"chair-2":"Olive"}'),
    [
      { id: "chair-2", color: "Olive", sizeVariantId: "" },
      { id: "sofa-1", color: "", sizeVariantId: "" }
    ]
  );
  assert.deepEqual(
    AIStudio.parseProductSelections(undefined, ["chair-2", "sofa-1"], { "chair-2": "Olive" }).map(item => item.id),
    ["chair-2", "sofa-1"]
  );
});

test("product summary uses the selected active size variant and its dimensions", () => {
  const product = {
    id: "bed-1",
    name: "HFD Bed",
    price: 18000,
    image_url: "https://cdn.example.com/bed.jpg",
    attributes: {
      color_variants: [{ name: "Sand", active: true, image: "https://cdn.example.com/bed-sand.jpg" }],
      size_variants: [
        { id: "king", label: "King", width_cm: 180, depth_cm: 200, height_cm: 60, price: 24000, available: true },
        { id: "retired", label: "Retired", available: false }
      ]
    }
  };
  const size = AIStudio.sizeVariantFor(product, "king");
  assert.equal(AIStudio.sizeVariantFor(product, "retired"), null);
  const summary = AIStudio.productSummary(product, "Sand", size);
  assert.equal(summary.sizeVariantId, "king");
  assert.equal(summary.sizeLabel, "King");
  assert.equal(summary.dimensions, "180 x 200 x 60 cm");
  assert.equal(summary.price, 24000);
  assert.equal(summary.image, "https://cdn.example.com/bed-sand.jpg");
});

test("product reference selection deduplicates URLs and respects the tool image budget", () => {
  const candidates = [
    { url: "https://cdn.example.com/one.jpg", productIndex: 0 },
    { url: "https://cdn.example.com/one.jpg", productIndex: 1 },
    { url: "https://cdn.example.com/two.jpg", productIndex: 1 }
  ];
  assert.deepEqual(AIStudio.uniqueReferenceCandidates(candidates, 1), [candidates[0]]);
  assert.deepEqual(AIStudio.uniqueReferenceCandidates(candidates, 6), [candidates[0], candidates[2]]);
  assert.deepEqual(AIStudio.uniqueReferenceCandidates(candidates, 0), []);
});

test("saved-design signed URLs retain order with bounded parallel hydration", async () => {
  let active = 0;
  let maxActive = 0;
  const supabase = {
    storage: {
      from: () => ({
        async createSignedUrl(objectPath) {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise(resolve => setTimeout(resolve, 2));
          active -= 1;
          return { data: { signedUrl: `https://signed.example/${objectPath}` }, error: null };
        }
      })
    }
  };
  const references = Array.from({ length: 10 }, (_, index) => `reference-${index + 1}`);
  const creation = await AIStudio.hydrateCreation(supabase, {
    id: "creation-id",
    reference_paths: references,
    generated_path: "result",
    metadata: { views: [{ path: "view-1", label: "Front" }, { path: "view-2", label: "Side" }] }
  });
  assert.deepEqual(creation.referenceUrls, references.map(path => `https://signed.example/${path}`));
  assert.equal(creation.generatedUrl, "https://signed.example/result");
  assert.deepEqual(creation.views.map(view => view.url), [
    "https://signed.example/view-1",
    "https://signed.example/view-2"
  ]);
  assert.ok(maxActive > 1);
  assert.ok(maxActive <= 4);
});

test("room designer prompt preserves architecture, references, selected room, view and no-text constraints", () => {
  const prompt = AIStudio.composePrompt("room-designer", {
    prompt: "Warm minimal living room",
    settings: { roomType: "Living Room", selectedRoom: "back-left room", style: "Modern", palette: "Neutral", roomWidth: 4.5, roomLength: 6, roomHeight: 2.8, dimensionUnit: "m", viewMode: "front" },
    detectedOpenings: {
      analyzed: true,
      source: "gemini:gemini-3.5-flash-lite",
      roomBoundary: [{ x: 100, y: 120 }, { x: 800, y: 120 }, { x: 800, y: 900 }, { x: 100, y: 900 }],
      doors: [{ wall: "Front wall", position: "right", location: "right side of front wall", width: "0.9 m" }],
      windows: [{ wall: "Left wall", position: "center", location: "centered on left wall", width: "1.5 m" }]
    },
    hasSourceImage: true,
    product: { name: "HFD Sofa", sku: "HFD-000010", category: "seating", dimensions: "220 x 90 cm", material: "Fabric" },
    colorName: "Sand"
  });
  assert.match(prompt, /Preserve the room architecture visible in the supplied image/);
  assert.match(prompt, /Preserve any doors, windows and openings visible in the supplied image/);
  assert.match(prompt, /Do not invent HFD product names, prices/);
  assert.match(prompt, /HFD catalogue product reference/);
  assert.match(prompt, /ROOM SPEC \(authoritative\)/);
  assert.match(prompt, /width 4\.5 m, length 6 m, ceiling height 2\.8 m/);
  assert.match(prompt, /Door 1 in the source image: wall Front wall, position right \(right side of front wall\), width 0\.9 m/);
  assert.match(prompt, /Window 1 in the source image: wall Left wall, position center \(centered on left wall\), width 1\.5 m/);
  assert.doesNotMatch(prompt, /Furniture\/layout instructions/);
  assert.match(prompt, /CAMERA CONSTRAINT \(mandatory\): FRONT-FACING EYE-LEVEL VIEW/);
  assert.match(prompt, /Selected room boundary polygon in source-image coordinates/);
  assert.match(prompt, /SELECTED ROOM .*back-left room/);
  assert.match(prompt, /NO TEXT, NO WATERMARKS, NO LOGOS, NO SIGNATURES, NO LABELS, NO TYPOGRAPHY/);
  assert.match(prompt, /Name: HFD Sofa/);
  assert.match(prompt, /Dimensions: 220 x 90 cm/);
  assert.match(prompt, /Requested colour: Sand/);
  assert.match(prompt, /Client brief: Warm minimal living room/);
});

test("room designer prompt uses the uploaded image when boundary analysis is inconclusive", () => {
  const prompt = AIStudio.composePrompt("room-designer", {
    prompt: "Keep the bedroom layout",
    settings: { roomType: "Bedroom", style: "Modern" },
    detectedOpenings: {
      analyzed: false,
      roomBoundary: [{ x: 100, y: 120 }, { x: 800, y: 120 }, { x: 800, y: 900 }]
    },
    hasSourceImage: true
  });
  assert.match(prompt, /Preserve the room architecture visible in the supplied image/);
  assert.match(prompt, /Preserve any visible doors, windows and openings exactly as shown/);
  assert.match(prompt, /Client brief: Keep the bedroom layout/);
  assert.doesNotMatch(prompt, /Selected room boundary polygon/);
});

test("room jobs allow source images when best-effort boundary analysis is inconclusive", () => {
  const app = fs.readFileSync(path.join(__dirname, "../server/app.js"), "utf8");
  assert.match(app, /function validateRoomDesignerRequest\(settings, sourceFile\)/);
  assert.match(app, /if \(tool\.key === "room-designer"\) validateRoomDesignerRequest\(settings, sourceFile\)/);
  assert.match(app, /Room boundary analysis was inconclusive; continuing with the uploaded image and room settings/);
  assert.doesNotMatch(app, /if \(!detectedOpenings\?\.analyzed \|\| detectedOpenings\.roomBoundary\?\.length < 4\) \{\s*throw/);
  assert.doesNotMatch(app, /floor plan appears to contain multiple rooms/);
  assert.match(app, /references\.length > Number\(providerDescription\.maxInputImages \|\| 0\)/);
  assert.match(app, /tool\.key === "room-designer" && colour && !variantImageList\(variant\)\.length/);
  assert.match(app, /item\.failed[\s\S]*throw studioError/);
  assert.match(app, /One actual catalogue image per selected product, in selection order/);
  assert.match(app, /Deduplicate identical image URLs to avoid sending the same reference twice/);
  assert.match(app, /const seenUrls = new Set\(\)/);
});

test("standalone room designer sends one room image and selected catalogue references", () => {
  const app = fs.readFileSync(path.join(__dirname, "../server/app.js"), "utf8");
  const client = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const fal = fs.readFileSync(path.join(__dirname, "../server/services/providers/fal.js"), "utf8");
  // Single room upload only (no multi-file room upload)
  assert.match(client, /form\.append\("image", state\.source\.file, state\.source\.name \|\| "room-image"\)/);
  assert.doesNotMatch(client, /form\.append\("image"[sS]*multiple/);
  // Selected products are sent as structured selections (IDs/variants), not uploaded as files.
  assert.match(client, /form\.append\("selections", JSON\.stringify\(state\.selected\.map/);
  assert.doesNotMatch(client, /projectId|roomId|sourceProjectFileId|projectReferenceFileIds/);
  assert.match(app, /function rejectProjectStudioFields\(fields\)/);
  assert.match(app, /const projectFields = \["projectId", "roomId", "sourceProjectFileId", "projectReferenceFileIds"\]/);
  assert.equal((app.match(/\brejectProjectStudioFields\(fields\);/g) || []).length, 2);
  // Backend resolves selected product catalogue images and adds them as references.
  assert.match(app, /const productImageCandidates = \[\]/);
  assert.match(app, /productImageCandidates\.push\(\{ url, productIndex \}\)/);
  assert.match(app, /if \(preparedUploads\.length > maxReferenceImages\)/);
  assert.match(app, /const references = preparedUploads/);
  assert.match(app, /references\.push\(item\.reference\)/);
  assert.match(app, /images: references/);
  // Worker reuses same generation path; fal receives every reference image.
  assert.match(app, /images: references/);
  assert.match(fal, /const imageUrls = \(Array\.isArray\(images\) \? images : \[\]\)\.map\(toDataUri\)/);
  assert.match(fal, /image_urls: imageUrls/);
  assert.equal(AIProviders.resolveProvider({ providerOverride: "fal" }).describe().maxInputImages, 14);
  assert.equal(AIProviders.resolveProvider({ providerOverride: "cloudflare" }).describe().maxInputImages, 4);
});

test("image provider reports its visual reference capacity", () => {
  assert.equal(AIProviders.resolveProvider({ providerOverride: "stablehorde" }).describe().maxInputImages, 1);
  assert.equal(AIProviders.resolveProvider({ providerOverride: "meltflex" }).describe().maxInputImages, 1);
  assert.equal(AIProviders.resolveProvider({ providerOverride: "pollinations" }).describe().maxInputImages, 0);
  assert.equal(AIProviders.resolveProvider({ providerOverride: "gemini" }).describe().maxInputImages, 6);
});

test("floor plan analyzer normalizes widths without feet and falls back gracefully without vision keys", async () => {
  AIStudio.clearFloorPlanCache();
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOpenai = process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 2]);
    const fallback = await AIStudio.analyzeFloorPlan({ image: { buffer: png, mimeType: "image/png" }, unit: "cm", skipCache: true });
    assert.equal(fallback.analyzed, false);
    assert.equal(fallback.source, "image-prompt-fallback");
    assert.deepEqual(fallback.doors, []);
    assert.deepEqual(fallback.windows, []);

    const normalized = AIStudio.normalizeDetectedOpenings({
      analyzed: true,
      source: "test",
      room_boundary: [{ x: 100, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 900 }, { x: 100, y: 900 }],
      doors: [{ wall: "bottom", position: "Right", width: "3 ft" }],
      windows: [{ wall: "top", position: "Center", width: 180 }]
    }, "cm");
    assert.equal(normalized.doors[0].wall, "Front wall");
    assert.equal(normalized.doors[0].position, "right");
    assert.equal(normalized.doors[0].width, "91 cm");
    assert.equal(normalized.windows[0].wall, "Back wall");
    assert.equal(normalized.windows[0].width, "180 cm");
    assert.equal(normalized.roomBoundary.length, 4);
    assert.equal(AIStudio.normalizeDetectedOpenings({ room_boundary: [{ x: 1001, y: 50 }] }).roomBoundary.length, 0);
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevOpenai !== undefined) process.env.OPENAI_API_KEY = prevOpenai;
  }
});

test("reference transformation prompt keeps product identity unless requested", () => {
  const prompt = AIStudio.composePrompt("reference-transformation", {
    prompt: "Match the reference palette",
    settings: {},
    product: null,
    colorName: ""
  });
  assert.match(prompt, /reference image as the visual direction/);
  assert.match(prompt, /Keep the main subject and its product identity unchanged/);
});

test("image references are normalised and unsupported content is rejected", async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  assert.equal(AIStudio.detectImageMime(png), "image/png");
  assert.equal(AIStudio.detectImageMime(Buffer.from([255, 216, 255, 224, 0, 0])), "image/jpeg");
  assert.equal(AIStudio.detectImageMime(Buffer.from("not an image")), "");

  const normalized = await AIStudio.prepareReference(png);
  assert.ok(Buffer.isBuffer(normalized.buffer || normalized.image));
  assert.equal(normalized.mimeType, "image/png");

  await assert.rejects(
    () => AIStudio.prepareReference(Buffer.from("not an image")),
    error => error.status === 415
  );
});

test("generated results must contain image bytes matching their declared MIME type", () => {
  const jpeg = Buffer.from([255, 216, 255, 224, 0, 0]).toString("base64");
  assert.equal(AIStudio.validateGeneratedImage(jpeg, "image/jpeg"), "image/jpeg");
  assert.throws(() => AIStudio.validateGeneratedImage(Buffer.from("provider error").toString("base64"), "image/jpeg"), { status: 502 });
  assert.throws(() => AIStudio.validateGeneratedImage(jpeg, "image/png"), { status: 502 });
});

/* ------------------------------------------------------------------ */
/* Secure HTTP routes                                                  */
/* ------------------------------------------------------------------ */
test("public hero banner endpoint always returns a safe, non-secret shape", async () => {
  const response = await fetch(`${base}/api/hero-banners`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.banners));
  assert.equal(typeof body.available, "boolean");
  assert.equal("SUPABASE_SECRET_KEY" in body, false);
  assert.equal("key" in body, false);
});

test("admin hero banner endpoint requires authentication", async () => {
  const response = await fetch(`${base}/api/admin/hero-banners`);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Authentication required/);
});

test("AI Studio job creation uses POST, reports unsupported methods, and requires HFD authentication", async () => {
  const wrongMethod = await fetch(`${base}/api/ai-studio/generate`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST");
  assert.match((await wrongMethod.json()).error, /POST/i);

  const wrongType = await fetch(`${base}/api/ai-studio/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ tool: "room-designer" })
  });
  assert.equal(wrongType.status, 415);
  const requestId = wrongType.headers.get("x-request-id");
  assert.ok(requestId);
  assert.equal((await wrongType.clone().json()).requestId, requestId);
  assert.ok(AIUsage.summary().recent.some(event =>
    event.requestId === requestId
    && event.operation === "job_submission_total"
    && event.outcome === "error"
  ));

  const form = new FormData();
  form.append("tool", "room-designer");
  form.append("prompt", "Make the room warmer");
  const missing = await fetch(`${base}/api/ai-studio/jobs`, {
    method: "POST",
    body: form,
    headers: {
      Origin: base,
      "Idempotency-Key": `unauthenticated-${Date.now()}`,
      "X-HFD-Generation-Action": "generate-click"
    }
  });
  assert.equal(missing.status, 401);
  assert.match((await missing.json()).error, /sign in/i);
});

test("refinements keep the parent creation within the same customer", async () => {
  const userId = "550e8400-e29b-41d4-a716-446655440000";
  const creationId = "550e8400-e29b-41d4-a716-446655440003";
  const record = {
    id: creationId,
    user_id: userId,
    tool: "room-designer",
    metadata: {}
  };
  const supabase = {
    from(table) {
      assert.equal(table, "ai_creations");
      const filters = [];
      return {
        select() { return this; },
        eq(key, value) { filters.push([key, value]); return this; },
        async maybeSingle() {
          return {
            data: filters.every(([key, value]) => record[key] === value) ? record : null,
            error: null
          };
        }
      };
    }
  };
  assert.equal(await verifyStudioParentCreation(supabase, {
    userId, creationId
  }), creationId);
  await assert.rejects(() => verifyStudioParentCreation(supabase, {
    userId: "550e8400-e29b-41d4-a716-446655440099",
    creationId
  }), error => error.status === 404);
});

test("saved AI creations require authentication for listing", async () => {
  const response = await fetch(`${base}/api/ai-studio/creations`);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Sign in/i);
});

/* ------------------------------------------------------------------ */
/* UI + migration wiring                                               */
/* ------------------------------------------------------------------ */
test("AI Studio client and stylesheet are wired to the secure endpoints", () => {
  const js = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../assets/css/ai-designer.css"), "utf8");
  for (const token of [
    "/api/ai-studio/jobs",
    "/api/ai-studio/creations",
    "/api/ai-studio/creations",
    "presentation.pdf",
    "studio-refine",
    "hfd:products-updated",
    "hfd:products-load-error",
    'form.append("selections"',
    "sizeVariantId",
    "room-designer",
    "viewMode",
    "roomWidth",
    "roomLength",
    "roomHeight"
  ]) {
    assert.ok(js.includes(token), `ai-designer.js is missing ${token}`);
  }
  assert.match(js, /studioFetch\("\/api\/ai-studio\/jobs",\s*\{\s*method:\s*"POST",\s*headers:\s*\{[\s\S]*?"X-HFD-Generation-Action": "generate-click"[\s\S]*?\},\s*body:\s*form,\s*requireAuth:\s*true\s*\}\)/);
  for (const removed of ["layoutNotes", "studio-layout-notes", "studio-door-wall", "studio-window-wall", "detectedOpenings"]) {
    assert.equal(js.includes(removed), false, `ai-designer.js should not reference removed ${removed}`);
  }
  for (const token of [".studio-hero", ".studio-shell", ".studio-history", "[hidden]", ".studio-view-tab"]) {
    assert.ok(css.includes(token), `ai-designer.css is missing ${token}`);
  }
  assert.ok(css.includes(".studio-size-choice"));
});

test("saved room designs reuse the shared HFD session and show loading, empty, and download states", () => {
  const js = fs.readFileSync(path.join(__dirname, "../assets/js/ai-designer.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../ai.html"), "utf8");
  assert.match(js, /window\.HFD_SUPABASE/);
  assert.match(js, /client\.auth\.getSession\(\)/);
  assert.match(js, /client\.auth\.onAuthStateChange/);
  assert.match(js, /async function studioFetch\(url, options = \{\}\)[\s\S]*?await client\.auth\.getSession\(\)[\s\S]*?response\.status === 401[\s\S]*?client\.auth\.refreshSession\(\)/);
  assert.match(js, /headers\.set\("Authorization",/);
  assert.match(js, /Bearer \$\{session\.access_token\}/);
  assert.doesNotMatch(js, /window\.HFDSupabase/);
  assert.match(html, /Checking your HFD account/);
  assert.match(js, /You haven't saved any room designs yet\. Start creating your first room design!/);
  assert.match(js, /data-history-action="download"/);
  assert.match(js, /restoreSavedProducts\(result\.products\)/);
  assert.match(js, /data\.persistenceError/);
});

test("hero banner admin UI and colour variant editor are present", () => {
  const admin = fs.readFileSync(path.join(__dirname, "../admin.html"), "utf8");
  const adminJs = fs.readFileSync(path.join(__dirname, "../assets/js/admin.js"), "utf8");
  for (const id of ["hero-banner-form", "hero-banner-desktop", "hero-banner-mobile", "hero-banner-list", "hero-banner-desktop-file"]) {
    assert.match(admin, new RegExp(`id="${id}"`), `admin.html missing #${id}`);
  }
  for (const token of ["/api/admin/hero-banners", "loadHeroBanners", "saveHeroBanner", "uploadHeroFile"]) {
    assert.ok(adminJs.includes(token), `admin.js missing ${token}`);
  }
  assert.match(admin, /id="color-variants"/);
  assert.match(admin, /id="add-color-variant-btn"/);
  assert.match(adminJs, /normaliseColorVariants/);
  assert.match(adminJs, /color_variants/);
});

test("AI Studio and colour variant migration is additive, indexed, RLS-protected, and separate from hero banners", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612100001_ai_studio_hero_banners_color_variants.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.ai_creations/i);
  assert.doesNotMatch(sql, /create table if not exists public\.hero_banners/i);
  assert.match(sql, /alter table public\.ai_creations enable row level security/i);
  assert.match(sql, /ai_creations_owner_select/i);
  assert.match(sql, /ai_creations_owner_insert/i);
  assert.match(sql, /color_variants/i);
  assert.match(sql, /using gin/i);
  assert.doesNotMatch(sql, /drop table/i);
});
