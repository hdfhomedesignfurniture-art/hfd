"use strict";

const crypto = require("node:crypto");

const MUSIC_MIGRATION_FILE = "supabase/migrations/202612170002_music_management.sql";
const MUSIC_BUCKET = "hfd-music";
const MUSIC_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const SIGNED_URL_SECONDS = 60 * 60;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DISALLOWED_AUDIO_HOSTS = new Set([
  "youtu.be",
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "spotify.com",
  "www.spotify.com",
  "open.spotify.com",
  "soundcloud.com",
  "www.soundcloud.com",
  "m.soundcloud.com"
]);

function musicError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isMissingMusicSchema(error) {
  return Boolean(error) && (
    error.code === "PGRST205" ||
    error.code === "PGRST204" ||
    error.code === "42P01" ||
    error.code === "42703" ||
    /could not find the (?:table|column)|relation .+ does not exist|column .+ does not exist/i.test(error.message || "")
  );
}

function isMissingMusicBucket(error) {
  return Boolean(error) && (
    String(error.statusCode || error.status || "") === "404" ||
    /bucket not found|bucket does not exist/i.test(error.message || "")
  );
}

function isStorageAudio(value) {
  return /^storage:\/\/music\/(?:[0-9a-f]{64}|[0-9a-f-]{36})\.(mp3|wav|ogg)$/i.test(String(value || ""));
}

function storageObjectPath(value, savedPath = "") {
  if (/^music\/(?:[0-9a-f]{64}|[0-9a-f-]{36})\.(mp3|wav|ogg)$/i.test(String(savedPath || ""))) {
    return String(savedPath);
  }
  return isStorageAudio(value) ? String(value).slice("storage://".length) : null;
}

function validateAudioUrl(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 2000) {
    return { ok: false, error: "Enter a direct MP3, WAV, or OGG URL no longer than 2,000 characters." };
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "Enter a complete direct HTTPS URL to an MP3, WAV, or OGG audio file." };
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    return { ok: false, error: "Audio links must use HTTPS and cannot contain embedded credentials." };
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (DISALLOWED_AUDIO_HOSTS.has(hostname) || hostname.endsWith(".youtube.com") || hostname.endsWith(".spotify.com") || hostname.endsWith(".soundcloud.com")) {
    return { ok: false, error: "YouTube, Spotify, and SoundCloud pages are not direct audio files." };
  }
  if (!/\.(mp3|wav|ogg|oga)$/i.test(url.pathname)) {
    return { ok: false, error: "The URL must point directly to an MP3, WAV, or OGG file; webpage URLs are unsupported." };
  }
  return { ok: true, value: url.href };
}

function titleFromAudioUrl(value) {
  try {
    const url = new URL(value);
    const name = decodeURIComponent(url.pathname.split("/").pop() || "")
      .replace(/\.(mp3|wav|ogg|oga)$/i, "")
      .replace(/[-_]+/g, " ")
      .trim();
    return (name || "HFD Ambient").slice(0, 160);
  } catch {
    return "HFD Ambient";
  }
}

function detectAudio(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer.toString("ascii", 0, 3) === "ID3") return "audio/mpeg";
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return "audio/mpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (buffer.length >= 4 && buffer.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  return null;
}

function validateAudioUpload(file) {
  if (!file?.buffer?.length) throw musicError("Choose an audio file to upload.");
  if (file.buffer.length > MUSIC_MAX_UPLOAD_BYTES) {
    throw musicError("Audio files must be 25 MB or smaller.", 413);
  }
  const extension = String(file.originalname || "").toLowerCase().match(/\.(mp3|wav|ogg|oga)$/)?.[1];
  if (!extension) throw musicError("Unsupported file. Choose an MP3, WAV, or OGG audio file.", 415);
  const mimeType = detectAudio(file.buffer);
  if (!mimeType) throw musicError("The selected file is not valid MP3, WAV, or OGG audio content.", 415);
  const expectedMime = extension === "mp3" ? "audio/mpeg" : extension === "wav" ? "audio/wav" : "audio/ogg";
  if (mimeType !== expectedMime) {
    throw musicError("The file extension does not match its audio content.", 415);
  }
  return { mimeType, extension: extension === "oga" ? "ogg" : extension };
}

function safeFilename(value, extension) {
  const base = String(value || "")
    .replace(/[\\/]/g, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .slice(0, 150);
  return `${base || "music"}.${extension}`;
}

function validUuid(value) {
  return UUID_PATTERN.test(String(value || ""));
}

function migrationRequired(sendJson, res) {
  return sendJson(res, 503, {
    error: `Music management requires ${MUSIC_MIGRATION_FILE} and supabase/migrations/202612170003_music_url_queue.sql.`,
    migrationRequired: true,
    migrationFile: MUSIC_MIGRATION_FILE
  });
}

function publicTrack(track, index) {
  const audioUrl = isStorageAudio(track.audio_url)
    ? `/api/music/tracks/${encodeURIComponent(track.id)}/audio`
    : validateAudioUrl(track.audio_url).value;
  if (!audioUrl) return null;
  return {
    id: track.id,
    title: track.title || track.original_filename || titleFromAudioUrl(track.audio_url),
    artist: track.artist || "HFD",
    audio_url: audioUrl,
    cover_image_url: null,
    display_order: index
  };
}

function createMusicHandlers({
  getSupabaseAdminClient,
  requireAdmin,
  checkOrigin,
  readBody,
  readJson,
  parseMultipart,
  sendJson
}) {
  async function getAdminContext(req, res, { mutate = false } = {}) {
    if (mutate && !checkOrigin(req, res)) return null;
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      sendJson(res, 503, { error: "Server Supabase credentials are not configured." });
      return null;
    }
    const admin = await requireAdmin(req, supabaseAdmin);
    if (admin.error) {
      sendJson(res, admin.error.status, { error: admin.error.message });
      return null;
    }
    return { supabaseAdmin, admin };
  }

  async function handlePublicList(res) {
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      return sendJson(res, 200, {
        available: true,
        settings: {
          is_enabled: false,
          default_playlist_id: "hfd-music-queue",
          default_volume: 0.25,
          show_player: true,
          welcome_prompt_enabled: true,
          auto_progression: true,
          shuffle_mode: false,
          repeat_playlist: false,
          repeat_single: false,
          is_published: true
        },
        playlists: []
      });
    }
    try {
      const { data, error } = await supabaseAdmin.from("music_tracks")
        .select("id,title,artist,audio_url,storage_path,original_filename,is_active,is_published,created_at")
        .eq("is_active", true).eq("is_published", true)
        .order("created_at", { ascending: true }).order("id", { ascending: true });
      if (error) {
        if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
        throw error;
      }
      const tracks = (data || []).map(publicTrack).filter(Boolean);
      const queue = tracks.map((track, index) => ({ ...track, display_order: index }));
      return sendJson(res, 200, {
        available: true,
        settings: {
          is_enabled: queue.length > 0,
          default_playlist_id: "hfd-music-queue",
          default_volume: 0.25,
          show_player: true,
          welcome_prompt_enabled: true,
          auto_progression: true,
          shuffle_mode: false,
          repeat_playlist: false,
          repeat_single: false,
          is_published: true
        },
        playlists: queue.length ? [{
          id: "hfd-music-queue",
          name: "HFD Music",
          sort_order: 0,
          tracks: queue
        }] : []
      });
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The published music queue could not be loaded."
      });
    }
  }

  async function handlePublicTrackAudio(res, trackId) {
    if (!validUuid(trackId)) return sendJson(res, 404, { error: "Track not found." });
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) return sendJson(res, 503, { error: "Music service is not configured." });
    try {
      const { data: track, error } = await supabaseAdmin.from("music_tracks")
        .select("id,audio_url,is_active,is_published")
        .eq("id", trackId).eq("is_active", true).eq("is_published", true).maybeSingle();
      if (error) {
        if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
        throw error;
      }
      const objectPath = storageObjectPath(track?.audio_url);
      if (!objectPath) return sendJson(res, 404, { error: "Track not found." });
      const { data, error: storageError } = await supabaseAdmin.storage.from(MUSIC_BUCKET)
        .createSignedUrl(objectPath, SIGNED_URL_SECONDS);
      if (storageError) throw storageError;
      if (!data?.signedUrl) throw musicError("Could not create a temporary audio link.", 503);
      res.writeHead(302, {
        Location: data.signedUrl,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      });
      return res.end();
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The requested music track could not be opened."
      });
    }
  }

  async function handleAdminGet(req, res) {
    const context = await getAdminContext(req, res);
    if (!context) return;
    try {
      const { data, error } = await context.supabaseAdmin.from("music_tracks")
        .select("id,audio_url,storage_path,original_filename,is_active,created_at")
        .order("created_at", { ascending: true }).order("id", { ascending: true });
      if (error) throw error;
      return sendJson(res, 200, {
        available: true,
        tracks: (data || []).map(track => ({
          id: track.id,
          audio_url: track.audio_url,
          source_type: storageObjectPath(track.audio_url, track.storage_path) ? "upload" : "url",
          filename: track.original_filename || null,
          storage_path: track.storage_path || null,
          is_active: track.is_active,
          created_at: track.created_at
        }))
      });
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "Music management data could not be loaded."
      });
    }
  }

  async function handleAdd(req, res) {
    const context = await getAdminContext(req, res, { mutate: true });
    if (!context) return;
    try {
      const body = await readJson(req);
      const audio = validateAudioUrl(body.audio_url);
      if (!audio.ok) throw musicError(audio.error, 422);
      const { data: duplicate, error: duplicateError } = await context.supabaseAdmin.from("music_tracks")
        .select("id").eq("audio_url", audio.value).maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) throw musicError("This music URL is already in the list.", 409);
      const values = {
        audio_url: audio.value,
        storage_path: null,
        original_filename: null,
        is_active: true,
        is_published: true,
        created_by: context.admin.user.id
      };
      const { data, error } = await context.supabaseAdmin.from("music_tracks")
        .insert(values).select("id,audio_url,is_active,created_at").single();
      if (error) throw error;
      return sendJson(res, 201, { track: data });
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The music URL could not be saved."
      });
    }
  }

  async function handleUpload(req, res) {
    const context = await getAdminContext(req, res, { mutate: true });
    if (!context) return;
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("multipart/form-data")) {
      return sendJson(res, 415, { error: "Select an audio file and upload it as multipart form data." });
    }

    let uploadedPath = "";
    let storageUploaded = false;
    try {
      const body = await readBody(req, MUSIC_MAX_UPLOAD_BYTES + 1024 * 1024, "Audio files must be 25 MB or smaller.");
      const { files } = parseMultipart(body, req.headers["content-type"]);
      const file = files.audio;
      const { mimeType, extension } = validateAudioUpload(file);
      const hash = crypto.createHash("sha256").update(file.buffer).digest("hex");
      uploadedPath = `music/${hash}.${extension}`;
      const audioUrl = `storage://${uploadedPath}`;

      const { data: duplicate, error: duplicateError } = await context.supabaseAdmin.from("music_tracks")
        .select("id").eq("audio_url", audioUrl).maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) throw musicError("This audio file is already in the music list.", 409);

      const { error: uploadError } = await context.supabaseAdmin.storage.from(MUSIC_BUCKET)
        .upload(uploadedPath, file.buffer, { upsert: false, contentType: mimeType });
      if (uploadError) {
        if (isMissingMusicBucket(uploadError)) {
          throw musicError(`Music storage is unavailable. Apply ${MUSIC_MIGRATION_FILE} and supabase/migrations/202612170003_music_url_queue.sql.`, 503);
        }
        if (String(uploadError.statusCode || uploadError.status) === "409" || /already exists|duplicate/i.test(uploadError.message || "")) {
          throw musicError("This audio file is already uploaded.", 409);
        }
        throw uploadError;
      }
      storageUploaded = true;

      const { data, error } = await context.supabaseAdmin.from("music_tracks")
        .insert({
          audio_url: audioUrl,
          storage_path: uploadedPath,
          original_filename: safeFilename(file.originalname, extension),
          is_active: true,
          is_published: true,
          created_by: context.admin.user.id
        })
        .select("id,audio_url,storage_path,original_filename,is_active,created_at")
        .single();
      if (error) {
        const { error: cleanupError } = await context.supabaseAdmin.storage.from(MUSIC_BUCKET).remove([uploadedPath]);
        storageUploaded = false;
        uploadedPath = "";
        if (cleanupError) {
          throw musicError("The upload could not be saved and its temporary file could not be removed.", 500);
        }
        throw error;
      }
      storageUploaded = false;
      uploadedPath = "";
      return sendJson(res, 201, { track: { ...data, source_type: "upload" } });
    } catch (error) {
      if (storageUploaded && uploadedPath) {
        const { error: cleanupError } = await context.supabaseAdmin.storage.from(MUSIC_BUCKET).remove([uploadedPath]);
        if (cleanupError) {
          return sendJson(res, 500, { error: "The upload failed and its temporary file could not be removed." });
        }
      }
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The audio file could not be uploaded."
      });
    }
  }

  async function handlePreview(req, res, trackId) {
    const context = await getAdminContext(req, res);
    if (!context) return;
    try {
      const { data: track, error } = await context.supabaseAdmin.from("music_tracks")
        .select("audio_url,storage_path").eq("id", trackId).maybeSingle();
      if (error) throw error;
      if (!track) return sendJson(res, 404, { error: "Track not found." });
      const objectPath = storageObjectPath(track.audio_url, track.storage_path);
      if (!objectPath) {
        const audio = validateAudioUrl(track.audio_url);
        if (!audio.ok) throw musicError(audio.error, 422);
        return sendJson(res, 200, { url: audio.value });
      }
      const { data, error: storageError } = await context.supabaseAdmin.storage.from(MUSIC_BUCKET)
        .createSignedUrl(objectPath, SIGNED_URL_SECONDS);
      if (storageError) throw storageError;
      if (!data?.signedUrl) throw musicError("Could not create a temporary audio link.", 503);
      return sendJson(res, 200, { url: data.signedUrl });
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The track preview could not be opened."
      });
    }
  }

  async function handleDelete(req, res, trackId) {
    const context = await getAdminContext(req, res, { mutate: true });
    if (!context) return;
    if (!validUuid(trackId)) return sendJson(res, 404, { error: "Track not found." });
    try {
      const { data: track, error: lookupError } = await context.supabaseAdmin.from("music_tracks")
        .select("id,audio_url,storage_path").eq("id", trackId).maybeSingle();
      if (lookupError) throw lookupError;
      if (!track) return sendJson(res, 404, { error: "Track not found." });
      const { error } = await context.supabaseAdmin.from("music_tracks").delete().eq("id", trackId);
      if (error) throw error;
      const objectPath = storageObjectPath(track.audio_url, track.storage_path);
      if (objectPath) {
        const { error: storageError } = await context.supabaseAdmin.storage.from(MUSIC_BUCKET).remove([objectPath]);
        if (storageError) {
          return sendJson(res, 500, { error: "The URL was removed, but its private audio file could not be removed." });
        }
      }
      return sendJson(res, 200, { deleted: true });
    } catch (error) {
      if (isMissingMusicSchema(error)) return migrationRequired(sendJson, res);
      return sendJson(res, error.status || 500, {
        error: error.status ? error.message : "The music URL could not be deleted."
      });
    }
  }

  async function handleAdmin(req, res, url) {
    const pathname = url.pathname;
    if (pathname === "/api/admin/music") {
      if (req.method === "GET") return handleAdminGet(req, res);
      if (req.method === "POST") return handleAdd(req, res);
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    const trackMatch = pathname.match(/^\/api\/admin\/music\/([0-9a-f-]{36})$/i);
    if (trackMatch) {
      if (req.method === "DELETE") return handleDelete(req, res, trackMatch[1]);
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    if (pathname === "/api/admin/music/upload") {
      if (req.method === "POST") return handleUpload(req, res);
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    const previewMatch = pathname.match(/^\/api\/admin\/music\/([0-9a-f-]{36})\/preview$/i);
    if (previewMatch && req.method === "GET") return handlePreview(req, res, previewMatch[1]);
    return sendJson(res, 404, { error: "Music management endpoint not found." });
  }

  return { handlePublicList, handlePublicTrackAudio, handleAdmin };
}

module.exports = {
  MUSIC_BUCKET,
  MUSIC_MAX_UPLOAD_BYTES,
  MUSIC_MIGRATION_FILE,
  createMusicHandlers,
  detectAudio,
  isMissingMusicSchema,
  validateAudioUrl,
  validateAudioUpload
};
