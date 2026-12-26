(() => {
  "use strict";
  const page = document.body?.dataset.page;
  if (!["hfd-designer", "hfd-designer-photo", "hfd-designer-floor-plan"].includes(page)) return;

  const $ = selector => document.querySelector(selector);
  const state = {
    mode: "photo",
    status: "idle",
    file: null,
    objectUrl: "",
    assetId: "",
    projectId: "",
    roomId: "",
    rooms: [],
    analysis: null,
    uploadRequest: null,
    generationRequest: null,
    roomConfigs: {},
    photoConfig: null,
    draftRoomConfig: null,
    selectedRoomIds: new Set(),
    planView: { scale: 1, x: 0, y: 0 }
    ,floorStep: 0
    ,floorSteps: ["Upload Floor Plan","Select Room","Measurements","Architectural Details","Design Style","Colors","Furniture","Special Requirements","Review"]
    ,measurementUnit: "m"
    ,ceilingUnit: "m"
    ,architecturalDetails: []
    ,architecturalNotes: ""
    ,dislikedColors: ""
    ,materials: ""
  };

  function toast(message) {
    const node = $(".toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(node._timer);
    node._timer = setTimeout(() => node.classList.remove("show"), 5000);
  }

  async function requireSession() {
    if (!window.HFD_SUPABASE?.auth) return null;
    const { data } = await window.HFD_SUPABASE.auth.getSession();
    return data?.session?.access_token ? data.session : null;
  }

  async function designerApiFetch(url, options = {}) {
    let session = await requireSession();
    if (!session) throw new Error("Your sign-in expired. Sign in again to continue.");
    const request = currentSession => fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${currentSession.access_token}` }
    });
    let response = await request(session);
    if (response.status === 401) {
      const { data, error } = await window.HFD_SUPABASE.auth.refreshSession();
      session = data?.session;
      if (error || !session?.access_token) {
        const returnTo = page === "hfd-designer-floor-plan" ? "hfd-designer-floor-plan.html" : "hfd-designer-photo.html";
        location.replace(`login.html?returnTo=${encodeURIComponent(returnTo)}`);
        throw new Error("Your sign-in expired. Sign in again to continue.");
      }
      response = await request(session);
    }
    return response;
  }

  function setStatus(status, message = "") {
    state.status = status;
    $("#designer-status").textContent = message;
    updateGenerateState();
  }

  function updateGenerateState() {
    const ready = state.status === "uploaded" || state.status === "ready";
    const readySelectedCount = state.selectedRoomIds.size;
    $("#designer-generate").disabled = !ready || (state.mode === "floor-plan" && readySelectedCount < 1) || Boolean(state.generationRequest);
    const button = $("#designer-generate");
    if (button) {
      button.firstChild.textContent = readySelectedCount > 1
        ? `Generate ${readySelectedCount} selected rooms `
        : readySelectedCount === 1
          ? "Generate selected room "
          : "Generate design ";
    }
  }

  function showLoader(message, indeterminate = true) {
    $("#designer-loader-message").textContent = message;
    $("#designer-loader-progress").hidden = indeterminate;
    $("#designer-loader-percent").hidden = indeterminate;
    $("#designer-loader").hidden = false;
  }

  function hideLoader() {
    $("#designer-loader").classList.add("is-leaving");
    setTimeout(() => {
      $("#designer-loader").hidden = true;
      $("#designer-loader").classList.remove("is-leaving");
      $("#designer-loader-progress-bar").style.width = "0";
    }, 180);
  }

  function removeFilePreview() {
    $("#designer-upload")?.querySelector(".designer-file-preview")?.remove();
  }

  function clearRoomOverlays() {
    $("#designer-upload")?.querySelector(".designer-room-overlay")?.remove();
    $("#designer-upload")?.querySelector(".designer-plan-canvas")?.remove();
    $("#designer-upload")?.querySelector(".designer-plan-toolbar")?.remove();
    $("#designer-upload")?.querySelector(".designer-plan-stage")?.classList.remove("designer-plan-stage");
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function normalizeRoomCategory(name) {
    return window.HFDDesignerCatalog.normalizeRoomCategory(name);
  }

  function defaultRoomConfig(room = {}) {
    const name = room.name || "Room";
    return {
      roomName: name,
      normalizedCategory: room.room_type || normalizeRoomCategory(name),
      style: "Modern Minimalist",
      customStyle: "",
      ceilingHeight: "",
      width: "",
      length: "",
      area: "",
      palette: "Neutral",
      paletteColors: [],
      customColors: [],
      instructions: "",
      measurementUnit: "m",
      architecturalDetails: [],
      architecturalNotes: "",
      dislikedColors: "",
      materials: "",
      selectedProductIds: []
    };
  }

  function getSelectedRoom() {
    return state.rooms.find(room => String(room.id) === String(state.roomId)) || null;
  }

  function getRoomConfig() {
    if (state.mode === "photo") {
      if (!state.photoConfig) state.photoConfig = defaultRoomConfig({ name: "Living Room", room_type: "Living Room" });
      return state.photoConfig;
    }
    if (!state.roomId) {
      if (!state.draftRoomConfig) {
        state.draftRoomConfig = defaultRoomConfig();
      }
      return state.draftRoomConfig;
    }
    if (!state.roomConfigs[state.roomId]) {
      const room = getSelectedRoom();
      const metadata = room?.metadata || {};
      const measurements = room?.measurements || {};
      state.roomConfigs[state.roomId] = {
        ...defaultRoomConfig(room),
        roomName: metadata.customerName || room?.name || "Room",
        normalizedCategory: metadata.normalizedCategory || room?.room_type || normalizeRoomCategory(metadata.customerName || room?.name),
        style: metadata.interiorStyle || "Modern Minimalist",
        customStyle: metadata.customStyle || "",
        ceilingHeight: measurements.ceilingHeight ?? "",
        width: measurements.width ?? "",
        length: measurements.length ?? "",
        area: measurements.area ?? "",
        palette: metadata.palette || "Neutral",
        paletteColors: Array.isArray(metadata.paletteColors) ? metadata.paletteColors : [],
        customColors: Array.isArray(metadata.customColors) ? metadata.customColors : [],
        instructions: metadata.instructions || "",
        measurementUnit: measurements.unit || metadata.measurementUnit || "m",
        architecturalDetails: Array.isArray(metadata.architecturalDetails) ? metadata.architecturalDetails : [],
        architecturalNotes: metadata.architecturalNotes || "",
        dislikedColors: metadata.dislikedColors || "",
        materials: metadata.materials || "",
        selectedProductIds: Array.isArray(metadata.selectedProductIds) ? metadata.selectedProductIds : []
      };
    }
    return state.roomConfigs[state.roomId];
  }

  function calculateRoomArea() {
    const width = Number($("#designer-room-width")?.value);
    const length = Number($("#designer-room-length")?.value);
    const output = $("#designer-room-area");
    if (!output) return "";
    if (Number.isFinite(width) && Number.isFinite(length) && width > 0 && length > 0) {
      const area = width * length;
      output.hidden = false;
      output.textContent = `${area.toFixed(2)} m²`;
      return String(Number(area.toFixed(2)));
    }
    output.hidden = true;
    output.textContent = "";
    return "";
  }

  function renderCustomColors(config) {
    const list = $("#designer-custom-color-list");
    if (!list) return;
    list.innerHTML = (config.customColors || []).map(color =>
      `<button type="button" class="designer-custom-color-chip" data-remove-custom-color="${escapeHtml(color)}" style="--chip:${escapeHtml(color)}" aria-label="Remove custom color ${escapeHtml(color)}"><span aria-hidden="true"></span><strong>${escapeHtml(color.toUpperCase())}</strong><span aria-hidden="true">×</span></button>`
    ).join("");
  }

  function renderColorPreference(config) {
    const colors = getPaletteColors(config.palette, config.customColors, config.paletteColors);
    const roomRequired = state.mode === "floor-plan" && !state.roomId;
    document.querySelectorAll(".designer-palette").forEach(button => {
      const selected = button.dataset.palette === config.palette;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = roomRequired;
    });
    const customColors = $("#designer-custom-colors");
    if (customColors) customColors.hidden = roomRequired || config.palette !== "Custom";
    const colorInput = $("#designer-custom-color");
    const addColorButton = $("#designer-add-custom-color");
    if (colorInput) colorInput.disabled = roomRequired;
    if (addColorButton) addColorButton.disabled = roomRequired;
    if (colorInput && config.palette === "Custom" && config.customColors?.length) {
      colorInput.value = config.customColors[config.customColors.length - 1];
    }
    renderCustomColors(config);
    const output = $("#designer-selected-colors");
    if (output) {
      output.textContent = roomRequired
        ? "Select a detected room before choosing room-specific colors."
        : colors.length
        ? `Selected colors: ${colors.join(", ")}`
        : "Choose a custom color to add it to this room.";
    }
  }

  function setRoomConfigEnabled(enabled) {
    const panel = $("#designer-room-config");
    if (!panel) return;
    panel.setAttribute("aria-disabled", String(!enabled));
    panel.querySelectorAll("input, select, textarea, button").forEach(control => {
      control.disabled = !enabled;
    });
  }

  function renderRoomConfig() {
    const config = getRoomConfig();
    if (!state.roomId) {
      setRoomConfigEnabled(false);
      return;
    }
    setRoomConfigEnabled(true);
    $("#designer-room-name").value = config.roomName || "";
    $("#designer-style").value = ["Modern Minimalist","Contemporary","Scandinavian","Modern Luxury","Japandi","Classic","Industrial","Organic Modern","Other"].includes(config.style) ? config.style : "Modern Minimalist";
    $("#designer-custom-style").value = config.customStyle || "";
    $("#designer-custom-style-field").hidden = config.style !== "Other";
    $("#designer-ceiling-height").value = config.ceilingHeight || "";
    $("#designer-room-width").value = config.width || "";
    $("#designer-room-length").value = config.length || "";
    $("#designer-instructions").value = config.instructions || "";
    if ($("#designer-measurement-unit")) $("#designer-measurement-unit").value = config.measurementUnit || "m";
    if ($("#designer-disliked-colors")) $("#designer-disliked-colors").value = config.dislikedColors || "";
    if ($("#designer-materials")) $("#designer-materials").value = config.materials || "";
    document.querySelectorAll("#designer-architectural-details input[type=checkbox]").forEach(input => {
      input.checked = (config.architecturalDetails || []).includes(input.value);
    });
    if ($("#designer-architectural-notes")) $("#designer-architectural-notes").value = config.architecturalNotes || "";
    calculateRoomArea();
    renderColorPreference(config);
    renderStoreProducts();
  }

  function renderFloorProgress() {
    if (state.mode !== "floor-plan") return;
    const progress = $("#designer-guided-progress");
    if (!progress) return;
    let step = state.floorStep || 0;
    if (state.status === "idle" || state.status === "selecting_file") step = 0;
    else if (!state.roomId) step = 1;
    progress.innerHTML = state.floorSteps.map((label, index) =>
      `<span class="${index === step ? "is-current" : index < step ? "is-complete" : ""}"><b>${index + 1}</b><small>${escapeHtml(label)}</small></span>`
    ).join("");
  }

  function renderReviewBrief() {
    if (state.mode !== "floor-plan" || !state.roomId) return;
    const panel = $("#designer-review");
    if (!panel) return;
    const config = getRoomConfig();
    panel.hidden = state.floorStep !== 8;
    if (panel.hidden) return;
    panel.innerHTML = `
      <strong>Review Your Design Brief</strong>
      <dl>
        <dt>Selected room</dt><dd>${escapeHtml(config.roomName || "Room")}</dd>
        <dt>Measurements</dt><dd>${escapeHtml([config.width, config.length].filter(Boolean).join(" × ") || "Not provided")} ${escapeHtml(config.measurementUnit || "m")}</dd>
        <dt>Ceiling height</dt><dd>${escapeHtml(config.ceilingHeight || "Not provided")} ${escapeHtml(config.measurementUnit || "m")}</dd>
        <dt>Architectural details</dt><dd>${escapeHtml([...(config.architecturalDetails || []), config.architecturalNotes].filter(Boolean).join(", ") || "Not provided")}</dd>
        <dt>Interior style</dt><dd>${escapeHtml(config.style || "Modern Minimalist")}</dd>
        <dt>Colors</dt><dd>${escapeHtml(getPaletteColors(config.palette, config.customColors, config.paletteColors).join(", ") || config.palette)}</dd>
        <dt>Colors disliked</dt><dd>${escapeHtml(config.dislikedColors || "None")}</dd>
        <dt>Furniture and products</dt><dd>${escapeHtml((config.selectedProductIds || []).length ? "Selected HFD products" : "No products selected")}</dd>
        <dt>Materials and finishes</dt><dd>${escapeHtml(config.materials || "Not specified")}</dd>
        <dt>Additional requirements</dt><dd>${escapeHtml(config.instructions || "None")}</dd>
      </dl>
      <button type="button" id="designer-edit-review">Edit answers</button>
    `;
    $("#designer-edit-review")?.addEventListener("click", () => {
      state.floorStep = 2;
      panel.hidden = true;
      renderFloorProgress();
    });
  }

  function renderStoreProducts() {
    const grid = $("#designer-store-grid");
    const categoryNode = $("#designer-store-category");
    if (!grid) return;
    const config = getRoomConfig();
    const category = config.normalizedCategory || normalizeRoomCategory(config.roomName);
    if (categoryNode) categoryNode.textContent = category === "Other" ? "Related HFD catalogue" : `${category} products`;
    const products = window.HFDDesignerCatalog.matchingProducts(category, window.HFD_PRODUCTS);
    if (!products.length) {
      grid.innerHTML = `<div class="designer-store-empty">${category === "Other" ? "Enter a room name to find relevant HFD products." : "No matching products are available in the HFD Store catalogue."}</div>`;
      return;
    }
    grid.innerHTML = products.slice(0, 24).map(product => {
      const image = product.image || (product.images || [])[0] || "";
      const selected = (config.selectedProductIds || []).includes(String(product.id));
      return `<button type="button" class="designer-store-card ${selected ? "is-selected" : ""}" data-product-id="${escapeHtml(product.id)}" aria-pressed="${selected}">
        ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy">` : `<span aria-hidden="true">◇</span>`}
        <span><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.currency || "EGP")} ${Number(product.price || 0).toLocaleString("en-US")}</small></span>
      </button>`;
    }).join("");
    grid.querySelectorAll("[data-product-id]").forEach(card => {
      card.addEventListener("click", () => {
        const id = String(card.dataset.productId);
        const selected = new Set(config.selectedProductIds || []);
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        config.selectedProductIds = Array.from(selected);
        card.classList.toggle("is-selected", selected.has(id));
        card.setAttribute("aria-pressed", String(selected.has(id)));
        persistRoomConfig();
      });
    });
  }

  let roomSaveTimer = 0;
  async function persistRoomConfig(roomId = state.roomId) {
    if (state.mode === "photo") {
      if (!state.projectId) return true;
      const config = getRoomConfig();
      const response = await designerApiFetch(`/api/designer/projects/${encodeURIComponent(state.projectId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          colorPreference: {
            palette: config.palette,
            paletteColors: getPaletteColors(config.palette, config.customColors, config.paletteColors),
            customColors: config.customColors
          }
        })
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error?.message || "Color preferences could not be saved.");
      }
      return true;
    }
    if (!roomId) return true;
    const projectId = state.projectId;
    const activeConfig = String(roomId) === String(state.roomId)
      ? getRoomConfig()
      : state.roomConfigs[roomId];
    if (!activeConfig) throw new Error("The selected room configuration is unavailable.");
    const config = { ...activeConfig, customColors: [...activeConfig.customColors], selectedProductIds: [...activeConfig.selectedProductIds] };
    if (String(roomId) === String(state.roomId)) {
      config.area = calculateRoomArea();
    } else {
      const width = Number(config.width);
      const length = Number(config.length);
      config.area = Number.isFinite(width) && width > 0 && Number.isFinite(length) && length > 0
        ? String(Number((width * length).toFixed(2)))
        : config.area || "";
    }
    const response = await designerApiFetch(`/api/designer/rooms/${encodeURIComponent(roomId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        roomName: config.roomName,
        normalizedCategory: config.normalizedCategory,
        style: config.style,
        customStyle: config.customStyle,
        ceilingHeight: config.ceilingHeight,
        width: config.width,
        length: config.length,
        area: config.area,
        unit: "m",
        measurementUnit: config.measurementUnit || "m",
        architecturalDetails: config.architecturalDetails || [],
        architecturalNotes: config.architecturalNotes || "",
        dislikedColors: config.dislikedColors || "",
        materials: config.materials || "",
        palette: config.palette,
        paletteColors: getPaletteColors(config.palette, config.customColors, config.paletteColors),
        customColors: config.customColors,
        instructions: config.instructions,
        selectedProductIds: config.selectedProductIds
      })
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error?.message || "Room settings could not be saved.");
    }
    return true;
  }

  function getPaletteColors(palette, customColors = null, savedPaletteColors = null) {
    if (palette === "Custom") return Array.isArray(customColors) ? customColors.slice(0, 6) : [];
    if (Array.isArray(savedPaletteColors) && savedPaletteColors.length) {
      return savedPaletteColors
        .filter(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))
        .slice(0, 6);
    }
    const button = Array.from(document.querySelectorAll(".designer-palette")).find(item => item.dataset.palette === palette);
    return Array.from(button?.querySelectorAll(".designer-palette-swatches i") || [])
      .map(swatch => swatch.style.getPropertyValue("--swatch"))
      .filter(color => /^#[0-9a-f]{6}$/i.test(color));
  }

  function queueRoomPersist() {
    clearTimeout(roomSaveTimer);
    roomSaveTimer = setTimeout(() => {
      persistRoomConfig().catch(error => toast(error.message));
    }, 350);
  }

  function roomPolygonPoints(room, imageSize) {
    const points = Array.isArray(room?.polygon) ? room.polygon : [];
    const width = Math.max(1, Number(imageSize?.width) || 1);
    const height = Math.max(1, Number(imageSize?.height) || 1);
    return points
      .map(point => Array.isArray(point) ? point : (point && typeof point === "object" ? [point.x, point.y] : null))
      .filter(point => Array.isArray(point) && point.length >= 2 && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
      .map(point => {
        const x = Number(point[0]);
        const y = Number(point[1]);
        // If coordinates look normalized (0..1), scale to image size.
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1 && width > 1 && height > 1) return [x * width, y * height];
        return [x, y];
      });
  }

  function isSelectableRoom(room) {
    if (!room || typeof room !== "object" || !String(room.id || "").trim()) return false;
    const points = roomPolygonPoints(room, { width: 1, height: 1 });
    if (points.length < 3) return false;
    let twiceArea = 0;
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      twiceArea += current[0] * next[1] - next[0] * current[1];
    }
    return Number.isFinite(twiceArea) && Math.abs(twiceArea) > 1e-8;
  }

  function syncRoomSelection(roomId) {
    if (state.roomId && String(roomId || "") !== String(state.roomId)) {
      clearTimeout(roomSaveTimer);
      persistRoomConfig().catch(error => toast(error.message));
    }
    state.roomId = roomId || "";
    if (roomId) state.selectedRoomIds.add(String(roomId));
    else state.selectedRoomIds = new Set();
    try {
      if (state.projectId && state.roomId) sessionStorage.setItem(`hfd-designer-room:${state.projectId}`, state.roomId);
    } catch {}
    const roomList = $("#designer-room-list");
    roomList?.querySelectorAll("[data-room-id]").forEach(item => {
      const selected = item.dataset.roomId === state.roomId;
      item.classList.toggle("is-selected", selected);
      const input = item.querySelector("input[type=checkbox]");
      if (input) input.checked = state.selectedRoomIds.has(item.dataset.roomId);
    });
    $("#designer-upload")?.querySelectorAll(".designer-room-shape").forEach(shape => {
      shape.classList.toggle("is-selected", shape.dataset.roomId === state.roomId);
    });
    if (state.roomId) {
      state.floorStep = 2;
      renderRoomConfig();
      renderFloorProgress();
      setStatus("ready", "Room selected. Configure your design and generate.");
      updateGenerateState();
    } else {
      setRoomConfigEnabled(state.mode === "photo");
      const grid = $("#designer-store-grid");
      if (grid) grid.innerHTML = `<div class="designer-store-empty">Select a room to browse relevant HFD Store products.</div>`;
      renderColorPreference(getRoomConfig());
    }
  }

  function renderRoomOverlays(rooms, imageSize) {
    clearRoomOverlays();
    const preview = $("#designer-upload")?.querySelector(".designer-file-preview");
    const img = preview?.querySelector("img");
    if (!preview || !img || !Array.isArray(rooms) || !rooms.length) return;
    const width = Math.max(1, Number(imageSize?.width) || img.naturalWidth || 1);
    const height = Math.max(1, Number(imageSize?.height) || img.naturalHeight || 1);
    preview.classList.add("designer-plan-stage");
    let canvas = preview.querySelector(".designer-plan-canvas");
    if (!canvas) {
      canvas = document.createElement("div");
      canvas.className = "designer-plan-canvas";
      preview.insertBefore(canvas, preview.firstChild);
      if (img.parentElement === preview) {
        preview.insertBefore(canvas, img);
        canvas.appendChild(img);
      }
    }
    preview.querySelector(".designer-plan-toolbar")?.remove();
    const toolbar = document.createElement("div");
    toolbar.className = "designer-plan-toolbar";
    toolbar.innerHTML = `<button type="button" data-plan-zoom="in" aria-label="Zoom in">＋</button><button type="button" data-plan-zoom="out" aria-label="Zoom out">−</button><button type="button" data-plan-fit aria-label="Fit plan">□</button>`;
    preview.appendChild(toolbar);
    const applyPlanView = () => {
      canvas.style.transform = `translate(${state.planView.x}px, ${state.planView.y}px) scale(${state.planView.scale})`;
    };
    toolbar.querySelector('[data-plan-zoom="in"]').addEventListener("click", () => {
      state.planView.scale = Math.min(4, state.planView.scale * 1.25);
      applyPlanView();
    });
    toolbar.querySelector('[data-plan-zoom="out"]').addEventListener("click", () => {
      state.planView.scale = Math.max(1, state.planView.scale / 1.25);
      if (state.planView.scale === 1) { state.planView.x = 0; state.planView.y = 0; }
      applyPlanView();
    });
    toolbar.querySelector("[data-plan-fit]").addEventListener("click", () => {
      state.planView = { scale: 1, x: 0, y: 0 };
      applyPlanView();
    });
    let drag = null;
    preview.addEventListener("pointerdown", event => {
      if (event.target.closest("[data-plan-zoom], [data-plan-fit]")) return;
      if (state.planView.scale <= 1) return;
      drag = { x: event.clientX - state.planView.x, y: event.clientY - state.planView.y };
      preview.classList.add("is-panning");
      preview.setPointerCapture?.(event.pointerId);
    });
    preview.addEventListener("pointermove", event => {
      if (!drag) return;
      state.planView.x = event.clientX - drag.x;
      state.planView.y = event.clientY - drag.y;
      applyPlanView();
    });
    preview.addEventListener("pointerup", () => {
      drag = null;
      preview.classList.remove("is-panning");
    });
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("designer-room-overlay");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

    rooms.forEach((room, index) => {
      const pts = roomPolygonPoints(room, { width, height });
      if (pts.length < 3) return;
      const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      polygon.setAttribute("points", pts.map(p => `${p[0]},${p[1]}`).join(" "));
      polygon.classList.add("designer-room-shape");
      polygon.dataset.roomId = String(room.id || `room-${index + 1}`);
      polygon.setAttribute("tabindex", "0");
      polygon.setAttribute("role", "button");
      const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
      title.textContent = String(room.metadata?.customerName || room.name || `Room ${index + 1}`);
      polygon.appendChild(title);
      polygon.addEventListener("click", () => syncRoomSelection(polygon.dataset.roomId));
      polygon.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); syncRoomSelection(polygon.dataset.roomId); }
      });
      svg.appendChild(polygon);

      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
      const cy = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
      label.setAttribute("x", String(cx));
      label.setAttribute("y", String(cy));
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("dominant-baseline", "middle");
      label.classList.add("designer-room-label");
      label.textContent = String(room.name || `Room ${index + 1}`).slice(0, 28);
      svg.appendChild(label);
    });

    canvas.appendChild(svg);
    syncRoomSelection(state.roomId);
  }

  function renderRoomList(rooms) {
    const roomList = $("#designer-room-list");
    if (!roomList) return;
    roomList.dataset.hasRooms = rooms.length ? "true" : "false";
    roomList.innerHTML = rooms.map((room, index) => {
      const roomId = String(room.id);
      const confidence = Math.round((Number(room.confidence) || 0) * 100);
      const label = room.metadata?.customerName || room.name || `Room ${index + 1}`;
      const type = room.metadata?.normalizedCategory || room.room_type || room.roomType || "Unlabeled room";
      const detectedLabel = room.metadata?.extractedLabel;
      const review = room.reviewRequired || room.metadata?.reviewRequired ? "Review" : "Detected";
      const labelStatus = room.labelStatus || room.metadata?.labelStatus || "missing";
      const uncertainty = room.uncertainty || room.metadata?.uncertainty;
      const hasConfiguration = Boolean(
        room.metadata?.customerName
        || room.metadata?.instructions
        || room.metadata?.interiorStyle
        || room.metadata?.selectedProductIds?.length
      );
      const readiness = review === "Review" ? "Awaiting review" : (hasConfiguration ? "Configured" : "Incomplete");
      const floorName = room.metadata?.floorName;
      return `<label class="designer-room-list-item" data-room-id="${escapeHtml(roomId)}">
        <input type="checkbox" name="designer-room-generation" value="${escapeHtml(roomId)}">
        <span><strong>${escapeHtml(label)}</strong><span class="designer-room-list-meta">${floorName ? `${escapeHtml(floorName)} · ` : ""}${escapeHtml(type)}${detectedLabel ? ` · detected as ${escapeHtml(detectedLabel)}` : ""} · ${confidence}% · ${readiness} · ${review} · label: ${escapeHtml(labelStatus)}${uncertainty ? ` · ${escapeHtml(String(uncertainty).slice(0, 160))}` : ""}</span></span>
      </label>`;
    }).join("") || `<p class="designer-room-note">No room boundaries were detected automatically.</p>`;
    roomList.querySelectorAll("input[name=designer-room-generation]").forEach(input => {
      input.addEventListener("change", () => {
        if (input.checked) {
          state.selectedRoomIds.add(input.value);
          syncRoomSelection(input.value);
        } else {
          state.selectedRoomIds.delete(input.value);
          if (state.roomId === input.value) {
            const nextRoomId = state.selectedRoomIds.values().next().value || "";
            syncRoomSelection(nextRoomId);
          }
          updateGenerateState();
        }
      });
    });
  }

  function reportRestoreFailure(error, storageKey, projectId, itemName) {
    if (error.status === 404) {
      try {
        if (sessionStorage.getItem(storageKey) === projectId) sessionStorage.removeItem(storageKey);
      } catch {}
    }
    const message = error.status === 404
      ? `This saved ${itemName} is no longer available to this account. Its saved data was not deleted. Upload a new ${itemName} to start another project.`
      : `Couldn't restore the saved ${itemName}: ${error.message} You can upload a new ${itemName} to start another project.`;
    setStatus("failed", message);
    toast(message);
  }

  async function restorePhotoProject(projectId) {
    setStatus("restoring", "Reopening your saved photo design...");
    try {
      const response = await designerApiFetch(`/api/designer/projects/${encodeURIComponent(projectId)}`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload.error?.message || "The saved photo design could not be opened.");
        error.status = response.status;
        throw error;
      }
      if (payload.project?.workflow !== "photo" || !payload.asset?.id) {
        throw new Error("This saved project does not contain a room photo.");
      }

      state.projectId = payload.project.id;
      state.assetId = payload.asset.id;
      const savedColors = payload.project.metadata?.colorPreference || {};
      state.photoConfig = {
        ...defaultRoomConfig({ name: "Living Room", room_type: "Living Room" }),
        ...(["Neutral", "Warm", "Cool", "Earthy", "Dark", "Custom"].includes(savedColors.palette) ? { palette: savedColors.palette } : {}),
        paletteColors: Array.isArray(savedColors.paletteColors)
          ? savedColors.paletteColors.filter(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)).slice(0, 6)
          : [],
        customColors: Array.isArray(savedColors.customColors)
          ? savedColors.customColors.filter(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)).slice(0, 6)
          : []
      };
      $("#designer-upload-empty").hidden = true;
      $("#designer-upload-actions").hidden = false;
      $("#designer-retry").hidden = true;
      const preview = document.createElement("span");
      preview.className = "designer-file-preview is-confirmed";
      preview.id = "designer-file-preview";
      const previewUrl = payload.asset.signedUrl || "";
      if (previewUrl) {
        const image = document.createElement("img");
        image.alt = "Restored room photo";
        image.src = previewUrl;
        preview.appendChild(image);
      }
      const fileName = document.createElement("span");
      fileName.className = "designer-file-name";
      fileName.textContent = payload.asset.metadata?.originalName || "Saved room photo";
      preview.appendChild(fileName);
      $("#designer-upload").appendChild(preview);
      try { sessionStorage.setItem("hfd-designer-photo-project", state.projectId); } catch {}
      renderColorPreference(state.photoConfig);
      setStatus("ready", "Saved photo design restored. Continue configuring your space.");
    } catch (error) {
      reportRestoreFailure(error, "hfd-designer-photo-project", projectId, "room photo");
    }
  }

  async function restoreProject(projectId) {
    clearTimeout(roomSaveTimer);
    if (state.roomId) await persistRoomConfig();
    setStatus("restoring", "Reopening your saved floor plan...");
    try {
      const response = await designerApiFetch(`/api/designer/projects/${encodeURIComponent(projectId)}`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload.error?.message || "The saved project could not be opened.");
        error.status = response.status;
        throw error;
      }
      if (payload.project?.workflow !== "floor-plan" || !payload.asset?.id) {
        throw new Error("This saved project does not contain a floor plan.");
      }

      resetSource();
      state.projectId = payload.project.id;
      state.assetId = payload.asset.id;
      state.rooms = (Array.isArray(payload.rooms) ? payload.rooms : []).filter(isSelectableRoom);
      state.analysis = { imageSize: payload.imageSize || null };
      renderRoomList(state.rooms);

      const roomReview = $("#designer-room-review");
      if (roomReview) {
        roomReview.hidden = false;
        const note = roomReview.querySelector(".designer-room-note") || document.createElement("p");
        note.className = "designer-room-note";
        note.textContent = state.rooms.length
          ? "Saved room boundaries and settings restored. Review estimates before relying on them."
          : "This floor plan has no saved room boundaries. You can continue with the plan or replace it.";
        if (!roomReview.querySelector(".designer-room-note")) roomReview.appendChild(note);
      }

      $("#designer-upload-empty").hidden = true;
      $("#designer-upload-actions").hidden = false;
      $("#designer-retry").hidden = true;
      const preview = document.createElement("span");
      preview.className = "designer-file-preview is-confirmed";
      preview.id = "designer-file-preview";
      const previewUrl = payload.previewUrl || (payload.asset.mime_type?.startsWith("image/") ? payload.asset.signedUrl : "");
      let image = null;
      if (previewUrl) {
        image = document.createElement("img");
        image.alt = "Restored floor plan preview";
        image.src = previewUrl;
        preview.appendChild(image);
      } else {
        const fileInfo = document.createElement("span");
        fileInfo.className = "designer-file-info";
        fileInfo.textContent = `${payload.asset.metadata?.originalName || "Saved floor plan"} · Preview unavailable`;
        preview.appendChild(fileInfo);
      }
      const fileName = document.createElement("span");
      fileName.className = "designer-file-name";
      fileName.textContent = payload.asset.metadata?.originalName || "Saved floor plan";
      preview.appendChild(fileName);
      $("#designer-upload").appendChild(preview);

      const imageSize = payload.imageSize || state.rooms.find(room => room.metadata?.imageSize)?.metadata.imageSize || null;
      if (image) {
        const draw = () => renderRoomOverlays(state.rooms, imageSize);
        if (image.complete && image.naturalWidth) draw();
        else image.addEventListener("load", draw, { once: true });
      }

      const roomStorageKey = `hfd-designer-room:${state.projectId}`;
      let rememberedRoom = "";
      try { rememberedRoom = sessionStorage.getItem(roomStorageKey) || ""; } catch {}
      const selectedRoom = state.rooms.some(room => String(room.id) === rememberedRoom)
        ? rememberedRoom
        : String(state.rooms[0]?.id || "");
      try { sessionStorage.setItem("hfd-designer-project", state.projectId); } catch {}
      syncRoomSelection(selectedRoom);
      setStatus(state.rooms.length ? "uploaded" : "ready", state.rooms.length
        ? "Saved floor plan restored. Continue configuring your rooms."
        : "Saved floor plan restored. Continue editing or add room details.");
    } catch (error) {
      reportRestoreFailure(error, "hfd-designer-project", projectId, "floor plan");
    }
  }

  async function loadSavedProjects() {
    if (state.mode !== "floor-plan") return;
    let rememberedProject = "";
    try { rememberedProject = sessionStorage.getItem("hfd-designer-project") || ""; } catch {}
    if (rememberedProject) {
      await restoreProject(rememberedProject);
      return;
    }
    setStatus("idle", "Upload a floor plan to start a new project.");
  }

  function showLocalFilePreview(file) {
    removeFilePreview();
    const upload = $("#designer-upload");
    if (!upload) return;
    const preview = document.createElement("span");
    preview.className = "designer-file-preview";
    preview.id = "designer-file-preview";

    if (file.type.startsWith("image/")) {
      const image = document.createElement("img");
      image.alt = "Selected file preview";
      image.src = state.objectUrl;
      preview.appendChild(image);
    } else if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      const iframe = document.createElement("iframe");
      iframe.title = "Selected PDF preview";
      iframe.src = state.objectUrl;
      preview.appendChild(iframe);
    } else {
      const panel = document.createElement("span");
      panel.className = "designer-file-info";
      panel.textContent = `${file.name} · ${file.type || "Unknown format"} · ${Math.max(1, Math.round(file.size / 1024))} KB`;
      preview.appendChild(panel);
    }

    const name = document.createElement("span");
    name.className = "designer-file-name";
    name.textContent = `${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KB`;
    preview.appendChild(name);
    upload.appendChild(preview);
  }

  function resetSource(keepMode = true) {
    if (state.uploadRequest?.readyState < 4) state.uploadRequest.abort();
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.file = null;
    state.objectUrl = "";
    state.assetId = "";
    state.projectId = "";
    state.roomId = "";
    state.rooms = [];
    state.analysis = null;
    state.roomConfigs = {};
    state.draftRoomConfig = null;
    state.selectedRoomIds = new Set();
    $("#designer-file").value = "";
    const camera = $("#designer-camera");
    if (camera) camera.value = "";
    removeFilePreview();
    clearRoomOverlays();
    $("#designer-upload-empty").hidden = false;
    $("#designer-upload-actions").hidden = true;
    $("#designer-retry").hidden = true;
    const cameraButton = $("#designer-camera-button");
    if (cameraButton) cameraButton.hidden = state.mode !== "photo";
    const roomReview = $("#designer-room-review");
    if (roomReview) roomReview.hidden = true;
    const roomList = $("#designer-room-list");
    if (roomList) {
      roomList.innerHTML = "";
      roomList.dataset.hasRooms = "false";
    }
    setRoomConfigEnabled(state.mode === "photo");
    $("#designer-result-empty").hidden = false;
    $("#designer-result-image").hidden = true;
    $("#designer-result-image").removeAttribute("src");
    $("#designer-result-actions").hidden = true;
    setStatus("idle", state.mode === "photo"
      ? "Upload a room photo first to enable design generation."
      : "Upload a floor plan first to enable design generation.");
    renderColorPreference(getRoomConfig());
  }

  function openWorkspace(mode) {
    state.mode = mode;
    resetSource();
    const home = $("#designer-home");
    if (home) home.hidden = true;
    $("#designer-workspace").hidden = false;
    $("#designer-workspace").classList.remove("is-entering");
    void $("#designer-workspace").offsetWidth;
    $("#designer-workspace").classList.add("is-entering");
    $("#designer-mode-label").textContent = mode === "photo" ? "Design Your Room" : "Design Floor Plan";
    if (mode === "floor-plan") {
      state.floorStep = 0;
      renderFloorProgress();
    }
    const uploadTitle = $("#designer-upload-title");
    if (uploadTitle) uploadTitle.textContent = mode === "photo" ? "Upload a room photo" : "Upload a floor plan";
    const uploadHelp = $("#designer-upload-help");
    if (uploadHelp) uploadHelp.textContent = mode === "photo"
      ? "JPG, JPEG, PNG or WebP · 20 MB maximum"
      : "PDF, PNG, JPG, JPEG or DXF · 25 MB maximum";
    $("#designer-file").accept = mode === "photo"
      ? "image/jpeg,image/png,image/webp"
      : "application/pdf,image/jpeg,image/png,.dxf";
    const cameraButton = $("#designer-camera-button");
    if (cameraButton) cameraButton.hidden = mode !== "photo";
    $("#designer-workspace-title").textContent = mode === "photo" ? "Configure your space" : "Review and design rooms";
    if (mode === "floor-plan") void loadSavedProjects();
    else {
      let rememberedPhotoProject = "";
      try { rememberedPhotoProject = sessionStorage.getItem("hfd-designer-photo-project") || ""; } catch {}
      if (rememberedPhotoProject) {
        void restorePhotoProject(rememberedPhotoProject);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      const config = getRoomConfig();
      const style = $("#designer-style");
      const roomType = $("#designer-room-type");
      if (style) style.value = config.style;
      if (roomType) roomType.value = config.normalizedCategory;
      renderColorPreference(config);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function closeWorkspace() {
    if (state.uploadRequest?.readyState < 4) state.uploadRequest.abort();
    if (["hfd-designer-photo", "hfd-designer-floor-plan"].includes(document.body?.dataset.page)) {
      location.href = "hfd-designer.html";
      return;
    }
    $("#designer-workspace").hidden = true;
    $("#designer-home").hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function uploadWithProgress(url, form, session) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      state.uploadRequest = xhr;
      xhr.open("POST", url);
      xhr.setRequestHeader("Authorization", `Bearer ${session.access_token}`);
      xhr.upload.addEventListener("progress", event => {
        if (!event.lengthComputable) return;
        const percent = Math.round((event.loaded / event.total) * 100);
        $("#designer-loader-progress").hidden = false;
        $("#designer-loader-percent").hidden = false;
        $("#designer-loader-progress-bar").style.width = `${percent}%`;
        $("#designer-loader-percent").textContent = `${percent}%`;
        $("#designer-loader-message").textContent = state.mode === "photo"
          ? "Uploading your photo..."
          : "Uploading your floor plan...";
      });
      xhr.addEventListener("load", () => {
        let payload = {};
        try { payload = JSON.parse(xhr.responseText || "{}"); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
        else reject(Object.assign(new Error(payload.error?.message || "Your upload failed. Please try again."), {
          code: payload.error?.code || "UPLOAD_FAILED",
          status: xhr.status
        }));
      });
      xhr.addEventListener("error", () => reject(new Error("Network interruption. Check your connection and try again.")));
      xhr.addEventListener("abort", () => reject(new Error("Upload cancelled.")));
      xhr.send(form);
    });
  }

  async function handleFile(file) {
    if (!file) return;
    const maxBytes = state.mode === "photo" ? 20 * 1024 * 1024 : 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      setStatus("failed", "The file is too large.");
      toast("The file is too large.");
      return;
    }
    if (state.mode === "photo" && !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setStatus("failed", "Use JPG, JPEG, PNG or WebP.");
      toast("Use JPG, JPEG, PNG or WebP.");
      return;
    }
    if (state.mode === "floor-plan" && !["application/pdf", "image/jpeg", "image/png", "application/dxf", "image/vnd.dxf"].includes(file.type)
      && !/\.(pdf|jpe?g|png|dxf)$/i.test(file.name)) {
      setStatus("failed", "This floor-plan format is not supported.");
      toast("Use PDF, PNG, JPG, JPEG or DXF.");
      return;
    }

    clearTimeout(roomSaveTimer);
    if (state.roomId) {
      clearTimeout(roomSaveTimer);
      try {
        if (state.mode === "floor-plan") {
          for (const roomId of state.selectedRoomIds) await persistRoomConfig(roomId);
        } else {
          await persistRoomConfig();
        }
      } catch (error) {
        toast(error.message);
        return;
      }
    }

    state.file = file;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    $("#designer-upload-empty").hidden = true;
    $("#designer-upload-actions").hidden = false;
    showLocalFilePreview(file);
    setStatus("selecting_file", "File selected. Preparing upload...");

    const session = await requireSession();
    if (!session) {
      location.href = "login.html?returnTo=hfd-designer.html";
      return;
    }

    state.file = file;
    setStatus("uploading", state.mode === "photo" ? "Preparing your space..." : "Uploading your floor plan...");
    showLoader(state.mode === "photo" ? "Preparing your space..." : "Uploading your floor plan...");

    const form = new FormData();
    form.append(state.mode === "photo" ? "image" : "file", file);
    form.append("name", file.name);

    try {
      const payload = await uploadWithProgress(
        state.mode === "photo" ? "/api/designer/analyze-photo" : "/api/designer/analyze-floor-plan",
        form,
        session
      );
      if (!payload.success && !payload.project) throw new Error(payload.error?.message || "The server could not complete the upload.");
      state.assetId = payload.asset?.id || "";
      state.projectId = payload.project?.id || "";
      if (!state.assetId || !state.projectId) throw new Error("The uploaded file was not confirmed. Please try again.");
      if (state.mode === "floor-plan") {
        state.roomConfigs = {};
        state.draftRoomConfig = null;
      }
      try { sessionStorage.setItem("hfd-designer-project", state.projectId); } catch {}
      if (state.mode === "photo") {
        try { sessionStorage.setItem("hfd-designer-photo-project", state.projectId); } catch {}
      }

      if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
      if (file.type.startsWith("image/")) state.objectUrl = URL.createObjectURL(file);
      hideLoader();
      await new Promise(resolve => setTimeout(resolve, 190));

      $("#designer-upload-empty").hidden = true;
      $("#designer-file-preview")?.classList.add("is-confirmed");
      $("#designer-upload-actions").hidden = false;
      $("#designer-retry").hidden = true;

      if (state.mode === "floor-plan") {
        const returnedRooms = Array.isArray(payload.rooms) ? payload.rooms : [];
        const rooms = returnedRooms.filter(isSelectableRoom);
        const analysis = payload.analysis || {};
        state.rooms = rooms;
        state.analysis = analysis;
        state.roomId = "";
        state.selectedRoomIds = new Set();
        state.floorStep = 1;
        renderFloorProgress();
        const roomReview = $("#designer-room-review");
        renderRoomList(rooms);
        if (rooms.length) syncRoomSelection(String(rooms[0].id));
        else syncRoomSelection("");
        if (roomReview) {
          roomReview.hidden = false;
          const note = roomReview.querySelector(".designer-room-note") || document.createElement("p");
          note.className = "designer-room-note";
          note.textContent = returnedRooms.length > rooms.length
            ? `Some detected boundaries were invalid and excluded. ${analysis.note || "Review the original floor plan before continuing."}`
            : analysis.note || (rooms.length
            ? "Detected boundaries and labels are suggestions. Review before use; measurements are unverified."
            : "No reliable room boundaries were detected automatically. The preview is shown for manual review.");
          if (!roomReview.querySelector(".designer-room-note")) roomReview.appendChild(note);
        }

        const imageSize = analysis.imageSize || (analysis.page ? { width: analysis.page.width, height: analysis.page.height } : null);
        const previewUrl = payload.previewUrl || payload.signedPreviewUrl || payload.signed_url || "";
        const hasRenderablePreview = Boolean(previewUrl) || file.type.startsWith("image/");
        if (hasRenderablePreview) {
          const preview = $("#designer-file-preview");
          let img = preview?.querySelector("img");
          if (!img && previewUrl) {
            preview.innerHTML = "";
            img = document.createElement("img");
            img.alt = "Floor plan preview";
            img.src = previewUrl;
            const name = document.createElement("span");
            name.className = "designer-file-name";
            name.textContent = `${file.name} • ${Math.max(1, Math.round(file.size / 1024))} KB`;
            preview.appendChild(img);
            preview.appendChild(name);
          }
          if (img) {
            const draw = () => renderRoomOverlays(rooms, imageSize || { width: img.naturalWidth, height: img.naturalHeight });
            if (img.complete && img.naturalWidth) draw();
            else img.addEventListener("load", draw, { once: true });
          }
        } else {
          clearRoomOverlays();
        }

        if (analysis.roomInsertErrors?.length) {
          toast("Some detected rooms could not be saved. Review the plan before generating.");
        }
        setStatus(rooms.length ? "uploaded" : "ready", rooms.length
          ? "Floor plan uploaded. The first detected room is selected; select another room to configure it."
          : (analysis.note || "Floor plan uploaded. No reliable boundaries were detected; manual review is required."));
      } else {
        setStatus("ready", "Photo uploaded. Configure your design and generate.");
        await persistRoomConfig();
      }
    } catch (error) {
      hideLoader();
      $("#designer-retry").hidden = false;
      $("#designer-file-preview")?.classList.remove("is-confirmed");
      setStatus("failed", error.message);
      toast(error.message);
    } finally {
      state.uploadRequest = null;
    }
  }

  async function generate() {
    if (state.generationRequest) return;
    if (!state.assetId || !state.projectId) {
      setStatus("failed", "Please complete the upload first.");
      return;
    }
    if (state.mode === "floor-plan" && $("#designer-room-list")?.dataset.hasRooms === "true" && state.selectedRoomIds.size < 1) {
      setStatus("failed", "Please select at least one room.");
      return;
    }
    if (state.mode === "floor-plan" && state.floorStep !== 8) {
      state.floorStep = 8;
      renderFloorProgress();
      renderReviewBrief();
      setStatus("ready", "Review your design brief, then select Generate My Room Design.");
      const button = $("#designer-generate");
      if (button) button.firstChild.textContent = "Generate My Room Design ";
      return;
    }

    try {
      await persistRoomConfig();
    } catch (error) {
      setStatus("failed", error.message);
      toast(error.message);
      return;
    }

    let session = await requireSession();
    if (!session) {
      location.href = "login.html?returnTo=hfd-designer.html";
      return;
    }

    setStatus("generating", "Generating your AI interior concept...");
    $("#designer-generate").disabled = true;

    const form = new FormData();
    form.append("assetId", state.assetId);
    form.append("projectId", state.projectId);
    if (state.selectedRoomIds.size) form.append("roomIds", JSON.stringify(Array.from(state.selectedRoomIds)));
    if (state.roomId) form.append("roomId", state.roomId);
    const roomConfig = getRoomConfig();
    persistRoomConfig();
    form.append("style", roomConfig.style || "Modern");
    form.append("customStyle", roomConfig.customStyle || "");
    form.append("roomName", roomConfig.roomName || "Room");
    form.append("roomType", roomConfig.normalizedCategory || "Other");
    form.append("colors", roomConfig.palette || "Neutral");
    form.append("paletteColors", JSON.stringify(getPaletteColors(roomConfig.palette, roomConfig.customColors, roomConfig.paletteColors)));
    form.append("customColors", JSON.stringify(roomConfig.customColors || []));
    form.append("ceilingHeight", roomConfig.ceilingHeight || "");
    form.append("ceilingUnit", state.mode === "photo" ? ($("#designer-ceiling-unit")?.value || "m") : (roomConfig.measurementUnit || "m"));
    form.append("width", roomConfig.width || "");
    form.append("length", roomConfig.length || "");
    form.append("area", roomConfig.area || "");
    form.append("unit", roomConfig.measurementUnit || "m");
    form.append("architecturalDetails", JSON.stringify(roomConfig.architecturalDetails || []));
    form.append("architecturalNotes", roomConfig.architecturalNotes || "");
    form.append("dislikedColors", roomConfig.dislikedColors || "");
    form.append("materials", roomConfig.materials || "");
    form.append("selectedProductIds", JSON.stringify(roomConfig.selectedProductIds || []));
    form.append("instructions", roomConfig.instructions || "");

    const requestToken = {};
    state.generationRequest = requestToken;
    const generationStartedAt = Date.now();
    let statusPollTimer = 0;
    let lastLoggedAiStatus = "";
    let lastStatusActivityAt = 0;
    let lastProviderDiagnostic = "";
    let statusCheckFailureReported = false;
    const activityPanel = $("#designer-diagnostics");
    const activityLog = $("#designer-activity-log");
    activityPanel.open = true;
    activityLog.replaceChildren();
    const addGenerationActivity = message => {
      const now = new Date();
      const entry = document.createElement("li");
      const time = document.createElement("time");
      const text = document.createElement("span");
      time.dateTime = now.toISOString();
      time.textContent = now.toLocaleTimeString();
      text.textContent = message;
      entry.append(time, text);
      activityLog.append(entry);
      while (activityLog.children.length > 8) activityLog.firstElementChild.remove();
    };
    const addProviderDiagnostic = generation => {
      const provider = String(generation?.provider || "").trim();
      if (!provider) return;
      const apiKey = String(generation?.apiKeyHint || "none").trim() || "none";
      const source = String(generation?.apiKeySource || "none").trim() || "none";
      const model = String(generation?.model || "").trim();
      const diagnosticKey = `${provider}|${model}|${apiKey}|${source}`;
      if (diagnosticKey === lastProviderDiagnostic) return;
      lastProviderDiagnostic = diagnosticKey;
      addGenerationActivity(`AI provider: ${provider}${model ? ` · Model: ${model}` : ""} · API key: ${apiKey}${source !== "none" ? ` (${source})` : ""}`);
    };
    const logGenerationLifecycle = (phase, details = {}) => {
      console.info("[HFD Designer] generation lifecycle", {
        phase,
        elapsedMs: Date.now() - generationStartedAt,
        ...details
      });
    };
    logGenerationLifecycle("started", {
      assetId: state.assetId,
      projectId: state.projectId,
      roomId: state.roomId || null
    });
    addGenerationActivity("Sending your request to the HFD server.");
    const generationProgressTimer = setInterval(() => {
      if (state.generationRequest !== requestToken) return;
      const elapsedSeconds = Math.floor((Date.now() - generationStartedAt) / 1000);
      const elapsed = `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
      setStatus("generating", `Still generating your design (${elapsed} elapsed). The free AI queue may take several minutes.`);
      addGenerationActivity(`Still waiting for the AI (${elapsed} elapsed).`);
      logGenerationLifecycle("waiting", { elapsed });
    }, 15000);
    const clearGenerationTimers = () => {
      clearInterval(generationProgressTimer);
      clearTimeout(statusPollTimer);
    };
    const failGeneration = message => {
      if (state.generationRequest !== requestToken) return;
      logGenerationLifecycle("failed", { message });
      clearGenerationTimers();
      state.generationRequest = null;
      setStatus("failed", message);
      addGenerationActivity(`Generation stopped: ${message}`);
      $("#designer-result-actions").hidden = false;
      $("#designer-result-actions").removeAttribute("data-generation-id");
      toast(message);
    };
    const completeGeneration = payload => {
      if (state.generationRequest !== requestToken) return;
      logGenerationLifecycle("completed", { generationId: payload.generation?.id || null });
      clearGenerationTimers();
      state.generationRequest = null;
      $("#designer-result-empty").hidden = true;
      $("#designer-result-image").hidden = false;
      $("#designer-result-image").classList.add("is-ready");
      $("#designer-result-image").src = payload.previewUrl;
      $("#designer-result-actions").hidden = false;
      $("#designer-result-actions").dataset.generationId = payload.generation?.id || "";
      setStatus("completed", "Watermarked preview ready.");
      addGenerationActivity("AI returned a design. Your preview is ready.");
    };
    const pollGeneration = async jobId => {
      if (state.generationRequest !== requestToken) return;
      logGenerationLifecycle("polling", { jobId });
      try {
        const statusUrl = `/api/designer/generations/${encodeURIComponent(jobId)}`;
        const readStatus = () => fetch(statusUrl, {
          headers: { "Authorization": `Bearer ${session.access_token}` }
        });
        let response = await readStatus();
        if (response.status === 401) {
          const auth = window.HFD_SUPABASE?.auth;
          if (!auth?.refreshSession) {
            failGeneration("Your sign-in session expired. Sign in again to check this design; the submitted job may still be running.");
            return;
          }
          const { data, error } = await auth.refreshSession();
          if (error || !data?.session?.access_token) {
            failGeneration("Your sign-in session expired. Sign in again to check this design; the submitted job may still be running.");
            return;
          }
          session = data.session;
          addGenerationActivity("Sign-in refreshed. Resuming the AI status check.");
          response = await readStatus();
        }
        const payload = await response.json();
        addProviderDiagnostic(payload.generation);
        logGenerationLifecycle("poll-response", {
          jobId,
          httpStatus: response.status,
          status: payload.status || null,
          provider: payload.generation?.provider || null,
          model: payload.generation?.model || null,
          apiKey: payload.generation?.apiKeyHint || "none",
          apiKeySource: payload.generation?.apiKeySource || "none"
        });
        statusCheckFailureReported = false;
        if (payload.status !== lastLoggedAiStatus || Date.now() - lastStatusActivityAt >= 15000) {
          lastLoggedAiStatus = payload.status || "unknown";
          lastStatusActivityAt = Date.now();
          addGenerationActivity(`AI job status: ${lastLoggedAiStatus} (server check HTTP ${response.status}).`);
        }
        if (!response.ok) {
          if (response.status === 401) {
            failGeneration("Your sign-in session is no longer valid. Sign in again to check this design; the submitted job may still be running.");
            return;
          }
          const message = payload.error?.message || "Could not check the generation status.";
          if (response.status < 500) {
            failGeneration(message);
            return;
          }
          throw new Error(message);
        }
        if (payload.status === "completed" && payload.previewUrl) {
          completeGeneration(payload);
          return;
        }
        if (payload.status === "failed" || payload.status === "cancelled") {
          failGeneration(payload.error?.message || "The AI design service could not complete your design.");
          return;
        }
        if (state.generationRequest === requestToken) {
          statusPollTimer = setTimeout(() => pollGeneration(jobId), 2500);
        }
      } catch (error) {
        if (state.generationRequest !== requestToken) return;
        setStatus("generating", `Waiting for the design service. Status check failed: ${error.message}. Retrying...`);
        if (!statusCheckFailureReported) {
          addGenerationActivity(`Could not check the AI job status. Retrying: ${error.message}`);
          statusCheckFailureReported = true;
        }
        statusPollTimer = setTimeout(() => pollGeneration(jobId), 5000);
      }
    };

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/designer/generate");
    xhr.setRequestHeader("Authorization", `Bearer ${session.access_token}`);
    const readyStateNames = ["unsent", "opened", "headers_received", "loading", "done"];
    xhr.addEventListener("readystatechange", () => {
      logGenerationLifecycle("xhr-ready-state", {
        readyState: xhr.readyState,
        readyStateName: readyStateNames[xhr.readyState] || "unknown",
        httpStatus: xhr.status
      });
    });
    xhr.addEventListener("loadstart", () => logGenerationLifecycle("xhr-loadstart"));
    xhr.upload?.addEventListener("progress", event => {
      logGenerationLifecycle("xhr-upload-progress", event.lengthComputable ? {
        loaded: event.loaded,
        total: event.total,
        percent: Math.round((event.loaded / event.total) * 100)
      } : { loaded: event.loaded });
    });
    xhr.addEventListener("load", () => {
      let payload = {};
      try { payload = JSON.parse(xhr.responseText || "{}"); } catch {}
      logGenerationLifecycle("xhr-load", {
        httpStatus: xhr.status,
        hasJobId: Boolean(payload.job_id),
        hasPreviewUrl: Boolean(payload.previewUrl)
      });
      if (xhr.status >= 200 && xhr.status < 300 && payload.job_id) {
        addGenerationActivity(`HFD server accepted the request (HTTP ${xhr.status}). Job ID: ${payload.job_id}`);
        addProviderDiagnostic(payload.generation);
        setStatus("generating", "Generation started. Waiting for the AI design...");
        void pollGeneration(payload.job_id);
      } else if (xhr.status >= 200 && xhr.status < 300 && payload.previewUrl) {
        addGenerationActivity(`HFD server returned a completed design (HTTP ${xhr.status}).`);
        completeGeneration(payload);
      } else {
        addGenerationActivity(`HFD server response: HTTP ${xhr.status}.`);
        failGeneration(payload.error?.message || "The AI design service is temporarily unavailable.");
      }
    });
    xhr.addEventListener("error", () => {
      logGenerationLifecycle("xhr-error", { httpStatus: xhr.status });
      addGenerationActivity("No response from the HFD server. Check that the local server is running and that your connection is available.");
      failGeneration("Network interruption. Your uploaded file is still saved.");
    });
    xhr.addEventListener("abort", () => {
      logGenerationLifecycle("xhr-aborted", { httpStatus: xhr.status });
      failGeneration("Generation was cancelled. Your uploaded file is still saved.");
    });
    xhr.addEventListener("loadend", () => logGenerationLifecycle("xhr-loadend", {
      httpStatus: xhr.status,
      readyState: xhr.readyState
    }));
    try {
      xhr.send(form);
    } catch (error) {
      failGeneration(error.message);
    }
  }

  async function downloadMaster() {
    const session = await requireSession();
    const generationId = $("#designer-result-actions").dataset.generationId;
    if (!session || !generationId) return;
    try {
      const response = await fetch(`/api/designer/generations/${generationId}/download`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${session.access_token}` }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || "Original download is unavailable.");
      window.open(payload.downloadUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast(error.message);
    }
  }

  document.querySelectorAll("[data-designer-start]").forEach(button =>
    button.addEventListener("click", () => openWorkspace(button.dataset.designerStart))
  );
  $("#designer-back").addEventListener("click", closeWorkspace);
  $("#designer-reset").addEventListener("click", () => {
    if (state.projectId) {
      try { sessionStorage.removeItem(`hfd-designer-room:${state.projectId}`); } catch {}
    }
    try { sessionStorage.removeItem("hfd-designer-project"); } catch {}
    if (state.mode === "photo") {
      try { sessionStorage.removeItem("hfd-designer-photo-project"); } catch {}
    }
    resetSource();
  });
  $("#designer-replace").addEventListener("click", () => $("#designer-file").click());
  $("#designer-remove").addEventListener("click", () => {
    try { sessionStorage.removeItem("hfd-designer-project"); } catch {}
    if (state.projectId) {
      try { sessionStorage.removeItem(`hfd-designer-room:${state.projectId}`); } catch {}
    }
    if (state.mode === "photo") {
      try { sessionStorage.removeItem("hfd-designer-photo-project"); } catch {}
    }
    resetSource();
  });
  $("#designer-retry").addEventListener("click", () => {
    if (state.file) handleFile(state.file);
  });
  $("#designer-camera-button")?.addEventListener("click", () => $("#designer-camera")?.click());
  $("#designer-generate").addEventListener("click", generate);
  $("#designer-download").addEventListener("click", downloadMaster);
  $("#designer-regenerate").addEventListener("click", generate);
  $("#designer-file").addEventListener("change", event => handleFile(event.target.files?.[0]));
  $("#designer-camera")?.addEventListener("change", event => handleFile(event.target.files?.[0]));

  $("#designer-room-name")?.addEventListener("input", event => {
    const config = getRoomConfig();
    config.roomName = event.target.value;
    config.normalizedCategory = normalizeRoomCategory(event.target.value);
    renderStoreProducts();
    queueRoomPersist();
  });
  $("#designer-style")?.addEventListener("change", event => {
    const config = getRoomConfig();
    config.style = event.target.value;
    $("#designer-custom-style-field").hidden = config.style !== "Other";
    queueRoomPersist();
  });
  $("#designer-custom-style")?.addEventListener("input", event => {
    getRoomConfig().customStyle = event.target.value;
    queueRoomPersist();
  });
  $("#designer-room-type")?.addEventListener("change", event => {
    const config = getRoomConfig();
    config.normalizedCategory = event.target.value;
    queueRoomPersist();
  });
  ["#designer-ceiling-height", "#designer-room-width", "#designer-room-length", "#designer-instructions"].forEach(selector => {
    document.querySelector(selector)?.addEventListener("input", event => {
      const config = getRoomConfig();
      if (selector === "#designer-ceiling-height") config.ceilingHeight = event.target.value;
      if (selector === "#designer-room-width") config.width = event.target.value;
      if (selector === "#designer-room-length") config.length = event.target.value;
      if (selector === "#designer-instructions") config.instructions = event.target.value;
      config.area = calculateRoomArea();
      queueRoomPersist();
    });
  });
  ["#designer-measurement-unit","#designer-disliked-colors","#designer-materials","#designer-architectural-notes","#designer-ceiling-unit"].forEach(selector => {
    document.querySelector(selector)?.addEventListener("input", event => {
      const config = getRoomConfig();
      if (selector === "#designer-measurement-unit") config.measurementUnit = event.target.value;
      if (selector === "#designer-disliked-colors") config.dislikedColors = event.target.value;
      if (selector === "#designer-materials") config.materials = event.target.value;
      if (selector === "#designer-architectural-notes") config.architecturalNotes = event.target.value;
      if (selector === "#designer-ceiling-unit") config.measurementUnit = event.target.value;
      queueRoomPersist();
    });
  });
  document.querySelectorAll("#designer-architectural-details input[type=checkbox]").forEach(input => {
    input.addEventListener("change", () => {
      const config = getRoomConfig();
      config.architecturalDetails = Array.from(document.querySelectorAll("#designer-architectural-details input[type=checkbox]:checked")).map(item => item.value);
      queueRoomPersist();
    });
  });
  document.querySelectorAll(".designer-palette").forEach(button => {
    button.addEventListener("click", () => {
      if (state.mode === "floor-plan" && !state.roomId) return;
      const config = getRoomConfig();
      config.palette = button.dataset.palette;
      config.customColors = config.palette === "Custom" && Array.isArray(config.customColors)
        ? config.customColors
        : [];
      config.paletteColors = getPaletteColors(config.palette, config.customColors);
      renderColorPreference(config);
      queueRoomPersist();
    });
  });
  function addCustomColor(value) {
    if (state.mode === "floor-plan" && !state.roomId) {
      toast("Select a detected room before choosing room-specific colors.");
      return;
    }
    const config = getRoomConfig();
    const color = String(value || "").toLowerCase();
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    config.customColors = Array.isArray(config.customColors) ? config.customColors : [];
    if (!config.customColors.includes(color)) {
      if (config.customColors.length >= 6) {
        const colorInput = $("#designer-custom-color");
        if (colorInput) colorInput.value = config.customColors[config.customColors.length - 1];
        toast("Choose up to six custom colors for a room.");
        return;
      }
      config.customColors.push(color);
    }
    config.palette = "Custom";
    config.paletteColors = config.customColors.slice(0, 6);
    renderColorPreference(config);
    queueRoomPersist();
  }
  $("#designer-custom-color")?.addEventListener("change", event => addCustomColor(event.target.value));
  $("#designer-add-custom-color")?.addEventListener("click", () => addCustomColor($("#designer-custom-color")?.value));
  $("#designer-custom-color-list")?.addEventListener("click", event => {
    const button = event.target.closest("[data-remove-custom-color]");
    if (!button) return;
    const config = getRoomConfig();
    config.customColors = config.customColors.filter(color => color !== button.dataset.removeCustomColor);
    config.paletteColors = config.customColors.slice(0, 6);
    renderColorPreference(config);
    queueRoomPersist();
  });
  window.addEventListener("hfd:products-updated", () => {
    if (state.roomId) renderStoreProducts();
  });

  (async () => {
    const session = await requireSession();
    if (!session) {
      const returnTo = page === "hfd-designer-photo"
        ? "hfd-designer-photo.html"
        : page === "hfd-designer-floor-plan"
          ? "hfd-designer-floor-plan.html"
          : "hfd-designer.html";
      location.replace(`login.html?returnTo=${encodeURIComponent(returnTo)}`);
    } else if (page === "hfd-designer-photo") openWorkspace("photo");
    else if (page === "hfd-designer-floor-plan") openWorkspace("floor-plan");
  })();
})();
