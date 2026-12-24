"use strict";

const HERO_MEDIA_BUCKET = "hfd-product-media";
const HERO_MIGRATION_FILE = "supabase/migrations/202612110001_hero_banners.sql";
const HERO_OPTIONAL_METADATA_COLUMNS = [
  "desktop_image_width",
  "desktop_image_height",
  "desktop_image_size_bytes",
  "mobile_image_width",
  "mobile_image_height",
  "mobile_image_size_bytes"
];
const HERO_PUBLIC_COLUMNS = [
  "id",
  "title",
  "eyebrow",
  "description",
  "button_label",
  "destination_url",
  "desktop_image_url",
  "mobile_image_url",
  "alt_text",
  "sort_order",
  "starts_at",
  "ends_at",
  "is_active"
].join(",");

// Derived directly from the storefront .hero-panel CSS container:
// - Desktop: max container inner width 1184px (1240px - 2*28px padding), min-height 540px (~2.19:1).
//   2x Retina target: 2368 x 1080 px.
// - Mobile (<= 720px media query): ~390px viewport width, min-height 480px (~3:4 portrait).
//   2x Retina target: 780 x 960 px.
// - Storage bucket hfd-product-media: 10 MB max, JPG / JPEG / PNG / WebP.
const HERO_IMAGE_SPECS = Object.freeze({
  desktop: Object.freeze({
    label: "Desktop Hero Banner",
    containerWidth: 1184,
    containerHeight: 540,
    recommendedWidth: 2368,
    recommendedHeight: 1080,
    minWidth: 1184,
    minHeight: 540,
    aspectRatio: "2.19:1 (~22:10)",
    aspectRatioRange: [1.5, 2.8],
    recommendedResolution: "72–150 PPI (2× Retina for 1184 × 540 px hero container)",
    maxFileSizeMB: 10,
    maxFileSizeBytes: 10 * 1024 * 1024,
    recommendedMaxSizeMB: 2,
    formats: ["JPG", "JPEG", "PNG", "WebP"]
  }),
  mobile: Object.freeze({
    label: "Mobile Hero Banner (Optional)",
    containerWidth: 390,
    containerHeight: 480,
    recommendedWidth: 780,
    recommendedHeight: 960,
    minWidth: 390,
    minHeight: 480,
    aspectRatio: "3:4 (0.81:1 portrait)",
    aspectRatioRange: [0.55, 1.15],
    recommendedResolution: "72–150 PPI (2× Retina for 390 × 480 px mobile hero)",
    maxFileSizeMB: 10,
    maxFileSizeBytes: 10 * 1024 * 1024,
    recommendedMaxSizeMB: 1.5,
    formats: ["JPG", "JPEG", "PNG", "WebP"]
  })
});

function heroBannerError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isMissingHeroTable(error) {
  return Boolean(error) && (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /could not find the table|relation .+ does not exist/i.test(error.message || "")
  );
}

function isDuplicatePositionError(error) {
  return Boolean(error) && (
    error.code === "23505" ||
    /hero_banners_active_position_key|duplicate key value/i.test(error.message || "")
  );
}

function bannerUrl(value, label, required = false) {
  const text = String(value ?? "").trim();
  if (!text) {
    if (required) throw heroBannerError(`${label} is required.`, 400);
    return null;
  }
  if (!/^(https?:\/\/|\/|images\/)/i.test(text) || /^javascript:/i.test(text)) {
    throw heroBannerError(`${label} must start with https://, /, or images/.`, 400);
  }
  return text.slice(0, 2000);
}

function bannerDate(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw heroBannerError(`${label} must be a valid date.`, 400);
  return date.toISOString();
}

function bannerPositiveInt(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    throw heroBannerError(`${label} must be a positive whole number.`, 400);
  }
  return parsed;
}

function bannerPosition(value, fallback = 1) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback >= 1 ? Math.trunc(fallback) : 1;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 99999) {
    throw heroBannerError("Display Order / Banner Position must be a whole number starting at 1.", 400);
  }
  return parsed;
}

function bannerPayload(body, existing) {
  const title = String(body.title === undefined ? existing?.title : body.title || "").trim().slice(0, 160);
  if (!title) throw heroBannerError("Add a banner name / title for the hero banner.", 400);

  const desktopImage = bannerUrl(
    body.desktop_image_url === undefined ? existing?.desktop_image_url : body.desktop_image_url,
    "Desktop image",
    true
  );
  const mobileImage = bannerUrl(
    body.mobile_image_url === undefined ? existing?.mobile_image_url : body.mobile_image_url,
    "Mobile image",
    false
  );
  const startsAt = bannerDate(body.starts_at === undefined ? existing?.starts_at : body.starts_at, "Start date");
  const endsAt = bannerDate(body.ends_at === undefined ? existing?.ends_at : body.ends_at, "End date");
  if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
    throw heroBannerError("The end date must be after the start date.", 400);
  }

  const desktopChanged = Boolean(existing && desktopImage !== existing.desktop_image_url);
  const mobileChanged = Boolean(existing && mobileImage !== existing.mobile_image_url);

  const existingSort = existing?.sort_order >= 1 ? Number(existing.sort_order) : 1;
  const sortOrder = bannerPosition(body.sort_order, existing ? existingSort : 1);

  return {
    title,
    eyebrow: String(body.eyebrow ?? existing?.eyebrow ?? "").trim().slice(0, 80) || null,
    description: String(body.description ?? existing?.description ?? "").trim().slice(0, 600) || null,
    button_label: String(body.button_label ?? existing?.button_label ?? "").trim().slice(0, 60) || null,
    destination_url: bannerUrl(
      body.destination_url === undefined ? existing?.destination_url : body.destination_url,
      "Destination URL",
      false
    ),
    desktop_image_url: desktopImage,
    desktop_image_width: bannerPositiveInt(
      body.desktop_image_width !== undefined ? body.desktop_image_width : (desktopChanged ? null : existing?.desktop_image_width),
      "Desktop image width"
    ),
    desktop_image_height: bannerPositiveInt(
      body.desktop_image_height !== undefined ? body.desktop_image_height : (desktopChanged ? null : existing?.desktop_image_height),
      "Desktop image height"
    ),
    desktop_image_size_bytes: bannerPositiveInt(
      body.desktop_image_size_bytes !== undefined ? body.desktop_image_size_bytes : (desktopChanged ? null : existing?.desktop_image_size_bytes),
      "Desktop image file size"
    ),
    mobile_image_url: mobileImage,
    mobile_image_width: mobileImage
      ? bannerPositiveInt(
          body.mobile_image_width !== undefined ? body.mobile_image_width : (mobileChanged ? null : existing?.mobile_image_width),
          "Mobile image width"
        )
      : null,
    mobile_image_height: mobileImage
      ? bannerPositiveInt(
          body.mobile_image_height !== undefined ? body.mobile_image_height : (mobileChanged ? null : existing?.mobile_image_height),
          "Mobile image height"
        )
      : null,
    mobile_image_size_bytes: mobileImage
      ? bannerPositiveInt(
          body.mobile_image_size_bytes !== undefined ? body.mobile_image_size_bytes : (mobileChanged ? null : existing?.mobile_image_size_bytes),
          "Mobile image file size"
        )
      : null,
    alt_text: String(body.alt_text ?? existing?.alt_text ?? "").trim().slice(0, 180) || null,
    is_active: body.is_active === undefined
      ? (existing ? existing.is_active !== false : true)
      : (body.is_active === true || body.is_active === "true"),
    sort_order: sortOrder,
    starts_at: startsAt,
    ends_at: endsAt,
    updated_at: new Date().toISOString()
  };
}

function bannerIsVisible(banner, now = Date.now()) {
  if (!banner || banner.is_active === false) return false;
  const starts = banner.starts_at ? new Date(banner.starts_at).getTime() : 0;
  const ends = banner.ends_at ? new Date(banner.ends_at).getTime() : Number.MAX_SAFE_INTEGER;
  return (Number.isNaN(starts) || starts <= now) && (Number.isNaN(ends) || ends >= now);
}

function findActivePositionConflict(banners, sortOrder, excludeId = null) {
  const target = Number(sortOrder);
  if (!Number.isFinite(target)) return null;
  return (banners || []).find(item => (
    item &&
    item.is_active !== false &&
    String(item.id) !== String(excludeId || "") &&
    Number(item.sort_order) === target
  )) || null;
}

function nextAvailablePosition(banners) {
  const maxPos = (banners || []).reduce((max, item) => {
    const pos = Number(item?.sort_order || 0);
    return Number.isFinite(pos) && pos > max ? pos : max;
  }, 0);
  return maxPos + 1;
}

function readImageDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return { width: null, height: null };

  // PNG: signature + IHDR chunk (width at 16..20, height at 20..24)
  if (buffer.length >= 24 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20)
    };
  }

  // WebP: RIFF....WEBP
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X" && buffer.length >= 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3)
      };
    }
    if (chunk === "VP8 " && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff
      };
    }
    if (chunk === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1
      };
    }
  }

  // JPEG: scan SOF markers (0xC0..0xCF except DHT/DAC/RST)
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) break;
      const marker = buffer[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > buffer.length) break;
      const length = buffer.readUInt16BE(offset);
      if (length < 2 || offset + length > buffer.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= buffer.length) {
          return {
            height: buffer.readUInt16BE(offset + 3),
            width: buffer.readUInt16BE(offset + 5)
          };
        }
      }
      offset += length;
    }
  }

  return { width: null, height: null };
}

function sanitizeUploadFilename(name, mimeType) {
  const base = String(name || "hero-banner").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "") || "hero-banner";
  if (/\.(jpe?g|png|webp)$/i.test(base)) return base;
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  return `${base}.${ext}`;
}

function migrationMissingResponse(sendJson, res, status = 503) {
  return sendJson(res, status, {
    error: `Hero banner database table is not initialized yet. Apply ${HERO_MIGRATION_FILE} in Supabase SQL Editor and try again.`,
    migrationRequired: true,
    migrationFile: HERO_MIGRATION_FILE
  });
}

function createHeroBannerHandlers(deps) {
  const {
    getSupabaseAdminClient,
    checkOrigin,
    readBody,
    readJson,
    parseMultipart,
    detectImage,
    sendJson,
    requireAdmin,
    isMissingColumnError,
    withoutOptionalColumns
  } = deps;

  async function ensureNoActiveConflict(supabaseAdmin, sortOrder, isActive, excludeId = null) {
    if (!isActive) return;
    const { data, error } = await supabaseAdmin
      .from("hero_banners")
      .select("id,title,sort_order,is_active")
      .eq("is_active", true);
    if (error) throw error;
    const conflict = findActivePositionConflict(data || [], sortOrder, excludeId);
    if (conflict) {
      throw heroBannerError(
        `Display position ${sortOrder} is already used by active banner “${conflict.title}”. Choose a different position or disable/reposition the existing banner first.`,
        409
      );
    }
  }

  async function writeBannerWithSchemaFallback(supabaseAdmin, mode, payload, id = null) {
    const execute = async row => {
      if (mode === "insert") return supabaseAdmin.from("hero_banners").insert(row).select("*").single();
      return supabaseAdmin.from("hero_banners").update(row).eq("id", id).select("*").single();
    };
    let result = await execute(payload);
    if (result.error && isMissingColumnError(result.error)) {
      result = await execute(withoutOptionalColumns(payload, HERO_OPTIONAL_METADATA_COLUMNS));
    }
    return result;
  }

  async function handleHeroBannersGet(res) {
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) return sendJson(res, 200, { banners: [], available: false, specs: HERO_IMAGE_SPECS });
    try {
      const { data, error } = await supabaseAdmin
        .from("hero_banners")
        .select(HERO_PUBLIC_COLUMNS)
        .eq("is_active", true)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true });
      if (error) {
        if (isMissingHeroTable(error)) return sendJson(res, 200, { banners: [], available: false, specs: HERO_IMAGE_SPECS });
        throw error;
      }
      const banners = (data || [])
        .filter(banner => bannerIsVisible(banner))
        .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
      return sendJson(res, 200, { banners, available: true, specs: HERO_IMAGE_SPECS });
    } catch (error) {
      console.warn("Hero banners unavailable:", error.message);
      return sendJson(res, 200, { banners: [], available: false, specs: HERO_IMAGE_SPECS });
    }
  }

  async function handleAdminHeroBannerUpload(req, res) {
    if (!checkOrigin(req, res)) return;
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const admin = await requireAdmin(req, supabaseAdmin);
    if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });

    const contentType = req.headers["content-type"] || "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return sendJson(res, 415, { error: "Send the banner image as a multipart form upload." });
    }
    try {
      const body = await readBody(
        req,
        11 * 1024 * 1024,
        "Banner image exceeds the 10 MB maximum file size."
      );
      const { files } = parseMultipart(body, contentType);
      const file = files.image || files.file;
      if (!file || !file.buffer || !file.buffer.length) {
        return sendJson(res, 400, { error: "Choose an image file before uploading." });
      }
      if (file.buffer.length > HERO_IMAGE_SPECS.desktop.maxFileSizeBytes) {
        return sendJson(res, 413, { error: "Banner image exceeds the 10 MB maximum file size." });
      }
      const detectedMime = detectImage(file.buffer);
      if (!["image/jpeg", "image/png", "image/webp"].includes(detectedMime || "")) {
        return sendJson(res, 415, { error: "Unsupported image format. Upload JPG, JPEG, PNG, or WebP." });
      }

      const dimensions = readImageDimensions(file.buffer);
      const safeName = sanitizeUploadFilename(file.originalname, detectedMime);
      const objectPath = `hero/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;
      const upload = await supabaseAdmin.storage
        .from(HERO_MEDIA_BUCKET)
        .upload(objectPath, file.buffer, { upsert: false, contentType: detectedMime });
      if (upload.error) throw upload.error;

      const publicUrl = supabaseAdmin.storage.from(HERO_MEDIA_BUCKET).getPublicUrl(objectPath)?.data?.publicUrl;
      if (!publicUrl) throw heroBannerError("Could not resolve public URL for the uploaded banner image.", 500);

      return sendJson(res, 201, {
        url: publicUrl,
        path: objectPath,
        mimeType: detectedMime,
        sizeBytes: file.buffer.length,
        width: dimensions.width,
        height: dimensions.height
      });
    } catch (error) {
      console.error("Hero banner upload failed:", error.message);
      return sendJson(res, error.status || 500, { error: error.message || "Could not upload the hero banner image." });
    }
  }

  async function handleAdminHeroBannerReorder(req, res) {
    if (!checkOrigin(req, res)) return;
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const admin = await requireAdmin(req, supabaseAdmin);
    if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });

    try {
      const body = await readJson(req, 64 * 1024);
      const { data: current, error: listError } = await supabaseAdmin
        .from("hero_banners")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true });
      if (listError) {
        if (isMissingHeroTable(listError)) return migrationMissingResponse(sendJson, res, 503);
        throw listError;
      }

      const existingMap = new Map((current || []).map(row => [String(row.id), row]));
      let updates = [];
      if (Array.isArray(body.positions) && body.positions.length) {
        updates = body.positions.map(entry => ({
          id: String(entry?.id || "").trim(),
          sort_order: bannerPosition(entry?.sort_order)
        }));
      } else if (Array.isArray(body.order) && body.order.length) {
        updates = body.order.map((bannerId, index) => ({
          id: String(bannerId || "").trim(),
          sort_order: index + 1
        }));
      } else {
        return sendJson(res, 400, { error: "Provide an ordered list of banner IDs or positions." });
      }

      const seenIds = new Set();
      for (const item of updates) {
        if (!item.id || !existingMap.has(item.id)) {
          return sendJson(res, 400, { error: "Reorder request includes an unknown banner ID." });
        }
        if (seenIds.has(item.id)) {
          return sendJson(res, 400, { error: "Duplicate banner ID in reorder request." });
        }
        seenIds.add(item.id);
      }

      // Check active duplicate positions across the resulting full list.
      const projected = (current || []).map(row => {
        const override = updates.find(item => item.id === String(row.id));
        return override ? { ...row, sort_order: override.sort_order } : row;
      });
      const activePositions = new Map();
      for (const row of projected) {
        if (row.is_active === false) continue;
        const pos = Number(row.sort_order);
        if (activePositions.has(pos)) {
          return sendJson(res, 409, {
            error: `Duplicate active display position ${pos} between “${activePositions.get(pos).title}” and “${row.title}”.`
          });
        }
        activePositions.set(pos, row);
      }

      const now = new Date().toISOString();
      // Phase 1: move targeted banners to high temporary positions so active unique index never collides during swaps.
      for (let i = 0; i < updates.length; i += 1) {
        const tempPos = 1000000 + i;
        const { error } = await supabaseAdmin
          .from("hero_banners")
          .update({ sort_order: tempPos, updated_at: now })
          .eq("id", updates[i].id);
        if (error) throw error;
      }
      // Phase 2: apply final positions.
      for (const item of updates) {
        const { error } = await supabaseAdmin
          .from("hero_banners")
          .update({ sort_order: item.sort_order, updated_at: now })
          .eq("id", item.id);
        if (error) throw error;
      }

      const { data: refreshed, error: refreshError } = await supabaseAdmin
        .from("hero_banners")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true });
      if (refreshError) throw refreshError;
      return sendJson(res, 200, { banners: refreshed || [] });
    } catch (error) {
      if (isMissingHeroTable(error)) return migrationMissingResponse(sendJson, res, 503);
      if (isDuplicatePositionError(error)) {
        return sendJson(res, 409, { error: "Active banners cannot share the same display position." });
      }
      console.error("Hero banner reorder failed:", error.message);
      return sendJson(res, error.status || 500, { error: error.message || "Could not reorder hero banners." });
    }
  }

  async function handleAdminHeroBanners(req, res, id, method) {
    if (!checkOrigin(req, res)) return;
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const admin = await requireAdmin(req, supabaseAdmin);
    if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });

    try {
      if (method === "GET") {
        const { data, error } = await supabaseAdmin
          .from("hero_banners")
          .select("*")
          .order("sort_order", { ascending: true })
          .order("created_at", { ascending: true });
        if (error) {
          if (isMissingHeroTable(error)) {
            return sendJson(res, 200, {
              banners: [],
              available: false,
              migrationRequired: true,
              migrationFile: HERO_MIGRATION_FILE,
              message: `Hero banner database table has not been created yet. Apply ${HERO_MIGRATION_FILE} in Supabase SQL Editor.`,
              specs: HERO_IMAGE_SPECS
            });
          }
          throw error;
        }
        return sendJson(res, 200, {
          banners: data || [],
          available: true,
          migrationRequired: false,
          specs: HERO_IMAGE_SPECS
        });
      }

      if (method === "POST") {
        if (id) return sendJson(res, 400, { error: "Do not include an ID when creating a hero banner." });
        const body = await readJson(req, 128 * 1024);
        const payload = bannerPayload(body, null);
        try {
          await ensureNoActiveConflict(supabaseAdmin, payload.sort_order, payload.is_active, null);
        } catch (conflictError) {
          if (isMissingHeroTable(conflictError)) return migrationMissingResponse(sendJson, res, 503);
          throw conflictError;
        }
        payload.created_by = admin.user.id;
        payload.created_at = payload.updated_at;
        const { data, error } = await writeBannerWithSchemaFallback(supabaseAdmin, "insert", payload);
        if (error) {
          if (isMissingHeroTable(error)) return migrationMissingResponse(sendJson, res, 503);
          if (isDuplicatePositionError(error)) {
            return sendJson(res, 409, {
              error: `Display position ${payload.sort_order} is already used by another active banner.`
            });
          }
          throw error;
        }
        return sendJson(res, 201, { banner: data });
      }

      if (method === "PATCH") {
        if (!id) return sendJson(res, 400, { error: "A hero banner ID is required." });
        const { data: existing, error: findError } = await supabaseAdmin
          .from("hero_banners")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (findError) {
          if (isMissingHeroTable(findError)) return migrationMissingResponse(sendJson, res, 503);
          throw findError;
        }
        if (!existing) return sendJson(res, 404, { error: "Hero banner not found." });

        const body = await readJson(req, 128 * 1024);
        const payload = bannerPayload(body, existing);
        await ensureNoActiveConflict(supabaseAdmin, payload.sort_order, payload.is_active, id);

        const { data, error } = await writeBannerWithSchemaFallback(supabaseAdmin, "update", payload, id);
        if (error) {
          if (isMissingHeroTable(error)) return migrationMissingResponse(sendJson, res, 503);
          if (isDuplicatePositionError(error)) {
            return sendJson(res, 409, {
              error: `Display position ${payload.sort_order} is already used by another active banner.`
            });
          }
          throw error;
        }
        return sendJson(res, 200, { banner: data });
      }

      if (method === "DELETE") {
        if (!id) return sendJson(res, 400, { error: "A hero banner ID is required." });
        const { data: existing, error: findError } = await supabaseAdmin
          .from("hero_banners")
          .select("id")
          .eq("id", id)
          .maybeSingle();
        if (findError) {
          if (isMissingHeroTable(findError)) return migrationMissingResponse(sendJson, res, 503);
          throw findError;
        }
        if (!existing) return sendJson(res, 404, { error: "Hero banner not found." });

        const { error } = await supabaseAdmin.from("hero_banners").delete().eq("id", id);
        if (error) throw error;
        return sendJson(res, 200, { ok: true, id });
      }

      return sendJson(res, 405, { error: "Method not allowed." });
    } catch (error) {
      if (isMissingHeroTable(error)) return migrationMissingResponse(sendJson, res, 503);
      console.error("Hero banner request failed:", error.message);
      return sendJson(res, error.status || 500, { error: error.message || "Could not complete the hero banner request." });
    }
  }

  return {
    handleHeroBannersGet,
    handleAdminHeroBannerUpload,
    handleAdminHeroBannerReorder,
    handleAdminHeroBanners
  };
}

module.exports = {
  HERO_MEDIA_BUCKET,
  HERO_MIGRATION_FILE,
  HERO_IMAGE_SPECS,
  HERO_OPTIONAL_METADATA_COLUMNS,
  heroBannerError,
  isMissingHeroTable,
  isDuplicatePositionError,
  bannerUrl,
  bannerDate,
  bannerPosition,
  bannerPayload,
  bannerIsVisible,
  findActivePositionConflict,
  nextAvailablePosition,
  readImageDimensions,
  createHeroBannerHandlers
};
