const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const AIProviders = require("./services/ai-image");
const AISettings = require("./services/ai-settings");
const AIStudio = require("./services/ai-studio");
const { buildPresentationPdf } = require("./services/pdf-presentation");
const { searchImage } = require("./services/visual-search-provider");
const { HFDChatProvider } = require("./services/chat-provider");
const AIUsage = require("./services/ai-usage");
const { getSupabaseAdmin, getAuthContext, getAuthUser, requireAdmin } = require("./services/supabase-admin");
const CATALOGUE = require("../assets/js/hfd-categories.js");
const {
  buildProductTemplateBuffer,
  parseProductWorkbook,
  buildImportErrorReportBuffer
} = require("./services/product-excel");
const { normalizeShippingSettings, calculateShipping } = require("./services/shipping");
const { processDocument } = require("./services/document-renderer");
const { loadEnv } = require("./services/runtime");
const { createHeroBannerHandlers } = require("./services/hero-banners");
const { createAnnouncementHandlers } = require("./services/announcements");
const { createMusicHandlers } = require("./services/music");
const { createSiteLogoHandlers } = require("./services/site-logo");
const { createHfdDesignerHandlers } = require("./services/hfd-designer");

const siteRoot = path.resolve(__dirname, "..");
const MIME = { ".html":"text/html; charset=utf-8", ".css":"text/css; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".json":"application/json; charset=utf-8", ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".webp":"image/webp", ".svg":"image/svg+xml", ".ico":"image/x-icon", ".woff":"font/woff", ".woff2":"font/woff2", ".ttf":"font/ttf", ".txt":"text/plain; charset=utf-8", ".pdf":"application/pdf" };
loadEnv(path.join(__dirname, ".env"), path.join(__dirname, "..", ".env"));

const PROCESS_STARTED_AT = Date.now();
function redact(text) {
  const value = String(text ?? "");
  const secrets = [process.env.SUPABASE_SECRET_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.OPENAI_API_KEY, process.env.GEMINI_API_KEY, process.env.FAL_KEY, process.env.CLOUDFLARE_API_TOKEN, process.env.VISUAL_SEARCH_API_KEY]
    .filter(Boolean);
  return secrets.reduce((result, secret) => result.split(secret).join("[redacted]"), value);
}
function logServer(level, message, detail) {
  const suffix = detail
    ? " " + redact(detail && detail.stack ? detail.stack : detail)
    : "";
  const line = `[${new Date().toISOString()}] [HFD] [${String(level).toUpperCase()}] [pid ${process.pid}] ${redact(message)}${suffix}`;
  if (level === "error" || level === "fatal") console.error(line);
  else console.log(line);
}

const requestCounts = new Map();
function rateLimited(req) {
  const key = req.socket.remoteAddress || "unknown", now = Date.now();
  const record = requestCounts.get(key) || { count: 0, resetAt: now + 900000 };
  if (now >= record.resetAt) { record.count = 0; record.resetAt = now + 900000; }
  record.count += 1; requestCounts.set(key, record);
  return record.count > Number(process.env.AI_REQUESTS_PER_15_MIN || 8);
}
function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; connect-src 'self' https:; font-src 'self' https: data:; object-src 'none'; frame-ancestors 'self'");
}
function sendJson(res, status, data) {
  if (!res || res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  res.end(body);
}
function sendBuffer(res, status, buffer, contentType, filename) {
  if (!res || res.headersSent || res.writableEnded) return;
  const headers = {
    "Content-Type": contentType,
    "Content-Length": buffer.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (filename) headers["Content-Disposition"] = `attachment; filename="${String(filename).replace(/["\r\n]/g, "")}"`;
  res.writeHead(status, headers);
  res.end(buffer);
}
function readBody(req, limit = 21 * 1024 * 1024, tooLargeMessage = "This image is larger than 20 MB. Please choose a smaller file.") {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", chunk => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        reject(Object.assign(new Error(tooLargeMessage), { status: 413 }));
        // Drain the request instead of destroying the socket, so the server can
        // return a useful 413 JSON response and keep the connection healthy.
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!rejected) resolve(Buffer.concat(chunks)); });
    req.on("error", error => { if (!rejected) reject(error); });
  });
}
function parseMultipart(buffer, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) throw Object.assign(new Error("Invalid multipart upload."), { status: 400 });
  const boundary = Buffer.from(`--${(boundaryMatch[1] || boundaryMatch[2]).trim()}`);
  const fields = {}, files = {};
  let cursor = 0;
  while (true) {
    const start = buffer.indexOf(boundary, cursor);
    if (start < 0) break;
    let partStart = start + boundary.length;
    if (buffer.subarray(partStart, partStart + 2).toString() === "--") break;
    if (buffer.subarray(partStart, partStart + 2).toString() === "\r\n") partStart += 2;
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), partStart);
    if (headerEnd < 0) break;
    const headers = buffer.subarray(partStart, headerEnd).toString("utf8");
    const nextBoundary = buffer.indexOf(Buffer.concat([Buffer.from("\r\n"), boundary]), headerEnd + 4);
    if (nextBoundary < 0) break;
    const content = buffer.subarray(headerEnd + 4, nextBoundary);
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || "";
    const name = disposition.match(/name="([^"]+)"/)?.[1];
    const filename = disposition.match(/filename="([^"]*)"/)?.[1];
    const mimeType = headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim().toLowerCase() || "application/octet-stream";
    if (name && filename !== undefined) files[name] = { buffer: content, originalname: filename || "room-image", mimetype: mimeType };
    else if (name) {
      const value = content.toString("utf8");
      if (name === "productIds") {
        if (fields[name] === undefined) fields[name] = value;
        else if (Array.isArray(fields[name])) fields[name].push(value);
        else fields[name] = [fields[name], value];
      } else {
        fields[name] = value;
      }
    }
    cursor = nextBoundary + 2;
  }
  return { fields, files };
}
function detectImage(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return "image/bmp";
  if (buffer.length >= 4 && ((buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 42 && buffer[3] === 0)
    || (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0 && buffer[3] === 42))) return "image/tiff";
  if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp" && ["heic","heix","hevc","hevx","mif1","msf1"].includes(buffer.toString("ascii", 8, 12))) return "image/heic";
  if (buffer.subarray(0, 5).toString("ascii").toUpperCase() === "%PDF-") return "application/pdf";
  if (/^AC(?:1[0-9]{3}|2[0-9]{3})/.test(buffer.subarray(0, 6).toString("ascii"))) return "image/vnd.dwg";
  const dxfHead = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("utf8");
  if (/^(?:[ \t]*\r?\n)?(?:0|999)\r?\n(?:SECTION|TABLE|LAYER|ENTITIES)/i.test(dxfHead)
    || dxfHead.includes("\n$ACADVER\n")) return "application/dxf";
  return null;
}
async function normalizeImage(file) {
  const detected = detectImage(file.buffer);
  if (!detected) throw Object.assign(new Error("The uploaded file does not appear to be a supported image: use JPG, PNG, WebP, HEIC, PDF or DWG."), { status: 415 });
  if (detected === "application/pdf") {
    const rendered = await processDocument(file.buffer, "application/pdf", file.originalname);
    if (!rendered.buffer) throw Object.assign(new Error("The PDF could not be rendered."), { status: 415 });
    return { image: rendered.buffer, mimeType: "image/jpeg", filename: "room-plan.jpg", documentAnalysis: rendered };
  }
  if (["image/vnd.dwg", "application/acad", "application/x-dwg", "drawing/dwg"].includes(detected)) {
    const rendered = await processDocument(file.buffer, detected, file.originalname);
    if (!rendered.buffer) throw Object.assign(new Error("The DWG file could not be rendered."), { status: 415 });
    return { image: rendered.buffer, mimeType: "image/jpeg", filename: "dwg-plan.jpg", documentAnalysis: rendered };
  }
  if (detected === "application/dxf") {
    const rendered = await processDocument(file.buffer, "application/dxf", file.originalname);
    if (!rendered.buffer) throw Object.assign(new Error("The DXF file could not be rendered."), { status: 415 });
    return { image: rendered.buffer, mimeType: "image/jpeg", filename: "dxf-plan.jpg", documentAnalysis: rendered };
  }
  if (detected === "image/heic") {
    try {
      const sharp = require("sharp");
      const converted = await sharp(file.buffer).rotate().png().toBuffer();
      return { image: converted, mimeType: "image/png", filename: "room.png" };
    } catch {
      throw Object.assign(new Error("HEIC/HEIF was recognized, but this server cannot decode it. Install the optional image processor with `npm install sharp` or upload JPG, PNG or WebP."), { status: 415 });
    }
  }
  return { image: file.buffer, mimeType: detected, filename: file.originalname || "room-image" };
}
async function handleDesign(req, res) {
  if (rateLimited(req)) return sendJson(res, 429, { error: "You've reached the design request limit. Please wait a little before trying again." });
  const contentType = req.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return sendJson(res, 415, { error: "Send the room photo as a multipart image upload." });
  try {
    const body = await readBody(req);
    const { fields, files } = parseMultipart(body, contentType);
    const file = files.image;
    if (!file) return sendJson(res, 400, { error: "Upload a room image to continue." });
    if (fields.externalProcessingConsent !== "true" || fields.externalProcessingPurpose !== "ai-image-generation") {
      return sendJson(res, 400, { error: "Confirm external AI image-generation processing before submitting this image." });
    }
    if (!["image/jpeg","image/png","image/webp","image/heic","image/heif","image/svg+xml","image/tiff","image/bmp","application/pdf","application/acad","application/x-dwg","image/vnd.dwg","drawing/dwg","application/dxf","image/vnd.dxf"].includes(file.mimetype)
      && !/\.(jpe?g|png|webp|heic|heif|pdf|dwg|dxf|tiff?|bmp|svg)$/i.test(file.originalname || "")) {
      return sendJson(res, 415, { error: "Unsupported file format. Use JPG, PNG, WebP, HEIC, PDF, DWG, DXF, TIFF, BMP or SVG." });
    }
    const prompt = String(fields.prompt || "").trim();
    if (!prompt) return sendJson(res, 400, { error: "A design prompt is required." });
    if (prompt.length > 8000) return sendJson(res, 400, { error: "The design prompt is too long. Please shorten it." });
    try { JSON.parse(fields.preferences || "{}"); } catch { return sendJson(res, 400, { error: "Design preferences must be valid JSON." }); }
    const normalized = await normalizeImage(file);
    const reference = await AIStudio.prepareReference(normalized.image, normalized.mimeType);
    const result = await AIProviders.generateImage({ prompt, images: [reference], aspectRatio: "4:3", usage: { surface: "legacy-design" } });
    return sendJson(res, 200, { image: result.dataUrl, provider: result.provider, model: result.model });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logServer("error", "HFD AI image-generation request failed.", error);
    return sendJson(res, status, { error: redact(error.message || "Something went wrong while processing your request.") });
  }
}
/* ------------------------------------------------------------------------- */
/* HFD AI Creative Studio                                                    */
/* ------------------------------------------------------------------------- */
const STUDIO_VIEW_LABELS = ["Front view", "Left side view", "Right side view", "Back view", "Three-quarter view", "Material detail"];
const STUDIO_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/svg+xml", "image/tiff", "image/bmp", "application/pdf", "application/acad", "application/x-dwg", "image/vnd.dwg", "drawing/dwg", "image/vnd.dxf", "application/dxf"]);

function studioError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingRelation(error) {
  return Boolean(error) && (
    error.code === "PGRST205" || error.code === "42P01"
    || /could not find the table|relation .+ does not exist/i.test(error.message || "")
  );
}

async function studioJobMigrationMessage(defaultMessage) {
  if (!supabaseAdmin) return "Server Supabase credentials are not configured.";
  const requiredTables = [
    {
      name: "ai_creations",
      missing: "Apply the AI Studio migrations before starting a design. Missing prerequisite table public.ai_creations: apply 202612100001_ai_studio_hero_banners_color_variants.sql first, then 202612150001_ai_generation_jobs.sql in Supabase SQL Editor."
    },
    {
      name: "ai_generation_jobs",
      missing: "Apply the AI generation jobs migration before starting a design. Missing table public.ai_generation_jobs: apply 202612150001_ai_generation_jobs.sql after 202612100001_ai_studio_hero_banners_color_variants.sql in Supabase SQL Editor."
    }
  ];
  for (const table of requiredTables) {
    const { error } = await supabaseAdmin.from(table.name).select("id").limit(1);
    if (isMissingRelation(error)) return table.missing;
  }
  return defaultMessage;
}

async function studioProducts(ids) {
  if (!ids.length) return [];
  const { data, error } = await supabaseAdmin.from("products").select("*").eq("is_active", true).in("id", ids);
  if (error) throw error;
  const map = new Map((data || []).map(row => [String(row.id), row]));
  return ids.map(id => map.get(String(id))).filter(Boolean);
}

function productImageList(product) {
  const attrs = product?.attributes || {};
  const images = Array.isArray(product?.images) ? product.images.filter(Boolean) : [];
  if (product?.image_url) images.unshift(product.image_url);
  if (Array.isArray(attrs.images)) images.push(...attrs.images.filter(Boolean));
  return [...new Set(images.map(value => String(value || "").trim()).filter(Boolean))].slice(0, 6);
}

function variantImageList(variant) {
  if (!variant) return [];
  const list = [];
  if (variant.image) list.push(variant.image);
  if (Array.isArray(variant.images)) list.push(...variant.images);
  return [...new Set(list.map(value => String(value || "").trim()).filter(Boolean))].slice(0, 6);
}

async function prepareReferenceForStudio(url) {
  const buffer = await AIStudio.downloadImage(url, { siteRoot });
  return AIStudio.prepareReference(buffer);
}

function parseStudioSettings(value) {
  if (!value) return {};
  if (typeof value === "object") return AIStudio.cleanSettings(value);
  try { return AIStudio.cleanSettings(JSON.parse(value)); } catch { return {}; }
}

function validateRoomDesignerRequest(settings, sourceFile) {
  if (!sourceFile) {
    throw studioError("Upload a room image or a cropped floor-plan file before generating.", 400);
  }
  if (!String(settings.roomType || "").trim()) {
    throw studioError("Choose the room type before generating.", 400);
  }
  if (!["front", "top", "side"].includes(String(settings.viewMode || "").toLowerCase())) {
    throw studioError("Choose Front, Top, or Side view before generating.", 400);
  }
}

async function verifyStudioParentCreation(supabase, { userId, creationId }) {
  if (!/^[0-9a-f-]{36}$/i.test(creationId)) {
    throw studioError("Choose a valid saved design to refine.", 400);
  }
  const { data: parent, error } = await supabase.from("ai_creations")
    .select("id,user_id,tool,metadata").eq("id", creationId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!parent || parent.tool !== "room-designer") {
    throw studioError("The saved room design to refine was not found in your account.", 404);
  }
  return parent.id;
}

function rejectProjectStudioFields(fields) {
  const projectFields = ["projectId", "roomId", "sourceProjectFileId", "projectReferenceFileIds"];
  if (projectFields.some(field => Object.prototype.hasOwnProperty.call(fields, field))) {
    throw studioError("Project-attached generation is not supported in AI Studio.", 400);
  }
}

function creationSummary(creation) {
  if (!creation) return null;
  return {
    id: creation.id,
    tool: creation.tool,
    title: creation.title,
    createdAt: creation.createdAt,
    generatedUrl: creation.generatedUrl,
    generatedMime: creation.generatedMime,
    referenceUrls: creation.referenceUrls,
    views: creation.views,
    prompt: creation.prompt,
    productId: creation.productId,
    productName: creation.productName,
    productColor: creation.productColor,
    model: creation.model,
    metadata: creation.metadata
  };
}

async function handleStudioGenerate(req, res, workerContext = null) {
  const performanceContext = {
    requestId: workerContext?.requestId || crypto.randomUUID(),
    sourcePage: workerContext?.sourcePage || "",
    surface: "ai-studio",
    provider: AIProviders.selectedProviderId(),
    jobId: workerContext?.jobId || ""
  };
  if (res?.setHeader) res.setHeader("X-Request-Id", performanceContext.requestId);
  try {
    return await AIUsage.measure(performanceContext, "generation_request_total", async () => {
    if (!workerContext && rateLimited(req)) throw studioError("You've reached the AI Studio request limit. Please wait a little before trying again.", 429);
    const contentType = req.headers["content-type"] || "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      throw studioError("Send the studio request as a multipart form upload.", 415);
    }
    const body = await AIUsage.measure(performanceContext, "upload_receive", () =>
      readBody(req, 70 * 1024 * 1024, "The combined upload is larger than 70 MB. Please use smaller reference images.")
    );
    const { fields, files } = await AIUsage.measure(performanceContext, "multipart_parse", () => parseMultipart(body, contentType));
    const { tool, settings, prompt, productSelections } = await AIUsage.measure(performanceContext, "request_fields_parse", () => {
      const tool = AIStudio.toolDefinition(fields.tool);
      if (!tool) throw studioError("Choose one of the five HFD AI Studio tools.");
      const legacyColors = Object.fromEntries(Object.entries(fields)
        .filter(([key]) => key.startsWith("color_") && key.length > 6)
        .map(([key, value]) => [key.slice(6), value]));
      return {
        tool,
        settings: parseStudioSettings(fields.settings),
        prompt: String(fields.prompt || "").trim().slice(0, 8000),
        productSelections: AIStudio.parseProductSelections(
          fields.selections,
          fields.productIds || fields.productId,
          fields.colors || legacyColors
        )
      };
    });
    rejectProjectStudioFields(fields);
    const productIds = productSelections.map(selection => selection.id);
    const productSelectionById = new Map(productSelections.map(selection => [selection.id, selection]));
    const user = await AIUsage.measure(performanceContext, "authentication", () =>
      workerContext?.user || (supabaseAdmin ? getAuthUser(req, supabaseAdmin) : Promise.resolve(null))
    );
    performanceContext.userId = user?.id;

    // parseMultipart returns files keyed by field name: { image: {buffer, originalname, mimetype}, ... }
    const sourceFile = files.image || null;
    const referenceFile = files.reference || null;
    const referenceFiles = [sourceFile, referenceFile].filter(Boolean);
    const needsExternalImageConsent = tool.key === "room-designer" || Boolean(sourceFile || referenceFile);
    if (needsExternalImageConsent
      && (fields.externalProcessingConsent !== "true" || fields.externalProcessingPurpose !== "ai-image-generation")) {
      throw studioError("Confirm that this generation will send its prompt and private room, floor-plan or reference images to HFD's external AI image-generation provider.", 400);
    }
    const externalProcessingConsent = fields.externalProcessingConsent === "true"
      && fields.externalProcessingPurpose === "ai-image-generation"
      ? {
        consented: true,
        purpose: "ai-image-generation",
        consentedAt: new Date().toISOString(),
        consentedBy: user?.id || null
      }
      : null;
    if (workerContext?.throwIfCancelled) await workerContext.throwIfCancelled();
    if (workerContext?.updateStatus) await workerContext.updateStatus("preparing_prompt", "Preparing room details and selected HFD products.");
    await AIUsage.measure(performanceContext, "input_validation", () => {
      for (const file of referenceFiles) {
        if (file.buffer.length > 25 * 1024 * 1024) throw studioError("Each uploaded image must be 25 MB or smaller.", 413);
        if (file.mimetype && !STUDIO_IMAGE_TYPES.has(String(file.mimetype).toLowerCase())
          && !/\.(jpe?g|png|webp|heic|heif|pdf|dwg|dxf|tiff?|bmp|svg)$/i.test(file.originalname || "")) {
          throw studioError("Unsupported upload format. Use JPG, PNG, WebP, HEIC, PDF, DWG, DXF, TIFF, BMP or SVG.", 415);
        }
      }

      const requiresSource = ["room-designer", "reference-transformation"].includes(tool.key);
      if (tool.key === "room-designer") validateRoomDesignerRequest(settings, sourceFile);
      if (requiresSource && !sourceFile) {
        throw studioError("Upload the source image you want to transform.");
      }
      if (tool.key === "reference-transformation" && !referenceFile) {
        throw studioError("Upload a reference image for the transformation direction.");
      }
    });

    if (workerContext?.updateStatus) await workerContext.updateStatus("searching_products", "Finding selected HFD products and preparing room images.");
    const [products, preparedUploads] = await Promise.all([
      AIUsage.measure(performanceContext, "product_lookup", () =>
        productIds.length && supabaseAdmin ? studioProducts(productIds) : Promise.resolve([])
      ),
      AIUsage.measure(performanceContext, "uploaded_image_preprocessing", () =>
        mapLimit(referenceFiles, 2, file => AIStudio.prepareReference(file.buffer, file.mimetype || ""))
      )
    ]);
    if (workerContext?.throwIfCancelled) await workerContext.throwIfCancelled();
    if (productIds.length && products.length !== productIds.length) {
      throw studioError("One or more selected HFD products are no longer active or available. Refresh the catalogue and try again.", 404);
    }

    const { productSummaries, productImageCandidates } = await AIUsage.measure(performanceContext, "product_summary_and_reference_selection", () => {
      const productSummaries = [];
      const productImageCandidates = [];
      for (const product of products) {
        const selection = productSelectionById.get(String(product.id)) || {};
        const colour = selection.color || "";
        const variant = AIStudio.variantFor(product, colour);
        const hasVariantCatalog = Array.isArray(product.attributes?.color_variants)
          && product.attributes.color_variants.length > 0;
        const availableColours = Array.isArray(product.attributes?.colors) ? product.attributes.colors : [];
        const colourAvailable = !colour
          || Boolean(variant)
          || (!hasVariantCatalog && availableColours.some(item => String(item?.name || "").toLowerCase() === colour.toLowerCase()));
        if (!colourAvailable) {
          throw studioError(`${product.name || "A selected product"} no longer offers the selected colour. Update the product selection and retry.`, 400);
        }
        if (tool.key === "room-designer" && colour && !variantImageList(variant).length) {
          throw studioError(`${product.name || "A selected HFD product"} has no image for the selected colour. Choose a colour with a product photo or update the catalogue image before generating.`, 422);
        }
        const sizeVariant = selection.sizeVariantId ? AIStudio.sizeVariantFor(product, selection.sizeVariantId) : null;
        if (selection.sizeVariantId && !sizeVariant) {
          throw studioError(`${product.name || "A selected product"} no longer offers the selected size. Update the product selection and retry.`, 400);
        }
        const variantImages = variantImageList(variant);
        const fallbackImages = productImageList(product);
        const chosenImages = (colour ? variantImages : (variantImages.length ? variantImages : fallbackImages))
          .slice(0, tool.key === "room-designer" ? 1 : 2);
        if (tool.key === "room-designer" && !chosenImages.length) {
          throw studioError(`${product.name || "A selected HFD product"} has no usable catalogue image. Add an image to that product before generating.`, 422);
        }
        const productIndex = productSummaries.length;
        productSummaries.push({
          ...AIStudio.productSummary(product, colour, sizeVariant),
          hasColourImage: variantImages.length > 0,
          referenceImagesUsed: 0
        });
        for (const url of chosenImages) productImageCandidates.push({ url, productIndex });
        if (tool.key === "product-360") {
          for (const url of fallbackImages.slice(0, 2)) productImageCandidates.push({ url, productIndex });
        }
      }
      return { productSummaries, productImageCandidates };
    });

    const primaryProduct = productSummaries[0] || null;
    const primaryColour = primaryProduct?.colorName || "";

    const maxReferenceImages = Math.min(6, Number(tool.maxImages) || 6);
    if (preparedUploads.length > maxReferenceImages) {
      throw studioError(`This image-generation tool accepts up to ${maxReferenceImages} room and reference images. Remove some references and retry.`, 422);
    }
    const references = preparedUploads;
    const productImageSlots = Math.max(0, maxReferenceImages - references.length);
    const selectedProductImages = await AIUsage.measure(performanceContext, "product_image_reference_selection", () => {
      if (tool.key !== "room-designer") return AIStudio.uniqueReferenceCandidates(productImageCandidates, productImageSlots);
      // One actual catalogue image per selected product, in selection order.
      // Deduplicate identical image URLs to avoid sending the same reference twice.
      const seenUrls = new Set();
      const selected = [];
      for (let productIndex = 0; productIndex < productSummaries.length; productIndex += 1) {
        const candidate = productImageCandidates.find(item => item.productIndex === productIndex);
        if (!candidate?.url) continue;
        const key = String(candidate.url).trim();
        if (seenUrls.has(key)) continue;
        seenUrls.add(key);
        selected.push(candidate);
      }
      if (selected.length > productImageSlots) {
        throw studioError("The selected room reference and selected HFD product images exceed this tool's reference-image limit. Remove a product or use fewer references.", 422);
      }
      return selected;
    });
    const productPreparationStartedAt = new Date().toISOString();
    const productPreparationStart = process.hrtime.bigint();
    const preparedProductImages = await AIUsage.measure(performanceContext, "product_image_download_preprocessing", () =>
      mapLimit(selectedProductImages, 3, async candidate => {
        try {
          return { ...candidate, reference: await prepareReferenceForStudio(candidate.url), failed: false };
        } catch (error) {
          return { ...candidate, reference: null, failed: true, error };
        }
      })
    );
    for (const item of preparedProductImages) {
      if (!item.reference) continue;
      references.push(item.reference);
      productSummaries[item.productIndex].referenceImagesUsed += 1;
    }
    if (preparedProductImages.some(item => item.failed)) {
      const productPreparationEndedAt = new Date().toISOString();
      AIUsage.record({
        ...performanceContext,
        operation: "product_image_preprocessing_partial_failure",
        startedAt: productPreparationStartedAt,
        endedAt: productPreparationEndedAt,
        durationMs: Number(process.hrtime.bigint() - productPreparationStart) / 1e6,
        outcome: "error",
        category: "image",
        errorDetails: { name: "ReferencePreparationError", category: "image" }
      });
      if (tool.key === "room-designer") {
        const failed = preparedProductImages.find(item => item.failed);
        const name = productSummaries[failed?.productIndex]?.name || "A selected HFD product";
        throw studioError(`${name}'s catalogue image could not be loaded as a visual reference. Update that image and retry.`, 422);
      }
      console.warn("[HFD][AI Studio] One or more product references could not be prepared.");
    }
    const providerDescription = await AIUsage.measure(performanceContext, "provider_resolution", () =>
      AIProviders.resolveProvider({ images: references, providerOverride: workerContext?.provider }).describe()
    );
    if (tool.key === "room-designer" && references.length > Number(providerDescription.maxInputImages || 0)) {
      throw studioError(
        `${providerDescription.label || "The selected AI provider"} accepts only ${Number(providerDescription.maxInputImages || 0)} visual reference image(s), but this design needs ${references.length} (room reference and selected product images). Select a provider that accepts multiple images; no text-only or partial-reference generation was attempted.`,
        422
      );
    }
    performanceContext.provider = providerDescription.provider;
    performanceContext.model = providerDescription.model || "";

    if (!references.length) {
      if (tool.key === "room-designer") {
        // Room designer can work from structured spec alone, but require minimum context.
        if (!AIStudio.hasRoomSpec(settings) && !productSummaries.length) {
          throw studioError("Add a room photo or floor plan, enter room dimensions, or select HFD products so the room design has a real source of truth.", 400);
        }
      } else {
        throw studioError(tool.key === "product-360"
          ? "This product does not have a usable reference image yet. Upload a product photo or add one to the catalogue first."
          : "A product reference image is required. Upload a photo or choose an HFD product with an image.");
      }
    }
    if (!prompt && !Object.keys(settings).length && !products.length && !(tool.key === "room-designer" && sourceFile)) {
      throw studioError("Add a short brief or choose the design settings so the AI knows what to create.");
    }

    let detectedOpenings = null;
    if (tool.key === "room-designer" && sourceFile && references[0]) {
      if (workerContext?.updateStatus) await workerContext.updateStatus("analyzing", "Analyzing your room reference.");
      const selectedRoomHint = settings.selectedRoom || settings.roomType;
      try {
        detectedOpenings = await AIUsage.measure(performanceContext, "floor_plan_analysis", () => AIStudio.analyzeFloorPlan({
          image: references[0],
          unit: AIStudio.roomSpec(settings).unit,
          roomWidth: settings.roomWidth,
          roomLength: settings.roomLength,
          selectedRoom: selectedRoomHint
        }));
      } catch {
        detectedOpenings = null;
      }
      if (!detectedOpenings?.analyzed || detectedOpenings.roomBoundary?.length < 4) {
        console.warn("[HFD][AI Studio] Room boundary analysis was inconclusive; continuing with the uploaded image and room settings.");
      }
      if (!selectedRoomHint && /\b(multiple|several|adjoining|more than one)\b/i.test(detectedOpenings?.notes || "")) {
        console.warn("[HFD][AI Studio] Multiple spaces may be visible; continuing with the uploaded image and room settings.");
      }
    }

    const anyMissingColourImage = productSummaries.some(item => item.colorName && !item.hasColourImage);
    if (workerContext?.updateStatus) await workerContext.updateStatus("preparing_prompt", "Preparing the room brief and selected product details.");
    const finalPrompt = await AIUsage.measure(performanceContext, "prompt_construction", () => {
      let composed = AIStudio.composePrompt(tool.key, {
        prompt,
        settings,
        product: primaryProduct,
        products: productSummaries,
        colorName: primaryColour,
        detectedOpenings,
        hasSourceImage: Boolean(sourceFile),
        documentAnalysis: references[0]?.documentAnalysis || null
      });
      if (anyMissingColourImage) {
        composed += "\n\nIMPORTANT: At least one requested colour has no dedicated colour photograph in the HFD catalogue. Use the supplied base product photograph and the requested colour swatch as guidance, keep the product shape/material/details identical, and do not claim the result is an exact colour representation.";
      }
      if (tool.key === "product-360") {
        composed += "\n\nReturn a single contact sheet: exactly 3 columns by 2 rows, six equal panels, no borders, no captions. Label order internally as: " + STUDIO_VIEW_LABELS.join(", ") + ".";
      }
      if (tool.key === "room-designer") {
        composed += "\n\nNO TEXT, NO WATERMARKS, NO LOGOS, NO SIGNATURES, NO LABELS, NO TYPOGRAPHY.";
      }
      return composed;
    });

    if (workerContext?.throwIfCancelled) await workerContext.throwIfCancelled();
    if (workerContext?.updateStatus) await workerContext.updateStatus("generating_image", "Sending your design to the image-generation service.");
    const generated = workerContext?.resumeGenerated || await AIProviders.generateImage({
      tool: tool.key,
      prompt: finalPrompt,
      images: references,
      aspectRatio: settings.aspectRatio || tool.defaultAspect,
      imageSize: settings.imageSize || "1K",
      maxWaitMs: workerContext ? 0 : undefined,
      providerOverride: workerContext?.provider,
      modelOverride: workerContext?.model,
      onProviderJob: workerContext?.onProviderJob,
      onProgress: workerContext?.onProgress,
      usage: { userId: user?.id, surface: "ai-studio", requestId: performanceContext.requestId, jobId: performanceContext.jobId, sourcePage: performanceContext.sourcePage, tool: tool.key }
    });
    performanceContext.provider = generated?.provider || performanceContext.provider;
    performanceContext.model = generated?.model || performanceContext.model;
    if (!performanceContext.jobId) performanceContext.jobId = generated?.meta?.jobId || "";
    if (workerContext?.updateStatus) await workerContext.updateStatus("processing_image", "The image is ready. Processing the result.");
    if (workerContext?.persistGenerated) await workerContext.persistGenerated(generated);
    if (workerContext?.throwIfCancelled) await workerContext.throwIfCancelled();
    const { data, mimeType: declaredMimeType, provider, model } = await AIUsage.measure(performanceContext, "generated_image_result_processing", () => {
      const rawData = String(generated?.data || generated?.dataUrl || "");
      const dataUrlMime = rawData.match(/^data:([^;,]+);base64,/i)?.[1] || "";
      return {
        data: dataUrlMime ? rawData.slice(rawData.indexOf(",") + 1) : rawData,
        mimeType: generated?.mimeType || dataUrlMime || "image/jpeg",
        provider: generated?.provider,
        model: generated?.model
      };
    });
    const mimeType = AIStudio.validateGeneratedImage(data, declaredMimeType);

    let splitViews = [];
    if (tool.key === "product-360" && data) {
      splitViews = await AIUsage.measure(performanceContext, "generated_image_postprocessing", () =>
        AIStudio.splitContactSheet(Buffer.from(data, "base64"), STUDIO_VIEW_LABELS)
      );
    }

    let creation = null;
    let persistenceError = "";
    if (workerContext?.updateStatus) await workerContext.updateStatus("saving_result", "Saving your completed design.");
    if (user && supabaseAdmin) {
      try {
        creation = await AIStudio.persistCreation({
          supabase: supabaseAdmin,
          user,
          tool: tool.key,
          title: primaryProduct?.name
            ? `${tool.label} - ${primaryProduct.name}`
            : `${tool.label}${settings.style ? ` - ${settings.style}` : ""}`,
          prompt,
          model,
          product: primaryProduct,
          colorName: primaryColour,
          references,
          generated: { data, mimeType },
          creationId: workerContext?.creationKey || "",
          parentId: workerContext?.parentCreationId || "",
          views: splitViews,
          performanceContext,
          metadata: {
            settings,
            toolLabel: tool.label,
            products: productSummaries,
            selectedProductIds: productSummaries.map(item => item.id),
            productReferenceImages: productSummaries.map(item => ({ id: item.id, image: item.image, referenceImagesUsed: item.referenceImagesUsed })),
            roomReference: tool.key === "room-designer" ? {
              attached: Boolean(sourceFile),
              originalName: sourceFile?.originalname || "",
              selectedRoom: settings.selectedRoom || settings.roomType || "",
              analysis: detectedOpenings?.source || ""
            } : undefined,
            generationJobId: workerContext?.jobId || "",
            designVersionId: workerContext?.jobId || "",
            parentCreationId: workerContext?.parentCreationId || "",
            externalProcessingConsent,
            provider,
            model,
            pricing: generated?.meta?.pricing || undefined,
            referenceValidation: {
              passed: true,
              attachedImageCount: references.length,
              providerImageLimit: Number(providerDescription.maxInputImages || 0)
            },
            finalOutput: { available: Boolean(data), mimeType },
            contentValidation: { performed: false, reason: "The configured image provider does not expose a deterministic visual-conformance check." },
            colorImageMissing: anyMissingColourImage,
            modelRequested: model || "",
            roomSpec: AIStudio.roomSpec(settings, detectedOpenings),
            detectedOpenings: detectedOpenings || undefined,
            disclaimer: "AI-generated concept. Actual products, colours, dimensions and availability may vary. Official marketing use requires administrator approval."
          }
        });
        if (creation && !creation.generatedUrl) creation.generatedUrl = `data:${mimeType};base64,${data}`;
      } catch (error) {
        if (workerContext) throw error;
        persistenceError = isMissingRelation(error) || /bucket|row-level security|permission/i.test(error.message || "")
          ? "Your design was generated, but it could not be saved to your HFD account yet. Apply the AI Studio migration and try saving again."
          : `Your design was generated, but saving failed: ${String(error.message || error).slice(0, 180)}`;
        console.warn("HFD AI Studio persistence failed:", error.message);
      }
    }

    const viewPayload = creation?.views?.length
      ? creation.views
      : splitViews.map(view => ({
        label: view.label,
        note: view.labelNote,
        url: `data:${view.mimeType};base64,${view.buffer.toString("base64")}`
      }));

    const imageUrl = creation?.generatedUrl || `data:${mimeType};base64,${data}`;
    return sendJson(res, 200, {
      ok: true,
      requestId: performanceContext.requestId,
      tool: tool.key,
      provider: provider || "free",
      model,
      generationId: creation?.id || null,
      // Backward-compatible string for existing clients/tests.
      image: imageUrl,
      imageMimeType: mimeType,
      imageData: { mimeType, data, url: imageUrl },
      views: viewPayload,
      products: productSummaries,
      detectedOpenings: detectedOpenings || undefined,
      promptUsed: finalPrompt,
      title: creation?.title || tool.label,
      settings,
      colorImageMissing: anyMissingColourImage,
      saved: Boolean(creation),
      persistenceError,
      creation: creationSummary(creation),
      disclaimer: "AI-generated concept. Actual products, colours, dimensions and availability may vary."
    });
    });
  } catch (error) {
    if (workerContext) throw error;
    const status = error.status || 500;
    if (status >= 500) console.error("HFD AI Studio error:", error.message);
    // Retry-After only makes sense for transient failures. Quota (billing),
    // auth, model and validation problems need a real fix, not a countdown.
    const transient = ["rate", "overload", "timeout", "network", "queue"].includes(error.category);
    const wait = transient && Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds > 0
      ? Math.min(Math.round(error.retryAfterSeconds), 90)
      : null;
    if (wait !== null) res.setHeader("Retry-After", String(wait));
    return sendJson(res, status, {
      error: error.message || "The AI Studio could not complete this request.",
      category: error.category || "",
      retryAfterSeconds: wait,
      requestId: performanceContext.requestId
    });
  }
}

function studioJobSummary(job) {
  const provider = String(job.provider || "").trim();
  const settings = AISettings.getAiSettings();
  const key = provider ? settings.keys[provider] || "" : "";
  const keySource = provider ? settings.sources[provider + "Key"] || "none" : "none";
  return {
    id: job.id,
    requestId: job.request_id || "",
    idempotencyKey: job.idempotency_key || "",
    sourcePage: job.source_page || "",
    status: job.status,
    stageMessage: job.stage_message || "",
    provider: job.provider || "",
    model: job.model || "",
    apiKeyHint: keySource === "anonymous" ? "anonymous" : (key ? AISettings.keyHint(key) : "none"),
    apiKeySource: keySource,
    error: job.error_message || "",
    cancelRequested: Boolean(job.cancel_requested_at),
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    completedAt: job.completed_at
  };
}

function studioSourcePage(req) {
  const sourcePage = String(req.headers["x-hfd-source-page"] || "");
  return ["/ai.html", "/ai", "/ai/"].includes(sourcePage) ? sourcePage : "api";
}

function studioJobRequestId(job) {
  return String(job?.request_id || job?.id || "");
}

function trackStudioHttpRequest(req, res, route) {
  req.hfdRequestId = req.hfdRequestId || crypto.randomUUID();
  req.hfdRouteMatched = route;
  res.setHeader("X-Request-Id", req.hfdRequestId);
  res.once("finish", () => {
    const status = res.statusCode;
    const userId = String(req.hfdAuthUserId || "");
    const details = {
      requestId: res.getHeader("X-Request-Id") || req.hfdRequestId,
      method: req.method,
      url: (() => { try { return new URL(req.url, "http://localhost").pathname; } catch { return "(invalid URL)"; } })(),
      routeMatched: req.hfdRouteMatched,
      userRef: userId ? crypto.createHash("sha256").update(userId).digest("hex").slice(0, 12) : "",
      responseStatus: status,
      errorDetails: status >= 400 ? {
        category: req.hfdErrorCategory || "http_error",
        name: req.hfdErrorName || "",
        status: req.hfdErrorStatus || status
      } : null
    };
    logServer(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "AI Studio HTTP request", JSON.stringify(details));
  });
}

function studioMethodNotAllowed(req, res, route, allow) {
  trackStudioHttpRequest(req, res, route);
  req.hfdErrorCategory = "method_not_allowed";
  req.hfdErrorName = "MethodNotAllowed";
  req.hfdErrorStatus = 405;
  res.setHeader("Allow", allow);
  return sendJson(res, 405, { error: `Use ${allow} for this AI Studio endpoint.` });
}

function studioJobInputMime(file) {
  const detected = AIStudio.detectImageMime(file.buffer);
  if (detected && STUDIO_IMAGE_TYPES.has(detected)) return detected;
  const declared = String(file.mimetype || "").toLowerCase();
  if (STUDIO_IMAGE_TYPES.has(declared)) return declared;
  const filename = String(file.originalname || "").toLowerCase();
  if (filename.endsWith(".pdf")) return "application/pdf";
  if (filename.endsWith(".dwg")) return "image/vnd.dwg";
  if (filename.endsWith(".dxf")) return "application/dxf";
  return declared;
}

function studioJobExtension(mimeType, filename) {
  const byMime = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "image/svg+xml": "svg", "image/tiff": "tiff", "image/bmp": "bmp", "application/pdf": "pdf", "application/acad": "dwg", "application/x-dwg": "dwg", "image/vnd.dwg": "dwg", "drawing/dwg": "dwg", "application/dxf": "dxf", "image/vnd.dxf": "dxf" };
  if (byMime[mimeType]) return byMime[mimeType];
  return String(filename || "").match(/\.(jpe?g|png|webp|heic|heif)$/i)?.[1]?.toLowerCase() || "img";
}

async function findStudioJobByKey(userId, key) {
  const { data, error } = await supabaseAdmin.from("ai_generation_jobs")
    .select("*").eq("user_id", userId).eq("idempotency_key", key).maybeSingle();
  if (error) throw error;
  return data;
}

async function handleStudioJobCreate(req, res) {
  const requestId = req.hfdRequestId || crypto.randomUUID();
  const sourcePage = studioSourcePage(req);
  const performanceContext = { requestId, sourcePage, surface: "ai-studio-job-submit" };
  res.setHeader("X-Request-Id", performanceContext.requestId);
  try {
    return await AIUsage.measure(performanceContext, "job_submission_total", async () => {
      const contentType = req.headers["content-type"] || "";
      if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
        throw studioError("Send the studio request as a multipart form upload.", 415);
      }
      if (req.headers["x-hfd-generation-action"] !== "generate-click") {
        throw studioError("Click Generate in AI Studio to submit a design.", 400);
      }
      if (rateLimited(req)) throw studioError("You've reached the AI Studio request limit. Please wait a little before trying again.", 429);
      if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
      const authContext = await AIUsage.measure(performanceContext, "authentication", () => getAuthContext(req, supabaseAdmin));
      if (!authContext) throw studioError("Sign in to your HFD account to start and recover a room-design job.", 401);
      const { user, sessionId } = authContext;
      performanceContext.userId = user.id;
      req.hfdAuthUserId = user.id;
      const body = await AIUsage.measure(performanceContext, "upload_receive", () =>
        readBody(req, 70 * 1024 * 1024, "The combined upload is larger than 70 MB. Please use smaller reference images.")
      );
      const { fields, files } = await AIUsage.measure(performanceContext, "multipart_parse", () => parseMultipart(body, contentType));
      rejectProjectStudioFields(fields);
      const tool = AIStudio.toolDefinition(fields.tool);
      if (!tool) throw studioError("Choose one of the five HFD AI Studio tools.");
      const settings = parseStudioSettings(fields.settings);
      const prompt = String(fields.prompt || "").trim().slice(0, 8000);
      const productSelections = AIStudio.parseProductSelections(fields.selections, fields.productIds || fields.productId, fields.colors);
      const requestedParentCreationId = String(fields.parentCreationId || "").trim();
      const parentCreationId = requestedParentCreationId
        ? await verifyStudioParentCreation(supabaseAdmin, {
          userId: user.id,
          creationId: requestedParentCreationId
        })
        : "";
      const sourceFile = files.image || null;
      const referenceFile = files.reference || null;
      const referenceFiles = [sourceFile, referenceFile].filter(Boolean);
      const needsExternalImageConsent = tool.key === "room-designer" || Boolean(sourceFile || referenceFile);
      if (needsExternalImageConsent
        && (fields.externalProcessingConsent !== "true" || fields.externalProcessingPurpose !== "ai-image-generation")) {
        throw studioError("Confirm that this generation will send its prompt and private room, floor-plan or reference images to HFD's external AI image-generation provider.", 400);
      }
      const externalProcessingConsent = fields.externalProcessingConsent === "true"
        && fields.externalProcessingPurpose === "ai-image-generation"
        ? {
          consented: true,
          purpose: "ai-image-generation",
          consentedAt: new Date().toISOString(),
          consentedBy: user.id
        }
        : null;

      for (const file of referenceFiles) {
        if (file.buffer.length > 25 * 1024 * 1024) throw studioError("Each uploaded image must be 25 MB or smaller.", 413);
        const mimeType = studioJobInputMime(file);
        if (!STUDIO_IMAGE_TYPES.has(mimeType)
          && !/\.(jpe?g|png|webp|heic|heif|pdf|dwg|dxf|tiff?|bmp|svg)$/i.test(file.originalname || "")) {
          throw studioError("Unsupported upload format. Use JPG, PNG, WebP, HEIC, PDF, DWG, DXF, TIFF, BMP or SVG.", 415);
        }
      }
      const requiresSource = ["room-designer", "reference-transformation"].includes(tool.key);
      if (tool.key === "room-designer") validateRoomDesignerRequest(settings, sourceFile);
      if (requiresSource && !sourceFile) throw studioError("Upload the source image you want to transform.");
      if (tool.key === "reference-transformation" && !referenceFile) throw studioError("Upload a reference image for the transformation direction.");
      if (!prompt && !Object.keys(settings).length && !productSelections.length && !(tool.key === "room-designer" && sourceFile)) {
        throw studioError("Add a short brief or choose the design settings so the AI knows what to create.");
      }

      const idempotencyKey = String(req.headers["idempotency-key"] || fields.idempotencyKey || "").trim();
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw studioError("The generation idempotency key is invalid.", 400);

      let existing;
      try {
        existing = await findStudioJobByKey(user.id, idempotencyKey);
      } catch (error) {
        if (isMissingRelation(error)) throw studioError(await studioJobMigrationMessage("Apply the AI generation jobs migration before starting a design."), 503);
        throw error;
      }
      if (existing) {
        if (existing.retry_of) throw studioError("This idempotency key is already associated with a retry request.", 409);
        return sendJson(res, 202, { ok: true, job: studioJobSummary(existing), reused: true });
      }

      const productIds = productSelections.map(selection => selection.id);
      let products = [];
      if (productIds.length) {
        products = await AIUsage.measure(performanceContext, "product_lookup", () => studioProducts(productIds));
        if (products.length !== productIds.length) {
          throw studioError("One or more selected HFD products are no longer active or available. Refresh the catalogue and try again.", 404);
        }
      }

      const jobId = crypto.randomUUID();
      performanceContext.jobId = jobId;
      const creationKey = crypto.randomUUID();
      const providerMode = AIProviders.selectedProviderId();
      const likelyImageInputs = Boolean(sourceFile || referenceFile || products.some(product => productImageList(product).length));
      const providerDescription = await AIUsage.measure(performanceContext, "provider_resolution", () =>
        AIProviders.resolveProvider({
          images: likelyImageInputs ? [{}] : [],
          providerOverride: providerMode
        }).describe()
      );
      if (providerMode === "fal" && !providerDescription.configured) {
        throw studioError("fal is not configured. Set FAL_KEY in server/.env and restart the HFD server and worker.", 503);
      }
      if (providerMode === "cloudflare" && !providerDescription.configured) {
        throw studioError("Cloudflare Workers AI is not configured. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in server/.env, and verify CLOUDFLARE_AI_DAILY_REQUEST_LIMIT.", 503);
      }
      if (providerMode === "fal" && tool.key === "room-designer" && !productSelections.length) {
        throw studioError("Select at least one active HFD product to use with the room photo on fal.", 400);
      }
      if (providerMode === "cloudflare" && tool.key === "room-designer" && !productSelections.length) {
        throw studioError("Select at least one active HFD product to use with the room photo on Cloudflare Workers AI.", 400);
      }
      performanceContext.provider = providerDescription.provider;
      performanceContext.model = providerDescription.model || "";
      const sourcePaths = {};
      try {
        await Promise.all(Object.entries({ image: sourceFile, reference: referenceFile }).map(async ([fieldName, file]) => {
          if (!file) return;
          const prepared = await AIUsage.measure(performanceContext, `job_input_preprocessing_${fieldName}`, () =>
            AIStudio.prepareReference(file.buffer, studioJobInputMime(file))
          );
          const mimeType = prepared.mimeType;
          const objectPath = `${user.id}/jobs/${jobId}/input-${fieldName}.${studioJobExtension(mimeType, file.originalname)}`;
          await AIUsage.measure(performanceContext, `storage_upload_job_input_${fieldName}`, () =>
            AIStudio.uploadBuffer(supabaseAdmin, AIStudio.AI_BUCKET, objectPath, prepared.buffer, mimeType)
          );
          sourcePaths[fieldName] = objectPath;
        }));

        const row = {
          id: jobId,
          user_id: user.id,
          session_id: sessionId,
          request_id: requestId,
          source_page: sourcePage,
          idempotency_key: idempotencyKey,
          creation_key: creationKey,
          tool: tool.key,
          status: "queued",
          stage_message: "Your design is queued for processing.",
          payload: {
            settings,
            prompt,
            selections: productSelections,
            externalProcessingConsent,
            parentCreationId,
            language: String(fields.language || settings.language || "en")
          },
          source_paths: sourcePaths,
          provider_mode: providerMode,
          provider: providerDescription.provider,
          model: providerDescription.model
        };
        const { data, error } = await supabaseAdmin.from("ai_generation_jobs").insert(row).select("*").single();
        if (error) {
          if (error.code === "23505") {
            const duplicate = await findStudioJobByKey(user.id, idempotencyKey);
            if (duplicate) {
              if (duplicate.retry_of) throw studioError("This idempotency key is already associated with a retry request.", 409);
              const duplicatePaths = Object.values(sourcePaths);
              if (duplicatePaths.length) {
                const { error: cleanupError } = await supabaseAdmin.storage.from(AIStudio.AI_BUCKET).remove(duplicatePaths);
                if (cleanupError) console.warn("Duplicate AI job input cleanup failed:", cleanupError.message);
              }
              return sendJson(res, 202, { ok: true, job: studioJobSummary(duplicate), reused: true });
            }
          }
          throw error;
        }
        return sendJson(res, 202, { ok: true, job: studioJobSummary(data), reused: false });
      } catch (error) {
        const paths = Object.values(sourcePaths);
        if (paths.length) await supabaseAdmin.storage.from(AIStudio.AI_BUCKET).remove(paths);
        throw error;
      }
    });
  } catch (error) {
    const missingMigration = isMissingRelation(error);
    const status = missingMigration ? 503 : error.status || 500;
    req.hfdErrorCategory = error.category || "job_submission";
    req.hfdErrorName = error.name || "Error";
    req.hfdErrorStatus = status;
    if (status >= 500) console.error("HFD AI Studio job submission failed:", error.message);
    if (missingMigration) return sendJson(res, status, { error: await studioJobMigrationMessage("Apply the AI generation jobs migration before starting a design.") });
    return sendJson(res, status, { error: error.message || "Could not queue the AI Studio job.", requestId: performanceContext.requestId });
  }
}

async function loadStudioJobResult(job, userId) {
  if (!job.creation_id) return null;
  const creation = await AIStudio.getCreation({
    supabase: supabaseAdmin,
    userId,
    id: job.creation_id
  });
  if (!creation) return null;
  return {
    ok: true,
    requestId: studioJobRequestId(job),
    tool: creation.tool,
    model: creation.model,
    generationId: creation.id,
    title: creation.title,
    prompt: creation.prompt,
    image: creation.generatedUrl,
    imageMimeType: creation.generatedMime || "image/jpeg",
    imageData: { mimeType: creation.generatedMime || "image/jpeg", url: creation.generatedUrl },
    views: creation.views || [],
    products: creation.metadata?.products || [],
    settings: creation.metadata?.settings || {},
    activeViewMode: creation.metadata?.settings?.viewMode || "front",
    detectedOpenings: creation.metadata?.detectedOpenings,
    designVersionId: creation.metadata?.designVersionId || "",
    parentCreationId: creation.parentId || "",
    saved: true
  };
}

async function handleStudioJobRead(req, res, url) {
  const performanceContext = { requestId: crypto.randomUUID(), surface: "ai-studio-job-status" };
  res.setHeader("X-Request-Id", performanceContext.requestId);
  try {
    if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
    const user = await getAuthUser(req, supabaseAdmin);
    if (!user) throw studioError("Sign in to view your AI Studio jobs.", 401);
    req.hfdAuthUserId = user.id;
    if (url.pathname === "/api/ai-studio/jobs") {
      const { data, error } = await supabaseAdmin.from("ai_generation_jobs")
        .select("id,idempotency_key,request_id,source_page,status,stage_message,provider,model,error_message,cancel_requested_at,created_at,updated_at,completed_at")
        .eq("user_id", user.id)
        .in("status", ["queued","analyzing","searching_products","preparing_prompt","generating_image","processing_image","saving_result","completed","failed","cancelled"])
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return sendJson(res, 200, { ok: true, jobs: (data || []).map(studioJobSummary) });
    }

    const match = url.pathname.match(/^\/api\/ai-studio\/jobs\/([0-9a-f-]{36})$/i);
    if (!match) throw studioError("Invalid AI Studio job ID.", 400);
    const { data: job, error } = await AIUsage.measure(
      { ...performanceContext, jobId: match[1], userId: user.id },
      "job_status_lookup",
      () => supabaseAdmin.from("ai_generation_jobs")
        .select("*").eq("id", match[1]).eq("user_id", user.id).maybeSingle()
    );
    if (error) throw error;
    if (!job) throw studioError("This AI Studio job was not found.", 404);
    const body = { ok: true, job: studioJobSummary(job) };
    if (job.status === "completed") {
      body.result = await AIUsage.measure(
        { ...performanceContext, jobId: job.id, userId: user.id, provider: job.provider, model: job.model, sourcePage: job.source_page || "api" },
        "job_result_hydration",
        () => loadStudioJobResult(job, user.id)
      );
    }
    return sendJson(res, 200, body);
  } catch (error) {
    const missingMigration = isMissingRelation(error);
    const status = missingMigration ? 503 : error.status || 500;
    req.hfdErrorCategory = error.category || "job_status";
    req.hfdErrorName = error.name || "Error";
    req.hfdErrorStatus = status;
    if (missingMigration) return sendJson(res, status, { error: await studioJobMigrationMessage("Apply the AI generation jobs migration before using generation history.") });
    return sendJson(res, status, { error: error.message || "Could not load the AI Studio job." });
  }
}

async function handleStudioJobCancel(req, res, jobId) {
  try {
    if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
    const user = await getAuthUser(req, supabaseAdmin);
    if (!user) throw studioError("Sign in to cancel your AI Studio job.", 401);
    req.hfdAuthUserId = user.id;
    const { data: job, error } = await supabaseAdmin.from("ai_generation_jobs")
      .select("*").eq("id", jobId).eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (!job) throw studioError("This AI Studio job was not found.", 404);
    if (["completed","failed","cancelled"].includes(job.status)) {
      return sendJson(res, 200, { ok: true, job: studioJobSummary(job) });
    }

    const now = new Date().toISOString();
    const patch = job.status === "queued"
      ? { status: "cancelled", stage_message: "Cancelled before processing.", completed_at: now, updated_at: now }
      : { cancel_requested_at: now, stage_message: "Cancellation requested; waiting for the worker and provider.", updated_at: now };
    const { data: updated, error: updateError } = await supabaseAdmin.from("ai_generation_jobs")
      .update(patch).eq("id", job.id).eq("user_id", user.id).select("*").single();
    if (updateError) throw updateError;

    if (job.provider_job_id && typeof AIProviders.PROVIDERS[job.provider]?.cancelJob === "function") {
      const confirmed = await AIProviders.cancelGeneration({ provider: job.provider, jobId: job.provider_job_id, model: job.model });
      if (confirmed) {
        const { data: cancelled, error: cancelError } = await supabaseAdmin.from("ai_generation_jobs")
          .update({ status: "cancelled", stage_message: "Cancelled with the image-generation provider.", completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("id", job.id).eq("user_id", user.id).select("*").single();
        if (cancelError) throw cancelError;
        return sendJson(res, 200, { ok: true, job: studioJobSummary(cancelled), providerCancellationConfirmed: true });
      }
    }
    return sendJson(res, 202, { ok: true, job: studioJobSummary(updated), providerCancellationConfirmed: false });
  } catch (error) {
    req.hfdErrorCategory = error.category || "job_cancel";
    req.hfdErrorName = error.name || "Error";
    req.hfdErrorStatus = error.status || 500;
    return sendJson(res, error.status || 500, { error: error.message || "Could not cancel the AI Studio job." });
  }
}

async function handleStudioJobRetry(req, res, jobId) {
  try {
    if (req.headers["x-hfd-generation-action"] !== "generate-click") {
      throw studioError("Click Generate in AI Studio to submit a retry.", 400);
    }
    const requestId = req.hfdRequestId || crypto.randomUUID();
    const sourcePage = studioSourcePage(req);
    const idempotencyKey = String(req.headers["idempotency-key"] || "").trim();
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      throw studioError("The retry idempotency key is invalid.", 400);
    }
    if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
    const authContext = await getAuthContext(req, supabaseAdmin);
    if (!authContext) throw studioError("Sign in to retry your AI Studio job.", 401);
    const { user, sessionId } = authContext;
    req.hfdAuthUserId = user.id;
    const body = await readJson(req, 16 * 1024);
    if (body?.externalProcessingConsent !== true || body?.externalProcessingPurpose !== "ai-image-generation") {
      throw studioError("Confirm external AI image-generation processing again before submitting this retry.", 400);
    }
    const { data: oldJob, error } = await supabaseAdmin.from("ai_generation_jobs")
      .select("*").eq("id", jobId).eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (!oldJob) throw studioError("This AI Studio job was not found.", 404);
    if (oldJob.status !== "failed") throw studioError("Only failed jobs can be retried.", 409);

    const existing = await findStudioJobByKey(user.id, idempotencyKey);
    if (existing) {
      if (existing.retry_of !== oldJob.id) throw studioError("This idempotency key is already associated with another request.", 409);
      return sendJson(res, 202, { ok: true, job: studioJobSummary(existing), reused: true });
    }

    const newJob = {
      id: crypto.randomUUID(),
      user_id: user.id,
      session_id: sessionId,
      request_id: requestId,
      source_page: sourcePage,
      retry_of: oldJob.id,
      idempotency_key: idempotencyKey,
      creation_key: crypto.randomUUID(),
      tool: oldJob.tool,
      status: "queued",
      stage_message: "Your retry is queued for processing.",
      payload: {
        ...(isPlainObject(oldJob.payload) ? oldJob.payload : {}),
        externalProcessingConsent: {
          consented: true,
          purpose: "ai-image-generation",
          consentedAt: new Date().toISOString(),
          consentedBy: user.id
        }
      },
      source_paths: oldJob.source_paths,
      result_path: oldJob.result_path,
      provider_mode: oldJob.provider_mode,
      provider: oldJob.provider,
      model: oldJob.model
    };
    const { data, error: insertError } = await supabaseAdmin.from("ai_generation_jobs").insert(newJob).select("*").single();
    if (insertError) {
      if (insertError.code === "23505") {
        const duplicate = await findStudioJobByKey(user.id, idempotencyKey);
        if (duplicate?.retry_of === oldJob.id) {
          res.setHeader("X-Request-Id", requestId);
          return sendJson(res, 202, { ok: true, job: studioJobSummary(duplicate), reused: true });
        }
        if (duplicate) throw studioError("This idempotency key is already associated with another request.", 409);
      }
      throw insertError;
    }
    res.setHeader("X-Request-Id", requestId);
    return sendJson(res, 202, { ok: true, job: studioJobSummary(data) });
  } catch (error) {
    req.hfdErrorCategory = error.category || "job_retry";
    req.hfdErrorName = error.name || "Error";
    req.hfdErrorStatus = error.status || 500;
    if (isMissingRelation(error)) return sendJson(res, 503, { error: await studioJobMigrationMessage("Apply the AI generation jobs migration before retrying.") });
    return sendJson(res, error.status || 500, { error: error.message || "Could not retry the AI Studio job." });
  }
}

function multipartForStudioJob(job, files) {
  const boundary = `hfd-${crypto.randomUUID()}`;
  const parts = [];
  const appendField = (name, value) => {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value ?? "")}\r\n`));
  };
  const payload = job.payload || {};
  appendField("tool", job.tool);
  appendField("settings", JSON.stringify(payload.settings || {}));
  appendField("prompt", payload.prompt || "");
  appendField("selections", JSON.stringify(payload.selections || []));
  appendField("externalProcessingConsent", payload.externalProcessingConsent?.consented === true ? "true" : "false");
  appendField("externalProcessingPurpose", payload.externalProcessingConsent?.purpose || "");
  for (const [fieldName, file] of Object.entries(files)) {
    if (!file) continue;
    const filename = String(file.originalname || `${fieldName}.jpg`).replace(/["\r\n]/g, "");
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${file.mimetype || "application/octet-stream"}\r\n\r\n`));
    parts.push(file.buffer);
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    boundary,
    body: Buffer.concat(parts)
  };
}

async function createStudioWorkerContext(job, workerId) {
  const isTerminal = status => ["completed","failed","cancelled"].includes(status);
  let lastProgressAt = 0;
  let lastProgressKey = "";
  const readJob = async () => {
    const { data, error } = await supabaseAdmin.from("ai_generation_jobs")
      .select("id,status,cancel_requested_at,worker_id")
      .eq("id", job.id).maybeSingle();
    if (error) throw error;
    return data;
  };
  const update = async patch => {
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin.from("ai_generation_jobs")
      .update({ updated_at: now, lease_expires_at: new Date(Date.now() + 90000).toISOString(), ...patch })
      .eq("id", job.id).eq("worker_id", workerId)
      .select("*").maybeSingle();
    if (error) throw error;
    if (data) Object.assign(job, data);
    else {
      const current = await readJob();
      if (current && isTerminal(current.status)) return current;
      throw new Error("The generation worker lost its job lease.");
    }
    return data;
  };
  const checkCancelled = async () => {
    const current = await readJob();
    if (!current) throw new Error("The generation job no longer exists.");
    return current.status === "cancelled" || Boolean(current.cancel_requested_at);
  };
  const throwIfCancelled = async () => {
    if (await checkCancelled()) {
      throw Object.assign(new Error("Generation was cancelled by the customer."), { status: 409, category: "cancelled" });
    }
  };

  return {
    jobId: job.id,
    requestId: studioJobRequestId(job),
    sourcePage: job.source_page || "api",
    user: { id: job.user_id },
    parentCreationId: job.payload?.parentCreationId || "",
    sourcePaths: job.source_paths || {},
    creationKey: job.creation_key,
    provider: job.provider,
    model: job.model,
    updateStatus: async (status, message, extra = {}) => {
      await throwIfCancelled();
      return update({
        status,
        stage_message: String(message || "").slice(0, 240),
        ...extra
      });
    },
    throwIfCancelled,
    isCancelled: checkCancelled,
    onProviderJob: async ({ provider, jobId, pricing }) => {
      const payload = { ...(job.payload || {}) };
      if (pricing) payload.falPricingEstimate = pricing;
      return update({
        status: "generating_image",
        provider,
        provider_job_id: String(jobId || ""),
        payload,
        stage_message: "The image service accepted the job. Waiting for its queue."
      });
    },
    onProgress: async progress => {
      const message = String(progress.message || "Generating your design.").slice(0, 240);
      const progressKind = /queue/i.test(message) ? "queue" : /generat|processing/i.test(message) ? "processing" : message;
      const progressKey = `${progress.provider || job.provider}|${progressKind}`;
      if (progressKey === lastProgressKey && Date.now() - lastProgressAt < 10000) return true;
      if (await checkCancelled()) return false;
      const result = await update({
        status: "generating_image",
        provider: progress.provider || job.provider,
        provider_job_id: progress.jobId || job.provider_job_id,
        stage_message: message
      });
      lastProgressKey = progressKey;
      lastProgressAt = Date.now();
      return result ? true : false;
    },
    onPricing: async pricing => {
      if (isTerminal(job.status)) return;
      const payload = { ...(job.payload || {}), falPricingEstimate: pricing };
      return AIUsage.measure(
        { requestId: studioJobRequestId(job), jobId: job.id, userId: job.user_id, provider: "fal", model: job.model, surface: "ai-studio", sourcePage: job.source_page || "api" },
        "job_pricing_metadata_update",
        () => update({ payload })
      );
    },
    persistGenerated: async generated => {
      if (job.result_path) return job.result_path;
      const raw = String(generated?.data || generated?.dataUrl || "");
      const dataUrlMatch = raw.match(/^data:([^;,]+);base64,/i);
      const mimeType = generated?.mimeType || dataUrlMatch?.[1] || "image/jpeg";
      const encoded = dataUrlMatch ? raw.slice(raw.indexOf(",") + 1) : raw;
      if (!encoded) throw new Error("The image provider returned no image data to save.");
      const objectPath = `${job.user_id}/jobs/${job.id}/provider-result.${studioJobExtension(mimeType, "")}`;
      await AIStudio.uploadBuffer(
        supabaseAdmin,
        AIStudio.AI_BUCKET,
        objectPath,
        Buffer.from(encoded, "base64"),
        mimeType,
        { upsert: true }
      );
      await update({
        result_path: objectPath,
        provider: generated.provider || job.provider,
        model: generated.model || job.model,
        status: "processing_image",
        stage_message: "The image is ready. Processing the result."
      });
      return objectPath;
    },
    updateJob: update
  };
}

async function downloadPrivateStudioObject(objectPath) {
  const { data, error } = await supabaseAdmin.storage.from(AIStudio.AI_BUCKET).download(objectPath);
  if (error) throw error;
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(await data.arrayBuffer());
  return {
    buffer,
    mimeType: AIStudio.detectImageMime(buffer) || data?.type || "image/jpeg"
  };
}

async function processStudioJob(job, workerId) {
  let context;
  let heartbeat;
  let workerError = null;
  const workerStartedAt = new Date();
  const workerStart = process.hrtime.bigint();
  const queuedDurationMs = workerStartedAt.getTime() - Date.parse(job.created_at || "");
  if (Number.isFinite(queuedDurationMs) && queuedDurationMs > 0) {
    AIUsage.record({
      surface: "ai-studio",
      operation: "generation_job_queue_wait",
      requestId: studioJobRequestId(job),
      jobId: job.id,
      sourcePage: job.source_page || "api",
      provider: job.provider,
      model: job.model,
      startedAt: job.created_at,
      endedAt: workerStartedAt.toISOString(),
      durationMs: queuedDurationMs,
      retryCount: Math.max(0, Number(job.attempt_count || 0) - 1),
      userId: job.user_id
    });
  }
  try {
    context = await createStudioWorkerContext(job, workerId);
    heartbeat = setInterval(() => {
      void context.updateJob({ lease_expires_at: new Date(Date.now() + 90000).toISOString() })
        .catch(error => console.error("HFD AI job heartbeat failed:", error.message));
    }, 20000);
    if (typeof heartbeat.unref === "function") heartbeat.unref();

    if (job.creation_key) {
      const { data: existingCreation, error } = await supabaseAdmin.from("ai_creations")
        .select("id").eq("id", job.creation_key).eq("user_id", job.user_id).maybeSingle();
      if (error) throw error;
      if (existingCreation) {
        await context.updateJob({
          status: "completed",
          creation_id: existingCreation.id,
          stage_message: "Your design is ready.",
          completed_at: new Date().toISOString(),
          worker_id: null,
          lease_expires_at: null
        });
        return;
      }
    }

    const sourcePaths = job.source_paths || {};
    const files = {};
    await Promise.all(["image","reference"].map(async name => {
      const objectPath = sourcePaths[name];
      if (!objectPath) return;
      const stored = await downloadPrivateStudioObject(objectPath);
      files[name] = {
        buffer: stored.buffer,
        mimetype: stored.mimeType,
        originalname: objectPath.split("/").pop() || `${name}.jpg`
      };
    }));

    let resumeGenerated = null;
    if (job.result_path) {
      const stored = await downloadPrivateStudioObject(job.result_path);
      resumeGenerated = {
        dataUrl: `data:${stored.mimeType};base64,${stored.buffer.toString("base64")}`,
        mimeType: stored.mimeType,
        provider: job.provider,
        model: job.model,
        meta: { jobId: job.provider_job_id || "", pricing: job.payload?.falPricingEstimate || undefined }
      };
    } else if (job.provider_job_id && typeof AIProviders.PROVIDERS[job.provider]?.resumeImageGeneration === "function") {
      await context.updateStatus("generating_image", `Reconnecting to the existing ${job.provider} generation job.`);
      resumeGenerated = await AIProviders.resumeImageGeneration({
        provider: job.provider,
        jobId: job.provider_job_id,
        model: job.model,
        usage: { userId: job.user_id, surface: "ai-studio", requestId: studioJobRequestId(job), jobId: job.id, sourcePage: job.source_page || "api" },
        onProgress: context.onProgress
      });
      if (job.payload?.falPricingEstimate) {
        resumeGenerated.meta = { ...(resumeGenerated.meta || {}), pricing: job.payload.falPricingEstimate };
      }
      await context.persistGenerated(resumeGenerated);
    }

    await context.throwIfCancelled();
    const multipart = multipartForStudioJob(job, files);
    const request = Readable.from([multipart.body]);
    request.headers = { "content-type": `multipart/form-data; boundary=${multipart.boundary}` };
    request.socket = { remoteAddress: "127.0.0.1" };
    const response = {
      headersSent: false,
      writableEnded: false,
      statusCode: 0,
      setHeader() {},
      writeHead(status) { this.statusCode = status; this.headersSent = true; },
      end(body) { this.body = Buffer.from(body || ""); this.writableEnded = true; }
    };
    await handleStudioGenerate(request, response, { ...context, resumeGenerated });
    let result;
    try { result = JSON.parse(response.body?.toString("utf8") || "{}"); } catch { result = {}; }
    if (response.statusCode !== 200 || !result.ok || !result.creation?.id) {
      throw Object.assign(new Error(result.error || result.persistenceError || "The design could not be saved."), {
        status: response.statusCode || 500,
        category: result.category || "generation"
      });
    }

    await context.updateJob({
      status: "completed",
      provider: result.provider || job.provider,
      model: result.model || job.model,
      creation_id: result.creation.id,
      stage_message: "Your design is ready.",
      error_message: null,
      completed_at: new Date().toISOString(),
      worker_id: null,
      lease_expires_at: null
    });
  } catch (error) {
    workerError = error;
    const latest = context ? await context.isCancelled().catch(() => false) : false;
    const cancelled = error.category === "cancelled" || latest;
    const patch = {
      status: cancelled ? "cancelled" : "failed",
      stage_message: cancelled ? "Generation cancelled." : "Generation failed.",
      error_message: String(error.message || "The AI Studio worker could not complete this job.").slice(0, 500),
      completed_at: new Date().toISOString(),
      worker_id: null,
      lease_expires_at: null
    };
    if (context) {
      await context.updateJob(patch).catch(updateError => console.error("Could not save AI job failure status:", updateError.message));
    } else {
      const { error: updateError } = await supabaseAdmin.from("ai_generation_jobs")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", job.id).eq("worker_id", workerId);
      if (updateError) console.error("Could not save AI job failure status:", updateError.message);
      job.status = patch.status;
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    const completedAt = new Date();
    const succeeded = job.status === "completed";
    AIUsage.record({
      surface: "ai-studio",
      operation: "generation_job_worker",
      requestId: studioJobRequestId(job),
      jobId: job.id,
      sourcePage: job.source_page || "api",
      provider: job.provider,
      model: job.model,
      startedAt: workerStartedAt.toISOString(),
      endedAt: completedAt.toISOString(),
      outcome: succeeded ? "success" : "error",
      category: workerError?.category || (succeeded ? "" : job.status || "worker"),
      status: workerError?.status || null,
      durationMs: Number(process.hrtime.bigint() - workerStart) / 1e6,
      retryCount: Math.max(0, Number(job.attempt_count || 0) - 1),
      userId: job.user_id,
      errorDetails: workerError ? {
        name: workerError.name || "Error",
        category: workerError.category || "worker",
        status: workerError.status || null,
        code: workerError.code || ""
      } : undefined
    });
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runStudioJobWorker({ shouldStop = () => false, pollIntervalMs = 1000 } = {}) {
  if (!supabaseAdmin) throw new Error("Supabase service credentials are required to run the AI Studio worker.");
  const workerId = crypto.randomUUID();
  logServer("info", `AI Studio job worker started (worker ${workerId}).`);
  let failureBackoff = pollIntervalMs;
  while (!shouldStop()) {
    let data;
    let error;
    try {
      ({ data, error } = await supabaseAdmin.rpc("claim_ai_generation_job", { p_worker_id: workerId }));
    } catch (caught) {
      error = caught;
    }
    if (error) {
      if (/claim_ai_generation_job|function.+not found|schema cache/i.test(error.message || "")) {
        throw new Error(await studioJobMigrationMessage(`Could not claim an AI Studio job. Apply the AI generation jobs migration: ${error.message}`));
      }
      logServer("warn", "AI Studio job queue is temporarily unavailable; retrying without resubmitting a provider job.", error);
      await sleep(failureBackoff);
      failureBackoff = Math.min(failureBackoff * 2, 30000);
      continue;
    }
    failureBackoff = pollIntervalMs;
    const job = Array.isArray(data) ? data[0] : data;
    if (!job) {
      await sleep(pollIntervalMs);
      continue;
    }
    await processStudioJob(job, workerId);
  }
  logServer("info", `AI Studio job worker stopped (worker ${workerId}).`);
}

async function handleStudioList(req, res, url) {
  const performanceContext = { requestId: crypto.randomUUID(), surface: "ai-studio-history" };
  res.setHeader("X-Request-Id", performanceContext.requestId);
  try {
    return await AIUsage.measure(performanceContext, "saved_designs_request_total", async () => {
      if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
      const user = await AIUsage.measure(performanceContext, "authentication", () => getAuthUser(req, supabaseAdmin));
      if (!user) throw studioError("Sign in to view your saved AI designs.", 401);
      performanceContext.userId = user.id;
      const items = await AIStudio.listCreations({
        supabase: supabaseAdmin,
        userId: user.id,
        tool: url.searchParams.get("tool") || "",
        limit: url.searchParams.get("limit") || 40,
        performanceContext
      });
      return sendJson(res, 200, { ok: true, creations: items.map(creationSummary) });
    });
  } catch (error) {
    if (isMissingRelation(error)) return sendJson(res, 503, { error: "The AI Studio migration has not been applied yet." });
    return sendJson(res, error.status || 500, { error: error.message || "Could not load your saved AI designs.", requestId: performanceContext.requestId });
  }
}

async function handleStudioGet(req, res, id) {
  const performanceContext = { requestId: crypto.randomUUID(), surface: "ai-studio-history" };
  res.setHeader("X-Request-Id", performanceContext.requestId);
  try {
    return await AIUsage.measure(performanceContext, "saved_design_request_total", async () => {
      if (!supabaseAdmin) throw studioError("Server Supabase credentials are not configured.", 503);
      const user = await AIUsage.measure(performanceContext, "authentication", () => getAuthUser(req, supabaseAdmin));
      if (!user) throw studioError("Sign in to open your saved AI designs.", 401);
      performanceContext.userId = user.id;
      const creation = await AIStudio.getCreation({
        supabase: supabaseAdmin,
        userId: user.id,
        id,
        performanceContext
      });
      if (!creation) throw studioError("That AI design could not be found.", 404);
      return sendJson(res, 200, { creation: creationSummary(creation) });
    });
  } catch (error) {
    if (isMissingRelation(error)) return sendJson(res, 503, { error: "The AI Studio migration has not been applied yet." });
    return sendJson(res, error.status || 500, { error: error.message || "Could not open this AI design.", requestId: performanceContext.requestId });
  }
}

async function handleStudioDelete(req, res, id) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const user = await getAuthUser(req, supabaseAdmin);
  if (!user) return sendJson(res, 401, { error: "Sign in to manage your saved AI designs." });
  try {
    const removed = await AIStudio.deleteCreation({ supabase: supabaseAdmin, userId: user.id, id });
    if (!removed) return sendJson(res, 404, { error: "That AI design could not be found." });
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    if (isMissingRelation(error)) return sendJson(res, 503, { error: "The AI Studio migration has not been applied yet." });
    return sendJson(res, 500, { error: error.message || "Could not delete this AI design." });
  }
}

async function handleStudioDownload(req, res, id, url) {
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const user = await getAuthUser(req, supabaseAdmin);
  if (!user) return sendJson(res, 401, { error: "Sign in to download your saved AI designs." });
  try {
    const creation = await AIStudio.getCreation({ supabase: supabaseAdmin, userId: user.id, id });
    if (!creation) return sendJson(res, 404, { error: "That AI design could not be found." });
    const viewIndex = Number(url.searchParams.get("view"));
    const objectPath = Number.isInteger(viewIndex) && viewIndex >= 0
      ? creation.views[viewIndex]?.path
      : creation.generatedPath;
    if (!objectPath) return sendJson(res, 404, { error: "No downloadable file was stored for this design." });
    const { data, error } = await supabaseAdmin.storage.from(AIStudio.AI_BUCKET).download(objectPath);
    if (error || !data) throw error || new Error("The stored image could not be read.");
    const buffer = Buffer.from(await data.arrayBuffer());
    const mimeType = creation.generatedMime || creation.metadata?.generatedMime || "image/jpeg";
    const extension = /png/i.test(mimeType) ? "png" : "jpg";
    return sendBuffer(res, 200, buffer, mimeType,
      `hfd-ai-${String(creation.tool || "design")}-${id.slice(0, 8)}.${extension}`);
  } catch (error) {
    return sendJson(res, error.status || 500, { error: error.message || "Could not download this AI design." });
  }
}

async function handleStudioPresentation(req, res, id) {
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const user = await getAuthUser(req, supabaseAdmin);
  if (!user) return sendJson(res, 401, { error: "Sign in to download your design presentation." });
  try {
    const creation = await AIStudio.getCreation({ supabase: supabaseAdmin, userId: user.id, id });
    if (!creation) return sendJson(res, 404, { error: "That AI design could not be found." });
    if (!["room-designer", "reference-transformation"].includes(creation.tool)) {
      return sendJson(res, 400, { error: "A PDF presentation is available for room designs and reference transformations." });
    }
    const storage = supabaseAdmin.storage.from(AIStudio.AI_BUCKET);
    const readPath = async path => {
      if (!path) return null;
      const { data, error } = await storage.download(path);
      if (error || !data) return null;
      return { buffer: Buffer.from(await data.arrayBuffer()) };
    };
    const after = await readPath(creation.generatedPath);
    const before = await readPath(creation.referencePaths?.[0]);
    const views = [];
    for (const view of creation.views || []) {
      const image = await readPath(view.path);
      if (image) views.push({ label: view.label, note: view.note, buffer: image.buffer });
    }
    const products = [];
    for (const product of creation.metadata?.products || []) {
      let image = null;
      if (product.imageUrl) {
        try { image = { buffer: await AIStudio.downloadImage(product.imageUrl, { siteRoot }) }; } catch {}
      }
      products.push({ name: product.name, color: product.color, price: product.price, link: product.link, image });
    }
    const pdf = await buildPresentationPdf({
      title: creation.title || "HFD Room Design Presentation",
      subtitle: creation.productName ? `Designed around the ${creation.productName}` : "",
      meta: {
        roomType: creation.metadata?.settings?.roomType,
        style: creation.metadata?.settings?.style,
        palette: creation.metadata?.settings?.palette
      },
      before,
      after,
      views,
      products,
      disclaimer: creation.metadata?.disclaimer
    });
    return sendBuffer(res, 200, pdf, "application/pdf", `hfd-design-presentation-${id.slice(0, 8)}.pdf`);
  } catch (error) {
    console.error("HFD presentation PDF failed:", error.message);
    return sendJson(res, error.status || 500, { error: error.message || "Could not create the PDF presentation." });
  }
}

/* ------------------------------------------------------------------------- */
/* Hero banner advertisements (independent service)                          */
/* ------------------------------------------------------------------------- */
let activeHeroSupabaseOverride = null;
let activeHeroRequireAdminOverride = null;
let activeAnnouncementSupabaseOverride = null;
let activeAnnouncementRequireAdminOverride = null;
const heroBannerHandlers = createHeroBannerHandlers({
  getSupabaseAdminClient: () => activeHeroSupabaseOverride || supabaseAdmin,
  checkOrigin,
  readBody,
  readJson,
  parseMultipart,
  detectImage,
  sendJson,
  requireAdmin: (req, client) => (activeHeroRequireAdminOverride || requireAdmin)(req, client),
  isMissingColumnError,
  withoutOptionalColumns
});
const announcementHandlers = createAnnouncementHandlers({
  getSupabaseAdminClient: () => activeAnnouncementSupabaseOverride || supabaseAdmin,
  checkOrigin,
  readJson,
  sendJson,
  requireAdmin: (req, client) => (activeAnnouncementRequireAdminOverride || requireAdmin)(req, client)
});
let activeSiteLogoSupabaseOverride = null;
let activeSiteLogoRequireAdminOverride = null;
let activeSiteLogoRootOverride = null;
const siteLogoHandlers = createSiteLogoHandlers({
  getSupabaseAdminClient: () => activeSiteLogoSupabaseOverride || supabaseAdmin,
  getSiteRoot: () => activeSiteLogoRootOverride || siteRoot,
  requireAdmin: (req, client) => (activeSiteLogoRequireAdminOverride || requireAdmin)(req, client),
  readBody,
  parseMultipart,
  detectImage,
  sendJson
});
let activeMusicSupabaseOverride = null;
let activeMusicRequireAdminOverride = null;
const musicHandlers = createMusicHandlers({
  getSupabaseAdminClient: () => activeMusicSupabaseOverride || supabaseAdmin,
  requireAdmin: (req, client) => (activeMusicRequireAdminOverride || requireAdmin)(req, client),
  checkOrigin,
  readBody,
  readJson,
  parseMultipart,
  sendJson
});
const hfdDesignerHandlers = createHfdDesignerHandlers({
  getSupabase: () => supabaseAdmin,
  getAuthUser,
  readBody,
  parseMultipart,
  sendJson,
  checkOrigin,
  processDocument,
  logServer
});

async function handleVisualSearch(req, res) {
  if (rateLimited(req)) return sendJson(res, 429, { error: "You've reached the image-search request limit. Please wait before trying again." });
  const contentType = req.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return sendJson(res, 415, { error: "Send the selected photo as a multipart image upload." });
  try {
    const body = await readBody(req);
    const { fields, files } = parseMultipart(body, contentType);
    const file = files.image;
    if (!file) return sendJson(res, 400, { error: "Choose a photo before confirming." });
    if (!(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/svg+xml", "image/tiff", "image/bmp", "application/pdf", "application/acad", "application/x-dwg", "image/vnd.dwg", "drawing/dwg", "application/dxf", "image/vnd.dxf"].includes(file.mimetype))
      && !/\.(jpe?g|png|webp|heic|heif|pdf|dwg|dxf|tiff?|bmp|svg)$/i.test(file.originalname || "")) {
      return sendJson(res, 415, { error: "Unsupported file format. Use JPG, PNG, WebP, HEIC, PDF, DWG, DXF, TIFF, BMP or SVG." });
    }
    const normalized = await normalizeImage(file);
    if (fields.externalSearchConsent !== "true" || fields.externalSearchPurpose !== "visual-product-search") {
      return sendJson(res, 400, { error: "Confirm that this photo will be sent to HFD's external visual-search provider before searching." });
    }
    const result = await searchImage(normalized);
    return sendJson(res, 200, result);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500 && status !== 503) logServer("error", "HFD visual search failed.", error);
    return sendJson(res, status, { error: redact(error.message || "Visual product search could not be completed.") });
  }
}


async function handleChat(req, res) {
  if (rateLimited(req)) return sendJson(res, 429, { error: "You've reached the HFD AI chat request limit. Please wait a little before trying again." });
  const contentType = req.headers["content-type"] || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return sendJson(res, 415, { error: "Send chat messages as JSON." });
  }
  try {
    const body = await readBody(req, 96 * 1024);
    let payload;
    try { payload = JSON.parse(body.toString("utf8")); }
    catch { return sendJson(res, 400, { error: "The chat request must contain valid JSON." }); }

    if (!Array.isArray(payload.messages) || payload.messages.length < 1 || payload.messages.length > 12) {
      return sendJson(res, 400, { error: "Send between 1 and 12 recent chat messages." });
    }
    const messages = [];
    for (const item of payload.messages) {
      if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string") {
        return sendJson(res, 400, { error: "Each chat message must have a valid role and text content." });
      }
      const content = item.content.trim();
      if (!content || content.length > 2000) {
        return sendJson(res, 400, { error: "Each chat message must contain between 1 and 2,000 characters." });
      }
      messages.push({ role: item.role, content });
    }
    if (messages[messages.length - 1].role !== "user") {
      return sendJson(res, 400, { error: "The latest chat message must be from the customer." });
    }

    const startedAt = Date.now();
    let chatUser = null;
    if (supabaseAdmin && /^Bearer\s+/i.test(String(req.headers.authorization || ""))) {
      // Optional linkage for the usage log only; anonymous chat stays supported.
      chatUser = await getAuthUser(req, supabaseAdmin).catch(() => null);
    }
    try {
      const answer = await HFDChatProvider.reply({ messages, siteRoot });
      AIUsage.record({
        surface: "chat",
        provider: answer.provider,
        model: answer.model,
        outcome: "success",
        durationMs: Date.now() - startedAt,
        userId: chatUser?.id
      });
      return sendJson(res, 200, {
        reply: answer.reply,
        structured: answer.structured,
        provider: answer.provider,
        model: answer.model,
        freeTier: answer.freeTier
      });
    } catch (error) {
      AIUsage.record({
        surface: "chat",
        provider: error.provider || HFDChatProvider.describe().provider || "",
        model: error.model || HFDChatProvider.describe().model || "",
        outcome: "error",
        category: error.category || "provider",
        status: error.upstreamStatus || error.status,
        durationMs: Date.now() - startedAt,
        userId: chatUser?.id
      });
      throw error;
    }
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500 && status !== 503) console.error("HFD AI chat error:", error.message);
    if (Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds > 0) {
      res.setHeader("Retry-After", String(Math.min(Math.round(error.retryAfterSeconds), 90)));
    }
    return sendJson(res, status, {
      error: error.message || "HFD AI could not answer right now. Please try again.",
      category: error.category || "",
      retryAfterSeconds: Number.isFinite(error.retryAfterSeconds) ? error.retryAfterSeconds : null
    });
  }
}

let supabaseAdmin = null;
try {
  supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) logServer("warn", "Supabase credentials are not configured; database-backed routes will return a clear error until they are added to server/.env.");
} catch (error) {
  // A malformed URL must not take down the public website. The error is logged
  // with the secret redacted, and database routes report that they are offline.
  supabaseAdmin = null;
  logServer("error", "Supabase client initialization failed; the website will keep running without database features.", error);
}

function checkOrigin(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { if (new URL(origin).host !== req.headers.host) { sendJson(res, 403, { error: "Cross-origin requests are not allowed." }); return false; } }
  catch { sendJson(res, 403, { error: "Invalid request origin." }); return false; }
  return true;
}
async function readJson(req, limit=96*1024) {
  const ct = req.headers["content-type"] || "";
  if (!ct.toLowerCase().includes("application/json")) throw Object.assign(new Error("Send request body as JSON."), { status: 415 });
  const body = await readBody(req, limit);
  try { return JSON.parse(body.toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Invalid JSON body."), { status: 400 }); }
}
function defaultShippingSettings() {
  return normalizeShippingSettings({ is_active: true, free_shipping_threshold: 0, default_fee: 0, zones: undefined, options: [{id:"standard",name:"Standard delivery",fee_adjustment:0,active:true}] });
}
async function getShippingSettings() {
  if (!supabaseAdmin) return defaultShippingSettings();
  const { data, error } = await supabaseAdmin.from("shipping_settings").select("*").eq("id","default").maybeSingle();
  if (error || !data) return defaultShippingSettings();
  return normalizeShippingSettings(data);
}
async function handleShippingGet(res) { return sendJson(res, 200, { settings: await getShippingSettings(), server_date: new Date().toISOString() }); }
async function handleAdminShippingPut(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const payload = await readJson(req);
    const settings = normalizeShippingSettings(payload);
    settings.updated_by = admin.user.id;
    const { data, error } = await supabaseAdmin.from("shipping_settings").upsert(settings).select("*").single();
    if (error) throw error;
    return sendJson(res, 200, { settings: normalizeShippingSettings(data) });
  } catch (e) { return sendJson(res, e.status || 500, { error: e.message || "Unable to save shipping settings." }); }
}
/* ------------------------------------------------------------------------- */
/* Admin AI image settings                                                   */
/* ------------------------------------------------------------------------- */
async function adminGate(req, res) {
  if (!supabaseAdmin) {
    sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    return null;
  }
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) {
    sendJson(res, admin.error.status, { error: admin.error.message });
    return null;
  }
  return admin;
}

async function handleAdminAiSettingsGet(req, res) {
  const admin = await adminGate(req, res);
  if (!admin) return;
  return sendJson(res, 200, {
    settings: AISettings.getPublicAiSettings(),
    providers: AIProviders.catalog(),
    usage: AIProviders.usage(),
    logging: AIUsage.summary(),
    chat: HFDChatProvider.describe(),
    routes: AIProviders.describe().routes
  });
}

async function handleAdminAiSettingsPut(req, res) {
  if (!checkOrigin(req, res)) return;
  const admin = await adminGate(req, res);
  if (!admin) return;
  try {
    const payload = await readJson(req, 32 * 1024);
    const settings = AISettings.saveAiSettings(payload);
    return sendJson(res, 200, {
      settings,
      providers: AIProviders.catalog(),
      usage: AIProviders.usage(),
      logging: AIUsage.summary(),
      chat: HFDChatProvider.describe(),
      routes: AIProviders.describe().routes,
      message: "AI image settings saved. Keys stay on the server and are never returned to the browser."
    });
  } catch (error) {
    return sendJson(res, error.status || 400, { error: error.message || "Unable to save AI settings." });
  }
}

async function handleAdminAiSettingsTest(req, res) {
  if (!checkOrigin(req, res)) return;
  const admin = await adminGate(req, res);
  if (!admin) return;
  try {
    const payload = await readJson(req, 16 * 1024);
    const provider = String(payload.provider || "").trim();
    const model = payload.model ? String(payload.model).trim().slice(0, 120) : undefined;
    const apiKey = payload.apiKey ? String(payload.apiKey).trim().slice(0, 500) : undefined;
    const result = await AIProviders.testConnection({ provider, model, apiKey });
    return sendJson(res, 200, { ok: true, result });
  } catch (error) {
    // Never include a key or request body in the response.
    return sendJson(res, error.status || 502, {
      ok: false,
      error: error.message || "The provider connection test failed.",
      category: error.category || "provider"
    });
  }
}

function isMissingColumnError(error) {
  return Boolean(error) && (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /could not find the ['"].+['"] column|column .+ does not exist/i.test(error.message || "")
  );
}
function withoutOptionalColumns(row, keys) {
  const next = { ...row };
  for (const key of keys) delete next[key];
  return next;
}
async function findOrderByIdempotencyKey(key) {
  if (!key || !supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.from("orders").select("*, order_items(*)").eq("idempotency_key", key).maybeSingle();
  if (error) return null;
  return data || null;
}

// A short-lived in-process guard keeps double-clicks from creating duplicates
// even during the brief window before the idempotency migration is applied.
const recentOrderIds = new Map();
const RECENT_ORDER_TTL_MS = 10 * 60 * 1000;
function rememberOrderId(key, id) {
  if (!key || !id) return;
  recentOrderIds.set(key, { id, at: Date.now() });
  if (recentOrderIds.size > 500) {
    const cutoff = Date.now() - RECENT_ORDER_TTL_MS;
    for (const [entryKey, entry] of recentOrderIds) {
      if (entry.at < cutoff) recentOrderIds.delete(entryKey);
    }
    while (recentOrderIds.size > 500) recentOrderIds.delete(recentOrderIds.keys().next().value);
  }
}
function recallOrderId(key) {
  const entry = key ? recentOrderIds.get(key) : null;
  if (!entry) return "";
  if (Date.now() - entry.at > RECENT_ORDER_TTL_MS) { recentOrderIds.delete(key); return ""; }
  return entry.id;
}
async function findOrderById(id) {
  if (!id || !supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.from("orders").select("*, order_items(*)").eq("id", id).maybeSingle();
  if (error) return null;
  return data || null;
}
async function insertOrderWithFallback(row) {
  const optional = ["idempotency_key", "order_number", "admin_note", "city", "discount", "shipping_status"];
  let result = await supabaseAdmin.from("orders").insert(row).select("*").single();
  if (result.error && isMissingColumnError(result.error)) {
    result = await supabaseAdmin.from("orders").insert(withoutOptionalColumns(row, optional)).select("*").single();
  }
  return result;
}
async function insertOrderItemsWithFallback(rows) {
  const optional = ["product_image", "subtotal", "sku", "size_text", "size_unit", "category_name", "product_details"];
  let result = await supabaseAdmin.from("order_items").insert(rows).select("*");
  if (result.error && isMissingColumnError(result.error)) {
    result = await supabaseAdmin.from("order_items").insert(rows.map(row => withoutOptionalColumns(row, optional))).select("*");
  }
  return result;
}
function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}
async function fetchProductsForOrder(ids) {
  const full = "id,name,price,currency,is_active,attributes,image_url,size_text,size_unit,size_value,category_id,subcategory_id,sku,size_variants";
  let result = await supabaseAdmin.from("products").select(full).in("id", ids);
  if (result.error && isMissingColumnError(result.error)) {
    result = await supabaseAdmin.from("products").select("id,name,price,currency,is_active,attributes,image_url").in("id", ids);
  }
  return result;
}
async function getCategoryNameMap(categoryIds) {
  const names = new Map();
  if (!categoryIds.length) return names;
  try {
    // Read from the central category table. The legacy categories table is only
    // a compatibility fallback for databases before the central migration.
    const { data, error } = await supabaseAdmin.from("category").select("id,category_name").in("id", categoryIds);
    if (!error) (data || []).forEach(row => names.set(row.id, row.category_name));
  } catch {}
  const missing = categoryIds.filter(id => !names.has(id));
  if (missing.length) {
    try {
      const { data, error } = await supabaseAdmin.from("categories").select("id,name").in("id", missing);
      if (!error) (data || []).forEach(row => names.set(row.id, row.name));
    } catch {}
  }
  return names;
}
async function handleTopSelling(res, url) {
  const requested = Number(url.searchParams.get("limit") || 8);
  const limit = Math.max(1, Math.min(24, Number.isFinite(requested) ? Math.trunc(requested) : 8));
  if (!supabaseAdmin) return sendJson(res, 200, { items: [], hasSales: false });
  try {
    const { data: orders, error } = await supabaseAdmin
      .from("orders")
      .select("id")
      .not("status", "in", "(cancelled,refunded)")
      .limit(2000);
    if (error) throw error;
    const orderIds = (orders || []).map(order => order.id);
    if (!orderIds.length) return sendJson(res, 200, { items: [], hasSales: false });

    const totals = new Map();
    for (let index = 0; index < orderIds.length; index += 200) {
      const chunk = orderIds.slice(index, index + 200);
      const { data: items, error: itemError } = await supabaseAdmin
        .from("order_items")
        .select("product_id,product_name,quantity")
        .in("order_id", chunk);
      if (itemError) throw itemError;
      for (const item of items || []) {
        if (!item.product_id) continue;
        const current = totals.get(item.product_id) || { productId: item.product_id, name: item.product_name || item.product_id, unitsSold: 0 };
        current.unitsSold += Number(item.quantity || 0);
        if (item.product_name) current.name = item.product_name;
        totals.set(item.product_id, current);
      }
    }
    const list = [...totals.values()]
      .sort((a, b) => b.unitsSold - a.unitsSold || String(a.name).localeCompare(String(b.name)))
      .slice(0, limit);
    return sendJson(res, 200, { items: list, hasSales: list.length > 0 });
  } catch (error) {
    console.error("Top selling query failed:", error.message);
    return sendJson(res, 200, { items: [], hasSales: false });
  }
}
function sanitizeCustomer(input={}) {
  const name = String(input.name || "").trim().slice(0,120);
  const email = String(input.email || "").trim().slice(0,200).toLowerCase();
  const phone = String(input.phone || "").trim().slice(0,40);
  const governorate = String(input.governorate || input.governorate_name || input.governorate_id || "").trim().slice(0,120);
  const city = String(input.city || "").trim().slice(0,120);
  const street = String(input.street || "").trim().slice(0,160);
  const building = String(input.building || "").trim().slice(0,160);
  const apartment = String(input.apartment || "").trim().slice(0,120);
  const address = String(input.address || "").trim().slice(0,500);
  const notes = String(input.notes || "").trim().slice(0,1000);
  if (!name || !email || !phone || !governorate || !city || !street || !building || !address) {
    throw Object.assign(new Error("Full name, phone, email, governorate, city/area, street, building, and delivery address are required."), { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  return { name, email, phone, governorate, city, street, building, apartment, address, notes };
}
function estimatedDeliveryDate(orderCreatedAt) {
  const base = orderCreatedAt ? new Date(orderCreatedAt) : new Date();
  const date = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + 28));
  return date.toISOString().slice(0,10);
}
async function handleCreateOrder(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured. Add SUPABASE_URL and SUPABASE_SECRET_KEY to server/.env." });
  try {
    const payload = await readJson(req);
    const user = await getAuthUser(req, supabaseAdmin);
    const customer = sanitizeCustomer(payload.customer || {});
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (!items.length) return sendJson(res, 400, { error: "Your cart is empty." });
    if (items.length > 50) return sendJson(res, 400, { error: "Your cart contains too many different items. Please split the order." });

    const combined = new Map();
    for (const raw of items) {
      if (!raw || typeof raw !== "object") return sendJson(res, 400, { error: "Each cart item must be valid." });
      const id = String(raw.id || "").trim();
      if (!id) return sendJson(res, 400, { error: "Each cart item needs a product ID." });
      const qty = raw.qty === undefined || raw.qty === null || raw.qty === "" ? 1 : Number(raw.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
        return sendJson(res, 400, { error: "Quantities must be whole numbers between 1 and 99." });
      }
      const color = String(raw.color || "").trim().slice(0, 80);
      const size = String(raw.size || "").trim().slice(0, 80);
      const sizeVariantId = String(raw.size_variant_id || raw.sizeVariantId || "").trim().slice(0, 80);
      const key = `${id}|${color}|${sizeVariantId || size}`;
      const existing = combined.get(key);
      if (existing) existing.qty = Math.min(99, existing.qty + qty);
      else combined.set(key, { id, qty, color, size, sizeVariantId });
    }
    const normalizedItems = [...combined.values()];
    const ids = [...new Set(normalizedItems.map(item => item.id))];

    const { data: products, error: pErr } = await fetchProductsForOrder(ids);
    if (pErr) throw pErr;
    const map = new Map((products || []).map(product => [product.id, product]));
    const categoryNames = await getCategoryNameMap([...new Set((products || []).map(product => product.category_id).filter(Boolean))]);

    const orderItems = [];
    let subtotal = 0;
    const unitsPerProduct = new Map();
    for (const item of normalizedItems) {
      const product = map.get(item.id);
      if (!product || !product.is_active) return sendJson(res, 400, { error: "Product unavailable: " + item.id });

      const totalForProduct = (unitsPerProduct.get(product.id) || 0) + item.qty;
      unitsPerProduct.set(product.id, totalForProduct);

      const rawStock = product.attributes?.stock;
      const hasStockValue = rawStock !== undefined && rawStock !== null && rawStock !== "";
      const stock = Number(rawStock);
      if (hasStockValue && Number.isFinite(stock)) {
        if (stock < 1) return sendJson(res, 400, { error: product.name + " is out of stock." });
        if (totalForProduct > stock) return sendJson(res, 400, { error: "Only " + stock + " of " + product.name + " are available." });
      }

      const attrs = product.attributes || {};
      // The price always comes from the database. A client-submitted price is
      // ignored; the selected variation is looked up by its immutable ID and
      // must still be available.
      const variants = (Array.isArray(product.size_variants) && product.size_variants.length)
        ? product.size_variants
        : (Array.isArray(attrs.size_variants) ? attrs.size_variants : []);
      let chosenVariant = null;
      if (variants.length) {
        if (item.sizeVariantId) {
          chosenVariant = variants.find(variant => String(variant?.id || "") === item.sizeVariantId) || null;
        }
        if (!chosenVariant && item.size) {
          chosenVariant = variants.find(variant =>
            String(variant?.label || "").toLowerCase() === item.size.toLowerCase()) || null;
        }
        if (!chosenVariant) {
          return sendJson(res, 400, { error: "Select an available size for " + product.name + "." });
        }
        if (chosenVariant.available === false) {
          return sendJson(res, 400, { error: "The selected size for " + product.name + " is no longer available." });
        }
      }

      const unit = chosenVariant ? Number(chosenVariant.price) : Number(product.price);
      if (!Number.isFinite(unit) || unit < 0) return sendJson(res, 400, { error: "Invalid price for " + product.name + "." });
      const lineSubtotal = roundMoney(unit * item.qty);
      subtotal = roundMoney(subtotal + lineSubtotal);

      const sizeUnit = ["CM", "M"].includes(String(product.size_unit || attrs.size_unit || "").toUpperCase())
        ? String(product.size_unit || attrs.size_unit).toUpperCase()
        : "CM";
      const sizeValue = product.size_value === undefined || product.size_value === null || product.size_value === ""
        ? null
        : Number(product.size_value);
      const dimensionText = sizeDimensionText(chosenVariant);
      const sizeLabel = chosenVariant ? String(chosenVariant.label || "").trim() : String(item.size || "").trim();
      const sizeText = (chosenVariant
        ? [sizeLabel, dimensionText].filter(Boolean).join(" · ")
        : (sizeLabel || String(product.size_text || attrs.size_text || "").trim()))
        || (Number.isFinite(sizeValue) && sizeValue !== null ? `${sizeValue} ${sizeUnit}` : "");
      const variantDimensions = chosenVariant ? {
        width_cm: chosenVariant.width_cm ?? null,
        depth_cm: chosenVariant.depth_cm ?? null,
        height_cm: chosenVariant.height_cm ?? null
      } : {};
      const productImage = product.image_url || (Array.isArray(attrs.images) ? attrs.images[0] : "") || null;
      const categoryName = categoryNames.get(product.category_id) || attrs.categoryName || product.category || "";

      orderItems.push({
        product_id: product.id,
        product_name: product.name,
        unit_price: unit,
        quantity: item.qty,
        selected_options: {
          color: item.color,
          size: sizeLabel,
          size_variant_id: chosenVariant?.id || item.sizeVariantId || "",
          size_text: sizeText,
          size_dimensions: dimensionText,
          ...variantDimensions,
          size_unit: sizeUnit,
          size_value: Number.isFinite(sizeValue) ? sizeValue : null,
          unit_price: unit
        },
        product_image: productImage,
        subtotal: lineSubtotal,
        sku: product.sku || attrs.sku || product.id,
        size_text: sizeText,
        size_unit: sizeUnit,
        category_name: categoryName,
        product_details: {
          name: product.name,
          color: item.color,
          size: sizeLabel,
          size_variant_id: chosenVariant?.id || item.sizeVariantId || "",
          size_text: sizeText,
          size_dimensions: dimensionText,
          ...variantDimensions,
          size_unit: sizeUnit,
          size_value: Number.isFinite(sizeValue) ? sizeValue : null,
          category: categoryName,
          image_url: productImage,
          unit_price: unit,
          currency: product.currency || "EGP"
        }
      });
    }

    const settings = await getShippingSettings();
    const ship = calculateShipping(subtotal, settings, String(payload.shipping_zone || payload.governorate || customer.governorate || ""), String(payload.shipping_option || ""));
    const discount = 0;
    const total = roundMoney(subtotal + ship.shipping_fee - discount);
    const paymentMethod = String(payload.payment_method || "cash_on_delivery").slice(0, 40);
    const provider = process.env.PAYMENT_PROVIDER || "manual";

    const idempotencyKey = String(payload.idempotency_key || req.headers["idempotency-key"] || "").trim().slice(0, 100);
    if (idempotencyKey && !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
      return sendJson(res, 400, { error: "Invalid idempotency key." });
    }
    if (idempotencyKey) {
      const cachedOrder = await findOrderById(recallOrderId(idempotencyKey));
      if (cachedOrder) {
        return sendJson(res, 200, { order: cachedOrder, duplicate: true, payment: { provider, mode: process.env.PAYMENT_MODE || "test", status: cachedOrder.payment_status } });
      }
      const existing = await findOrderByIdempotencyKey(idempotencyKey);
      if (existing) {
        rememberOrderId(idempotencyKey, existing.id);
        return sendJson(res, 200, { order: existing, duplicate: true, payment: { provider, mode: process.env.PAYMENT_MODE || "test", status: existing.payment_status } });
      }
    }

    const estimatedDelivery = estimatedDeliveryDate(new Date());
    const orderRow = {
      user_id: user?.id || null, status: "pending", customer_name: customer.name, customer_email: customer.email,
      customer_phone: customer.phone,
      shipping_address: { address: customer.address, city: customer.city, governorate: ship.zone?.name || customer.governorate, governorate_id: ship.zone?.id || null, street: customer.street, building: customer.building, apartment: customer.apartment, notes: customer.notes, zone: ship.zone, option: ship.option, estimated_delivery_date: estimatedDelivery },
      city: customer.city, subtotal, shipping_fee: ship.shipping_fee, discount, total, currency: "EGP", payment_method: paymentMethod,
      payment_status: paymentMethod === "cash_on_delivery" ? "unpaid" : "pending", payment_provider: provider,
      shipping_zone: ship.zone?.id || null, shipping_option: ship.option?.id || null,
      shipping_status: "pending", customer_note: customer.notes || null, idempotency_key: idempotencyKey || null,
      governorate: ship.zone?.name || customer.governorate, estimated_delivery_date: estimatedDelivery
    };
    let { data: order, error: oErr } = await insertOrderWithFallback(orderRow);
    if (oErr) {
      if (idempotencyKey && (oErr.code === "23505" || /duplicate key/i.test(oErr.message || ""))) {
        const existing = await findOrderByIdempotencyKey(idempotencyKey);
        if (existing) {
          rememberOrderId(idempotencyKey, existing.id);
          return sendJson(res, 200, { order: existing, duplicate: true, payment: { provider, mode: process.env.PAYMENT_MODE || "test", status: existing.payment_status } });
        }
      }
      throw oErr;
    }

    // Anchor the 28-calendar-day delivery promise to the database creation
    // timestamp rather than the browser clock or the pre-insert request time.
    if (order && order.created_at) {
      const exactEstimate = estimatedDeliveryDate(order.created_at);
      if (exactEstimate !== estimatedDelivery) {
        const exactAddress = { ...(order.shipping_address || orderRow.shipping_address), estimated_delivery_date: exactEstimate };
        order.estimated_delivery_date = exactEstimate;
        order.shipping_address = exactAddress;
        try {
          await supabaseAdmin.from("orders").update({ estimated_delivery_date: exactEstimate, shipping_address: exactAddress }).eq("id", order.id);
        } catch (estimateError) {
          console.warn("Could not persist exact delivery estimate:", estimateError.message);
        }
      }
    }

    const itemRows = orderItems.map(item => ({ ...item, order_id: order.id }));
    const { data: insertedItems, error: oiErr } = await insertOrderItemsWithFallback(itemRows);
    if (oiErr) {
      // Compensate so a partially written order never appears in the admin or customer history.
      try {
        await supabaseAdmin.from("order_items").delete().eq("order_id", order.id);
        await supabaseAdmin.from("orders").delete().eq("id", order.id);
      } catch (cleanupError) {
        console.error("Order cleanup failed:", cleanupError.message);
      }
      throw oiErr;
    }
    rememberOrderId(idempotencyKey, order.id);

    // The order is now fully saved. Clear only those exact purchased variants
    // from the signed-in customer's server cart; other colours/sizes of the same
    // product stay in the bag. If this best-effort step fails, the browser clears
    // the same rows after the successful response.
    if (user?.id) {
      const itemKeys = [...new Set(normalizedItems.map(item => `${item.id}|${item.color || ""}|${item.size || ""}`))];
      let cleaned = false;
      try {
        const { error: cartError } = await supabaseAdmin
          .from("cart_items")
          .delete()
          .eq("user_id", user.id)
          .in("item_key", itemKeys);
        if (cartError) throw cartError;
        cleaned = true;
      } catch (cartError) {
        console.warn("Exact cart cleanup skipped:", cartError.message);
      }
      if (!cleaned) {
        // Legacy compatibility: before item_key existed a cart row could only
        // identify the product, so this is the safest available fallback.
        try {
          await supabaseAdmin.from("cart_items").delete().eq("user_id", user.id).in("product_id", ids);
        } catch (cartError) {
          console.warn("Legacy cart cleanup skipped:", cartError.message);
        }
      }
    }

    let payment = { provider, mode: process.env.PAYMENT_MODE || "test", status: order.payment_status };
    if (paymentMethod === "paymob_card" && process.env.PAYMOB_API_KEY && process.env.PAYMOB_CARD_INTEGRATION_ID && process.env.PAYMOB_IFRAME_ID) {
      try {
        const base = process.env.PAYMOB_BASE_URL || "https://accept.paymob.com";
        const authRes = await fetch(base + "/api/auth/tokens", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ api_key: process.env.PAYMOB_API_KEY }) });
        const authData = await authRes.json(); if (!authRes.ok || !authData.token) throw new Error(authData.detail || "Paymob auth failed");
        const regRes = await fetch(base + "/api/ecommerce/orders", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ auth_token: authData.token, delivery_needed: false, amount_cents: Math.round(total*100), currency: "EGP", merchant_order_id: order.id, items: [] }) });
        const regData = await regRes.json(); if (!regRes.ok || !regData.id) throw new Error("Paymob order registration failed");
        const nameParts = customer.name.split(" ");
        const billing = { apartment:"NA", email:customer.email, floor:"NA", first_name:nameParts[0]||"Customer", street:customer.address.slice(0,50), building:"NA", phone_number:customer.phone, shipping_method:"NA", postal_code:"NA", city:customer.city||"Cairo", country:"EG", last_name:nameParts.slice(1).join(" ")||"HFD", state:customer.city||"Cairo" };
        const payRes = await fetch(base + "/api/acceptance/payment_keys", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ auth_token: authData.token, amount_cents: Math.round(total*100), expiration: 3600, order_id: regData.id, billing_data: billing, currency:"EGP", integration_id: Number(process.env.PAYMOB_CARD_INTEGRATION_ID) }) });
        const payData = await payRes.json(); if (!payRes.ok || !payData.token) throw new Error("Paymob payment key failed");
        payment = { ...payment, status:"pending", payment_token: payData.token, iframe_url: base + "/api/acceptance/iframes/" + process.env.PAYMOB_IFRAME_ID + "?payment_token=" + payData.token };
        await supabaseAdmin.from("orders").update({ payment_reference: String(regData.id), payment_status: "pending" }).eq("id", order.id);
      } catch (payErr) { console.error("Paymob init error:", payErr.message); payment.error = "Online payment is not fully configured. Order saved as pending; contact support or use cash on delivery."; }
    }
    const finalOrder = { ...order, order_items: insertedItems || itemRows, estimated_delivery_date: order.estimated_delivery_date || estimatedDelivery, governorate: order.governorate || ship.zone?.name || customer.governorate };
    return sendJson(res, 201, { order: finalOrder, payment });
  } catch (e) { console.error("Create order error:", e); return sendJson(res, e.status || 500, { error: e.message || "Unable to create order." }); }
}
/* ------------------------------------------------------------------------- */
/* Admin product creation and editing                                        */
/* ------------------------------------------------------------------------- */
// The live database may be at any migration level. These helpers detect the
// columns that actually exist and write a compatible row, so product creation
// never fails just because an optional migration has not been applied yet.
const PRODUCT_COLUMN_CANDIDATES = [
  "id", "name", "description", "category", "price", "currency", "image_url",
  "images", "attributes", "is_active", "created_at", "updated_at",
  "category_id", "subcategory_id", "size_text", "size_value", "size_unit", "sku", "size_variants"
];

async function detectProductSchema() {
  const columns = {};
  const tables = {};
  const missingTable = error => Boolean(error) && (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /could not find the table|relation .+ does not exist/i.test(error.message || "")
  );
  await Promise.all(PRODUCT_COLUMN_CANDIDATES.map(async column => {
    const { error } = await supabaseAdmin.from("products").select(column).limit(1);
    // Treat a column as absent only when the database says so. A transient
    // network or permission error must not silently drop real product fields.
    columns[column] = !error || (!isMissingColumnError(error) && !missingTable(error));
  }));
  await Promise.all(["categories", "subcategories", "category"].map(async table => {
    const { error } = await supabaseAdmin.from(table).select("*", { count: "exact", head: true });
    tables[table] = !error || !missingTable(error);
  }));
  return { columns, tables };
}

function productText(value, maxLength = 240) {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, maxLength) : null;
}

function productSlug(value) {
  return String(value || "").toLowerCase().trim()
    .replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);
}

function productUrl(value, label = "Image URL") {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^(https?:\/\/|\/|images\/)/i.test(text)) {
    throw Object.assign(new Error(`${label} must start with https://, /, or images/.`), { status: 400 });
  }
  return text.slice(0, 2000);
}

function productUrlList(value, label = "Image URL") {
  const list = Array.isArray(value) ? value : [];
  const urls = [];
  for (const entry of list) {
    const url = productUrl(entry, label);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls.slice(0, 6);
}

function normalizeColours(value) {
  return (Array.isArray(value) ? value : []).slice(0, 30).map(entry => {
    if (!entry || typeof entry !== "object") return null;
    const name = productText(entry.name, 60);
    const hex = String(entry.hex || "").trim();
    if (!name || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
    return { name, hex };
  }).filter(Boolean);
}

/** Structured colour variations with colour-specific imagery and optional SKU. */
function normalizeColorVariants(value) {
  const rows = Array.isArray(value) ? value.slice(0, 30) : [];
  const seen = new Set();
  return rows.map(entry => {
    if (!entry || typeof entry !== "object") return null;
    const name = productText(entry.name, 60);
    const hex = String(entry.hex || "").trim().toLowerCase();
    if (!name || !/^#[0-9a-f]{6}$/.test(hex)) return null;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw Object.assign(new Error(`The colour “${name}” is used more than once.`), { status: 400 });
    }
    seen.add(key);
    const mainImage = productUrl(entry.image, "Colour image URL");
    const gallery = productUrlList(entry.images, "Colour image URL");
    if (mainImage && !gallery.includes(mainImage)) gallery.unshift(mainImage);
    const sku = productText(entry.sku, 80) || "";
    if (sku && !/^[A-Za-z0-9._-]+$/.test(sku)) {
      throw Object.assign(new Error(`The colour SKU for “${name}” may only contain letters, numbers, dashes, underscores and dots.`), { status: 400 });
    }
    return {
      name,
      hex,
      sku,
      image: mainImage || gallery[0] || "",
      images: gallery.slice(0, 6),
      active: entry.active !== false
    };
  }).filter(Boolean);
}

function normalizeSizes(value) {
  return (Array.isArray(value) ? value : []).map(entry => productText(entry, 120)).filter(Boolean).slice(0, 30);
}

// Size variations carry an immutable identifier so cart lines and orders are
// validated against the exact database row rather than a label or a
// client-submitted price.
function normalizeSizeVariantId(value, used) {
  const base = String(value || "").trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64)
    || ("size-" + crypto.randomUUID().slice(0, 8));
  let id = base;
  let suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  used.add(id);
  return id;
}
function normalizeSizeVariants(value) {
  const rows = Array.isArray(value) ? value.slice(0, 50) : [];
  const usedIds = new Set();
  const usedLabels = new Set();
  return rows.map(entry => {
    if (!entry || typeof entry !== "object") return null;
    const label = productText(entry.label ?? entry.name, 80);
    if (!label) return null;
    const labelKey = label.toLowerCase();
    if (usedLabels.has(labelKey)) {
      throw Object.assign(new Error(`The size “${label}” is used more than once.`), { status: 400 });
    }
    usedLabels.add(labelKey);
    const dimension = raw => {
      if (raw === undefined || raw === null || raw === "") return null;
      const number = Number(raw);
      if (!Number.isFinite(number) || number <= 0 || number > 100000) {
        throw Object.assign(new Error(`Enter a valid dimension for size “${label}”.`), { status: 400 });
      }
      return Math.round(number * 100) / 100;
    };
    const price = Number(entry.price);
    if (!Number.isFinite(price) || price < 0) {
      throw Object.assign(new Error(`Enter a valid price for size “${label}”.`), { status: 400 });
    }
    return {
      id: normalizeSizeVariantId(entry.id, usedIds),
      label,
      width_cm: dimension(entry.width_cm),
      depth_cm: dimension(entry.depth_cm),
      height_cm: dimension(entry.height_cm),
      price: Math.round(price * 100) / 100,
      available: entry.available !== false
    };
  }).filter(Boolean);
}
function sizeDimensionText(variant) {
  if (!variant) return "";
  const parts = [];
  if (variant.width_cm !== null && variant.width_cm !== undefined) parts.push("W " + variant.width_cm);
  if (variant.depth_cm !== null && variant.depth_cm !== undefined) parts.push("D " + variant.depth_cm);
  if (variant.height_cm !== null && variant.height_cm !== undefined) parts.push("H " + variant.height_cm);
  return parts.length ? parts.join(" × ") + " cm" : "";
}

function normalizeAttributes(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const clean = {};
  for (const [key, raw] of Object.entries(value)) {
    const name = String(key || "").trim().slice(0, 80);
    if (!name) continue;
    if (raw === null || ["string", "number", "boolean"].includes(typeof raw)) {
      clean[name] = typeof raw === "string" ? raw.slice(0, 2000) : raw;
    } else if (Array.isArray(raw)) {
      clean[name] = raw.slice(0, 50).map(entry => {
        if (entry === null || ["string", "number", "boolean"].includes(typeof entry)) {
          return typeof entry === "string" ? entry.slice(0, 500) : entry;
        }
        return entry && typeof entry === "object" ? entry : null;
      }).filter(entry => entry !== null);
    } else if (typeof raw === "object") {
      clean[name] = raw;
    }
  }
  const serialized = JSON.stringify(clean);
  if (serialized.length > 30000) throw Object.assign(new Error("Product attributes are too large."), { status: 400 });
  return JSON.parse(serialized);
}

function parseFlexibleSize(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d+(?:[.,]\d+)?)\s*(cm|m)?$/i);
  return {
    text: text ? text.slice(0, 200) : null,
    value: match ? Number(String(match[1]).replace(",", ".")) : null,
    unit: match && String(match[2] || "").toUpperCase() === "M" ? "M" : "CM"
  };
}

function skuFromProductId(id) {
  const digits = String(id || "").replace(/[^0-9]/g, "");
  return "HFD-" + (digits || String(Date.now()).slice(-6)).padStart(6, "0");
}

function nextNumericProductId(id) {
  const numeric = Number(String(id || "").replace(/[^0-9]/g, ""));
  return "#" + ((Number.isFinite(numeric) && numeric > 0 ? numeric : 1000) + 1);
}

async function nextProductId() {
  const { data, error } = await supabaseAdmin.from("products").select("id").limit(10000);
  if (error) throw error;
  let highest = 1000;
  for (const row of data || []) {
    const match = String(row.id || "").match(/(\d+)/);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return "#" + (highest + 1);
}

function isProductIdRequiredError(error) {
  return Boolean(error) && (
    error.code === "23502" ||
    /null value in column ["']?id["']?|products_id_not_null/i.test(error.message || "")
  );
}

function isProductSkuConflict(error) {
  return error?.code === "23505"
    && /products_sku_key/i.test(`${error.constraint || ""} ${error.message || ""} ${error.details || ""}`);
}

function filterProductRow(row, schema) {
  const next = {};
  for (const [key, value] of Object.entries(row)) {
    if (schema.columns[key] !== false) next[key] = value;
  }
  return next;
}

const PRODUCT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const hasOwn = (value, key) => Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);

async function categoryRecordBySlug(slug, schema) {
  if (!schema.tables.categories || !slug) return null;
  const { data } = await supabaseAdmin.from("categories").select("id,name,slug").eq("slug", slug).maybeSingle();
  return data || null;
}

async function categoryRecordById(id, schema) {
  if (!schema.tables.categories || !PRODUCT_UUID.test(String(id || ""))) return null;
  const { data } = await supabaseAdmin.from("categories").select("id,name,slug").eq("id", id).maybeSingle();
  return data || null;
}

async function subcategoryRecordBySlug(categoryId, slug, schema) {
  if (!schema.tables.subcategories || !slug) return null;
  let query = supabaseAdmin.from("subcategories").select("id,name,slug,category_id").eq("slug", slug);
  if (categoryId) query = query.eq("category_id", categoryId);
  const { data } = await query.maybeSingle();
  return data || null;
}

async function subcategoryRecordById(id, schema) {
  if (!schema.tables.subcategories || !PRODUCT_UUID.test(String(id || ""))) return null;
  const { data } = await supabaseAdmin.from("subcategories").select("id,name,slug,category_id").eq("id", id).maybeSingle();
  return data || null;
}

// Resolve a requested category/subcategory pair against the canonical
// hierarchy. Invalid pairs are rejected here, before any row is written, even
// when the category tables have not been migrated yet.
async function resolveProductCategory(body, existing, schema) {
  const existingCategorySlug = CATALOGUE.resolveCategory(existing?.category)?.slug || "";
  const categoryProvided = hasOwn(body, "category") || hasOwn(body, "category_id");

  let rawCategory;
  if (hasOwn(body, "category")) {
    rawCategory = body.category;
  } else if (hasOwn(body, "category_id")) {
    const record = await categoryRecordById(body.category_id, schema);
    rawCategory = record?.slug || (PRODUCT_UUID.test(String(body.category_id || "")) ? "" : body.category_id);
  } else {
    rawCategory = existing?.category || "";
  }

  const trimmedCategory = String(rawCategory || "").trim();
  if (!trimmedCategory) {
    throw Object.assign(new Error("Select a category before saving the product."), { status: 400 });
  }
  const category = CATALOGUE.resolveCategory(trimmedCategory);
  if (!category) {
    throw Object.assign(new Error("Choose one of the seven available HFD categories."), { status: 400 });
  }

  const subcategoryProvided = hasOwn(body, "subcategory")
    || hasOwn(body, "subcategory_id")
    || hasOwn(body.attributes, "subcategory");

  let rawSubcategory;
  if (hasOwn(body, "subcategory")) {
    rawSubcategory = body.subcategory;
  } else if (hasOwn(body, "subcategory_id")) {
    const record = await subcategoryRecordById(body.subcategory_id, schema);
    rawSubcategory = record?.slug || (PRODUCT_UUID.test(String(body.subcategory_id || "")) ? "" : body.subcategory_id);
  } else if (hasOwn(body.attributes, "subcategory")) {
    rawSubcategory = body.attributes.subcategory;
  } else {
    rawSubcategory = existing?.attributes?.subcategory ?? "";
  }

  // Changing the parent clears the old child. Direct categories never store a
  // subcategory. Categories with children require a valid child.
  const categoryChanged = existingCategorySlug !== category.slug;
  if (categoryChanged && !subcategoryProvided) rawSubcategory = "";

  let subcategory = null;
  const trimmedSubcategory = String(rawSubcategory || "").trim();
  if (category.subcategories.length) {
    if (!trimmedSubcategory) {
      throw Object.assign(new Error("Select a subcategory for " + category.name + "."), { status: 400 });
    }
    subcategory = CATALOGUE.findSubcategory(category.slug, trimmedSubcategory);
    if (!subcategory) {
      throw Object.assign(new Error("The selected subcategory does not belong to " + category.name + "."), { status: 400 });
    }
  } else if (subcategoryProvided && trimmedSubcategory) {
    throw Object.assign(new Error(category.name + " does not use subcategories."), { status: 400 });
  }

  const categoryRecord = await categoryRecordBySlug(category.slug, schema);
  const subcategoryRecord = categoryRecord && subcategory
    ? await subcategoryRecordBySlug(categoryRecord.id, subcategory.slug, schema)
    : null;

  return {
    category,
    subcategory,
    categoryId: categoryRecord?.id || null,
    subcategoryId: subcategoryRecord?.id || null,
    categoryChanged,
    categoryProvided
  };
}

async function buildProductPayload(body, existing, schema) {
  // PATCH requests may omit fields. An omitted field means "leave unchanged";
  // an explicitly empty value clears it.
  const name = productText(body.name === undefined ? existing?.name : body.name, 200);
  const price = Number(body.price === undefined ? existing?.price : body.price);
  if (!name) throw Object.assign(new Error("Product name is required."), { status: 400 });
  if (!Number.isFinite(price) || price < 0) throw Object.assign(new Error("Enter a valid non-negative product price."), { status: 400 });

  const attributes = {
    ...normalizeAttributes(existing?.attributes),
    ...normalizeAttributes(body.attributes)
  };
  // The bulk importer may supply a manual SKU. It is validated again here and
  // only ever used for a brand-new product; an existing SKU is permanent and
  // can never be overwritten through this endpoint.
  let manualSku = "";
  if (!existing) {
    const requestedSku = productText(body.sku !== undefined ? body.sku : body.attributes?.sku, 64);
    if (requestedSku) {
      if (!/^[A-Za-z0-9._-]+$/.test(requestedSku)) {
        throw Object.assign(new Error("SKU may only contain letters, numbers, dashes, underscores and dots."), { status: 400 });
      }
      manualSku = requestedSku;
      attributes.sku = manualSku;
    }
  } else {
    // A SKU is permanent once assigned. Ignore any SKU sent by an edit request
    // (including inside attributes, which is where it lives on un-migrated
    // databases) and keep the one the product already has.
    const existingSku = productText(existing.sku ?? existing.attributes?.sku, 64);
    if (existingSku) attributes.sku = existingSku;
    else delete attributes.sku;
  }
  const refs = await resolveProductCategory(body, existing, schema);
  const existingSizeText = existing?.size_text ?? attributes.size_text
    ?? (existing?.size_value === undefined || existing?.size_value === null || existing?.size_value === ""
      ? undefined
      : `${existing.size_value} ${existing.size_unit || "CM"}`);
  const sizeSource = body.size_text !== undefined ? body.size_text
    : (body.attributes?.size_text !== undefined ? body.attributes.size_text : existingSizeText);
  const size = parseFlexibleSize(sizeSource);
  const stockSource = body.stock ?? body.attributes?.stock ?? attributes.stock;
  const stock = Math.max(0, Math.min(1_000_000_000, Math.trunc(Number(stockSource) || 0)));
  const rawVariants = body.color_variants !== undefined
    ? body.color_variants
    : (body.attributes?.color_variants !== undefined ? body.attributes.color_variants : attributes.color_variants);
  const colorVariants = normalizeColorVariants(rawVariants);
  const colours = body.colors === undefined
    ? (colorVariants.length ? colorVariants.map(variant => ({ name: variant.name, hex: variant.hex })) : attributes.colors)
    : body.colors;
  const rawSizeVariants = body.size_variants !== undefined
    ? body.size_variants
    : (body.attributes?.size_variants !== undefined
      ? body.attributes.size_variants
      : ((Array.isArray(existing?.size_variants) && existing.size_variants.length)
        ? existing.size_variants
        : attributes.size_variants));
  const sizeVariants = normalizeSizeVariants(rawSizeVariants);
  const sizes = body.sizes === undefined ? attributes.sizes : body.sizes;
  attributes.stock = stock;
  attributes.color_variants = colorVariants;
  attributes.colors = normalizeColours(colours);
  attributes.size_variants = sizeVariants;
  // Keep the legacy label list in sync so older consumers keep working.
  attributes.sizes = sizeVariants.length
    ? sizeVariants.map(variant => variant.label)
    : normalizeSizes(sizes);
  if (refs.subcategory) attributes.subcategory = refs.subcategory.slug;
  else delete attributes.subcategory;
  if (size.text) attributes.size_text = size.text;
  else delete attributes.size_text;
  // Keep the human-readable category snapshot in sync with the canonical
  // hierarchy so search, product cards and legacy consumers agree.
  attributes.categoryName = refs.category.name;

  const existingImages = Array.isArray(existing?.images) ? existing.images : [];
  const images = body.images === undefined ? existingImages : productUrlList(body.images);
  const imageUrl = body.image_url === undefined
    ? (existing?.image_url || images[0] || null)
    : (productUrl(body.image_url) || existing?.image_url || images[0] || null);

  const row = {
    name,
    description: body.description === undefined ? (existing?.description ?? null) : productText(body.description, 20000),
    category: refs.category.slug,
    price: Math.round(price * 100) / 100,
    currency: String(body.currency || existing?.currency || "EGP").toUpperCase().slice(0, 8),
    image_url: imageUrl,
    images,
    attributes,
    is_active: body.is_active === undefined
      ? (existing ? existing.is_active !== false : true)
      : (body.is_active === true || body.is_active === "true")
  };
  if (schema.columns.category_id) {
    row.category_id = refs.categoryId || (refs.categoryChanged ? null : (existing?.category_id ?? null));
  }
  if (schema.columns.subcategory_id) {
    row.subcategory_id = refs.subcategory
      ? (refs.subcategoryId || (refs.categoryChanged ? null : (existing?.subcategory_id ?? null)))
      : null;
  }
  if (schema.columns.size_text) row.size_text = size.text;
  if (schema.columns.size_value) row.size_value = size.value;
  if (schema.columns.size_unit) row.size_unit = size.unit;
  if (schema.columns.size_variants) row.size_variants = sizeVariants;
  if (schema.columns.sku && manualSku) row.sku = manualSku;
  if (schema.columns.updated_at) row.updated_at = new Date().toISOString();
  return row;
}

async function insertProductRow(row, schema) {
  // When the database has the ID trigger/sequence, let it allocate the ID.
  const withoutId = filterProductRow(row, schema);
  delete withoutId.id;
  const first = await supabaseAdmin.from("products").insert(withoutId).select("*").single();
  if (!first.error) return first.data;
  if (isProductSkuConflict(first.error) && row.sku) {
    throw Object.assign(new Error(`SKU "${row.sku}" is already assigned to another product. Remove it from the product attributes or use the Excel import's SKU field with a unique value.`), { status: 409 });
  }
  if (isProductSkuConflict(first.error) && !row.sku) {
    // A stale ID sequence can keep producing IDs whose derived SKUs already
    // exist. Jump past the catalogue's current maximum before retrying.
    let candidateId = await nextProductId();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = filterProductRow({ ...row, id: candidateId }, schema);
      const retry = await supabaseAdmin.from("products").insert(candidate).select("*").single();
      if (!retry.error) {
        if (retry.data) return retry.data;
        throw new Error("The database did not return the created product.");
      }
      if (retry.error.code !== "23505") throw retry.error;
      candidateId = isProductSkuConflict(retry.error)
        ? nextNumericProductId(candidateId)
        : await nextProductId();
    }
    throw Object.assign(new Error("Could not allocate a unique product SKU. Please try again."), { status: 409 });
  }
  if (!isProductIdRequiredError(first.error)) throw first.error;

  // Legacy database: the products.id column has no default, so generate a
  // permanent server-side ID and retry. The SKU is derived from this ID.
  let candidateId = await nextProductId();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = filterProductRow({ ...row, id: candidateId }, schema);
    const { data, error } = await supabaseAdmin.from("products").insert(candidate).select("*").single();
    if (!error && data) return data;
    if (error?.code === "23505") { candidateId = nextNumericProductId(candidateId); continue; }
    if (isMissingColumnError(error)) {
      const fresh = await detectProductSchema();
      const retry = await supabaseAdmin.from("products").insert(filterProductRow({ ...row, id: candidateId }, fresh)).select("*").single();
      if (!retry.error) return retry.data;
      throw retry.error;
    }
    throw error;
  }
  throw Object.assign(new Error("Could not allocate a unique product ID. Please try again."), { status: 409 });
}

async function updateProductRow(id, row, schema) {
  const patch = filterProductRow(row, schema);
  delete patch.id;
  delete patch.sku; // A SKU is permanent once assigned.
  const { data, error } = await supabaseAdmin.from("products").update(patch).eq("id", id).select("*").single();
  if (!error) return data;
  if (isMissingColumnError(error)) {
    const fresh = await detectProductSchema();
    const retry = await supabaseAdmin.from("products").update(filterProductRow(row, fresh)).eq("id", id).select("*").single();
    if (!retry.error) return retry.data;
    throw retry.error;
  }
  throw error;
}

async function ensureProductSku(product, schema) {
  const databaseSku = String(product?.sku || "").trim();
  const attributeSku = String(product?.attributes?.sku || "").trim();
  const sku = databaseSku || attributeSku || skuFromProductId(product.id);
  const attributes = { ...(product.attributes || {}) };
  const patch = {};
  if (attributes.sku !== sku) {
    attributes.sku = sku;
    patch.attributes = attributes;
  }
  if (schema.columns.sku && !databaseSku) patch.sku = sku;
  if (!Object.keys(patch).length) return product;
  const { data, error } = await supabaseAdmin.from("products").update(patch).eq("id", product.id).select("*").single();
  if (error) return { ...product, sku, attributes };
  return data;
}

/* ------------------------------------------------------------------------- */
/* Excel template and product bulk import                                    */
/* ------------------------------------------------------------------------- */
// Preview records live only in server memory for a short time. The uploaded
// workbook itself is never written to disk, and no product is saved until the
// administrator reviews the preview and confirms the import.
const PRODUCT_IMPORTS = new Map();
const PRODUCT_IMPORT_TTL_MS = 2 * 60 * 60 * 1000;
const PRODUCT_IMPORT_MAX_RECORDS = 24;

function canonicalCategorySource() {
  return CATALOGUE.CATEGORY_TREE.map(category => ({
    slug: category.slug,
    name: category.name,
    image_url: category.image_url,
    sort_order: Number(category.sort_order || 0),
    subcategories: (category.subcategories || []).map((subcategory, index) => ({
      slug: subcategory.slug,
      name: subcategory.name,
      sort_order: (index + 1) * 10
    }))
  }));
}

function mergeCategorySourceFromProjection(source, rows) {
  const categories = new Map(source.map(category => [category.slug, category]));
  rows.forEach(row => {
    const resolved = CATALOGUE.resolveCategory(row.slug || row.category_name || row.name);
    if (!resolved) return;
    const category = categories.get(resolved.slug);
    if (!category) return;
    if (row.category_name) category.name = String(row.category_name);
    else if (row.name) category.name = String(row.name);
    if (Number.isFinite(Number(row.sort_order))) category.sort_order = Number(row.sort_order);
    if (row.image_url) category.image_url = row.image_url;

    const entries = Array.isArray(row.subcategory_ids) ? row.subcategory_ids.filter(Boolean) : [];
    if (!entries.length) {
      for (let index = 1; index <= 10; index += 1) {
        const name = String(row["subcategory_" + index] || "").trim();
        if (name) entries.push({ name });
      }
    }
    entries.forEach(entry => {
      const match = CATALOGUE.findSubcategory(resolved.slug, entry.slug || entry.name);
      if (!match) return;
      const subcategory = category.subcategories.find(item => item.slug === match.slug);
      if (!subcategory) return;
      if (entry.name) subcategory.name = String(entry.name);
      if (Number.isFinite(Number(entry.sort_order))) subcategory.sort_order = Number(entry.sort_order);
    });
  });
  return [...categories.values()];
}

function mergeCategorySourceFromTables(source, categoryRows, subcategoryRows) {
  const categories = new Map(source.map(category => [category.slug, category]));
  (categoryRows || []).forEach(row => {
    const resolved = CATALOGUE.resolveCategory(row.slug || row.name);
    if (!resolved) return;
    const category = categories.get(resolved.slug);
    if (!category) return;
    if (row.name) category.name = String(row.name);
    if (Number.isFinite(Number(row.sort_order))) category.sort_order = Number(row.sort_order);
    if (row.image_url) category.image_url = row.image_url;
  });
  (subcategoryRows || []).forEach(row => {
    const parent = [...categories.values()].find(category => category.slug === CATALOGUE.resolveCategory(row.category_slug || "")?.slug
      || category.name.toLowerCase() === String(row.category_name || "").toLowerCase());
    if (!parent) return;
    const match = CATALOGUE.findSubcategory(parent.slug, row.slug || row.name);
    if (!match) return;
    const subcategory = parent.subcategories.find(item => item.slug === match.slug);
    if (!subcategory) return;
    if (row.name) subcategory.name = String(row.name);
    if (Number.isFinite(Number(row.sort_order))) subcategory.sort_order = Number(row.sort_order);
  });
  return [...categories.values()];
}

async function getCategorySource(schema) {
  let categories = canonicalCategorySource();
  try {
    if (schema.tables.category) {
      const { data, error } = await supabaseAdmin
        .from("category")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("category_name", { ascending: true });
      if (!error && Array.isArray(data) && data.length) {
        categories = mergeCategorySourceFromProjection(categories, data);
      }
    } else if (schema.tables.categories) {
      const [{ data: categoryRows }, { data: subcategoryRows }] = await Promise.all([
        supabaseAdmin.from("categories").select("id,name,slug,sort_order,image_url").order("sort_order", { ascending: true }),
        supabaseAdmin.from("subcategories").select("id,name,slug,sort_order,category_id").order("sort_order", { ascending: true })
      ]);
      if (Array.isArray(categoryRows) && categoryRows.length) {
        const categoryById = new Map(categoryRows.map(row => [row.id, row]));
        const withParent = (subcategoryRows || []).map(row => ({
          ...row,
          category_slug: categoryById.get(row.category_id)?.slug || "",
          category_name: categoryById.get(row.category_id)?.name || ""
        }));
        categories = mergeCategorySourceFromTables(categories, categoryRows, withParent);
      }
    }
  } catch (error) {
    // Fall back to the shared canonical catalogue. A category-table outage must
    // never prevent template download or import preview.
    console.warn("Category source fallback:", error.message);
  }
  return categories
    .map(category => ({
      ...category,
      subcategories: [...(category.subcategories || [])].sort((a, b) =>
        Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.name).localeCompare(String(b.name)))
    }))
    .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.name).localeCompare(String(b.name)));
}

function findSourceCategory(source, value) {
  const key = CATALOGUE.slugify(value);
  if (!key) return null;
  return source.find(category => category.slug === key || CATALOGUE.slugify(category.name) === key) || null;
}

function findSourceSubcategory(category, value) {
  const key = CATALOGUE.slugify(value);
  if (!category || !key) return null;
  return (category.subcategories || []).find(subcategory => subcategory.slug === key
    || CATALOGUE.slugify(subcategory.name) === key) || null;
}

async function fetchExistingSkuSet(schema) {
  const columns = schema.columns.sku ? "id,sku,attributes" : "id,attributes";
  const { data, error } = await supabaseAdmin.from("products").select(columns).limit(20000);
  if (error) throw error;
  const skus = new Set();
  (data || []).forEach(row => {
    const native = String(row.sku || "").trim();
    const attributeValue = String(row.attributes?.sku || "").trim();
    if (native) skus.add(native.toUpperCase());
    if (attributeValue) skus.add(attributeValue.toUpperCase());
  });
  return skus;
}

function isPrivateImageHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "[::1]") return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const match = host.match(/^172\.(\d{1,3})\./);
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  return false;
}

function imageExtensionAllowed(url) {
  try {
    const pathname = new URL(url, "http://localhost").pathname.toLowerCase();
    return /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/.test(pathname);
  } catch {
    return false;
  }
}

async function validateImageReference(value, cache) {
  const url = String(value || "").trim();
  if (!url) return { url, ok: false, reason: "Empty image URL." };
  if (cache.has(url)) return cache.get(url);
  const result = { url, ok: false, reason: "" };

  if (/^(images\/|\/)/i.test(url) && !/^\/\//.test(url)) {
    try {
      const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
      const filePath = path.resolve(siteRoot, `.${pathname}`);
      if (filePath !== siteRoot && !filePath.startsWith(siteRoot + path.sep)) {
        result.reason = "Local image path leaves the website folder.";
      } else {
        const stat = await fs.promises.stat(filePath).catch(() => null);
        if (stat && stat.isFile() && /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(filePath)) {
          result.ok = true;
        } else {
          result.reason = "Local image file was not found in the website folder.";
        }
      }
    } catch {
      result.reason = "Local image path is invalid.";
    }
    cache.set(url, result);
    return result;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    result.reason = "Image URL is not a valid http(s) address.";
    cache.set(url, result);
    return result;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    result.reason = "Image URL must start with https:// or http://.";
    cache.set(url, result);
    return result;
  }
  if (isPrivateImageHost(parsed.hostname)) {
    result.reason = "Image URL points to a private or local address and cannot be checked publicly.";
    cache.set(url, result);
    return result;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(parsed.href, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "HFD-Product-Import/1.0",
        "Range": "bytes=0-1023",
        "Accept": "image/*,*/*;q=0.8"
      },
      signal: controller.signal
    });
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const statusOk = response.status >= 200 && response.status < 400;
    let finalHostAllowed = true;
    try {
      const finalUrl = new URL(response.url || parsed.href);
      if (!["http:", "https:"].includes(finalUrl.protocol) || isPrivateImageHost(finalUrl.hostname)) {
        finalHostAllowed = false;
        result.reason = "Image URL redirected to a private or local address and cannot be used.";
      }
    } catch {
      finalHostAllowed = false;
      result.reason = "Image URL redirected to an invalid address.";
    }
    if (!finalHostAllowed) {
      // Keep the specific redirect reason set above.
    } else if (!statusOk) {
      result.reason = `Image URL responded with HTTP ${response.status}.`;
    } else if (!contentType.startsWith("image/") && !imageExtensionAllowed(parsed.href)) {
      result.reason = `Image URL returned "${contentType || "an unknown content type"}" instead of an image.`;
    } else {
      result.ok = true;
    }
    if (response.body && typeof response.body.cancel === "function") {
      await response.body.cancel().catch(() => {});
    }
  } catch (error) {
    result.reason = error.name === "AbortError"
      ? "Image URL timed out while being checked."
      : "Image URL could not be reached: " + (error.message || "network error") + ".";
  } finally {
    clearTimeout(timer);
  }
  cache.set(url, result);
  return result;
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

function addRowError(errors, errorCodes, code, message) {
  if (!errors.includes(message)) errors.push(message);
  if (!errorCodes.includes(code)) errorCodes.push(code);
}

function validateImportRow(raw, source, existingSkus, seenSkus) {
  const errors = [];
  const errorCodes = [];
  const name = productText(raw.name, 200);
  if (!name) addRowError(errors, errorCodes, "missing", "Product Name is required.");

  let category = null;
  if (!String(raw.category || "").trim()) {
    addRowError(errors, errorCodes, "missing", "Category is required.");
  } else {
    category = findSourceCategory(source, raw.category);
    if (!category) {
      addRowError(errors, errorCodes, "invalidPair", `"${String(raw.category).slice(0, 80)}" is not one of the seven HFD categories.`);
    }
  }

  let subcategory = null;
  const rawSubcategory = String(raw.subcategory || "").trim();
  if (category) {
    if (category.subcategories.length) {
      if (!rawSubcategory) {
        addRowError(errors, errorCodes, "missing", `Subcategory is required for ${category.name}.`);
      } else {
        subcategory = findSourceSubcategory(category, rawSubcategory);
        if (!subcategory) {
          addRowError(errors, errorCodes, "invalidPair", `"${rawSubcategory.slice(0, 80)}" does not belong to ${category.name}.`);
        }
      }
    } else if (rawSubcategory) {
      addRowError(errors, errorCodes, "invalidPair", `${category.name} does not use subcategories; leave Subcategory blank.`);
    }
  }

  if (!Number.isFinite(raw.price) || raw.price < 0) {
    addRowError(errors, errorCodes, "missing", "Price EGP must be a valid non-negative number.");
  }
  if (raw.salePrice !== null && (!Number.isFinite(raw.salePrice) || raw.salePrice < 0)) {
    addRowError(errors, errorCodes, "invalidField", "Sale Price EGP must be a valid non-negative number.");
  } else if (raw.salePrice !== null && Number.isFinite(raw.price) && raw.salePrice > raw.price) {
    addRowError(errors, errorCodes, "invalidField", "Sale Price EGP cannot be higher than Price EGP.");
  }
  if (!Number.isFinite(raw.stock) || raw.stock < 0) {
    addRowError(errors, errorCodes, "invalidField", "Stock Quantity must be a whole number of zero or more.");
  }
  if (!raw.status || raw.isActive === null) {
    addRowError(errors, errorCodes, "invalidField", "Status must be Active or Inactive.");
  }
  if (raw.skuError) addRowError(errors, errorCodes, "invalidField", raw.skuError);
  raw.colourErrors.forEach(message => addRowError(errors, errorCodes, "invalidField", message));
  if (raw.extraImageCount > 0) {
    addRowError(errors, errorCodes, "invalidField", "A product can have at most six images (Main Image URL plus Image 2-6).");
  }
  if (raw.imageUrls.length > 6) {
    addRowError(errors, errorCodes, "invalidField", "A product can have at most six images.");
  }
  if (raw.imageUrls.some(url => url.length > 2000)) {
    addRowError(errors, errorCodes, "invalidField", "Every image URL must be 2000 characters or fewer.");
  }

  let sku = raw.sku;
  if (sku) {
    const skuKey = sku.toUpperCase();
    if (seenSkus.has(skuKey)) {
      addRowError(errors, errorCodes, "duplicateSku", `Duplicate SKU in this file: ${sku}. Each product needs a unique SKU.`);
    } else if (existingSkus.has(skuKey)) {
      addRowError(errors, errorCodes, "duplicateSku", `SKU ${sku} already exists in the catalogue. Existing products are never overwritten.`);
    }
    seenSkus.add(skuKey);
  }

  return {
    ...raw,
    // Keep the SKU exactly as supplied in the workbook. During the run an
    // empty manualSku can be replaced with a generated SKU, and a retry must
    // still know that the generated value was not user-supplied.
    manualSku: sku || "",
    name: name || String(raw.name || "").trim().slice(0, 200),
    categorySlug: category?.slug || "",
    categoryName: category?.name || String(raw.category || "").trim(),
    subcategorySlug: subcategory?.slug || "",
    subcategoryName: subcategory?.name || rawSubcategory,
    price: Number.isFinite(raw.price) ? raw.price : null,
    salePrice: raw.salePrice !== null && Number.isFinite(raw.salePrice) ? raw.salePrice : null,
    stock: Number.isFinite(raw.stock) && raw.stock >= 0 ? raw.stock : 0,
    errors,
    errorCodes,
    valid: errorCodes.length === 0,
    status: errorCodes.length ? "invalid" : "pending",
    result: null,
    imageValidation: []
  };
}

function previewSummary(rows) {
  const rowsWithCode = code => rows.filter(row => row.errorCodes.includes(code)).length;
  return {
    totalRows: rows.length,
    validRows: rows.filter(row => row.valid).length,
    invalidRows: rows.filter(row => !row.valid).length,
    duplicateSkus: rowsWithCode("duplicateSku"),
    missingFields: rowsWithCode("missing"),
    invalidPairs: rowsWithCode("invalidPair"),
    imageErrors: rowsWithCode("image"),
    generatedSkus: rows.filter(row => row.valid && !row.sku).length
  };
}

function importSummary(record) {
  const rows = record.rows || [];
  const invalidRows = rows.filter(row => !row.valid).length;
  const imported = rows.filter(row => row.status === "imported").length;
  const saveFailed = rows.filter(row => row.status === "failed").length;
  const skippedDuplicates = rows.filter(row => row.status === "skipped").length;
  const pending = rows.filter(row => row.valid && row.status === "pending").length;
  return {
    totalRows: rows.length,
    validRows: rows.length - invalidRows,
    invalidRows,
    imported,
    failed: invalidRows + saveFailed,
    saveFailed,
    skippedDuplicates,
    generatedSkus: rows.filter(row => row.generatedSku).length,
    pending,
    processed: rows.length - pending
  };
}

function pruneProductImports() {
  const now = Date.now();
  for (const [id, record] of PRODUCT_IMPORTS) {
    if (record.expiresAt <= now) PRODUCT_IMPORTS.delete(id);
  }
  while (PRODUCT_IMPORTS.size > PRODUCT_IMPORT_MAX_RECORDS) {
    const oldest = PRODUCT_IMPORTS.keys().next().value;
    if (!oldest) break;
    PRODUCT_IMPORTS.delete(oldest);
  }
}

function rememberProductImport(record) {
  pruneProductImports();
  PRODUCT_IMPORTS.set(record.id, record);
  return record;
}

function getProductImport(importId, userId) {
  const record = PRODUCT_IMPORTS.get(String(importId || ""));
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    PRODUCT_IMPORTS.delete(record.id);
    return null;
  }
  if (String(record.userId) !== String(userId)) return null;
  return record;
}

function publicImportRow(row) {
  return {
    rowNumber: row.rowNumber,
    name: row.name,
    category: row.categoryName || row.category,
    categorySlug: row.categorySlug,
    subcategory: row.subcategoryName || row.subcategory,
    price: row.price,
    sku: row.sku,
    images: row.imageUrls.length,
    imageStatus: row.imageValidation.length
      ? `${row.imageValidation.filter(image => image.ok).length}/${row.imageValidation.length} valid`
      : "No images",
    imageValidation: row.imageValidation,
    status: row.valid ? (row.result?.status || "ready") : "invalid",
    valid: row.valid,
    errors: row.errors,
    result: row.result
  };
}

function publicImportRecord(record) {
  const summary = importSummary(record);
  return {
    importId: record.id,
    fileName: record.fileName,
    createdAt: new Date(record.createdAt).toISOString(),
    expiresAt: new Date(record.expiresAt).toISOString(),
    rows: record.rows.map(publicImportRow),
    summary,
    previewSummary: record.previewSummary,
    retryableRowIds: record.rows.filter(row => row.valid && row.status === "failed").map(row => row.rowNumber)
  };
}

function nextImportSku(record) {
  let candidate = Number(record.nextSkuSeed) || 1001;
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const sku = "HFD-" + String(candidate).padStart(6, "0");
    candidate += 1;
    // Never allocate a generated SKU that would collide with the catalogue or
    // with a valid manual SKU supplied elsewhere in the same workbook.
    if (!record.skuSet.has(sku.toUpperCase()) && !record.manualSkuSet?.has(sku.toUpperCase())) {
      record.nextSkuSeed = candidate;
      record.skuSet.add(sku.toUpperCase());
      return sku;
    }
  }
  throw Object.assign(new Error("Could not allocate a unique generated SKU. Please retry the import."), { status: 409 });
}

function importBodyFromRow(row, sku) {
  const attributes = {};
  if (row.material) attributes.material = row.material;
  if (row.salePrice !== null && Number.isFinite(row.salePrice)) attributes.sale_price = row.salePrice;
  if (row.subcategorySlug) attributes.subcategory = row.subcategorySlug;
  if (sku) attributes.sku = sku;
  const body = {
    name: row.name,
    description: row.description || "",
    category: row.categorySlug,
    subcategory: row.subcategorySlug || "",
    price: row.price,
    currency: "EGP",
    size_text: row.size || "",
    stock: row.stock,
    colors: row.colours,
    sizes: [],
    images: row.imageUrls,
    image_url: row.imageUrls[0] || null,
    is_active: row.isActive,
    attributes
  };
  if (sku) body.sku = sku;
  return body;
}

async function handleProductTemplate(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const schema = await detectProductSchema();
    const source = await getCategorySource(schema);
    const buffer = await buildProductTemplateBuffer(source);
    return sendBuffer(
      res,
      200,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "HFD-Product-Import-Template.xlsx"
    );
  } catch (error) {
    console.error("Product template generation failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to generate the Excel template." });
  }
}

async function handleProductImportPreview(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const contentType = req.headers["content-type"] || "";
    if (!String(contentType).toLowerCase().startsWith("multipart/form-data")) {
      return sendJson(res, 415, { error: "Upload the Excel file as a multipart form field named file." });
    }
    const body = await readBody(req, 8 * 1024 * 1024, "The Excel file must be 8 MB or smaller.");
    const { files } = parseMultipart(body, contentType);
    const file = files.file || files.excel || files.workbook || Object.values(files)[0];
    if (!file || !file.buffer || !file.buffer.length) {
      return sendJson(res, 400, { error: "Choose an .xlsx file to import." });
    }
    if (!/\.xlsx$/i.test(file.originalname || "")) {
      return sendJson(res, 400, { error: "Only .xlsx workbooks are supported. Download the HFD template first." });
    }
    if (file.buffer.length < 4 || file.buffer[0] !== 0x50 || file.buffer[1] !== 0x4b) {
      return sendJson(res, 400, { error: "The uploaded file is not a valid .xlsx workbook." });
    }

    const parsed = await parseProductWorkbook(file.buffer);
    const schema = await detectProductSchema();
    const source = await getCategorySource(schema);
    const existingSkus = await fetchExistingSkuSet(schema);
    const seenSkus = new Set();
    const rows = parsed.rows.map(raw => validateImportRow(raw, source, existingSkus, seenSkus));

    const imageCache = new Map();
    await mapLimit(rows, 4, async row => {
      if (!row.imageUrls.length) return;
      const imageValidation = [];
      for (const url of row.imageUrls) {
        imageValidation.push(await validateImageReference(url, imageCache));
      }
      row.imageValidation = imageValidation;
      imageValidation.filter(image => !image.ok).forEach(image => {
        addRowError(row.errors, row.errorCodes, "image", `Image could not be verified: ${image.url} - ${image.reason}`);
      });
      if (row.errorCodes.includes("image")) row.status = "invalid";
      row.valid = row.errorCodes.length === 0;
    });

    rows.forEach(row => {
      if (!row.valid) row.status = "invalid";
      else if (row.status === "invalid") row.status = "pending";
    });

    const record = {
      id: crypto.randomUUID(),
      userId: admin.user.id,
      fileName: String(file.originalname || "product-import.xlsx").slice(0, 200),
      createdAt: Date.now(),
      expiresAt: Date.now() + PRODUCT_IMPORT_TTL_MS,
      rows,
      previewSummary: previewSummary(rows),
      skuSet: existingSkus,
      manualSkuSet: new Set(rows.filter(row => row.manualSku).map(row => row.manualSku.toUpperCase())),
      runStarted: false
    };
    rememberProductImport(record);
    console.log(`[HFD] Product import preview ${record.id}: ${rows.length} rows by admin ${admin.user.id}.`);
    return sendJson(res, 200, publicImportRecord(record));
  } catch (error) {
    console.error("Product import preview failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to read the Excel file." });
  }
}

async function handleProductImportRun(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  let activeRecord = null;
  try {
    const body = await readJson(req, 96 * 1024);
    const record = getProductImport(body.importId, admin.user.id);
    if (!record) return sendJson(res, 404, { error: "This import preview has expired. Upload the workbook again to continue." });
    if (record.running) {
      return sendJson(res, 409, { error: "This import is already being saved. Wait for the current batch to finish." });
    }
    record.running = true;
    activeRecord = record;

    const schema = await detectProductSchema();
    // Re-check the catalogue on every batch, not just the first, so a SKU
    // created after the preview or during a long import cannot be duplicated by
    // a later confirmation. The database unique index remains the final guard.
    const latestSkus = await fetchExistingSkuSet(schema);
    latestSkus.forEach(sku => record.skuSet.add(sku));
    record.runStarted = true;

    const requested = Array.isArray(body.rowIds)
      ? [...new Set(body.rowIds.map(Number).filter(Number.isInteger))]
      : null;
    let candidates;
    if (requested && requested.length) {
      candidates = record.rows.filter(row => requested.includes(row.rowNumber) && row.valid
        && ["failed", "skipped"].includes(row.status));
      candidates.forEach(row => { row.status = "pending"; row.result = null; });
    } else {
      candidates = record.rows.filter(row => row.valid && row.status === "pending");
    }

    const limit = Math.min(Math.max(Math.trunc(Number(body.limit) || 5), 1), 10);
    const batch = candidates.slice(0, limit);
    const results = [];
    for (const row of batch) {
      row.status = "processing";
      const manualSku = String(row.manualSku || "").trim();
      if (manualSku && record.skuSet.has(manualSku.toUpperCase())) {
        row.status = "skipped";
        row.result = {
          rowNumber: row.rowNumber,
          status: "skipped",
          productName: row.name,
          sku: manualSku,
          message: `SKU ${manualSku} already exists. The existing product was not overwritten.`
        };
        results.push(row.result);
        continue;
      }
      try {
        // Rows without a manual SKU get a server-allocated unique SKU before the
        // insert, so the result is deterministic and can never collide with an
        // existing catalogue SKU even on a database without the native column.
        // Reuse this row's generated SKU on retry instead of treating it as a
        // manual SKU that duplicates itself.
        const assignedSku = manualSku || String(row.assignedSku || "").trim() || nextImportSku(record);
        row.assignedSku = assignedSku;
        row.sku = assignedSku;
        const payload = await buildProductPayload(importBodyFromRow(row, assignedSku), null, schema);
        const inserted = await insertProductRow(payload, schema);
        const product = await ensureProductSku(inserted, schema);
        const savedSku = String(product.sku || product.attributes?.sku || assignedSku || "").trim();
        if (savedSku) record.skuSet.add(savedSku.toUpperCase());
        row.status = "imported";
        row.generatedSku = !manualSku;
        row.result = {
          rowNumber: row.rowNumber,
          status: "imported",
          productId: product.id,
          productName: product.name || row.name,
          sku: savedSku || "(assigned)",
          message: manualSku ? "Imported with the supplied SKU." : "Imported with a generated permanent SKU."
        };
      } catch (error) {
        const duplicate = error?.code === "23505" || /duplicate key|unique constraint/i.test(error?.message || "");
        row.status = duplicate ? "skipped" : "failed";
        row.result = {
          rowNumber: row.rowNumber,
          status: row.status,
          productName: row.name,
          sku: manualSku || "(auto)",
          message: duplicate
            ? `SKU ${manualSku || "(generated)"} conflicts with an existing product. The existing product was not overwritten.`
            : (error.message || "The product could not be saved.")
        };
        console.error(`Product import row ${row.rowNumber} failed:`, error);
      }
      results.push(row.result);
    }

    if (batch.length) console.log(`[HFD] Product import ${record.id}: saved batch of ${batch.length} row(s) by admin ${admin.user.id}.`);
    const summary = importSummary(record);
    return sendJson(res, 200, {
      importId: record.id,
      results,
      summary,
      previewSummary: record.previewSummary,
      done: summary.pending === 0,
      retryableRowIds: record.rows.filter(row => row.valid && row.status === "failed").map(row => row.rowNumber)
    });
  } catch (error) {
    console.error("Product import save failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to save the imported products." });
  } finally {
    if (activeRecord) activeRecord.running = false;
  }
}

async function handleProductImportReport(req, res, importId) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const record = getProductImport(importId, admin.user.id);
    if (!record) return sendJson(res, 404, { error: "This import report has expired. Import the workbook again to create a new report." });
    record.summary = importSummary(record);
    const buffer = await buildImportErrorReportBuffer(record);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    return sendBuffer(
      res,
      200,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      `HFD-Import-Errors-${stamp}.xlsx`
    );
  } catch (error) {
    console.error("Product import report failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to create the error report." });
  }
}

async function handleAdminProductCreate(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const body = await readJson(req, 512 * 1024);
    const schema = await detectProductSchema();
    const row = await buildProductPayload(body, null, schema);
    const inserted = await insertProductRow(row, schema);
    const product = await ensureProductSku(inserted, schema);
    console.log(`[HFD] Product ${product.id} created by admin ${admin.user.id}.`);
    return sendJson(res, 201, { product });
  } catch (error) {
    console.error("Admin product creation failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to create product." });
  }
}

async function handleAdminProductUpdate(req, res, id) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    if (!id) return sendJson(res, 400, { error: "Product ID is required." });
    const body = await readJson(req, 512 * 1024);
    const schema = await detectProductSchema();
    const { data: existing, error: findError } = await supabaseAdmin.from("products").select("*").eq("id", id).maybeSingle();
    if (findError) throw findError;
    if (!existing) return sendJson(res, 404, { error: "Product not found." });
    const row = await buildProductPayload(body, existing, schema);
    const updated = await updateProductRow(id, row, schema);
    const product = await ensureProductSku(updated, schema);
    console.log(`[HFD] Product ${product.id} updated by admin ${admin.user.id}.`);
    return sendJson(res, 200, { product });
  } catch (error) {
    console.error("Admin product update failed:", error);
    return sendJson(res, error.status || 500, { error: error.message || "Unable to update product." });
  }
}

async function handleAdminOrders(req, res) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  const { data, error } = await supabaseAdmin.from("orders").select("*, order_items(*)").order("created_at", { ascending: false }).limit(100);
  if (error) return sendJson(res, 500, { error: error.message });
  return sendJson(res, 200, { orders: data || [] });
}
async function handleAdminOrderPatch(req, res, id) {
  if (!checkOrigin(req, res)) return;
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  const admin = await requireAdmin(req, supabaseAdmin);
  if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });
  try {
    const body = await readJson(req);
    const allowedStatus = ["pending","confirmed","processing","shipped","delivered","cancelled","refunded"];
    const allowedPay = ["unpaid","pending","paid","failed","refunded"];
    const patch = {}; if (body.status && allowedStatus.includes(body.status)) patch.status = body.status; if (body.payment_status && allowedPay.includes(body.payment_status)) patch.payment_status = body.payment_status;
    if (!Object.keys(patch).length) return sendJson(res, 400, { error: "No valid fields to update." });
    patch.updated_at = new Date().toISOString();
    const { data, error } = await supabaseAdmin.from("orders").update(patch).eq("id", id).select("*").single();
    if (error) throw error; return sendJson(res, 200, { order: data });
  } catch (e) { return sendJson(res, e.status || 500, { error: e.message || "Unable to update order." }); }
}
async function handlePaymentWebhook(req, res) {
  if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
  try {
    const payload = await readJson(req, 256*1024);
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    const provided = req.headers["x-hfd-webhook-secret"];
    if (!secret || provided !== secret) return sendJson(res, 401, { error: "Invalid webhook secret." });
    const orderId = String(payload.order_id || payload.merchant_order_id || "").trim();
    const paymentStatus = String(payload.payment_status || "").trim();
    const allowed = ["unpaid","pending","paid","failed","refunded"];
    if (!orderId || !allowed.includes(paymentStatus)) return sendJson(res, 400, { error: "order_id and valid payment_status required." });
    const { error } = await supabaseAdmin.from("orders").update({ payment_status: paymentStatus, payment_reference: String(payload.payment_reference || ""), updated_at: new Date().toISOString() }).eq("id", orderId);
    if (error) throw error; return sendJson(res, 200, { ok: true });
  } catch (e) { return sendJson(res, e.status || 500, { error: e.message || "Webhook failed." }); }
}

async function handler(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/api/health") {
    const ai = AIProviders.describe();
    return sendJson(res, 200, {
      ok: true,
      service: "hfd",
      pid: process.pid,
      uptimeSeconds: Math.floor((Date.now() - PROCESS_STARTED_AT) / 1000),
      aiConfigured: ai.configured,
      aiChatConfigured: HFDChatProvider.describe().configured,
      aiChat: HFDChatProvider.describe(),
      aiProvider: ai,
      supabaseServerConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY),
      supabaseClientReady: Boolean(supabaseAdmin),
      paymentProvider: process.env.PAYMENT_PROVIDER || "manual",
      paymentMode: process.env.PAYMENT_MODE || "test"
    });
  }
  if (req.method === "GET" && url.pathname === "/api/music") return musicHandlers.handlePublicList(res);
  const musicAudioMatch = req.method === "GET"
    ? url.pathname.match(/^\/api\/music\/tracks\/([0-9a-f-]{36})\/audio$/i)
    : null;
  if (musicAudioMatch) return musicHandlers.handlePublicTrackAudio(res, musicAudioMatch[1]);
  if (url.pathname === "/api/admin/music" || url.pathname.startsWith("/api/admin/music/")) {
    return musicHandlers.handleAdmin(req, res, url);
  }
  if (req.method === "GET" && url.pathname === "/api/shipping-settings") return handleShippingGet(res);
  if (req.method === "GET" && url.pathname === "/api/top-selling") return handleTopSelling(res, url);
  if (req.method === "PUT" && url.pathname === "/api/admin/shipping-settings") return handleAdminShippingPut(req, res);
  if (req.method === "GET" && url.pathname === "/api/admin/ai-settings") return handleAdminAiSettingsGet(req, res);
  if (req.method === "PUT" && url.pathname === "/api/admin/ai-settings") return handleAdminAiSettingsPut(req, res);
  if (req.method === "POST" && url.pathname === "/api/admin/ai-settings/test") return handleAdminAiSettingsTest(req, res);
  if (req.method === "POST" && url.pathname === "/api/orders") return handleCreateOrder(req, res);
  if (req.method === "GET" && url.pathname === "/api/orders/mine") {
    if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const user = await getAuthUser(req, supabaseAdmin);
    if (!user) return sendJson(res, 401, { error: "Authentication required." });
    // Attach historical guest orders to a verified customer who checks out
    // with the same email address. Unverified addresses are never claimed.
    const email = String(user.email || "").trim().toLowerCase();
    const verified = Boolean(user.email_confirmed_at || user.confirmed_at);
    if (email && verified) {
      try {
        await supabaseAdmin
          .from("orders")
          .update({ user_id: user.id })
          .is("user_id", null)
          .ilike("customer_email", email);
      } catch (claimError) {
        console.warn("Guest order claim skipped:", claimError.message);
      }
    }
    const { data, error } = await supabaseAdmin.from("orders").select("*, order_items(*)").eq("user_id", user.id).order("created_at", { ascending: false }).limit(50);
    if (error) return sendJson(res, 500, { error: error.message });
    return sendJson(res, 200, { orders: data || [] });
  }
  if (req.method === "GET" && url.pathname === "/api/admin/orders") return handleAdminOrders(req, res);
  if (req.method === "GET" && url.pathname === "/api/admin/products/template.xlsx") return handleProductTemplate(req, res);
  if (req.method === "POST" && url.pathname === "/api/admin/products/import/preview") return handleProductImportPreview(req, res);
  if (req.method === "POST" && url.pathname === "/api/admin/products/import/run") return handleProductImportRun(req, res);
  const importReportMatch = req.method === "GET"
    ? url.pathname.match(/^\/api\/admin\/products\/import\/([^/]+)\/report\.xlsx$/)
    : null;
  if (importReportMatch) return handleProductImportReport(req, res, decodeURIComponent(importReportMatch[1]));
  if (req.method === "POST" && url.pathname === "/api/admin/products") return handleAdminProductCreate(req, res);
  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/products/")) return handleAdminProductUpdate(req, res, decodeURIComponent(url.pathname.split("/").pop() || ""));
  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/orders/")) return handleAdminOrderPatch(req, res, decodeURIComponent(url.pathname.split("/").pop() || ""));
  if (req.method === "POST" && url.pathname === "/api/payments/webhook") return handlePaymentWebhook(req, res);
  if (req.method === "POST" && url.pathname === "/api/chat") { if (!checkOrigin(req, res)) return; return handleChat(req, res); }
  if (req.method === "POST" && url.pathname === "/api/visual-search") { if (!checkOrigin(req, res)) return; return handleVisualSearch(req, res); }
  if (["/api/designs/generate", "/api/designs/refine"].includes(url.pathname)) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return sendJson(res, 405, { error: "Use POST for this design endpoint." });
    }
    if (!checkOrigin(req, res)) return;
    return handleDesign(req, res);
  }

  // HFD AI Creative Studio
  if (url.pathname === "/api/ai-studio/generate") {
    if (req.method !== "POST") return studioMethodNotAllowed(req, res, "legacy-job-create", "POST");
    trackStudioHttpRequest(req, res, "job-create");
    if (!checkOrigin(req, res)) {
      req.hfdErrorCategory = "cross_origin";
      req.hfdErrorStatus = 403;
      return;
    }
    return handleStudioJobCreate(req, res);
  }
  if (url.pathname === "/api/ai-studio/jobs") {
    if (req.method === "GET") {
      trackStudioHttpRequest(req, res, "job-list");
      return handleStudioJobRead(req, res, url);
    }
    if (req.method !== "POST") return studioMethodNotAllowed(req, res, "job-create-or-list", "GET, POST");
    trackStudioHttpRequest(req, res, "job-create");
    if (!checkOrigin(req, res)) {
      req.hfdErrorCategory = "cross_origin";
      req.hfdErrorStatus = 403;
      return;
    }
    return handleStudioJobCreate(req, res);
  }
  const jobIdMatch = url.pathname.match(/^\/api\/ai-studio\/jobs\/([0-9a-f-]{36})$/i);
  if (jobIdMatch) {
    if (req.method !== "GET") return studioMethodNotAllowed(req, res, "job-status", "GET");
    trackStudioHttpRequest(req, res, "job-status");
    return handleStudioJobRead(req, res, url);
  }
  const jobAction = url.pathname.match(/^\/api\/ai-studio\/jobs\/([0-9a-f-]{36})\/(cancel|retry)$/i);
  if (jobAction) {
    if (req.method !== "POST") return studioMethodNotAllowed(req, res, `job-${jobAction[2]}`, "POST");
    trackStudioHttpRequest(req, res, `job-${jobAction[2]}`);
    if (!checkOrigin(req, res)) {
      req.hfdErrorCategory = "cross_origin";
      req.hfdErrorStatus = 403;
      return;
    }
    if (jobAction[2] === "cancel") return handleStudioJobCancel(req, res, jobAction[1]);
    return handleStudioJobRetry(req, res, jobAction[1]);
  }
  if (req.method === "GET" && url.pathname === "/api/ai-studio/creations") return handleStudioList(req, res, url);
  const studioPresentationMatch = req.method === "GET"
    ? url.pathname.match(/^\/api\/ai-studio\/creations\/([^/]+)\/presentation\.pdf$/)
    : null;
  if (studioPresentationMatch) return handleStudioPresentation(req, res, decodeURIComponent(studioPresentationMatch[1]));
  const studioDownloadMatch = req.method === "GET"
    ? url.pathname.match(/^\/api\/ai-studio\/creations\/([^/]+)\/download$/)
    : null;
  if (studioDownloadMatch) return handleStudioDownload(req, res, decodeURIComponent(studioDownloadMatch[1]), url);
  const studioCreationMatch = url.pathname.match(/^\/api\/ai-studio\/creations\/([^/]+)$/);
  if (studioCreationMatch) {
    const creationId = decodeURIComponent(studioCreationMatch[1]);
    if (req.method === "GET") return handleStudioGet(req, res, creationId);
    if (req.method === "DELETE") return handleStudioDelete(req, res, creationId);
  }

  if (url.pathname.startsWith("/api/designer/")) {
    const handled = await hfdDesignerHandlers.handle(req, res, url);
    if (handled !== false || res.headersSent || res.writableEnded) return;
    return sendJson(res, 404, { error: "Designer API endpoint not found." });
  }

  // Hero banner advertisements (public read, admin write — independent of AI Studio)
  if (req.method === "GET" && url.pathname === "/api/hero-banners") {
    return heroBannerHandlers.handleHeroBannersGet(res);
  }
  if (req.method === "GET" && url.pathname === "/api/announcements") {
    return announcementHandlers.handlePublicGet(res);
  }
  if (url.pathname === "/api/admin/announcements") {
    return announcementHandlers.handleAdmin(req, res);
  }
  if (req.method === "POST" && url.pathname === "/api/admin/hero-banners/upload") {
    return heroBannerHandlers.handleAdminHeroBannerUpload(req, res);
  }
  if (req.method === "POST" && url.pathname === "/api/admin/hero-banners/reorder") {
    return heroBannerHandlers.handleAdminHeroBannerReorder(req, res);
  }
  if (url.pathname === "/api/admin/site-logo") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return sendJson(res, 405, { error: "Use POST to upload a site logo." });
    }
    return siteLogoHandlers.handleAdminUpload(req, res);
  }
  if (url.pathname === "/api/admin/hero-banners" || url.pathname.startsWith("/api/admin/hero-banners/")) {
    const bannerId = url.pathname === "/api/admin/hero-banners"
      ? null
      : decodeURIComponent(url.pathname.split("/").pop() || "");
    if (["GET", "POST", "PATCH", "DELETE"].includes(req.method)) {
      return heroBannerHandlers.handleAdminHeroBanners(req, res, bannerId, req.method);
    }
  }

  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." });
  let pathname; try { pathname = decodeURIComponent(url.pathname); } catch { return sendJson(res, 400, { error: "Invalid URL." }); }
  if (pathname === "/") pathname = "/index.html";
  if (pathname === "/ai" || pathname === "/ai/") {
    res.writeHead(302, { "Location": `/ai.html${url.search}` });
    return res.end();
  }
  if (pathname.startsWith("/server/") || pathname === "/server" || pathname.split("/").some(part => part === ".env" || part === ".git" || part === "node_modules")) return sendJson(res, 404, { error: "Not found." });
  const servingRoot = activeSiteLogoRootOverride || siteRoot;
  const filePath = path.resolve(servingRoot, `.${pathname}`);
  if (!filePath.startsWith(servingRoot + path.sep) && filePath !== path.join(servingRoot, "index.html")) return sendJson(res, 403, { error: "Forbidden." });
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) return sendJson(res, 404, { error: "Not found." });
    const cacheControl = pathname === "/images/logo.png"
      ? "no-store"
      : process.env.NODE_ENV === "production" ? "public, max-age=3600" : "no-store";
    res.writeHead(200, { "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream", "Content-Length": stat.size, "Cache-Control": cacheControl });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on("error", streamError => {
      logServer("error", `Could not read static file ${filePath}`, streamError);
      if (!res.headersSent) sendJson(res, 500, { error: "Could not read the requested file." });
      else res.destroy(streamError);
    });
    stream.pipe(res);
  });
}

function guardSingleResponse(res) {
  if (!res || typeof res.writeHead !== "function" || typeof res.end !== "function") return res;
  let finalized = false;
  const writeHead = res.writeHead.bind(res);
  const end = res.end.bind(res);
  res.writeHead = function singleWriteHead(...args) {
    if (finalized || res.headersSent || res.writableEnded) return res;
    finalized = true;
    return writeHead(...args);
  };
  res.end = function singleEnd(...args) {
    if (res.writableEnded) return res;
    if (!finalized && !res.headersSent) finalized = true;
    return end(...args);
  };
  return res;
}

// Every request goes through this boundary. A rejected promise or thrown error
// in an API route is logged and converted into a response instead of becoming
// an unhandled rejection that can terminate the process.
async function safeHandler(req, res, options) {
  res = guardSingleResponse(res);
  const prevSupabaseOverride = activeHeroSupabaseOverride;
  const prevAdminOverride = activeHeroRequireAdminOverride;
  const prevAnnouncementSupabaseOverride = activeAnnouncementSupabaseOverride;
  const prevAnnouncementAdminOverride = activeAnnouncementRequireAdminOverride;
  const prevMusicSupabaseOverride = activeMusicSupabaseOverride;
  const prevMusicAdminOverride = activeMusicRequireAdminOverride;
  const prevSiteLogoSupabaseOverride = activeSiteLogoSupabaseOverride;
  const prevSiteLogoAdminOverride = activeSiteLogoRequireAdminOverride;
  const prevSiteLogoRootOverride = activeSiteLogoRootOverride;
  if (options && options.heroSupabaseAdmin) activeHeroSupabaseOverride = options.heroSupabaseAdmin;
  if (options && options.heroRequireAdmin) activeHeroRequireAdminOverride = options.heroRequireAdmin;
  if (options && options.announcementSupabaseAdmin) activeAnnouncementSupabaseOverride = options.announcementSupabaseAdmin;
  if (options && options.announcementRequireAdmin) activeAnnouncementRequireAdminOverride = options.announcementRequireAdmin;
  if (options && options.musicSupabaseAdmin) activeMusicSupabaseOverride = options.musicSupabaseAdmin;
  if (options && options.musicRequireAdmin) activeMusicRequireAdminOverride = options.musicRequireAdmin;
  if (options && options.siteLogoSupabaseAdmin) activeSiteLogoSupabaseOverride = options.siteLogoSupabaseAdmin;
  if (options && options.siteLogoRequireAdmin) activeSiteLogoRequireAdminOverride = options.siteLogoRequireAdmin;
  if (options && options.siteLogoRoot) activeSiteLogoRootOverride = options.siteLogoRoot;
  try {
    await handler(req, res);
  } catch (error) {
    const status = Number(error && error.status) || 500;
    const method = req && typeof req.method === "string" ? req.method : "?";
    const requestUrl = req && typeof req.url === "string" ? req.url : "(invalid URL)";
    logServer(status >= 500 ? "error" : "warn", `Request failed: ${method} ${requestUrl}`, error);
    const message = status < 500 && error && error.message
      ? error.message
      : "The server could not complete this request.";
    if (!res.headersSent) sendJson(res, status, { error: message });
    else if (!res.writableEnded) res.end();
  } finally {
    activeHeroSupabaseOverride = prevSupabaseOverride;
    activeHeroRequireAdminOverride = prevAdminOverride;
    activeAnnouncementSupabaseOverride = prevAnnouncementSupabaseOverride;
    activeAnnouncementRequireAdminOverride = prevAnnouncementAdminOverride;
    activeMusicSupabaseOverride = prevMusicSupabaseOverride;
    activeMusicRequireAdminOverride = prevMusicAdminOverride;
    activeSiteLogoSupabaseOverride = prevSiteLogoSupabaseOverride;
    activeSiteLogoRequireAdminOverride = prevSiteLogoAdminOverride;
    activeSiteLogoRootOverride = prevSiteLogoRootOverride;
  }
}

function createServer(options = null) {
  const server = http.createServer((req, res) => safeHandler(req, res, options));
  server.on("clientError", (error, socket) => {
    logServer("warn", "Rejected malformed HTTP request", error);
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });
  return server;
}

module.exports = {
  createServer,
  handler,
  safeHandler,
  guardSingleResponse,
  logServer,
  runStudioJobWorker,
  verifyStudioParentCreation
};

// Direct `node server/app.js` runs use the same guarded launcher as `npm start`.
if (require.main === module) {
  require("./start").main()
    .then(code => { if (typeof code === "number") process.exitCode = code; })
    .catch(error => { logServer("fatal", "The HFD server could not start.", error); process.exitCode = 1; });
}


