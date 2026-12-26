"use strict";

const crypto = require("node:crypto");
const DxfParserModule = require("dxf-parser");
const DxfParser = DxfParserModule.DxfParser
  || DxfParserModule.default?.DxfParser
  || (typeof DxfParserModule === "function" ? DxfParserModule : DxfParserModule.default);
const AIProviders = require("./ai-image");
const AISettings = require("./ai-settings");
const AIStudio = require("./ai-studio");
const DesignerCatalog = require("../../assets/js/hfd-designer-catalog");
const {
  classifyRoomLabel,
  deduplicateBoundaryCandidates,
  isUsablePolygon,
  normalizePoint,
  normalizePolygon,
  pointInPolygon,
  polygonArea,
  polygonIsSimple
} = require("./room-geometry");

const BUCKET = process.env.AI_STORAGE_BUCKET || "hfd-ai-private";
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const FLOOR_TYPES = new Set(["image/jpeg", "image/png", "application/pdf", "application/dxf", "image/vnd.dxf"]);
const ROOM_CATEGORIES = new Set([
  "Living Room", "Bedroom", "Master Bedroom", "Dining Room", "Kitchen",
  "Bathroom", "Home Office", "Guest Room", "Kids Room", "Outdoor Space", "Other"
]);
const ROOM_STYLES = new Set([
  "Modern Minimalist", "Contemporary", "Scandinavian", "Modern Luxury", "Japandi",
  "Classic", "Industrial", "Organic Modern", "Other",
  "Modern", "Minimalist", "Bohemian", "Luxury", "Mediterranean", "Traditional", "Art Deco"
]);

function providerDiagnostic(providerId) {
  const provider = String(providerId || "").trim();
  if (!provider) return { provider: "", model: "", apiKeyHint: "none", apiKeySource: "none" };
  const settings = AISettings.getAiSettings();
  const key = settings.keys[provider] || "";
  const source = settings.sources[provider + "Key"] || "none";
  const model = AIProviders.resolveProvider({ images: [{}], providerOverride: provider }).describe().model || "";
  return {
    provider,
    model,
    apiKeyHint: source === "anonymous" ? "anonymous" : (key ? AISettings.keyHint(key) : "none"),
    apiKeySource: source
  };
}
const ROOM_PALETTES = new Set(["Neutral", "Warm", "Cool", "Earthy", "Dark", "Custom"]);
const PALETTE_COLOR_VALUES = {
  Neutral: ["#ece8df", "#c9c1b3", "#9d9588"],
  Warm: ["#f1d2a8", "#c99067", "#7d4f3a"],
  Cool: ["#dce7ea", "#9bb7c2", "#55727d"],
  Earthy: ["#d1c09d", "#92775a", "#53624a"],
  Dark: ["#4b4b46", "#252824", "#10110f"],
  Custom: []
};

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function serviceError(code, message, status = 400) {
  return Object.assign(new Error(message), { status, code });
}

function isMissingDesignerSchema(error) {
  return Boolean(error) && (
    error.code === "PGRST205"
    || error.code === "PGRST204"
    || error.code === "42P01"
    || error.code === "42703"
    || /Could not find the (table|column)|relation .* does not exist|column .* does not exist/i.test(error.message || "")
  );
}

function detectMime(buffer, name = "") {
  if (buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (buffer.subarray(0, 5).toString("ascii").toUpperCase() === "%PDF-") return "application/pdf";
  if (/DXF|SECTION/i.test(buffer.subarray(0, 4096).toString("utf8"))) return "application/dxf";
  const ext = String(name).split(".").pop().toLowerCase();
  return ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "pdf" ? "application/pdf" : ext === "dxf" ? "application/dxf" : "application/octet-stream";
}

async function signedPreview(supabase, path, bucket = BUCKET) {
  if (!supabase || !path) return "";
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
  if (error) throw serviceError("STORAGE_UNAVAILABLE", "A preview could not be opened. Please try again.", 502);
  return data?.signedUrl || "";
}

async function uploadAsset(supabase, userId, projectId, kind, buffer, mime, name, metadata = {}) {
  if (!supabase) throw httpError("Supabase is not configured.", 503);
  const id = crypto.randomUUID();
  const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "application/pdf" ? "pdf" : "dxf";
  const storagePath = `${userId}/designer/${projectId}/${kind}/${id}.${ext}`;
  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, buffer, {
    contentType: mime,
    upsert: false
  });
  if (uploadError) {
    if (/bucket.*not found|not found/i.test(uploadError.message || "")) {
      throw serviceError("STORAGE_UNAVAILABLE", "Designer storage is not configured. Please try again later.", 503);
    }
    throw serviceError("UPLOAD_FAILED", "Your upload could not be saved.", 502);
  }
  const row = {
    id,
    project_id: projectId,
    user_id: userId,
    kind,
    storage_bucket: BUCKET,
    storage_path: storagePath,
    mime_type: mime,
    size_bytes: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
    metadata: { originalName: name, ...metadata }
  };
  const { data, error } = await supabase.from("designer_assets").insert(row).select("*").single();
  if (error) {
    if (isMissingDesignerSchema(error)) {
      throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
    }
    throw serviceError("UPLOAD_FAILED", "Your uploaded file could not be registered.", 500);
  }
  return data;
}

async function watermarkPreview(buffer, mime) {
  if (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") return { buffer, mime };
  try {
    const sharp = require("sharp");
    const image = sharp(buffer);
    const meta = await image.metadata();
    const width = meta.width || 1200;
    const height = meta.height || 900;
    const svg = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><style>.w{font-family:Arial,sans-serif;font-weight:700;fill:white;opacity:.62}</style><text x="${Math.round(width / 2)}" y="${Math.round(height / 2)}" text-anchor="middle" font-size="${Math.max(28, Math.round(width / 18))}" class="w" transform="rotate(-28 ${Math.round(width / 2)} ${Math.round(height / 2)})">HFD DESIGNER PREVIEW</text></svg>`);
    const marked = await image.composite([{ input: svg, blend: "over" }]).jpeg({ quality: 88 }).toBuffer();
    return { buffer: marked, mime: "image/jpeg" };
  } catch {
    return { buffer, mime };
  }
}

function polygonBounds(points) {
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function geometryConfidence(geometry = {}, polygonCount = 0) {
  if (polygonCount > 0) return "detected";
  if ((geometry.vectorGeometrySummary?.elementCount || 0) > 0 || (geometry.boundaryCandidates || []).length > 0) {
    return "geometry-extracted-review-required";
  }
  return "preview-only";
}

function geometryNote(analysis = {}) {
  if (analysis.rooms?.length) {
    return "Detected room boundaries are shown for review. Measurements remain unverified unless a known scale is supplied.";
  }
  if (analysis.geometryConfidence === "geometry-extracted-review-required") {
    return "Vector geometry was extracted, but no reliable room boundary could be confirmed automatically. Review the preview before use.";
  }
  if (analysis.format === "PDF" || analysis.format === "image") {
    return "No reliable room boundaries were detected automatically. The preview is shown for manual review; measurements are unverified.";
  }
  return "No reliable room boundaries were detected automatically. Measurements are unverified.";
}

function normalizeTextRegions(textRegions = [], imageSize = {}) {
  const width = Math.max(1, Number(imageSize.width) || 1);
  const height = Math.max(1, Number(imageSize.height) || 1);
  return (Array.isArray(textRegions) ? textRegions : []).map((region, index) => {
    const left = Number(region?.bounds?.left);
    const top = Number(region?.bounds?.top);
    const right = Number(region?.bounds?.right);
    const bottom = Number(region?.bounds?.bottom);
    if (![left, top, right, bottom].every(Number.isFinite)) return null;
    const center = [(left + right) / 2, (top + bottom) / 2];
    return {
      id: `label-${index + 1}`,
      text: String(region?.text || "").replace(/\s+/g, " ").trim().slice(0, 120),
      center,
      bounds: { left, top, right, bottom },
      normalizedCenter: [center[0] / width, center[1] / height]
    };
  }).filter(item => item && item.text);
}

function candidatePolygonToPixels(candidate = {}, imageSize = {}) {
  const raw = normalizePolygon(candidate.points);
  if (!raw) return null;
  const space = String(candidate?.source?.coordinateSpace || candidate?.coordinateSpace || "").toLowerCase();
  const width = Math.max(1, Number(imageSize.width) || 1);
  const height = Math.max(1, Number(imageSize.height) || 1);
  // document-renderer PDF vector candidates are normalized to a 0-1000 page box.
  if (space.includes("1000")) {
    return raw.map(([x, y]) => [x * width / 1000, y * height / 1000]);
  }
  // DXF/image pixel-space candidates are already in preview pixels (we normalize DXF into preview box).
  return raw;
}

function attachLabelsToCandidates(candidates = [], textRegions = [], imageSize = {}) {
  const labels = normalizeTextRegions(textRegions, imageSize);
  const used = new Set();
  const width = Math.max(1, Number(imageSize.width) || 1);
  const height = Math.max(1, Number(imageSize.height) || 1);
  return (Array.isArray(candidates) ? candidates : []).map((candidate, index) => {
    const polygon = candidatePolygonToPixels(candidate, imageSize);
    if (!polygon || !isUsablePolygon(polygon) || !polygonIsSimple(polygon)) return null;
    const area = polygonArea(polygon);
    if (!area) return null;
    const bounds = polygonBounds(polygon);
    const polygonNorm = polygon.map(([x, y]) => [x / width, y / height]);
    const matches = labels.filter(label => !used.has(label.id)
      && classifyRoomLabel(label.text).category !== "unknown"
      && pointInPolygon(label.normalizedCenter, polygonNorm));
    let selected = null;
    if (matches.length === 1) selected = matches[0];
    else if (matches.length > 1) {
      // Ambiguous: multiple labels inside one polygon -> keep extracted texts but do not guess.
      selected = null;
    }
    if (selected) used.add(selected.id);
    const extractedLabel = selected?.text || (matches.length > 1 ? matches.map(item => item.text).join(" / ").slice(0, 120) : "");
    const classification = classifyRoomLabel(extractedLabel);
    const candidateConfidence = Number(candidate.confidence);
    const reviewRequired = Boolean(candidate.reviewRequired)
      || !selected || matches.length > 1 || classification.labelStatus !== "extracted";
    return {
      id: `room-${index + 1}`,
      name: extractedLabel || `Room ${index + 1}`,
      extractedLabel,
      roomType: extractedLabel ? classification.roomType : "Unlabeled room",
      polygon,
      bounds,
      confidence: Number.isFinite(candidateConfidence)
        ? Math.max(0, Math.min(1, candidateConfidence))
        : (selected ? 0.55 : 0.25),
      reviewRequired,
      uncertainty: candidate.uncertainty || (reviewRequired ? "Confirm this suggested boundary against the original plan." : null),
      labelStatus: matches.length > 1 ? "ambiguous" : (classification.labelStatus || (extractedLabel ? "extracted" : "missing")),
      source: candidate.source || null,
      labelMatches: matches.map(item => ({ text: item.text, center: item.center }))
    };
  }).filter(Boolean);
}

function selectDetectedRooms(candidates = [], imageSize = {}) {
  const normalized = attachLabelsToCandidates(candidates, [], imageSize);
  const areaTotal = Math.max(1, (Number(imageSize.width) || 1) * (Number(imageSize.height) || 1));
  const filtered = normalized.filter(room => {
    const area = polygonArea(room.polygon);
    if (!area) return false;
    const ratio = area / areaTotal;
    // Ignore tiny artifacts and near-page/full-frame outlines.
    if (ratio < 0.0008 || ratio > 0.75) return false;
    if (!polygonIsSimple(room.polygon)) return false;
    return true;
  });
  // Keep larger, more confident rooms first; dedupe was already applied at candidate level.
  filtered.sort((a, b) => (polygonArea(b.polygon) || 0) - (polygonArea(a.polygon) || 0));
  return filtered.slice(0, 30).map((room, index) => ({ ...room, id: `room-${index + 1}`, name: room.extractedLabel || `Room ${index + 1}` }));
}

function recognizedFloorLabel(textRegions = []) {
  for (const region of textRegions || []) {
    const text = String(region?.text || "").replace(/\s+/g, " ").trim();
    const match = text.match(/(ground\s*floor|first\s*floor|second\s*floor|basement|roof\s*floor|mezzanine|duplex)/i);
    if (match) return match[1].replace(/\s+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
  }
  return null;
}

function allRecognizedFloorLabels(textRegions = []) {
  const labels = [];
  for (const region of textRegions || []) {
    const text = String(region?.text || "").replace(/\s+/g, " ").trim();
    const match = text.match(/(ground\s*floor|first\s*floor|second\s*floor|basement|roof\s*floor|mezzanine|duplex)/i);
    if (!match) continue;
    const bounds = region.bounds || {};
    const left = Number(bounds.left) || 0;
    const top = Number(bounds.top) || 0;
    const right = Number(bounds.right) ?? left;
    const bottom = Number(bounds.bottom) ?? top;
    labels.push({
      name: match[1].replace(/\s+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase()),
      center: [(left + right) / 2, (top + bottom) / 2]
    });
  }
  return labels;
}

function roomsFromPdfRender(rendered) {
  const pages = Array.isArray(rendered?.pages) ? rendered.pages : [];
  const page = pages[0] || null;
  const imageSize = rendered?.previewSize || page?.imageSize || { width: 0, height: 0 };
  const sourcePages = pages.length ? pages : [{
    page: 1,
    imageSize,
    textRegions: [],
    boundaryCandidates: rendered?.boundaryCandidates || [],
    previewPlacement: { left: 0, top: 0, scale: 1 }
  }];
  const labeled = [];
  let candidatesBeforeValidation = 0;
  let rejectedByPolygonValidation = 0;
  let rejectedByAreaThreshold = 0;
  for (const sourcePage of sourcePages) {
    const pageSize = sourcePage.imageSize;
    const placement = sourcePage.previewPlacement;
    if (!pageSize || !placement) continue;
    const candidates = deduplicateBoundaryCandidates(sourcePage.boundaryCandidates || []);
    candidatesBeforeValidation += candidates.length;
    const pageRooms = attachLabelsToCandidates(candidates, sourcePage.textRegions || [], pageSize);
    for (const room of pageRooms) {
      const area = polygonArea(room.polygon);
      const areaTotal = Math.max(1, (Number(pageSize.width) || 1) * (Number(pageSize.height) || 1));
      const ratio = area ? area / areaTotal : 0;
      if (!polygonIsSimple(room.polygon)) {
        rejectedByPolygonValidation += 1;
        continue;
      }
      if (!area || ratio < 0.0008 || ratio > 0.75) {
        rejectedByAreaThreshold += 1;
        continue;
      }
      const floorLabels = allRecognizedFloorLabels(sourcePage.textRegions || []);
      let floorName = recognizedFloorLabel(sourcePage.textRegions || []) || `Floor ${sourcePage.page}`;
      if (floorLabels.length > 1) {
        const centroid = room.polygon.reduce((sum, point) => [sum[0] + point[0], sum[1] + point[1]], [0, 0]);
        centroid[0] /= room.polygon.length;
        centroid[1] /= room.polygon.length;
        floorLabels.sort((a, b) =>
          Math.hypot(centroid[0] - a.center[0], centroid[1] - a.center[1])
          - Math.hypot(centroid[0] - b.center[0], centroid[1] - b.center[1]));
        floorName = floorLabels[0].name;
      }
      labeled.push({
        ...room,
        floorName,
        floorId: `floor-${sourcePage.page}-${floorName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
        polygon: room.polygon.map(([x, y]) => [
          Number(placement.left || 0) + x * Number(placement.scale || 1),
          Number(placement.top || 0) + y * Number(placement.scale || 1)
        ]),
        source: {
          ...(room.source || {}),
          page: sourcePage.page,
          sourceCoordinateSpace: room.source?.coordinateSpace || "rendered-page-pixels",
          coordinateSpace: "combined-preview-pixels"
        }
      });
    }
  }
  labeled.sort((a, b) => (polygonArea(b.polygon) || 0) - (polygonArea(a.polygon) || 0));
  const rooms = labeled.slice(0, 30).map((room, index) => ({
    ...room,
    id: `room-${index + 1}`,
    name: room.extractedLabel || `Room ${index + 1}`,
    page: room.source?.page || 1
  }));
  return {
    rooms,
    imageSize,
    page,
    diagnostics: {
      candidatesBeforeValidation,
      rejectedByPolygonValidation,
      rejectedByAreaThreshold,
      finalUsablePolygonCount: rooms.length
    }
  };
}

function parseDxf(buffer) {
  try {
    const text = buffer.toString("utf8");
    const entities = new DxfParser().parseSync(text);
    const lineEntities = (entities.entities || []).filter(entity =>
      ["LINE", "LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "TEXT", "MTEXT", "DIMENSION"].includes(String(entity.type || "").toUpperCase())
    );
    const textEntities = (entities.entities || []).filter(entity => /TEXT|MTEXT/i.test(String(entity.type || "")));
    const textRegions = textEntities.map(entity => {
      const point = entity?.position || entity?.startPoint || entity?.endPoint || null;
      const x = Number(point?.x);
      const y = Number(point?.y);
      const text = String(entity?.text?.value || entity?.text || entity?.string || entity?.contents || "").replace(/\s+/g, " ").trim();
      if (!Number.isFinite(x) || !Number.isFinite(y) || !text) return null;
      return { text, bounds: { left: x - 1, top: y - 1, right: x + 1, bottom: y + 1 } };
    }).filter(Boolean);
    const rawCandidates = [];
    for (const entity of entities.entities || []) {
      const type = String(entity.type || "").toUpperCase();
      if (type !== "LWPOLYLINE" && type !== "POLYLINE") continue;
      const vertices = entity.vertices || [];
      if (vertices.length < 3) continue;
      const points = vertices.map(point => normalizePoint([point.x, point.y]));
      const polygon = normalizePolygon(points);
      if (!polygon || !isUsablePolygon(polygon) || !polygonIsSimple(polygon)) continue;
      rawCandidates.push({ points: polygon, confidence: 0.72, source: { type: "dxf-polyline" } });
    }
    const deduped = deduplicateBoundaryCandidates(rawCandidates);
    // DXF coordinates are drawing units (can be negative / not preview pixels). We keep polygon as [x,y]
    // and also provide a normalized preview box for UI mapping when image size is unavailable.
    const allPoints = deduped.flatMap(candidate => candidate.points || []);
    const bounds = allPoints.length ? polygonBounds(allPoints) : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    const width = Math.max(1, bounds.maxX - bounds.minX);
    const height = Math.max(1, bounds.maxY - bounds.minY);
    const imageSize = { width, height, minX: bounds.minX, minY: bounds.minY, coordinateSpace: "cad-drawing-units" };
    const normalizedCandidates = deduped.map(candidate => ({
      ...candidate,
      points: candidate.points.map(([x, y]) => [x - bounds.minX, height - (y - bounds.minY)])
    }));
    const normalizedTextRegions = textRegions.map(region => ({
      ...region,
      bounds: {
        left: region.bounds.left - bounds.minX,
        right: region.bounds.right - bounds.minX,
        top: height - (region.bounds.bottom - bounds.minY),
        bottom: height - (region.bounds.top - bounds.minY)
      }
    }));
    const rooms = attachLabelsToCandidates(normalizedCandidates, normalizedTextRegions, { width, height })
      .filter(room => polygonIsSimple(room.polygon) && polygonArea(room.polygon))
      .slice(0, 30)
      .map((room, index) => ({ ...room, id: `room-${index + 1}`, name: room.extractedLabel || `Room ${index + 1}` }));
    return {
      supported: true,
      format: "DXF",
      units: entities.tables?.header?.variables?.INSUNITS?.value || null,
      entities: lineEntities.length,
      polygons: rooms.map(room => ({ id: room.id, name: room.name, polygon: room.polygon, confidence: room.confidence, source: "dxf-polyline", roomType: room.roomType, extractedLabel: room.extractedLabel, labelStatus: room.labelStatus, reviewRequired: room.reviewRequired })),
      rooms,
      measurements: { status: "unverified", source: "cad-entities", values: [], note: "DXF units may be present, but room dimensions are not auto-verified." },
      geometryConfidence: geometryConfidence({ boundaryCandidates: rawCandidates }, rooms.length),
      imageSize,
      note: rooms.length
        ? "DXF room boundaries were reconstructed from closed polylines. Review labels and dimensions before use."
        : "DXF geometry was parsed, but no reliable room boundary polylines were detected."
    };
  } catch (error) {
    if (error?.status) throw error;
    throw httpError(`The DXF file could not be parsed: ${error.message}`, 422);
  }
}

async function floorPlanAnalysis({ buffer, mime, name, processDocument, logServer }) {
  if (mime === "application/dxf" || mime === "image/vnd.dxf") {
    const analysis = parseDxf(buffer);
    analysis.note = geometryNote(analysis);
    return analysis;
  }
  if (mime === "application/pdf") {
    const rendered = await processDocument(buffer, mime, name);
    if (!rendered?.buffer) throw httpError("The PDF page could not be rendered.", 422);
    const { rooms, imageSize, page, diagnostics } = roomsFromPdfRender(rendered);
    if (typeof logServer === "function") {
      logServer("info", "HFD PDF room boundary diagnostics", JSON.stringify({
        pageCount: rendered.pageCount || 1,
        roomBoundaryDiagnostics: rendered.roomBoundaryDiagnostics || null,
        finalRoomDiagnostics: diagnostics
      }));
    }
    const analysis = {
      supported: true,
      format: "PDF",
      sourceType: rendered.sourceType || rendered.sourceDetection?.type || "raster",
      sourceDetection: rendered.sourceDetection || null,
      pageCount: rendered.pageCount || 1,
      polygons: rooms.map(room => ({
        id: room.id,
        name: room.name,
        roomType: room.roomType,
        extractedLabel: room.extractedLabel,
        labelStatus: room.labelStatus,
        reviewRequired: room.reviewRequired,
        polygon: room.polygon,
        confidence: room.confidence,
        source: "pdf-vector-boundary"
      })),
      rooms,
      measurements: { status: "unverified", source: "pdf-text", values: Array.isArray(rendered.measurementsFound) ? rendered.measurementsFound.slice(0, 100) : [], note: "Measurements detected from PDF text are unverified and may not correspond to a specific room." },
      geometryConfidence: geometryConfidence(rendered, rooms.length),
      imageSize,
      roomBoundaryDiagnostics: {
        ...(rendered.roomBoundaryDiagnostics || {}),
        final: diagnostics
      },
      previewBuffer: rendered.buffer,
      previewMime: "image/jpeg",
      page: page ? { page: page.page, width: imageSize.width, height: imageSize.height, rotation: page.pageRotation || 0 } : null
    };
    analysis.note = geometryNote(analysis);
    return analysis;
  }
  if (mime === "image/png" || mime === "image/jpeg") {
    const analysis = {
      supported: true,
      format: "image",
      polygons: [],
      rooms: [],
      measurements: { status: "unverified", source: "image-estimate", values: [], note: "No scale was assumed. Select two endpoints of a known dimension before using measurements." },
      geometryConfidence: "preview-only",
      previewBuffer: buffer,
      previewMime: mime,
      imageSize: null
    };
    analysis.note = "Image floor plans are shown for manual review. Automatic room-boundary extraction is not available for raster images in this pipeline.";
    return analysis;
  }
  throw httpError("Unsupported floor-plan format. Use PDF, PNG, JPG, JPEG or DXF.", 415);
}

function createHfdDesignerHandlers({ getSupabase, getAuthUser, readBody, parseMultipart, sendJson, checkOrigin, processDocument, logServer, scheduleTask = setImmediate, generateImage = (...args) => AIProviders.generateImage(...args) }) {
  async function requireUser(req) {
    const supabase = getSupabase();
    const user = await getAuthUser(req, supabase);
    if (!user) throw httpError("Authentication required.", 401);
    if (!supabase) throw httpError("Supabase is not configured.", 503);
    return { supabase, user };
  }

  async function listProjects(req, res) {
    const { supabase, user } = await requireUser(req);
    const { data, error } = await supabase.from("designer_projects").select("*").eq("user_id", user.id).order("created_at", { ascending: false });
    if (error) {
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }
    return sendJson(res, 200, { projects: data || [] });
  }

  async function getProject(req, res, projectId) {
    const { supabase, user } = await requireUser(req);
    const { data: project, error: projectError } = await supabase.from("designer_projects")
      .select("*").eq("id", projectId).eq("user_id", user.id).maybeSingle();
    if (projectError) {
      if (isMissingDesignerSchema(projectError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw projectError;
    }
    if (!project) throw httpError("The saved project could not be found.", 404);

    const [{ data: assets, error: assetsError }, { data: rooms, error: roomsError }] = await Promise.all([
      supabase.from("designer_assets").select("*").eq("project_id", project.id).eq("user_id", user.id).order("created_at", { ascending: false }),
      supabase.from("designer_rooms").select("*").eq("project_id", project.id).eq("user_id", user.id).order("created_at", { ascending: true })
    ]);
    for (const error of [assetsError, roomsError]) {
      if (!error) continue;
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }

    const projectAssets = assets || [];
    const source = projectAssets.find(asset => asset.kind === "floor-plan") || projectAssets.find(asset => asset.kind === "source");
    if (!source) throw httpError("The saved floor plan could not be found.", 404);
    const preview = projectAssets.find(asset => asset.kind === "preview" && asset.metadata?.sourceAssetId === source.id);
    const previewAsset = preview || (source.mime_type.startsWith("image/") ? source : null);
    const previewUrl = previewAsset
      ? await signedPreview(supabase, previewAsset.storage_path, previewAsset.storage_bucket || BUCKET)
      : "";
    const imageSize = source.metadata?.imageSize
      || (rooms || []).find(room => room.metadata?.imageSize)?.metadata.imageSize
      || null;
    const responseAssets = projectAssets.map(asset => ({
      id: asset.id,
      project_id: asset.project_id,
      kind: asset.kind,
      mime_type: asset.mime_type,
      size_bytes: asset.size_bytes,
      metadata: asset.metadata || {},
      signedUrl: asset.id === previewAsset?.id ? previewUrl : ""
    }));

    return sendJson(res, 200, {
      project,
      assets: responseAssets,
      asset: {
        id: source.id,
        project_id: source.project_id,
        kind: source.kind,
        mime_type: source.mime_type,
        size_bytes: source.size_bytes,
        metadata: source.metadata || {},
        signedUrl: source.mime_type.startsWith("image/") ? previewUrl : ""
      },
      previewUrl,
      imageSize,
      rooms: rooms || []
    });
  }

  async function updatePhotoColorPreference(req, res, projectId) {
    if (!checkOrigin(req, res)) return;
    const { supabase, user } = await requireUser(req);
    const body = await readBody(req, 2 * 1024 * 1024);
    let payload;
    try {
      payload = JSON.parse(body && body.length ? body.toString("utf8") : "{}");
    } catch {
      throw httpError("Color preferences must be valid JSON.", 400);
    }
    const preference = payload?.colorPreference;
    if (!preference || typeof preference !== "object" || Array.isArray(preference)) {
      throw httpError("Color preferences must be provided.", 400);
    }
    const palettes = new Set(["Neutral", "Warm", "Cool", "Earthy", "Dark", "Custom"]);
    const validColors = (colors, max) => Array.isArray(colors) && colors.length <= max
      && colors.every(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
    if (!palettes.has(preference.palette)
      || !validColors(preference.paletteColors, 6)
      || !validColors(preference.customColors, 6)) {
      throw httpError("The selected palette or colors are invalid.", 400);
    }
    const { data: project, error: projectError } = await supabase.from("designer_projects")
      .select("*").eq("id", projectId).eq("user_id", user.id).maybeSingle();
    if (projectError) {
      if (isMissingDesignerSchema(projectError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw projectError;
    }
    if (!project) throw httpError("The saved project could not be found.", 404);
    if (project.workflow !== "photo") throw httpError("Photo color preferences only apply to photo projects.", 400);
    const metadata = project.metadata && typeof project.metadata === "object" ? project.metadata : {};
    const { data, error } = await supabase.from("designer_projects").update({
      metadata: {
        ...metadata,
        colorPreference: {
          palette: preference.palette,
          paletteColors: preference.paletteColors,
          customColors: preference.customColors
        }
      },
      updated_at: new Date().toISOString()
    }).eq("id", projectId).eq("user_id", user.id).select("*").single();
    if (error) {
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }
    return sendJson(res, 200, { success: true, project: data });
  }

  async function analyzePhoto(req, res) {
    if (!checkOrigin(req, res)) return;
    const { supabase, user } = await requireUser(req);
    const body = await readBody(req, 20 * 1024 * 1024);
    const { fields, files } = parseMultipart(body, req.headers["content-type"] || "");
    const file = files.image || files.photo;
    if (!file) throw httpError("Upload a room photo.", 400);
    const mime = detectMime(file.buffer, file.originalname);
    if (!PHOTO_TYPES.has(mime)) throw httpError("Use JPG, JPEG, PNG or WebP.", 415);
    const projectId = String(fields.projectId || crypto.randomUUID());
    let project = null;
    const { data: existing, error: existingError } = await supabase.from("designer_projects").select("*").eq("id", projectId).eq("user_id", user.id).maybeSingle();
    if (existingError) {
      if (isMissingDesignerSchema(existingError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw existingError;
    }
    if (existing) project = existing;
    else {
      const { data, error } = await supabase.from("designer_projects").insert({
        id: projectId, user_id: user.id, name: String(fields.name || "Photo design").slice(0, 120), workflow: "photo"
      }).select("*").single();
      if (error) {
        if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw serviceError("PROJECT_CREATE_FAILED", "The Designer project could not be created.", 500);
      }
      project = data;
    }
    const source = await uploadAsset(supabase, user.id, project.id, "source", file.buffer, mime, file.originalname, { workflow: "photo" });
    const analysis = await AIStudio.analyzeFloorPlan({
      image: { buffer: file.buffer, mimeType: mime },
      unit: String(fields.ceilingUnit || fields.unit || "m"),
      selectedRoom: "Other"
    });
    return sendJson(res, 200, {
      success: true,
      asset_id: source.id,
      status: "uploaded",
      project,
      asset: { id: source.id, mimeType: source.mime_type, sizeBytes: source.size_bytes },
      analysis: {
        roomType: "Other",
        confidence: 0,
        source: "photo",
        dimensions: { status: "unverified", source: "none", values: [] },
        elements: analysis || {},
        note: "AI-assisted interpretation is not a verified architectural measurement."
      }
    });
  }

  async function analyzeFloor(req, res) {
    if (!checkOrigin(req, res)) return;
    const { supabase, user } = await requireUser(req);
    const body = await readBody(req, 25 * 1024 * 1024);
    const { fields, files } = parseMultipart(body, req.headers["content-type"] || "");
    const file = files.file || files.floorplan || files.image;
    if (!file) throw httpError("Upload a floor plan.", 400);
    const mime = detectMime(file.buffer, file.originalname);
    const analysis = await floorPlanAnalysis({ buffer: file.buffer, mime, name: file.originalname, processDocument, logServer });
    const projectId = String(fields.projectId || crypto.randomUUID());
    let project = null;
    const { data: existing, error: existingError } = await supabase.from("designer_projects").select("*").eq("id", projectId).eq("user_id", user.id).maybeSingle();
    if (existingError) {
      if (isMissingDesignerSchema(existingError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw existingError;
    }
    if (existing) project = existing;
    else {
      const { data, error } = await supabase.from("designer_projects").insert({
        id: projectId, user_id: user.id, name: String(fields.name || "Floor-plan design").slice(0, 120), workflow: "floor-plan"
      }).select("*").single();
      if (error) {
        if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw serviceError("PROJECT_CREATE_FAILED", "The Designer project could not be created.", 500);
      }
      project = data;
    }
    const source = await uploadAsset(supabase, user.id, project.id, "floor-plan", file.buffer, mime, file.originalname, {
      format: analysis.format,
      units: analysis.units || null
    });
    const roomRows = [];
    const roomInsertErrors = [];
    for (const detected of (analysis.rooms || analysis.polygons || [])) {
      const polygon = normalizePolygon(detected.polygon) || [];
      const row = {
        project_id: project.id,
        user_id: user.id,
        name: String(detected.name || "Room").slice(0, 120),
        room_type: String(detected.roomType || "Other").slice(0, 80),
        polygon,
        measurements: {
          ...(analysis.measurements || { status: "unverified", source: "none", values: [] }),
          roomSpecific: false
        },
        confidence: Math.max(0, Math.min(1, Number(detected.confidence) || 0)),
        metadata: {
          source: detected.source || analysis.format,
          detectedLabel: detected.extractedLabel || detected.detectedLabel || null,
          extractedLabel: detected.extractedLabel || null,
          detectedRoomType: String(detected.roomType || "Other").slice(0, 80),
          customerName: null,
          normalizedCategory: String(detected.roomType || "Other").slice(0, 80),
          floorId: detected.floorId || (detected.page ? `floor-${detected.page}` : null),
          floorName: detected.floorName || (detected.page ? `Floor ${detected.page}` : null),
          page: detected.page || detected.source?.page || null,
          labelStatus: detected.labelStatus || null,
          reviewRequired: Boolean(detected.reviewRequired),
          uncertainty: detected.uncertainty || null,
          imageSize: analysis.imageSize || null,
          geometryConfidence: analysis.geometryConfidence || null
        }
      };
      const { data, error } = await supabase.from("designer_rooms").insert(row).select("*").single();
      if (error) {
        if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        roomInsertErrors.push({ name: row.name, message: error.message, code: error.code });
        if (typeof logServer === "function") logServer("error", "HFD Designer room insert failed", error);
        continue;
      }
      roomRows.push(data);
    }
    if (analysis.format === "PDF" && typeof logServer === "function") {
      logServer("info", "HFD PDF room persistence diagnostics", JSON.stringify({
        detectedRoomCount: (analysis.rooms || []).length,
        insertedRoomCount: roomRows.length,
        failedRoomInsertCount: roomInsertErrors.length
      }));
    }
    let previewUrl = "";
    if (analysis.previewBuffer) {
      const preview = await watermarkPreview(analysis.previewBuffer, analysis.previewMime);
      const previewAsset = await uploadAsset(supabase, user.id, project.id, "preview", preview.buffer, preview.mime, "floor-plan-preview.jpg", { sourceAssetId: source.id });
      previewUrl = await signedPreview(supabase, previewAsset.storage_path);
    }
    return sendJson(res, 200, {
      success: true,
      asset_id: source.id,
      status: "uploaded",
      project,
      asset: source,
      rooms: roomRows,
      roomInsertErrors: roomInsertErrors.length ? roomInsertErrors : undefined,
      analysis: {
        ...analysis,
        previewBuffer: undefined,
        previewMime: undefined,
        rooms: (analysis.rooms || []).map(room => ({
          ...room,
          polygon: normalizePolygon(room.polygon) || room.polygon
        }))
      },
      previewUrl
    });
  }

  async function runGeneration({ supabase, user, project, generation, source, file, mime, fields }) {
    try {
      let aiBuffer = file.buffer;
      let aiMime = mime;
      if (mime === "application/pdf" || mime === "application/dxf" || mime === "image/vnd.dxf") {
        const rendered = await processDocument(file.buffer, mime, file.originalname);
        if (!rendered?.buffer) throw httpError("The floor-plan document could not be rendered for AI generation.", 422);
        aiBuffer = rendered.buffer;
        aiMime = "image/jpeg";
      }
      const reference = await AIStudio.prepareReference(aiBuffer, aiMime);
      const selectedRoomConfigurations = Array.isArray(generation.configuration.rooms)
        ? generation.configuration.rooms
        : [generation.configuration];
      const multiRoomDescriptions = selectedRoomConfigurations.map((roomConfig, index) => [
        `Room ${index + 1}: ${roomConfig.roomName || roomConfig.roomType || "Selected Room"} (${roomConfig.roomType || "Other"}).`,
        roomConfig.detectedLabel ? `Original detected label: ${roomConfig.detectedLabel}.` : "",
        roomConfig.detectedRoomType ? `Detected room category: ${roomConfig.detectedRoomType}.` : "",
        roomConfig.floorName ? `Floor: ${roomConfig.floorName}.` : "",
        roomConfig.width && roomConfig.length ? `Dimensions: ${roomConfig.width} ${roomConfig.unit || "m"} x ${roomConfig.length} ${roomConfig.unit || "m"}.` : "",
        `Style: ${roomConfig.customStyle || roomConfig.style || "Modern"}.`,
        roomConfig.palette
          ? `Color direction: ${roomConfig.palette}${roomConfig.paletteColors?.length ? `; actual color values ${roomConfig.paletteColors.join(", ")}` : ""}.`
          : "",
        roomConfig.instructions ? `Instructions: ${String(roomConfig.instructions).slice(0, 500)}.` : "",
        roomConfig.architecturalDetails?.length || roomConfig.architecturalNotes ? `Architectural restrictions: ${[...(roomConfig.architecturalDetails || []), roomConfig.architecturalNotes].filter(Boolean).join("; ")}.` : "",
        roomConfig.dislikedColors ? `Avoid these colors: ${roomConfig.dislikedColors}.` : "",
        roomConfig.materials ? `Preferred materials and finishes: ${roomConfig.materials}.` : "",
        roomConfig.selectedProducts?.length
          ? `Selected HFD products: ${roomConfig.selectedProducts.map(product => `${product.name} (ID ${product.id})`).join("; ")}.`
          : "",
        roomConfig.polygon?.length ? `Geometry: ${JSON.stringify(roomConfig.polygon)}.` : ""
      ].filter(Boolean).join(" "));
      const prompt = [
        selectedRoomConfigurations.length > 1
          ? "Create a photorealistic interior design concept for only the independently selected rooms listed below."
          : "Create a photorealistic interior design concept for the supplied room.",
        ...multiRoomDescriptions,
        `Style: ${generation.configuration.customStyle || generation.configuration.style}.`,
        `Room name: ${generation.configuration.roomName || generation.configuration.roomType}.`,
        `Room category: ${generation.configuration.roomType}.`,
        generation.configuration.detectedLabel ? `Original detected room label: ${generation.configuration.detectedLabel}.` : "",
        `Detected room category: ${generation.configuration.detectedRoomType || generation.configuration.roomType}.`,
        generation.configuration.floorName ? `Floor: ${generation.configuration.floorName}.` : "",
        `Color direction: ${generation.configuration.palette || generation.configuration.colors}${generation.configuration.paletteColors?.length ? `; actual palette values ${generation.configuration.paletteColors.join(", ")}` : ""}${generation.configuration.customColors?.length ? `; custom colors ${generation.configuration.customColors.join(", ")}` : ""}.`,
        generation.configuration.ceilingHeight ? `Ceiling height: ${generation.configuration.ceilingHeight} ${generation.configuration.unit || "m"}.` : "",
        generation.configuration.width && generation.configuration.length ? `Room dimensions: ${generation.configuration.width} ${generation.configuration.unit || "m"} wide by ${generation.configuration.length} ${generation.configuration.unit || "m"} long (${generation.configuration.area || "calculated area"} ${generation.configuration.unit || "m"}²).` : "",
        generation.configuration.polygon?.length ? `Use this stored room boundary polygon geometry: ${JSON.stringify(generation.configuration.polygon)}.` : "",
        generation.configuration.selectedProducts?.length
          ? `Selected HFD Store product text references (product images are not attached): ${generation.configuration.selectedProducts.map(product => `${product.name} (ID ${product.id}${product.category ? `, category ${product.category}` : ""}${product.subcategory ? `, subcategory ${product.subcategory}` : ""})`).join("; ")}.`
          : "",
        generation.configuration.instructions ? `Additional instructions: ${String(generation.configuration.instructions).slice(0, 2000)}.` : "",
        generation.configuration.architecturalDetails?.length || generation.configuration.architecturalNotes ? `Architectural restrictions: ${[...(generation.configuration.architecturalDetails || []), generation.configuration.architecturalNotes].filter(Boolean).join("; ")}.` : "",
        generation.configuration.dislikedColors ? `Avoid these colors: ${generation.configuration.dislikedColors}.` : "",
        generation.configuration.materials ? `Preferred materials and finishes: ${generation.configuration.materials}.` : "",
        "Preserve architectural structure, walls, doors, windows and visible spatial proportions.",
        "Do not claim exact measurements. No people, text, logos or watermark in the master image."
      ].filter(Boolean).join(" ");
      let result;
      try {
        result = await generateImage({
          prompt,
          images: [reference],
          aspectRatio: "4:3",
          usage: { surface: "hfd-designer", userId: user.id, sourcePage: "/hfd-designer.html" }
        });
      } catch (error) {
        const message = error?.category && typeof error.message === "string" && error.message.trim()
          ? error.message
          : "The AI design service is temporarily unavailable. Your uploaded file is still saved.";
        throw serviceError(
          "AI_PROVIDER_UNAVAILABLE",
          message,
          Number(error?.status) || 502
        );
      }
      const masterBuffer = result.dataUrl
        ? Buffer.from(String(result.dataUrl).replace(/^data:[^;]+;base64,/, ""), "base64")
        : Buffer.alloc(0);
      if (!masterBuffer.length) throw httpError("The AI provider did not return an image.", 502);
      const masterAsset = await uploadAsset(supabase, user.id, project.id, "master", masterBuffer, "image/jpeg", "hfd-designer-master.jpg", {
        generationId: generation.id, provider: result.provider, model: result.model
      });
      const marked = await watermarkPreview(masterBuffer, "image/jpeg");
      const previewAsset = await uploadAsset(supabase, user.id, project.id, "preview", marked.buffer, marked.mime, "hfd-designer-preview.jpg", {
        generationId: generation.id, previewOnly: true
      });
      const { error: updateError } = await supabase.from("designer_generations").update({
        status: "completed",
        provider: result.provider,
        model: result.model,
        preview_asset_id: previewAsset.id,
        master_asset_id: masterAsset.id,
        updated_at: new Date().toISOString()
      }).eq("id", generation.id).eq("user_id", user.id);
      if (updateError) throw updateError;
      const { error: accessError } = await supabase.from("designer_access_records").insert({
        generation_id: generation.id,
        user_id: user.id,
        access_kind: "preview",
        entitlement: "free",
        granted: true,
        metadata: { previewAssetId: previewAsset.id }
      });
      if (accessError && typeof logServer === "function") {
        logServer("error", `HFD Designer preview access record failed for generation ${generation.id}`, accessError);
      }
    } catch (error) {
      const message = Number(error.status) < 500 || error.code === "AI_PROVIDER_UNAVAILABLE"
        ? error.message
        : "The AI design service is temporarily unavailable. Your uploaded file is still saved.";
      try {
        const { error: updateError } = await supabase.from("designer_generations").update({
          status: "failed",
          error_message: message,
          updated_at: new Date().toISOString()
        }).eq("id", generation.id).eq("user_id", user.id);
        if (updateError && typeof logServer === "function") {
          logServer("error", `HFD Designer generation ${generation.id} failure could not be saved`, updateError);
        }
      } catch (updateError) {
        if (typeof logServer === "function") {
          logServer("error", `HFD Designer generation ${generation.id} failure could not be saved`, updateError);
        }
      }
      if (typeof logServer === "function") {
        logServer("error", `HFD Designer generation ${generation.id} failed`, error);
      }
    }
  }

  async function updateRoom(req, res, roomId) {
    if (!checkOrigin(req, res)) return;
    const { supabase, user } = await requireUser(req);
    const body = await readBody(req, 2 * 1024 * 1024);
    let payload;
    try {
      payload = JSON.parse(body && body.length ? body.toString("utf8") : "{}");
    } catch {
      throw httpError("Room settings must be valid JSON.", 400);
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw httpError("Room settings must be a JSON object.", 400);
    const projectId = String(payload.projectId || "").trim();
    if (!projectId) throw httpError("Project ID is required.", 400);
    const { data: room, error: roomError } = await supabase.from("designer_rooms")
      .select("*").eq("id", roomId).eq("project_id", projectId).eq("user_id", user.id).maybeSingle();
    if (roomError) {
      if (isMissingDesignerSchema(roomError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw roomError;
    }
    if (!room) throw httpError("The detected room could not be found.", 404);
    const has = key => Object.prototype.hasOwnProperty.call(payload, key);
    const textField = (key, previous) => {
      if (!has(key)) return previous;
      if (typeof payload[key] !== "string") throw httpError(`${key} must be text.`, 400);
      return payload[key].trim();
    };
    const numberField = (key, previous, min, max) => {
      if (!has(key)) return previous ?? null;
      const value = payload[key];
      if (value === "" || value === null || value === undefined) return null;
      const number = Number(value);
      if (!Number.isFinite(number) || number < min || number > max) {
        throw httpError(`${key} must be a number between ${min} and ${max}.`, 400);
      }
      return number;
    };
    const previousMeasurements = room.measurements && typeof room.measurements === "object" ? room.measurements : {};
    const previousMetadata = room.metadata && typeof room.metadata === "object" ? room.metadata : {};
    const roomName = textField("roomName", String(previousMetadata.customerName || room.name || "Room"));
    if (!roomName || roomName.length > 120) throw httpError("Room name must contain 1 to 120 characters.", 400);
    const normalizedCategory = textField("normalizedCategory", String(previousMetadata.normalizedCategory || room.room_type || DesignerCatalog.normalizeRoomCategory(roomName)));
    if (!ROOM_CATEGORIES.has(normalizedCategory)) throw httpError("Select a supported room category.", 400);
    const style = textField("style", String(previousMetadata.interiorStyle || "Modern"));
    if (!ROOM_STYLES.has(style)) throw httpError("Select a supported interior style.", 400);
    const customStyle = textField("customStyle", String(previousMetadata.customStyle || ""));
    if (customStyle.length > 80) throw httpError("Custom style must be 80 characters or fewer.", 400);
    const palette = textField("palette", String(previousMetadata.palette || "Neutral"));
    if (!ROOM_PALETTES.has(palette)) throw httpError("Select a supported color palette.", 400);
    const colorsField = (key, previous, maxCount) => {
      if (!has(key)) return Array.isArray(previous) ? previous : [];
      if (!Array.isArray(payload[key]) || payload[key].length > maxCount
        || payload[key].some(color => typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))) {
        throw httpError(`${key} must contain valid hex colors.`, 400);
      }
      return payload[key];
    };
    const customColors = colorsField("customColors", previousMetadata.customColors, 20);
    const paletteColors = colorsField("paletteColors", previousMetadata.paletteColors, 6);
    const previousSelected = Array.isArray(previousMetadata.selectedProductIds) ? previousMetadata.selectedProductIds : [];
    let selectedProductIds = previousSelected;
    if (has("selectedProductIds")) {
      if (!Array.isArray(payload.selectedProductIds) || payload.selectedProductIds.length > 100) {
        throw httpError("selectedProductIds must be an array of at most 100 product IDs.", 400);
      }
      if (payload.selectedProductIds.some(value => typeof value !== "string" && typeof value !== "number")) {
        throw httpError("One or more selected product IDs are invalid.", 400);
      }
      selectedProductIds = Array.from(new Set(payload.selectedProductIds.map(value => String(value).trim())));
      if (selectedProductIds.some(id => !id || id.length > 128 || /[\u0000-\u001f]/.test(id))) {
        throw httpError("One or more selected product IDs are invalid.", 400);
      }
      if (selectedProductIds.length) {
        const { data: products, error: productError } = await supabase.from("products")
          .select("id").in("id", selectedProductIds).eq("is_active", true);
        if (productError) throw productError;
        const validIds = new Set((products || []).map(product => String(product.id)));
        if (selectedProductIds.some(id => !validIds.has(id))) {
          throw serviceError("INVALID_PRODUCT_SELECTION", "One or more selected products are unavailable. Refresh the catalogue and try again.", 400);
        }
      }
    }
    const width = numberField("width", previousMeasurements.width, 0.1, 500);
    const length = numberField("length", previousMeasurements.length, 0.1, 500);
    const ceilingHeight = numberField("ceilingHeight", previousMeasurements.ceilingHeight, 1, 20);
    const providedArea = numberField("area", previousMeasurements.area, 0, 250000);
    const area = width > 0 && length > 0 ? Number((width * length).toFixed(2)) : providedArea;
    const instructions = has("instructions") ? payload.instructions : String(previousMetadata.instructions || "");
    if (typeof instructions !== "string") throw httpError("Room purpose/instructions must be text.", 400);
    if (instructions.length > 2000) throw httpError("Room purpose/instructions must be 2000 characters or fewer.", 400);
    const unit = textField("unit", String(previousMeasurements.unit || "m"));
    if (!["m", "cm", "ft", "in"].includes(unit)) throw httpError("Measurement unit is not supported.", 400);
    const architecturalDetails = Array.isArray(payload.architecturalDetails)
      ? payload.architecturalDetails.filter(value => typeof value === "string").slice(0, 20).map(value => value.slice(0, 80))
      : (Array.isArray(previousMetadata.architecturalDetails) ? previousMetadata.architecturalDetails : []);
    const architecturalNotes = textField("architecturalNotes", String(previousMetadata.architecturalNotes || ""));
    const dislikedColors = textField("dislikedColors", String(previousMetadata.dislikedColors || ""));
    const materials = textField("materials", String(previousMetadata.materials || ""));
    if (architecturalNotes.length > 1000 || dislikedColors.length > 300 || materials.length > 500) {
      throw httpError("One or more design preference fields is too long.", 400);
    }
    const measurements = {
      ...previousMeasurements,
      unit,
      ceilingHeight,
      width,
      length,
      area,
      status: width > 0 && length > 0 ? "customer-confirmed" : "unverified"
    };
    const metadata = {
      ...previousMetadata,
      customerName: roomName,
      detectedLabel: String(previousMetadata.detectedLabel || previousMetadata.extractedLabel || room.metadata?.detectedLabel || room.metadata?.extractedLabel || "").slice(0, 120) || null,
      detectedRoomType: String(previousMetadata.detectedRoomType || previousMetadata.extractedRoomType || room.room_type || "Other").slice(0, 80),
      normalizedCategory,
      interiorStyle: style,
      customStyle,
      palette,
      colors: palette,
      paletteColors,
      customColors,
      instructions,
      architecturalDetails,
      architecturalNotes,
      dislikedColors,
      materials,
      selectedProductIds
    };
    const { data, error } = await supabase.from("designer_rooms").update({
      name: roomName,
      room_type: normalizedCategory,
      measurements,
      metadata,
      updated_at: new Date().toISOString()
    }).eq("id", roomId).eq("project_id", projectId).eq("user_id", user.id).select("*").single();
    if (error) {
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }
    return sendJson(res, 200, { success: true, room: data });
  }

  async function generate(req, res) {
    if (!checkOrigin(req, res)) return;
    const { supabase, user } = await requireUser(req);
    const body = await readBody(req, 21 * 1024 * 1024);
    const { fields, files } = parseMultipart(body, req.headers["content-type"] || "");
    const projectId = String(fields.projectId || "").trim();
    if (!projectId) throw httpError("Project ID is required.", 400);
    const { data: project, error: projectError } = await supabase.from("designer_projects")
      .select("*").eq("id", projectId).eq("user_id", user.id).maybeSingle();
    if (projectError) {
      if (isMissingDesignerSchema(projectError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw projectError;
    }
    if (!project) throw httpError("The Designer project could not be found.", 404);
    const assetId = String(fields.assetId || "").trim();
    let file = files.image || files.source;
    let mime = "";
    if (assetId) {
      const { data: asset, error } = await supabase.from("designer_assets").select("*")
        .eq("id", assetId).eq("project_id", project.id).eq("user_id", user.id).maybeSingle();
      if (error) {
        if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw error;
      }
      if (!asset) throw httpError("The uploaded source could not be found.", 404);
      const downloaded = await supabase.storage.from(asset.storage_bucket || BUCKET).download(asset.storage_path);
      if (downloaded.error) throw serviceError("UPLOAD_NOT_REACHABLE", "The uploaded source could not be reopened.", 502);
      const arrayBuffer = await downloaded.data.arrayBuffer();
      file = { buffer: Buffer.from(arrayBuffer), originalname: asset.metadata?.originalName || "source", mimetype: asset.mime_type };
      mime = asset.mime_type;
    } else if (file) {
      mime = detectMime(file.buffer, file.originalname);
    }
    if (!file) throw httpError("Upload the source image.", 400);
    if (!PHOTO_TYPES.has(mime) && !["application/pdf", "application/dxf", "image/vnd.dxf"].includes(mime)) {
      throw httpError("Use JPG, JPEG, PNG, WebP, PDF or DXF.", 415);
    }
    let source = null;
    if (assetId) {
      const { data: existingAsset, error: assetError } = await supabase.from("designer_assets").select("*")
        .eq("id", assetId).eq("project_id", project.id).eq("user_id", user.id).maybeSingle();
      if (assetError) {
        if (isMissingDesignerSchema(assetError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw assetError;
      }
      if (!existingAsset) throw httpError("The uploaded source could not be found.", 404);
      source = existingAsset;
    } else {
      source = await uploadAsset(supabase, user.id, project.id, "source", file.buffer, mime, file.originalname);
    }
    let room = null;
    let selectedRooms = [];
    let requestedRoomIds = [];
    try {
      requestedRoomIds = JSON.parse(fields.roomIds || "[]");
      if (!Array.isArray(requestedRoomIds)) requestedRoomIds = [];
    } catch {
      requestedRoomIds = [];
    }
    if (!requestedRoomIds.length && fields.roomId) requestedRoomIds = [String(fields.roomId)];
    requestedRoomIds = Array.from(new Set(requestedRoomIds.map(id => String(id || "").trim()).filter(Boolean))).slice(0, 30);
    if (requestedRoomIds.length) {
      const { data, error: roomsError } = await supabase.from("designer_rooms").select("*")
        .in("id", requestedRoomIds).eq("project_id", project.id).eq("user_id", user.id);
      if (roomsError) {
        if (isMissingDesignerSchema(roomsError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw roomsError;
      }
      const roomsById = new Map((data || []).map(item => [String(item.id), item]));
      selectedRooms = requestedRoomIds.map(id => roomsById.get(id)).filter(Boolean);
      if (selectedRooms.length !== requestedRoomIds.length) throw httpError("One or more selected rooms could not be found.", 404);
      room = selectedRooms[0];
    } else if (fields.roomId) {
      const { data, error: roomError } = await supabase.from("designer_rooms").select("*")
        .eq("id", fields.roomId).eq("project_id", project.id).eq("user_id", user.id).maybeSingle();
      if (roomError) {
        if (isMissingDesignerSchema(roomError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
        throw roomError;
      }
      if (!data) throw httpError("The selected room could not be found.", 404);
      room = data;
    }

    const roomMetadata = room?.metadata && typeof room.metadata === "object" ? room.metadata : {};
    const roomMeasurements = room?.measurements && typeof room.measurements === "object" ? room.measurements : {};
    const selectedProductIds = Array.isArray(roomMetadata.selectedProductIds)
      ? roomMetadata.selectedProductIds.map(String).slice(0, 100)
      : (() => { try { const values = JSON.parse(fields.selectedProductIds || "[]"); return Array.isArray(values) ? values.map(String).slice(0, 100) : []; } catch { return []; } })();
    let selectedProducts = [];
    if (selectedProductIds.length) {
      const { data: products, error: productError } = await supabase.from("products")
        .select("id,name,category,description,attributes").in("id", selectedProductIds).eq("is_active", true);
      if (productError) throw productError;
      const productsById = new Map((products || []).map(product => [String(product.id), product]));
      if (selectedProductIds.some(id => !productsById.has(id))) {
        throw serviceError("INVALID_PRODUCT_SELECTION", "One or more selected products are unavailable. Refresh the catalogue and try again.", 400);
      }
      selectedProducts = selectedProductIds.map(id => ({
        id,
        name: String(productsById.get(id).name || "Selected HFD product").slice(0, 160),
        category: String(productsById.get(id).category || "").slice(0, 80),
        subcategory: String(productsById.get(id).attributes?.subcategory || "").slice(0, 80)
      }));
    }
    const palette = roomMetadata.palette || fields.colors || "Neutral";
    let roomConfiguration = room ? {
      style: String(roomMetadata.interiorStyle || "Modern Minimalist").slice(0, 80),
      customStyle: String(roomMetadata.customStyle || "").slice(0, 80),
      roomName: String(roomMetadata.customerName || room.name || "Room").slice(0, 120),
      roomType: String(roomMetadata.normalizedCategory || room.room_type || "Other").slice(0, 80),
      detectedLabel: String(roomMetadata.detectedLabel || roomMetadata.extractedLabel || "").slice(0, 120) || null,
      detectedRoomType: String(roomMetadata.detectedRoomType || roomMetadata.extractedRoomType || room.room_type || "Other").slice(0, 80),
      floorId: String(roomMetadata.floorId || "").slice(0, 120) || null,
      floorName: String(roomMetadata.floorName || "").slice(0, 120) || null,
      measurementConfidence: Number(room.confidence) || 0,
      palette,
      colors: palette,
      paletteColors: Array.isArray(roomMetadata.paletteColors) && roomMetadata.paletteColors.length
        ? roomMetadata.paletteColors.slice(0, 6)
        : (palette === "Custom" ? roomMetadata.customColors || [] : PALETTE_COLOR_VALUES[palette] || []),
      customColors: Array.isArray(roomMetadata.customColors) ? roomMetadata.customColors.slice(0, 20) : [],
      ceilingHeight: roomMeasurements.ceilingHeight ?? null,
      width: roomMeasurements.width ?? null,
      length: roomMeasurements.length ?? null,
      area: roomMeasurements.area ?? null,
      unit: String(roomMeasurements.unit || "m"),
      instructions: String(roomMetadata.instructions || "").slice(0, 2000),
      architecturalDetails: Array.isArray(roomMetadata.architecturalDetails) ? roomMetadata.architecturalDetails.slice(0, 20) : [],
      architecturalNotes: String(roomMetadata.architecturalNotes || "").slice(0, 1000),
      dislikedColors: String(roomMetadata.dislikedColors || "").slice(0, 300),
      materials: String(roomMetadata.materials || "").slice(0, 500),
      selectedProductIds,
      selectedProducts,
      polygon: Array.isArray(room.polygon) ? room.polygon : []
    } : {
      style: String(fields.style || "Modern").slice(0, 80),
      customStyle: String(fields.customStyle || "").slice(0, 80),
      roomName: String(fields.roomName || "Room").slice(0, 120),
      roomType: String(fields.roomType || "Living Room").slice(0, 80),
      palette,
      paletteColors: (() => { try { const values = JSON.parse(fields.paletteColors || "[]"); return Array.isArray(values) ? values.slice(0, 6) : []; } catch { return []; } })(),
      customColors: (() => { try { const values = JSON.parse(fields.customColors || "[]"); return Array.isArray(values) ? values.slice(0, 20) : []; } catch { return []; } })(),
      ceilingHeight: fields.ceilingHeight || null,
      width: fields.width || null,
      length: fields.length || null,
      area: fields.area || null,
      unit: "m",
      instructions: String(fields.instructions || "").slice(0, 2000),
      architecturalDetails: (() => { try { const values = JSON.parse(fields.architecturalDetails || "[]"); return Array.isArray(values) ? values.slice(0, 20) : []; } catch { return []; } })(),
      architecturalNotes: String(fields.architecturalNotes || "").slice(0, 1000),
      dislikedColors: String(fields.dislikedColors || "").slice(0, 300),
      materials: String(fields.materials || "").slice(0, 500),
      selectedProductIds,
      selectedProducts,
      polygon: []
    };
    if (selectedRooms.length > 1) {
      const roomConfigurations = [];
      for (const selectedRoom of selectedRooms) {
        const metadata = selectedRoom.metadata && typeof selectedRoom.metadata === "object" ? selectedRoom.metadata : {};
        const measurements = selectedRoom.measurements && typeof selectedRoom.measurements === "object" ? selectedRoom.measurements : {};
        const ids = Array.isArray(metadata.selectedProductIds) ? metadata.selectedProductIds.map(String).slice(0, 100) : [];
        let products = [];
        if (ids.length) {
          const { data: productsData, error: productsError } = await supabase.from("products")
            .select("id,name,category,description,attributes").in("id", ids).eq("is_active", true);
          if (productsError) throw productsError;
          const productsById = new Map((productsData || []).map(product => [String(product.id), product]));
          if (ids.some(id => !productsById.has(id))) {
            throw serviceError("INVALID_PRODUCT_SELECTION", "One or more selected products are unavailable. Refresh the catalogue and try again.", 400);
          }
          products = ids.map(id => ({
            id,
            name: String(productsById.get(id).name || "Selected HFD product").slice(0, 160),
            category: String(productsById.get(id).category || "").slice(0, 80),
            subcategory: String(productsById.get(id).attributes?.subcategory || "").slice(0, 80)
          }));
        }
        const palette = metadata.palette || "Neutral";
        roomConfigurations.push({
          roomId: selectedRoom.id,
          style: String(metadata.interiorStyle || "Modern").slice(0, 80),
          customStyle: String(metadata.customStyle || "").slice(0, 80),
          roomName: String(metadata.customerName || selectedRoom.name || "Room").slice(0, 120),
          roomType: String(metadata.normalizedCategory || selectedRoom.room_type || "Other").slice(0, 80),
          detectedLabel: String(metadata.detectedLabel || metadata.extractedLabel || "").slice(0, 120) || null,
          detectedRoomType: String(metadata.detectedRoomType || metadata.extractedRoomType || selectedRoom.room_type || "Other").slice(0, 80),
          floorId: String(metadata.floorId || "").slice(0, 120) || null,
          floorName: String(metadata.floorName || "").slice(0, 120) || null,
          measurementConfidence: Number(selectedRoom.confidence) || 0,
          palette,
          colors: palette,
          paletteColors: Array.isArray(metadata.paletteColors) && metadata.paletteColors.length
            ? metadata.paletteColors.slice(0, 6)
            : (palette === "Custom" ? (metadata.customColors || []) : PALETTE_COLOR_VALUES[palette] || []),
          customColors: Array.isArray(metadata.customColors) ? metadata.customColors.slice(0, 20) : [],
          ceilingHeight: measurements.ceilingHeight ?? null,
          width: measurements.width ?? null,
          length: measurements.length ?? null,
          area: measurements.area ?? null,
          unit: String(measurements.unit || "m"),
          instructions: String(metadata.instructions || "").slice(0, 2000),
          selectedProductIds: ids,
          selectedProducts: products,
          polygon: Array.isArray(selectedRoom.polygon) ? selectedRoom.polygon : []
        });
      }
      roomConfiguration = {
        roomId: null,
        roomIds: selectedRooms.map(selectedRoom => selectedRoom.id),
        rooms: roomConfigurations,
        roomName: null,
        roomType: "Multiple Rooms"
      };
    }
    const { data: generation, error: generationError } = await supabase.from("designer_generations").insert({
      project_id: project.id,
      user_id: user.id,
      room_id: selectedRooms.length > 1 ? null : (room?.id || null),
      status: "processing",
      source_asset_id: source.id,
      configuration: roomConfiguration
    }).select("*").single();
    if (generationError) {
      if (isMissingDesignerSchema(generationError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw generationError;
    }
    const providerDescription = AIProviders.resolveProvider({ images: [{}] }).describe();
    const diagnostic = providerDiagnostic(providerDescription.provider);
    sendJson(res, 202, {
      success: true,
      job_id: generation.id,
      status: "processing",
      generation: {
        id: generation.id,
        status: "processing",
        provider: diagnostic.provider,
        model: diagnostic.model,
        apiKeyHint: diagnostic.apiKeyHint,
        apiKeySource: diagnostic.apiKeySource
      }
    });
    scheduleTask(() => {
      runGeneration({ supabase, user, project, generation, source, file, mime, fields }).catch(error => {
        if (typeof logServer === "function") logServer("error", `HFD Designer generation ${generation.id} failed unexpectedly`, error);
      });
    });
    return true;
  }

  async function generationStatus(req, res, generationId) {
    const { supabase, user } = await requireUser(req);
    const { data: generation, error } = await supabase.from("designer_generations")
      .select("*").eq("id", generationId).eq("user_id", user.id).maybeSingle();
    if (error) {
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }
    if (!generation) throw httpError("Design not found.", 404);
    if (generation.status === "failed" || generation.status === "cancelled") {
      const providerDescription = AIProviders.resolveProvider({ images: [{}] }).describe();
      const diagnostic = providerDiagnostic(generation.provider || providerDescription.provider);
      return sendJson(res, 200, {
        success: false,
        job_id: generation.id,
        status: generation.status,
        generation: {
          id: generation.id,
          status: generation.status,
          provider: diagnostic.provider,
          model: generation.model || diagnostic.model,
          apiKeyHint: diagnostic.apiKeyHint,
          apiKeySource: diagnostic.apiKeySource
        },
        error: { code: "GENERATION_FAILED", message: generation.error_message || "The design could not be generated. Your uploaded file is still saved." }
      });
    }
    if (generation.status !== "completed") {
      const providerDescription = AIProviders.resolveProvider({ images: [{}] }).describe();
      const diagnostic = providerDiagnostic(generation.provider || providerDescription.provider);
      return sendJson(res, 200, {
        success: true,
        job_id: generation.id,
        status: generation.status,
        generation: {
          id: generation.id,
          status: generation.status,
          provider: diagnostic.provider,
          model: generation.model || diagnostic.model,
          apiKeyHint: diagnostic.apiKeyHint,
          apiKeySource: diagnostic.apiKeySource
        }
      });
    }
    if (!generation.preview_asset_id) throw serviceError("PREVIEW_UNAVAILABLE", "The generated preview is not available yet.", 503);
    const { data: preview, error: previewError } = await supabase.from("designer_assets")
      .select("*").eq("id", generation.preview_asset_id).eq("user_id", user.id).maybeSingle();
    if (previewError) {
      if (isMissingDesignerSchema(previewError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw previewError;
    }
    if (!preview) throw serviceError("PREVIEW_UNAVAILABLE", "The generated preview could not be found.", 503);
    const previewUrl = await signedPreview(supabase, preview.storage_path, preview.storage_bucket || BUCKET);
    const providerDescription = AIProviders.resolveProvider({ images: [{}] }).describe();
    const diagnostic = providerDiagnostic(generation.provider || providerDescription.provider);
    return sendJson(res, 200, {
      success: true,
      job_id: generation.id,
      status: "completed",
      generation: {
        id: generation.id,
        status: "completed",
        provider: diagnostic.provider,
        model: generation.model || diagnostic.model,
        apiKeyHint: diagnostic.apiKeyHint,
        apiKeySource: diagnostic.apiKeySource
      },
      previewUrl,
      watermarked: true
    });
  }

  async function download(req, res, generationId) {
    const { supabase, user } = await requireUser(req);
    const { data: generation, error } = await supabase.from("designer_generations").select("*, designer_assets(*)").eq("id", generationId).eq("user_id", user.id).maybeSingle();
    if (error) {
      if (isMissingDesignerSchema(error)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw error;
    }
    if (!generation) throw httpError("Design not found.", 404);
    const { data: subscription, error: subscriptionError } = await supabase.from("designer_subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    if (subscriptionError) {
      if (isMissingDesignerSchema(subscriptionError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw subscriptionError;
    }
    const premium = subscription?.plan === "premium" && subscription?.status === "active"
      && (!subscription.expires_at || new Date(subscription.expires_at).getTime() > Date.now());
    if (!premium) throw httpError("A premium subscription is required to download the original master.", 402);
    if (!generation.master_asset_id) throw httpError("The master image is not available.", 404);
    const { data: master, error: masterError } = await supabase.from("designer_assets").select("*")
      .eq("id", generation.master_asset_id).eq("user_id", user.id).maybeSingle();
    if (masterError) {
      if (isMissingDesignerSchema(masterError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw masterError;
    }
    if (!master) throw httpError("The master image was not found.", 404);
    const { data, error: urlError } = await supabase.storage.from(master.storage_bucket || BUCKET).createSignedUrl(master.storage_path, 300);
    if (urlError) throw urlError;
    const { error: accessError } = await supabase.from("designer_access_records").insert({
      generation_id: generation.id,
      user_id: user.id,
      access_kind: "download",
      entitlement: "premium",
      granted: true,
      metadata: { masterAssetId: master.id }
    });
    if (accessError) {
      if (isMissingDesignerSchema(accessError)) throw serviceError("DESIGNER_SCHEMA_PENDING", "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.", 503);
      throw accessError;
    }
    return sendJson(res, 200, { downloadUrl: data?.signedUrl, expiresInSeconds: 300 });
  }

  return {
    async handle(req, res, url) {
      try {
        if (req.method === "GET" && url.pathname === "/api/designer/projects") return await listProjects(req, res);
        const projectMatch = url.pathname.match(/^\/api\/designer\/projects\/([0-9a-f-]{36})$/i);
        if (req.method === "GET" && projectMatch) return await getProject(req, res, projectMatch[1]);
        if (req.method === "PATCH" && projectMatch) return await updatePhotoColorPreference(req, res, projectMatch[1]);
        if (req.method === "POST" && url.pathname === "/api/designer/analyze-photo") return await analyzePhoto(req, res);
        if (req.method === "POST" && url.pathname === "/api/designer/analyze-floor-plan") return await analyzeFloor(req, res);
        if (req.method === "POST" && url.pathname === "/api/designer/generate") return await generate(req, res);
        const roomMatch = url.pathname.match(/^\/api\/designer\/rooms\/([0-9a-f-]{36})$/i);
        if (req.method === "PATCH" && roomMatch) return await updateRoom(req, res, roomMatch[1]);
        const generationMatch = url.pathname.match(/^\/api\/designer\/generations\/([0-9a-f-]{36})$/i);
        if (req.method === "GET" && generationMatch) return await generationStatus(req, res, generationMatch[1]);
        const downloadMatch = url.pathname.match(/^\/api\/designer\/generations\/([0-9a-f-]{36})\/download$/i);
        if (req.method === "POST" && downloadMatch) return await download(req, res, downloadMatch[1]);
        return false;
      } catch (error) {
        const status = Number(error.status) || 500;
        const code = error.code || (status === 401 ? "AUTH_REQUIRED" : status === 503 ? "SERVICE_UNAVAILABLE" : "DESIGNER_REQUEST_FAILED");
        const message = status < 500 && error.message
          ? error.message
          : code === "DESIGNER_SCHEMA_PENDING"
            ? error.message
            : code === "DESIGNER_REQUEST_FAILED"
              ? "Your design request failed. Your uploaded file is still saved."
              : "The Designer service is temporarily unavailable.";
        if (typeof logServer === "function" && status >= 500) {
          logServer("error", `HFD Designer request failed: ${code}`, error);
        }
        return sendJson(res, status, { success: false, error: { code, message } });
      }
    }
  };
}

module.exports = { createHfdDesignerHandlers, parseDxf, floorPlanAnalysis, watermarkPreview };
