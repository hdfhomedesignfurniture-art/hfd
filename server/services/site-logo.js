"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_SITE_LOGO_BYTES = 5 * 1024 * 1024;

function createSiteLogoHandlers({
  getSupabaseAdminClient,
  getSiteRoot,
  requireAdmin,
  readBody,
  parseMultipart,
  detectImage,
  sendJson
}) {
  async function handleAdminUpload(req, res) {
    const supabase = getSupabaseAdminClient();
    if (!supabase) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const admin = await requireAdmin(req, supabase);
    if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });

    const contentType = String(req.headers["content-type"] || "");
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return sendJson(res, 415, { error: "Send the site logo as a PNG image upload." });
    }
    const body = await readBody(req, MAX_SITE_LOGO_BYTES + 64 * 1024, "The logo upload is too large. Use a PNG up to 5 MB.");
    const { files } = parseMultipart(body, contentType);
    const file = files.image;
    if (!file?.buffer?.length) return sendJson(res, 400, { error: "Choose a PNG logo file before uploading." });
    if (file.buffer.length > MAX_SITE_LOGO_BYTES) {
      return sendJson(res, 413, { error: "The logo must be 5 MB or smaller." });
    }
    if (file.mimetype !== "image/png" || detectImage(file.buffer) !== "image/png") {
      return sendJson(res, 415, { error: "The site logo must be a valid PNG image." });
    }

    const imagesDir = path.join(getSiteRoot(), "images");
    const logoPath = path.join(imagesDir, "logo.png");
    const temporaryPath = path.join(imagesDir, `.logo-${crypto.randomUUID()}.tmp`);
    await fs.promises.mkdir(imagesDir, { recursive: true });
    try {
      await fs.promises.writeFile(temporaryPath, file.buffer, { flag: "wx" });
      await fs.promises.rename(temporaryPath, logoPath);
    } catch (error) {
      await fs.promises.unlink(temporaryPath).catch(cleanupError => {
        if (cleanupError.code !== "ENOENT") console.warn("Could not remove temporary site logo:", cleanupError.message);
      });
      throw error;
    }

    return sendJson(res, 200, { ok: true, url: `/images/logo.png?v=${Date.now()}` });
  }

  return { handleAdminUpload };
}

module.exports = { createSiteLogoHandlers, MAX_SITE_LOGO_BYTES };
