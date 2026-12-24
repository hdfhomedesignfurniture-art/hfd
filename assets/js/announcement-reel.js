/* Shared storefront and admin-preview renderer for the Announcement Bar. */
(() => {
  "use strict";

  const DEFAULT_SETTINGS = {
    duration_seconds: 54,
    direction: "left",
    is_animated: true,
    pause_on_hover: true
  };
  const observed = new WeakMap();
  const activeItems = items => (Array.isArray(items) ? items : [])
    .filter(item => item && item.is_active !== false && String(item.text || "").trim());

  function render(container, items, settings = {}) {
    if (!container) return;
    const messages = activeItems(items);
    const config = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    container.classList.add("announcement");
    const observerState = observed.get(container);
    if (observerState) observerState.config = { items, settings };
    else if ("ResizeObserver" in window) {
      const state = { config: { items, settings }, width: container.clientWidth };
      const observer = new ResizeObserver(() => {
        const width = container.clientWidth;
        if (width === state.width) return;
        state.width = width;
        render(container, state.config.items, state.config.settings);
      });
      observer.observe(container);
      observed.set(container, state);
    } else {
      const state = { config: { items, settings } };
      window.addEventListener("resize", () => render(container, state.config.items, state.config.settings), { passive: true });
      observed.set(container, state);
    }

    if (!messages.length) {
      container.replaceChildren();
      container.hidden = true;
      container.dataset.animated = "false";
      return;
    }

    container.hidden = false;
    container.setAttribute("role", "region");
    container.setAttribute("aria-label", "Store announcements");
    container.dataset.direction = config.direction === "right" ? "right" : "left";
    container.dataset.pauseHover = config.pause_on_hover === false ? "false" : "true";
    container.style.setProperty("--announcement-duration", `${Number(config.duration_seconds) || DEFAULT_SETTINGS.duration_seconds}s`);

    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const animated = config.is_animated !== false && !prefersReducedMotion;
    container.dataset.animated = animated ? "true" : "false";
    container.replaceChildren();

    const track = document.createElement("div");
    track.className = "announcement-track";
    const group = document.createElement("div");
    group.className = "announcement-group";

    const appendSequence = (hideFromAssistiveTechnology = false) => {
      messages.forEach(item => {
        const sentence = document.createElement("span");
        sentence.className = "announcement-sentence";
        sentence.textContent = String(item.text).trim();
        sentence.lang = item.language === "ar" ? "ar" : "en";
        sentence.dir = "auto";
        if (hideFromAssistiveTechnology) sentence.setAttribute("aria-hidden", "true");
        group.appendChild(sentence);

        const separator = document.createElement("span");
        separator.className = "announcement-separator";
        separator.setAttribute("aria-hidden", "true");
        if (hideFromAssistiveTechnology) separator.setAttribute("aria-hidden", "true");
        separator.textContent = "✦";
        group.appendChild(separator);
      });
    };

    appendSequence();
    track.appendChild(group);
    container.appendChild(track);

    if (animated) {
      let repeats = 0;
      while (group.scrollWidth < container.clientWidth + 1 && repeats < 40) {
        appendSequence(true);
        repeats += 1;
      }
      const clone = group.cloneNode(true);
      clone.setAttribute("aria-hidden", "true");
      track.appendChild(clone);
    }
  }

  window.HFD_ANNOUNCEMENT_REEL = { render };

  const initialize = () => {
    if (document.querySelector("#announcement-list")) return;
    const bar = document.querySelector("[data-announcement-reel]");
    if (!bar) return;

    fetch("/api/announcements", { headers: { Accept: "application/json" } })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Unable to load announcements (HTTP ${response.status}).`);
        render(bar, Array.isArray(data.announcements) ? data.announcements : [], data.settings || DEFAULT_SETTINGS);
      })
      .catch(error => {
        bar.hidden = true;
        console.warn("Announcement Bar is unavailable:", error.message);
      });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
