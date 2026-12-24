/* HFD AI Creative Studio service.
 *
 * Shared server-side helpers for studio tools. Prompts, reference image
 * preparation, product/colour lookups and Supabase persistence live here so the
 * HTTP layer only deals with requests and responses.
 *
 * IMPORTANT: the AI provider/model integration is intentionally unchanged.
 * Accuracy improvements are made by supplying structured room/product data,
 * stronger constraints, and consistent scene metadata — not by swapping models.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { getAiSettings } = require("./ai-settings");
const AIUsage = require("./ai-usage");
const { processDocument } = require("./document-renderer");

const AI_BUCKET = process.env.AI_STORAGE_BUCKET || "hfd-ai-private";
const MAX_REFERENCE_BYTES = 15 * 1024 * 1024;
const MAX_INLINE_BYTES = 7 * 1024 * 1024;
const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/svg+xml", "image/tiff", "image/bmp", "application/pdf", "application/acad", "application/x-dwg", "image/vnd.dwg", "drawing/dwg", "image/vnd.dxf", "application/dxf"]);
const DEFAULT_GEMINI_VISION_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-flash-lite", "gemini-2.5-flash"];
const FLOORPLAN_CACHE_TTL_MS = 10 * 60 * 1000;
const floorPlanCache = new Map();

const FLOORPLAN_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    room_boundary: {
      type: "array",
      items: {
        type: "object",
        properties: {
          x: { type: "number" },
          y: { type: "number" }
        },
        required: ["x", "y"]
      }
    },
    doors: {
      type: "array",
      items: {
        type: "object",
        properties: {
          wall: { type: "string" },
          position: { type: "string" },
          location: { type: "string" },
          width: { type: "string" },
          point: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }
        },
        required: ["wall", "position", "width"]
      }
    },
    windows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          wall: { type: "string" },
          position: { type: "string" },
          location: { type: "string" },
          width: { type: "string" },
          point: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }
        },
        required: ["wall", "position", "width"]
      }
    },
    notes: { type: "string" }
  },
  required: ["room_boundary", "doors", "windows", "notes"]
};

const TOOLS = {
  "product-photography": {
    label: "AI Product Photography",
    accepts: "product",
    defaultAspect: "1:1",
    maxImages: 4,
    instruction: [
      "Create a premium e-commerce product photograph of the supplied HFD furniture piece.",
      "Use the product reference photo as the exact source of truth for the product's silhouette, proportions, construction, material, texture, stitching, seams, hardware, colour and finish.",
      "Only change the environment, background, styling, camera angle and lighting. The product itself must remain immediately recognisable and unchanged.",
      "Place the product in a warm, minimal HFD studio setting: cream and beige tones, soft natural daylight, subtle bronze accents, clean floor and gentle shadow.",
      "Photorealistic commercial furniture photography, sharp focus, accurate colour, no people, no text, no labels, no watermark, no extra products."
    ]
  },
  "room-designer": {
    label: "AI Room Designer",
    accepts: "room",
    defaultAspect: "4:3",
    maxImages: 6,
    instruction: [
      "Redesign the supplied room or floor plan as a photorealistic HFD interior concept.",
      "SOURCE OF TRUTH: The structured ROOM SPEC, the supplied room image, and selected HFD catalogue products below are the authoritative spatial/product data. Do not invent or change them.",
      "The first supplied image is the user's room or floor-plan reference. The following supplied images are the real selected HFD product references, in selection order. Keep the room footprint, wall geometry, openings and proportions. If the source shows multiple rooms, use only the room identified by the user; do not combine rooms.",
      "Preserve any doors, windows and openings visible in the supplied image. Do not add new structural openings or infer exact wall positions and widths that are not supplied.",
      "Preserve the room architecture visible in the supplied image: room boundaries, wall positions, ceiling height, floor plane, doors, windows, openings, camera perspective and spatial proportions.",
      "Never resize the room arbitrarily. Never move, resize, or remove visible walls, doors, windows or openings. Never invent structural elements.",
      "Use each supplied HFD product reference as the actual product to place in the room. Preserve each product's identity: name, shape, silhouette, proportions, dimensions when provided, upholstery, material, fabric texture, colour, stitching, legs and construction details.",
      "Do not invent HFD product names, prices, or details not present in the HFD catalogue data.",
      "Do not replace a selected HFD product with a generic similar-looking product. Do not invent new furniture that substitutes for a selected product.",
      "Arrange furniture thoughtfully around visible doors and windows, keeping walking paths to doors clear, leaving clearance around windows, and maintaining realistic spacing.",
      "Respect real lighting direction, scale and reflections. Add only realistic finishing/decor improvements that do not conflict with the room spec.",
      "If a requested product colour has no dedicated reference image, use the supplied base product reference and requested colour swatch, and do not claim exact colour representation.",
      "NO TEXT, NO WATERMARKS, NO LOGOS, NO SIGNATURES, NO LABELS, NO TYPOGRAPHY. Do not add people, prices, badges or availability claims.",
      "The result is an AI-generated visual concept, not an exact guarantee of dimensions, colours or availability."
    ]
  },
  "reference-transformation": {
    label: "Reference Transformation",
    accepts: "source",
    defaultAspect: "4:3",
    maxImages: 4,
    instruction: [
      "Transform the supplied source image using the supplied reference image as the visual direction.",
      "Take the environment, styling, mood, palette, materials, lighting and composition cues from the reference, but do not copy any branding, logos, text or distinctive product designs from it.",
      "Keep the main subject and its product identity unchanged — silhouette, proportions, material, texture and colour — unless the client explicitly asks for a product change in the brief.",
      "Produce a coherent, photorealistic, premium interior result. Do not add text, labels, watermarks or people."
    ]
  },
  "product-360": {
    label: "360° Product Content",
    accepts: "product",
    defaultAspect: "3:2",
    maxImages: 2,
    instruction: [
      "Create a consistent product-view sheet of the supplied HFD furniture piece on a seamless warm neutral studio background.",
      "Arrange exactly six equal-sized panels in a clean 3-column by 2-row grid with no gaps, borders, dividers or labels. Panels: front view, left side view, right side view, back view, three-quarter view, close-up material detail.",
      "The product must be identical in every panel: same silhouette, proportions, material, texture, stitching, hardware, colour and finish as the reference photo.",
      "Keep the same lighting, scale and floor shadow across all panels. Photorealistic, no people, no text, no watermark."
    ]
  },
  "background-editor": {
    label: "AI Background Editor",
    accepts: "product",
    defaultAspect: "1:1",
    maxImages: 4,
    instruction: [
      "Replace only the background and surrounding set of the supplied HFD product photograph.",
      "Preserve the product itself with absolute fidelity: silhouette, edges, material, texture, stitching, colour, finish and dimensions. Do not redraw, restyle or resize the product.",
      "Match the new background's perspective, depth of field, contact shadow and lighting direction to the original product so the composite looks like a real photograph.",
      "No people, no text, no labels, no watermark, no extra furniture."
    ]
  }
};

const TOOL_ALIASES = {
  photography: "product-photography",
  product: "product-photography",
  room: "room-designer",
  "room-designer": "room-designer",
  reference: "reference-transformation",
  "360": "product-360",
  "product-360": "product-360",
  background: "background-editor",
  "background-editor": "background-editor"
};

const SAFE_SETTINGS = new Set([
  "roomType", "style", "palette", "customColor", "budget", "roomSize",
  "furniture", "lighting", "materials", "naturalLight", "furnitureDensity",
  "keep", "remove", "background", "surface", "mood", "atmosphere",
  "camera", "notes", "aspectRatio", "imageSize",
  // Structured room-design fields (source of truth for geometry).
  "roomWidth", "roomLength", "roomHeight", "dimensionUnit", "viewMode", "selectedRoom"
]);

function toolDefinition(tool) {
  const key = TOOL_ALIASES[String(tool || "").trim().toLowerCase()] || String(tool || "").trim().toLowerCase();
  return TOOLS[key] ? { key, ...TOOLS[key] } : null;
}

function cleanText(value, max = 2000) {
  const text = String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return text ? text.slice(0, max) : "";
}

function cleanSettings(raw) {
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw || "{}"); } catch { value = {}; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!SAFE_SETTINGS.has(key)) continue;
    if (entry === null || ["string", "number", "boolean"].includes(typeof entry)) {
      clean[key] = typeof entry === "string" ? entry.slice(0, 500) : entry;
    }
  }
  if ("dimensionUnit" in clean) {
    clean.dimensionUnit = normalizeDimensionUnit(clean.dimensionUnit);
  }
  return clean;
}

function normalizeDimensionUnit(value) {
  return String(value || "").trim().toLowerCase() === "cm" ? "cm" : "m";
}

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function formatDimension(value, unit) {
  const n = finiteNumber(value);
  if (n === null || n <= 0) return "";
  const rounded = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  return `${rounded} ${normalizeDimensionUnit(unit)}`.trim();
}

function normalizeWallLabel(value) {
  const text = cleanText(value, 60);
  if (!text) return "unspecified";
  const lower = text.toLowerCase();
  if (/front|bottom/.test(lower)) return "Front wall";
  if (/back|rear|top/.test(lower)) return "Back wall";
  if (/left/.test(lower)) return "Left wall";
  if (/right/.test(lower)) return "Right wall";
  return text.slice(0, 40);
}

function normalizePositionLabel(value) {
  const text = cleanText(value, 60);
  if (!text) return "unspecified";
  return text.toLowerCase();
}

function normalizeOpeningWidth(value, unit = "m") {
  const targetUnit = normalizeDimensionUnit(unit);
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return formatDimension(value, targetUnit);
  }
  const text = cleanText(value, 60);
  if (!text) return "unspecified";
  const feetMatch = text.match(/^(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')\b/i);
  if (feetMatch) {
    const feet = Number(feetMatch[1]);
    if (Number.isFinite(feet) && feet > 0) {
      const converted = targetUnit === "cm" ? Math.round(feet * 30.48) : Math.round(feet * 0.3048 * 100) / 100;
      return `${converted} ${targetUnit}`;
    }
  }
  const metricMatch = text.match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|cm|centimeter|centimeters)?$/i);
  if (metricMatch) {
    const amount = Number(metricMatch[1]);
    const rawUnit = String(metricMatch[2] || "").toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      if (rawUnit.startsWith("cm") && targetUnit === "m") return `${Math.round((amount / 100) * 100) / 100} m`;
      if (rawUnit.startsWith("m") && targetUnit === "cm") return `${Math.round(amount * 100)} cm`;
      return `${Number.isInteger(amount) ? amount : Math.round(amount * 100) / 100} ${rawUnit ? (rawUnit.startsWith("cm") ? "cm" : "m") : targetUnit}`;
    }
  }
  return text;
}

function normalizeOpeningEntry(entry, unit = "m") {
  if (!entry || typeof entry !== "object") return null;
  const wall = normalizeWallLabel(entry.wall);
  const position = normalizePositionLabel(entry.position);
  const location = cleanText(entry.location, 120) || (wall !== "unspecified" || position !== "unspecified" ? `${position} of ${wall}` : "");
  const width = normalizeOpeningWidth(entry.width, unit);
  if (wall === "unspecified" && position === "unspecified" && width === "unspecified" && !location) return null;
  return { wall, position, location, width };
}

function normalizeDetectedOpenings(raw, unit = "m") {
  const targetUnit = normalizeDimensionUnit(unit);
  const sourceObj = raw && typeof raw === "object" ? raw : {};
  const doors = (Array.isArray(sourceObj.doors) ? sourceObj.doors : [])
    .map(item => normalizeOpeningEntry(item, targetUnit))
    .filter(Boolean)
    .slice(0, 12);
  const windows = (Array.isArray(sourceObj.windows) ? sourceObj.windows : [])
    .map(item => normalizeOpeningEntry(item, targetUnit))
    .filter(Boolean)
    .slice(0, 16);
  return {
    analyzed: Boolean(sourceObj.analyzed),
    source: cleanText(sourceObj.source, 40) || "none",
    roomBoundary: (Array.isArray(sourceObj.room_boundary) ? sourceObj.room_boundary : [])
      .map(point => ({ x: Number(point?.x), y: Number(point?.y) }))
      .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y)
        && point.x >= 0 && point.x <= 1000 && point.y >= 0 && point.y <= 1000)
      .slice(0, 24),
    doors,
    windows,
    notes: cleanText(sourceObj.notes, 400)
  };
}

function parseFloorPlanJson(text) {
  const source = String(text || "").trim();
  if (!source) return null;
  const unfenced = source.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    const parsed = JSON.parse(unfenced);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(unfenced.slice(start, end + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

function geminiVisionKey() {
  try {
    return cleanText(getAiSettings().keys.gemini || process.env.GEMINI_API_KEY, 500);
  } catch {
    return cleanText(process.env.GEMINI_API_KEY, 500);
  }
}

function openaiVisionKey() {
  const value = cleanText(process.env.OPENAI_API_KEY, 500);
  return value && value !== "your_private_openai_api_key_here" ? value : "";
}

function buildFloorPlanAnalysisPrompt({ unit = "m", roomWidth = null, roomLength = null, selectedRoom = "" } = {}) {
  const targetUnit = normalizeDimensionUnit(unit);
  const unitLabel = targetUnit === "cm" ? "centimeters (cm)" : "meters (m)";
  const dimParts = [];
  if (finiteNumber(roomWidth) > 0) dimParts.push(`width ${roomWidth} ${targetUnit}`);
  if (finiteNumber(roomLength) > 0) dimParts.push(`length ${roomLength} ${targetUnit}`);
  const dimHint = dimParts.length
    ? ` Known room dimensions: ${dimParts.join(", ")}. Use these to calibrate opening widths accurately.`
    : "";
  const roomHint = cleanText(selectedRoom, 180)
    ? ` Focus only on the user-selected room/area: "${cleanText(selectedRoom, 180)}". Ignore adjoining rooms.`
    : " Analyze the single room shown. If the image contains multiple rooms, identify that a single room was not selected in your notes.";
  return [
    "Analyze the uploaded room image or cropped floor-plan image as architectural source data.",
    "Trace the selected room's visible floor-plan boundary as an ordered polygon of normalized image coordinates from 0 to 1000. Include at least four points when visible; never invent hidden geometry.",
    "If the room boundary cannot be identified reliably, return an empty room_boundary and explain the ambiguity in notes.",
    "For each visible door and window, report:",
    "- wall: 'Front wall', 'Back wall', 'Left wall', or 'Right wall' (for top-down floor plans: bottom edge = Front wall, top edge = Back wall, left edge = Left wall, right edge = Right wall; for perspective photos: facing wall = Back wall, camera wall = Front wall, left/right walls accordingly).",
    "- position: 'left', 'center', 'right', or specific position along that wall.",
    "- location: brief descriptive placement along the wall (e.g. 'right side of front wall').",
    `- width: opening width expressed in ${unitLabel} (read any dimension label on the floor plan if visible, or estimate realistically from wall proportions).`,
    "Return valid JSON only matching { room_boundary: [{ x: number, y: number }], doors: [{ wall, position, location, width }], windows: [{ wall, position, location, width }], notes: string }.",
    roomHint + dimHint
  ].join("\n");
}

async function analyzeWithGemini({ imageBuffer, mimeType, prompt, apiKey, timeoutMs, responseSchema = FLOORPLAN_RESPONSE_SCHEMA }) {
  const baseUrl = String(process.env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const configured = cleanText(process.env.GEMINI_CHAT_MODEL, 120);
  const models = [...new Set([configured, ...DEFAULT_GEMINI_VISION_MODELS].filter(Boolean))];
  for (const model of models) {
    const response = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: imageBuffer.toString("base64") } }
          ]
        }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok) {
      const text = (payload?.candidates?.[0]?.content?.parts || [])
        .map(part => (typeof part?.text === "string" ? part.text : ""))
        .join("\n").trim();
      const parsed = parseFloorPlanJson(text);
      if (parsed) return { parsed, source: `gemini:${model}` };
      return null;
    }
    if (response.status !== 404) return null;
  }
  return null;
}

async function analyzeWithOpenAI({ imageBuffer, mimeType, prompt, apiKey, timeoutMs }) {
  const model = cleanText(process.env.OPENAI_CHAT_MODEL, 120) || "gpt-4.1-mini";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      input: [{
        role: "user",
        content: [
          { type: "input_text", text: prompt },
          { type: "input_image", image_url: `data:${mimeType};base64,${imageBuffer.toString("base64")}` }
        ]
      }]
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) return null;
  const payload = await response.json().catch(() => ({}));
  let text = typeof payload.output_text === "string" ? payload.output_text.trim() : "";
  if (!text) {
    const parts = [];
    for (const item of payload.output || []) {
      for (const content of item.content || []) {
        if ((content.type === "output_text" || content.type === "text") && content.text) parts.push(content.text);
      }
    }
    text = parts.join("\n").trim();
  }
  const parsed = parseFloorPlanJson(text);
  return parsed ? { parsed, source: `openai:${model}` } : null;
}

function clearFloorPlanCache() {
  floorPlanCache.clear();
}

async function analyzeFloorPlan({ image, unit = "m", roomWidth = null, roomLength = null, selectedRoom = "", timeoutMs = 20000, skipCache = false } = {}) {
  const targetUnit = normalizeDimensionUnit(unit);
  const imageBuffer = image?.buffer || image?.image;
  const mimeType = String(image?.mimeType || "image/jpeg").toLowerCase();
  if (!Buffer.isBuffer(imageBuffer) || !imageBuffer.length || !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    return normalizeDetectedOpenings({ analyzed: false, source: "none", doors: [], windows: [] }, targetUnit);
  }

  const geminiKey = geminiVisionKey();
  const openaiKey = openaiVisionKey();
  const chatPref = String(process.env.AI_CHAT_PROVIDER || "auto").trim().toLowerCase();
  const allowOpenAI = Boolean(openaiKey) && (chatPref === "openai" || String(process.env.AI_CHAT_ALLOW_PAID || "") === "1" || !geminiKey);
  const hash = crypto.createHash("sha256").update(imageBuffer).digest("hex");
  const cacheKey = `${hash}|${targetUnit}|${roomWidth || ""}|${roomLength || ""}|${cleanText(selectedRoom, 180)}|${geminiKey ? "g" : ""}${allowOpenAI ? "o" : ""}`;

  if (!skipCache) {
    const cached = floorPlanCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const prompt = buildFloorPlanAnalysisPrompt({ unit: targetUnit, roomWidth, roomLength, selectedRoom });
  let outcome = null;

  if (geminiKey && chatPref !== "openai") {
    try {
      outcome = await analyzeWithGemini({ imageBuffer, mimeType, prompt, apiKey: geminiKey, timeoutMs });
    } catch (error) {
      console.warn("[HFD][AI Studio] Floor-plan Gemini analysis skipped:", error.message);
    }
  }

  if (!outcome && allowOpenAI) {
    try {
      outcome = await analyzeWithOpenAI({ imageBuffer, mimeType, prompt, apiKey: openaiKey, timeoutMs });
    } catch (error) {
      console.warn("[HFD][AI Studio] Floor-plan OpenAI analysis skipped:", error.message);
    }
  }

  if (!outcome?.parsed) {
    return normalizeDetectedOpenings({ analyzed: false, source: "image-prompt-fallback", doors: [], windows: [] }, targetUnit);
  }

  const result = normalizeDetectedOpenings({
    analyzed: true,
    source: outcome.source,
    room_boundary: outcome.parsed.room_boundary,
    doors: outcome.parsed.doors,
    windows: outcome.parsed.windows,
    notes: outcome.parsed.notes
  }, targetUnit);

  if (!skipCache) {
    if (floorPlanCache.size >= 50) {
      const oldest = floorPlanCache.keys().next().value;
      if (oldest) floorPlanCache.delete(oldest);
    }
    floorPlanCache.set(cacheKey, { value: result, expiresAt: Date.now() + FLOORPLAN_CACHE_TTL_MS });
  }
  return result;
}

function roomSpec(settings = {}, detectedOpenings = null) {
  const unit = normalizeDimensionUnit(settings.dimensionUnit);
  const width = finiteNumber(settings.roomWidth);
  const length = finiteNumber(settings.roomLength);
  const height = finiteNumber(settings.roomHeight);
  const spec = {
    width,
    length,
    height,
    unit,
    widthLabel: formatDimension(width, unit),
    lengthLabel: formatDimension(length, unit),
    heightLabel: formatDimension(height, unit)
  };
  if (detectedOpenings && (detectedOpenings.doors?.length || detectedOpenings.windows?.length || detectedOpenings.notes)) {
    const normalized = normalizeDetectedOpenings(detectedOpenings, unit);
    if (normalized.doors.length) spec.doors = normalized.doors;
    if (normalized.windows.length) spec.windows = normalized.windows;
    if (normalized.notes) spec.openingNotes = normalized.notes;
  }
  return spec;
}

function hasRoomSpec(settings = {}, detectedOpenings = null) {
  const spec = roomSpec(settings, detectedOpenings);
  return Boolean(spec.widthLabel || spec.lengthLabel || spec.heightLabel || spec.doors?.length || spec.windows?.length);
}

function formatRoomSpec(settings = {}, detectedOpenings = null, options = {}) {
  const spec = roomSpec(settings, detectedOpenings);
  const lines = [];
  if (spec.widthLabel || spec.lengthLabel || spec.heightLabel) {
    lines.push(`Room dimensions (exact, user-supplied): width ${spec.widthLabel || "not specified"}, length ${spec.lengthLabel || "not specified"}, ceiling height ${spec.heightLabel || "not specified"}.`);
    if (spec.width && spec.length) {
      const ratio = Math.round((spec.length / spec.width) * 100) / 100;
      lines.push(`Room proportion: length/width ratio ${ratio}. Keep this proportion exact; do not stretch or resize the room.`);
    }
  }
  if (spec.doors?.length) {
    spec.doors.forEach((door, index) => {
      const detail = door.location && door.location !== door.position ? ` (${door.location})` : "";
      lines.push(`Door ${index + 1} in the source image: wall ${door.wall}, position ${door.position}${detail}, width ${door.width}. Keep on this wall, position and width.`);
    });
  }
  if (spec.windows?.length) {
    spec.windows.forEach((win, index) => {
      const detail = win.location && win.location !== win.position ? ` (${win.location})` : "";
      lines.push(`Window ${index + 1} in the source image: wall ${win.wall}, position ${win.position}${detail}, width ${win.width}. Keep on this wall, position and width.`);
    });
  }
  if (detectedOpenings?.roomBoundary?.length >= 4) {
    lines.push(`Selected room boundary polygon in source-image coordinates (0-1000): ${detectedOpenings.roomBoundary.map(point => `(${point.x}, ${point.y})`).join(" -> ")}. Preserve this footprint; do not extend it into adjacent rooms.`);
  }
  if (spec.openingNotes) {
    lines.push(`Openings noted in the source image: ${spec.openingNotes}`);
  }
  if (options.hasSourceImage && !(spec.doors?.length || spec.windows?.length)) {
    lines.push("Doors and windows visible in the source image: Preserve any visible doors, windows and openings exactly as shown. Do not add, move, resize or remove structural openings.");
  }
  if (!lines.length) return "";
  return ["ROOM SPEC (authoritative):", ...lines.map(line => `- ${line}`)].join("\n");
}

function productSummary(product, colorName, selectedSize = null) {
  if (!product) return null;
  const attrs = product.attributes || {};
  const variants = Array.isArray(attrs.color_variants) ? attrs.color_variants : [];
  const colours = Array.isArray(attrs.colors) ? attrs.colors : [];
  const variant = colorName
    ? variantFor(product, colorName)
    : variants.find(item => item?.active !== false && (item?.image || (Array.isArray(item?.images) && item.images.length)));
  const colour = variant || colours.find(item => String(item?.name || "").toLowerCase() === String(colorName || "").toLowerCase());
  const sizeVariant = typeof selectedSize === "object" && selectedSize
    ? selectedSize
    : sizeVariantFor(product, selectedSize);
  const sizeDimensions = sizeVariant
    ? ["width_cm", "depth_cm", "height_cm"]
      .map(key => Number(sizeVariant[key]))
      .filter(value => Number.isFinite(value) && value > 0)
      .join(" x ")
    : "";
  const dimensions = cleanText(
    sizeDimensions ? `${sizeDimensions} cm` : (attrs.dimensions || attrs.size || attrs.sizes?.[0] || ""),
    180
  );
  const material = cleanText(attrs.material || attrs.materials || "", 180);
  const image = variant?.image
    || (Array.isArray(variant?.images) ? variant.images[0] : "")
    || product.image_url
    || (Array.isArray(product.images) ? product.images[0] : "")
    || (Array.isArray(attrs.images) ? attrs.images[0] : "");
  const price = sizeVariant?.price ?? variant?.price ?? product.price ?? 0;
  return {
    id: product.id,
    name: cleanText(product.name, 200),
    category: product.category || "",
    subcategory: attrs.subcategory || "",
    colorName: cleanText(colour?.name || colorName || "", 80),
    hex: /^#[0-9a-f]{6}$/i.test(String(colour?.hex || "")) ? colour.hex : "",
    image: cleanText(image, 2000),
    sizeVariantId: sizeVariant ? String(sizeVariant.id || "") : "",
    sizeLabel: cleanText(sizeVariant?.label || sizeVariant?.name || "", 100),
    price: Number(price || 0),
    currency: product.currency || "EGP",
    sku: product.sku || attrs.sku || "",
    dimensions,
    material,
    description: cleanText(product.description || "", 220)
  };
}

function uniqueReferenceCandidates(candidates, limit = 6) {
  const max = Math.floor(Math.max(0, Math.min(6, Number(limit) || 0)));
  if (!max) return [];
  const seen = new Set();
  const selected = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const url = cleanText(candidate?.url, 2000);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    selected.push({ ...candidate, url });
    if (selected.length >= max) break;
  }
  return selected;
}

function variantFor(product, colorName) {
  const variants = Array.isArray(product?.attributes?.color_variants) ? product.attributes.color_variants : [];
  if (!colorName) return null;
  return variants.find(item => item?.active !== false && String(item?.name || "").toLowerCase() === String(colorName).toLowerCase()) || null;
}

function sizeVariantFor(product, sizeVariantId) {
  const attrs = product?.attributes || {};
  const variants = Array.isArray(product?.size_variants) && product.size_variants.length
    ? product.size_variants
    : (Array.isArray(product?.sizeVariants) && product.sizeVariants.length
      ? product.sizeVariants
      : (Array.isArray(attrs.size_variants) ? attrs.size_variants : []));
  if (!sizeVariantId) return null;
  return variants.find((variant, index) => variant?.available !== false
    && String(variant?.id || `size-${index + 1}`) === String(sizeVariantId)) || null;
}

function parseProductSelections(value, fallbackIds, fallbackColors) {
  const parseValue = input => {
    if (typeof input !== "string") return input;
    try { return JSON.parse(input); } catch { return input; }
  };
  const colorsValue = parseValue(fallbackColors);
  const colors = colorsValue && typeof colorsValue === "object" && !Array.isArray(colorsValue) ? colorsValue : {};
  let entries = parseValue(value);
  if (!Array.isArray(entries)) {
    const rawIds = parseValue(fallbackIds);
    const ids = Array.isArray(rawIds)
      ? rawIds
      : String(rawIds || "").split(",");
    entries = ids.map(id => ({ id, color: colors[String(id || "").trim()] || "" }));
  }
  const seen = new Set();
  return entries.flatMap(entry => {
    const id = cleanText(entry?.id, 120);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{
      id,
      color: cleanText(entry?.color || entry?.colorName || colors[id] || "", 80),
      sizeVariantId: cleanText(entry?.sizeVariantId || entry?.size_variant_id || "", 120)
    }];
  }).slice(0, 4);
}

async function readLocalImage(reference, siteRoot) {
  const pathname = decodeURIComponent(new URL(reference, "http://localhost").pathname);
  const filePath = path.resolve(siteRoot, `.${pathname}`);
  if (filePath !== siteRoot && !filePath.startsWith(siteRoot + path.sep)) {
    throw Object.assign(new Error("The product image path is outside the website folder."), { status: 400 });
  }
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size > MAX_REFERENCE_BYTES) {
    throw Object.assign(new Error("The product image could not be read."), { status: 404 });
  }
  return fs.promises.readFile(filePath);
}

function isPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "[::1]") return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const match = host.match(/^172\.(\d{1,3})\./);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
}

async function downloadImage(reference, { siteRoot, timeoutMs = 20000, headers = {} } = {}) {
  const url = String(reference || "").trim();
  if (!url) throw Object.assign(new Error("A product image reference is required."), { status: 400 });
  if (/^(images\/|\/)/i.test(url) && !/^\/\//.test(url)) {
    return readLocalImage(url, siteRoot);
  }
  let parsed;
  try { parsed = new URL(url); } catch {
    throw Object.assign(new Error("The product image URL is invalid."), { status: 400 });
  }
  if (!["http:", "https:"].includes(parsed.protocol) || isPrivateHost(parsed.hostname)) {
    throw Object.assign(new Error("The product image URL is not a public http(s) address."), { status: 400 });
  }
  const response = await fetch(parsed.href, {
    redirect: "follow",
    headers: { "User-Agent": "HFD-AI-Studio/1.0", "Accept": "image/*", ...headers },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw Object.assign(new Error(`The product image could not be downloaded (HTTP ${response.status}).`), { status: 422 });
  const finalUrl = new URL(response.url || parsed.href);
  if (!["http:", "https:"].includes(finalUrl.protocol) || isPrivateHost(finalUrl.hostname)) {
    throw Object.assign(new Error("The product image redirected to a private address."), { status: 400 });
  }
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_REFERENCE_BYTES) throw Object.assign(new Error("The product image is larger than 15 MB."), { status: 413 });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw Object.assign(new Error("The product image was empty."), { status: 422 });
  if (buffer.length > MAX_REFERENCE_BYTES) throw Object.assign(new Error("The product image is larger than 15 MB."), { status: 413 });
  return buffer;
}

function detectImageMime(buffer) {
  if (!buffer || !buffer.length) return "";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return "image/bmp";
  if (buffer.length >= 4 && ((buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 42 && buffer[3] === 0)
    || (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0 && buffer[3] === 42))) return "image/tiff";
  if (buffer.subarray(0, 5).toString("ascii").toUpperCase() === "%PDF-") return "application/pdf";
  const dwgVersion = buffer.subarray(0, 6).toString("ascii").trim();
  if (/^AC(?:1[0-9]{3}|2[0-9]{3})/.test(dwgVersion)) return "image/vnd.dwg";
  const dxfHead = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("utf8");
  if (/^(?:[ \t]*\r?\n)?(?:0|999)\r?\n(?:SECTION|TABLE|LAYER|ENTITIES)/i.test(dxfHead)
    || dxfHead.includes("\n$ACADVER\n")) return "application/dxf";
  if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp") {
    const brand = buffer.toString("ascii", 8, 12).toLowerCase();
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return "image/heic";
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 512)).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return "";
}

function validateGeneratedImage(data, mimeType) {
  const buffer = Buffer.from(String(data || ""), "base64");
  const detectedMime = detectImageMime(buffer);
  if (!detectedMime || !["image/jpeg", "image/png", "image/webp"].includes(detectedMime)) {
    throw Object.assign(new Error("The image provider did not return a usable image file."), { status: 502 });
  }
  if (mimeType && mimeType !== detectedMime) {
    throw Object.assign(new Error("The image provider returned an image with an inconsistent file type."), { status: 502 });
  }
  return detectedMime;
}

async function prepareReference(buffer, mimeType) {
  if (!buffer || !buffer.length) throw Object.assign(new Error("One of the reference images is empty."), { status: 400 });
  const detected = detectImageMime(buffer) || String(mimeType || "").toLowerCase();
  if (!IMAGE_MIME.has(detected) && detected !== "image/svg+xml") {
    throw Object.assign(new Error("Unsupported reference file. Use JPG, PNG, WebP, HEIC, PDF, DWG or DXF."), { status: 415 });
  }
  let output = buffer;
  let type = detected;
  let converted = false;
  let documentAnalysis = null;
  if (["application/pdf", "application/acad", "application/x-dwg", "image/vnd.dwg", "drawing/dwg", "image/vnd.dxf", "application/dxf"].includes(detected)) {
    const rendered = await processDocument(buffer, detected, "");
    if (!rendered.buffer) throw Object.assign(new Error(`The ${rendered.format} file could not be rendered.`), { status: 415 });
    output = rendered.buffer;
    type = "image/jpeg";
    converted = true;
    documentAnalysis = {
      format: rendered.format,
      pageCount: rendered.pageCount,
      text: rendered.text,
      textPages: rendered.textPages,
      annotations: rendered.annotations,
      entityCounts: rendered.entityCounts,
      layers: rendered.layers,
      dimensions: rendered.dimensions,
      measurementsFound: rendered.measurementsFound,
      metadata: rendered.metadata,
      parserStats: rendered.parserStats
    };
  }
  try {
    const sharp = require("sharp");
    const meta = detected === "image/svg+xml" ? { width: 1600, height: 1600 } : await sharp(buffer).metadata();
    const oversized = buffer.length > MAX_INLINE_BYTES * 0.9 || (meta.width || 0) > 2048 || (meta.height || 0) > 2048;
    if (oversized || !["image/jpeg", "image/png", "image/webp"].includes(type)) {
      output = await sharp(buffer, { density: 180 }).rotate()
        .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      type = "image/jpeg";
      converted = true;
    }
  } catch (error) {
    if (type === "image/heic" || type === "image/svg+xml") {
      throw Object.assign(new Error("That product image could not be decoded on this server. Upload JPG, PNG or WebP."), { status: 415 });
    }
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(type)) {
    throw Object.assign(new Error("Unsupported reference image. Use JPG, PNG or WebP."), { status: 415 });
  }
  return { buffer: output, mimeType: type, converted, documentAnalysis };
}

function formatSettings(settings) {
  const hidden = new Set(["roomWidth", "roomLength", "roomHeight", "dimensionUnit", "viewMode"]);
  return Object.entries(settings)
    .filter(([key, value]) => !hidden.has(key) && value !== "" && value !== null && value !== undefined && value !== false)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join("; ");
}

function viewInstruction(viewMode) {
  const mode = String(viewMode || "front").toLowerCase();
  if (mode === "top" || mode === "top-down" || mode === "plan") {
    return "CAMERA CONSTRAINT (mandatory): TRUE OVERHEAD, 90-DEGREE BIRD'S-EYE TOP-DOWN PLAN VIEW. The camera looks straight down at the floor; no horizon and no eye-level perspective. Show the same room footprint, wall/door/window locations, and selected furniture in the same positions. Keep proportions consistent with the supplied room dimensions. Do not create a different room.";
  }
  if (mode === "side") {
    return "CAMERA CONSTRAINT (mandatory): SIDE-FACING ELEVATION VIEW of the same room, with the camera facing the side wall rather than looking down or from the front. Show the same room proportions, selected furniture in the same positions, and openings on the visible wall. Do not create a different room.";
  }
  if (mode === "front") {
    return "CAMERA CONSTRAINT (mandatory): FRONT-FACING EYE-LEVEL VIEW of the same room. Do not use a top-down or side elevation view. Preserve the same room dimensions, layout, openings and selected furniture placement. Do not create a different room.";
  }
  return "";
}

function composePrompt(tool, { prompt, settings, product, products, colorName, viewLabels, detectedOpenings, hasSourceImage, documentAnalysis }) {
  const parts = [TOOLS[tool].instruction.join("\n")];
  const room = formatRoomSpec(settings, detectedOpenings, { hasSourceImage });
  if (room && tool === "room-designer") parts.push(room);
  if (tool === "room-designer" && settings?.selectedRoom) {
    parts.push(`SELECTED ROOM (use only this area of the source reference): ${cleanText(settings.selectedRoom, 180)}.`);
  }
  const view = viewInstruction(settings?.viewMode);
  if (view) parts.push(view);

  const productLines = (Array.isArray(products) && products.length ? products : (product ? [product] : [])).filter(Boolean);
  if (productLines.length) {
    parts.push("SELECTED HFD CATALOGUE PRODUCTS (use these exact products; do not substitute). HFD catalogue product reference:");
    productLines.forEach((item, index) => {
      const lines = [
        `${index + 1}. ${item.name || "HFD product"}`,
        item.id ? `Product ID: ${item.id}` : "",
        item.sku ? `SKU: ${item.sku}` : "",
        item.category ? `Category: ${item.category}` : "",
        item.sizeLabel ? `Selected size: ${item.sizeLabel}` : "",
        item.dimensions ? `Dimensions: ${item.dimensions}` : "",
        item.material ? `Material/finish: ${item.material}` : "",
        item.colorName ? `Selected colour/variant: ${item.colorName}` : (colorName ? `Selected colour/variant: ${colorName}` : ""),
        item.name ? `Name: ${item.name}` : "",
        (item.colorName || colorName) ? `Requested colour: ${item.colorName || colorName}` : "",
        item.description ? `Product description: ${item.description}` : ""
      ].filter(Boolean);
      parts.push(lines.join("\n"));
    });
    parts.push("Use the listed HFD product IDs, names, selected colours, sizes, dimensions and materials as design constraints. Do not substitute another product. Visual fidelity depends on the active image provider and may be approximate.");
  }

  const formatted = formatSettings(settings);
  if (formatted) parts.push(`Client settings: ${formatted}.`);
  if (documentAnalysis) {
    const analysisLines = [
      `UPLOADED ${cleanText(documentAnalysis.format, 20).toUpperCase()} DRAWING/DOCUMENT ANALYSIS (authoritative parsed source data):`,
      documentAnalysis.text ? `Extracted text and annotations:\n${cleanText(documentAnalysis.text, 6000)}` : "",
      documentAnalysis.measurementsFound?.length ? `Extracted measurements: ${documentAnalysis.measurementsFound.slice(0, 500).join(", ")}` : "",
      documentAnalysis.dimensions?.length ? `Dimension entities: ${documentAnalysis.dimensions.slice(0, 300).map(item => `${item.text || item.measurement || ""}${item.layer ? ` [${item.layer}]` : ""}`).filter(Boolean).join("; ")}` : "",
      documentAnalysis.layers?.length ? `CAD layers: ${documentAnalysis.layers.slice(0, 300).join(", ")}` : "",
      documentAnalysis.metadata ? `Document/CAD metadata: ${JSON.stringify(documentAnalysis.metadata).slice(0, 3000)}` : ""
    ].filter(Boolean);
    parts.push(analysisLines.join("\n"));
  }
  if (prompt) parts.push(`Client brief: ${cleanText(prompt, 2000)}`);
  if (viewLabels?.length) parts.push(`Required view panels: ${viewLabels.join(", ")}.`);
  return parts.join("\n\n").slice(0, 14000);
}

function safeFileName(name, fallback = "image") {
  const base = String(name || fallback).replace(/\.[a-z0-9]+$/i, "").replace(/[^a-z0-9._-]+/gi, "-").slice(0, 60);
  return base || fallback;
}

function extensionFor(mimeType) {
  if (/png/i.test(mimeType)) return "png";
  if (/webp/i.test(mimeType)) return "webp";
  return "jpg";
}

async function uploadBuffer(supabase, bucket, objectPath, buffer, contentType, { upsert = false } = {}) {
  const { error } = await supabase.storage.from(bucket).upload(objectPath, buffer, {
    upsert,
    cacheControl: "31536000",
    contentType
  });
  if (error) throw error;
  return objectPath;
}

async function signedUrl(supabase, bucket, objectPath, expires = 3600) {
  if (!objectPath) return "";
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(objectPath, expires);
  if (error || !data?.signedUrl) return "";
  return data.signedUrl;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runner() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return results;
}

function storagePathFromPublicUrl(url, bucket) {
  const text = String(url || "");
  if (!text) return "";
  const marker = `/storage/v1/object/public/${bucket}/`;
  const idx = text.indexOf(marker);
  if (idx < 0) return "";
  try { return decodeURIComponent(text.slice(idx + marker.length).split("?")[0]); } catch { return ""; }
}

async function persistCreation({ supabase, user, tool, title, prompt, model, product, colorName, references, generated, metadata, parentId, views, performanceContext, creationId = "" }) {
  const stamp = Date.now();
  const id = String(creationId || crypto.randomUUID());
  if (creationId) {
    const { data: existing, error } = await supabase.from("ai_creations")
      .select("*").eq("id", id).eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (existing) return hydrateCreation(supabase, existing);
  }
  const folder = creationId
    ? `${user.id}/${tool}/${id}`
    : `${user.id}/${tool}/${stamp}-${id.slice(0, 8)}`;
  const bucket = AI_BUCKET;
  const uploadOptions = creationId ? { upsert: true } : undefined;
  const referencePaths = [];
  await AIUsage.measure(performanceContext, "storage_upload_references", async () => {
    for (let index = 0; index < references.length; index += 1) {
      const reference = references[index];
      const objectPath = `${folder}/reference-${index + 1}.${extensionFor(reference.mimeType)}`;
      await uploadBuffer(supabase, bucket, objectPath, reference.buffer, reference.mimeType, uploadOptions);
      referencePaths.push(objectPath);
    }
  });
  const generatedPath = `${folder}/result.${extensionFor(generated.mimeType)}`;
  await AIUsage.measure(performanceContext, "storage_upload_generated_result", () =>
    uploadBuffer(supabase, bucket, generatedPath, Buffer.from(generated.data, "base64"), generated.mimeType, uploadOptions)
  );

  const metadataNext = { ...(metadata || {}) };
  if (Array.isArray(views) && views.length) {
    metadataNext.views = [];
    await AIUsage.measure(performanceContext, "storage_upload_generated_views", async () => {
      for (let index = 0; index < views.length; index += 1) {
        const view = views[index];
        const objectPath = `${folder}/view-${index + 1}-${safeFileName(view.label, "view")}.jpg`;
        await uploadBuffer(supabase, bucket, objectPath, view.buffer, view.mimeType || "image/jpeg", uploadOptions);
        metadataNext.views.push({ label: view.label, note: view.labelNote || view.note || "", path: objectPath });
      }
    });
  }

  const record = {
    id,
    user_id: user.id,
    parent_id: parentId || null,
    tool,
    title: cleanText(title, 160) || `${toolDefinition(tool)?.label || "HFD AI creation"}`,
    prompt: cleanText(prompt, 4000),
    product_id: product?.id ? String(product.id) : null,
    product_name: product?.name || null,
    product_color: cleanText(colorName, 80) || null,
    model,
    status: "complete",
    reference_paths: referencePaths,
    generated_path: generatedPath,
    generated_mime: generated.mimeType,
    metadata: metadataNext,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  const data = await AIUsage.measure(performanceContext, "database_insert_creation", async () => {
    const result = await supabase.from("ai_creations").insert(record).select("*").single();
    if (result.error) throw result.error;
    return result.data;
  });
  return AIUsage.measure(performanceContext, "hydrate_generated_result", () => hydrateCreation(supabase, data, bucket));
}

async function hydrateCreation(supabase, row, bucket = AI_BUCKET) {
  if (!row) return null;
  const metadata = row.metadata || {};
  const referencePaths = Array.isArray(row.reference_paths) ? row.reference_paths : [];
  const viewRecords = Array.isArray(metadata.views) ? metadata.views : [];
  const signedUrls = await mapLimit([
    ...referencePaths,
    row.generated_path,
    ...viewRecords.map(view => view.path)
  ], 4, objectPath => signedUrl(supabase, bucket, objectPath));
  const referenceUrls = signedUrls.slice(0, referencePaths.length);
  const generatedUrl = signedUrls[referencePaths.length] || "";
  const views = viewRecords.map((view, index) => ({
    ...view,
    url: signedUrls[referencePaths.length + 1 + index] || ""
  }));
  return {
    id: row.id,
    parentId: row.parent_id,
    tool: row.tool,
    title: row.title,
    prompt: row.prompt,
    productId: row.product_id,
    productName: row.product_name,
    productColor: row.product_color,
    model: row.model,
    status: row.status,
    referencePaths: row.reference_paths || [],
    referenceUrls,
    generatedPath: row.generated_path,
    generatedMime: row.generated_mime,
    generatedUrl,
    views,
    metadata,
    createdAt: row.created_at
  };
}

async function listCreations({ supabase, userId, tool, limit = 40, performanceContext }) {
  let query = supabase.from("ai_creations")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(Math.min(Math.max(Number(limit) || 40, 1), 100));
  if (tool) query = query.eq("tool", tool);
  const data = await AIUsage.measure(performanceContext, "database_list_creations", async () => {
    const result = await query;
    if (result.error) throw result.error;
    return result.data;
  });
  return AIUsage.measure(performanceContext, "hydrate_saved_designs", () =>
    mapLimit(data || [], 4, row => hydrateCreation(supabase, row))
  );
}

async function getCreation({ supabase, userId, id, performanceContext }) {
  const data = await AIUsage.measure(performanceContext, "database_get_creation", async () => {
    const result = await supabase.from("ai_creations")
      .select("*").eq("id", id).eq("user_id", userId).maybeSingle();
    if (result.error) throw result.error;
    return result.data;
  });
  return data
    ? AIUsage.measure(performanceContext, "hydrate_saved_design", () => hydrateCreation(supabase, data))
    : null;
}

async function deleteCreation({ supabase, userId, id }) {
  const { data, error } = await supabase.from("ai_creations")
    .select("id,reference_paths,generated_path").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const paths = [...(data.reference_paths || []), data.generated_path].filter(Boolean);
  if (paths.length) await supabase.storage.from(AI_BUCKET).remove(paths).catch(() => {});
  const { error: deleteError } = await supabase.from("ai_creations").delete().eq("id", id).eq("user_id", userId);
  if (deleteError) throw deleteError;
  return true;
}

async function splitContactSheet(buffer, labels) {
  try {
    const sharp = require("sharp");
    const meta = await sharp(buffer).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (!width || !height) return [];
    const columns = 3, rows = 2;
    const tileWidth = Math.floor(width / columns);
    const tileHeight = Math.floor(height / rows);
    const views = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const index = row * columns + column;
        const tile = await sharp(buffer).extract({
          left: column * tileWidth,
          top: row * tileHeight,
          width: tileWidth,
          height: tileHeight
        }).jpeg({ quality: 92 }).toBuffer();
        views.push({
          label: labels[index] || `View ${index + 1}`,
          labelNote: "AI-approximated view",
          buffer: tile,
          mimeType: "image/jpeg"
        });
      }
    }
    return views;
  } catch {
    return [];
  }
}

async function saveViews({ supabase, creationId, userId, tool, views }) {
  const saved = [];
  for (let index = 0; index < views.length; index += 1) {
    const view = views[index];
    const objectPath = `${userId}/${tool}/${creationId}/view-${index + 1}-${safeFileName(view.label, "view")}.jpg`;
    await uploadBuffer(supabase, AI_BUCKET, objectPath, view.buffer, "image/jpeg");
    saved.push({ label: view.label, note: view.labelNote, path: objectPath, url: await signedUrl(supabase, AI_BUCKET, objectPath) });
  }
  return saved;
}

module.exports = {
  TOOLS,
  AI_BUCKET,
  toolDefinition,
  cleanText,
  cleanSettings,
  normalizeDimensionUnit,
  normalizeDetectedOpenings,
  analyzeFloorPlan,
  clearFloorPlanCache,
  roomSpec,
  hasRoomSpec,
  formatRoomSpec,
  viewInstruction,
  productSummary,
  parseProductSelections,
  uniqueReferenceCandidates,
  variantFor,
  sizeVariantFor,
  downloadImage,
  detectImageMime,
  validateGeneratedImage,
  prepareReference,
  composePrompt,
  persistCreation,
  hydrateCreation,
  listCreations,
  getCreation,
  deleteCreation,
  signedUrl,
  splitContactSheet,
  saveViews,
  storagePathFromPublicUrl,
  uploadBuffer,
  safeFileName
};
