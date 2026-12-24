/* HFD shared motion enhancer.
   Decorative, idempotent and additive. It does not replace search, upload,
   menu, or loader logic; it only styles existing nodes and exposes small
   utilities for progressive text and async skeletons. */
(function () {
  "use strict";
  if (window.HFD_MOTION) return;

  const doc = document;
  const reduceQuery = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

  const typeSignatures = new WeakMap();
  const typeTimers = new WeakMap();
  const skeletonTimers = new WeakMap();
  const skeletonPositions = new WeakMap();

  const TYPE_SELECTORS = [
    ".hfd-chat-message",
    ".room-chat-message",
    ".room-consultation-progress",
    ".room-consultation h4",
    ".room-consultation .project-files-note",
    ".workflow-status",
    ".next-step-title",
    ".hfd-guidance-purpose",
    ".hfd-guidance-steps li",
    "#hfd-guidance-walkthrough-status",
    "#studio-status",
    "#studio-job-message",
    "#studio-job-stage"
  ].join(",");

  const SEARCH_INPUT_SELECTORS = [
    ".header-search-input",
    "#hfd-site-search",
    "#studio-product-search",
    "input[type='search']",
    "input[id$='-search']",
    "input[placeholder*='Search' i]"
  ].join(",");
  const SUGGESTION_SELECTORS = ".hfd-search-results,.hfd-search-chips,#studio-suggestions,.studio-product-results";
  const UPLOAD_INPUT_SELECTORS = [
    "#studio-source-file",
    "#project-files-input",
    "#hfd-visual-library-input",
    "#hfd-visual-camera-input",
    "#main-image-file",
    "[name='image_files']",
    "#category-image-file",
    "[data-cv-image-file]",
    "[data-cv-images-files]",
    "#import-products-file",
    "#hero-banner-desktop-file",
    "#hero-banner-mobile-file",
    "#music-files"
  ].join(",");
  const STATUS_SELECTORS = [
    "#studio-status",
    "#projects-status",
    "#studio-job-message",
    "#studio-job-stage",
    ".hfd-visual-search-status",
    "#music-admin-status",
    "#status-banner"
  ].join(",");
  const IMAGE_SELECTORS = ".product-card img,.studio-upload-preview img,#project-plan-image,#studio-source-image";

  function ensureStyles() {
    if (doc.getElementById("hfd-motion-styles")) return;
    const link = doc.createElement("link");
    link.id = "hfd-motion-styles";
    link.rel = "stylesheet";
    link.href = "assets/css/hfd-motion.css";
    doc.head.appendChild(link);
  }

  function isControl(element) {
    if (!element) return false;
    if (["INPUT", "TEXTAREA", "SELECT", "BUTTON", "OPTION"].includes(element.tagName)) return true;
    return Boolean(element.isContentEditable || element.closest?.("input,textarea,select,button,[contenteditable='true']"));
  }

  function textDirection(element) {
    const explicit = element.closest?.("[dir]")?.getAttribute("dir");
    if (explicit === "ltr" || explicit === "rtl") return explicit;
    const lang = String(element.closest?.("[lang]")?.getAttribute("lang") || doc.documentElement.lang || "").toLowerCase();
    return /^(ar|fa|he|ur|ps|sd|yi)\b/.test(lang) ? "rtl" : "ltr";
  }

  function graphemeCount(text) {
    if (window.Intl && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)).length;
    }
    return Array.from(text).length;
  }

  function stopTypeTimer(element) {
    const timer = typeTimers.get(element);
    if (timer) clearTimeout(timer);
    typeTimers.delete(element);
  }

  function skipType(element) {
    if (!element?.classList?.contains("hfd-type-reveal")) return;
    element.classList.add("hfd-type-skip");
    stopTypeTimer(element);
  }

  function decorateTypeTarget(element) {
    if (!element || element.nodeType !== 1 || isControl(element)) return;
    if (element.closest?.(".hfd-page-loader,[data-hfd-no-type],[hidden]")) return;
    if (String(element.getAttribute("aria-hidden")) === "true") return;
    const text = String(element.textContent || "").trim();
    if (text.length < 8) return;
    const direction = textDirection(element);
    const signature = `${direction}:${text}`;
    if (typeSignatures.get(element) === signature) return;
    stopTypeTimer(element);
    typeSignatures.set(element, signature);
    element.classList.remove("hfd-type-reveal", "hfd-type-skip", "hfd-type-done");
    if (reduceQuery.matches) {
      element.classList.add("hfd-type-done");
      return;
    }
    const count = graphemeCount(text);
    if (count > 320) {
      element.classList.add("hfd-type-done");
      return;
    }
    const duration = Math.min(2400, Math.max(420, count * 22));
    element.style.setProperty("--hfd-chars", String(count));
    element.style.setProperty("--hfd-type-duration", `${duration}ms`);
    element.dataset.hfdTextDir = direction;
    element.classList.add("hfd-type-reveal");
    const timer = setTimeout(() => {
      element.classList.add("hfd-type-done");
      typeTimers.delete(element);
    }, duration + 80);
    typeTimers.set(element, timer);
  }

  function scanTypeTargets(root) {
    if (!root) return;
    const targets = [];
    if (root.nodeType === 1 && root.matches?.(TYPE_SELECTORS)) targets.push(root);
    if (typeof root.querySelectorAll === "function") {
      targets.push(...Array.from(root.querySelectorAll(TYPE_SELECTORS)));
    }
    targets.forEach(decorateTypeTarget);
  }

  let overlayObserver = null;

  function watchOverlay(overlay) {
    if (!overlay) return;
    overlay.dataset.hfdMotionOverlayBound = "1";
  }

  function bindSearchInput(input) {
    if (!input || input.dataset.hfdMotionBound === "1") return;
    input.dataset.hfdMotionBound = "1";
    input.classList.add("hfd-motion-search");
    let timer = null;
    input.addEventListener("input", () => {
      input.classList.add("is-typing");
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => input.classList.remove("is-typing"), 380);
      syncSuggestionState();
    });
    input.addEventListener("focus", () => input.classList.add("is-focused"));
    input.addEventListener("blur", () => input.classList.remove("is-focused"));
  }

  function syncSuggestionState() {
    watchOverlay(doc.querySelector(".hfd-search-overlay"));
    doc.querySelectorAll(SEARCH_INPUT_SELECTORS).forEach(bindSearchInput);
    doc.querySelectorAll(SUGGESTION_SELECTORS).forEach(list => {
      const hasItems = list.children.length > 0;
      list.classList.toggle("is-empty", !hasItems);
      list.classList.toggle("is-open", hasItems);
      Array.from(list.children).forEach((child, index) => {
        if (child?.style) child.style.setProperty("--hfd-index", String(index));
      });
    });
  }

  function uploadTargetFor(input) {
    if (input.id === "studio-source-file") return doc.querySelector("#studio-source-zone") || input.closest(".studio-upload");
    if (input.id === "project-files-input") return input.closest("label") || doc.querySelector("#project-files-form");
    if (input.id === "hfd-visual-library-input" || input.id === "hfd-visual-camera-input") {
      return doc.querySelector(".hfd-visual-preview") || doc.querySelector(".hfd-visual-search-menu") || input.closest("form");
    }
    if (input.id === "music-files") return doc.querySelector("#music-selected-files")?.closest("section") || input.closest("form");
    if (input.id === "import-products-file") return doc.querySelector("#import-progress-wrap") || input.closest("form");
    return input.closest("form,.admin-card,.admin-section,section") || input.parentElement;
  }

  function setUploadState(target, state) {
    if (!target) return;
    target.dataset.hfdUploadState = state;
  }

  function showSelectedFiles(input, target) {
    if (!target || input.id === "studio-source-file" || input.id === "music-files") return;
    const host = input.closest("label") || target;
    if (!host) return;
    let output = host.querySelector(":scope > .hfd-upload-selection");
    if (!output) {
      output = doc.createElement("span");
      output.className = "hfd-upload-selection";
      output.setAttribute("role", "status");
      output.setAttribute("aria-live", "polite");
      host.appendChild(output);
    }
    const files = Array.from(input.files || []);
    output.textContent = files.length
      ? files.map(file => `${file.name} · ${(file.size / (1024 * 1024)).toFixed(2)} MB`).join(", ")
      : "";
    output.hidden = files.length === 0;
  }

  function bindUploadInput(input) {
    const target = uploadTargetFor(input);
    if (!target || target.dataset.hfdMotionUploadBound === "1") return;
    target.dataset.hfdMotionUploadBound = "1";
    setUploadState(target, "idle");
    input.addEventListener("change", () => {
      target.dataset.hfdUploadActive = "0";
      setUploadState(target, input.files?.length ? "selected" : "idle");
      showSelectedFiles(input, target);
    });
    target.addEventListener("dragenter", event => {
      if (!Array.from(event.dataTransfer?.types || []).includes("Files") && !event.dataTransfer?.files?.length) return;
      if (event.relatedTarget && target.contains(event.relatedTarget)) return;
      setUploadState(target, "dragover");
    });
    target.addEventListener("dragover", event => {
      if (Array.from(event.dataTransfer?.types || []).includes("Files")) setUploadState(target, "dragover");
    });
    target.addEventListener("dragleave", event => {
      if (event.relatedTarget && target.contains(event.relatedTarget)) return;
      setUploadState(target, input.files?.length ? "selected" : "idle");
    });
    target.addEventListener("drop", () => {
      setUploadState(target, input.files?.length ? "selected" : "idle");
    });
    const form = input.closest("form");
    form?.addEventListener("reset", () => {
      target.dataset.hfdUploadActive = "0";
      setUploadState(target, "idle");
      showSelectedFiles(input, target);
    });
    showSelectedFiles(input, target);
  }

  function statusToUploadState(text) {
    const value = String(text || "").toLowerCase();
    if (/error|failed|invalid|too large|not allowed|unsupported|فشل|خطأ|غير صالح|أكبر|غير مدعوم/.test(value)) return "error";
    if (/upload|uploading|رفع|جارٍ رفع/.test(value)) return "uploading";
    if (/process|analy|processing|معالجة|تحليل|جارٍ المعالجة/.test(value)) return "processing";
    if (/success|complete|ready|saved|تم|اكتمل|جاهز|تم حفظ/.test(value)) return "success";
    return "";
  }

  function uploadTargetForStatus(node) {
    const selectorById = {
      "projects-status": "#project-files-input",
      "studio-status": "#studio-source-file",
      "studio-job-message": "#studio-source-file",
      "studio-job-stage": "#studio-source-file",
      "music-admin-status": "#music-files"
    };
    const input = selectorById[node.id] ? doc.querySelector(selectorById[node.id]) : null;
    if (input) return uploadTargetFor(input);
    if (node.matches(".hfd-visual-search-status")) return doc.querySelector(".hfd-visual-preview");
    return null;
  }

  function bindStatusNode(node) {
    if (!node || node.dataset.hfdMotionStatusBound === "1" || !window.MutationObserver) return;
    node.dataset.hfdMotionStatusBound = "1";
    const apply = () => {
      const state = statusToUploadState(node.textContent);
      if (!state) return;
      const target = uploadTargetForStatus(node);
      if (!target) return;
      if (state === "uploading" || state === "processing") target.dataset.hfdUploadActive = "1";
      if (target.dataset.hfdUploadActive !== "1") return;
      setUploadState(target, state);
      if (state === "success" || state === "error") target.dataset.hfdUploadActive = "0";
    };
    new MutationObserver(apply).observe(node, { childList: true, subtree: true, characterData: true });
    apply();
  }

  function scanUploads() {
    doc.querySelectorAll(UPLOAD_INPUT_SELECTORS).forEach(bindUploadInput);
    doc.querySelectorAll(STATUS_SELECTORS).forEach(bindStatusNode);
  }

  function bindImage(image) {
    if (!image || image.dataset.hfdMotionImageBound === "1") return;
    image.dataset.hfdMotionImageBound = "1";
    const update = () => {
      const parent = image.parentElement;
      if (!parent) return;
      const loaded = image.complete && image.naturalWidth > 0;
      const failed = image.complete && image.naturalWidth === 0;
      parent.classList.toggle("hfd-image-skeleton", !loaded && !failed && !image.hidden);
    };
    image.addEventListener("load", update);
    image.addEventListener("error", update);
    update();
  }

  function scanImages() {
    doc.querySelectorAll(IMAGE_SELECTORS).forEach(bindImage);
  }

  function resolveContainer(target) {
    if (typeof target === "string") return doc.querySelector(target);
    return target || null;
  }

  function clearSkeleton(target) {
    const container = resolveContainer(target);
    if (!container) return;
    Array.from(container.children || []).forEach(child => {
      if (!child.classList?.contains("hfd-skeleton-overlay")) return;
      const timer = skeletonTimers.get(child);
      if (timer) clearTimeout(timer);
      skeletonTimers.delete(child);
      child.remove();
    });
    if (container.dataset.hfdSkeletonMin === "1") {
      container.style.minHeight = "";
      delete container.dataset.hfdSkeletonMin;
    }
    if (skeletonPositions.has(container)) {
      container.style.position = skeletonPositions.get(container);
      skeletonPositions.delete(container);
    }
    container.removeAttribute("aria-busy");
  }

  function showSkeleton(target, options = {}) {
    const container = resolveContainer(target);
    if (!container || container.hidden) return () => {};
    clearSkeleton(container);
    const count = Math.max(1, Math.min(Number(options.count) || 4, 12));
    const height = Math.max(
      Number(options.minHeight) || 0,
      Math.round(container.getBoundingClientRect().height),
      Number(options.cardHeight) || 210
    );
    const computedPosition = window.getComputedStyle?.(container).position;
    if (computedPosition === "static") {
      skeletonPositions.set(container, container.style.position);
      container.style.position = "relative";
    }
    const overlay = doc.createElement("div");
    overlay.className = "hfd-skeleton-overlay";
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.setProperty("--hfd-skeleton-height", `${Number(options.cardHeight) || 210}px`);
    overlay.innerHTML = Array.from({ length: count }, (_, index) => `
      <div class="hfd-skeleton-card" style="--hfd-index:${index}">
        <span class="hfd-skeleton-line is-title"></span>
        <span class="hfd-skeleton-line is-meta"></span>
      </div>`).join("");
    container.style.minHeight = `${height}px`;
    container.dataset.hfdSkeletonMin = "1";
    container.appendChild(overlay);
    container.setAttribute("aria-busy", "true");
    const timer = setTimeout(() => clearSkeleton(container), Math.max(1000, Number(options.timeout) || 6000));
    skeletonTimers.set(overlay, timer);
    return () => clearSkeleton(container);
  }

  function schedule(scan) {
    if (window.requestAnimationFrame) window.requestAnimationFrame(scan);
    else setTimeout(scan, 0);
  }

  function scanAll() {
    if (reduceQuery.matches) {
      doc.querySelectorAll(".hfd-type-reveal").forEach(element => {
        element.classList.add("hfd-type-done");
        stopTypeTimer(element);
      });
    }
    scanTypeTargets(doc);
    syncSuggestionState();
    scanUploads();
    scanImages();
  }

  const api = {
    writeText(element, text, options = {}) {
      const target = resolveContainer(element);
      if (!target || isControl(target)) return;
      const value = String(text ?? "");
      const direction = options.direction || textDirection(target);
      const signature = `${direction}:${value}`;
      if (typeSignatures.get(target) === signature) return;
      target.textContent = value;
      typeSignatures.delete(target);
      decorateTypeTarget(target);
    },
    cancelText(element) {
      const target = resolveContainer(element);
      if (!target) return;
      skipType(target);
      typeSignatures.delete(target);
    },
    skeleton: showSkeleton,
    clearSkeleton,
    refresh() {
      schedule(scanAll);
    }
  };

  window.HFD_MOTION = api;
  ensureStyles();

  doc.addEventListener("pointerdown", event => {
    const target = event.target?.closest?.(".hfd-type-reveal");
    if (target) skipType(target);
  }, true);
  doc.addEventListener("keydown", event => {
    if (!["Enter", " ", "Escape"].includes(event.key)) return;
    const target = event.target?.closest?.(".hfd-type-reveal");
    if (target) skipType(target);
  }, true);
  doc.addEventListener("click", event => {
    const item = event.target?.closest?.(".hfd-search-result,[data-search-chip],.studio-suggestions > button,.studio-product-hit");
    if (!item) return;
    item.classList.add("is-selected");
    setTimeout(() => item.classList.remove("is-selected"), 520);
  });

  if (window.MutationObserver) {
    let pending = false;
    new MutationObserver(mutations => {
      if (pending) return;
      const relevant = mutations.some(mutation =>
        Array.from(mutation.addedNodes || []).some(node => node.nodeType === 1)
        || Boolean(mutation.target?.parentElement?.closest?.(TYPE_SELECTORS))
        || Boolean(mutation.target?.closest?.(TYPE_SELECTORS))
        || Boolean(mutation.target?.matches?.(IMAGE_SELECTORS))
      );
      if (!relevant) return;
      pending = true;
      schedule(() => {
        pending = false;
        scanAll();
      });
    }).observe(doc.documentElement || doc, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"]
    });
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", () => schedule(scanAll), { once: true });
  else schedule(scanAll);
  window.addEventListener("load", () => schedule(scanAll), { once: true });
})();
