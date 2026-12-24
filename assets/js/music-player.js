(() => {
  "use strict";
  if (window.__HFD_MUSIC_PLAYER__) return;
  window.__HFD_MUSIC_PLAYER__ = true;

  const PREFERENCES_KEY = "hfd-music-preferences-v1";
  const PLAYBACK_KEY = "hfd-music-playback-v1";
  const ACTIVE_TAB_KEY = "hfd-music-active-tab-v1";
  const TAB_ID_KEY = "hfd-music-tab-id-v1";
  function getTabId() {
    let storage;
    try {
      storage = window.sessionStorage;
      const saved = storage?.getItem(TAB_ID_KEY);
      if (saved) return saved;
    } catch {
      storage = null;
    }
    const id = window.crypto?.randomUUID?.() || `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      storage?.setItem(TAB_ID_KEY, id);
    } catch {
      return id;
    }
    return id;
  }
  const TAB_ID = getTabId();
  const broadcast = typeof BroadcastChannel === "function" ? new BroadcastChannel("hfd-music-playback") : null;
  const state = {
    settings: null,
    playlists: [],
    playlistId: "",
    trackIndex: -1,
    muted: false,
    volume: 0.25,
    audio: null,
    button: null,
    otherTabActive: false,
    gestureHandler: null,
    positionObserver: null
  };

  function getStorage(name) {
    try {
      return window[name];
    } catch {
      return null;
    }
  }

  function readStorage(storage, key) {
    try {
      const value = storage?.getItem(key);
      return value ? JSON.parse(value) : null;
    } catch {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    try {
      storage?.setItem(key, JSON.stringify(value));
    } catch {
      return false;
    }
    return true;
  }

  function currentPlaylist() {
    return state.playlists.find(playlist => playlist.id === state.playlistId) || null;
  }

  function currentTracks() {
    return currentPlaylist()?.tracks || [];
  }

  function currentTrack() {
    return currentTracks()[state.trackIndex] || null;
  }

  function readPreferences() {
    const saved = readStorage(getStorage("localStorage"), PREFERENCES_KEY);
    if (!saved || typeof saved !== "object") return null;
    return {
      muted: saved.muted === true,
      volume: Number.isFinite(Number(saved.volume)) ? Math.max(0, Math.min(1, Number(saved.volume))) : null
    };
  }

  function savePreferences() {
    writeStorage(getStorage("localStorage"), PREFERENCES_KEY, {
      muted: state.muted,
      volume: state.volume
    });
  }

  function savePlayback() {
    if (!state.audio || !currentTrack()) return;
    const playback = {
      trackId: currentTrack().id,
      playlistId: state.playlistId,
      currentTime: Number.isFinite(state.audio.currentTime) ? state.audio.currentTime : 0
    };
    writeStorage(getStorage("localStorage"), PLAYBACK_KEY, playback);
    writeStorage(getStorage("sessionStorage"), PLAYBACK_KEY, playback);
  }

  function releasePlaybackClaim() {
    const storage = getStorage("localStorage");
    const active = readStorage(storage, ACTIVE_TAB_KEY);
    if (active?.owner === TAB_ID) {
      try {
        storage.removeItem(ACTIVE_TAB_KEY);
      } catch {
        return;
      }
    }
  }

  function claimPlayback() {
    writeStorage(getStorage("localStorage"), ACTIVE_TAB_KEY, { owner: TAB_ID, at: Date.now() });
    broadcast?.postMessage({ type: "playing", owner: TAB_ID });
  }

  function pauseForOtherTab(owner) {
    if (!owner || owner === TAB_ID) return;
    state.otherTabActive = true;
    if (!state.audio || state.audio.paused) return;
    state.audio.pause();
    savePlayback();
    updateButton();
  }

  function isAudible() {
    return Boolean(state.audio && !state.audio.paused && !state.audio.muted && state.audio.volume > 0);
  }

  function updateButton() {
    if (!state.button || !state.audio) return;
    const audible = isAudible();
    state.button.setAttribute("aria-label", audible ? "Mute music" : "Unmute music");
    state.button.innerHTML = audible
      ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m17 9 5 6"/><path d="m22 9-5 6"/></svg>';
  }

  function updateButtonPosition() {
    if (!state.button) return;
    const footer = document.querySelector(".site-footer, footer");
    if (!footer) {
      state.button.style.removeProperty("--hfd-music-footer-clearance");
      return;
    }
    const style = window.getComputedStyle(footer);
    const rect = footer.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden" || rect.top >= window.innerHeight || rect.bottom <= 0) {
      state.button.style.removeProperty("--hfd-music-footer-clearance");
      return;
    }
    const buttonRect = state.button.getBoundingClientRect();
    const safeBottom = Number.parseFloat(window.getComputedStyle(state.button).getPropertyValue("--hfd-music-safe-bottom")) || 0;
    const baseTop = window.innerHeight - 20 - safeBottom - buttonRect.height;
    if (buttonRect.left < rect.right && buttonRect.right > rect.left && baseTop < rect.bottom && baseTop + buttonRect.height > rect.top) {
      state.button.style.setProperty("--hfd-music-footer-clearance", `${Math.max(20, window.innerHeight - rect.top + 16)}px`);
    } else {
      state.button.style.removeProperty("--hfd-music-footer-clearance");
    }
  }

  function observeButtonPosition() {
    const footer = document.querySelector(".site-footer, footer");
    if (typeof ResizeObserver === "function" && footer) {
      state.positionObserver = new ResizeObserver(updateButtonPosition);
      state.positionObserver.observe(footer);
    }
    window.addEventListener("resize", updateButtonPosition, { passive: true });
    window.addEventListener("scroll", updateButtonPosition, { passive: true });
    updateButtonPosition();
  }

  function mount() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hfd-music-toggle";
    button.dataset.hfdMusicPlayer = "";
    button.setAttribute("aria-label", "Unmute music");
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m17 9 5 6"/><path d="m22 9-5 6"/></svg>';
    document.body.appendChild(button);
    state.button = button;
    button.addEventListener("click", toggleMute);
    observeButtonPosition();

    state.audio = new Audio();
    state.audio.preload = "auto";
    state.audio.addEventListener("play", claimPlayback);
    state.audio.addEventListener("play", updateButton);
    state.audio.addEventListener("pause", () => {
      releasePlaybackClaim();
      updateButton();
    });
    state.audio.addEventListener("volumechange", updateButton);
    state.audio.addEventListener("timeupdate", () => {
      if (Math.floor(state.audio.currentTime) % 4 === 0) savePlayback();
    });
    state.audio.addEventListener("ended", onTrackEnded);
    state.audio.addEventListener("error", () => {
      console.error("HFD background music could not be played.");
      updateButton();
    });
  }

  async function refreshQueue() {
    const response = await fetch("/api/music", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Queue refresh failed (HTTP ${response.status}).`);
    const payload = await response.json();
    if (!payload?.available || !payload.settings) throw new Error("The music queue is unavailable.");

    const previousTrackId = currentTrack()?.id;
    const previousIndex = state.trackIndex;
    state.settings = payload.settings;
    state.playlists = Array.isArray(payload.playlists)
      ? payload.playlists.filter(playlist => Array.isArray(playlist.tracks) && playlist.tracks.length)
      : [];
    const queue = state.playlists[0];
    if (!queue) {
      state.playlistId = "";
      state.trackIndex = -1;
      return false;
    }
    state.playlistId = queue.id;
    const trackIndex = queue.tracks.findIndex(track => track.id === previousTrackId);
    state.trackIndex = trackIndex >= 0 ? trackIndex : Math.min(Math.max(previousIndex, 0), queue.tracks.length - 1);
    return true;
  }

  function prepareTrack() {
    const track = currentTrack();
    if (!track || !state.audio) return false;
    if (state.audio.dataset.trackId !== track.id) {
      state.audio.pause();
      state.audio.loop = state.settings.repeat_single === true;
      state.audio.dataset.trackId = track.id;
      state.audio.src = track.audio_url;
      state.audio.load();
    }
    state.audio.volume = state.volume;
    state.audio.muted = state.muted;
    return true;
  }

  function removeGestureListeners() {
    if (!state.gestureHandler) return;
    document.removeEventListener("pointerdown", state.gestureHandler, true);
    document.removeEventListener("keydown", state.gestureHandler, true);
    state.gestureHandler = null;
  }

  function installGestureListeners() {
    if (state.gestureHandler) return;
    state.gestureHandler = event => {
      if (state.button?.contains(event.target)) return;
      if (!state.audio || !state.audio.paused || !prepareTrack()) return;
      const playRequest = state.audio.play();
      playRequest.then(() => {
        removeGestureListeners();
        updateButton();
        savePlayback();
      }).catch(() => {
        updateButton();
      });
    };
    document.addEventListener("pointerdown", state.gestureHandler, true);
    document.addEventListener("keydown", state.gestureHandler, true);
  }

  async function attemptAutoplay(resumeTime = 0) {
    if (!prepareTrack()) return false;
    if (resumeTime > 0) {
      try {
        await new Promise(resolve => {
          if (state.audio.readyState >= 1) return resolve();
          const done = () => resolve();
          state.audio.addEventListener("loadedmetadata", done, { once: true });
          state.audio.addEventListener("error", done, { once: true });
          window.setTimeout(done, 8000);
        });
        if (Number.isFinite(state.audio.duration)) {
          state.audio.currentTime = Math.min(resumeTime, Math.max(0, state.audio.duration - 0.25));
        }
      } catch (error) {
        console.error("HFD background music position could not be restored.", error);
      }
    }
    try {
      await state.audio.play();
      removeGestureListeners();
      updateButton();
      savePlayback();
      return true;
    } catch {
      state.audio.pause();
      updateButton();
      installGestureListeners();
      return false;
    }
  }

  function toggleMute() {
    if (!state.audio || state.otherTabActive) return;
    if (state.button.getAttribute("aria-label") === "Mute music") {
      state.muted = true;
      state.audio.muted = true;
      savePreferences();
      updateButton();
      return;
    }
    state.muted = false;
    state.audio.volume = state.volume;
    state.audio.muted = false;
    savePreferences();
    if (state.audio.paused) {
      if (!prepareTrack()) return;
      const playRequest = state.audio.play();
      playRequest.then(() => {
        removeGestureListeners();
        updateButton();
        savePlayback();
      }).catch(() => {
        updateButton();
        installGestureListeners();
      });
    }
    updateButton();
  }

  function nextIndex() {
    const tracks = currentTracks();
    if (!tracks.length) return -1;
    if (state.settings.shuffle_mode && tracks.length > 1) {
      let candidate = state.trackIndex;
      while (candidate === state.trackIndex) candidate = Math.floor(Math.random() * tracks.length);
      return candidate;
    }
    if (state.trackIndex < tracks.length - 1) return state.trackIndex + 1;
    return state.settings.repeat_playlist ? 0 : -1;
  }

  async function onTrackEnded() {
    if (state.settings.repeat_single) return;
    if (!state.settings.auto_progression) {
      updateButton();
      return;
    }
    const endedTrackId = currentTrack()?.id;
    try {
      await refreshQueue();
    } catch (error) {
      console.error("The latest HFD music queue could not be loaded.", error);
    }
    if (!currentTracks().length) {
      updateButton();
      return;
    }
    if (endedTrackId && currentTrack()?.id !== endedTrackId) {
      if (prepareTrack()) {
        try {
          await state.audio.play();
        } catch {
          installGestureListeners();
        }
      }
      return;
    }
    const next = nextIndex();
    if (next < 0) {
      updateButton();
      return;
    }
    state.trackIndex = next;
    if (prepareTrack()) {
      try {
        await state.audio.play();
      } catch {
        installGestureListeners();
      }
    }
  }

  async function init() {
    let response;
    try {
      response = await fetch("/api/music", { headers: { Accept: "application/json" } });
    } catch (error) {
      console.error("HFD background music queue could not be loaded.", error);
      return;
    }
    if (!response.ok) {
      console.error(`HFD background music queue request failed (HTTP ${response.status}).`);
      return;
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      console.error("HFD background music queue response was invalid.", error);
      return;
    }
    if (!payload?.available || !payload.settings?.is_enabled || !payload.settings?.show_player) return;

    state.settings = payload.settings;
    state.playlists = Array.isArray(payload.playlists)
      ? payload.playlists.filter(playlist => Array.isArray(playlist.tracks) && playlist.tracks.length)
      : [];
    if (!state.playlists.length) return;

    const preferences = readPreferences();
    state.muted = preferences?.muted === true;
    state.volume = preferences?.volume ?? Math.max(0, Math.min(1, Number(state.settings.default_volume ?? 0.25)));
    state.playlistId = state.playlists[0].id;
    state.trackIndex = 0;
    const active = readStorage(getStorage("localStorage"), ACTIVE_TAB_KEY);
    state.otherTabActive = Boolean(active?.owner && active.owner !== TAB_ID && Date.now() - Number(active.at || 0) < 6 * 60 * 60 * 1000);
    mount();

    const playback = readStorage(getStorage("localStorage"), PLAYBACK_KEY)
      || readStorage(getStorage("sessionStorage"), PLAYBACK_KEY);
    let resumeTime = 0;
    if (playback?.playlistId === state.playlistId) {
      const index = currentTracks().findIndex(track => track.id === playback.trackId);
      if (index >= 0) {
        state.trackIndex = index;
        resumeTime = Math.max(0, Number(playback.currentTime) || 0);
      }
    }
    updateButton();
    if (state.otherTabActive) {
      return;
    }
    await attemptAutoplay(resumeTime);
    savePreferences();
  }

  broadcast?.addEventListener("message", event => pauseForOtherTab(event.data?.owner));
  window.addEventListener("storage", event => {
    if (event.key !== ACTIVE_TAB_KEY || !event.newValue) return;
    try {
      pauseForOtherTab(JSON.parse(event.newValue)?.owner);
    } catch {
      return;
    }
  });
  window.addEventListener("pagehide", () => {
    savePlayback();
    releasePlaybackClaim();
    state.positionObserver?.disconnect();
    window.removeEventListener("resize", updateButtonPosition);
    window.removeEventListener("scroll", updateButtonPosition);
    removeGestureListeners();
    broadcast?.close();
  });
  void init();
})();
