/* HFD AI Room Designer — client for the secure /api/ai-studio backend.
 * Scope: room-design workflow only. The backend keeps shared AI config/services.
 */
(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const PLACEHOLDER = "images/product-placeholder.svg";
  const MAX_BYTES = 25 * 1024 * 1024;
  const MAX_PRODUCTS = 4;
  const PENDING_JOB_STORAGE_KEY = "hfd.ai-studio.pending-job-idempotency";
  const PENDING_RETRY_STORAGE_KEY = "hfd.ai-studio.pending-retry-idempotency";
  const ALLOWED_EXT = ["jpg", "jpeg", "png", "webp", "heic", "heif", "pdf", "dwg", "dxf", "tif", "tiff", "bmp", "svg"];

  /* endpoints: /api/ai-studio/jobs, /api/ai-studio/creations */
  const TOOL = {
    key: "room-designer",
    title: "AI Room Designer",
    desc: "Create a room concept from an image, room details and optional HFD catalogue products.",
    aspect: "4:3",
    suggestions: [
      "Warm natural daylight, keep layout unchanged",
      "Minimal luxury styling, keep the same products",
      "Evening ambient lighting, realistic shadows",
      "Add plants and soft textiles, keep room structure"
    ]
  };

  const _AI_APPROX_NOTE = "AI-approximated";
  const VIEW_LABELS = { front: "Front view", top: "Top view", side: "Side view" };

  const state = {
    tool: "room-designer",
    products: [],
    filtered: [],
    productsLoading: false,
    productsLoaded: false,
    productsError: "",
    productPickerOpen: false,
    selected: [],
    activeSelectedId: "",
    source: { file: null, url: "", name: "" },
    busy: false,
    result: null,
    history: [],
    authReady: false,
    authError: "",
    session: null,
    user: null,
    searchTimer: 0,
    historyRequestId: 0,
    authEventVersion: 0,
    activeJobId: "",
    activeJob: null,
    pendingJobKey: "",
    pendingRetryJobId: "",
    pendingRetryKey: "",
    jobRestorePromise: null,
    providerDiagnosticKey: ""
  };

  const fmtEGP = value => `EGP ${Math.max(0, Math.round(Number(value) || 0)).toLocaleString("en-EG")}`;
  const safe = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]));
  const extOf = name => String(name || "").toLowerCase().split(".").pop() || "";
  const isImage = file => !!file && (/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type || "")
    || /^(application\/pdf|application\/acad|application\/x-dwg|application\/dxf|image\/vnd\.dwg|image\/vnd\.dxf|drawing\/dwg|image\/tiff|image\/bmp|image\/svg\+xml)$/i.test(file.type || "")
    || ALLOWED_EXT.includes(extOf(file.name)));
  const dataUrl = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read the selected image."));
    reader.readAsDataURL(file);
  });

  function toast(message) {
    let node = $(".studio-toast");
    if (!node) { node = document.createElement("div"); node.className = "studio-toast"; document.body.appendChild(node); }
    node.textContent = message;
    node.classList.add("is-visible");
    clearTimeout(node._timer);
    node._timer = setTimeout(() => node.classList.remove("is-visible"), 2800);
  }

  function setStatus(message, tone = "info") {
    const node = $("#studio-status");
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || "";
    node.className = `studio-status is-visible ${tone}`;
  }

  function busy(label) {
    state.busy = !!label;
    const button = $("#studio-generate");
    if (!button) return;
    button.disabled = state.busy;
    button.classList.toggle("is-busy", state.busy);
    button.innerHTML = state.busy
      ? `<span class="studio-spinner" aria-hidden="true"></span><span>${safe(label)}</span>`
      : `<span>✦</span><span id="studio-generate-label">${state.pendingRetryJobId ? "Generate retry" : "Generate room design"}</span><span aria-hidden="true">→</span>`;
  }

  function variantList(product) {
    const variants = Array.isArray(product?.attributes?.color_variants) ? product.attributes.color_variants : [];
    return variants.filter(item => item && item.active !== false
      && (item.image || (Array.isArray(item.images) && item.images.length) || item.name));
  }

  function sizeVariantList(product) {
    const variants = Array.isArray(product?.sizeVariants) && product.sizeVariants.length
      ? product.sizeVariants
      : (Array.isArray(product?.attributes?.size_variants) ? product.attributes.size_variants : []);
    return variants.map((item, index) => ({
      id: String(item?.id || `size-${index + 1}`),
      label: String(item?.label || item?.name || "").trim(),
      width_cm: item?.width_cm == null || item.width_cm === "" ? null : Number(item.width_cm),
      depth_cm: item?.depth_cm == null || item.depth_cm === "" ? null : Number(item.depth_cm),
      height_cm: item?.height_cm == null || item.height_cm === "" ? null : Number(item.height_cm),
      price: Number(item?.price ?? product?.price ?? 0),
      available: item?.available !== false
    })).filter(item => item.label && item.available);
  }

  function firstImage(product) {
    const attrs = product?.attributes || {};
    const variant = variantList(product).find(item => item.active !== false && (item.image || item.images?.[0]));
    const images = [
      variant?.image,
      ...(Array.isArray(variant?.images) ? variant.images : []),
      product?.image_url,
      ...(Array.isArray(product?.images) ? product.images : []),
      ...(Array.isArray(attrs.images) ? attrs.images : [])
    ].filter(Boolean);
    return images[0] || PLACEHOLDER;
  }

  function productPrice(product) {
    const variant = variantList(product).find(item => item.active !== false && item.price != null);
    return Number(product?.sale_price ?? variant?.price ?? product?.price ?? 0);
  }

  function selectedSize(selection) {
    return sizeVariantList(selection?.product).find(item => item.id === selection?.sizeVariantId) || null;
  }

  function selectedPrice(selection) {
    const colorVariant = variantList(selection?.product)
      .find(item => String(item.name || "").toLowerCase() === String(selection?.color || "").toLowerCase());
    return Number(selectedSize(selection)?.price ?? colorVariant?.price ?? selection?.product?.price ?? 0);
  }

  function sizeDimensions(size) {
    if (!size) return "";
    const dimensions = [size.width_cm, size.depth_cm, size.height_cm]
      .filter(value => Number.isFinite(value) && value > 0);
    return dimensions.length ? `${dimensions.join(" × ")} cm` : "";
  }

  function colorOptions(product) {
    const variants = variantList(product);
    if (Array.isArray(product?.attributes?.color_variants) && product.attributes.color_variants.length) {
      return variants.map(item => ({ name: String(item.name || "Colour"), hex: /^#[0-9a-f]{6}$/i.test(String(item.hex || "")) ? item.hex : "" }))
        .filter((item, index, list) => item.name && list.findIndex(entry => entry.name.toLowerCase() === item.name.toLowerCase()) === index);
    }
    const colors = Array.isArray(product?.attributes?.colors) ? product.attributes.colors : [];
    return colors.map(item => ({ name: String(item.name || ""), hex: /^#[0-9a-f]{6}$/i.test(String(item.hex || "")) ? item.hex : "" }))
      .filter(item => item.name);
  }

  function currentImageForSelection(selection) {
    const product = selection?.product;
    if (!product) return PLACEHOLDER;
    const variant = variantList(product).find(item => String(item.name || "").toLowerCase() === String(selection.color || "").toLowerCase());
    return variant?.image || (Array.isArray(variant?.images) && variant.images[0]) || firstImage(product);
  }

  function normalizeProduct(product) {
    const rawPrice = product?.sale_price ?? variantList(product).find(item => item.price != null)?.price ?? product?.price;
    const rawSize = product?.sizeText || product?.size_text || product?.attributes?.size_text
      || product?.attributes?.dimensions || product?.attributes?.size || "";
    const sizes = sizeVariantList(product);
    const dimensions = sizes.length === 1
      ? sizeDimensions(sizes[0])
      : (sizes.length > 1 ? `${sizes.length} sizes available` : String(rawSize || "").trim());
    const normalized = {
      id: String(product?.id ?? ""),
      name: String(product?.name || "HFD Product").trim(),
      category: String(product?.categoryName || product?.category || "").trim(),
      subcategory: String(product?.subcategoryName || product?.subcategory || product?.attributes?.subcategory || "").trim(),
      description: String(product?.desc || product?.description || product?.attributes?.description || "").trim(),
      sku: String(product?.sku || product?.attributes?.sku || "").trim(),
      price: productPrice(product),
      priceAvailable: rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== "" && Number.isFinite(Number(rawPrice)),
      currency: String(product?.currency || "EGP").trim(),
      dimensions,
      image: firstImage(product),
      attributes: product?.attributes || {},
      images: Array.isArray(product?.images) ? product.images : [],
      sizeVariants: sizeVariantList(product)
    };
    normalized.colors = colorOptions(normalized);
    return normalized;
  }

  function loadProducts() {
    if (window.HFD_PRODUCTS_LOADED !== true) {
      state.productsLoading = window.HFD_BACKEND_READY !== false;
      state.productsLoaded = false;
      if (!state.productsLoading) state.productsError = "HFD catalogue is unavailable. Please try again later.";
      renderProductResults();
      return;
    }
    state.productsLoading = false;
    state.productsLoaded = true;
    const source = Array.isArray(window.HFD_PRODUCTS) ? window.HFD_PRODUCTS : [];
    state.products = source.map(normalizeProduct).filter(product => product.id && product.name);
    if (state.products.length) state.productsError = "";
    state.selected = state.selected.map(selection => {
      const product = state.products.find(item => item.id === selection.id);
      if (!product) return selection;
      const colorAvailable = !selection.color
        || product.colors.some(color => color.name.toLowerCase() === selection.color.toLowerCase());
      const sizeAvailable = !selection.sizeVariantId
        || sizeVariantList(product).some(size => size.id === selection.sizeVariantId);
      return { ...selection, product, unavailable: !colorAvailable || !sizeAvailable };
    });
    state.filtered = state.products.slice(0, 18);
    renderProductCategoryOptions();
    renderProductResults();
    renderSelectedProducts();
  }

  function matchesSearch(product, query) {
    if (!query) return true;
    const haystack = [product.name, product.category, product.sku, product.attributes?.subcategory, ...(product.colors || []).map(c => c.name)]
      .filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(query.toLowerCase());
  }

  function selectedReferenceImageCount() {
    // 1 room image (when present) + one catalogue image per selected product.
    return (state.source.file ? 1 : 0) + state.selected.length;
  }

  function renderProductCategoryOptions() {
    const select = $("#studio-product-category");
    if (!select) return;
    const current = select.value || "";
    const categories = [...new Set(state.products.map(product => String(product.category || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    select.innerHTML = '<option value="">All categories</option>' + categories
      .map(category => `<option value="${safe(category)}">${safe(category)}</option>`)
      .join("");
    if (current && categories.includes(current)) select.value = current;
    renderProductSubcategoryOptions();
  }

  function renderProductSubcategoryOptions() {
    const select = $("#studio-product-subcategory");
    if (!select) return;
    const category = String($("#studio-product-category")?.value || "").trim();
    const current = select.value || "";
    const subcategories = [...new Set(state.products
      .filter(product => !category || product.category === category)
      .map(product => String(product.subcategory || "").trim())
      .filter(Boolean))].sort((a, b) => a.localeCompare(b));
    select.innerHTML = '<option value="">All subcategories</option>' + subcategories
      .map(subcategory => `<option value="${safe(subcategory)}">${safe(subcategory)}</option>`)
      .join("");
    select.disabled = subcategories.length === 0;
    if (current && subcategories.includes(current)) select.value = current;
  }

  function renderProductResults() {
    const query = String($("#studio-product-search")?.value || "").trim();
    const category = String($("#studio-product-category")?.value || "").trim();
    const subcategory = String($("#studio-product-subcategory")?.value || "").trim();
    const box = $("#studio-product-results");
    if (!box) return;
    if (state.productsLoading) {
      box.hidden = false;
      box.innerHTML = `<div class="studio-product-empty">Loading HFD products…</div>`;
      return;
    }
    if (state.productsError) {
      box.hidden = false;
      box.innerHTML = `<div class="studio-product-empty">${safe(state.productsError)}</div>`;
      return;
    }
    const items = state.products
      .filter(product => (!category || product.category === category))
      .filter(product => (!subcategory || product.subcategory === subcategory))
      .filter(product => matchesSearch(product, query))
      .slice(0, 24);
    state.filtered = items;
    const shouldShow = Boolean(query || category || subcategory || state.productPickerOpen);
    if (!shouldShow) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    if (!items.length) {
      const label = query ? `No HFD products matched "${safe(query)}".` : "No HFD products found in this category.";
      box.innerHTML = `<div class="studio-product-empty">${label} Try a different name, SKU or category.</div>`;
      return;
    }
    box.innerHTML = items.map(product => {
      const selected = state.selected.some(item => item.id === product.id);
      const colors = (product.colors || []).map(color => color.name).filter(Boolean);
      const colorSummary = colors.length > 3 ? `${colors.slice(0, 3).join(", ")} +${colors.length - 3}` : colors.join(", ");
      const details = [
        `Category: ${product.category || "HFD furniture"}${product.subcategory ? ` · ${product.subcategory}` : ""}`,
        colorSummary ? `Colors: ${colorSummary}` : "",
        product.dimensions ? `Size: ${product.dimensions}` : "",
        product.priceAvailable ? `${product.currency} ${Math.max(0, Math.round(product.price)).toLocaleString("en-EG")}` : ""
      ].filter(Boolean).join(" · ");
      return `<button type="button" class="studio-product-hit ${selected ? "is-selected" : ""}" data-product-id="${safe(product.id)}" aria-pressed="${selected ? "true" : "false"}" aria-label="${selected ? "Selected" : "Add"} ${safe(product.name)}">
        <span class="studio-product-hit-image"><img src="${safe(product.image)}" alt="${safe(product.name)}" loading="lazy" onerror="this.onerror=null;this.src='${PLACEHOLDER}'"></span>
        <span class="studio-product-hit-body">
          <strong>${safe(product.name)}</strong>
          <small class="studio-product-hit-description">${safe(product.description || "HFD furniture product")}</small>
          <small class="studio-product-hit-details">${safe(details)}${product.sku ? ` · SKU: ${safe(product.sku)}` : ""}</small>
        </span>
        <span class="studio-product-hit-add">${selected ? "✓ Selected" : "+ Add"}</span>
      </button>`;
    }).join("");
  }

  function renderSelectedProducts() {
    const wrap = $("#studio-selected-products");
    const count = $("#studio-product-count");
    const refCount = selectedReferenceImageCount();
    if (count) count.textContent = `${state.selected.length} / ${MAX_PRODUCTS} products selected · ${refCount} reference image${refCount === 1 ? "" : "s"}`;
    if (!wrap) return;
    if (!state.selected.length) {
      wrap.innerHTML = `<div class="studio-selected-empty">No HFD products selected. Add catalogue products to guide the design, or generate from your room image and settings.</div>`;
      return;
    }
    wrap.innerHTML = state.selected.map(selection => {
      const product = selection.product;
      const active = state.activeSelectedId === selection.id;
      const colors = product.colors || [];
      const sizes = sizeVariantList(product);
      const currentSize = selectedSize(selection);
      const savedSizeMissing = selection.sizeVariantId && !currentSize;
      const hasColors = colors.length > 0;
      return `<article class="studio-selected-card ${active ? "is-active" : ""}" data-selected-id="${safe(selection.id)}">
        <button type="button" class="studio-selected-thumb" data-action="activate" data-selected-id="${safe(selection.id)}" aria-label="Select ${safe(product.name)}">
          <img src="${safe(currentImageForSelection(selection))}" alt="${safe(product.name)}" loading="lazy" onerror="this.onerror=null;this.src='${PLACEHOLDER}'">
        </button>
        <div class="studio-selected-info">
          <strong>${safe(product.name)}</strong>
          <small>${safe(product.category || "Furniture")}${product.sku ? ` · ${safe(product.sku)}` : ""}${product.unavailable || selection.unavailable ? " · No longer available" : ""}</small>
          <span>${fmtEGP(selectedPrice(selection))}</span>
          <div class="studio-selected-colors">
            ${hasColors ? colors.slice(0, 10).map(color => `
              <button type="button" class="studio-color-dot ${selection.color === color.name ? "is-active" : ""}" data-action="color" data-selected-id="${safe(selection.id)}" data-color="${safe(color.name)}" aria-label="Use ${safe(color.name)}" style="background:${safe(color.hex || '#d7d2c8')}"></button>`).join("") : `<span class="studio-no-colors">Catalogue image</span>`}
            ${hasColors ? `<span class="studio-color-name">${safe(selection.color || "Choose colour")}</span>` : ""}
          </div>
          ${sizes.length || savedSizeMissing ? `<label class="studio-size-choice"><span>Size</span><select class="studio-input" data-action="size" data-selected-id="${safe(selection.id)}">
            <option value="">Choose size</option>
            ${savedSizeMissing ? `<option value="${safe(selection.sizeVariantId)}" selected disabled>${safe(selection.sizeLabel || "Saved size")} (unavailable)</option>` : ""}
            ${sizes.map(size => `<option value="${safe(size.id)}" ${selection.sizeVariantId === size.id ? "selected" : ""}>${safe(size.label)}${sizeDimensions(size) ? ` · ${safe(sizeDimensions(size))}` : ""}</option>`).join("")}
          </select></label>` : ""}
        </div>
        <div class="studio-selected-actions">
          <button type="button" class="studio-link-btn" data-action="view" data-product-id="${safe(product.id)}">View</button>
          <button type="button" class="studio-link-btn danger" data-action="remove" data-selected-id="${safe(selection.id)}" aria-label="Remove ${safe(product.name)}">Remove</button>
        </div>
      </article>`;
    }).join("");
  }

  function addProduct(productId) {
    const product = state.products.find(item => item.id === String(productId));
    if (!product) return;
    if (state.selected.some(item => item.id === product.id)) {
      state.activeSelectedId = product.id;
      renderSelectedProducts();
      renderProductResults();
      setStatus(`${product.name} is already selected.`, "info");
      return;
    }
    if (state.selected.length >= MAX_PRODUCTS) {
      toast(`You can select up to ${MAX_PRODUCTS} products at a time.`);
      return;
    }
    const defaultColor = (product.colors && product.colors[0] && product.colors[0].name) || "";
    const sizes = sizeVariantList(product);
    state.selected.push({
      id: product.id,
      color: defaultColor,
      sizeVariantId: sizes.length === 1 ? sizes[0].id : "",
      sizeLabel: sizes.length === 1 ? sizes[0].label : "",
      product
    });
    state.activeSelectedId = product.id;
    renderSelectedProducts();
    renderProductResults();
    // Keep dropdown open for multi-select; keep focus for keyboard/mobile flow.
    const search = $("#studio-product-search");
    if (search) search.focus({ preventScroll: true });
  }

  function removeProduct(id) {
    state.selected = state.selected.filter(item => item.id !== id);
    if (state.activeSelectedId === id) state.activeSelectedId = state.selected[0]?.id || "";
    renderSelectedProducts();
    renderProductResults();
  }

  function restoreSavedProducts(products) {
    state.selected = (Array.isArray(products) ? products : []).slice(0, MAX_PRODUCTS).flatMap(saved => {
      const id = String(saved.id || "");
      if (!id) return [];
      const catalogProduct = state.products.find(item => item.id === id);
      const product = catalogProduct || {
        id,
        name: String(saved.name || "Saved HFD product"),
        category: String(saved.category || ""),
        sku: String(saved.sku || ""),
        price: Number(saved.price || 0),
        image: String(saved.image || PLACEHOLDER),
        image_url: String(saved.image || ""),
        images: saved.image ? [String(saved.image)] : [],
        attributes: { dimensions: String(saved.dimensions || ""), material: String(saved.material || "") },
        colors: saved.colorName || saved.color ? [{ name: String(saved.colorName || saved.color), hex: saved.hex || "" }] : [],
        sizeVariants: saved.sizeVariantId ? [{
          id: String(saved.sizeVariantId),
          label: String(saved.sizeLabel || "Saved size"),
          price: Number(saved.price || 0),
          available: true
        }] : [],
        unavailable: true
      };
      const sizeVariantId = String(saved.sizeVariantId || "");
      const savedColor = String(saved.colorName || saved.color || "");
      const sizeUnavailable = Boolean(sizeVariantId && !sizeVariantList(product).some(item => item.id === sizeVariantId));
      const colorUnavailable = Boolean(savedColor && !(product.colors || []).some(item => item.name.toLowerCase() === savedColor.toLowerCase()));
      return [{
        id,
        color: savedColor,
        sizeVariantId,
        sizeLabel: String(saved.sizeLabel || ""),
        unavailable: !catalogProduct || sizeUnavailable || colorUnavailable,
        product
      }];
    });
    state.activeSelectedId = state.selected[0]?.id || "";
    renderSelectedProducts();
    renderProductResults();
  }

  function setProductColor(id, color) {
    const item = state.selected.find(entry => entry.id === id);
    if (!item) return;
    item.color = color;
    item.unavailable = Boolean(item.product.unavailable || (item.sizeVariantId && !sizeVariantList(item.product).some(size => size.id === item.sizeVariantId)));
    state.activeSelectedId = id;
    renderSelectedProducts();
  }

  function setProductSize(id, sizeVariantId) {
    const item = state.selected.find(entry => entry.id === id);
    if (!item) return;
    const size = sizeVariantList(item.product).find(entry => entry.id === sizeVariantId);
    item.sizeVariantId = size?.id || "";
    item.sizeLabel = size?.label || "";
    item.unavailable = Boolean(item.product.unavailable || (item.color && !(item.product.colors || []).some(color => color.name.toLowerCase() === item.color.toLowerCase())));
    state.activeSelectedId = id;
    renderSelectedProducts();
  }

  async function setSourceFile(file) {
    if (!file) return;
    if (!isImage(file)) { setStatus("Use a JPG, PNG, WebP, HEIC, PDF, DWG, DXF, TIFF, BMP or SVG file.", "error"); return; }
    if (file.size > MAX_BYTES) { setStatus("Each image must be 25 MB or smaller.", "error"); return; }
    const ext = extOf(file.name);
    const isDocument = ["pdf","dwg","dxf","tif","tiff","bmp","svg"].includes(ext)
      || /\/(?:pdf|dwg|acad|x-dwg|dxf|tiff|bmp|svg)/i.test(file.type || "");
    const url = isDocument ? "images/product-placeholder.svg" : await dataUrl(file);
    if (state.source.url && state.source.url.startsWith("blob:")) URL.revokeObjectURL(state.source.url);
    state.source = { file, url, name: file.name || "room-image" };
    $("#studio-source-empty").hidden = true;
    $("#studio-source-preview").hidden = false;
    $("#studio-source-image").src = url;
    $("#studio-source-name").textContent = state.source.name;
    setStatus("Room image ready. It will be sent as the room reference; selected product details remain catalogue constraints.", "success");
  }

  function clearSource() {
    if (state.source.url && state.source.url.startsWith("blob:")) URL.revokeObjectURL(state.source.url);
    state.source = { file: null, url: "", name: "" };
    $("#studio-source-file").value = "";
    $("#studio-source-empty").hidden = false;
    $("#studio-source-preview").hidden = true;
    $("#studio-source-image").removeAttribute("src");
  }
  function collectSettings() {
    const get = id => String($(id)?.value || "").trim();
    const num = id => {
      const raw = get(id);
      if (!raw) return "";
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : "";
    };
    const materials = Array.from($("#studio-material-options")?.querySelectorAll('input[type="checkbox"]:checked') || [])
      .map(input => String(input.value || "").trim())
      .filter(Boolean)
      .join(", ");
    const rawUnit = get("#studio-dimension-unit");
    return {
      roomType: get("#studio-room-type") || "Living Room",
      style: get("#studio-style") || "Modern",
      palette: get("#studio-palette") || "Neutral",
      materials,
      lighting: get("#studio-lighting-mood"),
      naturalLight: get("#studio-natural-light"),
      furnitureDensity: get("#studio-furniture-density"),
      budget: get("#studio-budget-range"),
      mood: get("#studio-atmosphere"),
      roomWidth: num("#studio-room-width"),
      roomLength: num("#studio-room-length"),
      roomHeight: num("#studio-room-height"),
      dimensionUnit: rawUnit === "cm" ? "cm" : "m",
      selectedRoom: get("#studio-selected-room"),
      viewMode: get("#studio-view-mode") || "front",
      aspectRatio: get("#studio-aspect") || TOOL.aspect,
      imageSize: get("#studio-image-size") || "1K",
      customColor: get("#studio-custom-color")
    };
  }

  function applySettings(settings) {
    const set = (id, value) => { const el = $(id); if (el && value !== undefined && value !== null && value !== "") el.value = String(value); };
    const unit = String(settings.dimensionUnit || "").trim().toLowerCase() === "cm" ? "cm" : "m";
    set("#studio-room-type", settings.roomType);
    set("#studio-style", settings.style);
    set("#studio-palette", settings.palette);
    set("#studio-lighting-mood", settings.lighting);
    set("#studio-natural-light", settings.naturalLight);
    set("#studio-furniture-density", settings.furnitureDensity);
    set("#studio-budget-range", settings.budget);
    set("#studio-atmosphere", settings.mood);
    set("#studio-room-width", settings.roomWidth);
    set("#studio-room-length", settings.roomLength);
    set("#studio-room-height", settings.roomHeight);
    set("#studio-dimension-unit", unit);
    set("#studio-selected-room", settings.selectedRoom);
    set("#studio-view-mode", settings.viewMode || "front");
    set("#studio-aspect", settings.aspectRatio || TOOL.aspect);
    set("#studio-image-size", settings.imageSize || "1K");
    if (settings.customColor) set("#studio-custom-color", settings.customColor);
    const selectedMaterials = new Set(String(settings.materials || "").split(",").map(value => value.trim()).filter(Boolean));
    $("#studio-material-options")?.querySelectorAll('input[type="checkbox"]').forEach(input => {
      input.checked = selectedMaterials.has(input.value);
    });
    renderSelectionSummary();
  }

  function renderSelectionSummary() {
    const summary = $("#studio-selection-summary");
    if (!summary) return;
    const settings = collectSettings();
    const arabic = window.HFD_GUIDANCE?.getLanguage?.() === "ar";
    const selectedLabel = id => $(`#${id}`)?.selectedOptions[0]?.textContent?.trim() || "";
    const materialLabels = $$("#studio-material-options input:checked")
      .map(input => input.parentElement.textContent.trim()).filter(Boolean).join(", ");
    const rows = [
      [arabic ? "الغرفة" : "Room", selectedLabel("studio-room-type") || settings.roomType],
      [arabic ? "النمط" : "Style", selectedLabel("studio-style") || settings.style],
      [arabic ? "مجموعة الألوان" : "Colour family", settings.palette === "Custom" && settings.customColor
        ? `${arabic ? "لون مخصص" : "Custom"} ${settings.customColor}`
        : selectedLabel("studio-palette") || settings.palette],
      [arabic ? "الخامات" : "Materials", materialLabels || settings.materials],
      [arabic ? "الإضاءة" : "Lighting", selectedLabel("studio-lighting-mood") || settings.lighting],
      [arabic ? "الضوء الطبيعي" : "Natural light", selectedLabel("studio-natural-light") || settings.naturalLight],
      [arabic ? "كثافة الأثاث" : "Furniture density", selectedLabel("studio-furniture-density") || settings.furnitureDensity],
      [arabic ? "الميزانية" : "Budget", selectedLabel("studio-budget-range") || settings.budget],
      [arabic ? "الأجواء" : "Atmosphere", selectedLabel("studio-atmosphere") || settings.mood]
    ].filter(([, value]) => String(value || "").trim());
    summary.innerHTML = `<div class="studio-selection-summary-head"><span class="studio-eyebrow">${arabic ? "اتجاه التصميم" : "YOUR DESIGN DIRECTION"}</span><strong>${arabic ? "راجع اختياراتك قبل الإنشاء" : "Review these choices before generating"}</strong></div><ul>${rows
      .map(([label, value]) => `<li><span>${safe(label)}</span><strong>${safe(value)}</strong></li>`)
      .join("")}</ul>`;
  }

  function applyStudioLanguage() {
    const language = window.HFD_GUIDANCE?.getLanguage?.()
      || (/^ar(?:-|$)/i.test(navigator.language || "") ? "ar" : "en");
    const direction = language === "ar" ? "rtl" : "ltr";
    document.documentElement.lang = language;
    document.documentElement.dir = direction;
    const workspace = $("#studio-workspace");
    if (workspace) workspace.dir = direction;
    document.querySelectorAll("[data-hfd-guidance-en][data-hfd-guidance-ar]").forEach(element => {
      const text = element.dataset[language === "ar" ? "hfdGuidanceAr" : "hfdGuidanceEn"];
      if (text !== undefined && element.textContent !== text) element.textContent = text;
      element.dir = direction;
    });
    renderSelectionSummary();
  }

  function hasGenerationConsent() {
    if ($("#studio-external-processing-consent")?.checked === true) return true;
    setStatus("Confirm that this generation will send your prompt and any private room, floor-plan or reference images to HFD's external AI image-generation provider.", "error");
    $("#studio-external-processing-consent")?.focus();
    return false;
  }

  function clearGenerationConsent() {
    const checkbox = $("#studio-external-processing-consent");
    if (checkbox) checkbox.checked = false;
  }

  function validateBeforeGenerate() {
    if (!hasGenerationConsent()) return false;
    if (!state.source.file) {
      setStatus("Upload an image of the room or crop the floor plan to the one room you want designed.", "error");
      return false;
    }
    const s = collectSettings();
    if (!["front", "top", "side"].includes(s.viewMode)) {
      setStatus("Choose Front, Top, or Side view before generating.", "error");
      return false;
    }
    const hasAnyDimension = [s.roomWidth, s.roomLength, s.roomHeight].some(v => v !== "");
    const hasAllCore = [s.roomWidth, s.roomLength].every(v => v !== "");
    if (hasAnyDimension && !hasAllCore) {
      setStatus("Please enter both room width and length (height is recommended). This keeps the room geometry consistent.", "error");
      return false;
    }
    if (state.selected.some(selection => selection.product.unavailable || selection.unavailable)) {
      setStatus("A saved product or variant is no longer available. Remove it or choose a current catalogue item before generating.", "error");
      return false;
    }
    if (state.selected.some(selection => sizeVariantList(selection.product).length && !selection.sizeVariantId)) {
      setStatus("Choose a size for each selected product that has size variants.", "error");
      return false;
    }
    return true;
  }

  function buildForm() {
    const settings = collectSettings();
    const form = new FormData();
    form.append("tool", TOOL.key);
    form.append("prompt", String($("#studio-prompt")?.value || "").trim());
    form.append("settings", JSON.stringify(settings));
    form.append("externalProcessingConsent", $("#studio-external-processing-consent")?.checked === true ? "true" : "false");
    form.append("externalProcessingPurpose", "ai-image-generation");
    form.append("selections", JSON.stringify(state.selected.map(selection => ({
      id: selection.id,
      color: selection.color || "",
      sizeVariantId: selection.sizeVariantId || ""
    }))));
    if (state.result?.generationId) form.append("parentCreationId", state.result.generationId);
    if (state.source.file) form.append("image", state.source.file, state.source.name || "room-image");
    return form;
  }

  function clearRenderedResult() {
    state.result = null;
    $("#studio-preview-content").hidden = true;
    $("#studio-preview-empty").hidden = false;
    $("#studio-result-image").removeAttribute("src");
  }

  function currentSelectionPayload() {
    return state.selected.map(selection => {
      const size = selectedSize(selection);
      return {
        id: selection.id,
        name: selection.product.name,
        category: selection.product.category,
        sku: selection.product.sku,
        price: selectedPrice(selection),
        color: selection.color || "",
        colorName: selection.color || "",
        image: currentImageForSelection(selection),
        sizeVariantId: selection.sizeVariantId || "",
        sizeLabel: selection.sizeLabel || size?.label || "",
        dimensions: sizeDimensions(size) || selection.product.attributes?.dimensions || selection.product.attributes?.size || "",
        material: selection.product.attributes?.material || "",
        hex: selection.product.colors?.find(color => color.name === selection.color)?.hex || ""
      };
    });
  }

  function resultViews(result) {
    const views = Array.isArray(result?.views) ? result.views.filter(v => v && (v.url || v.data)) : [];
    if (views.length) return views;
    const label = VIEW_LABELS[result?.settings?.viewMode] || "Front view";
    if (typeof result?.image === "string" && result.image.startsWith("data:")) {
      return [{ label, url: result.image, mimeType: result.imageMimeType || "image/jpeg" }];
    }
    if (result?.imageData?.url || result?.imageData?.data) {
      return [{
        label,
        url: result.imageData.url || "",
        data: result.imageData.data || "",
        mimeType: result.imageData.mimeType || result.imageMimeType || "image/jpeg"
      }];
    }
    if (result?.image?.url || result?.image?.data) {
      return [{ label, url: result.image.url || "", data: result.image.data || "", mimeType: result.image.mimeType || "image/jpeg" }];
    }
    return [];
  }

  function activeView(result) {
    const views = resultViews(result);
    const wanted = result?.activeViewMode || result?.settings?.viewMode || "front";
    return views.find(v => (v.mode || viewModeFromLabel(v.label)) === wanted) || views[0] || null;
  }

  function viewModeFromLabel(label) {
    const value = String(label || "").toLowerCase();
    if (value.includes("top")) return "top";
    if (value.includes("side")) return "side";
    return "front";
  }

  function isActiveJob(job) {
    return ["queued","analyzing","searching_products","preparing_prompt","generating_image","processing_image","saving_result"].includes(job?.status);
  }

  function providerModelLabel(job) {
    const provider = String(job?.provider || "").trim();
    const model = String(job?.model || "").trim();
    if (!provider) return "";
    return `AI provider: ${provider}${model ? ` · Model: ${model}` : ""}`;
  }

  function apiKeyLabel(job) {
    const hint = String(job?.apiKeyHint || "").trim();
    const source = String(job?.apiKeySource || "").trim();
    if (!hint || hint === "none") return "API key: none";
    return `API key: ${hint}${source && source !== "none" ? ` (${source})` : ""}`;
  }

  function logProviderDiagnostic(job) {
    const provider = String(job?.provider || "").trim();
    if (!provider) return;
    const apiKey = String(job?.apiKeyHint || "none").trim() || "none";
    const apiKeySource = String(job?.apiKeySource || "none").trim() || "none";
    const diagnosticKey = `${provider}|${apiKey}|${apiKeySource}|${String(job?.model || "").trim()}`;
    if (state.providerDiagnosticKey === diagnosticKey) return;
    state.providerDiagnosticKey = diagnosticKey;
    console.info("[HFD AI Studio] Used AI provider and API key", {
      provider,
      model: String(job?.model || "").trim() || "automatic",
      apiKey,
      apiKeySource
    });
  }

  function renderJobProgress(job, messageOverride = "") {
    const panel = $("#studio-job-progress");
    if (!panel || !job) return;
    const labels = {
      queued: "Your design is queued",
      analyzing: "Analyzing room references",
      searching_products: "Matching selected HFD products",
      preparing_prompt: "Preparing your design brief",
      generating_image: "Creating your room design",
      processing_image: "Processing the generated image",
      saving_result: "Saving your completed design",
      completed: "Your design is ready",
      failed: "Generation failed",
      cancelled: "Generation cancelled"
    };
    const spinner = $("#studio-job-spinner");
    const cancel = $("#studio-job-cancel");
    const retry = $("#studio-job-retry");
    const message = $("#studio-job-message");
    const stage = $("#studio-job-stage");
    const active = isActiveJob(job);
    const updatedAt = Date.parse(job.updatedAt || "");
    const freshHeartbeat = Number.isFinite(updatedAt) && Date.now() - updatedAt < 90000;
    let detail = messageOverride || job.stageMessage || "";
    if (job.status === "generating_image" && job.provider === "stablehorde"
      && Date.now() - Date.parse(job.createdAt || "") >= 120000 && freshHeartbeat) {
      detail = "Image generation is taking longer than expected because the AI service is busy. Your design is still being processed. You can safely leave this page and return later.";
    } else if (active && !freshHeartbeat && job.status !== "queued") {
      detail = "The worker has not reported recently. Your job is saved and will resume when a worker is available.";
    }
    const providerModel = providerModelLabel(job);
    const apiKey = apiKeyLabel(job);
    if (providerModel) detail = detail ? `${providerModel} · ${apiKey} · ${detail}` : `${providerModel} · ${apiKey}`;
    logProviderDiagnostic(job);
    panel.hidden = false;
    panel.classList.toggle("is-error", job.status === "failed" || job.status === "cancelled");
    panel.classList.toggle("is-success", job.status === "completed");
    if (spinner) spinner.hidden = !active;
    if (stage) stage.textContent = labels[job.status] || "Design job";
    if (message) message.textContent = detail;
    if (cancel) cancel.hidden = !active || Boolean(job.cancelRequested);
    if (retry) retry.hidden = job.status !== "failed";
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function createJobIdempotencyKey() {
    return window.crypto?.randomUUID?.()
      || `hfd-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
  }

  function storedIdempotencyKey(storageKey) {
    let storage;
    try {
      storage = window.sessionStorage;
      return storage?.getItem(storageKey) || "";
    } catch {
      throw new Error("This browser cannot safely preserve a request ID for duplicate prevention. No generation request was submitted.");
    }
  }

  function pendingIdempotencyKey(storageKey, currentKey = "") {
    if (currentKey) return currentKey;
    let storage;
    try {
      storage = window.sessionStorage;
      if (!storage) throw new Error("Session storage is unavailable.");
      const saved = storage.getItem(storageKey);
      if (saved) return saved;
      const key = createJobIdempotencyKey();
      storage.setItem(storageKey, key);
      return key;
    } catch {
      throw new Error("This browser cannot safely preserve a request ID for duplicate prevention. No generation request was submitted.");
    }
  }

  function storedRetryIdempotency() {
    const saved = storedIdempotencyKey(PENDING_RETRY_STORAGE_KEY);
    if (!saved) return null;
    try {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed.jobId === "string" && typeof parsed.key === "string") return parsed;
    } catch {
      if (/^[A-Za-z0-9._:-]{8,128}$/.test(saved)) return { jobId: "", key: saved };
    }
    return null;
  }

  function pendingRetryIdempotencyKey(jobId, currentKey = "") {
    if (currentKey) return currentKey;
    let storage;
    try {
      storage = window.sessionStorage;
      if (!storage) throw new Error("Session storage is unavailable.");
      const saved = storage.getItem(PENDING_RETRY_STORAGE_KEY);
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed?.jobId === jobId && /^[A-Za-z0-9._:-]{8,128}$/.test(parsed.key || "")) return parsed.key;
        } catch {
          // A legacy key has no source-job binding and is not safe to reuse.
        }
      }
      const key = createJobIdempotencyKey();
      storage.setItem(PENDING_RETRY_STORAGE_KEY, JSON.stringify({ jobId, key }));
      return key;
    } catch {
      throw new Error("This browser cannot safely preserve a request ID for duplicate prevention. No generation request was submitted.");
    }
  }

  function clearPendingIdempotencyKey(storageKey) {
    try {
      window.sessionStorage?.removeItem(storageKey);
    } catch {
      console.warn("HFD AI Studio could not clear a completed idempotency key from this browser session.");
    }
  }

  async function waitForStudioJob(jobId) {
    let backoff = 1500;
    const steadyPoll = 3000;
    while (state.activeJobId === jobId) {
      try {
        const response = await studioFetch(`/api/ai-studio/jobs/${encodeURIComponent(jobId)}`, { requireAuth: true });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.ok) {
          const error = new Error(data?.error || "Could not check the generation job.");
          error.status = response.status;
          if (response.status >= 500) throw error;
          throw error;
        }
        state.activeJob = data.job;
        renderJobProgress(data.job);
        backoff = 1500;
        if (data.job.status === "completed") {
          if (!data.result) throw new Error("The design is complete, but its saved result could not be loaded.");
          return data.result;
        }
        if (data.job.status === "failed" || data.job.status === "cancelled") {
          const error = new Error(data.job.error || (data.job.status === "cancelled" ? "Generation was cancelled." : "Generation failed."));
          error.status = 409;
          error.job = data.job;
          throw error;
        }
        await sleep(steadyPoll);
      } catch (error) {
        if (error.status === 401 || error.status === 403 || error.status === 404) throw error;
        if (error.status && error.status < 500 && error.status !== 429) throw error;
        renderJobProgress(state.activeJob || { id: jobId, status: "queued", stageMessage: "Reconnecting to your saved job.", updatedAt: new Date().toISOString() }, "Connection interrupted. Reconnecting to your saved job…");
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
    return null;
  }

  async function restoreActiveStudioJob() {
    if (!state.user || !state.authReady) return;
    if (state.jobRestorePromise) return state.jobRestorePromise;
    state.jobRestorePromise = (async () => {
      try {
        const response = await studioFetch("/api/ai-studio/jobs", { requireAuth: true });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.ok) throw new Error(data?.error || "Could not restore your generation job.");
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        const pendingJobKey = state.pendingJobKey || storedIdempotencyKey(PENDING_JOB_STORAGE_KEY);
        if (pendingJobKey && jobs.some(job => job.idempotencyKey === pendingJobKey)) {
          state.pendingJobKey = "";
          clearPendingIdempotencyKey(PENDING_JOB_STORAGE_KEY);
        }
        const pendingRetry = state.pendingRetryKey
          ? { key: state.pendingRetryKey }
          : storedRetryIdempotency();
        if (pendingRetry?.key && jobs.some(job => job.idempotencyKey === pendingRetry.key)) {
          state.pendingRetryKey = "";
          clearPendingIdempotencyKey(PENDING_RETRY_STORAGE_KEY);
        }
        const job = jobs[0];
        if (!job) return;
        state.activeJob = job;
        state.activeJobId = job.id;
        renderJobProgress(job);
        if (job.status === "failed") {
          setStatus(job.error || "Generation failed. You can retry this saved job.", "error");
          return;
        }
        if (job.status === "completed") {
          const response = await studioFetch(`/api/ai-studio/jobs/${encodeURIComponent(job.id)}`, { requireAuth: true });
          const resultData = await response.json().catch(() => ({}));
          if (!response.ok || !resultData?.ok || !resultData.result) {
            throw new Error(resultData?.error || "Your saved generation completed, but its result could not be loaded.");
          }
          const result = resultData.result;
          state.result = result;
          if (result.settings) applySettings(result.settings);
          if (result.prompt) $("#studio-prompt").value = result.prompt;
          applyResult(result);
          await loadHistory();
          return;
        }
        if (!isActiveJob(job)) return;
        busy("Checking your saved design job…");
        const result = await waitForStudioJob(job.id);
        if (result) {
          state.result = result;
          if (result.settings) applySettings(result.settings);
          if (result.prompt) $("#studio-prompt").value = result.prompt;
          applyResult(result);
          setStatus("Your saved generation completed while you were away.", "success");
          await loadHistory();
        }
      } catch (error) {
        setStatus(error.message || "Could not restore your generation job.", "error");
      } finally {
        busy(false);
        state.jobRestorePromise = null;
      }
    })();
    return state.jobRestorePromise;
  }

  async function startStudioJob(form) {
    state.pendingJobKey = pendingIdempotencyKey(PENDING_JOB_STORAGE_KEY, state.pendingJobKey);
    form.set("idempotencyKey", state.pendingJobKey);
    let response;
    try {
      response = await studioFetch("/api/ai-studio/jobs", {
        method: "POST",
        headers: {
          "Idempotency-Key": state.pendingJobKey,
          "X-HFD-Generation-Action": "generate-click",
          "X-HFD-Source-Page": window.location.pathname
        },
        body: form,
        requireAuth: true
      });
    } catch (error) {
      if (error.status === 401 || error.status === 403 || error.status === 503) throw error;
      const offline = new Error("The HFD server is not reachable. Your request can be safely retried.");
      offline.cause = error;
      offline.status = 0;
      throw offline;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.ok || !data.job?.id) {
      const err = new Error(data?.error || "Could not queue the AI Studio job.");
      err.status = response.status;
      throw err;
    }
    state.pendingJobKey = "";
    clearPendingIdempotencyKey(PENDING_JOB_STORAGE_KEY);
    state.activeJobId = data.job.id;
    state.activeJob = data.job;
    renderJobProgress(data.job);
    return waitForStudioJob(data.job.id);
  }

  async function cancelStudioJob() {
    const job = state.activeJob;
    if (!job || !isActiveJob(job)) return;
    const button = $("#studio-job-cancel");
    if (button) button.disabled = true;
    try {
      const response = await studioFetch(`/api/ai-studio/jobs/${encodeURIComponent(job.id)}/cancel`, {
        method: "POST",
        requireAuth: true
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) throw new Error(data?.error || "Could not cancel this generation job.");
      state.activeJob = data.job;
      renderJobProgress(data.job, data.providerCancellationConfirmed
        ? "The provider confirmed cancellation."
        : "Cancellation requested. The current provider operation may take a moment to stop.");
    } catch (error) {
      setStatus(error.message || "Could not cancel this generation job.", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  function prepareStudioJobRetry() {
    const previous = state.activeJob;
    if (!previous || previous.status !== "failed" || state.busy) return;
    state.pendingRetryJobId = previous.id;
    busy(false);
    setStatus("Retry is ready. Click Generate to submit one new attempt using the saved request.", "info");
    $("#studio-generate")?.focus();
  }

  async function retryStudioJob(jobId) {
    const previous = state.activeJob;
    if (!previous || previous.id !== jobId || previous.status !== "failed") return;
    state.pendingRetryKey = pendingRetryIdempotencyKey(jobId, state.pendingRetryKey);
    try {
      const response = await studioFetch(`/api/ai-studio/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: "POST",
        headers: {
          "Idempotency-Key": state.pendingRetryKey,
          "X-HFD-Generation-Action": "generate-click",
          "X-HFD-Source-Page": window.location.pathname,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          externalProcessingConsent: true,
          externalProcessingPurpose: "ai-image-generation"
        }),
        requireAuth: true
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok || !data.job?.id) {
        throw new Error(data?.error || "Could not retry this generation job.");
      }
      state.pendingRetryJobId = "";
      state.pendingRetryKey = "";
      clearPendingIdempotencyKey(PENDING_RETRY_STORAGE_KEY);
      state.activeJob = data.job;
      state.activeJobId = data.job.id;
      renderJobProgress(data.job);
      const result = await waitForStudioJob(data.job.id);
      if (!result) throw new Error("The retried job is no longer active.");
      state.result = result;
      if (result.settings) applySettings(result.settings);
      if (result.prompt) $("#studio-prompt").value = result.prompt;
      applyResult(result);
      setStatus("Your room design is ready.", "success");
      await loadHistory();
    } catch (error) {
      if (error.job) {
        state.activeJob = error.job;
        renderJobProgress(error.job);
      }
      setStatus(error.message || "Could not retry this generation job.", "error");
    }
  }

  function ensureViewModes(result) {
    const views = resultViews(result).map(view => ({ ...view, mode: view.mode || viewModeFromLabel(view.label) }));
    result.views = views;
    if (!result.activeViewMode) result.activeViewMode = result.settings?.viewMode || views[0]?.mode || "front";
    return views;
  }

  function setActiveView(mode) {
    const result = state.result;
    if (!result) return;
    const views = ensureViewModes(result);
    const found = views.find(v => v.mode === mode) || views[0];
    if (!found) return;
    result.activeViewMode = found.mode;
    const image = $("#studio-result-image");
    image.src = found.url || (found.data ? `data:${found.mimeType || "image/jpeg"};base64,${found.data}` : "");
    image.alt = `AI-generated ${VIEW_LABELS[found.mode] || found.label || "room"} result`;
    $$("#studio-view-tabs .studio-view-tab").forEach(btn => {
      const on = btn.dataset.viewMode === found.mode;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    const note = $("#studio-view-note");
    const hasAll = ["front", "top", "side"].every(m => views.some(v => v.mode === m));
    note.hidden = false;
    note.textContent = hasAll
      ? "Showing saved views for the same room spec and selected HFD products. Switch views without regenerating."
      : `Showing ${VIEW_LABELS[found.mode] || "Current view"}. Choose a view and click Generate to create another view.`;
    const dl = $("#studio-download");
    dl.dataset.activeMode = found.mode;
  }

  async function generateForView(mode, options = {}) {
    const { silent = false } = options;
    const form = buildForm();
    const settings = JSON.parse(form.get("settings") || "{}");
    settings.viewMode = mode;
    form.set("settings", JSON.stringify(settings));
    const data = await startStudioJob(form);
    if (!data) throw new Error("The generation job is no longer active.");
    data.settings = { ...(data.settings || {}), ...settings, viewMode: mode };
    data.activeViewMode = mode;
    ensureViewModes(data);
    // normalize mode for single-image responses
    data.views = (data.views || []).map(v => ({ ...v, mode: v.mode || mode }));
    if (!silent) {
      state.result = data;
      applyResult(data);
    }
    return data;
  }

  function generateMissingView(mode) {
    if (!state.result || state.busy) return;
    const existing = ensureViewModes(state.result).find(v => v.mode === mode);
    if (existing) { setActiveView(mode); return; }
    const viewMode = $("#studio-view-mode");
    if (viewMode) viewMode.value = mode;
    setStatus(`${VIEW_LABELS[mode]} is not saved yet. Click Generate to submit a new request.`, "info");
    $("#studio-generate")?.focus();
  }
  function applyResult(result) {
    ensureViewModes(result);
    $("#studio-preview-empty").hidden = true;
    $("#studio-preview-content").hidden = false;
    $("#studio-preview-title").textContent = result.title || "Your room concept";
    $("#studio-result-model").textContent = result.model || "";

    // view tabs
    const views = ensureViewModes(result);
    const tabs = $("#studio-view-tabs");
    tabs.hidden = views.length === 0;
    $$("#studio-view-tabs .studio-view-tab").forEach(btn => {
      const mode = btn.dataset.viewMode;
      const exists = views.some(v => v.mode === mode);
      btn.classList.toggle("is-missing", !exists);
    });
    setActiveView(result.activeViewMode || views[0]?.mode || "front");

    // selected products used
    const products = Array.isArray(result.products) ? result.products : currentSelectionPayload();
    const box = $("#studio-products-used");
    if (products.length) {
      box.hidden = false;
      box.innerHTML = `<h4>Products used in this concept</h4><div class="studio-used-grid">${products.map(product => `
        <article class="studio-used-card">
          <span class="studio-used-thumb"><img src="${safe(product.image || PLACEHOLDER)}" alt="${safe(product.name)}" onerror="this.onerror=null;this.src='${PLACEHOLDER}'"></span>
          <div class="studio-used-info"><strong>${safe(product.name)}</strong><small>${safe(product.category || "Furniture")}${product.sizeLabel ? ` · ${safe(product.sizeLabel)}` : ""}${product.dimensions ? ` · ${safe(product.dimensions)}` : ""}</small><span>${safe(product.color || product.colorName || "Catalogue finish")}${product.price ? ` · ${fmtEGP(product.price)}` : ""}</span></div>
          <div class="studio-used-actions"><a href="product.html?id=${encodeURIComponent(product.id)}" target="_blank" rel="noopener">View</a></div>
        </article>`).join("")}</div>`;
    } else {
      box.hidden = true;
      box.innerHTML = "";
    }

    // reference compare removed for room workflow; keep simple before/source in history
    $("#studio-result-media").hidden = false;
    const pdf = $("#studio-download-pdf");
    pdf.hidden = !(result.generationId && (result.tool || "room-designer"));
  }

  async function submitGeneration(event) {
    if (!event?.isTrusted || event.currentTarget?.id !== "studio-generate") return;
    if (state.busy) return;
    if (!state.authReady) {
      setStatus("Checking your HFD sign-in session. Please try again in a moment.", "info");
      return;
    }
    if (!state.user) {
      setStatus("Sign in to your HFD account to start and recover a room-design job.", "error");
      return;
    }
    if (!hasGenerationConsent()) return;
    if (state.pendingRetryJobId) {
      busy("Retrying your design…");
      setStatus("Submitting the saved request after your Generate click…", "info");
      try {
        await retryStudioJob(state.pendingRetryJobId);
      } finally {
        clearGenerationConsent();
        busy(false);
      }
      return;
    }
    if (!validateBeforeGenerate()) return;
    busy("Queuing your room design…");
    setStatus("Saving your request so generation can continue if you leave this page…", "info");
    try {
      const mode = collectSettings().viewMode || "front";
      const data = await generateForView(mode, { silent: true });
      // attach selected product payload for UI
      data.products = currentSelectionPayload();
      data.activeViewMode = mode;
      state.result = data;
      applyResult(data);
      setStatus(data.persistenceError || "Room concept ready. Use Top/Side/Front to generate the same room from other views.", data.persistenceError ? "error" : "success");
      await loadHistory();
    } catch (error) {
      const msg = error?.message || "Generation failed.";
      if (error.job) {
        state.activeJob = error.job;
        renderJobProgress(error.job);
      }
      setStatus(msg, "error");
      toast(msg);
    } finally {
      clearGenerationConsent();
      busy(false);
    }
  }

  function downloadName() {
    const mode = state.result?.activeViewMode || collectSettings().viewMode || "front";
    return `hfd-room-${mode}-${Date.now()}.jpg`;
  }

  async function downloadResult() {
    const result = state.result;
    if (!result) return;
    const view = activeView(result);
    const href = view?.url || (view?.data ? `data:${view.mimeType || "image/jpeg"};base64,${view.data}` : "");
    if (!href) return;
    const a = document.createElement("a");
    a.href = href;
    a.download = downloadName();
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function downloadCreationFile(url, fallbackName) {
    try {
      const response = await studioFetch(url, { requireAuth: true });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error || "Could not download this saved design.");
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = fallbackName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      toast(error.message || "Could not download this saved design.");
    }
  }

  async function downloadPdf() {
    const result = state.result;
    if (!result?.generationId) { toast("Save a design first by generating while signed in."); return; }
    await downloadCreationFile(`/api/ai-studio/creations/${encodeURIComponent(result.generationId)}/presentation.pdf`, `hfd-room-design-${result.generationId}.pdf`);
  }

  function prefillRefine() {
    $("#studio-refine").hidden = false;
    const area = $("#studio-refine-prompt");
    area?.focus();
  }

  async function refineResult() {
    const note = String($("#studio-refine-prompt")?.value || "").trim();
    if (!note) { setStatus("Add a short refinement note first.", "error"); return; }
    const base = String($("#studio-prompt")?.value || "").trim();
    $("#studio-prompt").value = base ? `${base}\nRefinement: ${note}` : `Refinement: ${note}`;
    $("#studio-refine").hidden = true;
    $("#studio-refine-prompt").value = "";
    setStatus("Refinement added to the prompt. Click Generate to submit it.", "info");
    $("#studio-generate")?.focus();
  }

  async function loadHistory() {
    const grid = $("#studio-history-grid");
    if (!grid) return;
    const requestId = ++state.historyRequestId;
    if (!state.authReady) {
      grid.innerHTML = `<div class="studio-history-loading">Checking your HFD account…</div>`;
      return;
    }
    if (state.authError) {
      grid.innerHTML = `<div class="studio-history-empty">${safe(state.authError)}</div>`;
      return;
    }
    if (!state.user) {
      grid.innerHTML = `<div class="studio-history-empty">Sign in to save and revisit your room designs across devices. <a href="login.html?returnTo=${encodeURIComponent("ai.html")}">Sign in</a></div>`;
      return;
    }
    grid.innerHTML = `<div class="studio-history-loading">Loading your saved room designs…</div>`;
    try {
      const response = await studioFetch("/api/ai-studio/creations?tool=room-designer&limit=30", { requireAuth: true });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) throw new Error(data?.error || "Could not load history.");
      if (requestId !== state.historyRequestId || !state.user) return;
      state.history = Array.isArray(data.creations) ? data.creations : (Array.isArray(data.items) ? data.items : []);
      if (!state.history.length) {
        grid.innerHTML = `<div class="studio-history-empty">You haven't saved any room designs yet. Start creating your first room design!</div>`;
        return;
      }
      grid.innerHTML = state.history.map(item => {
        const image = item.generatedUrl || (item.image && item.image.url) || (typeof item.image === 'string' ? item.image : '') || PLACEHOLDER;
        const when = item.createdAt ? new Date(item.createdAt).toLocaleDateString("en-EG", { day: "2-digit", month: "short", year: "numeric" }) : "";
        return `<article class="studio-history-card">
          <div class="studio-history-media"><img src="${safe(image)}" alt="${safe(item.title || "Room design")}" loading="lazy" onerror="this.onerror=null;this.src='${PLACEHOLDER}'"><span class="studio-history-tag">Room design</span></div>
          <div class="studio-history-body"><strong>${safe(item.title || "Room design")}</strong><small>${safe(when)}</small><span>${safe(item.productName || "Custom room concept")}</span></div>
          <div class="studio-history-card-actions">
            <button type="button" data-history-action="open" data-id="${safe(item.id)}">Open</button>
            <button type="button" data-history-action="download" data-id="${safe(item.id)}">Download image</button>
            <button type="button" class="danger" data-history-action="delete" data-id="${safe(item.id)}">Delete</button>
            <button type="button" class="pdf" data-history-action="pdf" data-id="${safe(item.id)}">PDF</button>
          </div>
        </article>`;
      }).join("");
    } catch (error) {
      if (requestId !== state.historyRequestId) return;
      if (!state.user) {
        grid.innerHTML = `<div class="studio-history-empty">Sign in to save and revisit your room designs across devices. <a href="login.html?returnTo=${encodeURIComponent("ai.html")}">Sign in</a></div>`;
        return;
      }
      grid.innerHTML = `<div class="studio-history-empty">${safe(error.message || "Could not load your saved room designs.")}</div>`;
    }
  }

  function normalizeHistoryItem(item) {
    const settings = item.metadata?.settings || item.settings || {};
    const views = Array.isArray(item.views) ? item.views.map(v => ({ ...v, mode: viewModeFromLabel(v.label || v.mode) })) : [];
    return {
      tool: "room-designer",
      title: item.title || "Room design",
      prompt: item.prompt || "",
      settings,
      activeViewMode: settings.viewMode || (views[0]?.mode) || "front",
      model: item.model || "",
      generationId: item.id,
      image: { url: item.generatedUrl || "", mimeType: item.generatedMime || "image/jpeg" },
      views,
      products: (Array.isArray(item.metadata?.products) ? item.metadata.products : []).map(saved => {
        const product = state.products.find(entry => entry.id === String(saved.id || ""));
        const color = String(saved.colorName || saved.color || "");
        return {
          ...saved,
          color,
          image: saved.image || (product ? currentImageForSelection({ product, color }) : PLACEHOLDER)
        };
      }),
      creation: item
    };
  }

  async function openHistory(id) {
    const item = state.history.find(entry => entry.id === id);
    if (!item) return;
    const result = normalizeHistoryItem(item);
    restoreSavedProducts(result.products);
    state.result = result;
    if (result.settings) applySettings(result.settings);
    if (result.prompt) $("#studio-prompt").value = result.prompt;
    applyResult(result);
    setStatus("Saved room design loaded.", "success");
    window.scrollTo({ top: $("#studio-workspace").offsetTop - 80, behavior: "smooth" });
  }

  async function deleteHistory(id) {
    if (!id || !confirm("Delete this saved room design?")) return;
    try {
      const response = await studioFetch(`/api/ai-studio/creations/${encodeURIComponent(id)}`, { method: "DELETE", requireAuth: true });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) throw new Error(data?.error || "Could not delete the design.");
      toast("Design deleted.");
      await loadHistory();
    } catch (error) {
      toast(error.message || "Could not delete the design.");
    }
  }
  function bind() {
    const form = $("#studio-form");
    form?.addEventListener("input", renderSelectionSummary);
    form?.addEventListener("change", renderSelectionSummary);
    const search = $("#studio-product-search");
    const category = $("#studio-product-category");
    const subcategory = $("#studio-product-subcategory");
    const results = $("#studio-product-results");
    search?.addEventListener("input", () => {
      clearTimeout(state.searchTimer);
      state.productPickerOpen = true;
      state.searchTimer = setTimeout(renderProductResults, 120);
    });
    search?.addEventListener("focus", () => { state.productPickerOpen = true; renderProductResults(); });
    category?.addEventListener("change", () => {
      state.productPickerOpen = true;
      renderProductSubcategoryOptions();
      renderProductResults();
      search?.focus({ preventScroll: true });
    });
    subcategory?.addEventListener("change", () => {
      state.productPickerOpen = true;
      renderProductResults();
    });

    results?.addEventListener("mousedown", event => {
      // Prevent input blur from collapsing the picker before click handling.
      if (event.target.closest("[data-product-id]")) event.preventDefault();
    });
    results?.addEventListener("click", event => {
      const btn = event.target.closest("[data-product-id]");
      if (!btn) return;
      addProduct(btn.dataset.productId);
    });

    document.addEventListener("click", event => {
      const picker = $("#studio-product-picker");
      if (!picker || picker.contains(event.target)) return;
      if (!state.productPickerOpen) return;
      state.productPickerOpen = false;
      const q = String($("#studio-product-search")?.value || "").trim();
      const cat = String($("#studio-product-category")?.value || "").trim();
      const subcat = String($("#studio-product-subcategory")?.value || "").trim();
      if (!q && !cat && !subcat && results) { results.hidden = true; results.innerHTML = ""; }
    });

    $("#studio-selected-products")?.addEventListener("click", event => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.selectedId;
      if (action === "remove") removeProduct(id);
      if (action === "color") setProductColor(id, target.dataset.color || "");
      if (action === "activate") { state.activeSelectedId = id; renderSelectedProducts(); }
      if (action === "view") {
        const pid = target.dataset.productId;
        if (pid) window.open(`product.html?id=${encodeURIComponent(pid)}`, "_blank", "noopener");
      }
    });
    $("#studio-selected-products")?.addEventListener("change", event => {
      const target = event.target.closest('select[data-action="size"]');
      if (target) setProductSize(target.dataset.selectedId, target.value);
    });

    const sourceZone = $("#studio-source-zone");
    const sourceInput = $("#studio-source-file");
    $("#studio-source-browse")?.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); sourceInput?.click(); });
    sourceZone?.addEventListener("click", event => {
      if (event.target.closest("#studio-remove-source") || event.target.closest("#studio-source-browse")) return;
      if (!state.source.file) sourceInput?.click();
    });
    sourceZone?.addEventListener("keydown", event => { if ((event.key === "Enter" || event.key === " ") && !state.source.file) { event.preventDefault(); sourceInput?.click(); } });
    sourceInput?.addEventListener("change", () => {
      const file = sourceInput.files?.[0];
      if (file) setSourceFile(file).catch(err => setStatus(err.message, "error"));
    });
    $("#studio-remove-source")?.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      clearSource();
    });
    ["dragenter", "dragover"].forEach(name => sourceZone?.addEventListener(name, event => { event.preventDefault(); sourceZone.classList.add("is-dragover"); }));
    ["dragleave", "drop"].forEach(name => sourceZone?.addEventListener(name, event => { event.preventDefault(); sourceZone.classList.remove("is-dragover"); }));
    sourceZone?.addEventListener("drop", event => {
      const file = event.dataTransfer?.files?.[0];
      if (file) setSourceFile(file).catch(err => setStatus(err.message, "error"));
    });

    $("#studio-generate")?.addEventListener("click", submitGeneration);
    $("#studio-job-cancel")?.addEventListener("click", cancelStudioJob);
    $("#studio-job-retry")?.addEventListener("click", prepareStudioJobRetry);
    $("#studio-download")?.addEventListener("click", downloadResult);
    $("#studio-download-pdf")?.addEventListener("click", downloadPdf);
    $("#studio-refine-toggle")?.addEventListener("click", prefillRefine);
    $("#studio-refine-run")?.addEventListener("click", refineResult);

    $("#studio-view-tabs")?.addEventListener("click", event => {
      const btn = event.target.closest("[data-view-mode]");
      if (!btn) return;
      const mode = btn.dataset.viewMode;
      const exists = ensureViewModes(state.result || {}).some(v => v.mode === mode);
      if (exists) setActiveView(mode);
      else generateMissingView(mode);
    });

    $("#studio-history-refresh")?.addEventListener("click", loadHistory);
    $("#studio-history-grid")?.addEventListener("click", event => {
      const btn = event.target.closest("[data-history-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.historyAction;
      if (action === "open") openHistory(id);
      if (action === "delete") deleteHistory(id);
      if (action === "download") downloadCreationFile(`/api/ai-studio/creations/${encodeURIComponent(id)}/download`, `hfd-room-design-${id}.jpg`);
      if (action === "pdf") downloadCreationFile(`/api/ai-studio/creations/${encodeURIComponent(id)}/presentation.pdf`, `hfd-room-design-${id}.pdf`);
    });

    bindStudioSuggestions();
    bindStudioStyleCards();
  }

  function bindStudioStyleCards() {
    const cards = $("#studio-style-cards");
    const select = $("#studio-style");
    if (!cards || !select) return;
    const sync = () => {
      cards.querySelectorAll("[data-studio-style]").forEach(card => {
        const active = card.dataset.studioStyle === select.value;
        card.classList.toggle("is-active", active);
        card.setAttribute("aria-pressed", active ? "true" : "false");
      });
    };
    cards.addEventListener("click", event => {
      const card = event.target.closest("[data-studio-style]");
      if (!card) return;
      const value = card.dataset.studioStyle;
      if (![...select.options].some(option => option.value === value)) return;
      select.value = value;
      sync();
      select.dispatchEvent(new Event("change", { bubbles: true }));
      $("#studio-workspace")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    select.addEventListener("change", sync);
    sync();
  }

  function bindStudioSuggestions() {
    const suggestions = $("#studio-suggestions");
    if (!suggestions) return;

    suggestions.innerHTML = TOOL.suggestions.map(text => `<button type="button" class="studio-suggestion" data-suggestion="${safe(text)}">${safe(text)}</button>`).join("");
    suggestions.addEventListener("click", event => {
      const btn = event.target.closest("[data-suggestion]");
      if (!btn) return;
      const area = $("#studio-prompt");
      const text = btn.dataset.suggestion || "";
      if (!area) return;
      const existing = area.value.trim();
      area.value = existing ? `${existing}\n${text}` : text;
      area.focus();
    });
  }

  async function initAuth() {
    const client = window.HFD_SUPABASE;
    if (!client?.auth) {
      state.authReady = true;
      state.authError = "HFD sign-in is currently unavailable. Please try again later.";
      return;
    }
    client.auth.onAuthStateChange((_event, session) => {
      state.authEventVersion += 1;
      state.session = session || null;
      state.user = session?.user || null;
      state.authReady = true;
      state.authError = "";
      state.history = [];
      if (!state.user) {
        state.activeJobId = "";
        state.activeJob = null;
        $("#studio-job-progress").hidden = true;
        busy(false);
      }
      setTimeout(() => {
        void loadHistory();
        if (state.user) void restoreActiveStudioJob();
      }, 0);
    });
    const eventVersion = state.authEventVersion;
    try {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (state.authEventVersion === eventVersion) {
        state.session = data?.session || null;
        state.user = state.session?.user || null;
        state.authReady = true;
      }
    } catch (error) {
      if (state.authEventVersion === eventVersion) {
        state.session = null;
        state.user = null;
        state.authReady = true;
        state.authError = error.message || "Could not check your HFD sign-in status.";
      }
    }
  }

  async function studioFetch(url, options = {}) {
    const client = window.HFD_SUPABASE;
    const { requireAuth, ...fetchOptions } = options;
    const headers = new Headers(options.headers || {});
    let session = state.session;
    if (requireAuth) {
      if (!client?.auth) {
        const error = new Error("HFD sign-in is currently unavailable. Please try again later.");
        error.status = 503;
        throw error;
      }
      const { data, error } = await client.auth.getSession();
      if (error) {
        const sessionError = new Error(error.message || "Could not verify your HFD sign-in session.");
        sessionError.status = 503;
        throw sessionError;
      }
      session = data?.session || null;
      state.session = session;
      state.user = session?.user || null;
      state.authReady = true;
      if (!session?.access_token) {
        const error = new Error("Sign in to access your saved room designs.");
        error.status = 401;
        throw error;
      }
    }

    const send = () => {
      if (session?.access_token) headers.set("Authorization", `Bearer ${session.access_token}`);
      return fetch(url, { ...fetchOptions, headers, credentials: "same-origin" });
    };
    let response = await send();
    const method = String(fetchOptions.method || "GET").toUpperCase();
    if (requireAuth && ["GET", "HEAD"].includes(method) && response.status === 401 && session?.access_token && client?.auth) {
      const { data, error } = await client.auth.refreshSession();
      const refreshed = error ? null : data?.session || null;
      if (refreshed?.access_token) {
        session = refreshed;
        state.session = refreshed;
        state.user = refreshed.user || null;
        response = await send();
      }
    }
    return response;
  }

  async function init() {
    const page = document.body?.dataset.page;
    if (page !== "ai-studio") return;
    const workspace = $("#studio-workspace");
    const title = $("#studio-tool-title");
    const description = $("#studio-tool-desc");
    if (!workspace || !title || !description) {
      throw new Error("The room designer workspace is incomplete.");
    }
    title.textContent = TOOL.title;
    description.textContent = TOOL.desc;
    bind();
    applyStudioLanguage();
    window.addEventListener("hfd:guidance-ready", applyStudioLanguage);
    window.addEventListener("hfd:guidance-language-change", applyStudioLanguage);
    renderSelectionSummary();
    window.addEventListener("hfd:products-updated", loadProducts);
    window.addEventListener("hfd:products-load-error", event => {
      state.productsLoading = false;
      state.productsLoaded = true;
      state.productsError = String(event.detail?.message || "HFD products could not be loaded. Please try again later.");
      state.products = [];
      state.filtered = [];
      renderProductResults();
    });
    loadProducts();
    renderSelectedProducts();
    await initAuth();
    await loadHistory();
    await restoreActiveStudioJob();
  }

  const start = () => init().catch(error => {
    setStatus(error.message || "The room designer could not be initialized.", "error");
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
