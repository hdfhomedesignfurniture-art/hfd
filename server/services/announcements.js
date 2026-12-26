const crypto = require("node:crypto");

const MIGRATION_FILE = "supabase/migrations/202612230004_announcement_bar_explicit_record_sync.sql";
const DEFAULT_SETTINGS = Object.freeze({
  duration_seconds: 54,
  direction: "left",
  is_animated: true,
  pause_on_hover: true
});
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isMissingSchema(error) {
  return error?.code === "PGRST202"
    || error?.code === "PGRST205"
    || error?.code === "42P01"
    || /announcement_bar|admin_save_announcement_bar/i.test(String(error?.message || ""));
}

function migrationError(sendJson, res) {
  return sendJson(res, 503, {
    error: `Announcement Bar database is not initialized. Apply ${MIGRATION_FILE} in Supabase SQL Editor.`,
    migrationRequired: true,
    migrationFile: MIGRATION_FILE
  });
}

function validatePayload(body) {
  if (!Array.isArray(body?.announcements) || body.announcements.length > 100) {
    throw Object.assign(new Error("Provide between 0 and 100 announcement sentences."), { status: 400 });
  }
  const deletedIds = body.deletedAnnouncementIds ?? [];
  if (!Array.isArray(deletedIds) || deletedIds.length > 100) {
    throw Object.assign(new Error("Provide no more than 100 explicitly deleted announcement IDs."), { status: 400 });
  }
  const deletedAnnouncementIds = deletedIds.map(id => String(id).trim());
  if (deletedAnnouncementIds.some(id => !UUID_PATTERN.test(id))
      || new Set(deletedAnnouncementIds).size !== deletedAnnouncementIds.length) {
    throw Object.assign(new Error("Each deleted announcement must have a unique valid ID."), { status: 400 });
  }
  const seen = new Set();
  const announcements = body.announcements.map((entry, index) => {
    const id = String(entry?.id || crypto.randomUUID()).trim();
    if (!UUID_PATTERN.test(id) || seen.has(id)) {
      throw Object.assign(new Error("Each announcement must have a unique valid ID."), { status: 400 });
    }
    if (deletedAnnouncementIds.includes(id)) {
      throw Object.assign(new Error("An announcement cannot be both saved and deleted."), { status: 400 });
    }
    seen.add(id);
    if (typeof entry?.text !== "string" || entry.text.includes("\u0000")) {
      throw Object.assign(new Error("Announcement text must be plain text."), { status: 400 });
    }
    const text = entry.text.trim();
    if (text.length > 240) {
      throw Object.assign(new Error("Announcement sentences must be 240 characters or fewer."), { status: 400 });
    }
    const language = String(entry?.language || "en");
    if (!["en", "ar"].includes(language)) {
      throw Object.assign(new Error("Announcement language must be English or Arabic."), { status: 400 });
    }
    if (typeof entry?.is_active !== "boolean") {
      throw Object.assign(new Error("Each announcement must have an enabled or disabled status."), { status: 400 });
    }
    return { id, text, language, is_active: entry.is_active, display_order: index + 1 };
  });

  const sourceSettings = body?.settings || {};
  const duration = Number(sourceSettings.duration_seconds);
  if (!Number.isInteger(duration) || duration < 20 || duration > 120) {
    throw Object.assign(new Error("Scrolling speed must be between 20 and 120 seconds per loop."), { status: 400 });
  }
  const direction = String(sourceSettings.direction || "");
  if (!["left", "right"].includes(direction)) {
    throw Object.assign(new Error("Scroll direction must be left or right."), { status: 400 });
  }
  if (typeof sourceSettings.is_animated !== "boolean" || typeof sourceSettings.pause_on_hover !== "boolean") {
    throw Object.assign(new Error("Animation and hover settings must be enabled or disabled."), { status: 400 });
  }
  return {
    announcements,
    deletedAnnouncementIds,
    settings: {
      duration_seconds: duration,
      direction,
      is_animated: sourceSettings.is_animated,
      pause_on_hover: sourceSettings.pause_on_hover
    }
  };
}

function createAnnouncementHandlers(deps) {
  const { getSupabaseAdminClient, checkOrigin, readJson, sendJson, requireAdmin } = deps;

  async function readSettings(supabase) {
    const { data, error } = await supabase
      .from("announcement_bar_settings")
      .select("duration_seconds,direction,is_animated,pause_on_hover")
      .eq("id", true)
      .maybeSingle();
    if (error) throw error;
    return { ...DEFAULT_SETTINGS, ...(data || {}) };
  }

  async function handlePublicGet(res) {
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return sendJson(res, 200, { announcements: [], settings: DEFAULT_SETTINGS });
    }
    try {
      const [{ data, error }, settings] = await Promise.all([
        supabase
          .from("announcement_bar_items")
          .select("id,text,language,display_order,is_active")
          .eq("is_active", true)
          .order("display_order", { ascending: true })
          .order("created_at", { ascending: true }),
        readSettings(supabase)
      ]);
      if (error) throw error;
      return sendJson(res, 200, { announcements: data || [], settings });
    } catch (error) {
      if (isMissingSchema(error)) return migrationError(sendJson, res);
      console.error("Public announcements unavailable:", error.message);
      return sendJson(res, 500, { error: "Could not load storefront announcements." });
    }
  }

  async function handleAdmin(req, res) {
    if (!checkOrigin(req, res)) return;
    const supabase = getSupabaseAdminClient();
    if (!supabase) return sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
    const admin = await requireAdmin(req, supabase);
    if (admin.error) return sendJson(res, admin.error.status, { error: admin.error.message });

    try {
      if (req.method === "GET") {
        const [{ data, error }, settings] = await Promise.all([
          supabase
            .from("announcement_bar_items")
            .select("id,text,language,display_order,is_active")
            .order("display_order", { ascending: true })
            .order("created_at", { ascending: true }),
          readSettings(supabase)
        ]);
        if (error) throw error;
        return sendJson(res, 200, { announcements: data || [], settings });
      }

      if (req.method !== "PUT") {
        res.setHeader("Allow", "GET, PUT");
        return sendJson(res, 405, { error: "Use GET or PUT for Announcement Bar management." });
      }

      const body = await readJson(req, 64 * 1024);
      const { announcements, deletedAnnouncementIds, settings } = validatePayload(body);
      const { error } = await supabase.rpc("admin_save_announcement_bar", {
        p_announcements: announcements,
        p_deleted_ids: deletedAnnouncementIds,
        p_settings: settings,
        p_updated_by: admin.user.id
      });
      if (error) throw error;
      return sendJson(res, 200, { announcements, settings });
    } catch (error) {
      if (isMissingSchema(error)) return migrationError(sendJson, res);
      if (error.status) return sendJson(res, error.status, { error: error.message });
      console.error("Announcement Bar request failed:", error.message);
      return sendJson(res, 500, { error: error.message || "Could not save or load Announcement Bar settings." });
    }
  }

  return { handlePublicGet, handleAdmin };
}

module.exports = {
  createAnnouncementHandlers,
  validatePayload,
  DEFAULT_SETTINGS,
  MIGRATION_FILE
};
