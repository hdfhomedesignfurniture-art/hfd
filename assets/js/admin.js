(() => {
  "use strict";
  const db = window.HFD_SUPABASE;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const state = { user: null, profile: null, products: [], categories: [], subcategories: [], orders: [], shipping: null, heroBanners: [], announcements: [], deletedAnnouncementIds: [], announcementSettings: { duration_seconds: 54, direction: "left", is_animated: true, pause_on_hover: true }, announcementDragId: null, announcementSaving: false, ai: null, page: 1, perPage: 8, confirm: null };
  let siteLogoPreviewObjectUrl = "";
  const AI_MODEL_DEFAULTS = { pollinations: "sana", stablehorde: "AbsoluteReality", gemini: "gemini-nano-banana-2.1", meltflex: "", fal: "fal-ai/nano-banana-2/edit", cloudflare: "@cf/black-forest-labs/flux-2-klein-4b" };
  const AI_MODEL_HINTS = {
    auto: "Auto uses Pollinations for text-to-image and Stable Horde when a photo needs editing. No paid provider is used.",
    pollinations: "The free Classic API only serves the `sana` model (one image every 45 seconds, text-to-image only).",
    stablehorde: "Any Stable Horde image model name, for example `Realistic Vision`, `AbsoluteReality` or `Juggernaut XL`.",
    gemini: "An image-capable Gemini model, for example `gemini-nano-banana-2.1` or `gemini-2.5-flash-image`. Requires billed quota.",
    meltflex: "MeltFlex uses 1K resolution and quick design level; no model setting is required.",
    fal: "Uses the fal.ai model endpoint ID. Set FAL_KEY in server/.env; the key cannot be saved in this form.",
    cloudflare: "Optional testing only: FLUX.2 Klein 4B accepts a source image and up to three additional references. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in server/.env; the token cannot be saved here. HFD enforces a persistent cap of up to five requests per UTC day."
  };
  const importState = { record: null, lastRun: null, running: false };
  const catalogue = window.HFD_CATEGORY_CATALOGUE || null;
  const canonicalCategories = () => catalogue ? catalogue.categories() : [];
  const canonicalSubcategories = () => catalogue ? catalogue.subcategories() : [];
  const isCanonicalId = id => String(id || "").startsWith("canonical-");
  const money = n => "EGP " + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const split = s => String(s || "").split(/\r?\n|,/).map(x => x.trim()).filter(Boolean);
  const fmtDate = d => d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-";
  const fmtDateTime = d => d ? new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
  const sizeTextOf = p => {
    const explicit = String(p?.size_text || p?.attributes?.size_text || "").trim();
    if (explicit) return explicit;
    if (p?.size_value === undefined || p?.size_value === null || p?.size_value === "") return "";
    const numeric = Number(p.size_value);
    const shown = Number.isFinite(numeric) ? String(Number(numeric.toFixed(2))) : String(p.size_value);
    return (shown + " " + String(p.size_unit || p.attributes?.size_unit || "CM")).trim();
  };
  const skuOf = p => String(p?.sku || p?.attributes?.sku || "").trim();
  const parseSize = value => {
    const raw = String(value || "").trim();
    const match = raw.match(/^(\d+(?:[.,]\d+)?)\s*(cm|m)?$/i);
    if (!match) return { size_text: raw || null, size_value: null, size_unit: "CM" };
    return {
      size_text: raw,
      size_value: Number(String(match[1]).replace(",", ".")),
      size_unit: String(match[2] || "CM").toUpperCase() === "M" ? "M" : "CM"
    };
  };
  const uid = () => "id-" + Math.random().toString(36).slice(2, 10);
  const stockOf = p => Math.max(0, Number(p?.attributes?.stock ?? 0));
  const stockStatus = p => { const s = stockOf(p); if (s <= 0) return { key: "out", label: "Out of stock", badge: "danger" }; if (s <= 5) return { key: "low", label: "Low stock", badge: "warn" }; return { key: "in", label: "In stock", badge: "ok" }; };
  const orderStatusKey = s => { const v = String(s || "pending").toLowerCase(); if (v === "delivered") return "completed"; return v; };
  const orderStatusLabel = s => { const v = String(s || "pending"); return v.charAt(0).toUpperCase() + v.slice(1); };
  const paymentBadge = s => ({ paid: "ok", pending: "warn", unpaid: "warn", failed: "danger", refunded: "neutral" }[String(s || "").toLowerCase()] || "neutral");

  function toast(msg, type = "info") {
    const wrap = $("#toast-wrap"); if (!wrap) return;
    const kind = type === "error" ? "error" : type === "success" ? "success" : type === "warning" ? "warning" : "info";
    const icons = { success: "✓", error: "!", warning: "!", info: "i" };
    const el = document.createElement("div");
    el.className = "toast toast--" + kind + (kind === "error" ? " error" : kind === "success" ? " success" : "");
    el.setAttribute("role", kind === "error" ? "alert" : "status");
    el.innerHTML = '<span class="toast__icon" aria-hidden="true">'+icons[kind]+'</span><div class="toast__body"><strong class="toast__title">'+kind.charAt(0).toUpperCase()+kind.slice(1)+'</strong><div class="toast__msg"></div></div><button type="button" class="toast__close" aria-label="Dismiss">×</button>';
    el.querySelector('.toast__msg').textContent = String(msg||'');
    const close = () => { el.style.opacity = "0"; setTimeout(() => el.remove(), 220); };
    el.querySelector('.toast__close').onclick = close;
    wrap.appendChild(el); setTimeout(close, kind === 'error' ? 5200 : 3600);
  }
  function setBanner(msg, type = "") { const b = $("#status-banner"); if (!b) return; b.textContent = msg; b.className = "status-banner " + (type || ""); }
  async function authHeaders() {
    const { data: { session } } = await db.auth.getSession();
    return session?.access_token ? { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
  }
  function confirmDialog(message, title = "Confirm action", okText = "Confirm") {
    return new Promise(resolve => {
      $("#confirm-title").textContent = title; $("#confirm-message").textContent = message;
      const ok = $("#confirm-ok"), cancel = $("#confirm-cancel"), modal = $("#confirm-modal");
      ok.textContent = okText; modal.classList.add("show"); modal.setAttribute("aria-hidden", "false");
      const cleanup = val => { modal.classList.remove("show"); modal.setAttribute("aria-hidden", "true"); ok.onclick = cancel.onclick = modal.onclick = null; document.onkeydown = null; resolve(val); };
      ok.onclick = () => cleanup(true); cancel.onclick = () => cleanup(false);
      modal.onclick = e => { if (e.target === modal) cleanup(false); };
      document.onkeydown = e => { if (e.key === "Escape") cleanup(false); };
    });
  }

  async function init() {
    $("#today-date").textContent = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    bindUI();
    if (!db) { setBanner("Supabase configuration is missing. Check supabase/config.js.", "error"); return; }
    const { data: { user }, error } = await db.auth.getUser();
    if (error || !user) { location.href = "login.html?returnTo=admin.html"; return; }
    state.user = user;
    const { data: profile } = await db.from("profiles").select("role,full_name").eq("id", user.id).maybeSingle();
    state.profile = profile || {};
    if (profile?.role !== "admin") { setBanner("Access denied. This account does not have the admin role.", "error"); return; }
    $("#admin-app").classList.remove("hidden");
    const name = profile?.full_name || user.email?.split("@")[0] || "Administrator";
    $("#admin-name").textContent = name; $("#admin-email").textContent = user.email || ""; $("#admin-avatar").textContent = name.slice(0, 1).toUpperCase();
    $("#settings-admin").textContent = `${name} (${user.email || ""})`;
    $("#settings-supabase").textContent = "Connected to Supabase browser client."; $("#settings-supabase-pill").textContent = "Connected";
    setBanner("Authenticated administrator. Live data is loaded from Supabase and secure server endpoints.", "success");
    await refreshAll();
    showSection(sectionFromHash());
  }

  function bindUI() {
    $$("#sidebar-nav .nav-item[data-section]").forEach(btn => btn.addEventListener("click", () => showSection(btn.dataset.section)));
    $$("[data-goto]").forEach(btn => btn.addEventListener("click", () => showSection(btn.dataset.goto)));
    $("#logout-btn").addEventListener("click", logout);
    $("#refresh-btn").addEventListener("click", refreshAll);
    $("#notify-btn").addEventListener("click", () => toast("Notifications: low stock and pending orders are highlighted in dashboard.", "info"));
    $("#add-product-btn").addEventListener("click", () => { showSection("products"); resetProductForm(); $("#product-form [name=name]").focus(); });
    $("#product-form").addEventListener("submit", saveProduct);
    $("#product-form [name=category]").addEventListener("change", event => fillProductSubcategoryOptions(event.target.value));
    $("#preview-product-btn").addEventListener("click", previewProduct);
    $("#reset-product-btn").addEventListener("click", resetProductForm);
    $("#add-color-variant-btn")?.addEventListener("click", () => addColorVariant());
    $("#color-variants")?.addEventListener("click", event => {
      const remove = event.target.closest("[data-cv-remove]");
      if (!remove) return;
      remove.closest("[data-color-row]")?.remove();
      syncColorVariantsPayload();
    });
    $("#color-variants")?.addEventListener("input", event => {
      if (event.target.matches("[data-cv-hex]")) {
        const row = event.target.closest("[data-color-row]");
        const swatch = row?.querySelector("[data-cv-swatch]");
        if (swatch) swatch.style.background = event.target.value;
      }
      syncColorVariantsPayload();
    });
    $("#color-variants")?.addEventListener("change", syncColorVariantsPayload);
    $("#add-size-variant-btn")?.addEventListener("click", () => addSizeVariant());
    $("#size-variants")?.addEventListener("click", event => {
      const remove = event.target.closest("[data-sv-remove]");
      if (!remove) return;
      remove.closest("[data-size-row]")?.remove();
      syncSizeVariantsPayload();
    });
    $("#size-variants")?.addEventListener("input", syncSizeVariantsPayload);
    $("#size-variants")?.addEventListener("change", syncSizeVariantsPayload);
    $("#main-image-file")?.addEventListener("change", event => {
      const file = event.target.files?.[0];
      if (!file) return;
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        toast("Use a JPG, PNG or WebP image.", "error"); event.target.value = ""; return;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast("The main image must be 10 MB or smaller.", "error"); event.target.value = ""; return;
      }
      setMainImagePreview(URL.createObjectURL(file), true);
    });
    $("#main-image-remove")?.addEventListener("click", () => {
      setMainImagePreview("");
      setMainImageRemoved(true);
      const input = $("#main-image-file"); if (input) input.value = "";
    });
    $("#add-hero-banner-btn")?.addEventListener("click", openNewHeroBannerForm);
    $("#cancel-hero-banner-btn")?.addEventListener("click", closeHeroBannerForm);
    $("#hero-banner-form")?.addEventListener("submit", saveHeroBanner);
    $("#reset-hero-banner-btn")?.addEventListener("click", resetHeroBannerForm);
    $("#hero-banner-list")?.addEventListener("click", onHeroBannerListClick);
    $("#hero-banner-desktop")?.addEventListener("input", () => inspectHeroUrl("desktop"));
    $("#hero-banner-mobile")?.addEventListener("input", () => inspectHeroUrl("mobile"));
    $("#hero-banner-desktop-file")?.addEventListener("change", event => handleHeroFileSelect("desktop", event.target));
    $("#hero-banner-mobile-file")?.addEventListener("change", event => handleHeroFileSelect("mobile", event.target));
    ["hero-banner-title", "hero-banner-eyebrow", "hero-banner-description", "hero-banner-button-label"].forEach(id => {
      $("#" + id)?.addEventListener("input", updateHeroLiveOverlays);
    });
    $("#hero-banner-sort")?.addEventListener("input", updateHeroPositionHint);
    $("#hero-banner-active")?.addEventListener("change", updateHeroPositionHint);
    $("#hero-preview-modal-close")?.addEventListener("click", closeHeroPreviewModal);
    $("#hero-preview-modal")?.addEventListener("click", event => { if (event.target === $("#hero-preview-modal")) closeHeroPreviewModal(); });
    $("#add-announcement-btn")?.addEventListener("click", addAnnouncement);
    $("#announcement-save-btn")?.addEventListener("click", saveAnnouncementBar);
    $("#announcement-list")?.addEventListener("input", onAnnouncementInput);
    $("#announcement-list")?.addEventListener("change", onAnnouncementInput);
    $("#announcement-list")?.addEventListener("click", onAnnouncementAction);
    $("#announcement-list")?.addEventListener("dragstart", onAnnouncementDragStart);
    $("#announcement-list")?.addEventListener("dragover", onAnnouncementDragOver);
    $("#announcement-list")?.addEventListener("drop", onAnnouncementDrop);
    $("#announcement-list")?.addEventListener("dragend", clearAnnouncementDrag);
    $(".announcement-settings-grid")?.addEventListener("input", updateAnnouncementPreview);
    $(".announcement-settings-grid")?.addEventListener("change", updateAnnouncementPreview);
    $("#download-template-btn").addEventListener("click", downloadProductTemplate);
    $("#import-products-btn").addEventListener("click", () => $("#import-products-file").click());
    $("#import-products-file").addEventListener("change", event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) previewProductImport(file);
    });
    $("#import-confirm-btn").addEventListener("click", confirmProductImport);
    $("#import-retry-btn").addEventListener("click", retryProductImport);
    $("#import-download-errors-btn").addEventListener("click", downloadImportErrorReport);
    $("#import-cancel-btn").addEventListener("click", closeImportPanel);
    $("#import-close-btn").addEventListener("click", closeImportPanel);
    ["product-search", "filter-category", "filter-availability", "filter-status", "sort-products"].forEach(id => $("#" + id).addEventListener("input", () => { state.page = 1; renderProducts(); }));
    $("#products-body").addEventListener("click", onProductTableClick);
    $("#inventory-body").addEventListener("click", onInventoryClick);
    $("#add-category-btn").addEventListener("click", () => openCategoryForm("category"));
    $("#add-subcategory-btn").addEventListener("click", () => openCategoryForm("subcategory"));
    $("#add-subcategory-inline").addEventListener("click", () => openCategoryForm("subcategory"));
    $("#category-form").addEventListener("submit", saveCategory);
    $("#cancel-category-btn").addEventListener("click", closeCategoryForm);
    $("#category-name").addEventListener("input", () => { const slugInput = $("#category-slug"); if (!slugInput.dataset.touched) slugInput.value = slugify($("#category-name").value); });
    $("#category-slug").addEventListener("input", () => { $("#category-slug").dataset.touched = "true"; });
    $("#categories-body").addEventListener("click", onCategoryTableClick);
    $("#subcategories-body").addEventListener("click", onSubcategoryTableClick);
    $("#shipping-form").addEventListener("submit", saveShipping);
    $("#ai-settings-form")?.addEventListener("submit", saveAiSettingsForm);
    $("#site-logo-form")?.addEventListener("submit", saveSiteLogo);
    $("#site-logo-file")?.addEventListener("change", previewSiteLogoSelection);
    $("#ai-provider")?.addEventListener("change", onAiProviderChange);
    $("#ai-test-btn")?.addEventListener("click", testAiConnection);
    $("#ai-status-refresh")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (button) { button.disabled = true; button.textContent = "Refreshing..."; }
      await loadAiSettings();
      if (button) { button.disabled = false; button.textContent = "Refresh status"; }
    });
    $("#refresh-orders-btn").addEventListener("click", loadOrders);
    ["order-search", "order-status-filter", "payment-status-filter", "order-sort"].forEach(id => $("#" + id).addEventListener("input", renderOrders));
    $("#orders-body").addEventListener("change", onOrderChange);
    $("#orders-body").addEventListener("click", onOrderTableClick);
    $("#order-modal-close").addEventListener("click", () => { $("#order-modal").classList.remove("show"); $("#order-modal").setAttribute("aria-hidden", "true"); });
    $("#order-modal").addEventListener("click", event => { if (event.target === $("#order-modal")) { $("#order-modal").classList.remove("show"); $("#order-modal").setAttribute("aria-hidden", "true"); } });
    $("#mobile-menu-btn").addEventListener("click", () => { $("#sidebar").classList.toggle("open"); $("#scrim").classList.toggle("show"); });
    $("#mobile-collapse-btn").addEventListener("click", () => $("#sidebar").classList.toggle("collapsed"));
    $("#scrim").addEventListener("click", () => { $("#sidebar").classList.remove("open"); $("#scrim").classList.remove("show"); });
    window.addEventListener("resize", () => { if (window.innerWidth > 900) { $("#scrim").classList.remove("show"); $("#sidebar").classList.remove("open"); } });
    window.addEventListener("hashchange", () => showSection(sectionFromHash(), { updateHash: false }));
  }

  async function logout() {
    try { if (window.HFD_AUTH) await window.HFD_AUTH.signOut(); else { await db.auth.signOut(); location.href = "login.html"; } } catch { location.href = "login.html"; }
  }
  const SECTION_TITLES = {
    dashboard: ["Dashboard Overview", "Welcome back. Here's what's happening in your HFD store today."],
    products: ["Products", "Create, edit, and manage your HFD catalogue."],
    hero: ["Hero Banner Ads", "Upload, schedule and order the homepage hero carousel."],
    categories: ["Categories", "Manage storefront categories and subcategories."],
    orders: ["Orders", "View and update customer orders."],
    customers: ["Customers", "Customer summary derived from orders."],
    inventory: ["Inventory", "Monitor and update stock quantities."],
    analytics: ["Sales & Analytics", "Performance insights from real store data."],
    payments: ["Payments", "Payment status overview from orders."],
    shipping: ["Shipping", "Manage delivery zones and options."],
    music: ["Music Management", "Add and remove direct audio URLs from the HFD music queue."],
    announcements: ["Announcement Bar", "Manage individual storefront announcements and reel settings."],
    settings: ["Settings", "Dashboard and store configuration overview."]
  };
  function sectionFromHash() {
    const id = String(location.hash || "").replace(/^#/, "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(SECTION_TITLES, id) ? id : "dashboard";
  }
  function showSection(id, options = {}) {
    const section = Object.prototype.hasOwnProperty.call(SECTION_TITLES, id) ? id : "dashboard";
    $$("#sidebar-nav .nav-item[data-section]").forEach(b => b.classList.toggle("active", b.dataset.section === section));
    $$(".section").forEach(s => s.classList.toggle("active", s.dataset.page === section));
    const t = SECTION_TITLES[section]; $("#page-title").textContent = t[0]; $("#page-sub").textContent = t[1];
    if (options.updateHash !== false) {
      const hash = section === "dashboard" ? "" : "#" + section;
      try { history.replaceState(null, document.title, location.pathname + location.search + hash); } catch { /* hash is cosmetic */ }
    }
    if (section === "music") window.HFD_MUSIC_ADMIN?.load();
    if (window.innerWidth <= 900) { $("#sidebar").classList.remove("open"); $("#scrim").classList.remove("show"); }
  }

  async function refreshAll() {
    setBanner("Loading live dashboard data...", "");
    await Promise.all([loadProducts(), loadCategories(), loadOrders(), loadShipping(), loadHeroBanners(), loadAnnouncementBar(), loadAiSettings()]);
    deriveCategoriesFromProducts();
    renderAll();
    setBanner("Dashboard synced with live Supabase data.", "success");
  }

  function announcementSettingsFromForm() {
    return {
      duration_seconds: Number($("#announcement-duration")?.value || state.announcementSettings.duration_seconds),
      direction: $("#announcement-direction")?.value || state.announcementSettings.direction,
      is_animated: $("#announcement-animation")?.checked ?? state.announcementSettings.is_animated,
      pause_on_hover: $("#announcement-pause-hover")?.checked ?? state.announcementSettings.pause_on_hover
    };
  }

  function syncAnnouncementDraft() {
    state.announcements = $$("#announcement-list .announcement-item-row").map((row, index) => ({
      id: row.dataset.announcementId,
      text: row.querySelector("[data-announcement-text]")?.value || "",
      language: row.querySelector("[data-announcement-language]")?.value || "en",
      is_active: Boolean(row.querySelector("[data-announcement-active]")?.checked),
      display_order: index + 1
    }));
    state.announcementSettings = announcementSettingsFromForm();
    return state.announcements;
  }

  function renderAnnouncementPreview() {
    const preview = $("[data-announcement-reel]");
    if (preview) window.HFD_ANNOUNCEMENT_REEL?.render(preview, state.announcements, state.announcementSettings);
  }

  function announcementRowMarkup(item, index, total) {
    return `<article class="announcement-item-row${item.is_active ? "" : " is-disabled"}" data-announcement-id="${esc(item.id)}">
      <button type="button" class="announcement-drag-handle" data-announcement-drag draggable="true" aria-label="Drag to reorder sentence">⠿</button>
      <input class="announcement-row-text" data-announcement-text type="text" maxlength="240" value="${esc(item.text)}" placeholder="Enter one announcement sentence">
      <select class="announcement-row-language" data-announcement-language aria-label="Announcement language">
        <option value="en"${item.language === "en" ? " selected" : ""}>English</option>
        <option value="ar"${item.language === "ar" ? " selected" : ""}>Arabic</option>
      </select>
      <label class="announcement-row-active"><input data-announcement-active type="checkbox"${item.is_active ? " checked" : ""}> Enabled</label>
      <div class="announcement-row-actions">
        <button type="button" data-announcement-action="up" aria-label="Move sentence up"${index === 0 ? " disabled" : ""}>↑</button>
        <button type="button" data-announcement-action="down" aria-label="Move sentence down"${index === total - 1 ? " disabled" : ""}>↓</button>
        <button type="button" class="announcement-delete" data-announcement-action="delete" aria-label="Delete sentence">×</button>
      </div>
    </article>`;
  }

  function renderAnnouncementList() {
    const list = $("#announcement-list");
    if (!list) return;
    list.innerHTML = state.announcements.length
      ? state.announcements.map((item, index) => announcementRowMarkup(item, index, state.announcements.length)).join("")
      : '<div class="empty"><strong>No announcements yet</strong>Add a sentence to begin building your storefront reel.</div>';
    renderAnnouncementPreview();
  }

  function showAnnouncementStatus(message, type = "info") {
    const status = $("#announcement-status");
    if (!status) return;
    status.textContent = message;
    status.classList.remove("hidden", "announcement-status-error", "announcement-status-info", "announcement-status-success");
    status.classList.add(type === "error" ? "announcement-status-error" : type === "success" ? "announcement-status-success" : "announcement-status-info");
  }

  async function loadAnnouncementBar() {
    try {
      const response = await fetch("/api/admin/announcements", { headers: await authHeaders() });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data.migrationRequired
          ? `${data.error || "Apply the Announcement Bar database migration."} (${data.migrationFile || "supabase/migrations/202612230004_announcement_bar_explicit_record_sync.sql"})`
          : data.error || `Could not load Announcement Bar (HTTP ${response.status}).`;
        throw Error(detail);
      }
      state.announcements = Array.isArray(data.announcements) ? data.announcements : [];
      state.deletedAnnouncementIds = [];
      state.announcementSettings = { ...state.announcementSettings, ...(data.settings || {}) };
      $("#announcement-duration").value = state.announcementSettings.duration_seconds;
      $("#announcement-direction").value = state.announcementSettings.direction;
      $("#announcement-animation").checked = state.announcementSettings.is_animated;
      $("#announcement-pause-hover").checked = state.announcementSettings.pause_on_hover;
      $("#announcement-status").classList.add("hidden");
      renderAnnouncementList();
    } catch (error) {
      showAnnouncementStatus(error.message || "Could not load Announcement Bar settings.", "error");
      renderAnnouncementList();
    }
  }

  function createAnnouncementId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, character => {
      const random = Math.random() * 16 | 0;
      return (character === "x" ? random : (random & 3 | 8)).toString(16);
    });
  }

  function addAnnouncement() {
    syncAnnouncementDraft();
    state.announcements.push({
      id: createAnnouncementId(),
      text: "",
      language: "en",
      is_active: true,
      display_order: state.announcements.length + 1
    });
    renderAnnouncementList();
    const input = $("#announcement-list .announcement-item-row:last-child [data-announcement-text]");
    input?.focus();
  }

  function updateAnnouncementPreview() {
    syncAnnouncementDraft();
    renderAnnouncementPreview();
  }

  function onAnnouncementInput(event) {
    syncAnnouncementDraft();
    const row = event.target.closest(".announcement-item-row");
    if (row) row.classList.toggle("is-disabled", !row.querySelector("[data-announcement-active]")?.checked);
    renderAnnouncementPreview();
  }

  function onAnnouncementAction(event) {
    const button = event.target.closest("[data-announcement-action]");
    if (!button || button.disabled) return;
    syncAnnouncementDraft();
    const row = button.closest(".announcement-item-row");
    const index = state.announcements.findIndex(item => item.id === row?.dataset.announcementId);
    const action = button.dataset.announcementAction;
    if (action === "delete" && index >= 0) {
      state.deletedAnnouncementIds.push(state.announcements[index].id);
      state.announcements.splice(index, 1);
    }
    if (action === "up" && index > 0) state.announcements.splice(index - 1, 0, state.announcements.splice(index, 1)[0]);
    if (action === "down" && index >= 0 && index < state.announcements.length - 1) state.announcements.splice(index + 1, 0, state.announcements.splice(index, 1)[0]);
    renderAnnouncementList();
  }

  function onAnnouncementDragStart(event) {
    const handle = event.target.closest("[data-announcement-drag]");
    const row = handle?.closest(".announcement-item-row");
    if (!row) return;
    syncAnnouncementDraft();
    state.announcementDragId = row.dataset.announcementId;
    row.classList.add("dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", state.announcementDragId);
    }
  }

  function onAnnouncementDragOver(event) {
    const row = event.target.closest(".announcement-item-row");
    if (!row || !state.announcementDragId) return;
    event.preventDefault();
    $$(".announcement-item-row").forEach(item => item.classList.toggle("drop-target", item === row));
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  }

  function onAnnouncementDrop(event) {
    const targetRow = event.target.closest(".announcement-item-row");
    if (!targetRow || !state.announcementDragId) return;
    event.preventDefault();
    const sourceIndex = state.announcements.findIndex(item => item.id === state.announcementDragId);
    const targetIndex = state.announcements.findIndex(item => item.id === targetRow.dataset.announcementId);
    if (sourceIndex >= 0 && targetIndex >= 0 && sourceIndex !== targetIndex) {
      const [moved] = state.announcements.splice(sourceIndex, 1);
      state.announcements.splice(targetIndex, 0, moved);
    }
    state.announcementDragId = null;
    renderAnnouncementList();
  }

  function clearAnnouncementDrag() {
    state.announcementDragId = null;
    $$(".announcement-item-row").forEach(row => row.classList.remove("dragging", "drop-target"));
  }

  async function saveAnnouncementBar() {
    if (state.announcementSaving) return;
    state.announcementSaving = true;
    syncAnnouncementDraft();
    const button = $("#announcement-save-btn");
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Saving...";
    try {
      const response = await fetch("/api/admin/announcements", {
        method: "PUT",
        headers: await authHeaders(),
        body: JSON.stringify({
          announcements: state.announcements,
          deletedAnnouncementIds: [...new Set(state.deletedAnnouncementIds)],
          settings: state.announcementSettings
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(data.error || `Could not save Announcement Bar (HTTP ${response.status}).`);

      const reloadResponse = await fetch("/api/admin/announcements", { headers: await authHeaders(), cache: "no-store" });
      const saved = await reloadResponse.json().catch(() => ({}));
      if (!reloadResponse.ok) throw Error(saved.error || `Changes were submitted, but saved announcements could not be reloaded (HTTP ${reloadResponse.status}).`);
      if (!Array.isArray(saved.announcements) || !saved.settings || typeof saved.settings !== "object") {
        throw Error("Changes were submitted, but the saved Announcement Bar response was invalid.");
      }
      state.announcements = saved.announcements;
      state.deletedAnnouncementIds = [];
      state.announcementSettings = { ...state.announcementSettings, ...(saved.settings || {}) };
      $("#announcement-duration").value = state.announcementSettings.duration_seconds;
      $("#announcement-direction").value = state.announcementSettings.direction;
      $("#announcement-animation").checked = state.announcementSettings.is_animated;
      $("#announcement-pause-hover").checked = state.announcementSettings.pause_on_hover;
      renderAnnouncementList();
      showAnnouncementStatus("Announcement Bar changes saved and published.", "success");
      toast("Announcement Bar saved.", "success");
    } catch (error) {
      showAnnouncementStatus(error.message || "Could not save Announcement Bar changes.", "error");
      toast(error.message || "Could not save Announcement Bar changes.", "error");
    } finally {
      state.announcementSaving = false;
      button.disabled = false;
      button.textContent = originalText;
    }
  }

  async function loadCategories() {
    let projected = [];
    try {
      // The central category table is the read model for the categories screen.
      // Its ten subcategory fields are kept in sync with the normalised rows by
      // database triggers.
      const { data, error } = await db
        .from("category")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("category_name", { ascending: true });
      if (error) throw error;
      projected = Array.isArray(data) ? data : [];
    } catch (error) {
      console.warn("Central category table unavailable, using compatibility view:", error.message);
    }

    if (projected.length) {
      state.categoryRows = projected;
      state.categories = projected.map(row => ({
        id: row.id,
        name: row.category_name,
        slug: row.slug,
        description: row.description || "",
        image_url: row.image_url || "",
        sort_order: Number(row.sort_order || 0),
        is_active: row.is_active !== false
      }));
      state.subcategories = [];
      projected.forEach(row => {
        const entries = Array.isArray(row.subcategory_ids) ? row.subcategory_ids.filter(Boolean) : [];
        if (entries.length) {
          entries.forEach((entry, index) => {
            if (!entry || !entry.name) return;
            state.subcategories.push({
              id: entry.id || (row.id + "::sub" + (index + 1)),
              name: entry.name,
              slug: entry.slug || slugify(entry.name),
              category_id: row.id,
              description: entry.description || "",
              image_url: entry.image_url || "",
              is_active: entry.is_active !== false,
              sort_order: Number(entry.sort_order ?? index * 10)
            });
          });
          return;
        }
        for (let index = 1; index <= 10; index += 1) {
          const name = String(row["subcategory_" + index] || "").trim();
          if (!name) continue;
          state.subcategories.push({
            id: row.id + "::sub" + index,
            name,
            slug: slugify(name),
            category_id: row.id,
            is_active: true,
            sort_order: index * 10,
            derived: true
          });
        }
      });
    } else {
      // Compatibility fallback for a database where the central table has not
      // been applied yet. Real category rows win; otherwise the shared
      // catalogue supplies the seven fixed collections.
      try {
        const { data, error } = await db.from("categories").select("*").order("sort_order", { ascending: true }).order("name", { ascending: true });
        if (error) throw error;
        state.categories = data || [];
        const { data: subs, error: subError } = await db.from("subcategories").select("*").order("sort_order", { ascending: true }).order("name", { ascending: true });
        state.subcategories = subError ? [] : (subs || []);
      } catch (error) {
        state.categories = [];
        state.subcategories = [];
        console.warn("Categories unavailable:", error.message);
      }
    }
    // The shared catalogue is authoritative whenever the database does not yet
    // contain real category rows. This also prevents a slower product query
    // from replacing the fixed seven collections with legacy product values.
    const hasRealCategories = state.categories.some(category => category
      && category.derived !== true && !isCanonicalId(category.id));
    if (!hasRealCategories) {
      state.categories = canonicalCategories();
      state.subcategories = canonicalSubcategories();
    }
    fillProductCategoryOptions();
  }

  const categorySlugOf = product => catalogue?.resolveCategory(product?.category)?.slug
    || String(product?.category || "").toLowerCase();
  const subcategorySlugOf = product => catalogue?.findSubcategory(product?.category, product?.attributes?.subcategory)?.slug
    || String(product?.attributes?.subcategory || "").toLowerCase();
  const categoryFor = product => state.categories.find(c => c.id === product.category_id)
    || state.categories.find(c => String(c.slug || "").toLowerCase() === categorySlugOf(product));
  const subcategoryFor = product => state.subcategories.find(s => s.id === product.subcategory_id)
    || state.subcategories.find(s => String(s.slug || "").toLowerCase() === subcategorySlugOf(product)
      && (!product.category_id || s.category_id === product.category_id));
  const categoryNameOf = product => categoryFor(product)?.name
    || catalogue?.resolveCategory(product?.category)?.name
    || product?.category || "Uncategorized";
  const subcategoryNameOf = product => subcategoryFor(product)?.name
    || catalogue?.findSubcategory(product?.category, product?.attributes?.subcategory)?.name
    || product?.attributes?.subcategory || "";
  const categoryProductCount = category => state.products.filter(p => p.category_id === category.id
    || (!p.category_id && categorySlugOf(p) === String(category.slug || "").toLowerCase())).length;
  const subcategoryProductCount = subcategory => state.products.filter(p => p.subcategory_id === subcategory.id
    || (!p.subcategory_id && subcategorySlugOf(p) === String(subcategory.slug || "").toLowerCase()
      && (!subcategory.category_id || p.category_id === subcategory.category_id))).length;
  const slugify = value => catalogue?.slugify(value)
    || String(value || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

  function formCategoryOptions() {
    // Labels and subcategory names come from the database when the category
    // tables are available, while the canonical slugs keep the storefront and
    // server validation on the same seven collections. Before the migrations
    // run, the shared catalogue is the complete fallback.
    // categories() intentionally returns flat category rows, so the
    // subcategory list must come from the canonical tree/subcategories. The
    // previous implementation read category.subcategories, which is undefined
    // on those rows, leaving the admin subcategory dropdown permanently empty.
    const canonical = canonicalCategories();
    const canonicalSubs = canonicalSubcategories();
    const tree = Array.isArray(catalogue?.CATEGORY_TREE) ? catalogue.CATEGORY_TREE : [];
    const realCategories = (state.categories || []).filter(category => category
      && category.derived !== true && !isCanonicalId(category.id));
    return canonical.map(category => {
      const real = realCategories.find(candidate => catalogue?.resolveCategory(candidate.slug || candidate.name)?.slug === category.slug);
      const realSubcategories = real
        ? (state.subcategories || []).filter(sub => sub && sub.derived !== true && !isCanonicalId(sub.id) && sub.category_id === real.id)
        : [];
      const treeSubs = tree.find(entry => entry.slug === category.slug)?.subcategories || [];
      const baseSubcategories = treeSubs.length
        ? treeSubs.map(sub => ({ slug: sub.slug, name: sub.name, sort_order: sub.sort_order }))
        : canonicalSubs.filter(sub => sub.category_slug === category.slug);
      return {
        ...category,
        name: real?.name || category.name,
        subcategories: baseSubcategories.map(subcategory => {
          const match = realSubcategories.find(candidate =>
            catalogue?.findSubcategory(category.slug, candidate.slug || candidate.name)?.slug === subcategory.slug);
          return match ? { ...subcategory, name: match.name || subcategory.name } : subcategory;
        })
      };
    });
  }

  function fillProductCategoryOptions(selectedCategory = "", selectedSubcategory = "") {
    const catSelect = $("#product-form [name=category]");
    const subSelect = $("#product-form [name=subcategory]");
    if (!catSelect || !subSelect) return;
    const categories = formCategoryOptions();
    if (!categories.length) {
      catSelect.innerHTML = `<option value="">Category catalogue unavailable</option>`;
      subSelect.innerHTML = `<option value="">Category catalogue unavailable</option>`;
      subSelect.disabled = true;
      return;
    }
    catSelect.innerHTML = `<option value="">Select a category</option>` + categories
      .map(c => `<option value="${esc(c.slug)}">${esc(c.name)}</option>`).join("");
    catSelect.value = categories.some(c => c.slug === selectedCategory) ? selectedCategory : "";
    fillProductSubcategoryOptions(catSelect.value, selectedSubcategory);
  }

  function fillProductSubcategoryOptions(categorySlug, selected = "") {
    const subSelect = $("#product-form [name=subcategory]");
    if (!subSelect) return;
    const category = formCategoryOptions().find(candidate => candidate.slug === categorySlug)
      || (catalogue?.resolveCategory(categorySlug) ? { ...catalogue.resolveCategory(categorySlug) } : null);
    const subs = category?.subcategories || [];
    if (!category) {
      subSelect.innerHTML = `<option value="">Select a category first</option>`;
    } else if (!subs.length) {
      subSelect.innerHTML = `<option value="">Not applicable for ${esc(category.name)}</option>`;
    } else {
      subSelect.innerHTML = `<option value="">Select a subcategory</option>` + subs
        .map(sub => `<option value="${esc(sub.slug)}">${esc(sub.name)}</option>`).join("");
    }
    const match = subs.find(sub => sub.slug === selected || catalogue?.slugify(sub.name) === catalogue?.slugify(selected));
    subSelect.value = match?.slug || "";
    subSelect.disabled = !category || !subs.length;
    subSelect.required = Boolean(category && subs.length);
  }

  async function loadProducts() {
    const { data, error } = await db.from("products").select("*").order("created_at", { ascending: false });
    if (error) { toast("Could not load products: " + error.message, "error"); return; }
    state.products = data || [];
    deriveCategoriesFromProducts();
  }

  // The shared catalogue always supplies the exact seven categories. Only use
  // legacy product values if the catalogue script failed to load entirely.
  function deriveCategoriesFromProducts() {
    if (catalogue) return;
    const pretty = value => String(value || "").replace(/[-_]+/g, " ").replace(/\b\w/g, char => char.toUpperCase()).trim();
    if (!state.categories.length) {
      const seen = new Map();
      (state.products || []).forEach(product => {
        const name = String(product.category || "").trim();
        const slug = slugify(name);
        if (!slug || seen.has(slug)) return;
        seen.set(slug, { id: "derived-" + slug, slug, name: pretty(name), is_active: true, derived: true });
      });
      state.categories = [...seen.values()];
    }
    if (!state.subcategories.length) {
      const subs = new Map();
      (state.products || []).forEach(product => {
        const subName = String(product.attributes?.subcategory || "").trim();
        const catSlug = slugify(product.category || "");
        if (!subName || !catSlug) return;
        const key = catSlug + "|" + slugify(subName);
        if (subs.has(key)) return;
        subs.set(key, { id: "derived-" + key, slug: slugify(subName), name: pretty(subName), category_id: "derived-" + catSlug, is_active: true, derived: true });
      });
      state.subcategories = [...subs.values()];
    }
    if (typeof fillProductCategoryOptions === "function") fillProductCategoryOptions();
  }
  async function loadOrders() {
    try {
      const res = await fetch("/api/admin/orders", { headers: await authHeaders() });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Unable to load orders");
      state.orders = data.orders || [];
    } catch (e) { console.warn(e); toast("Orders unavailable: " + e.message, "error"); state.orders = state.orders || []; }
    renderOrders(); renderDashboard();
  }
  async function loadShipping() {
    try {
      const res = await fetch("/api/shipping-settings"); const data = await res.json(); if (!res.ok) throw Error(data.error || "Unable to load shipping");
      state.shipping = data.settings || null; fillShippingForm();
    } catch (e) { console.warn(e); }
  }

  /* ------------------------------------------------------------------ */
  /* AI image provider settings                                          */
  /* ------------------------------------------------------------------ */
  async function loadAiSettings() {
    try {
      const res = await fetch("/api/admin/ai-settings", { headers: await authHeaders() });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Unable to load AI settings.");
      state.ai = data;
      fillAiSettingsForm();
    } catch (e) {
      console.warn(e);
      const list = $("#ai-status-list");
      if (list) list.innerHTML = `<div class="list-item"><div><strong>AI settings unavailable</strong><div class="meta">${esc(e.message || "Check the server and try again.")}</div></div><span class="pill">Offline</span></div>`;
      const pill = $("#ai-configured-pill"); if (pill) pill.textContent = "Unavailable";
    }
  }

  function aiProviderInfo(id) {
    return (state.ai?.providers || []).find(item => item.id === id) || null;
  }

  function fillAiSettingsForm() {
    const settings = state.ai?.settings;
    if (!settings) return;
    const provider = ["auto", "pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"].includes(settings.provider) ? settings.provider : "auto";
    const select = $("#ai-provider"); if (select) select.value = provider;
    const modelInput = $("#ai-model");
    const model = provider === "auto" ? "" : (settings.models?.[provider] || AI_MODEL_DEFAULTS[provider] || "");
    if (modelInput) {
      modelInput.value = model;
      modelInput.placeholder = provider === "auto" ? "Automatic (free providers)" : (AI_MODEL_DEFAULTS[provider] || "Model name");
    }
    const keyInput = $("#ai-api-key"); if (keyInput) keyInput.value = "";
    const clear = $("#ai-clear-key"); if (clear) clear.checked = false;
    updateAiFormAvailability(provider);
    renderAiStatus();
    renderAiDashboard();
  }

  function updateAiFormAvailability(provider) {
    const keyInfo = state.ai?.settings?.keys?.[provider];
    const keyInput = $("#ai-api-key");
    const clear = $("#ai-clear-key");
    const modelInput = $("#ai-model");
    const hint = $("#ai-model-hint");
    if (hint) hint.textContent = AI_MODEL_HINTS[provider] || "";
    if (modelInput) {
      modelInput.disabled = provider === "auto" || provider === "meltflex" || provider === "cloudflare";
      if (provider === "auto") modelInput.value = "";
    }
    if (keyInput) {
      // Pollinations Classic is keyless by design; auto can route to two
      // providers, so keys must be saved against a specific provider.
      keyInput.disabled = provider === "auto" || provider === "pollinations" || provider === "fal" || provider === "cloudflare";
      keyInput.placeholder = provider === "stablehorde"
        ? (keyInfo?.anonymous ? "Optional: use the free anonymous queue" : "Leave blank to keep the saved free key")
        : provider === "gemini"
          ? "Leave blank to keep the saved Gemini key"
          : provider === "meltflex"
            ? "Leave blank to keep the saved MeltFlex key"
            : provider === "fal"
              ? "Set FAL_KEY in server/.env"
              : provider === "cloudflare"
                ? "Set Cloudflare account ID and API token in server/.env"
              : "No API key needed for this free provider";
    }
    if (clear) {
      clear.disabled = !keyInfo || keyInfo.source !== "admin" || provider === "auto" || provider === "pollinations" || provider === "fal" || provider === "cloudflare";
      clear.checked = false;
    }
    const pill = $("#ai-configured-pill");
    if (pill) {
      const info = provider === "auto" ? { configured: true } : aiProviderInfo(provider);
      pill.textContent = info?.configured ? "Ready" : "Needs configuration";
    }
  }

  function renderAiStatus() {
    const list = $("#ai-status-list");
    if (!list || !state.ai) return;
    const settings = state.ai.settings || {};
    const rows = ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"].map(id => {
      const info = aiProviderInfo(id) || {};
      const key = settings.keys?.[id] || {};
      const usage = state.ai.usage?.[id] || {};
      const keyLabel = key.anonymous
        ? "Free anonymous queue"
        : key.hasKey
          ? (id === "fal" ? "Server environment key configured" : id === "cloudflare" ? "Server environment token configured" : `Key saved ${key.hint || ""}`.trim())
          : (key.required ? "No key saved" : "No key needed");
      const generated = Number(usage.generated || 0);
      const creditsUsed = Number(usage.creditsUsed || 0);
      const stateLabel = info.configured ? "Ready" : id === "cloudflare" ? "Needs configuration" : "Needs key";
      return `<div class="list-item"><div><strong>${esc(info.label || id)}</strong><div class="meta">${esc(keyLabel)} · ${esc(info.freeTier || "")}${generated ? ` · ${generated} image${generated === 1 ? "" : "s"} generated this session` : ""}${creditsUsed ? ` · ${creditsUsed} credits used this session` : ""}</div></div><span class="pill">${stateLabel}</span></div>`;
    });
    list.innerHTML = rows.join("") + `<div class="list-item"><div><strong>Active routing</strong><div class="meta">${settings.provider === "auto" ? "Text-to-image: Pollinations · Photo edits: Stable Horde · No paid fallback" : `Selected provider: ${esc(settings.provider || "auto")}`}</div></div><span class="pill">Server-side</span></div>`;
  }

  function aiCapabilityLabel(info) {
    const parts = [];
    if (info.supportsTextToImage) parts.push("T2I");
    if (info.supportsImageToImage) parts.push("I2I");
    return parts.length ? parts.join(" + ") : "Chat only";
  }

  function renderAiDashboard() {
    const routing = $("#ai-dashboard-routing");
    const providers = $("#ai-dashboard-providers");
    const recent = $("#ai-dashboard-recent");
    if (!state.ai) return;
    const routes = state.ai.routes || {};
    const chat = state.ai.chat || {};
    const usage = state.ai.usage || {};
    const logging = state.ai.logging || {};

    if (routing) {
      const t2i = routes.textToImage || "None";
      const i2i = routes.imageToImage || "None";
      const chatLabel = chat.configured
        ? `${esc(chat.provider)} · ${esc(chat.model || "configured model")}${chat.freeTier ? " · free tier" : " · paid account"}`
        : "Not configured";
      routing.innerHTML = [
        `<div class="list-item"><div><strong>Text-to-image</strong><div class="meta">${esc(t2i)}</div></div><span class="pill">${routes.textToImage === "pollinations" ? "Free, keyless" : "Server-side"}</span></div>`,
        `<div class="list-item"><div><strong>Photo editing / image-to-image</strong><div class="meta">${esc(i2i)}</div></div><span class="pill">${routes.imageToImage === "stablehorde" ? "Free queue" : "Server-side"}</span></div>`,
        `<div class="list-item"><div><strong>Chat assistant</strong><div class="meta">${chatLabel}</div></div><span class="pill">${chat.configured ? (chat.geminiKeyConfigured ? "Gemini" : "OpenAI") : "Optional"}</span></div>`,
        `<div class="list-item"><div><strong>Usage log</strong><div class="meta">${logging.enabled ? `${Number(logging.total || 0)} recorded request${Number(logging.total || 0) === 1 ? "" : "s"} · ${Number(logging.errors || 0)} error${Number(logging.errors || 0) === 1 ? "" : "s"}` : "File logging disabled; showing this server session only."}</div></div><span class="pill">${logging.enabled ? "On disk" : "Session"}</span></div>`
      ].join("");
    }

    if (providers) {
      const ids = ["pollinations", "stablehorde", "gemini", "meltflex", "fal", "cloudflare"];
      providers.innerHTML = ids.map(id => {
        const info = aiProviderInfo(id) || {};
        const stats = usage[id] || {};
        const generated = Number(stats.generated || 0);
        const failed = Number(stats.failed || 0);
        const lastError = stats.lastError;
        const details = [
          aiCapabilityLabel(info),
          info.model ? `Model: ${info.model}` : "",
          info.freeTier || "",
          generated ? `${generated} generated` : "",
          failed ? `${failed} failed` : "",
          lastError?.category ? `Last error: ${lastError.category}` : ""
        ].filter(Boolean).map(esc).join(" · ");
        const pill = info.configured ? (info.free ? "Free / ready" : "Ready / paid") : id === "cloudflare" ? "Needs configuration" : "Needs key";
        return `<div class="list-item"><div><strong>${esc(info.label || id)}</strong><div class="meta">${details}</div></div><span class="pill">${pill}</span></div>`;
      }).join("");
    }

    if (recent) {
      const events = Array.isArray(logging.recent) ? logging.recent : [];
      if (!events.length) {
        recent.innerHTML = `<div class="list-item"><div><strong>No AI activity recorded yet</strong><div class="meta">Generate an image or send a chat request to populate this experimental log.</div></div><span class="pill">Empty</span></div>`;
      } else {
        recent.innerHTML = events.map(event => {
          const when = event.at ? new Date(event.at).toLocaleString("en-GB") : "Unknown time";
          const status = event.outcome === "error" ? `Error${event.category ? ` · ${event.category}` : ""}` : "Success";
          const timing = Number(event.durationMs || 0) ? ` · ${(Number(event.durationMs) / 1000).toFixed(1)}s` : "";
          const model = event.model ? ` · ${event.model}` : "";
          return `<div class="list-item"><div><strong>${esc(event.surface || "request")} · ${esc(event.provider || "provider")}</strong><div class="meta">${esc(when)}${esc(model)} · ${esc(status)}${timing}</div></div><span class="pill">${event.outcome === "error" ? "Failed" : "OK"}</span></div>`;
        }).join("");
      }
    }
  }

  function onAiProviderChange() {
    const provider = $("#ai-provider")?.value || "auto";
    const settings = state.ai?.settings;
    if (settings) {
      const modelInput = $("#ai-model");
      if (modelInput) {
        modelInput.value = provider === "auto" ? "" : (settings.models?.[provider] || AI_MODEL_DEFAULTS[provider] || "");
      }
    }
    updateAiFormAvailability(provider);
    const result = $("#ai-test-result"); if (result) result.textContent = "";
  }

  async function saveAiSettingsForm(event) {
    event.preventDefault();
    const provider = $("#ai-provider")?.value || "auto";
    const payload = {
      provider,
      model: provider === "auto" || provider === "meltflex" || provider === "cloudflare" ? "" : ($("#ai-model")?.value || "").trim(),
      apiKey: $("#ai-api-key")?.value || "",
      clearKey: Boolean($("#ai-clear-key")?.checked)
    };
    const button = event.submitter || $("#ai-settings-form button[type=submit]");
    if (button) button.disabled = true;
    try {
      const res = await fetch("/api/admin/ai-settings", {
        method: "PUT",
        headers: await authHeaders(),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Unable to save AI settings.");
      state.ai = data;
      fillAiSettingsForm();
      const keyInput = $("#ai-api-key"); if (keyInput) keyInput.value = "";
      const result = $("#ai-test-result"); if (result) result.textContent = "Settings saved. Keys stay on the server.";
      toast("AI image settings saved.", "success");
    } catch (e) {
      toast(e.message || "Unable to save AI settings.", "error");
      const result = $("#ai-test-result"); if (result) result.textContent = e.message || "Unable to save AI settings.";
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function testAiConnection() {
    if (!state.ai) return;
    const provider = $("#ai-provider")?.value || "auto";
    const model = provider === "auto" || provider === "meltflex" || provider === "cloudflare" ? "" : ($("#ai-model")?.value || "").trim();
    const apiKey = $("#ai-api-key")?.value || "";
    const button = $("#ai-test-btn");
    const result = $("#ai-test-result");
    if (button) { button.disabled = true; button.textContent = "Testing..."; }
    if (result) { result.textContent = "Contacting the selected provider..."; result.style.color = ""; }
    try {
      const res = await fetch("/api/admin/ai-settings/test", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ provider, model, apiKey })
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "The connection test failed.");
      const info = data.result || {};
      const details = [info.message];
      if (Number.isFinite(Number(info.workers))) details.push(`${info.workers} workers online.`);
      if (Number.isFinite(Number(info.queuedRequests))) details.push(`${info.queuedRequests} queued requests.`);
      if (Number.isFinite(Number(info.kudos))) details.push(`${info.kudos} kudos.`);
      if (result) { result.textContent = details.filter(Boolean).join(" "); result.style.color = "#2f6b3a"; }
      toast("Provider connection verified.", "success");
    } catch (e) {
      if (result) { result.textContent = e.message || "The connection test failed."; result.style.color = "#a33a2b"; }
      toast(e.message || "The connection test failed.", "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = "Test connection"; }
    }
  }

  function renderAll() { renderDashboard(); renderProducts(); renderCategories(); renderOrders(); renderCustomers(); renderInventory(); renderAnalytics(); renderPayments(); fillCategoryFilter(); }
  /* DASHBOARD */
  function renderDashboard() {
    const products = state.products, orders = state.orders;
    const active = products.filter(p => p.is_active).length;
    const inactive = products.length - active;
    const pendingOrders = orders.filter(o => ["pending", "confirmed", "processing"].includes(String(o.status || "").toLowerCase())).length;
    const completedOrders = orders.filter(o => ["delivered", "completed"].includes(String(o.status || "").toLowerCase())).length;
    const paidOrders = orders.filter(o => String(o.payment_status || "").toLowerCase() === "paid");
    const sales = paidOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    const inventory = products.reduce((sum, p) => sum + stockOf(p), 0);
    const low = products.filter(p => { const s = stockOf(p); return s > 0 && s <= 5; }).length;
    const out = products.filter(p => stockOf(p) <= 0).length;
    $("#stat-products").textContent = products.length; $("#stat-products-active").textContent = active; $("#stat-products-inactive").textContent = inactive;
    $("#stat-orders").textContent = orders.length; $("#stat-orders-pending").textContent = pendingOrders; $("#stat-orders-completed").textContent = completedOrders;
    $("#stat-sales").textContent = money(sales); $("#stat-sales-count").textContent = paidOrders.length;
    $("#stat-inventory").textContent = inventory.toLocaleString(); $("#stat-low-stock").textContent = low; $("#stat-out-stock").textContent = out;

    renderChart("#sales-chart", buildDateSeries(orders.filter(o => o.payment_status === "paid"), o => Number(o.total || 0), true), "EGP");
    renderChart("#orders-chart", buildDateSeries(orders, () => 1, true), "orders", true);

    const recent = [...orders].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 6);
    $("#recent-orders-body").innerHTML = recent.length ? recent.map(o => `<tr><td><strong>${esc(o.order_number || "#" + String(o.id).slice(0, 8))}</strong></td><td>${esc(o.customer_name || "Customer")}</td><td>${money(o.total)}</td><td><span class="badge ${statusBadge(o.status)}">${esc(orderStatusLabel(orderStatusKey(o.status)))}</span></td></tr>`).join("") : `<tr><td colspan="4"><div class="empty"><strong>No orders yet</strong>Orders will appear here when customers place them.</div></td></tr>`;

    const best = getBestSellers().slice(0, 5);
    $("#best-sellers").innerHTML = best.length ? best.map(b => `<div class="list-item"><div><strong>${esc(b.name)}</strong><div class="meta">${b.qty} units sold</div></div><span class="pill">${money(b.revenue)}</span></div>`).join("") : `<div class="empty"><strong>No sales data yet</strong>Best sellers will appear after paid orders.</div>`;

    const lowList = products.filter(p => stockOf(p) <= 5).sort((a, b) => stockOf(a) - stockOf(b)).slice(0, 6);
    $("#low-stock-list").innerHTML = lowList.length ? lowList.map(p => { const st = stockStatus(p); return `<div class="list-item"><div><strong>${esc(p.name)}</strong><div class="meta">${esc(p.category || "Uncategorized")}</div></div><span class="badge ${st.badge}">${stockOf(p)} ${st.key === "out" ? "out" : "left"}</span></div>`; }).join("") : `<div class="empty"><strong>Inventory looks healthy</strong>No low-stock products right now.</div>`;

    const activity = [];
    orders.slice(0, 4).forEach(o => activity.push({ date: o.created_at, text: `Order ${o.order_number || "#" + String(o.id).slice(0, 8)} placed by ${o.customer_name || "customer"}`, pill: orderStatusLabel(orderStatusKey(o.status)) }));
    products.slice(0, 3).forEach(p => activity.push({ date: p.updated_at || p.created_at, text: `Product "${p.name}" ${p.updated_at && p.updated_at !== p.created_at ? "updated" : "added"}`, pill: p.is_active ? "Active" : "Inactive" }));
    activity.sort((a, b) => new Date(b.date) - new Date(a.date));
    $("#activity-list").innerHTML = activity.length ? activity.slice(0, 6).map(a => `<div class="list-item"><div><strong>${esc(a.text)}</strong><div class="meta">${fmtDateTime(a.date)}</div></div><span class="pill">${esc(a.pill)}</span></div>`).join("") : `<div class="empty"><strong>No recent activity</strong>Activity will appear here.</div>`;
  }

  function statusBadge(s) { const k = orderStatusKey(s); return { pending: "warn", confirmed: "warn", processing: "warn", shipped: "ok", completed: "ok", cancelled: "danger", refunded: "neutral" }[k] || "neutral"; }
  function buildDateSeries(items, valueFn, fillRecent = false) {
    const map = new Map();
    items.forEach(i => { const d = new Date(i.created_at); if (isNaN(d)) return; const key = d.toISOString().slice(0, 10); map.set(key, (map.get(key) || 0) + valueFn(i)); });
    let keys = [...map.keys()].sort();
    if (fillRecent) {
      const days = 7; const out = []; const now = new Date();
      for (let i = days - 1; i >= 0; i--) { const d = new Date(now); d.setDate(now.getDate() - i); const k = d.toISOString().slice(0, 10); out.push({ key: k, label: d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }), value: map.get(k) || 0 }); }
      if (keys.length) return out;
    }
    keys = keys.slice(-7);
    return keys.map(k => { const d = new Date(k); return { key: k, label: d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }), value: map.get(k) || 0 }; });
  }
  function renderChart(sel, series, unit, alt = false) {
    const el = $(sel); if (!el) return;
    if (!series.length || series.every(s => s.value === 0)) { el.innerHTML = `<div class="empty" style="width:100%"><strong>No data available</strong>Chart data will appear when records exist.</div>`; return; }
    const max = Math.max(...series.map(s => s.value), 1);
    el.innerHTML = series.map(s => `<div class="bar-col"><div class="bar-val">${unit === "EGP" ? Number(s.value).toLocaleString("en-US", { maximumFractionDigits: 0 }) : s.value}</div><div class="bar-track"><div class="bar ${alt ? "alt" : ""}" style="height:${Math.max(4, (s.value / max) * 100)}%"></div></div><div class="bar-label">${esc(s.label)}</div></div>`).join("");
  }
  function getBestSellers() {
    const map = new Map();
    state.orders.forEach(o => (o.order_items || []).forEach(it => {
      const key = it.product_id || it.product_name; const prev = map.get(key) || { name: it.product_name || key || "Product", qty: 0, revenue: 0 };
      prev.qty += Number(it.quantity || 0); prev.revenue += Number(it.unit_price || 0) * Number(it.quantity || 0); map.set(key, prev);
    }));
    return [...map.values()].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue);
  }
  /* PRODUCTS */
  function fillCategoryFilter() {
    const names = [];
    [...state.categories]
      .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.name || "").localeCompare(String(b.name || "")))
      .forEach(category => { if (category?.name && !names.includes(category.name)) names.push(category.name); });
    [...new Set(state.products.map(categoryNameOf).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
      .forEach(name => { if (!names.includes(name)) names.push(name); });
    const sel = $("#filter-category"); const cur = sel.value;
    sel.innerHTML = `<option value="">All categories</option>` + names.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    sel.value = names.includes(cur) ? cur : "";
  }
  function filteredProducts() {
    const q = ($("#product-search").value || "").toLowerCase().trim();
    const cat = $("#filter-category").value;
    const avail = $("#filter-availability").value;
    const status = $("#filter-status").value;
    const sort = $("#sort-products").value;
    let list = state.products.filter(p => {
      const txt = `${p.name || ""} ${skuOf(p)} ${p.category || ""} ${categoryNameOf(p)} ${subcategoryNameOf(p)} ${sizeTextOf(p)} ${p.description || ""}`.toLowerCase();
      if (q && !txt.includes(q)) return false;
      if (cat && categoryNameOf(p) !== cat) return false;
      const st = stockStatus(p).key;
      if (avail && st !== avail) return false;
      if (status === "active" && !p.is_active) return false;
      if (status === "inactive" && p.is_active) return false;
      return true;
    });
    list.sort((a, b) => {
      if (sort === "price-asc") return Number(a.price) - Number(b.price);
      if (sort === "price-desc") return Number(b.price) - Number(a.price);
      if (sort === "stock-asc") return stockOf(a) - stockOf(b);
      if (sort === "stock-desc") return stockOf(b) - stockOf(a);
      if (sort === "name") return String(a.name || "").localeCompare(String(b.name || ""));
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    });
    return list;
  }
  function renderProducts() {
    fillCategoryFilter();
    const list = filteredProducts();
    const total = Math.max(1, Math.ceil(list.length / state.perPage));
    state.page = Math.min(state.page, total);
    const start = (state.page - 1) * state.perPage;
    const pageItems = list.slice(start, start + state.perPage);
    $("#products-body").innerHTML = pageItems.length ? pageItems.map(p => {
      const st = stockStatus(p);
      return `<tr>
        <td><div style="display:flex;align-items:center;gap:12px"><img class="thumb" src="${esc(p.image_url || (p.images || [])[0] || "")}" alt="" onerror="this.style.visibility='hidden'"><div><strong>${esc(p.name)}</strong><div class="muted" style="font-size:.78rem">${skuOf(p) ? "SKU " + esc(skuOf(p)) : "SKU assigned on save"}</div></div></div></td>
        <td>${esc(categoryNameOf(p))}${subcategoryNameOf(p) ? `<div class="muted" style="font-size:.75rem">${esc(subcategoryNameOf(p))}</div>` : ""}</td><td>${money(p.price)}</td>
        <td><span class="badge ${st.badge}">${stockOf(p)}</span></td>
        <td><span class="badge ${p.is_active ? "ok" : "neutral"}">${p.is_active ? "Active" : "Inactive"}</span></td>
        <td>${fmtDate(p.created_at)}</td>
        <td><div class="actions"><button class="action-btn" data-view="${esc(p.id)}">View</button><button class="action-btn" data-edit="${esc(p.id)}">Edit</button><button class="action-btn danger" data-delete="${esc(p.id)}">Delete</button></div></td>
      </tr>`;
    }).join("") : `<tr><td colspan="7"><div class="empty"><strong>No products found</strong>Try adjusting your search or filters.</div></td></tr>`;
    renderPagination("#products-pagination", total, state.page, p => { state.page = p; renderProducts(); });
  }
  function renderPagination(sel, total, current, onGo) {
    const el = $(sel); if (!el) return; if (total <= 1) { el.innerHTML = ""; return; }
    let html = `<button ${current === 1 ? "disabled" : ""} data-p="${current - 1}">Prev</button>`;
    for (let i = 1; i <= total; i++) { if (i === 1 || i === total || Math.abs(i - current) <= 1) html += `<button class="${i === current ? "active" : ""}" data-p="${i}">${i}</button>`; else if (Math.abs(i - current) === 2) html += `<span class="muted">…</span>`; }
    html += `<button ${current === total ? "disabled" : ""} data-p="${current + 1}">Next</button>`;
    el.innerHTML = html; $$("button[data-p]", el).forEach(b => b.addEventListener("click", () => onGo(Number(b.dataset.p))));
  }

  function syncProductSkuDisplay(sku) {
    const skuField = $("#product-sku-field");
    const skuInput = $("#product-sku-display");
    if (skuField && skuInput) {
      // SKU is assigned by the database and is never editable in the dashboard.
      skuField.hidden = !sku;
      skuInput.value = sku || "";
    }
  }
  function resetProductForm() {
    const f = $("#product-form"); f.reset(); $("#editing-original-id").value = "";
    f.elements.is_active.value = "true";
    fillProductCategoryOptions();
    f.elements.size_text.value = "";
    syncProductSkuDisplay("");
    setMainImagePreview("");
    setMainImageRemoved(false);
    renderSizeVariants([]);
    renderColorVariants([]);
    $("#save-product-btn").textContent = "Save product"; $("#product-preview").innerHTML = "";
  }
  /* Colour variations ----------------------------------------------------- */
  function normaliseColorVariants(product) {
    const attrs = product?.attributes || {};
    const structured = Array.isArray(attrs.color_variants) ? attrs.color_variants : [];
    if (structured.length) {
      return structured.map(item => ({
        name: String(item?.name || ""),
        hex: /^#[0-9a-f]{6}$/i.test(String(item?.hex || "")) ? item.hex : "#b99a75",
        sku: String(item?.sku || ""),
        image: String(item?.image || ""),
        images: Array.isArray(item?.images) ? item.images.map(String) : [],
        active: item?.active !== false
      }));
    }
    // Older products only stored {name, hex}. Keep them editable as empty
    // image variants so the admin can add colour-specific photography.
    return (Array.isArray(attrs.colors) ? attrs.colors : []).map(item => ({
      name: String(item?.name || ""),
      hex: /^#[0-9a-f]{6}$/i.test(String(item?.hex || "")) ? item.hex : "#b99a75",
      sku: "", image: "", images: [], active: true
    }));
  }
  function colorVariantRow(variant = {}) {
    const value = {
      name: variant.name || "", hex: /^#[0-9a-f]{6}$/i.test(String(variant.hex || "")) ? variant.hex : "#b99a75",
      sku: variant.sku || "", image: variant.image || "",
      images: Array.isArray(variant.images) ? variant.images.join("\n") : "",
      active: variant.active !== false
    };
    const row = document.createElement("div");
    row.className = "color-variant-row"; row.setAttribute("data-color-row", "");
    row.innerHTML = `
      <div class="cv-head"><span class="cv-swatch" data-cv-swatch style="background:${esc(value.hex)}"></span><strong>Colour variation</strong><button type="button" class="cv-remove" data-cv-remove aria-label="Remove colour variation">Remove</button></div>
      <div class="cv-grid">
        <label class="field">Colour name<input data-cv-name value="${esc(value.name)}" placeholder="e.g. Sand"></label>
        <label class="field">Swatch colour<input data-cv-hex type="color" value="${esc(value.hex)}"></label>
        <label class="field">Colour SKU (optional)<input data-cv-sku value="${esc(value.sku)}" placeholder="Optional variation SKU"></label>
        <label class="field cv-check"><input data-cv-active type="checkbox" ${value.active ? "checked" : ""}> Active on the storefront</label>
        <label class="field span-2">Main image for this colour (URL)<input data-cv-image type="url" value="${esc(value.image)}" placeholder="https://..."></label>
        <label class="field span-2">…or upload the main colour image<input data-cv-image-file type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label class="field span-4">Additional colour images (one URL per line, max 6)<textarea data-cv-images placeholder="https://...">${esc(value.images)}</textarea></label>
        <label class="field span-4">…or upload additional colour images<input data-cv-images-files type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      </div>`;
    return row;
  }
  function renderColorVariants(variants) {
    const wrap = $("#color-variants"); if (!wrap) return;
    wrap.innerHTML = "";
    const list = Array.isArray(variants) ? variants : [];
    list.forEach(variant => wrap.appendChild(colorVariantRow(variant)));
    syncColorVariantsPayload();
  }
  function addColorVariant(variant) {
    const wrap = $("#color-variants"); if (!wrap) return;
    wrap.appendChild(colorVariantRow(variant || {}));
    syncColorVariantsPayload();
    const name = wrap.lastElementChild?.querySelector("[data-cv-name]");
    if (name) name.focus();
  }
  function readColorVariantRow(row) {
    const name = String(row.querySelector("[data-cv-name]")?.value || "").trim();
    const hex = String(row.querySelector("[data-cv-hex]")?.value || "").trim();
    if (!name) throw Error("Every colour variation needs a colour name.");
    if (!/^#[0-9a-f]{6}$/i.test(hex)) throw Error(`Choose a valid swatch colour for “${name}”.`);
    const images = String(row.querySelector("[data-cv-images]")?.value || "")
      .split(/\r?\n/).map(item => item.trim()).filter(Boolean);
    if (images.length > 6) throw Error(`“${name}” can have at most 6 additional colour images.`);
    return {
      name,
      hex: hex.toLowerCase(),
      sku: String(row.querySelector("[data-cv-sku]")?.value || "").trim().slice(0, 80),
      image: String(row.querySelector("[data-cv-image]")?.value || "").trim(),
      images,
      active: Boolean(row.querySelector("[data-cv-active]")?.checked)
    };
  }
  function collectColorVariants() {
    const rows = $$("#color-variants [data-color-row]");
    const seen = new Set();
    return rows.map(row => {
      const variant = readColorVariantRow(row);
      const key = variant.name.toLowerCase();
      if (seen.has(key)) throw Error(`The colour “${variant.name}” is used more than once.`);
      seen.add(key);
      return variant;
    });
  }
  function syncColorVariantsPayload() {
    const hidden = $("#color-variants-json"); if (!hidden) return;
    try {
      const rows = $$("#color-variants [data-color-row]");
      hidden.value = JSON.stringify(rows.map(row => ({
        name: row.querySelector("[data-cv-name]")?.value || "",
        hex: row.querySelector("[data-cv-hex]")?.value || "",
        sku: row.querySelector("[data-cv-sku]")?.value || "",
        image: row.querySelector("[data-cv-image]")?.value || "",
        images: String(row.querySelector("[data-cv-images]")?.value || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean),
        active: Boolean(row.querySelector("[data-cv-active]")?.checked)
      })));
    } catch { /* ignore preview-time rows */ }
  }
  /* Size variations with individual dimensions and prices ---------------- */
  function normaliseSizeVariants(product) {
    const attrs = product?.attributes || {};
    const structured = (Array.isArray(product?.size_variants) && product.size_variants.length)
      ? product.size_variants
      : (Array.isArray(attrs.size_variants) ? attrs.size_variants : []);
    if (structured.length) {
      return structured.map(item => ({
        id: String(item?.id || uid()),
        label: String(item?.label || item?.name || ""),
        width_cm: item?.width_cm === null || item?.width_cm === undefined || item?.width_cm === "" ? null : Number(item.width_cm),
        depth_cm: item?.depth_cm === null || item?.depth_cm === undefined || item?.depth_cm === "" ? null : Number(item.depth_cm),
        height_cm: item?.height_cm === null || item?.height_cm === undefined || item?.height_cm === "" ? null : Number(item.height_cm),
        price: item?.price === null || item?.price === undefined || item?.price === "" ? Number(product?.price || 0) : Number(item.price),
        available: item?.available !== false
      }));
    }
    // Legacy products only stored size labels. Keep them editable as rows using
    // the product's current base price until the admin gives them own prices.
    return (Array.isArray(attrs.sizes) ? attrs.sizes : []).map(label => ({
      id: uid(), label: String(label || ""), width_cm: null, depth_cm: null, height_cm: null,
      price: Number(product?.price || 0), available: true
    })).filter(row => row.label);
  }
  function sizeVariantRow(variant = {}) {
    const value = {
      id: variant.id || uid(),
      label: variant.label || "",
      width_cm: variant.width_cm ?? "",
      depth_cm: variant.depth_cm ?? "",
      height_cm: variant.height_cm ?? "",
      price: variant.price ?? "",
      available: variant.available !== false
    };
    const row = document.createElement("div");
    row.className = "size-variant-row";
    row.setAttribute("data-size-row", "");
    row.dataset.sizeId = value.id;
    row.innerHTML = `
      <div class="cv-head"><strong>Size variation</strong><button type="button" class="cv-remove" data-sv-remove aria-label="Remove size variation">Remove</button></div>
      <div class="sv-grid">
        <label class="field">Size label<input data-sv-label value="${esc(value.label)}" placeholder="e.g. King, 3-seater"></label>
        <label class="field">Price (EGP)<input data-sv-price type="number" min="0" step="0.01" value="${esc(value.price)}" placeholder="0.00"></label>
        <label class="field">Width (cm)<input data-sv-width type="number" min="0" step="0.01" value="${esc(value.width_cm)}" placeholder="180"></label>
        <label class="field">Depth (cm)<input data-sv-depth type="number" min="0" step="0.01" value="${esc(value.depth_cm)}" placeholder="90"></label>
        <label class="field">Height (cm)<input data-sv-height type="number" min="0" step="0.01" value="${esc(value.height_cm)}" placeholder="75"></label>
        <label class="field cv-check"><input data-sv-available type="checkbox" ${value.available ? "checked" : ""}> Available on the storefront</label>
      </div>`;
    return row;
  }
  function renderSizeVariants(variants) {
    const wrap = $("#size-variants"); if (!wrap) return;
    wrap.innerHTML = "";
    (Array.isArray(variants) ? variants : []).forEach(variant => wrap.appendChild(sizeVariantRow(variant)));
    syncSizeVariantsPayload();
  }
  function addSizeVariant(variant) {
    const wrap = $("#size-variants"); if (!wrap) return;
    wrap.appendChild(sizeVariantRow(variant || {}));
    syncSizeVariantsPayload();
    const label = wrap.lastElementChild?.querySelector("[data-sv-label]");
    if (label) label.focus();
  }
  function optionalDimension(row, selector, label, sizeLabel) {
    const raw = String(row.querySelector(selector)?.value || "").trim();
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) throw Error(`Enter a valid ${label} for size “${sizeLabel}”.`);
    return Math.round(value * 100) / 100;
  }
  function readSizeVariantRow(row) {
    const label = String(row.querySelector("[data-sv-label]")?.value || "").trim();
    if (!label) throw Error("Every size variation needs a label.");
    const priceRaw = String(row.querySelector("[data-sv-price]")?.value || "").trim();
    const price = Number(priceRaw);
    if (!priceRaw || !Number.isFinite(price) || price < 0) throw Error(`Enter a valid price for size “${label}”.`);
    return {
      id: String(row.dataset.sizeId || uid()),
      label: label.slice(0, 80),
      width_cm: optionalDimension(row, "[data-sv-width]", "width", label),
      depth_cm: optionalDimension(row, "[data-sv-depth]", "depth", label),
      height_cm: optionalDimension(row, "[data-sv-height]", "height", label),
      price: Math.round(price * 100) / 100,
      available: Boolean(row.querySelector("[data-sv-available]")?.checked)
    };
  }
  function collectSizeVariants() {
    const rows = $$("#size-variants [data-size-row]");
    const seen = new Set();
    return rows.map(row => {
      const variant = readSizeVariantRow(row);
      const key = variant.label.toLowerCase();
      if (seen.has(key)) throw Error(`The size “${variant.label}” is used more than once.`);
      seen.add(key);
      return variant;
    });
  }
  function syncSizeVariantsPayload() {
    const hidden = $("#size-variants-json"); if (!hidden) return;
    try {
      hidden.value = JSON.stringify($$("#size-variants [data-size-row]").map(row => ({
        id: row.dataset.sizeId,
        label: row.querySelector("[data-sv-label]")?.value || "",
        price: row.querySelector("[data-sv-price]")?.value || "",
        width_cm: row.querySelector("[data-sv-width]")?.value || "",
        depth_cm: row.querySelector("[data-sv-depth]")?.value || "",
        height_cm: row.querySelector("[data-sv-height]")?.value || "",
        available: Boolean(row.querySelector("[data-sv-available]")?.checked)
      })));
    } catch { /* ignore preview-time rows */ }
  }
  /* Main image upload preview -------------------------------------------- */
  let mainImageObjectUrl = "";
  function setMainImagePreview(url, isObjectUrl = false) {
    const wrap = $("#main-image-preview"), img = $("#main-image-preview-img"), hidden = $("#main-image-url");
    if (mainImageObjectUrl) { URL.revokeObjectURL(mainImageObjectUrl); mainImageObjectUrl = ""; }
    if (url) {
      if (wrap) wrap.hidden = false;
      if (img) img.src = url;
      if (isObjectUrl) mainImageObjectUrl = url;
      else if (hidden) hidden.value = url;
      setMainImageRemoved(false);
    } else {
      if (wrap) wrap.hidden = true;
      if (img) img.removeAttribute("src");
      if (hidden) hidden.value = "";
    }
  }
  function setMainImageRemoved(removed) {
    const flag = $("#main-image-removed");
    if (flag) flag.value = removed ? "true" : "false";
  }
  function editProduct(id) {
    const p = state.products.find(x => x.id === id); if (!p) return;
    const f = $("#product-form"); resetProductForm();
    $("#editing-original-id").value = p.id;
    syncProductSkuDisplay(skuOf(p));
    f.elements.name.value = p.name || "";
    fillProductCategoryOptions(categorySlugOf(p), subcategorySlugOf(p));
    f.elements.size_text.value = sizeTextOf(p);
    f.elements.price.value = p.price ?? ""; f.elements.stock.value = stockOf(p); f.elements.is_active.value = p.is_active ? "true" : "false";
    setMainImagePreview(p.image_url || (p.images || [])[0] || "");
    f.elements.images.value = (p.images || []).join("\n"); f.elements.description.value = p.description || "";
    renderSizeVariants(normaliseSizeVariants(p));
    renderColorVariants(normaliseColorVariants(p));
    f.elements.attributes.value = Object.entries(p.attributes || {}).filter(([k]) => !["stock", "colors", "sizes", "size_variants", "subcategory", "size_text", "size_unit", "categoryName", "is_featured", "color_variants", "sku"].includes(k.toLowerCase())).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
    $("#save-product-btn").textContent = "Update product";
    showSection("products"); f.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function parseAttributes(text) {
    const attrs = {};
    String(text || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean).forEach(line => {
      const idx = line.indexOf(":"); if (idx < 1) return; const k = line.slice(0, idx).trim(); const v = line.slice(idx + 1).trim(); if (!k) return;
      try { attrs[k] = JSON.parse(v); } catch { attrs[k] = v; }
    }); return attrs;
  }
  function collectPayload(d, existing, image) {
    const colorVariants = collectColorVariants();
    const colors = colorVariants.map(variant => ({ name: variant.name, hex: variant.hex }));
    const imageList = split(d.get("images"));
    if (imageList.length > 6) throw Error("Maximum 6 product images are allowed.");
    const images = imageList;
    const extra = parseAttributes(d.get("attributes"));
    const isActive = String(d.get("is_active")) === "true";
    if (!catalogue) throw Error("The HFD category catalogue could not be loaded. Refresh the page and try again.");
    const selection = catalogue.validateSelection(d.get("category"), d.get("subcategory"));
    if (!selection.ok) throw Error(selection.error);
    const category = selection.category;
    const subcategory = selection.subcategory;
    // Link to real database rows when the category migrations are applied.
    // The canonical slug is always stored, so saving also works before the
    // categories/subcategories tables exist.
    const dbCategory = state.categories.find(c => c.derived !== true && !isCanonicalId(c.id)
      && String(c.slug || "").toLowerCase() === category.slug);
    const dbSubcategory = dbCategory && subcategory
      ? state.subcategories.find(s => s.derived !== true && !isCanonicalId(s.id)
        && s.category_id === dbCategory.id
        && String(s.slug || "").toLowerCase() === subcategory.slug)
      : null;
    const sizeVariants = collectSizeVariants();
    const attributes = {
      ...(existing?.attributes || {}), ...extra,
      stock: Math.max(0, Number(d.get("stock") || 0)),
      colors,
      sizes: sizeVariants.map(variant => variant.label),
      size_variants: sizeVariants,
      color_variants: colorVariants
    };
    Object.keys(attributes).filter(key => key.toLowerCase() === "sku").forEach(key => delete attributes[key]);
    if (subcategory) attributes.subcategory = subcategory.slug;
    else delete attributes.subcategory;
    attributes.categoryName = category.name;
    const size = parseSize(d.get("size_text"));
    const mainRemoved = String(d.get("main_image_removed") || "") === "true";
    const payload = {
      name: String(d.get("name")).trim(), category: category.slug, subcategory: subcategory?.slug || "",
      category_id: dbCategory?.id || null,
      subcategory_id: dbSubcategory?.id || null,
      size_text: size.size_text, size_value: size.size_value, size_unit: size.size_unit,
      description: String(d.get("description") || ""), price: Number(d.get("price")), currency: "EGP",
      image_url: image || (mainRemoved ? (images[0] || null) : (existing?.image_url || images[0] || null)),
      images, is_active: isActive,
      attributes
    };
    if (!payload.name || !Number.isFinite(payload.price) || payload.price < 0) throw Error("Enter a valid product name and non-negative price.");
    // The gallery never repeats the main image, and no URL is stored twice.
    payload.images = [...new Set(payload.images.filter(Boolean))]
      .filter(url => url !== payload.image_url)
      .slice(0, 6);
    return payload;
  }
  async function uploadIfNeeded(id, d, existing) {
    let image = String(d.get("image_url") || "").trim();
    const mainFile = d.get("main_image_file");
    const files = [...(d.getAll("image_files") || [])].filter(f => f && f.size);
    if (files.length > 6) throw Error("You can upload up to 6 gallery images.");
    const uploaded = [];
    const uploadToMedia = async file => {
      if (file.size > 10 * 1024 * 1024) throw Error("Each image must be 10 MB or smaller.");
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw Error("Use JPG, PNG or WebP images.");
      const productFolder = String(id || "new").replace(/[^a-zA-Z0-9_-]/g, "_") || "new";
      const path = `${productFolder}/${Date.now()}-${Math.random().toString(36).slice(2)}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const up = await db.storage.from("hfd-product-media").upload(path, file, { upsert: false, contentType: file.type });
      if (up.error) throw up.error;
      return db.storage.from("hfd-product-media").getPublicUrl(path).data.publicUrl;
    };
    // The dedicated main image always wins when the admin uploads one. It is
    // returned separately so it never gets duplicated into the gallery list.
    // On a new product with only gallery files, the first gallery image becomes
    // the main image so shop cards and the detail page never diverge.
    if (mainFile && mainFile.size) {
      image = await uploadToMedia(mainFile);
    }
    for (const file of files) uploaded.push(await uploadToMedia(file));

    // Colour-specific images are uploaded to the same public product bucket.
    // The row inputs are updated in place so the subsequent collectPayload()
    // call reads the final stored URLs.
    const variantRows = $$("#color-variants [data-color-row]");
    for (const row of variantRows) {
      const mainInput = row.querySelector("[data-cv-image-file]");
      const extraInput = row.querySelector("[data-cv-images-files]");
      const colourMainFile = mainInput?.files?.[0];
      const extraFiles = [...(extraInput?.files || [])].filter(f => f && f.size);
      if (colourMainFile) {
        const url = await uploadToMedia(colourMainFile);
        row.querySelector("[data-cv-image]").value = url;
        mainInput.value = "";
      }
      if (extraFiles.length) {
        if (extraFiles.length > 6) throw Error("Upload up to 6 additional images per colour.");
        const urls = [];
        for (const file of extraFiles) urls.push(await uploadToMedia(file));
        const target = row.querySelector("[data-cv-images]");
        target.value = [target.value, ...urls].map(item => String(item || "").trim()).filter(Boolean).join("\n");
        extraInput.value = "";
      }
    }
    syncColorVariantsPayload();

    const mainRemoved = String(d.get("main_image_removed") || "") === "true";
    if (!image) image = uploaded[0] || (mainRemoved ? "" : (existing?.image_url || ""));
    return { image, uploaded };
  }
  function previewProduct() {
    try {
      const d = new FormData($("#product-form")); const editingId = $("#editing-original-id").value; const existing = state.products.find(p => p.id === editingId);
      const image = String(d.get("image_url") || "").trim() || existing?.image_url || "";
      const p = collectPayload(d, existing, image);
      const imgs = [p.image_url, ...(p.images || [])].filter(Boolean).slice(0, 6);
      const previewCategory = catalogue?.resolveCategory(p.category)?.name || p.category || "Uncategorized";
      const previewSubcategory = catalogue?.findSubcategory(p.category, p.attributes.subcategory)?.name || p.attributes.subcategory || "";
      $("#product-preview").innerHTML = `<div class="panel" style="padding:16px"><div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap"><div style="flex:1;min-width:220px"><strong style="font-size:1.1rem">${esc(p.name)}</strong><div class="muted">${esc(previewCategory)} ${previewSubcategory ? "/ " + esc(previewSubcategory) : ""}${p.size_text ? ` · Size: ${esc(p.size_text)}` : ""}</div><p style="margin:10px 0;color:#5b5348;line-height:1.6">${esc(p.description || "No description")}</p><div><span class="badge ${p.is_active ? "ok" : "neutral"}">${p.is_active ? "Active" : "Inactive"}</span> <span class="badge ${stockStatus({attributes:{stock:p.attributes.stock}}).badge}">Stock ${esc(p.attributes.stock)}</span></div><div style="margin-top:10px;font-weight:700;color:#3f3424">${money(p.price)}</div></div><div style="display:flex;gap:8px;flex-wrap:wrap;max-width:360px">${imgs.map(src => `<img src="${esc(src)}" alt="" style="width:76px;height:76px;object-fit:cover;border-radius:10px;border:1px solid #e7dfd2">`).join("") || '<div class="muted">No images</div>'}</div></div></div>`;
    } catch (e) { toast("Preview failed: " + e.message, "error"); }
  }
  async function saveProduct(e) {
    e.preventDefault();
    const f = $("#product-form"); const d = new FormData(f);
    const editingId = $("#editing-original-id").value;
    const existing = state.products.find(p => p.id === editingId);
    const btn = $("#save-product-btn"); btn.disabled = true; btn.textContent = "Saving...";
    try {
      const { image, uploaded } = await uploadIfNeeded(editingId, d, existing);
      const payload = collectPayload(d, existing, image);
      if (uploaded.length) {
        payload.image_url = payload.image_url || uploaded[0];
        payload.images = [...new Set([...uploaded, ...payload.images].filter(Boolean))]
          .filter(url => url !== payload.image_url)
          .slice(0, 6);
      }
      // Persistence goes through the authenticated server endpoint so that the
      // service role, schema detection, ID allocation and SKU assignment all
      // happen in one auditable place. The browser never writes product rows.
      const response = await fetch(editingId ? `/api/admin/products/${encodeURIComponent(editingId)}` : "/api/admin/products", {
        method: editingId ? "PATCH" : "POST",
        headers: await authHeaders(),
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(result.error || `Save failed (HTTP ${response.status}).`);
      const saved = result.product || {};
      const savedSku = saved.sku || saved.attributes?.sku || skuOf(saved);
      toast(existing ? "Product updated successfully." : `Product created successfully. Permanent SKU ${savedSku || "(assigned by the database)"}.`, "success");
      resetProductForm();
      await loadProducts();
      // Read replicas can lag a fraction of a second behind a write. Merge the
      // authoritative saved row so the catalogue reflects it immediately.
      if (saved.id) {
        const index = state.products.findIndex(p => p.id === saved.id);
        if (index >= 0) state.products[index] = { ...state.products[index], ...saved };
        else state.products.unshift(saved);
      }
      renderAll();
    } catch (err) { toast("Save failed: " + (err.message || err), "error"); }
    finally { btn.disabled = false; btn.textContent = $("#editing-original-id").value ? "Update product" : "Save product"; }
  }
  async function onProductTableClick(e) {
    const view = e.target.closest("[data-view]")?.dataset.view;
    const edit = e.target.closest("[data-edit]")?.dataset.edit;
    const del = e.target.closest("[data-delete]")?.dataset.delete;
    if (view) { const p = state.products.find(x => x.id === view); if (p) window.open(`product.html?id=${encodeURIComponent(p.id)}`, "_blank"); }
    if (edit) editProduct(edit);
    if (del) {
      const p = state.products.find(x => x.id === del);
      const ok = await confirmDialog(`Delete "${p?.name || del}"? This action cannot be undone.`, "Delete product", "Delete");
      if (!ok) return;
      const { error } = await db.from("products").delete().eq("id", del);
      if (error) toast("Delete failed: " + error.message, "error"); else { toast("Product deleted.", "success"); await loadProducts(); renderAll(); }
    }
  }

  /* EXCEL IMPORT */
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = filename;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  async function uploadAuthHeaders() {
    const { data: { session } } = await db.auth.getSession();
    return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
  }
  function setSiteLogoPreview(url) {
    if (siteLogoPreviewObjectUrl) URL.revokeObjectURL(siteLogoPreviewObjectUrl);
    siteLogoPreviewObjectUrl = url.startsWith("blob:") ? url : "";
    const preview = $("#site-logo-preview");
    if (preview) preview.src = url;
  }
  function previewSiteLogoSelection(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (file.type ? file.type !== "image/png" : !/\.png$/i.test(file.name)) {
      toast("Choose a PNG logo file.", "error"); input.value = ""; return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast("The logo must be 5 MB or smaller.", "error"); input.value = ""; return;
    }
    setSiteLogoPreview(URL.createObjectURL(file));
  }
  async function saveSiteLogo(event) {
    event.preventDefault();
    const input = $("#site-logo-file");
    const file = input?.files?.[0];
    if (!file) { toast("Choose a PNG logo file first.", "error"); return; }
    const button = $("#save-site-logo-btn");
    const status = $("#site-logo-status");
    if (button) { button.disabled = true; button.textContent = "Uploading..."; }
    if (status) status.textContent = "Uploading your logo...";
    try {
      const form = new FormData();
      form.append("image", file, file.name);
      const response = await fetch("/api/admin/site-logo", {
        method: "POST",
        headers: await uploadAuthHeaders(),
        body: form
      });
      if (!response.ok) throw await responseError(response, "Could not update the site logo.");
      const data = await response.json();
      setSiteLogoPreview(data.url || `/images/logo.png?v=${Date.now()}`);
      input.value = "";
      if (status) status.textContent = "The storefront logo has been updated.";
      toast("Storefront logo updated.", "success");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not update the site logo.";
      toast(error.message || "Could not update the site logo.", "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = "Update site logo"; }
    }
  }
  async function responseError(response, fallback) {
    const data = await response.json().catch(() => ({}));
    return new Error(data.error || fallback || `Request failed (HTTP ${response.status}).`);
  }
  async function downloadProductTemplate() {
    const btn = $("#download-template-btn"); const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Preparing template...";
    try {
      const response = await fetch("/api/admin/products/template.xlsx", { headers: await authHeaders() });
      if (!response.ok) throw await responseError(response, "Template download failed.");
      triggerDownload(await response.blob(), "HFD-Product-Import-Template.xlsx");
      toast("Excel template downloaded. Fill in the Products sheet, then use Import Excel.", "success");
    } catch (error) {
      toast("Template download failed: " + error.message, "error");
    } finally {
      btn.disabled = false; btn.textContent = label;
    }
  }
  function showImportProgress(percent, message) {
    const wrap = $("#import-progress-wrap"), fill = $("#import-progress-fill"), text = $("#import-progress-text");
    if (!wrap || !fill || !text) return;
    wrap.classList.remove("hidden");
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    fill.style.width = value + "%";
    fill.parentElement.setAttribute("aria-valuenow", String(Math.round(value)));
    text.textContent = message;
  }
  function hideImportProgress() { $("#import-progress-wrap")?.classList.add("hidden"); }
  function importStatusLabel(row) {
    if (row.result?.status) return row.result.status;
    if (row.valid === false || row.status === "invalid") return "invalid";
    return "ready";
  }
  function importStatusClass(status) {
    return status === "imported" ? "ok" : status === "failed" || status === "invalid" ? "danger" : status === "skipped" ? "warn" : "neutral";
  }
  function renderImportSummary(summary) {
    const duplicateCount = summary.skippedDuplicates ?? summary.duplicateSkus ?? 0;
    const failedCount = summary.failed ?? summary.invalidRows ?? 0;
    const cards = [
      ["Total rows", summary.totalRows || 0, ""],
      ["Imported", summary.imported || 0, "ok"],
      ["Invalid / failed", failedCount, "bad"],
      ["Duplicate / skipped", duplicateCount, "warn"],
      ["Missing fields", summary.missingFields || 0, summary.missingFields ? "bad" : ""],
      ["Invalid pairs", summary.invalidPairs || 0, summary.invalidPairs ? "bad" : ""],
      ["Image errors", summary.imageErrors || 0, summary.imageErrors ? "bad" : ""],
      ["Generated SKUs", summary.generatedSkus || 0, ""]
    ];
    if (summary.validRows !== undefined) cards.splice(1, 0, ["Valid rows", summary.validRows, "ok"]);
    return `<div class="import-summary-grid">${cards.map(([label, value, kind]) => `<div class="import-stat ${kind}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join("")}</div>`;
  }
  function renderImportTable(rows) {
    const visible = rows.slice(0, 250);
    const more = rows.length > visible.length ? `<p class="muted" style="margin:10px 0 0">Showing the first ${visible.length} of ${rows.length} rows. The Import Error Report contains every failed row.</p>` : "";
    const body = visible.length ? visible.map(row => {
      const status = importStatusLabel(row);
      const errors = [...(row.errors || [])];
      if (row.result?.message && row.result.status !== "imported" && !errors.includes(row.result.message)) errors.push(row.result.message);
      return `<tr>
        <td>${esc(row.rowNumber)}</td>
        <td><strong>${esc(row.name || "(missing name)")}</strong>${row.sku ? `<div class="muted" style="font-size:.75rem">SKU ${esc(row.sku)}</div>` : `<div class="muted" style="font-size:.75rem">SKU auto-generated</div>`}</td>
        <td>${esc(row.category || "-")}${row.subcategory ? `<div class="muted" style="font-size:.75rem">${esc(row.subcategory)}</div>` : ""}</td>
        <td>${row.price === null || row.price === undefined ? "-" : money(row.price)}</td>
        <td><span class="badge ${importStatusClass(status)}">${esc(status)}</span></td>
        <td><span class="import-photo-status">${esc(row.imageStatus || "No images")}</span></td>
        <td>${errors.length ? `<div class="import-errors"><ul>${errors.map(message => `<li>${esc(message)}</li>`).join("")}</ul></div>` : `<span class="muted">-</span>`}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="7"><div class="empty"><strong>No product rows found</strong>Add products below the header row in the Products worksheet.</div></td></tr>`;
    return `<div class="import-table"><table><thead><tr><th>Row</th><th>Product</th><th>Category</th><th>Price</th><th>Status</th><th>Images</th><th>Validation</th></tr></thead><tbody>${body}</tbody></table></div>${more}`;
  }
  function renderImportRecord(record, summaryOverride) {
    const summary = summaryOverride || record.previewSummary || record.summary || {};
    const imported = summary.imported || 0;
    const processed = summary.processed !== undefined ? summary.processed : 0;
    const done = summary.pending === 0 && processed > 0;
    const errorsExist = Boolean(summary.invalidRows || summary.failed || summary.skippedDuplicates || summary.saveFailed);
    $("#import-summary").innerHTML = renderImportSummary(summary)
      + (done ? `<div class="import-done-note ${errorsExist ? "has-errors" : ""}"><strong>${errorsExist ? "Import completed with rows that need attention." : "Import complete."}</strong> ${esc(summary.imported || 0)} product(s) imported, ${esc(summary.failed || 0)} failed, ${esc(summary.skippedDuplicates || 0)} duplicate/skipped, ${esc(summary.generatedSkus || 0)} generated SKU(s).</div>` : "");
    $("#import-preview").innerHTML = `<div class="import-file-meta">${esc(record.fileName || "Product import")} · ${record.rows.length} row(s) read · preview only, nothing is saved until you confirm.</div>${renderImportTable(record.rows)}`;
    $("#import-actions").hidden = false;
    const canImport = summary.pending !== undefined ? summary.pending > 0 : summary.validRows > 0;
    $("#import-confirm-btn").disabled = importState.running || !canImport;
    $("#import-confirm-btn").textContent = importState.running ? "Importing..." : "Import valid products";
    $("#import-retry-btn").hidden = importState.running || !(importState.lastRun?.retryableRowIds || []).length;
    $("#import-download-errors-btn").hidden = !errorsExist;
    $("#import-cancel-btn").disabled = importState.running;
  }
  function closeImportPanel() {
    if (importState.running) { toast("Wait for the current import batch to finish before closing.", "warning"); return; }
    importState.record = null; importState.lastRun = null;
    $("#import-panel").classList.add("hidden");
    $("#import-summary").innerHTML = ""; $("#import-preview").innerHTML = "";
    $("#import-actions").hidden = true;
    $("#import-retry-btn").hidden = true;
    hideImportProgress();
  }
  async function previewProductImport(file) {
    if (!/\.xlsx$/i.test(file.name)) { toast("Choose an .xlsx file created from the HFD template.", "error"); return; }
    if (file.size > 8 * 1024 * 1024) { toast("The Excel file must be 8 MB or smaller.", "error"); return; }
    const panel = $("#import-panel");
    panel.classList.remove("hidden");
    importState.record = null; importState.lastRun = null;
    $("#import-summary").innerHTML = "";
    $("#import-preview").innerHTML = `<div class="empty"><strong>Reading the workbook</strong>Checking headers, categories, SKUs and image URLs...</div>`;
    $("#import-actions").hidden = true;
    $("#import-panel-subtitle").textContent = `Reviewing ${file.name}. Nothing is saved until you confirm the import.`;
    showImportProgress(8, `Uploading ${file.name}...`);
    try {
      const form = new FormData(); form.append("file", file, file.name);
      const response = await fetch("/api/admin/products/import/preview", {
        method: "POST",
        headers: await uploadAuthHeaders(),
        body: form
      });
      if (!response.ok) throw await responseError(response, "Could not validate the Excel file.");
      const data = await response.json();
      importState.record = data;
      importState.lastRun = null;
      renderImportRecord(data);
      showImportProgress(18, `${data.rows.length} row(s) checked: ${data.previewSummary.validRows} ready, ${data.previewSummary.invalidRows} invalid. Nothing has been saved yet.`);
      $("#import-panel-subtitle").textContent = "Review the preview, then import the valid rows.";
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
      toast(`Preview ready: ${data.previewSummary.validRows} valid row(s), ${data.previewSummary.invalidRows} invalid.`, data.previewSummary.invalidRows ? "warning" : "success");
    } catch (error) {
      $("#import-preview").innerHTML = `<div class="empty"><strong>Import preview failed</strong>${esc(error.message)}</div>`;
      hideImportProgress();
      toast("Import preview failed: " + error.message, "error");
    }
  }
  async function confirmProductImport() {
    const record = importState.record;
    if (!record || importState.running) return;
    const summary = record.previewSummary || {};
    const ok = await confirmDialog(`Import ${summary.validRows || 0} valid product(s)? ${summary.invalidRows ? summary.invalidRows + " invalid row(s) will not be imported. " : ""}Existing products are never overwritten.`, "Confirm product import", "Import products");
    if (!ok) return;
    await runProductImport();
  }
  async function runProductImport(rowIds) {
    const record = importState.record;
    if (!record || importState.running) return;
    importState.running = true;
    $("#import-confirm-btn").disabled = true;
    $("#import-retry-btn").disabled = true;
    $("#import-download-errors-btn").disabled = true;
    $("#import-cancel-btn").disabled = true;
    let pendingIds = Array.isArray(rowIds) && rowIds.length ? [...rowIds] : null;
    let last = null;
    try {
      while (true) {
        const response = await fetch("/api/admin/products/import/run", {
          method: "POST",
          headers: await authHeaders(),
          body: JSON.stringify({ importId: record.importId, rowIds: pendingIds || undefined, limit: 5 })
        });
        if (!response.ok) throw await responseError(response, "The import could not be saved.");
        const data = await response.json();
        last = data;
        (data.results || []).forEach(result => {
          const row = record.rows.find(item => item.rowNumber === result.rowNumber);
          if (row) { row.status = result.status; row.result = result; }
        });
        const summary = data.summary || {};
        const percent = summary.totalRows ? Math.min(99, Math.round(((summary.processed || 0) / summary.totalRows) * 100)) : 0;
        showImportProgress(percent, `${summary.processed || 0} of ${summary.totalRows || 0} rows processed · ${summary.imported || 0} imported · ${summary.failed || 0} failed · ${summary.skippedDuplicates || 0} skipped`);
        renderImportRecord(record, summary);
        pendingIds = null;
        if (data.done) break;
        if (!(data.results || []).length && summary.pending > 0) throw new Error("The import stalled with pending rows. Download the error report and retry the failed rows.");
      }
      importState.lastRun = last;
      const summary = last.summary || {};
      showImportProgress(100, `Import complete: ${summary.imported || 0} imported, ${summary.failed || 0} failed, ${summary.skippedDuplicates || 0} duplicate/skipped.`);
      renderImportRecord(record, summary);
      await loadProducts();
      await loadCategories();
      deriveCategoriesFromProducts();
      renderAll();
      toast(`Import complete: ${summary.imported || 0} product(s) saved${summary.skippedDuplicates ? `, ${summary.skippedDuplicates} duplicate/skipped` : ""}.`, summary.failed ? "warning" : "success");
    } catch (error) {
      hideImportProgress();
      toast("Import failed: " + error.message, "error");
      if (last) { importState.lastRun = last; renderImportRecord(record, last.summary); }
    } finally {
      importState.running = false;
      $("#import-confirm-btn").disabled = false;
      $("#import-retry-btn").disabled = false;
      $("#import-download-errors-btn").disabled = false;
      $("#import-cancel-btn").disabled = false;
      if (importState.lastRun) renderImportRecord(record, importState.lastRun.summary);
    }
  }
  async function retryProductImport() {
    const ids = importState.lastRun?.retryableRowIds || [];
    if (!ids.length) { toast("There are no failed rows to retry.", "info"); return; }
    await runProductImport(ids);
  }
  async function downloadImportErrorReport() {
    const record = importState.record;
    if (!record) return;
    const btn = $("#import-download-errors-btn");
    btn.disabled = true;
    try {
      const response = await fetch(`/api/admin/products/import/${encodeURIComponent(record.importId)}/report.xlsx`, { headers: await authHeaders() });
      if (!response.ok) throw await responseError(response, "Could not download the error report.");
      triggerDownload(await response.blob(), `HFD-Import-Errors-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast("Import error report downloaded.", "success");
    } catch (error) {
      toast("Error report download failed: " + error.message, "error");
    } finally {
      btn.disabled = false;
    }
  }


  /* CATEGORIES */
  function renderCategories() {
    const categories = [...state.categories].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.name).localeCompare(String(b.name)));
    $("#categories-body").innerHTML = categories.length ? categories.map(c => {
      const count = categoryProductCount(c);
      const subCount = state.subcategories.filter(s => s.category_id === c.id).length;
      const derived = c.derived === true;
      const actions = derived
        ? `<span class="badge neutral">From product data</span>`
        : `<div class="actions"><button class="action-btn" data-category-edit="${esc(c.id)}">Edit</button><button class="action-btn" data-category-toggle="${esc(c.id)}">${c.is_active !== false ? "Deactivate" : "Activate"}</button><button class="action-btn danger" data-category-delete="${esc(c.id)}">Delete</button></div>`;
      return `<tr>
        <td><div style="display:flex;align-items:center;gap:12px">${c.image_url ? `<img class="thumb" src="${esc(c.image_url)}" alt="" onerror="this.style.visibility='hidden'">` : ""}<div><strong>${esc(c.name)}</strong>${c.description ? `<div class="muted" style="font-size:.75rem">${esc(c.description)}</div>` : ""}</div></div></td>
        <td>${esc(c.slug)}</td><td>${subCount}</td><td>${count}</td>
        <td><span class="badge ${c.is_active !== false ? "ok" : "neutral"}">${c.is_active !== false ? "Active" : "Inactive"}</span></td>
        <td>${esc(c.sort_order ?? 0)}</td>
        <td>${actions}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="7"><div class="empty"><strong>No categories yet</strong>Add your first category to organise the catalogue.</div></td></tr>`;

    const subs = [...state.subcategories].sort((a, b) => String(parentName(a.category_id)).localeCompare(String(parentName(b.category_id))) || Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.name).localeCompare(String(b.name)));
    $("#subcategories-body").innerHTML = subs.length ? subs.map(s => {
      const parent = state.categories.find(c => c.id === s.category_id);
      const derived = s.derived === true;
      const actions = derived
        ? `<span class="badge neutral">From product data</span>`
        : `<div class="actions"><button class="action-btn" data-subcategory-edit="${esc(s.id)}">Edit</button><button class="action-btn" data-subcategory-toggle="${esc(s.id)}">${s.is_active !== false ? "Deactivate" : "Activate"}</button><button class="action-btn danger" data-subcategory-delete="${esc(s.id)}">Delete</button></div>`;
      return `<tr>
        <td><div style="display:flex;align-items:center;gap:12px">${s.image_url ? `<img class="thumb" src="${esc(s.image_url)}" alt="" onerror="this.style.visibility='hidden'">` : ""}<strong>${esc(s.name)}</strong></div></td>
        <td>${esc(parent?.name || "Unknown")}</td><td>${esc(s.slug)}</td><td>${subcategoryProductCount(s)}</td>
        <td><span class="badge ${s.is_active !== false ? "ok" : "neutral"}">${s.is_active !== false ? "Active" : "Inactive"}</span></td>
        <td>${esc(s.sort_order ?? 0)}</td>
        <td>${actions}</td>
      </tr>`;
    }).join("") : `<tr><td colspan="7"><div class="empty"><strong>No subcategories yet</strong>Add subcategories to refine your categories.</div></td></tr>`;

    fillCategoryParentOptions($("#category-parent").value);
  }

  function parentName(categoryId) {
    return state.categories.find(c => c.id === categoryId)?.name || "";
  }

  function fillCategoryParentOptions(selected = "") {
    const select = $("#category-parent");
    if (!select) return;
    const realCategories = state.categories.filter(c => c.derived !== true);
    select.innerHTML = `<option value="">Select a category</option>` + realCategories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    select.value = selected && realCategories.some(c => c.id === selected) ? selected : "";
  }

  function openCategoryForm(type = "category", item = null) {
    if (type === "subcategory" && !state.categories.some(c => c.derived !== true)) {
      toast("Add a real category before creating a subcategory. Category values derived from existing products cannot be used as parents.", "error");
      return;
    }
    const form = $("#category-form");
    form.classList.remove("hidden");
    $("#category-form-type").value = type;
    $("#category-form-id").value = item?.id || "";
    $("#category-name").value = item?.name || "";
    const slugInput = $("#category-slug");
    slugInput.value = item?.slug || "";
    slugInput.dataset.touched = item?.slug ? "true" : "false";
    $("#category-description").value = item?.description || "";
    $("#category-image-url").value = item?.image_url || "";
    $("#category-image-file").value = "";
    $("#category-sort").value = item?.sort_order ?? 0;
    $("#category-active").value = item?.is_active === false ? "false" : "true";
    const parentField = $("#category-parent-field");
    parentField.hidden = type !== "subcategory";
    fillCategoryParentOptions(item?.category_id || "");
    $("#save-category-btn").textContent = item ? `Update ${type}` : `Save ${type}`;
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    $("#category-name").focus();
  }

  function closeCategoryForm() {
    const form = $("#category-form");
    form.reset();
    form.classList.add("hidden");
    $("#category-form-id").value = "";
    $("#category-form-type").value = "category";
    $("#category-parent-field").hidden = true;
    $("#category-slug").dataset.touched = "false";
  }

  async function saveCategory(event) {
    event.preventDefault();
    const type = $("#category-form-type").value === "subcategory" ? "subcategory" : "category";
    const id = $("#category-form-id").value;
    const name = String($("#category-name").value || "").trim();
    const slug = slugify($("#category-slug").value || name);
    const parentId = String($("#category-parent").value || "");
    if (!name) { toast("Enter a category name.", "error"); return; }
    if (!slug) { toast("Enter a valid slug using letters, numbers and hyphens.", "error"); return; }
    if (type === "subcategory" && !parentId) { toast("Select a parent category.", "error"); return; }
    const btn = $("#save-category-btn");
    btn.disabled = true; btn.textContent = "Saving...";
    try {
      let image = String($("#category-image-url").value || "").trim();
      const file = $("#category-image-file").files[0];
      if (file) {
        if (file.size > 10 * 1024 * 1024) throw Error("The image must be 10 MB or smaller.");
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw Error("Use a JPG, PNG or WebP image.");
        const path = `categories/${type}/${Date.now()}-${Math.random().toString(36).slice(2)}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const up = await db.storage.from("hfd-product-media").upload(path, file, { upsert: false, contentType: file.type });
        if (up.error) throw up.error;
        image = db.storage.from("hfd-product-media").getPublicUrl(path).data.publicUrl;
      }
      const payload = {
        name, slug,
        description: String($("#category-description").value || "").trim() || null,
        image_url: image || null,
        is_active: $("#category-active").value === "true",
        sort_order: Number($("#category-sort").value || 0)
      };
      if (type === "subcategory") payload.category_id = parentId;
      const table = type === "subcategory" ? "subcategories" : "categories";
      const result = id
        ? await db.from(table).update(payload).eq("id", id)
        : await db.from(table).insert(payload);
      if (result.error) throw result.error;
      toast(`${type === "subcategory" ? "Subcategory" : "Category"} ${id ? "updated" : "created"} successfully.`, "success");
      closeCategoryForm();
      await loadCategories();
      renderAll();
    } catch (error) {
      toast("Save failed: " + (error.message || error), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = id ? `Update ${type}` : `Save ${type}`;
    }
  }

  async function onCategoryTableClick(event) {
    const edit = event.target.closest("[data-category-edit]")?.dataset.categoryEdit;
    const toggle = event.target.closest("[data-category-toggle]")?.dataset.categoryToggle;
    const remove = event.target.closest("[data-category-delete]")?.dataset.categoryDelete;
    if (edit) {
      openCategoryForm("category", state.categories.find(c => c.id === edit));
      return;
    }
    if (toggle) {
      const category = state.categories.find(c => c.id === toggle);
      if (!category) return;
      const { error } = await db.from("categories").update({ is_active: category.is_active === false }).eq("id", category.id);
      if (error) { toast("Status update failed: " + error.message, "error"); return; }
      toast(`Category ${category.is_active === false ? "activated" : "deactivated"}.`, "success");
      await loadCategories(); renderAll();
      return;
    }
    if (remove) {
      const category = state.categories.find(c => c.id === remove);
      if (!category) return;
      const count = categoryProductCount(category);
      if (count > 0) { toast(`Cannot delete "${category.name}" because ${count} product${count === 1 ? " is" : "s are"} assigned to it. Move the products first.`, "error"); return; }
      const subCount = state.subcategories.filter(s => s.category_id === category.id).length;
      if (subCount > 0) { toast(`Cannot delete "${category.name}" while it has ${subCount} subcategor${subCount === 1 ? "y" : "ies"}. Delete the subcategories first.`, "error"); return; }
      if (!await confirmDialog(`Delete the category "${category.name}"? This cannot be undone.`, "Delete category", "Delete")) return;
      const { error } = await db.from("categories").delete().eq("id", category.id);
      if (error) { toast("Delete failed: " + error.message, "error"); return; }
      toast("Category deleted.", "success");
      await loadCategories(); renderAll();
    }
  }

  async function onSubcategoryTableClick(event) {
    const edit = event.target.closest("[data-subcategory-edit]")?.dataset.subcategoryEdit;
    const toggle = event.target.closest("[data-subcategory-toggle]")?.dataset.subcategoryToggle;
    const remove = event.target.closest("[data-subcategory-delete]")?.dataset.subcategoryDelete;
    if (edit) {
      openCategoryForm("subcategory", state.subcategories.find(s => s.id === edit));
      return;
    }
    if (toggle) {
      const subcategory = state.subcategories.find(s => s.id === toggle);
      if (!subcategory) return;
      const { error } = await db.from("subcategories").update({ is_active: subcategory.is_active === false }).eq("id", subcategory.id);
      if (error) { toast("Status update failed: " + error.message, "error"); return; }
      toast(`Subcategory ${subcategory.is_active === false ? "activated" : "deactivated"}.`, "success");
      await loadCategories(); renderAll();
      return;
    }
    if (remove) {
      const subcategory = state.subcategories.find(s => s.id === remove);
      if (!subcategory) return;
      const count = subcategoryProductCount(subcategory);
      if (count > 0) { toast(`Cannot delete "${subcategory.name}" because ${count} product${count === 1 ? " is" : "s are"} assigned to it. Move the products first.`, "error"); return; }
      if (!await confirmDialog(`Delete the subcategory "${subcategory.name}"? This cannot be undone.`, "Delete subcategory", "Delete")) return;
      const { error } = await db.from("subcategories").delete().eq("id", subcategory.id);
      if (error) { toast("Delete failed: " + error.message, "error"); return; }
      toast("Subcategory deleted.", "success");
      await loadCategories(); renderAll();
    }
  }

  /* ORDERS */
  const addressText = order => {
    const a = order.shipping_address || {};
    if (typeof a === "string") return a;
    return [a.address, a.city].filter(Boolean).join(", ");
  };
  const shippingZoneLabel = order => {
    const addr = order.shipping_address || {};
    const zone = addr.zone;
    if (zone && typeof zone === "object") return zone.name || addr.governorate || order.governorate || order.shipping_zone || "";
    return addr.governorate || order.governorate || order.shipping_zone || "";
  };
  const deliveryDateLabel = order => {
    const iso = order.estimated_delivery_date || order.shipping_address?.estimated_delivery_date || order.shipping_address?.estimatedDeliveryDate;
    if (!iso) return "-";
    const d = new Date(String(iso).slice(0,10) + 'T00:00:00Z');
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
  };
  const shippingOptionLabel = order => {
    const option = order.shipping_address?.option;
    if (option && typeof option === "object") return option.name || order.shipping_option || "";
    return order.shipping_option || "";
  };
  function renderOrders() {
    const q = ($("#order-search")?.value || "").toLowerCase().trim();
    const sf = $("#order-status-filter")?.value || ""; const pf = $("#payment-status-filter")?.value || ""; const sort = $("#order-sort")?.value || "newest";
    let list = state.orders.filter(o => {
      const txt = `${o.id} ${o.order_number || ""} ${o.customer_name || ""} ${o.customer_email || ""} ${o.customer_phone || ""} ${addressText(o)} ${(o.order_items || []).map(i => i.product_name || "").join(" ")}`.toLowerCase();
      if (q && !txt.includes(q)) return false;
      const sk = orderStatusKey(o.status);
      if (sf && sk !== sf && String(o.status) !== sf) return false;
      if (pf && String(o.payment_status) !== pf) return false;
      return true;
    });
    list.sort((a, b) => { if (sort === "oldest") return new Date(a.created_at) - new Date(b.created_at); if (sort === "total-desc") return Number(b.total) - Number(a.total); if (sort === "total-asc") return Number(a.total) - Number(b.total); return new Date(b.created_at) - new Date(a.created_at); });
    const statuses = ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled", "refunded"];
    const payStatuses = ["unpaid", "pending", "paid", "failed", "refunded"];
    $("#orders-body").innerHTML = list.length ? list.map(o => {
      const items = o.order_items || [];
      const summary = items.slice(0, 2).map(i => `${esc(i.product_name || i.product_id)} × ${esc(i.quantity)}`).join("<br>") + (items.length > 2 ? `<div class="muted" style="font-size:.72rem">+${items.length - 2} more</div>` : "");
      return `<tr>
      <td><strong>${esc(o.order_number || "#" + String(o.id).slice(0, 8))}</strong><div class="muted" style="font-size:.72rem">${esc(String(o.id))}</div></td>
      <td>${esc(o.customer_name || "-")}<div class="muted" style="font-size:.75rem">${esc(o.customer_email || "")}</div><div class="muted" style="font-size:.75rem">${esc(o.customer_phone || "")}</div></td>
      <td>${fmtDateTime(o.created_at)}</td>
      <td>${summary || '<span class="muted">-</span>'}</td>
      <td>${esc(addressText(o) || "-")}<div class="muted" style="font-size:.72rem">${esc(shippingZoneLabel(o) || "")}</div></td>
      <td>${money(o.total)}</td>
      <td><span class="badge ${paymentBadge(o.payment_status)}">${esc(o.payment_status || "-")}</span><div class="muted" style="font-size:.72rem">${esc(o.payment_method || "")}</div></td>
      <td><span class="badge neutral">${esc(shippingZoneLabel(o) || "-")}</span>${shippingOptionLabel(o) ? `<div class="muted" style="font-size:.72rem">${esc(shippingOptionLabel(o))}</div>` : ""}<div class="muted" style="font-size:.72rem">Est: ${esc(deliveryDateLabel(o))}</div></td>
      <td><div style="display:flex;gap:6px;flex-direction:column;min-width:160px"><select class="field" style="padding:8px;border-radius:8px;border:1px solid #e7dfd2" data-order-status="${esc(o.id)}">${statuses.map(s => `<option value="${s}" ${String(o.status) === s ? "selected" : ""}>${orderStatusLabel(s)}</option>`).join("")}</select><select class="field" style="padding:8px;border-radius:8px;border:1px solid #e7dfd2" data-payment-status="${esc(o.id)}">${payStatuses.map(s => `<option value="${s}" ${String(o.payment_status) === s ? "selected" : ""}>${orderStatusLabel(s)}</option>`).join("")}</select></div></td>
      <td><button class="action-btn" data-order-view="${esc(o.id)}">View details</button></td>
    </tr>`;
    }).join("") : `<tr><td colspan="10"><div class="empty"><strong>No orders found</strong>Orders will appear when customers place them.</div></td></tr>`;
  }

  function onOrderTableClick(event) {
    const id = event.target.closest("[data-order-view]")?.dataset.orderView;
    if (!id) return;
    const order = state.orders.find(o => o.id === id);
    if (!order) return;
    renderOrderDetails(order);
  }

  function renderOrderDetails(order) {
    const items = order.order_items || [];
    const address = order.shipping_address || {};
    const addressLines = typeof address === "string" ? [address] : [address.address, [address.street, address.building, address.apartment].filter(Boolean).join(', '), [address.city, address.governorate || order.governorate].filter(Boolean).join(', '), address.notes ? 'Notes: ' + address.notes : ''].filter(Boolean);
    $("#order-detail-body").innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:flex-start">
        <div><h3 style="margin:0">Order ${esc(order.order_number || "#" + String(order.id).slice(0, 8))}</h3><div class="muted">${esc(order.id)} · ${fmtDateTime(order.created_at)}</div></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><span class="badge ${statusBadge(order.status)}">${esc(orderStatusLabel(orderStatusKey(order.status)))}</span><span class="badge ${paymentBadge(order.payment_status)}">${esc(order.payment_status || "-")}</span></div>
      </div>
      <div class="form-grid" style="margin-top:16px">
        <div class="field"><span>Customer</span><strong>${esc(order.customer_name || "-")}</strong></div>
        <div class="field"><span>Contact</span><strong>${esc(order.customer_email || "-")}</strong><div class="muted">${esc(order.customer_phone || "")}</div></div>
        <div class="field span-2"><span>Shipping address</span><strong>${addressLines.map(esc).join("<br>") || "-"}</strong></div>
        <div class="field"><span>Payment method</span><strong>${esc(order.payment_method || "-")}</strong><div class="muted">${esc(order.payment_provider || "")}</div></div>
        <div class="field"><span>Shipping</span><strong>${esc(shippingZoneLabel(order) || "Standard")}${shippingOptionLabel(order) ? " · " + esc(shippingOptionLabel(order)) : ""}</strong>${address.zone?.eta ? `<div class="muted">${esc(address.zone.eta)}</div>` : ""}</div>
      </div>
      ${items.length ? `<div class="table-wrap" style="margin-top:16px"><table><thead><tr><th>Product</th><th>Options</th><th>Qty</th><th>Unit price</th><th>Subtotal</th></tr></thead><tbody>${items.map(item => {
        const opts = item.selected_options || {};
        const legacySize = opts.size ? (/[a-z]/i.test(String(opts.size)) ? String(opts.size) : `${opts.size} ${opts.size_unit || item.size_unit || ""}`.trim()) : "";
        const sizeLabel = item.size_text || item.product_details?.size_text || opts.size_text || legacySize;
        const optionText = [opts.color, sizeLabel].filter(Boolean).join(" · ");
        return `<tr><td><strong>${esc(item.product_name || item.product_id)}</strong><div class="muted" style="font-size:.72rem">${esc(item.sku || item.product_id || "")}</div></td><td>${esc(optionText || "-")}</td><td>${esc(item.quantity)}</td><td>${money(item.unit_price)}</td><td>${money(item.subtotal ?? Number(item.unit_price || 0) * Number(item.quantity || 1))}</td></tr>`;
      }).join("")}</tbody></table></div>` : `<p class="muted">No item snapshots are available for this order.</p>`}
      ${order.customer_note ? `<div class="panel" style="margin-top:16px"><strong>Customer note</strong><p style="margin:6px 0 0">${esc(order.customer_note)}</p></div>` : ""}
      <div style="margin-top:16px;display:flex;justify-content:flex-end"><div style="min-width:260px"><div class="summary-row" style="display:flex;justify-content:space-between"><span>Subtotal</span><strong>${money(order.subtotal)}</strong></div><div class="summary-row" style="display:flex;justify-content:space-between"><span>Shipping</span><strong>${money(order.shipping_fee)}</strong></div><div class="summary-row" style="display:flex;justify-content:space-between;border-top:1px solid #e7dfd2;padding-top:8px;margin-top:8px"><span>Total</span><strong>${money(order.total)}</strong></div></div></div>`;
    $("#order-modal").classList.add("show");
    $("#order-modal").setAttribute("aria-hidden", "false");
  }
  async function onOrderChange(e) {
    const id = e.target.dataset.orderStatus || e.target.dataset.paymentStatus; if (!id) return;
    const order = state.orders.find(o => o.id === id); if (!order) return;
    const statusVal = $(`[data-order-status="${CSS.escape(id)}"]`)?.value || order.status;
    const paymentVal = $(`[data-payment-status="${CSS.escape(id)}"]`)?.value || order.payment_status;
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(id)}`, { method: "PATCH", headers: await authHeaders(), body: JSON.stringify({ status: statusVal, payment_status: paymentVal }) });
      const data = await res.json(); if (!res.ok) throw Error(data.error || "Order update failed");
      toast(`Order ${order.order_number || "#" + String(id).slice(0, 8)} updated.`, "success"); await loadOrders(); renderDashboard(); renderPayments(); renderCustomers();
    } catch (err) { toast("Order update failed: " + err.message, "error"); }
  }
  /* CUSTOMERS */
  function renderCustomers() {
    const map = new Map();
    state.orders.forEach(o => {
      const key = (o.customer_email || o.user_id || o.customer_name || o.id).toLowerCase();
      const c = map.get(key) || { name: o.customer_name || "Customer", email: o.customer_email || "-", phone: o.customer_phone || "-", orders: 0, spent: 0, last: o.created_at };
      c.orders += 1; c.spent += Number(o.total || 0); if (new Date(o.created_at) > new Date(c.last)) c.last = o.created_at;
      if (o.customer_phone) c.phone = o.customer_phone; if (o.customer_name) c.name = o.customer_name;
      map.set(key, c);
    });
    const rows = [...map.values()].sort((a, b) => new Date(b.last) - new Date(a.last));
    $("#customers-body").innerHTML = rows.length ? rows.map(c => `<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.email)}</td><td>${esc(c.phone)}</td><td>${c.orders}</td><td>${money(c.spent)}</td><td>${fmtDate(c.last)}</td></tr>`).join("") : `<tr><td colspan="6"><div class="empty"><strong>No customers yet</strong>Customer data appears after orders are placed.</div></td></tr>`;
  }

  /* INVENTORY */
  function renderInventory() {
    const rows = [...state.products].sort((a, b) => stockOf(a) - stockOf(b));
    $("#inventory-body").innerHTML = rows.length ? rows.map(p => { const st = stockStatus(p); return `<tr>
      <td><div style="display:flex;align-items:center;gap:12px"><img class="thumb" src="${esc(p.image_url || "")}" alt="" onerror="this.style.visibility='hidden'"><div><strong>${esc(p.name)}</strong><div class="muted" style="font-size:.78rem">${esc(categoryNameOf(p))}</div></div></div></td>
      <td><strong>${stockOf(p)}</strong></td><td><span class="badge ${st.badge}">${st.label}</span></td><td>${fmtDate(p.updated_at || p.created_at)}</td>
      <td><div style="display:flex;gap:8px;align-items:center"><input type="number" min="0" step="1" value="${stockOf(p)}" id="stock-${esc(p.id)}" style="width:90px;padding:8px;border:1px solid #e7dfd2;border-radius:8px"><button class="action-btn" data-stock-save="${esc(p.id)}">Save</button></div></td>
    </tr>`; }).join("") : `<tr><td colspan="5"><div class="empty"><strong>No products found</strong>Add products to manage inventory.</div></td></tr>`;
  }
  async function onInventoryClick(e) {
    const id = e.target.closest("[data-stock-save]")?.dataset.stockSave; if (!id) return;
    const p = state.products.find(x => x.id === id); if (!p) return;
    const input = document.getElementById(`stock-${id}`); const val = Math.max(0, Number(input?.value || 0));
    e.target.disabled = true;
    const attrs = { ...(p.attributes || {}), stock: val };
    const { error } = await db.from("products").update({ attributes: attrs }).eq("id", id);
    e.target.disabled = false;
    if (error) { toast("Stock update failed: " + error.message, "error"); return; }
    p.attributes = attrs; p.updated_at = new Date().toISOString(); toast(`Stock updated for ${p.name}.`, "success"); renderAll();
  }

  /* ANALYTICS */
  function renderAnalytics() {
    renderChart("#analytics-sales", buildDateSeries(state.orders.filter(o => o.payment_status === "paid"), o => Number(o.total || 0), true), "EGP");
    renderChart("#analytics-orders", buildDateSeries(state.orders, () => 1, true), "orders", true);
    const best = getBestSellers();
    $("#analytics-best-body").innerHTML = best.length ? best.map(b => `<tr><td><strong>${esc(b.name)}</strong></td><td>${b.qty}</td><td>${money(b.revenue)}</td></tr>`).join("") : `<tr><td colspan="3"><div class="empty"><strong>No sales data</strong>Best sellers appear after orders are placed.</div></td></tr>`;
  }

  /* PAYMENTS */
  function renderPayments() {
    const o = state.orders;
    const paid = o.filter(x => x.payment_status === "paid").length;
    const pending = o.filter(x => x.payment_status === "pending").length;
    const unpaid = o.filter(x => x.payment_status === "unpaid").length;
    const other = o.filter(x => ["failed", "refunded"].includes(String(x.payment_status))).length;
    $("#pay-paid").textContent = paid; $("#pay-pending").textContent = pending; $("#pay-unpaid").textContent = unpaid; $("#pay-other").textContent = other;
    $("#payments-body").innerHTML = o.length ? [...o].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,10).map(x => `<tr><td>#${esc(String(x.id).slice(0,8))}</td><td>${esc(x.customer_name || "-")}</td><td>${esc(x.payment_provider || "-")}</td><td><span class="badge ${paymentBadge(x.payment_status)}">${esc(x.payment_status || "-")}</span></td><td>${money(x.total)}</td></tr>`).join("") : `<tr><td colspan="5"><div class="empty"><strong>No payments yet</strong>Payment records appear with orders.</div></td></tr>`;
  }

  /* SHIPPING */
  function fillShippingForm() {
    const s = state.shipping || {};
    $("#shipping-active").value = s.is_active === false ? "false" : "true";
    $("#shipping-threshold").value = s.free_shipping_threshold ?? 0;
    $("#shipping-default-fee").value = s.default_fee ?? 0;
    $("#shipping-zones").value = (s.zones || []).map(z => `${z.id}|${z.name}|${z.fee}|${z.eta || "Estimated 28 calendar days"}|${z.active !== false}`).join("\n");
    $("#shipping-options").value = (s.options || []).map(o => `${o.id}|${o.name}|${o.fee_adjustment || 0}|${o.active !== false}`).join("\n");
  }
  async function saveShipping(e) {
    e.preventDefault();
    try {
      const zones = split($("#shipping-zones").value).map(line => { const [id, name, fee, eta, active] = line.split("|").map(x => x.trim()); if (!name) return null; return { id: id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, fee: Number(fee || 0), eta: eta || "", active: active !== "false" }; }).filter(Boolean);
      const options = split($("#shipping-options").value).map(line => { const [id, name, fee_adjustment, active] = line.split("|").map(x => x.trim()); if (!name) return null; return { id: id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, fee_adjustment: Number(fee_adjustment || 0), active: active !== "false" }; }).filter(Boolean);
      const payload = { is_active: $("#shipping-active").value === "true", free_shipping_threshold: Number($("#shipping-threshold").value || 0), default_fee: Number($("#shipping-default-fee").value || 0), zones, options };
      const res = await fetch("/api/admin/shipping-settings", { method: "PUT", headers: await authHeaders(), body: JSON.stringify(payload) });
      const data = await res.json(); if (!res.ok) throw Error(data.error || "Shipping save failed");
      state.shipping = data.settings || payload; toast("Shipping settings saved.", "success");
    } catch (err) { toast("Shipping save failed: " + err.message, "error"); }
  }

  /* HERO BANNER ADS */
  const HERO_SPECS = {
    desktop: {
      label: "Desktop",
      recommendedWidth: 2368,
      recommendedHeight: 1080,
      minWidth: 1184,
      minHeight: 540,
      ratioLabel: "2.19:1",
      ratioMin: 1.5,
      ratioMax: 2.8,
      maxSizeBytes: 10 * 1024 * 1024,
      recommendedMaxBytes: 2 * 1024 * 1024
    },
    mobile: {
      label: "Mobile",
      recommendedWidth: 780,
      recommendedHeight: 960,
      minWidth: 390,
      minHeight: 480,
      ratioLabel: "3:4 (0.81:1)",
      ratioMin: 0.55,
      ratioMax: 1.15,
      maxSizeBytes: 10 * 1024 * 1024,
      recommendedMaxBytes: 1.5 * 1024 * 1024
    }
  };
  const heroUploadState = {
    desktop: { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" },
    mobile: { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" }
  };

  function formatHeroBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function isSupportedHeroFile(file) {
    if (!file) return false;
    const type = String(file.type || "").toLowerCase();
    if (["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(type)) return true;
    return /\.(jpe?g|png|webp)$/i.test(file.name || "");
  }

  function evaluateHeroImage(which, width, height, sizeBytes) {
    const spec = HERO_SPECS[which] || HERO_SPECS.desktop;
    const warnings = [];
    const errors = [];
    if (sizeBytes && sizeBytes > spec.maxSizeBytes) {
      errors.push(`File size (${formatHeroBytes(sizeBytes)}) exceeds the 10 MB maximum limit.`);
    } else if (sizeBytes && sizeBytes > spec.recommendedMaxBytes) {
      warnings.push(`File size (${formatHeroBytes(sizeBytes)}) is above the recommended ${formatHeroBytes(spec.recommendedMaxBytes)} for fast loading.`);
    }
    if (width && height) {
      if (width < spec.minWidth || height < spec.minHeight) {
        warnings.push(`Resolution (${width} × ${height} px) is smaller than the ${spec.minWidth} × ${spec.minHeight} px container and may look soft.`);
      }
      const ratio = width / height;
      if (ratio < spec.ratioMin || ratio > spec.ratioMax) {
        warnings.push(`Aspect ratio (${ratio.toFixed(2)}:1) differs from the recommended ${spec.ratioLabel} frame; edges may crop.`);
      }
    }
    return {
      status: errors.length ? "error" : (warnings.length ? "warn" : "ok"),
      errors,
      warnings
    };
  }

  function renderHeroImageMeta(which, { width, height, sizeBytes, formatLabel, sourceLabel, errorMessage } = {}) {
    const box = $(which === "mobile" ? "#hero-mobile-meta" : "#hero-desktop-meta");
    if (!box) return;
    if (!width && !height && !sizeBytes && !errorMessage) {
      box.hidden = true;
      box.innerHTML = "";
      box.className = "hero-image-meta";
      return;
    }
    if (errorMessage) {
      box.hidden = false;
      box.className = "hero-image-meta is-error";
      box.innerHTML = `<strong>Invalid image</strong><div>${esc(errorMessage)}</div>`;
      return;
    }
    const assessment = evaluateHeroImage(which, width, height, sizeBytes);
    const ratioText = width && height ? `${(width / height).toFixed(2)}:1` : "—";
    const dimsText = width && height ? `${width} × ${height} px` : "Detecting dimensions...";
    const sizeText = sizeBytes ? formatHeroBytes(sizeBytes) : (sourceLabel || "External URL");
    const badgeText = assessment.status === "error"
      ? "Unsuitable (Blocked)"
      : (assessment.status === "warn" ? "Warning (Usable)" : "Matches Recommended Specs");
    const messages = [...assessment.errors, ...assessment.warnings];
    box.hidden = false;
    box.className = `hero-image-meta is-${assessment.status}`;
    box.innerHTML = `
      <div class="hero-image-meta-row">
        <strong>${esc(badgeText)}</strong>
        <span>Dimensions: <b>${esc(dimsText)}</b></span>
        <span>Aspect Ratio: <b>${esc(ratioText)}</b></span>
        <span>File Size: <b>${esc(sizeText)}</b></span>
        ${formatLabel ? `<span>Format: <b>${esc(formatLabel)}</b></span>` : ""}
      </div>
      ${messages.length ? `<div>${messages.map(msg => esc(msg)).join(" ")}</div>` : ""}
    `;
  }

  function nextHeroPosition() {
    const maxPos = state.heroBanners.reduce((max, item) => {
      const pos = Number(item?.sort_order || 0);
      return Number.isFinite(pos) && pos > max ? pos : max;
    }, 0);
    return maxPos + 1;
  }

  function heroPositionConflict(position, excludeId) {
    const target = Number(position);
    if (!Number.isFinite(target)) return null;
    return state.heroBanners.find(item => (
      item &&
      item.is_active !== false &&
      String(item.id) !== String(excludeId || "") &&
      Number(item.sort_order) === target
    )) || null;
  }

  function updateHeroPositionHint() {
    const hint = $("#hero-position-hint");
    const posInput = $("#hero-banner-sort");
    const activeInput = $("#hero-banner-active");
    const editingId = $("#hero-banner-id")?.value || "";
    if (!hint || !posInput) return;

    const pos = Number(posInput.value);
    const activePositions = state.heroBanners
      .filter(b => b.is_active !== false && String(b.id) !== String(editingId))
      .map(b => Number(b.sort_order))
      .filter(n => Number.isFinite(n) && n >= 1)
      .sort((a, b) => a - b);

    if (!Number.isInteger(pos) || pos < 1) {
      hint.textContent = "Enter a whole number starting at 1 (Position 1 shows first).";
      hint.style.color = "var(--danger)";
      return;
    }
    if (activeInput?.checked) {
      const conflict = heroPositionConflict(pos, editingId);
      if (conflict) {
        hint.textContent = `Position ${pos} is already used by active banner “${conflict.title}”. Choose another number (e.g. ${nextHeroPosition()}).`;
        hint.style.color = "var(--danger)";
        return;
      }
    }
    hint.style.color = "";
    hint.textContent = activePositions.length
      ? `Position 1 appears first. Active positions in use: ${activePositions.join(", ")}.`
      : "Position 1 appears first on the homepage.";
  }

  function buildHeroOverlayHtml(banner) {
    const title = String(banner?.title || "").trim() || "Hero Banner Headline";
    const eyebrow = String(banner?.eyebrow || "").trim();
    const desc = String(banner?.description || "").trim();
    const btn = String(banner?.button_label || "").trim();
    return `
      ${eyebrow ? `<div class="pv-eyebrow">${esc(eyebrow)}</div>` : ""}
      <h4 class="pv-title">${esc(title)}</h4>
      ${desc ? `<p class="pv-desc">${esc(desc)}</p>` : ""}
      ${btn ? `<span class="pv-btn">${esc(btn)} ↗</span>` : ""}
    `;
  }

  function updateHeroLiveOverlays() {
    const draft = {
      title: $("#hero-banner-title")?.value,
      eyebrow: $("#hero-banner-eyebrow")?.value,
      description: $("#hero-banner-description")?.value,
      button_label: $("#hero-banner-button-label")?.value
    };
    const html = buildHeroOverlayHtml(draft);
    const desktopOverlay = $("#hero-preview-overlay-desktop");
    const mobileOverlay = $("#hero-preview-overlay-mobile");
    if (desktopOverlay) desktopOverlay.innerHTML = html;
    if (mobileOverlay) mobileOverlay.innerHTML = html;
  }

  async function loadHeroBanners() {
    const notice = $("#hero-migration-notice");
    try {
      const res = await fetch("/api/admin/hero-banners", { headers: await authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(data.error || `Could not load banners (HTTP ${res.status}).`);
      state.heroBanners = Array.isArray(data.banners) ? data.banners : [];
      state.heroMeta = data;
      if (notice) {
        if (data.available === false && data.migrationRequired) {
          notice.classList.remove("hidden");
          notice.innerHTML = `<strong>Database setup required:</strong> ${esc(data.message || "Apply the Hero Banner migration before adding banners.")} Run <code>${esc(data.migrationFile || "supabase/migrations/202612110001_hero_banners.sql")}</code> in Supabase SQL Editor.`;
        } else {
          notice.classList.add("hidden");
          notice.innerHTML = "";
        }
      }
      renderHeroBanners();
      return state.heroBanners;
    } catch (error) {
      state.heroBanners = [];
      if (notice) {
        notice.classList.add("hidden");
        notice.innerHTML = "";
      }
      renderHeroBanners(error.message || "Hero banners are unavailable.");
      return [];
    }
  }

  function heroScheduleLabel(banner) {
    const fmt = value => value ? new Date(value).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const start = fmt(banner.starts_at);
    const end = fmt(banner.ends_at);
    if (!start && !end) return "Always on";
    return `${start || "Now"} → ${end || "No end"}`;
  }

  function renderHeroSummary() {
    const el = $("#hero-banner-summary");
    if (!el) return;
    if (!state.heroBanners.length) { el.innerHTML = ""; return; }
    const activeCount = state.heroBanners.filter(b => b.is_active !== false).length;
    const inactiveCount = state.heroBanners.length - activeCount;
    el.innerHTML = `<span><strong>${state.heroBanners.length}</strong> total banner${state.heroBanners.length === 1 ? "" : "s"} · <strong>${activeCount}</strong> active · <strong>${inactiveCount}</strong> inactive</span><span>Homepage displays active banners ordered by Position (1, 2, 3...)</span>`;
  }

  function renderHeroBanners(error) {
    renderHeroSummary();
    const wrap = $("#hero-banner-list"); if (!wrap) return;
    if (error) {
      wrap.innerHTML = `<div class="empty"><strong>Hero banners unavailable</strong>${esc(error)}</div>`;
      return;
    }
    if (!state.heroBanners.length) {
      wrap.innerHTML = `<div class="empty"><strong>No hero banners yet</strong>Click <b>+ Add New Banner</b> to upload your first promotional advertisement.</div>`;
      return;
    }
    const sorted = [...state.heroBanners].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
    wrap.innerHTML = sorted.map((banner, index) => {
      const live = banner.is_active !== false;
      const pos = Number(banner.sort_order) >= 1 ? Number(banner.sort_order) : index + 1;
      const dims = banner.desktop_image_width && banner.desktop_image_height
        ? `${banner.desktop_image_width} × ${banner.desktop_image_height} px`
        : "Detecting...";
      const sizeText = banner.desktop_image_size_bytes
        ? formatHeroBytes(banner.desktop_image_size_bytes)
        : "External URL";
      const mobileDims = banner.mobile_image_url
        ? (banner.mobile_image_width && banner.mobile_image_height
          ? `${banner.mobile_image_width} × ${banner.mobile_image_height} px`
          : "Custom mobile set")
        : "Uses desktop";
      return `<article class="hero-banner-card" data-hero-card="${esc(banner.id)}">
        <div class="hero-banner-thumb">
          <img src="${esc(banner.desktop_image_url)}" alt="${esc(banner.alt_text || banner.title)}" loading="lazy" data-hero-card-img="${esc(banner.id)}">
          <span class="hero-banner-pos-pill">Position ${esc(pos)}</span>
        </div>
        <div class="hero-banner-meta">
          <div class="hero-banner-top">
            <strong>${esc(banner.title)}</strong>
            <span class="badge ${live ? "ok" : "neutral"}">${live ? "Active" : "Inactive"}</span>
          </div>
          <div class="hero-banner-specs-line">
            <span>Dimensions: <b data-hero-card-dims="${esc(banner.id)}">${esc(dims)}</b></span>
            <span>File Size: <b>${esc(sizeText)}</b></span>
            <span>Mobile: <b>${esc(mobileDims)}</b></span>
          </div>
          <div class="muted">${esc(banner.eyebrow || "No eyebrow")} · ${esc(heroScheduleLabel(banner))}</div>
          ${banner.button_label ? `<div class="muted">CTA: ${esc(banner.button_label)} → ${esc(banner.destination_url || "(no link)")}</div>` : ""}
          <div class="hero-banner-pos-controls">
            <label class="muted">Position:
              <input class="hero-pos-input" type="number" min="1" step="1" value="${esc(pos)}" data-hero-pos-input="${esc(banner.id)}" aria-label="Display position for ${esc(banner.title)}">
            </label>
            <button type="button" class="action-btn" data-hero-pos-save="${esc(banner.id)}">Set position</button>
          </div>
        </div>
        <div class="hero-banner-actions">
          <button type="button" class="btn-ghost" data-hero-move="${esc(banner.id)}" data-direction="up" ${index === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="btn-ghost" data-hero-move="${esc(banner.id)}" data-direction="down" ${index === sorted.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="btn-ghost" data-hero-preview="${esc(banner.id)}">Preview</button>
          <button type="button" class="btn-ghost" data-hero-toggle="${esc(banner.id)}">${live ? "Disable" : "Enable"}</button>
          <button type="button" class="btn-ghost" data-hero-edit="${esc(banner.id)}">Edit</button>
          <button type="button" class="btn-ghost danger" data-hero-delete="${esc(banner.id)}">Delete</button>
        </div>
      </article>`;
    }).join("");

    // Auto-fill natural dimensions for cards whose metadata wasn't stored in DB yet.
    wrap.querySelectorAll("[data-hero-card-img]").forEach(img => {
      const id = img.dataset.heroCardImg;
      const label = wrap.querySelector(`[data-hero-card-dims="${CSS.escape(id)}"]`);
      const applyDims = () => {
        if (img.naturalWidth && img.naturalHeight && label && label.textContent === "Detecting...") {
          label.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
        }
      };
      if (img.complete) applyDims();
      else img.addEventListener("load", applyDims, { once: true });
    });
  }

  function toLocalDateTimeInput(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const pad = number => String(number).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function clearHeroObjectUrl(which) {
    if (heroUploadState[which].objectUrl) {
      URL.revokeObjectURL(heroUploadState[which].objectUrl);
      heroUploadState[which].objectUrl = null;
    }
  }

  function updateHeroPreview(which, srcOverride) {
    const input = which === "mobile" ? $("#hero-banner-mobile") : $("#hero-banner-desktop");
    const preview = which === "mobile" ? $("#hero-banner-preview-mobile") : $("#hero-banner-preview-desktop");
    if (!preview) return;
    const url = srcOverride !== undefined ? String(srcOverride || "").trim() : String(input?.value || "").trim();
    if (url) {
      preview.src = url;
      preview.hidden = false;
    } else if (which === "mobile") {
      // Mobile falls back to desktop preview if desktop image is present.
      const desktopPreview = $("#hero-banner-preview-desktop");
      if (desktopPreview && !desktopPreview.hidden && desktopPreview.src) {
        preview.src = desktopPreview.src;
        preview.hidden = false;
      } else {
        preview.removeAttribute("src");
        preview.hidden = true;
      }
    } else {
      preview.removeAttribute("src");
      preview.hidden = true;
      if (!$("#hero-banner-mobile")?.value.trim() && !$("#hero-banner-mobile-file")?.files?.[0]) {
        const mob = $("#hero-banner-preview-mobile");
        if (mob) { mob.removeAttribute("src"); mob.hidden = true; }
      }
    }
    updateHeroLiveOverlays();
  }

  function readBrowserImageDimensions(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error("Could not load image to detect dimensions."));
      img.src = src;
    });
  }

  async function handleHeroFileSelect(which, input) {
    const file = input?.files?.[0];
    clearHeroObjectUrl(which);
    heroUploadState[which] = { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" };

    if (!file) {
      renderHeroImageMeta(which, {});
      updateHeroPreview(which);
      return;
    }

    if (!isSupportedHeroFile(file)) {
      const msg = "Unsupported image format. Please select a JPG, JPEG, PNG, or WebP file.";
      heroUploadState[which].error = msg;
      input.value = "";
      renderHeroImageMeta(which, { errorMessage: msg });
      updateHeroPreview(which);
      toast(msg, "error");
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    heroUploadState[which].objectUrl = objectUrl;
    heroUploadState[which].sizeBytes = file.size;

    updateHeroPreview(which, objectUrl);
    if (which === "desktop" && !$("#hero-banner-mobile")?.value.trim() && !$("#hero-banner-mobile-file")?.files?.[0]) {
      updateHeroPreview("mobile");
    }

    try {
      const dims = await readBrowserImageDimensions(objectUrl);
      heroUploadState[which].width = dims.width;
      heroUploadState[which].height = dims.height;
      const formatLabel = (file.type || file.name.split(".").pop() || "").replace("image/", "").toUpperCase();
      renderHeroImageMeta(which, {
        width: dims.width,
        height: dims.height,
        sizeBytes: file.size,
        formatLabel
      });
      if (file.size > HERO_SPECS[which].maxSizeBytes) {
        heroUploadState[which].error = `File size (${formatHeroBytes(file.size)}) exceeds the 10 MB limit.`;
      }
    } catch {
      renderHeroImageMeta(which, {
        sizeBytes: file.size,
        errorMessage: "Image selected, but browser could not decode its dimensions. Ensure it is a valid JPG, PNG, or WebP."
      });
    }
  }

  async function inspectHeroUrl(which) {
    const fileInput = $(which === "mobile" ? "#hero-banner-mobile-file" : "#hero-banner-desktop-file");
    if (fileInput?.files?.[0]) return; // Uploaded file takes precedence.
    const url = String($(which === "mobile" ? "#hero-banner-mobile" : "#hero-banner-desktop")?.value || "").trim();
    updateHeroPreview(which);
    if (which === "desktop" && !$("#hero-banner-mobile")?.value.trim()) updateHeroPreview("mobile");
    if (!url) {
      heroUploadState[which] = { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" };
      renderHeroImageMeta(which, {});
      return;
    }
    try {
      const dims = await readBrowserImageDimensions(url);
      heroUploadState[which].width = dims.width;
      heroUploadState[which].height = dims.height;
      renderHeroImageMeta(which, {
        width: dims.width,
        height: dims.height,
        sizeBytes: heroUploadState[which].sizeBytes,
        sourceLabel: heroUploadState[which].sizeBytes ? undefined : "External URL"
      });
    } catch {
      renderHeroImageMeta(which, {});
    }
  }

  function previewFileInput(input, preview) {
    const file = input?.files?.[0];
    if (!file || !preview) return;
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
  }

  function resetHeroBannerForm() {
    const form = $("#hero-banner-form"); if (!form) return;
    form.reset();
    clearHeroObjectUrl("desktop");
    clearHeroObjectUrl("mobile");
    heroUploadState.desktop = { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" };
    heroUploadState.mobile = { width: null, height: null, sizeBytes: null, objectUrl: null, error: "" };
    $("#hero-banner-id").value = "";
    $("#hero-banner-active").checked = true;
    $("#hero-banner-sort").value = nextHeroPosition();
    $("#hero-form-title").textContent = "Add New Banner";
    $("#hero-banner-preview-desktop").hidden = true;
    $("#hero-banner-preview-mobile").hidden = true;
    $("#hero-banner-preview-desktop").removeAttribute("src");
    $("#hero-banner-preview-mobile").removeAttribute("src");
    renderHeroImageMeta("desktop", {});
    renderHeroImageMeta("mobile", {});
    $("#save-hero-banner-btn").textContent = "Save banner";
    updateHeroLiveOverlays();
    updateHeroPositionHint();
  }

  function openNewHeroBannerForm() {
    resetHeroBannerForm();
    $("#hero-banner-form")?.classList.remove("hidden");
    $("#hero-banner-title")?.focus();
  }

  function closeHeroBannerForm() {
    resetHeroBannerForm();
    $("#hero-banner-form")?.classList.add("hidden");
  }

  function editHeroBanner(id) {
    const banner = state.heroBanners.find(item => String(item.id) === String(id));
    if (!banner) return;
    resetHeroBannerForm();
    $("#hero-banner-form")?.classList.remove("hidden");
    $("#hero-form-title").textContent = `Edit Banner: ${banner.title}`;
    $("#hero-banner-id").value = banner.id;
    $("#hero-banner-title").value = banner.title || "";
    $("#hero-banner-eyebrow").value = banner.eyebrow || "";
    $("#hero-banner-description").value = banner.description || "";
    $("#hero-banner-button-label").value = banner.button_label || "";
    $("#hero-banner-destination").value = banner.destination_url || "";
    $("#hero-banner-alt").value = banner.alt_text || "";
    $("#hero-banner-sort").value = Number(banner.sort_order) >= 1 ? Number(banner.sort_order) : 1;
    $("#hero-banner-starts").value = toLocalDateTimeInput(banner.starts_at);
    $("#hero-banner-ends").value = toLocalDateTimeInput(banner.ends_at);
    $("#hero-banner-active").checked = banner.is_active !== false;
    $("#hero-banner-desktop").value = banner.desktop_image_url || "";
    $("#hero-banner-mobile").value = banner.mobile_image_url || "";
    heroUploadState.desktop.width = banner.desktop_image_width || null;
    heroUploadState.desktop.height = banner.desktop_image_height || null;
    heroUploadState.desktop.sizeBytes = banner.desktop_image_size_bytes || null;
    heroUploadState.mobile.width = banner.mobile_image_width || null;
    heroUploadState.mobile.height = banner.mobile_image_height || null;
    heroUploadState.mobile.sizeBytes = banner.mobile_image_size_bytes || null;
    $("#save-hero-banner-btn").textContent = "Update banner";
    inspectHeroUrl("desktop");
    inspectHeroUrl("mobile");
    updateHeroLiveOverlays();
    updateHeroPositionHint();
    $("#hero-banner-form").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function openHeroPreviewModal(banner) {
    const modal = $("#hero-preview-modal");
    const title = $("#hero-preview-modal-title");
    const meta = $("#hero-preview-modal-meta");
    const body = $("#hero-preview-modal-body");
    if (!modal || !body || !banner) return;
    const pos = Number(banner.sort_order) >= 1 ? Number(banner.sort_order) : 1;
    const dims = banner.desktop_image_width && banner.desktop_image_height
      ? `${banner.desktop_image_width} × ${banner.desktop_image_height} px`
      : "Unknown dimensions";
    const size = banner.desktop_image_size_bytes ? formatHeroBytes(banner.desktop_image_size_bytes) : "External URL";
    if (title) title.textContent = banner.title || "Hero Banner Preview";
    if (meta) meta.textContent = `Position ${pos} · ${banner.is_active !== false ? "Active" : "Inactive"} · ${dims} · ${size}`;
    const overlayHtml = buildHeroOverlayHtml(banner);
    const mobileSrc = banner.mobile_image_url || banner.desktop_image_url;
    body.innerHTML = `
      <div class="hero-banner-preview">
        <div class="hero-preview-stage">
          <span class="hero-preview-tag">Desktop Storefront View</span>
          <div class="hero-preview-frame">
            <img src="${esc(banner.desktop_image_url)}" alt="${esc(banner.alt_text || banner.title)}">
            <div class="hero-preview-overlay">${overlayHtml}</div>
          </div>
        </div>
        <div class="hero-preview-stage">
          <span class="hero-preview-tag">Mobile View ${banner.mobile_image_url ? "(Custom Mobile Image)" : "(Responsive Desktop Fallback)"}</span>
          <div class="hero-preview-frame hero-preview-frame--mobile">
            <img src="${esc(mobileSrc)}" alt="${esc(banner.alt_text || banner.title)}">
            <div class="hero-preview-overlay">${overlayHtml}</div>
          </div>
        </div>
      </div>
    `;
    modal.classList.add("show");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeHeroPreviewModal() {
    const modal = $("#hero-preview-modal");
    if (!modal) return;
    modal.classList.remove("show");
    modal.setAttribute("aria-hidden", "true");
  }

  async function uploadHeroFile(file) {
    if (!file || !file.size) return "";
    if (file.size > 10 * 1024 * 1024) throw Error("Each banner image must be 10 MB or smaller.");
    if (!isSupportedHeroFile(file)) throw Error("Use JPG, JPEG, PNG or WebP banner images.");

    const formData = new FormData();
    formData.append("image", file, file.name);
    try {
      const headers = await uploadAuthHeaders();
      const res = await fetch("/api/admin/hero-banners/upload", {
        method: "POST",
        headers,
        body: formData
      });
      if (res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || `Image upload failed (HTTP ${res.status}).`);
        return data.url;
      }
    } catch (uploadError) {
      if (uploadError && !/404|Failed to fetch/i.test(uploadError.message || "")) {
        throw uploadError;
      }
    }

    const mime = ["image/jpeg", "image/png", "image/webp"].includes(file.type)
      ? file.type
      : (/\.png$/i.test(file.name) ? "image/png" : (/\.webp$/i.test(file.name) ? "image/webp" : "image/jpeg"));
    const objectPath = `hero/${Date.now()}-${Math.random().toString(36).slice(2)}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const up = await db.storage.from("hfd-product-media").upload(objectPath, file, { upsert: false, contentType: mime });
    if (up.error) throw up.error;
    return db.storage.from("hfd-product-media").getPublicUrl(objectPath).data.publicUrl;
  }

  async function saveHeroBanner(event) {
    event.preventDefault();
    const button = $("#save-hero-banner-btn");
    const id = $("#hero-banner-id").value;
    button.disabled = true; button.textContent = "Saving...";
    try {
      const title = $("#hero-banner-title").value.trim();
      if (!title) throw Error("Add a banner name / title for the hero banner.");

      const sortOrder = Number($("#hero-banner-sort").value);
      if (!Number.isInteger(sortOrder) || sortOrder < 1) {
        throw Error("Display Order / Banner Position must be a whole number starting at 1.");
      }
      const isActive = $("#hero-banner-active").checked;
      if (isActive) {
        const conflict = heroPositionConflict(sortOrder, id);
        if (conflict) {
          throw Error(`Display position ${sortOrder} is already used by active banner “${conflict.title}”. Choose a different position.`);
        }
      }

      if (heroUploadState.desktop.error) throw Error(heroUploadState.desktop.error);
      if (heroUploadState.mobile.error) throw Error(heroUploadState.mobile.error);

      const desktopFile = $("#hero-banner-desktop-file").files?.[0];
      const mobileFile = $("#hero-banner-mobile-file").files?.[0];
      if (!desktopFile && !$("#hero-banner-desktop").value.trim()) {
        throw Error("Upload a desktop banner image or enter an image URL.");
      }

      if (desktopFile) $("#hero-banner-desktop").value = await uploadHeroFile(desktopFile);
      if (mobileFile) $("#hero-banner-mobile").value = await uploadHeroFile(mobileFile);

      const payload = {
        title,
        eyebrow: $("#hero-banner-eyebrow").value.trim(),
        description: $("#hero-banner-description").value.trim(),
        button_label: $("#hero-banner-button-label").value.trim(),
        destination_url: $("#hero-banner-destination").value.trim(),
        alt_text: $("#hero-banner-alt").value.trim(),
        sort_order: sortOrder,
        is_active: isActive,
        desktop_image_url: $("#hero-banner-desktop").value.trim(),
        desktop_image_width: heroUploadState.desktop.width || null,
        desktop_image_height: heroUploadState.desktop.height || null,
        desktop_image_size_bytes: heroUploadState.desktop.sizeBytes || null,
        mobile_image_url: $("#hero-banner-mobile").value.trim(),
        mobile_image_width: $("#hero-banner-mobile").value.trim() ? (heroUploadState.mobile.width || null) : null,
        mobile_image_height: $("#hero-banner-mobile").value.trim() ? (heroUploadState.mobile.height || null) : null,
        mobile_image_size_bytes: $("#hero-banner-mobile").value.trim() ? (heroUploadState.mobile.sizeBytes || null) : null,
        starts_at: $("#hero-banner-starts").value ? new Date($("#hero-banner-starts").value).toISOString() : null,
        ends_at: $("#hero-banner-ends").value ? new Date($("#hero-banner-ends").value).toISOString() : null
      };

      const res = await fetch(id ? `/api/admin/hero-banners/${encodeURIComponent(id)}` : "/api/admin/hero-banners", {
        method: id ? "PATCH" : "POST",
        headers: await authHeaders(),
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(data.error || `Save failed (HTTP ${res.status}).`);
      toast(id ? "Hero banner updated and homepage order synced." : "Hero banner saved and published.", "success");
      closeHeroBannerForm();
      await loadHeroBanners();
    } catch (error) {
      toast("Hero banner save failed: " + (error.message || error), "error");
    } finally {
      button.disabled = false;
      button.textContent = id ? "Update banner" : "Save banner";
    }
  }

  async function onHeroBannerListClick(event) {
    const edit = event.target.closest("[data-hero-edit]")?.dataset.heroEdit;
    const del = event.target.closest("[data-hero-delete]")?.dataset.heroDelete;
    const toggle = event.target.closest("[data-hero-toggle]")?.dataset.heroToggle;
    const preview = event.target.closest("[data-hero-preview]")?.dataset.heroPreview;
    const posSave = event.target.closest("[data-hero-pos-save]")?.dataset.heroPosSave;
    const move = event.target.closest("[data-hero-move]")?.dataset.heroMove;
    const direction = event.target.closest("[data-hero-move]")?.dataset.direction;
    try {
      if (preview) {
        const banner = state.heroBanners.find(item => String(item.id) === String(preview));
        if (banner) openHeroPreviewModal(banner);
        return;
      }
      if (edit) return editHeroBanner(edit);
      if (del) {
        const banner = state.heroBanners.find(item => String(item.id) === String(del));
        const ok = await confirmDialog(`Delete the hero banner “${banner?.title || del}”? This cannot be undone.`, "Delete hero banner", "Delete");
        if (!ok) return;
        const res = await fetch(`/api/admin/hero-banners/${encodeURIComponent(del)}`, { method: "DELETE", headers: await authHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || `Delete failed (HTTP ${res.status}).`);
        toast("Hero banner deleted.", "success");
        return loadHeroBanners();
      }
      if (toggle) {
        const banner = state.heroBanners.find(item => String(item.id) === String(toggle));
        if (!banner) return;
        const nextActive = banner.is_active === false;
        const payload = { is_active: nextActive };
        if (nextActive && heroPositionConflict(banner.sort_order, banner.id)) {
          const freePos = nextHeroPosition();
          payload.sort_order = freePos;
        }
        const res = await fetch(`/api/admin/hero-banners/${encodeURIComponent(toggle)}`, {
          method: "PATCH",
          headers: await authHeaders(),
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || `Update failed (HTTP ${res.status}).`);
        toast(nextActive
          ? (payload.sort_order ? `Hero banner enabled at Position ${payload.sort_order}.` : "Hero banner enabled.")
          : "Hero banner disabled and removed from homepage.", "success");
        return loadHeroBanners();
      }
      if (posSave) {
        const input = $(`[data-hero-pos-input="${CSS.escape(posSave)}"]`);
        const newPos = Number(input?.value);
        if (!Number.isInteger(newPos) || newPos < 1) {
          throw Error("Display position must be a whole number starting at 1.");
        }
        const banner = state.heroBanners.find(item => String(item.id) === String(posSave));
        if (!banner) return;
        if (banner.is_active !== false) {
          const conflict = heroPositionConflict(newPos, posSave);
          if (conflict) {
            throw Error(`Position ${newPos} is already assigned to active banner “${conflict.title}”. Use ↑ / ↓ arrows to swap or choose another position.`);
          }
        }
        const res = await fetch(`/api/admin/hero-banners/${encodeURIComponent(posSave)}`, {
          method: "PATCH",
          headers: await authHeaders(),
          body: JSON.stringify({ sort_order: newPos })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || `Position update failed (HTTP ${res.status}).`);
        toast(`Banner moved to Position ${newPos}.`, "success");
        return loadHeroBanners();
      }
      if (move && direction) {
        const sorted = [...state.heroBanners].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
        const index = sorted.findIndex(item => String(item.id) === String(move));
        const target = direction === "up" ? index - 1 : index + 1;
        if (index < 0 || target < 0 || target >= sorted.length) return;
        const nextOrder = [...sorted];
        const [movedItem] = nextOrder.splice(index, 1);
        nextOrder.splice(target, 0, movedItem);
        const res = await fetch("/api/admin/hero-banners/reorder", {
          method: "POST",
          headers: await authHeaders(),
          body: JSON.stringify({ order: nextOrder.map(item => item.id) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || `Reorder failed (HTTP ${res.status}).`);
        toast("Banner display order updated.", "success");
        return loadHeroBanners();
      }
    } catch (error) {
      toast("Hero banner action failed: " + (error.message || error), "error");
    }
  }

  init();
})();
