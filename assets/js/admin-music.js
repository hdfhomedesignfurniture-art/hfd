"use strict";

(() => {
  const $ = selector => document.querySelector(selector);
  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const state = { loaded: false, loading: false, tracks: [], selectedFiles: [], previewAudio: null };
  const hostBlocklist = new Set([
    "youtu.be", "youtube.com", "www.youtube.com", "music.youtube.com",
    "spotify.com", "www.spotify.com", "open.spotify.com",
    "soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"
  ]);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));

  function setStatus(message, kind = "") {
    const status = $("#music-admin-status");
    if (!status) return;
    status.textContent = message;
    status.className = `music-admin-status${kind ? ` music-admin-status--${kind}` : ""}`;
  }

  async function accessToken() {
    const db = window.HFD_SUPABASE;
    if (!db) throw new Error("Supabase is unavailable. Refresh the page and sign in again.");
    const { data: { session } } = await db.auth.getSession();
    if (!session?.access_token) throw new Error("Your administrator session has expired. Sign in again.");
    return session.access_token;
  }

  async function request(url, options = {}) {
    const token = await accessToken();
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Music request failed (HTTP ${response.status}).`);
    return body;
  }

  function validateUrl(value) {
    try {
      const url = new URL(value.trim());
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (url.protocol !== "https:" || url.username || url.password) {
        return "Use a direct HTTPS audio link without embedded credentials.";
      }
      if (hostBlocklist.has(host) || host.endsWith(".youtube.com") || host.endsWith(".spotify.com") || host.endsWith(".soundcloud.com")) {
        return "YouTube, Spotify, and SoundCloud pages are not direct audio files.";
      }
      if (!/\.(mp3|wav|ogg|oga)$/i.test(url.pathname)) {
        return "The link must point directly to an MP3, WAV, or OGG file.";
      }
      return "";
    } catch {
      return "Enter a complete direct HTTPS link to an MP3, WAV, or OGG file.";
    }
  }

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileError(file) {
    if (!/\.(mp3|wav|ogg|oga)$/i.test(file.name)) return "Unsupported format. Choose an MP3, WAV, or OGG file.";
    if (file.size > MAX_FILE_BYTES) return "File is larger than 25 MB.";
    if (!file.size) return "File is empty.";
    return "";
  }

  function renderSelectedFiles() {
    const list = $("#music-selected-files");
    const controls = $("#music-upload-controls");
    const uploadButton = $("#music-upload-button");
    list.hidden = state.selectedFiles.length === 0;
    controls.hidden = state.selectedFiles.length === 0;
    list.innerHTML = state.selectedFiles.map(file => {
      const error = fileError(file);
      return `<li>${esc(file.name)} · ${formatSize(file.size)}${error ? ` — ${esc(error)}` : ""}</li>`;
    }).join("");
    uploadButton.disabled = !state.selectedFiles.length || state.selectedFiles.some(fileError);
    $("#music-upload-progress").value = 0;
    $("#music-upload-progress-label").textContent = state.selectedFiles.length
      ? `${state.selectedFiles.length} file${state.selectedFiles.length === 1 ? "" : "s"} selected`
      : "Ready to upload";
  }

  function renderTracks() {
    const list = $("#music-url-list");
    if (!state.tracks.length) {
      list.innerHTML = '<li class="music-url-empty">No music added yet.</li>';
      return;
    }
    list.innerHTML = state.tracks.map(track => {
      const uploaded = track.source_type === "upload";
      const label = uploaded ? (track.filename || track.audio_url.split("/").pop()) : track.audio_url;
      return `
        <li class="music-url-row">
          <div class="music-url-info">
            <strong>${esc(label)}</strong>
            <small>${uploaded ? "Uploaded File" : "URL"}</small>
            ${uploaded ? "" : `<code>${esc(track.audio_url)}</code>`}
          </div>
          <div class="music-url-actions">
            <button type="button" class="music-url-preview" data-music-preview="${esc(track.id)}">Play Preview</button>
            <button type="button" class="music-url-delete" data-music-delete="${esc(track.id)}">Delete</button>
          </div>
        </li>
      `;
    }).join("");
  }

  async function load(force = false) {
    if (state.loading || (state.loaded && !force)) return;
    state.loading = true;
    setStatus("Loading music...");
    try {
      const data = await request("/api/admin/music");
      state.tracks = Array.isArray(data.tracks) ? data.tracks : [];
      state.loaded = true;
      renderTracks();
      setStatus(`${state.tracks.length} track${state.tracks.length === 1 ? "" : "s"} saved.`);
    } catch (error) {
      state.loaded = false;
      setStatus(error.message, "error");
    } finally {
      state.loading = false;
    }
  }

  async function addMusic(event) {
    event.preventDefault();
    const input = $("#music-url");
    const error = validateUrl(input.value);
    if (error) {
      setStatus(error, "error");
      input.focus();
      return;
    }
    const button = $("#music-add-button");
    button.disabled = true;
    try {
      await request("/api/admin/music", {
        method: "POST",
        body: JSON.stringify({ audio_url: input.value.trim() })
      });
      input.value = "";
      state.loaded = false;
      await load(true);
      setStatus("Music URL added to the website queue.");
    } catch (requestError) {
      setStatus(requestError.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  function uploadFile(file, onProgress) {
    return accessToken().then(token => new Promise((resolve, reject) => {
      const form = new FormData();
      form.append("audio", file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/admin/music/upload");
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.timeout = 120000;
      xhr.upload.addEventListener("progress", event => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener("load", () => {
        let body = {};
        try {
          body = JSON.parse(xhr.responseText || "{}");
        } catch {
          reject(new Error("The server returned an invalid upload response."));
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(body.error || `Upload failed (HTTP ${xhr.status}).`));
          return;
        }
        resolve(body);
      });
      xhr.addEventListener("error", () => reject(new Error("Upload was interrupted. Check your connection and try again.")));
      xhr.addEventListener("abort", () => reject(new Error("Upload was cancelled before it finished.")));
      xhr.addEventListener("timeout", () => reject(new Error("Upload timed out. Check your connection and try again.")));
      xhr.send(form);
    }));
  }

  async function uploadSelectedFiles() {
    const files = [...state.selectedFiles];
    const invalid = files.find(fileError);
    if (invalid) {
      setStatus(`${invalid.name}: ${fileError(invalid)}`, "error");
      return;
    }
    const attachButton = $("#music-attach-button");
    const uploadButton = $("#music-upload-button");
    const progress = $("#music-upload-progress");
    const progressLabel = $("#music-upload-progress-label");
    attachButton.disabled = true;
    uploadButton.disabled = true;
    let completed = 0;
    const failed = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      progress.value = 0;
      progressLabel.textContent = `Uploading ${index + 1} of ${files.length}: ${file.name}`;
      try {
        await uploadFile(file, percent => {
          progress.value = percent;
          progressLabel.textContent = `Uploading ${index + 1} of ${files.length}: ${percent}%`;
        });
        completed += 1;
        state.loaded = false;
        await load(true);
      } catch (error) {
        failed.push(file);
        setStatus(`${file.name}: ${error.message}`, "error");
      }
    }
    state.selectedFiles = failed;
    $("#music-files").value = "";
    renderSelectedFiles();
    attachButton.disabled = false;
    uploadButton.disabled = false;
    if (failed.length) {
      progressLabel.textContent = `${failed.length} file${failed.length === 1 ? "" : "s"} need another attempt`;
    } else if (completed) {
      progress.value = 100;
      progressLabel.textContent = `${completed} file${completed === 1 ? "" : "s"} uploaded`;
      setStatus(`${completed} music file${completed === 1 ? "" : "s"} added to the queue.`);
    }
  }

  function stopPreview() {
    if (!state.previewAudio) return;
    state.previewAudio.pause();
    state.previewAudio.removeAttribute("src");
    state.previewAudio.load();
    state.previewAudio = null;
  }

  async function previewTrack(id) {
    try {
      const data = await request(`/api/admin/music/${encodeURIComponent(id)}/preview`);
      stopPreview();
      const audio = new Audio(data.url);
      state.previewAudio = audio;
      audio.addEventListener("ended", stopPreview, { once: true });
      audio.addEventListener("error", () => setStatus("Preview failed. Check the audio source.", "error"), { once: true });
      await audio.play();
      setStatus("Preview is playing.");
    } catch (error) {
      setStatus(error.message, "error");
    }
  }

  async function deleteMusic(id, button) {
    button.disabled = true;
    try {
      await request(`/api/admin/music/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.loaded = false;
      await load(true);
      setStatus("Music removed from the website queue.");
    } catch (error) {
      button.disabled = false;
      setStatus(error.message, "error");
    }
  }

  $("#music-add-form")?.addEventListener("submit", addMusic);
  $("#music-attach-button")?.addEventListener("click", () => $("#music-files").click());
  $("#music-files")?.addEventListener("change", event => {
    state.selectedFiles = Array.from(event.target.files || []);
    renderSelectedFiles();
    const invalid = state.selectedFiles.find(fileError);
    if (invalid) setStatus(`${invalid.name}: ${fileError(invalid)}`, "error");
  });
  $("#music-upload-button")?.addEventListener("click", uploadSelectedFiles);
  $("#music-url-list")?.addEventListener("click", event => {
    const preview = event.target.closest("[data-music-preview]");
    const remove = event.target.closest("[data-music-delete]");
    if (preview) void previewTrack(preview.dataset.musicPreview);
    if (remove) void deleteMusic(remove.dataset.musicDelete, remove);
  });
  window.HFD_MUSIC_ADMIN = { load: () => load() };
})();
