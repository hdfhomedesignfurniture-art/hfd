"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createServer } = require("../server/app");
const Music = require("../server/services/music");

test("music migration creates additive tables, indexes, private storage, and admin/public RLS", () => {
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612170002_music_management.sql"), "utf8");
  for (const table of ["music_tracks", "music_playlists", "music_playlist_tracks", "music_settings"]) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}\\b`, "i"));
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, "i"));
    assert.match(migration, new RegExp(`music_${table.replace("music_", "")}_admin_all`, "i"));
  }
  assert.match(migration, /music_tracks_public_read[\s\S]*?is_active and is_published/i);
  assert.match(migration, /music_playlists_public_read[\s\S]*?is_active and is_published/i);
  assert.match(migration, /music_settings_public_read[\s\S]*?is_published/i);
  assert.match(migration, /create index if not exists music_playlist_tracks_order_idx/i);
  assert.match(migration, /create index if not exists music_playlist_tracks_track_idx/i);
  assert.match(migration, /references public\.music_playlists\(id\) on delete cascade/i);
  assert.match(migration, /references public\.music_tracks\(id\) on delete cascade/i);
  assert.match(migration, /'hfd-music'[\s\S]*?false[\s\S]*?52428800/i);
  assert.match(migration, /hfd_has_role\(array\['admin'\]\)/i);
  assert.match(migration, /on conflict \(id\) do nothing/i);
  assert.doesNotMatch(migration, /drop table|truncate table|delete from|update public\./i);

  const queueMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612170003_music_url_queue.sql"), "utf8");
  assert.match(queueMigration, /alter column title drop not null/i);
  assert.match(queueMigration, /alter column artist drop not null/i);
  assert.match(queueMigration, /add column if not exists storage_path text/i);
  assert.match(queueMigration, /add column if not exists original_filename text/i);
  assert.match(queueMigration, /music_tracks_active_queue_idx[\s\S]*?created_at, id[\s\S]*?where is_active and is_published/i);
  assert.match(queueMigration, /'hfd-music'[\s\S]*?false[\s\S]*?26214400[\s\S]*?on conflict \(id\) do update/i);
  assert.doesNotMatch(queueMigration, /drop table|truncate table|delete from|update public\./i);
});

test("audio URLs accept direct HTTPS audio files and reject webpages and streaming platforms", () => {
  for (const url of [
    "https://cdn.example.test/room.mp3",
    "https://cdn.example.test/room.wav?download=1",
    "https://cdn.example.test/room.ogg#track"
  ]) {
    assert.equal(Music.validateAudioUrl(url).ok, true, url);
  }
  for (const url of [
    "http://cdn.example.test/room.mp3",
    "https://example.test/room.html",
    "https://example.test/room.mp3/page",
    "https://youtube.com/watch?v=abc.mp3",
    "https://open.spotify.com/track/example.mp3",
    "https://soundcloud.com/artist/track.mp3",
    "javascript:alert(1)",
    "https://user:pass@example.test/room.mp3"
  ]) {
    assert.equal(Music.validateAudioUrl(url).ok, false, url);
  }
});

test("music uploads validate format signatures and enforce the 25 MB file limit", () => {
  assert.deepEqual(
    Music.validateAudioUpload({ originalname: "song.mp3", buffer: Buffer.from("ID3\u0004\u0000\u0000") }),
    { mimeType: "audio/mpeg", extension: "mp3" }
  );
  assert.deepEqual(
    Music.validateAudioUpload({ originalname: "song.wav", buffer: Buffer.from("RIFF0000WAVE") }),
    { mimeType: "audio/wav", extension: "wav" }
  );
  assert.deepEqual(
    Music.validateAudioUpload({ originalname: "song.ogg", buffer: Buffer.from("OggS0000") }),
    { mimeType: "audio/ogg", extension: "ogg" }
  );
  assert.throws(() => Music.validateAudioUpload({
    originalname: "song.mp3", buffer: Buffer.from("not audio")
  }), /not valid MP3, WAV, or OGG/i);
  assert.throws(() => Music.validateAudioUpload({
    originalname: "song.wav", buffer: Buffer.from("ID3\u0004\u0000\u0000")
  }), /extension does not match/i);
  assert.throws(() => Music.validateAudioUpload({
    originalname: "song.mp3", buffer: Buffer.alloc(Music.MUSIC_MAX_UPLOAD_BYTES + 1)
  }), /25 MB or smaller/i);
});

test("admin music management stays intact and customer music uses only an accessible mute control", () => {
  const adminHtml = fs.readFileSync(path.join(__dirname, "../admin.html"), "utf8");
  const adminClient = fs.readFileSync(path.join(__dirname, "../assets/js/admin-music.js"), "utf8");
  const player = fs.readFileSync(path.join(__dirname, "../assets/js/music-player.js"), "utf8");
  const musicSection = adminHtml.split("<!-- MUSIC MANAGEMENT -->")[1].split("<!-- SETTINGS -->")[0];
  assert.match(musicSection, /id="music-url"[^>]+type="url"/i);
  assert.match(musicSection, /id="music-add-button"[^>]*>Add Music/i);
  assert.match(musicSection, /id="music-attach-button"[^>]*>Attach Music File/i);
  assert.match(musicSection, /id="music-files"[^>]+multiple/i);
  assert.match(musicSection, /id="music-upload-progress"/i);
  assert.match(adminClient, /xhr\.open\("POST", "\/api\/admin\/music\/upload"\)/);
  assert.match(adminClient, /\/api\/admin\/music\/\$\{encodeURIComponent\(id\)\}\/preview/);
  assert.match(adminClient, /method: "DELETE"/);
  assert.doesNotMatch(musicSection, /playlist|artist|album cover|category/i);
  assert.match(player, /await refreshQueue\(\)/);
  assert.match(player, /ended", onTrackEnded/);
  assert.equal((player.match(/className = "hfd-music-toggle"/g) || []).length, 1);
  assert.match(player, /button\.addEventListener\("click", toggleMute\)/);
  assert.match(player, /addEventListener\("pointerdown", state\.gestureHandler, true\)/);
  assert.match(player, /addEventListener\("keydown", state\.gestureHandler, true\)/);
  assert.match(player, /state\.button\?\.contains\(event\.target\)/);
  assert.match(player, /state\.audio\.volume = state\.volume/);
  assert.match(player, /state\.audio\.muted = state\.muted/);
  assert.doesNotMatch(player, /\.hfd-music-(?:player|welcome|enable|decline|title|artist|cover|progress|play|previous|next|volume|details|status|expand)\b/i);
  const musicStyles = fs.readFileSync(path.join(__dirname, "../assets/css/music-player.css"), "utf8");
  assert.match(musicStyles, /\.hfd-music-toggle\s*\{/);
  assert.doesNotMatch(musicStyles, /\.hfd-music-(?:player|welcome|enable|decline|title|artist|cover|progress|play|previous|next|volume|details|status|expand)\b/i);
});

test("same-tab refresh retries autoplay, respects browser blocking, and restores the saved volume", async () => {
  const musicPlayer = fs.readFileSync(path.join(__dirname, "../assets/js/music-player.js"), "utf8");
  const storageValues = new Map([
    ["hfd-music-preferences-v1", JSON.stringify({ muted: false, volume: 0.4 })],
    ["hfd-music-tab-id-v1", "test-tab"],
    ["hfd-music-active-tab-v1", JSON.stringify({ owner: "test-tab", at: Date.now() })]
  ]);
  const storage = {
    getItem: key => storageValues.get(key) || null,
    setItem: (key, value) => storageValues.set(key, value),
    removeItem: key => storageValues.delete(key)
  };
  const documentListeners = new Map();
  const buttonListeners = new Map();
  const button = {
    attributes: {},
    dataset: {},
    style: { removeProperty() {}, setProperty() {} },
    addEventListener: (name, handler) => buttonListeners.set(name, handler),
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] || null; },
    contains(target) { return target === this; },
    getBoundingClientRect: () => ({ left: 16, right: 58, top: 700, bottom: 742, width: 42, height: 42 })
  };
  const audioInstances = [];
  class MockAudio {
    constructor() {
      this.dataset = {};
      this.listeners = new Map();
      this.paused = true;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.duration = 100;
      this.readyState = 1;
      this.playAttempts = 0;
      audioInstances.push(this);
    }
    addEventListener(name, handler) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(handler);
    }
    emit(name) {
      for (const handler of this.listeners.get(name) || []) handler();
    }
    load() {}
    pause() {
      if (!this.paused) {
        this.paused = true;
        this.emit("pause");
      }
    }
    play() {
      this.playAttempts += 1;
      if (this.playAttempts === 1) return Promise.reject(new Error("Autoplay blocked"));
      this.paused = false;
      this.emit("play");
      return Promise.resolve();
    }
  }
  const document = {
    body: { appendChild() {} },
    createElement: () => button,
    querySelector: () => null,
    addEventListener: (name, handler) => documentListeners.set(name, handler),
    removeEventListener: name => documentListeners.delete(name)
  };
  const window = {
    crypto: { randomUUID: () => "test-tab" },
    localStorage: storage,
    sessionStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => "0" })
  };
  const payload = {
    available: true,
    settings: { is_enabled: true, show_player: true, default_volume: 0.25, auto_progression: true },
    playlists: [{ id: "queue", tracks: [{ id: "track", audio_url: "/track.mp3" }] }]
  };
  vm.runInNewContext(musicPlayer, {
    window,
    document,
    Audio: MockAudio,
    fetch: async () => ({ ok: true, json: async () => payload }),
    console
  });
  await new Promise(resolve => setImmediate(resolve));

  const audio = audioInstances[0];
  assert.equal(audioInstances.length, 1);
  assert.equal(audio.paused, true);
  assert.equal(button.attributes["aria-label"], "Unmute music");
  assert.equal(documentListeners.has("pointerdown"), true);

  documentListeners.get("pointerdown")({ target: button });
  assert.equal(audio.playAttempts, 1);
  buttonListeners.get("click")();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.paused, false);
  assert.equal(button.attributes["aria-label"], "Mute music");

  audio.paused = true;
  buttonListeners.get("click")();
  assert.equal(audio.muted, true);
  assert.equal(audio.playAttempts, 2);
  assert.equal(audio.volume, 0.4);
  assert.deepEqual(JSON.parse(storageValues.get("hfd-music-preferences-v1")), { muted: true, volume: 0.4 });

  buttonListeners.get("click")();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.muted, false);
  assert.equal(audio.playAttempts, 3);
  assert.equal(audio.volume, 0.4);
  assert.deepEqual(JSON.parse(storageValues.get("hfd-music-preferences-v1")), { muted: false, volume: 0.4 });
});

function createMemoryMusicSupabase() {
  const rows = {
    music_settings: [{
      id: 1,
      is_enabled: true,
      default_playlist_id: null,
      default_volume: 0.25,
      show_player: true,
      welcome_prompt_enabled: true,
      auto_progression: true,
      shuffle_mode: false,
      repeat_playlist: false,
      repeat_single: false,
      is_published: true
    }],
    music_playlists: [],
    music_tracks: [],
    music_playlist_tracks: []
  };
  const uploaded = new Map();
  const removedPaths = [];
  const queriedTables = [];
  let createdTrackCount = 0;

  function builder(table) {
    const query = { filters: [], orders: [], mode: "select", payload: null, singleMode: null, conflict: "" };
    const execute = async () => {
      const source = rows[table];
      if (!source) return { data: null, error: { code: "PGRST205", message: `Could not find table ${table}` } };
      const matches = row => query.filters.every(filter => filter(row));
      if (query.mode === "insert" || query.mode === "upsert") {
        const values = Array.isArray(query.payload) ? query.payload : [query.payload];
        const saved = [];
        for (const value of values) {
          const keys = query.mode === "upsert" ? query.conflict.split(",").filter(Boolean) : [];
          const existing = keys.length ? source.find(row => keys.every(key => row[key] === value[key])) : null;
          if (existing) {
            Object.assign(existing, value);
            saved.push({ ...existing });
          } else {
            const row = { ...value };
            if (["music_playlists", "music_tracks"].includes(table)) row.id ||= crypto.randomUUID();
            row.created_at ||= new Date(Date.now() + (table === "music_tracks" ? createdTrackCount++ : 0)).toISOString();
            row.updated_at ||= new Date().toISOString();
            source.push(row);
            saved.push({ ...row });
          }
        }
        return { data: query.singleMode ? saved[0] || null : saved, error: null };
      }
      if (query.mode === "update") {
        const targets = source.filter(matches);
        for (const row of targets) Object.assign(row, query.payload);
        const result = targets.map(row => ({ ...row }));
        return { data: query.singleMode ? result[0] || null : result, error: null };
      }
      if (query.mode === "delete") {
        for (let index = source.length - 1; index >= 0; index -= 1) {
          if (matches(source[index])) source.splice(index, 1);
        }
        return { data: null, error: null };
      }
      let result = source.filter(matches).map(row => ({ ...row }));
      for (const order of [...query.orders].reverse()) {
        result.sort((left, right) => {
          const a = left[order.column], b = right[order.column];
          if (a === b) return 0;
          return (a < b ? -1 : 1) * (order.ascending ? 1 : -1);
        });
      }
      if (query.singleMode === "maybeSingle") return { data: result[0] || null, error: null };
      if (query.singleMode === "single") {
        return result[0]
          ? { data: result[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "No rows" } };
      }
      return { data: result, error: null };
    };
    const api = {
      select() { return api; },
      insert(value) { query.mode = "insert"; query.payload = value; return api; },
      upsert(value, options = {}) { query.mode = "upsert"; query.payload = value; query.conflict = options.onConflict || ""; return api; },
      update(value) { query.mode = "update"; query.payload = value; return api; },
      delete() { query.mode = "delete"; return api; },
      eq(column, value) { query.filters.push(row => row[column] === value); return api; },
      in(column, values) { query.filters.push(row => values.includes(row[column])); return api; },
      order(column, options = {}) { query.orders.push({ column, ascending: options.ascending !== false }); return api; },
      single() { query.singleMode = "single"; return execute(); },
      maybeSingle() { query.singleMode = "maybeSingle"; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return api;
  }

  return {
    rows,
    uploaded,
    removedPaths,
    queriedTables,
    from(table) {
      queriedTables.push(table);
      return builder(table);
    },
    storage: {
      from(bucket) {
        return {
          async upload(objectPath, buffer, options) {
            uploaded.set(`${bucket}/${objectPath}`, { size: buffer.length, contentType: options.contentType });
            return { data: { path: objectPath }, error: null };
          },
          async createSignedUrl(objectPath) {
            return { data: { signedUrl: `https://storage.example.test/signed/${objectPath}` }, error: null };
          },
          async remove(objectPaths) {
            removedPaths.push(...objectPaths);
            for (const objectPath of objectPaths) uploaded.delete(`${bucket}/${objectPath}`);
            return { data: objectPaths, error: null };
          }
        };
      }
    }
  };
}

test("music URL API protects admin writes, fixes POST routing, and manages the single ordered queue", async () => {
  const supabase = createMemoryMusicSupabase();
  const requireMusicAdmin = async req => {
    const authorization = req.headers.authorization || "";
    if (authorization === "Bearer admin-token") return { user: { id: "admin-user" }, profile: { role: "admin" } };
    return { error: { status: authorization ? 403 : 401, message: authorization ? "Administrator access required." : "Authentication required." } };
  };
  const server = createServer({ musicSupabaseAdmin: supabase, musicRequireAdmin: requireMusicAdmin });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const adminHeaders = { Authorization: "Bearer admin-token", Origin: base, "Content-Type": "application/json" };
  const send = async (route, method, body, headers = adminHeaders) => fetch(`${base}${route}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  try {
    assert.equal((await fetch(`${base}/api/admin/music`)).status, 401);
    assert.equal((await send("/api/admin/music", "GET", undefined, { Authorization: "Bearer customer-token" })).status, 403);

    const invalidUrl = await send("/api/admin/music", "POST", { audio_url: "https://youtube.com/watch?v=bad.mp3" });
    assert.equal(invalidUrl.status, 422);
    assert.equal(supabase.rows.music_tracks.length, 0);

    const firstResponse = await send("/api/admin/music", "POST", {
      audio_url: "https://cdn.example.test/quiet-room.mp3"
    });
    assert.equal(firstResponse.status, 201);
    const { track: firstTrack } = await firstResponse.json();
    assert.equal(firstTrack.audio_url, "https://cdn.example.test/quiet-room.mp3");
    assert.equal(firstTrack.is_active, true);

    const secondResponse = await send("/api/admin/music", "POST", {
      audio_url: "https://cdn.example.test/soft-light.wav"
    });
    assert.equal(secondResponse.status, 201);
    const { track: secondTrack } = await secondResponse.json();

    const uploadForm = new FormData();
    uploadForm.append("audio", new Blob([Buffer.from("ID3\u0004\u0000\u0000")], { type: "audio/mpeg" }), "ambient.mp3");
    const uploadResponse = await fetch(`${base}/api/admin/music/upload`, {
      method: "POST",
      headers: { Authorization: "Bearer admin-token", Origin: base },
      body: uploadForm
    });
    assert.equal(uploadResponse.status, 201);
    const { track: uploadedTrack } = await uploadResponse.json();
    assert.equal(uploadedTrack.original_filename, "ambient.mp3");
    assert.match(uploadedTrack.audio_url, /^storage:\/\/music\/[a-f0-9]{64}\.mp3$/);
    assert.equal(supabase.uploaded.size, 1);

    const duplicateForm = new FormData();
    duplicateForm.append("audio", new Blob([Buffer.from("ID3\u0004\u0000\u0000")], { type: "audio/mpeg" }), "ambient-copy.mp3");
    const duplicateUpload = await fetch(`${base}/api/admin/music/upload`, {
      method: "POST",
      headers: { Authorization: "Bearer admin-token", Origin: base },
      body: duplicateForm
    });
    assert.equal(duplicateUpload.status, 409);

    const invalidForm = new FormData();
    invalidForm.append("audio", new Blob([Buffer.from("not audio")], { type: "audio/mpeg" }), "bad.mp3");
    const invalidUpload = await fetch(`${base}/api/admin/music/upload`, {
      method: "POST",
      headers: { Authorization: "Bearer admin-token", Origin: base },
      body: invalidForm
    });
    assert.equal(invalidUpload.status, 415);

    const unauthorizedForm = new FormData();
    unauthorizedForm.append("audio", new Blob([Buffer.from("ID3\u0004\u0000\u0000")], { type: "audio/mpeg" }), "blocked.mp3");
    const unauthorizedUpload = await fetch(`${base}/api/admin/music/upload`, {
      method: "POST",
      headers: { Authorization: "Bearer customer-token", Origin: base },
      body: unauthorizedForm
    });
    assert.equal(unauthorizedUpload.status, 403);
    assert.equal((await send("/api/admin/music/upload", "POST", {}, {
      Origin: base, "Content-Type": "application/json"
    })).status, 401);
    assert.equal((await send("/api/admin/music/upload", "GET", undefined, {
      Authorization: "Bearer admin-token"
    })).status, 405);

    const adminData = await (await fetch(`${base}/api/admin/music`, {
      headers: { Authorization: "Bearer admin-token" }
    })).json();
    assert.deepEqual(adminData.tracks.map(track => track.source_type), ["url", "url", "upload"]);
    assert.equal(adminData.tracks[2].filename, "ambient.mp3");
    const uploadedPreview = await fetch(`${base}/api/admin/music/${uploadedTrack.id}/preview`, {
      headers: { Authorization: "Bearer admin-token" }
    });
    assert.equal(uploadedPreview.status, 200);
    assert.match((await uploadedPreview.json()).url, /^https:\/\/storage\.example\.test\/signed\//);
    const urlPreview = await fetch(`${base}/api/admin/music/${firstTrack.id}/preview`, {
      headers: { Authorization: "Bearer admin-token" }
    });
    assert.equal((await urlPreview.json()).url, "https://cdn.example.test/quiet-room.mp3");

    const customerWrite = await send("/api/admin/music", "POST", {
      audio_url: "https://cdn.example.test/blocked.mp3"
    }, {
      Authorization: "Bearer customer-token", Origin: base, "Content-Type": "application/json"
    });
    assert.equal(customerWrite.status, 403);
    assert.equal((await send(`/api/admin/music/${firstTrack.id}`, "DELETE", undefined, {
      Authorization: "Bearer customer-token", Origin: base
    })).status, 403);
    assert.equal((await send("/api/admin/music", "PUT", {})).status, 405);

    let publicData = await (await fetch(`${base}/api/music`)).json();
    assert.equal(publicData.playlists.length, 1);
    assert.deepEqual(publicData.playlists[0].tracks.map(track => track.id), [firstTrack.id, secondTrack.id, uploadedTrack.id]);
    assert.equal(publicData.settings.auto_progression, true);
    assert.match(publicData.playlists[0].tracks[2].audio_url, /^\/api\/music\/tracks\//);

    const legacyUploadId = crypto.randomUUID();
    const legacyUploadUrl = `storage://music/${crypto.randomUUID()}.mp3`;
    supabase.rows.music_tracks.push({
      id: legacyUploadId, audio_url: legacyUploadUrl, is_active: true, is_published: true,
      created_at: new Date(Date.now() + 1000).toISOString()
    });
    publicData = await (await fetch(`${base}/api/music`)).json();
    const legacyTrack = publicData.playlists[0].tracks.find(track => track.id === legacyUploadId);
    assert.equal(legacyTrack.audio_url, `/api/music/tracks/${legacyUploadId}/audio`);
    const signedAudio = await fetch(`${base}${legacyTrack.audio_url}`, { redirect: "manual" });
    assert.equal(signedAudio.status, 302);
    assert.match(signedAudio.headers.get("location"), /^https:\/\/storage\.example\.test\/signed\//);

    assert.equal(supabase.queriedTables.includes("music_playlists"), false);
    assert.equal(supabase.queriedTables.includes("music_playlist_tracks"), false);
    assert.equal(supabase.queriedTables.includes("music_settings"), false);

    assert.equal((await send(`/api/admin/music/${secondTrack.id}`, "DELETE")).status, 200);
    assert.deepEqual(supabase.removedPaths, []);
    publicData = await (await fetch(`${base}/api/music`)).json();
    assert.deepEqual(publicData.playlists[0].tracks.map(track => track.id), [firstTrack.id, uploadedTrack.id, legacyUploadId]);
    assert.equal((await send(`/api/admin/music/${firstTrack.id}`, "DELETE")).status, 200);
    assert.deepEqual(supabase.removedPaths, []);
    assert.equal((await send(`/api/admin/music/${uploadedTrack.id}`, "DELETE")).status, 200);
    assert.equal(supabase.uploaded.size, 0);
    assert.deepEqual(supabase.removedPaths, [uploadedTrack.storage_path]);
    assert.equal((await send(`/api/admin/music/${legacyUploadId}`, "DELETE")).status, 200);
    assert.equal(supabase.removedPaths.length, 2);
    publicData = await (await fetch(`${base}/api/music`)).json();
    assert.deepEqual(publicData.playlists, []);
    assert.equal(publicData.settings.is_enabled, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("public music degrades to an empty disabled queue when Supabase is not configured", async () => {
  const handlers = Music.createMusicHandlers({
    getSupabaseAdminClient: () => null,
    sendJson: (_res, status, data) => {
      _res.status = status;
      _res.data = data;
    }
  });
  const response = {};

  await handlers.handlePublicList(response);

  assert.equal(response.status, 200);
  assert.equal(response.data.available, true);
  assert.equal(response.data.settings.is_enabled, false);
  assert.deepEqual(response.data.playlists, []);
});
