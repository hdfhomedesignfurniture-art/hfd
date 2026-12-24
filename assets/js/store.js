/* HFD storefront interactions.
   Page structure and copy live in the HTML files. This file only handles behaviour. */
(() => {
  "use strict";

  // Set endpoint to your own secure AI backend URL when ready. Never expose a private AI API key in browser code.
  window.HFD_CHAT_CONFIG = window.HFD_CHAT_CONFIG || { endpoint: "/api/chat" };

  let products = window.HFD_PRODUCTS || [];
  const money = value => "EGP " + Number(value || 0).toLocaleString("en-US");
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
  // A size can be a bare number or free text ("King Size", "180 x 90 cm").
  // Only append the default unit to numeric measurements.
  const sizeLabel = (value, unit) => {
    const text = String(value ?? "").trim();
    if (!text) return "";
    return /[a-z]/i.test(text) ? text : `${text} ${String(unit || "CM").trim()}`;
  };
  const measurement = value => {
    const number = Number(value);
    return Number.isFinite(number) ? String(Number(number.toFixed(2))) : "";
  };
  const sizeDimensionsText = choice => {
    if (!choice) return "";
    const parts = [];
    if (Number.isFinite(choice.width)) parts.push("W " + measurement(choice.width));
    if (Number.isFinite(choice.depth)) parts.push("D " + measurement(choice.depth));
    if (Number.isFinite(choice.height)) parts.push("H " + measurement(choice.height));
    return parts.length ? parts.join(" × ") + " cm" : "";
  };
  // Returns every configured size. `available` is kept so callers can decide
  // whether to render a disabled row or hide it entirely.
  function productSizeChoices(product) {
    const structured = Array.isArray(product?.sizeVariants) && product.sizeVariants.length
      ? product.sizeVariants
      : (Array.isArray(product?.attributes?.size_variants) ? product.attributes.size_variants : []);
    const isStructured = structured.length > 0;
    const normalize = (entry, index) => {
      const label = String(entry?.label ?? entry?.name ?? entry ?? "").trim();
      if (!label) return null;
      const dimension = value => {
        if (value === undefined || value === null || value === "") return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
      };
      const price = Number(entry?.price ?? product?.price ?? 0);
      return {
        id: String(entry?.id || ("size-" + (index + 1))),
        label,
        // Legacy free-text sizes are numbers without a unit; show "CM" while
        // keeping the stored label untouched for backward compatibility.
        display: isStructured ? label : (sizeLabel(label, product?.sizeUnit) || label),
        legacy: !isStructured,
        width: dimension(entry?.width_cm ?? entry?.width),
        depth: dimension(entry?.depth_cm ?? entry?.depth),
        height: dimension(entry?.height_cm ?? entry?.height),
        price: Number.isFinite(price) && price >= 0 ? price : Number(product?.price || 0),
        available: entry?.available !== false
      };
    };
    if (isStructured) return structured.map(normalize).filter(Boolean);
    return (Array.isArray(product?.sizes) ? product.sizes : []).map(normalize).filter(Boolean);
  }
  function unitPriceFor(item, product) {
    const choices = productSizeChoices(product);
    const matched = (item?.sizeVariantId && choices.find(choice => choice.id === item.sizeVariantId))
      || (item?.size && choices.find(choice => choice.label === item.size))
      || null;
    if (matched) return matched.price;
    const stored = Number(item?.price);
    if (Number.isFinite(stored) && stored >= 0) return stored;
    return Number(product?.price || 0);
  }
  function cartSizeDisplay(item, product) {
    const match = productSizeChoices(product).find(choice =>
      (item?.sizeVariantId && choice.id === item.sizeVariantId) || (!item?.sizeVariantId && item?.size && choice.label === item.size));
    const label = String(item?.size || match?.label || "").trim();
    const display = String(match?.display || (match?.legacy === false ? label : "")).trim() || label;
    const dimensions = String(item?.sizeDimensions || "").trim() || sizeDimensionsText(match);
    if (dimensions) return [display, dimensions].filter(Boolean).join(" · ");
    if (match) return display;
    return label ? sizeLabel(label, product?.sizeUnit) : "";
  }
  const productById = id => products.find(product => product.id === id);
  const readCart = () => {
    try {
      const saved = JSON.parse(localStorage.getItem("hfd-cart") || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  };
  const writeCart = cart => {
    localStorage.setItem("hfd-cart", JSON.stringify(cart));
    updateCartCount();
    window.dispatchEvent(new Event("hfd:cart-changed"));
  };
  const cartSubtotal = cart => cart.reduce((sum, item) => {
    const product = productById(item.id);
    return sum + (product ? unitPriceFor(item, product) * clampQuantity(item.qty, product) : 0);
  }, 0);
  const stockLimit = product => {
    if (!product || product.stock === null || product.stock === undefined || product.stock === "") return 99;
    const stock = Math.trunc(Number(product.stock));
    if (!Number.isFinite(stock) || stock < 0) return 99;
    return Math.min(99, stock);
  };
  const clampQuantity = (value, product) => {
    const max = Math.max(1, stockLimit(product));
    const parsed = Math.trunc(Number(value));
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(max, Math.max(1, parsed));
  };

  window.toast = function toast(message, type = "info", options = {}) {
    const region = document.querySelector(".toast-region") || (() => {
      const el = document.createElement("div");
      el.className = "toast-region";
      el.setAttribute("aria-live", "polite");
      el.setAttribute("aria-atomic", "false");
      document.body.appendChild(el);
      return el;
    })();
    const kinds = {
      success: { icon: "✓", label: "Success" },
      error: { icon: "!", label: "Error" },
      warning: { icon: "!", label: "Warning" },
      info: { icon: "i", label: "Notice" }
    };
    const kind = kinds[type] ? type : "info";
    const meta = kinds[kind];
    const node = document.createElement("div");
    node.className = `toast toast--${kind}`;
    node.setAttribute("role", kind === "error" ? "alert" : "status");
    node.innerHTML = `<span class="toast__icon" aria-hidden="true">${meta.icon}</span><div class="toast__body"><strong class="toast__title">${meta.label}</strong><div class="toast__message"></div></div><button type="button" class="toast__close" aria-label="Dismiss notification">×</button>`;
    node.querySelector(".toast__message").textContent = String(message || "");
    const defaults = { success: 4200, error: 6200, warning: 5000, info: 4000 };
    const duration = Number(options.duration ?? defaults[kind]);
    let timer = 0;
    let remaining = duration;
    let startedAt = 0;
    const close = () => {
      window.clearTimeout(timer);
      node.classList.remove("show");
      window.setTimeout(() => node.remove(), 240);
    };
    const start = () => {
      if (remaining <= 0) return;
      startedAt = Date.now();
      timer = window.setTimeout(close, remaining);
    };
    node.querySelector(".toast__close").addEventListener("click", close);
    // Let people read longer messages without the toast disappearing.
    node.addEventListener("mouseenter", () => {
      window.clearTimeout(timer);
      remaining -= Date.now() - startedAt;
    });
    node.addEventListener("mouseleave", start);
    region.appendChild(node);
    requestAnimationFrame(() => node.classList.add("show"));
    start();
    // Keep the number of visible notifications readable on small screens.
    const visible = Array.from(region.querySelectorAll(".toast"));
    if (visible.length > 4) visible.slice(0, visible.length - 4).forEach(el => el.remove());
    // Legacy single-toast nodes: keep hidden to avoid duplicate UI.
    document.querySelectorAll("body > .toast:not(.toast--success):not(.toast--error):not(.toast--warning):not(.toast--info)").forEach(el => { el.classList.remove("show"); el.textContent = ""; });
  };
  const toast = window.toast;

  function updateCartCount() {
    const count = readCart().reduce((sum, item) => {
      const product = productById(item.id);
      return sum + (product ? clampQuantity(item.qty, product) : 0);
    }, 0);
    document.querySelectorAll("[data-cart-count]").forEach(element => {
      element.textContent = count;
    });
  }

  const readWishlist = () => {
    try { const value = JSON.parse(localStorage.getItem("hfd-wishlist") || "[]"); return Array.isArray(value) ? value : []; }
    catch { return []; }
  };
  function updateWishlistCount() { document.querySelectorAll("[data-wishlist-count]").forEach(node => node.textContent = readWishlist().length); }
  function toggleWishlist(id) {
    const list = readWishlist();
    const next = list.includes(id) ? list.filter(item => item !== id) : [...list, id];
    localStorage.setItem("hfd-wishlist", JSON.stringify(next)); updateWishlistCount(); window.dispatchEvent(new Event("hfd:wishlist-changed"));
    document.querySelectorAll(`[data-wishlist-toggle="${CSS.escape(id)}"]`).forEach(button => {
      const saved = next.includes(id); button.classList.toggle("active", saved);
      button.textContent = saved ? "♥" : "♡"; button.setAttribute("aria-pressed", String(saved));
      button.setAttribute("aria-label", `${saved ? "Remove from" : "Add to"} wishlist`);
    });
  }
  function setupWishlist() {
    document.addEventListener("click", event => {
      const button = event.target.closest("[data-wishlist-toggle]");
      if (!button) return; event.preventDefault(); event.stopPropagation(); toggleWishlist(button.dataset.wishlistToggle);
    });
    const grid = document.querySelector("[data-wishlist-grid]");
    if (grid) {
      const items = readWishlist().map(productById).filter(Boolean); grid.innerHTML = items.map(productCard).join("");
      const empty = document.querySelector("[data-empty-wishlist]"); if (empty) empty.hidden = items.length > 0;
    }
    updateWishlistCount();
  }
  function updateAccountLink() {
    let user = null; try { user = JSON.parse(localStorage.getItem("hfd-current-user") || "null"); } catch {}
    document.querySelectorAll("[data-account-link]").forEach(link => {
      link.href = user ? "account.html" : "login.html";
      link.setAttribute("aria-label", user ? "My account" : "Login");
    });
  }
  function setupChatbot() {
    const launcher = document.querySelector("#hfd-chat-launcher");
    const panel = document.querySelector("#hfd-chat-panel");
    const close = document.querySelector("#hfd-chat-close");
    const form = document.querySelector("#hfd-chat-form");
    const input = document.querySelector("#hfd-chat-input");
    const messages = document.querySelector("#hfd-chat-messages");
    if (!launcher || !panel || !form || !input || !messages || form.dataset.chatReady === "true") return;
    form.dataset.chatReady = "true";
    const history = [];
    input.maxLength = 2000;
    input.placeholder = "Ask HFD AI anything…";

    const show = open => {
      panel.hidden = !open;
      launcher.setAttribute("aria-expanded", String(open));
      if (open) input.focus();
    };
    launcher.addEventListener("click", () => show(panel.hidden));
    if (close) close.addEventListener("click", () => show(false));
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !panel.hidden) show(false);
    });

    const addMessage = (text, className = "") => {
      const line = document.createElement("p");
      line.className = `hfd-chat-message ${className}`.trim();
      line.textContent = text;
      messages.appendChild(line);
      messages.scrollTop = messages.scrollHeight;
      return line;
    };
    const money = value => new Intl.NumberFormat("en-EG", {
      maximumFractionDigits: 0
    }).format(Number(value || 0)) + " EGP";

    function localReply(rawMessage) {
      const message = rawMessage.toLowerCase();
      const catalogue = Array.isArray(window.HFD_PRODUCTS) ? window.HFD_PRODUCTS : [];
      const cart = (() => { try { return JSON.parse(localStorage.getItem("hfd-cart") || "[]"); } catch { return []; } })();

      if (/\b(hello|hi|hey|good morning|good evening|مرحبا|اهلا|أهلا|السلام عليكم)\b/i.test(message)) {
        return "Hello! Welcome to HFD. I can help you find furniture, explore product prices, and answer questions about shopping. What are you looking for today?";
      }
      if (/\b(thank|thanks|شكرا|شكرًا)\b/i.test(message)) {
        return "You're very welcome! Is there anything else I can help you find?";
      }
      if (/\b(cart|basket|bag|سلة|العربة)\b/i.test(message)) {
        if (!cart.length) return "Your shopping bag looks empty at the moment. You can browse our collections and add your favourite pieces to the bag.";
        return `You currently have ${cart.reduce((sum, item) => sum + Number(item.qty || item.quantity || 1), 0)} item(s) in your bag. Open the cart page to review your items and checkout.`;
      }
      if (/\b(wishlist|wish list|favourites|favorite|المفضلة)\b/i.test(message)) {
        return "You can save products using the heart icon on each product. Open the Wishlist page to see your saved pieces.";
      }
      if (/\b(delivery|shipping|توصيل|الشحن)\b/i.test(message)) {
        return "For delivery areas, fees, and estimated timing, please contact the HFD team through the Contact page or the WhatsApp link on the website so they can confirm the details for your order.";
      }
      if (/\b(return|refund|exchange|استرجاع|استبدال)\b/i.test(message)) {
        return "For returns or exchanges, please contact the HFD team through the Contact page with your order details so they can guide you through the current policy.";
      }
      if (/\b(payment|pay|cash|visa|installment|الدفع|تقسيط)\b/i.test(message)) {
        return "For the payment methods currently available for your order, please check the checkout page or contact the HFD team. I don't want to give you outdated payment information.";
      }
      if (/\b(contact|phone|email|whatsapp|تواصل|رقم)\b/i.test(message)) {
        return "You can reach the HFD team from the Contact page or use the WhatsApp and social links shown on the website.";
      }
      if (/\b(room design|design my room|redesign|تصميم غرف|صمم غرفتي)\b/i.test(message)) {
        return "You can use the HFD AI Room Designer to upload a room photo, choose a style and palette, and generate a redesign. Open the AI Room Designer from the main menu.";
      }
      if (/\b(visual search|search by image|photo search|بحث بالصورة)\b/i.test(message)) {
        return "Use the camera icon in the website search dialog to upload or take a photo. HFD Visual Search can then look for matching products in the catalogue when its provider is configured.";
      }
      if (/\b(product|products|collection|catalog|catalogue|shop|browse|منتجات|اثاث|أثاث)\b/i.test(message) && !message.match(/\b(sofa|bed|chair|table|lamp|mirror|desk|مرا|سرير|كرسي|كنبة|كنبه)\b/i)) {
        return "You can explore our furniture collections from the Shop menu. Tell me what you need—such as a sofa, bed, dining table, chair, lighting, or storage—and I'll help you find matching pieces.";
      }

      const terms = message.split(/[^a-z0-9\u0600-\u06ff]+/i).filter(word => word.length > 2);
      const matches = catalogue.filter(product => {
        const haystack = `${product.name || ""} ${product.categoryName || ""} ${product.category || ""} ${product.subcategory || ""} ${product.desc || ""}`.toLowerCase();
        return terms.some(term => haystack.includes(term));
      }).slice(0, 4);

      if (matches.length) {
        const results = matches.map(product => `${product.name} — ${money(product.price)}`).join("\n");
        return `Here are some HFD pieces that may match your request:\n${results}\n\nYou can open the Shop section to explore these pieces. Would you like help with a particular style or category?`;
      }
      if (/\b(price|cost|how much|budget|سعر|بكام|بكم)\b/i.test(message)) {
        return "Tell me the product or category you're interested in, and I'll look for matching items and their listed prices.";
      }
      return "I can help you explore HFD furniture, product prices, room-design tools and visual search. Try asking for a sofa, bed, chair, dining table, or a product price. For order-specific help, please contact the HFD team through the Contact page.";
    }

    form.addEventListener("submit", async event => {
      event.preventDefault();
      const message = input.value.trim();
      if (!message) return;
      addMessage(message, "user");
      history.push({ role: "user", content: message });
      input.value = "";
      input.disabled = true;
      const sendButton = form.querySelector('button[type="submit"]');
      if (sendButton) sendButton.disabled = true;
      const reply = addMessage("HFD AI is thinking…", "is-typing");

      const endpoint = (window.HFD_CHAT_CONFIG && window.HFD_CHAT_CONFIG.endpoint) || "/api/chat";
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify({ messages: history.slice(-12) })
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 503 && /OPENAI_API_KEY|not configured/i.test(data.error || "")) {
          reply.textContent = localReply(message) + "\n\n(HFD AI mode is not configured yet. The basic HFD assistant is active.)";
        } else if (!response.ok) {
          throw new Error(data.error || `Assistant request failed (${response.status}).`);
        } else {
          reply.textContent = data.reply || data.answer || "I couldn't prepare a reply. Please try again.";
        }
        reply.classList.remove("is-typing");
        history.push({ role: "assistant", content: reply.textContent });
        if (history.length > 12) history.splice(0, history.length - 12);
      } catch (error) {
        reply.classList.remove("is-typing");
        reply.textContent = error.message || "I'm having trouble connecting right now. Please try again, or contact the HFD team through the Contact page.";
        // Do not retain a failed assistant response in the conversation context.
        history.pop();
      } finally {
        input.disabled = false;
        if (sendButton) sendButton.disabled = false;
        input.focus();
        messages.scrollTop = messages.scrollHeight;
      }
    });
  }

    function setupNavigation() {
    const toggle = document.querySelector(".menu-toggle");
    const menu = document.querySelector(".mobile-nav");
    if (!toggle || !menu) return;
    toggle.addEventListener("click", () => {
      const isOpen = menu.classList.toggle("open");
      toggle.setAttribute("aria-expanded", String(isOpen));
    });
  }

  function setupSorting() {
    const select = document.querySelector("#sort-products");
    const grid = document.querySelector("#category-products");
    if (!select || !grid) return;
    select.addEventListener("change", () => {
      const cards = [...grid.children];
      if (select.value === "low" || select.value === "high") {
        const direction = select.value === "low" ? 1 : -1;
        cards.sort((a, b) => {
          const price = card => Number(card.dataset.price || 0);
          return (price(a) - price(b)) * direction;
        });
      }
      cards.forEach(card => grid.appendChild(card));
    });
  }


  async function setupTopSelling() {
    const grid = document.querySelector("#top-selling-products");
    if (!grid) return;
    if (!products.length && !window.HFD_PRODUCTS_LOADED) return;
    window.HFD_MOTION?.skeleton?.(grid, { count: 4, minHeight: 420, cardHeight: 220, timeout: 8000 });
    const note = document.querySelector("[data-top-selling-note]");
    let items = [];
    try {
      try {
        const response = await fetch("/api/top-selling?limit=8", { headers: { Accept: "application/json" } });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.hasSales && Array.isArray(data.items)) {
          items = data.items.map(entry => productById(entry.productId || entry.product_id)).filter(Boolean);
          if (items.length && note) note.textContent = "Our most requested pieces, based on real customer orders.";
        }
      } catch (error) {
        console.warn("Top selling data unavailable:", error.message);
      }
      if (!items.length) {
        items = [...products].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 8);
        if (note) note.textContent = "Newest pieces from the HFD collection while we gather sales data.";
      }
      grid.innerHTML = items.length ? items.map(productCard).join("") : '<p class="empty-state">Products will appear here as soon as the catalogue is available.</p>';
    } finally {
      window.HFD_MOTION?.clearSkeleton?.(grid);
    }
  }

  function renderHomeCategories() {
    const grid = document.querySelector("#home-category-grid");
    if (!grid) return;
    // The shared catalogue keeps the storefront on the exact seven categories
    // even before the central database tables have been migrated.
    const canonicalCatalogue = window.HFD_CATEGORY_CATALOGUE || null;
    const canonical = canonicalCatalogue
      ? canonicalCatalogue.CATEGORY_TREE.map(category => category.slug)
      : ["seating", "bedrooms", "tv-units", "mirrors", "tables", "side-boards", "decoration"];
    const images = {};
    (canonicalCatalogue?.CATEGORY_TREE || []).forEach(category => { images[category.slug] = category.image_url; });
    const fallbackImages = {
      seating: "images/categories/living-room.jpg", bedrooms: "images/categories/bedroom.jpg",
      "tv-units": "images/categories/tv-units.jpg", mirrors: "images/categories/mirrors.jpg",
      tables: "images/categories/dining-room.jpg", "side-boards": "images/categories/accessories.jpg",
      decoration: "images/categories/lighting.jpg"
    };
    Object.assign(images, fallbackImages, images);
    const usingCentral = Array.isArray(window.HFD_CATEGORY_TABLE) && window.HFD_CATEGORY_TABLE.length > 0;
    let categories = (window.HFD_CATEGORIES || [])
      .filter(c => c && c.is_active !== false)
      .map(c => ({ ...c, slug: String(c.slug || "").toLowerCase() }))
      .filter(c => c.slug);
    if (!categories.length && canonicalCatalogue) {
      categories = canonicalCatalogue.categories();
    }
    if (!usingCentral) categories = categories.filter(c => canonical.includes(c.slug));
    categories.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0)
      || String(a.name || "").localeCompare(String(b.name || "")));
    // Before the hierarchy migration has run, keep the canonical static HTML
    // rather than replacing it with a legacy room taxonomy.
    if (!categories.length) return;
    grid.innerHTML = categories.map(category => {
      const slug = category.slug;
      const href = `shop.html?category=${encodeURIComponent(slug)}`;
      const image = category.image_url || images[slug] || "images/categories/living-room.jpg";
      const label = String(category.name || slug).trim();
      return `<a class="category-card" href="${escapeHTML(href)}"><img src="${escapeHTML(image)}" alt="${escapeHTML(label)}" loading="lazy" onerror="this.onerror=null;this.src='${escapeHTML(images[slug] || "images/categories/living-room.jpg")}'"><span><span>${escapeHTML(label)}</span><span class="category-label-arrow" aria-hidden="true">↗</span></span></a>`;
    }).join("");
  }

  function setupCollectionRendering() {
    const grid = document.querySelector("#category-products");
    if (!grid) return;
    const file = (window.location.pathname.split("/").pop() || "index.html").toLowerCase();
    const isShop = file === "shop.html";
    const collectionPages = {
      "poufs.html": ["seating", "poufs"],
      "sofa.html": ["seating", "sofa"],
      "arm-chair.html": ["seating", "arm-chair"],
      "dining-chair.html": ["seating", "dining-chair"],
      "ottomans.html": ["seating", "ottomans"],
      "bench.html": ["seating", "bench"],
      "bed.html": ["bedrooms", "beds"],
      "nightstand.html": ["bedrooms", "nightstands"],
      "console.html": ["tables", "console"],
      "side-table.html": ["tables", "side-table"],
      "coffee-table.html": ["tables", "coffee-table"],
      "dining-table.html": ["tables", "dining-table"],
      "table-lamp.html": ["decoration", "table-lamp"],
      "vases-pots.html": ["decoration", "vases-pots"],
      "bedroom.html": ["bedrooms", ""],
      "seating.html": ["seating", ""],
      "table.html": ["tables", ""],
      "tv-units.html": ["tv-units", ""],
      "mirrors.html": ["mirrors", ""],
      "side-boards.html": ["side-boards", ""],
      "decoration.html": ["decoration", ""],
      "living-room.html": ["seating", ""],
      "dining-room.html": ["tables", ""],
      "outdoor.html": ["seating", ""],
      "lighting.html": ["decoration", ""],
      "accessories.html": ["decoration", ""],
      "children-bedrooms.html": ["bedrooms", ""]
    };
    const dedicated = collectionPages[file];
    const category = isShop ? "" : (dedicated ? dedicated[0] : file.replace(/\.html$/, ""));
    const params = new URLSearchParams(window.location.search);
    const requested = (params.get("subcategory") || (dedicated ? dedicated[1] : "")).toLowerCase();
    const catalogue = window.HFD_CATEGORY_CATALOGUE || null;
    const productCategorySlug = item => catalogue?.resolveCategory(item.category)?.slug
      || String(item.category || "").toLowerCase();
    const productSubcategorySlug = item => catalogue?.findSubcategory(item.category, item.subcategory)?.slug
      || String(item.subcategory || "").toLowerCase();
    const aliases = {
      "poufs": ["poufs", "pouf"], "sofa": ["sofa", "sofas"],
      "arm-chair": ["arm-chair", "armchair", "chair"],
      "dining-chair": ["dining-chair"], "ottomans": ["ottomans", "ottoman"],
      "bench": ["bench", "benches"], "beds": ["beds", "bed"],
      "nightstands": ["nightstands", "nightstand", "nightside"],
      "console": ["console"], "side-table": ["side-table"],
      "coffee-table": ["coffee-table"], "dining-table": ["dining-table", "dining"],
      "table-lamp": ["table-lamp", "lamp"],
      "vases-pots": ["vases-pots", "vase", "planter"]
    };
    let visible = products.filter(item => isShop || productCategorySlug(item) === category);
    const requestedCategory = String(params.get("category") || "").toLowerCase().trim();
    if (requestedCategory) {
      visible = visible.filter(item => productCategorySlug(item) === requestedCategory
        || String(item.categoryName || "").toLowerCase() === requestedCategory);
    }
    if (requested) {
      const canonicalSubcategory = catalogue?.findSubcategory(category || requestedCategory, requested)?.slug;
      const allowed = new Set([requested, ...(aliases[requested] || []), canonicalSubcategory].filter(Boolean));
      visible = visible.filter(item => allowed.has(productSubcategorySlug(item))
        || allowed.has(String(item.subcategory || "").toLowerCase()));
    }
    const query = String(params.get("q") || "").trim().toLowerCase();
    if (query) {
      const tokens = query.split(/[^a-z0-9\u0600-\u06ff]+/i).filter(Boolean);
      visible = visible.filter(item => {
        const haystack = [item.name, item.category, item.categoryName, item.subcategory, item.subcategoryName, item.sku, item.id, item.desc]
          .filter(Boolean).join(" ").toLowerCase();
        return tokens.every(token => haystack.includes(token));
      });
    }
    grid.innerHTML = visible.map(productCard).join("");
    const count = document.querySelector(".shop-toolbar > span");
    if (count) count.textContent = `${visible.length} product${visible.length === 1 ? "" : "s"}`;
    const title = document.querySelector(".page-heading h1");
    const breadcrumb = document.querySelector(".breadcrumbs");
    if (requested) {
      const dbSub = (window.HFD_SUBCATEGORIES || []).find(sub => String(sub.slug || "").toLowerCase() === requested);
      const label = dbSub?.name || requested.split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ").replace("Vases Pots", "Vases & Pots");
      if (title) title.textContent = label;
      const parentSlug = category || requestedCategory;
      const dbParent = (window.HFD_CATEGORIES || []).find(item => String(item.slug || "").toLowerCase() === String(parentSlug || "").toLowerCase());
      const parentLabel = dbParent?.name || (parentSlug
        ? parentSlug.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase())
        : "Shop");
      const parentHref = parentSlug ? `shop.html?category=${encodeURIComponent(parentSlug)}` : "shop.html";
      if (breadcrumb) breadcrumb.innerHTML = `<a href="index.html">Home</a> / <a href="${parentHref}">${escapeHTML(parentLabel)}</a> / ${escapeHTML(label)}`;
    }
    const intro = document.querySelector(".page-heading p");
    if (intro && requested) intro.textContent = `Explore our ${requested.replace(/-/g, " ")} collection.`;
    const sort = document.querySelector("#sort-products");
    if (sort) sort.addEventListener("change", () => {
      const cards = [...grid.children];
      if (sort.value === "low" || sort.value === "high") {
        const direction = sort.value === "low" ? 1 : -1;
        cards.sort((a, b) => (Number(a.dataset.price || 0) - Number(b.dataset.price || 0)) * direction);
      }
      cards.forEach(card => grid.appendChild(card));
    });
  }

  function productBaseGallery(product) {
    const list = [product.image, ...(Array.isArray(product.images) ? product.images : [])]
      .map(value => String(value || "").trim()).filter(Boolean);
    return [...new Set(list)];
  }

  function productColorChoices(product) {
    const variants = (product.colorVariants || []).filter(variant => variant.active !== false);
    if (variants.length) {
      return variants.map(variant => ({
        name: variant.name,
        hex: variant.hex || "#cbb79a",
        image: variant.image,
        images: variant.images || [],
        sku: variant.sku || "",
        isVariant: true
      }));
    }
    return (product.colors || []).map(color => ({
      name: String(color?.name || "").trim(),
      hex: /^#[0-9a-f]{6}$/i.test(String(color?.hex || "")) ? String(color.hex) : "#cbb79a",
      image: "", images: [], sku: "", isVariant: false
    })).filter(color => color.name);
  }

  function productGalleryForColor(product, choice) {
    const own = choice
      ? [choice.image, ...(choice.images || [])].map(value => String(value || "").trim()).filter(Boolean)
      : [];
    return own.length ? [...new Set(own)] : productBaseGallery(product);
  }

  function setupProductPage() {
    const page = document.querySelector("[data-product-detail]");
    if (!page) return;

    const id = new URLSearchParams(window.location.search).get("id");
    const product = id ? productById(id) : null;
    if (!product) {
      let status = page.querySelector("[data-product-load-status]");
      if (!status) {
        status = document.createElement("p");
        status.dataset.productLoadStatus = "";
        status.className = "product-load-status";
        const info = page.querySelector(".detail-info");
        if (info) info.prepend(status);
      }
      status.textContent = !id ? "No product was selected. Please browse the collection."
        : (window.HFD_PRODUCTS_LOADED ? "Product not found. It may be inactive or no longer available." : "Loading product details…");
      page.dataset.productInitialized = "false";
      return;
    }
    page.dataset.productInitialized = "true";
    page.querySelector("[data-product-load-status]")?.remove();

    document.querySelectorAll("[data-product-name]").forEach(node => node.textContent = product.name);
    const image = page.querySelector("[data-product-image]");
    const thumbnails = page.querySelector("[data-product-thumbnails]");
    const placeholder = "images/product-placeholder.svg";
    const fallback = (product.fallbackImages || [product.fallbackImage]).filter(Boolean)[0] || placeholder;
    const renderGallery = (list, activeIndex = 0) => {
      const gallery = list.length ? list : [placeholder];
      const current = gallery[Math.min(Math.max(activeIndex, 0), gallery.length - 1)] || placeholder;
      image.src = current;
      image.alt = product.name;
      image.onerror = () => { image.onerror = null; image.src = fallback || placeholder; };
      if (!thumbnails) return;
      thumbnails.innerHTML = gallery.map((src, index) => `
        <button class="product-thumbnail ${index === Math.min(Math.max(activeIndex, 0), gallery.length - 1) ? "active" : ""}" type="button"
          data-gallery-index="${index}" aria-label="Show product image ${index + 1}">
          <img src="${escapeHTML(src || placeholder)}" alt="${escapeHTML(product.name)} — view ${index + 1}" loading="lazy">
        </button>`).join("");
      thumbnails.onclick = event => {
        const button = event.target.closest("[data-gallery-index]");
        if (!button) return;
        const index = Number(button.dataset.galleryIndex);
        image.src = gallery[index] || placeholder;
        image.onerror = () => { image.onerror = null; image.src = fallback || placeholder; };
        thumbnails.querySelectorAll(".product-thumbnail").forEach(item =>
          item.classList.toggle("active", item === button));
      };
    };
    renderGallery(productBaseGallery(product));
    page.querySelector("[data-product-category]").textContent = product.categoryName + " Collection";
    page.querySelector("[data-product-price]").textContent = money(product.price);
    page.querySelector("[data-product-description]").textContent = product.desc;
    const sizeNote = page.querySelector("[data-product-size-note]");
    if (sizeNote) {
      const measurement = String(product.sizeText || "").trim();
      if (measurement) {
        sizeNote.hidden = false;
        sizeNote.textContent = `Size / measurement: ${measurement}`;
      } else {
        sizeNote.hidden = true;
      }
    }
    page.querySelector("[data-product-category-link]").href = product.category + ".html";

    const colorChoices = productColorChoices(product);
    const selectedColorChoice = () => colorChoices.find(choice => choice.name === selectedColor) || null;
    let selectedColor = colorChoices[0]?.name || "";
    // Only sizes the admin marked as available are offered. The same list
    // feeds the selected label, price and the cart so they can never diverge.
    const sizeChoices = productSizeChoices(product).filter(choice => choice.available !== false);
    let selectedSizeChoice = sizeChoices[0] || null;
    let selectedSize = selectedSizeChoice?.label || String(product.sizes?.[0] || "");
    let quantity = 1;
    const colorLabel = document.querySelector("#selected-color");
    const selectedSizeLabel = document.querySelector("#selected-size");
    const priceNode = page.querySelector("[data-product-price]");
    const qtyInput = document.querySelector("#qty-value");
    const qtyMinus = document.querySelector("#qty-minus");
    const qtyPlus = document.querySelector("#qty-plus");
    const addButton = document.querySelector("#add-to-cart");
    const stockNote = page.querySelector("[data-product-stock]");
    const colorOptions = page.querySelector("[data-color-options]");
    const sizeOptions = page.querySelector("[data-size-options]");
    const sizeText = value => sizeLabel(value, product.sizeUnit) || "One size";
    const maxQuantity = Math.max(1, stockLimit(product));
    const renderSelectedSize = () => {
      if (priceNode) priceNode.textContent = money(selectedSizeChoice ? selectedSizeChoice.price : product.price);
      selectedSizeLabel.textContent = selectedSizeChoice ? selectedSizeChoice.display : "One size";
    };

    colorLabel.textContent = selectedColor || "Standard";
    renderSelectedSize();
    if (selectedColorChoice()) renderGallery(productGalleryForColor(product, selectedColorChoice()));

    colorOptions.innerHTML = colorChoices.map((color, index) =>
      `<button class="swatch ${index === 0 ? "selected" : ""}" type="button"
        data-color="${escapeHTML(color.name)}"
        aria-label="${escapeHTML(color.name)}" style="background:${escapeHTML(color.hex)}"></button>`
    ).join("");
    sizeOptions.innerHTML = sizeChoices.map((choice, index) => {
      const dimensions = sizeDimensionsText(choice);
      return `<button class="size-option ${index === 0 ? "selected" : ""}" type="button"
        data-size-id="${escapeHTML(choice.id)}" data-size="${escapeHTML(choice.label)}">
        <span>${escapeHTML(choice.display)}</span>${dimensions ? `<small>${escapeHTML(dimensions)}</small>` : ""}</button>`;
    }).join("");

    const configuredSizes = productSizeChoices(product);
    if (stockNote) {
      const limit = stockLimit(product);
      if (limit <= 0) {
        stockNote.hidden = false;
        stockNote.textContent = "Currently out of stock. Please contact us for availability.";
      } else if (configuredSizes.length && !sizeChoices.length) {
        stockNote.hidden = false;
        stockNote.textContent = "No sizes are currently available. Please contact us for availability.";
      } else if (limit < 99) {
        stockNote.hidden = false;
        stockNote.textContent = `Only ${limit} available.`;
      } else {
        stockNote.hidden = true;
      }
    }
    if (configuredSizes.length && !sizeChoices.length && addButton) addButton.disabled = true;

    function applyQuantity(next, notify = false) {
      const requested = Math.trunc(Number(next));
      quantity = clampQuantity(next, product);
      if (notify && requested > maxQuantity) toast(`Only ${maxQuantity} available for this product.`);
      if (qtyInput) qtyInput.value = quantity;
      if (qtyMinus) qtyMinus.disabled = quantity <= 1;
      if (qtyPlus) qtyPlus.disabled = quantity >= maxQuantity;
    }
    applyQuantity(1);
    if (stockLimit(product) <= 0 && addButton) addButton.disabled = true;

    colorOptions.addEventListener("click", event => {
      const button = event.target.closest("[data-color]");
      if (!button) return;
      selectedColor = button.dataset.color;
      colorLabel.textContent = selectedColor || "Standard";
      colorOptions.querySelectorAll("[data-color]").forEach(option =>
        option.classList.toggle("selected", option === button));
      const choice = selectedColorChoice();
      if (choice) renderGallery(productGalleryForColor(product, choice));
    });
    sizeOptions.addEventListener("click", event => {
      const button = event.target.closest("[data-size-id]");
      if (!button) return;
      const choice = sizeChoices.find(item => item.id === button.dataset.sizeId);
      if (!choice) return;
      selectedSizeChoice = choice;
      selectedSize = choice.label;
      renderSelectedSize();
      sizeOptions.querySelectorAll("[data-size-id]").forEach(option =>
        option.classList.toggle("selected", option === button));
    });

    qtyMinus.addEventListener("click", () => applyQuantity(quantity - 1));
    qtyPlus.addEventListener("click", () => applyQuantity(quantity + 1, true));
    qtyInput.addEventListener("change", () => {
      const raw = qtyInput.value;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        toast("Enter a whole number of 1 or more.");
        applyQuantity(quantity);
        return;
      }
      applyQuantity(parsed, true);
    });
    addButton.addEventListener("click", () => {
      if (stockLimit(product) <= 0) { toast("This product is currently out of stock."); return; }
      if (configuredSizes.length && !selectedSizeChoice) { toast("Please select an available size."); return; }
      const cart = readCart();
      const variant = selectedSizeChoice;
      const key = [product.id, selectedColor, variant?.id || selectedSize].join("|");
      const existing = cart.find(item => item.key === key);
      const max = Math.max(1, stockLimit(product));
      if (existing) {
        const next = Math.min(max, Number(existing.qty || 0) + quantity);
        if (next === Number(existing.qty || 0)) { toast(`Only ${max} available for this product.`); return; }
        existing.qty = next;
      } else {
        const choice = selectedColorChoice();
        cart.push({
          key, id: product.id, color: selectedColor, colorSku: choice?.sku || "",
          size: variant?.label || selectedSize,
          sizeVariantId: variant?.id || "",
          sizeDimensions: variant ? sizeDimensionsText(variant) : "",
          width_cm: variant?.width ?? null,
          depth_cm: variant?.depth ?? null,
          height_cm: variant?.height ?? null,
          price: variant ? variant.price : Number(product.price || 0),
          qty: Math.min(max, quantity)
        });
      }
      writeCart(cart);
      toast("Added to your cart");
    });

    const detailWishlist = page.querySelector("[data-detail-wishlist]");
    if (detailWishlist) {
      const refreshDetailWishlist = () => {
        const saved = readWishlist().includes(product.id);
        detailWishlist.textContent = saved ? "♥ Remove from Wishlist" : "♡ Add to Wishlist";
        detailWishlist.classList.toggle("active", saved);
      };
      refreshDetailWishlist();
      detailWishlist.addEventListener("click", () => { toggleWishlist(product.id); refreshDetailWishlist(); });
    }

    const related = page.querySelector("[data-related-products]");
    related.innerHTML = products.filter(item =>
      item.category === product.category && item.id !== product.id
    ).slice(0, 4).map(productCard).join("");
  }

  function refreshProductPageFromCatalogue() {
    const page = document.querySelector("[data-product-detail]");
    if (!page) return;
    const id = new URLSearchParams(window.location.search).get("id");
    const product = productById(id);
    if (!product) return;
    const image = page.querySelector("[data-product-image]");
    const choices = productColorChoices(product);
    const gallery = productGalleryForColor(product, choices[0] || null);
    const placeholder = "images/product-placeholder.svg";
    if (image) { image.src = gallery[0] || placeholder; image.alt = product.name; image.onerror = () => { image.onerror = null; image.src = placeholder; }; }
    const thumbs = page.querySelector("[data-product-thumbnails]");
    if (thumbs) thumbs.innerHTML = gallery.map((src,index)=>`<button class="product-thumbnail ${index===0?"active":""}" type="button" data-gallery-index="${index}" aria-label="Show product image ${index+1}"><img src="${escapeHTML(src || placeholder)}" alt="${escapeHTML(product.name)}" loading="lazy"></button>`).join("");
    const set = (selector,value) => { const node=page.querySelector(selector); if(node) node.textContent=value; };
    const sizeChoices = productSizeChoices(product).filter(choice => choice.available !== false);
    set("[data-product-name]",product.name);
    set("[data-product-category]",(product.categoryName||product.category||"")+" Collection");
    set("[data-product-price]",money(sizeChoices[0] ? sizeChoices[0].price : product.price));
    set("[data-product-description]",product.desc||"");
    const colors=page.querySelector("[data-color-options]"), sizes=page.querySelector("[data-size-options]");
    if(colors) colors.innerHTML=choices.map((c,i)=>`<button class="swatch ${i===0?"selected":""}" type="button" data-color="${escapeHTML(c.name)}" aria-label="${escapeHTML(c.name)}" style="background:${escapeHTML(c.hex)}"></button>`).join("");
    if(sizes) sizes.innerHTML=sizeChoices.map((choice,i)=>{
      const dimensions=sizeDimensionsText(choice);
      return `<button class="size-option ${i===0?"selected":""}" type="button" data-size-id="${escapeHTML(choice.id)}" data-size="${escapeHTML(choice.label)}"><span>${escapeHTML(choice.display)}</span>${dimensions?`<small>${escapeHTML(dimensions)}</small>`:""}</button>`;
    }).join("");
    set("#selected-color",choices[0]?.name||"Standard");
    set("#selected-size",sizeChoices[0] ? sizeChoices[0].display : "One size");
    const related=page.querySelector("[data-related-products]");
    if(related) related.innerHTML=products.filter(item=>item.category===product.category&&item.id!==product.id).slice(0,4).map(productCard).join("");
  }

  function productCard(product) {
    const tag = product.tag ? `<span class="product-tag">${escapeHTML(product.tag)}</span>` : "";
    const oldPrice = product.oldPrice ? `<span class="old-price">${money(product.oldPrice)}</span>` : "";
    const saved = readWishlist().includes(product.id);
    const cardImage = product.image || "images/product-placeholder.svg";
    return `<article class="product-card" data-product-id="${escapeHTML(product.id)}" data-price="${Number(product.price || 0)}">
      <div class="product-image"><a href="product.html?id=${encodeURIComponent(product.id)}"><img src="${escapeHTML(cardImage)}" alt="${escapeHTML(product.name)}" loading="lazy"
      onerror="this.onerror=null;this.src='images/product-placeholder.svg'"></a>${tag}
      <button class="wishlist-toggle ${saved ? "active" : ""}" type="button" data-wishlist-toggle="${escapeHTML(product.id)}" aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button></div>
      <div class="product-info"><div class="product-category">${escapeHTML(product.categoryName)}</div>
      <a href="product.html?id=${encodeURIComponent(product.id)}" class="product-name">${escapeHTML(product.name)}</a>
      <div class="price">${money(product.price)} ${oldPrice}</div></div></article>`;
  }

  function setupCartPage() {
    const tableBody = document.querySelector("[data-cart-items]");
    if (!tableBody) return;

    const emptyState = document.querySelector("[data-empty-cart]");
    const cartContent = document.querySelector("[data-cart-content]");

    const render = () => {
      const cart = readCart().filter(item => productById(item.id));
      if (!cart.length) {
        if (cartContent) cartContent.hidden = true;
        if (emptyState) emptyState.hidden = false;
        return;
      }
      if (cartContent) cartContent.hidden = false;
      if (emptyState) emptyState.hidden = true;

      tableBody.innerHTML = cart.map(item => {
        const product = productById(item.id);
        const max = Math.max(1, stockLimit(product));
        const qty = clampQuantity(item.qty, product);
        const cartImage = product.image || "images/product-placeholder.svg";
        const unitPrice = unitPriceFor(item, product);
        const sizeDescription = cartSizeDisplay(item, product);
        return `<tr>
          <td><div class="cart-product"><img src="${escapeHTML(cartImage)}" alt="${escapeHTML(product.name)}"
          onerror="this.onerror=null;this.src='images/product-placeholder.svg'">
          <div><strong>${escapeHTML(product.name)}</strong><small>${escapeHTML(item.color)}${item.color && sizeDescription ? " · " : ""}${escapeHTML(sizeDescription)}</small></div></div></td>
          <td>${money(unitPrice)}</td>
          <td><div class="cart-qty"><button type="button" data-dec="${escapeHTML(item.key)}" aria-label="Decrease quantity" ${qty <= 1 ? "disabled" : ""}>−</button>
          <input class="qty-input" type="number" min="1" max="${max}" step="1" value="${qty}" data-qty="${escapeHTML(item.key)}" aria-label="Quantity for ${escapeHTML(product.name)}">
          <button type="button" data-inc="${escapeHTML(item.key)}" aria-label="Increase quantity" ${qty >= max ? "disabled" : ""}>+</button></div></td>
          <td><strong data-line-total="${escapeHTML(item.key)}">${money(unitPrice * qty)}</strong></td>
          <td><button class="remove-item" type="button" data-remove="${escapeHTML(item.key)}" aria-label="Remove ${escapeHTML(product.name)}">×</button></td>
        </tr>`;
      }).join("");

      const subtotal = cartSubtotal(cart);
      const subtotalNode = document.querySelector("[data-cart-subtotal]");
      const totalNode = document.querySelector("[data-cart-total]");
      if (subtotalNode) subtotalNode.textContent = money(subtotal);
      if (totalNode) totalNode.textContent = money(subtotal);
    };

    const updateQuantity = (key, next, notify = false) => {
      const updated = readCart();
      const item = updated.find(entry => entry.key === key);
      if (!item) return;
      const product = productById(item.id);
      const before = Number(item.qty || 0);
      item.qty = clampQuantity(next, product);
      if (notify && Number(next) > stockLimit(product)) toast(`Only ${Math.max(1, stockLimit(product))} available for ${product?.name || "this product"}.`);
      if (item.qty === before) { render(); return; }
      writeCart(updated);
      render();
    };

    if (tableBody.dataset.cartReady === "true") {
      window.__hfdCartRender = render;
      render();
      return;
    }
    tableBody.dataset.cartReady = "true";

    tableBody.addEventListener("click", event => {
      const button = event.target.closest("[data-inc], [data-dec], [data-remove]");
      if (!button) return;
      const key = button.dataset.inc || button.dataset.dec || button.dataset.remove;
      if (button.hasAttribute("data-remove")) {
        writeCart(readCart().filter(item => item.key !== key));
        render();
        return;
      }
      const item = readCart().find(entry => entry.key === key);
      if (!item) return;
      updateQuantity(key, Number(item.qty || 1) + (button.hasAttribute("data-inc") ? 1 : -1), button.hasAttribute("data-inc"));
    });

    tableBody.addEventListener("change", event => {
      const input = event.target.closest("[data-qty]");
      if (!input) return;
      const parsed = Number(input.value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        toast("Enter a whole number of 1 or more.");
        render();
        return;
      }
      updateQuantity(input.dataset.qty, parsed, true);
    });

    window.__hfdCartRender = render;
    render();
  }

  const ESTIMATED_DELIVERY_DAYS = 28;
  const EGYPT_GOVERNORATES = ["Cairo","Giza","Alexandria","Dakahlia","Red Sea","Beheira","Fayoum","Gharbia","Ismailia","Menofia","Minya","Qaliubiya","New Valley","Suez","Aswan","Assiut","Beni Suef","Port Said","Damietta","Sharkia","South Sinai","Kafr El Sheikh","Matrouh","Luxor","Qena","North Sinai","Sohag"];
  function addDaysISO(days, base=new Date()) { const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + Number(days || 0))); return d.toISOString().slice(0,10); }
  function formatISODate(iso) { if (!iso) return ""; const d = new Date(iso + "T00:00:00Z"); if (Number.isNaN(d.getTime())) return iso; return d.toLocaleDateString("en-GB", { day:"2-digit", month:"short", year:"numeric", timeZone:"UTC" }); }
  async function fetchShippingSettings() {
    try {
      const r = await fetch("/api/shipping-settings");
      const d = await r.json();
      // Keep the server clock alongside the settings so delivery estimates do
      // not depend on the visitor's device date.
      return { ...(d.settings || {}), server_date: d.server_date || "" };
    } catch { return null; }
  }
  function renderCheckoutSummary(cart, shippingFee, discount=0) {
    const subtotal = cartSubtotal(cart);
    const sub = document.querySelector("[data-checkout-subtotal]");
    const ship = document.querySelector("[data-checkout-shipping]");
    const discRow = document.querySelector("#checkout-discount-row");
    const disc = document.querySelector("[data-checkout-discount]");
    const total = document.querySelector("[data-checkout-total]");
    if (sub) sub.textContent = money(subtotal);
    if (ship) ship.textContent = shippingFee == null ? "Select governorate" : (shippingFee === 0 ? "Free" : money(shippingFee));
    if (discRow) discRow.hidden = !(Number(discount) > 0);
    if (disc) disc.textContent = "-" + money(discount || 0);
    if (total) total.textContent = money(Math.max(0, subtotal + (Number(shippingFee) || 0) - (Number(discount) || 0)));
  }
  async function setupCheckoutPage() {
    const itemsContainer = document.querySelector("[data-checkout-items]");
    const form = document.querySelector("#checkout-form");
    if (!itemsContainer || !form) return;
    const settings = await fetchShippingSettings();
    // Anchor the estimate to the server clock, not the visitor's device clock.
    const serverBase = (() => {
      const raw = settings && settings.server_date;
      const parsed = raw ? new Date(raw) : new Date();
      return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    })();
    const estimateISO = () => formatISODate(addDaysISO(ESTIMATED_DELIVERY_DAYS, serverBase));
    const govSelect = form.querySelector("[name=governorate]");
    const optionSelect = form.querySelector("[name=shipping_option]");
    const estimateEl = document.querySelector("#checkout-estimated-delivery");
    const shippingNote = document.querySelector("#checkout-shipping-note");
    const locationBtn = document.querySelector("#checkout-use-location");
    const locationStatus = document.querySelector("#checkout-location-status");

    const zones = (settings?.zones || []).filter(z => z.active !== false);
    if (govSelect) {
      const list = zones.length ? zones : EGYPT_GOVERNORATES.map(name => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, fee: null, eta: 'Estimated 28 calendar days' }));
      govSelect.innerHTML = '<option value="">Select governorate</option>' + list.map(z => '<option value="' + escapeHTML(z.id) + '">' + escapeHTML(z.name) + '</option>').join('');
    }
    if (optionSelect) {
      const opts = (settings?.options || []).filter(o => o.active !== false);
      const list = opts.length ? opts : [{ id: 'standard', name: 'Standard delivery', fee_adjustment: 0 }];
      optionSelect.innerHTML = list.map(o => '<option value="' + escapeHTML(o.id) + '">' + escapeHTML(o.name) + (Number(o.fee_adjustment || 0) > 0 ? ' (+' + money(o.fee_adjustment) + ')' : '') + '</option>').join('');
    }

    const cartNow = () => readCart().filter(item => productById(item.id)).map(item => ({ ...item, qty: clampQuantity(item.qty, productById(item.id)) }));
    const selectedZone = () => (settings?.zones || []).find(z => z.id === govSelect?.value) || null;
    const selectedOption = () => (settings?.options || []).find(o => o.id === optionSelect?.value) || (settings?.options || [])[0] || null;
    const calcShipping = subtotal => {
      const zone = selectedZone();
      if (!zone) return { fee: null, zone: null, option: selectedOption() };
      if (settings?.is_active === false) return { fee: null, zone, option: selectedOption(), unavailable: true };
      const option = selectedOption();
      const base = Number(zone.fee);
      if (!Number.isFinite(base) || base < 0) return { fee: null, zone, option, missing: true };
      const adj = option ? Math.max(0, Number(option.fee_adjustment || 0)) : 0;
      const threshold = Math.max(0, Number(settings?.free_shipping_threshold || 0));
      const fee = threshold > 0 && subtotal >= threshold ? 0 : base + adj;
      return { fee, zone, option };
    };

    const render = () => {
      const cart = cartNow();
      itemsContainer.innerHTML = cart.map(item => {
        const p = productById(item.id);
        const max = Math.max(1, stockLimit(p));
        const chosenSize = cartSizeDisplay(item, p);
        const unitPrice = unitPriceFor(item, p);
        return `<div class="summary-row checkout-item">
          <div class="checkout-item-main">
            <span>${escapeHTML(p.name)}</span>
            <small>${escapeHTML(item.color || "")}${item.color && chosenSize ? " • " : ""}${escapeHTML(chosenSize)}</small>
            <div class="cart-qty cart-qty-sm">
              <button type="button" data-checkout-dec="${escapeHTML(item.key)}" aria-label="Decrease quantity" ${item.qty <= 1 ? "disabled" : ""}>-</button>
              <input type="number" min="1" max="${max}" step="1" value="${item.qty}" data-checkout-qty="${escapeHTML(item.key)}" aria-label="Quantity for ${escapeHTML(p.name)}">
              <button type="button" data-checkout-inc="${escapeHTML(item.key)}" aria-label="Increase quantity" ${item.qty >= max ? "disabled" : ""}>+</button>
            </div>
          </div>
          <strong>${money(unitPrice * item.qty)}</strong>
        </div>`;
      }).join("") || "<p>Your cart is empty.</p>";
      const subtotal = cartSubtotal(cart);
      const ship = calcShipping(subtotal);
      renderCheckoutSummary(cart, cart.length ? ship.fee : 0, 0);
      if (estimateEl) estimateEl.textContent = estimateISO();
      if (shippingNote) {
        if (!govSelect?.value) shippingNote.textContent = "Select a governorate to calculate shipping.";
        else if (ship.unavailable) shippingNote.textContent = "Shipping is currently unavailable. Please contact HFD before placing this order.";
        else if (ship.missing) shippingNote.textContent = "Shipping price is not configured for this governorate. Please contact HFD.";
        else shippingNote.textContent = ship.zone.name + ": " + (ship.fee === 0 ? "Free shipping" : money(ship.fee)) + ". Estimated delivery " + estimateISO() + ".";
      }
    };

    const updateQuantity = (key, next, notify = false) => {
      const updated = readCart();
      const item = updated.find(entry => entry.key === key);
      if (!item) return;
      const product = productById(item.id);
      const before = Number(item.qty || 0);
      item.qty = clampQuantity(next, product);
      if (notify && Number(next) > stockLimit(product)) toast("Only " + Math.max(1, stockLimit(product)) + " available for " + (product?.name || "this product") + ".", "warning");
      if (item.qty !== before) writeCart(updated);
      render();
    };

    if (itemsContainer.dataset.checkoutReady !== "true") {
      itemsContainer.dataset.checkoutReady = "true";
      itemsContainer.addEventListener("click", event => {
        const button = event.target.closest("[data-checkout-inc], [data-checkout-dec]");
        if (!button) return;
        const key = button.dataset.checkoutInc || button.dataset.checkoutDec;
        const item = readCart().find(entry => entry.key === key);
        if (!item) return;
        updateQuantity(key, Number(item.qty || 1) + (button.hasAttribute("data-checkout-inc") ? 1 : -1), button.hasAttribute("data-checkout-inc"));
      });
      itemsContainer.addEventListener("change", event => {
        const input = event.target.closest("[data-checkout-qty]");
        if (!input) return;
        const parsed = Number(input.value);
        if (!Number.isInteger(parsed) || parsed < 1) { toast("Enter a whole number of 1 or more.", "warning"); render(); return; }
        updateQuantity(input.dataset.checkoutQty, parsed, true);
      });
      govSelect?.addEventListener("change", render);
      optionSelect?.addEventListener("change", render);
    }
    window.__hfdCheckoutRender = render;
    render();

    locationBtn?.addEventListener("click", async () => {
      if (!navigator.geolocation) { toast("Geolocation is not available in this browser.", "warning"); return; }
      locationBtn.disabled = true;
      locationStatus.textContent = "Requesting your location…";
      navigator.geolocation.getCurrentPosition(async pos => {
        try {
          const lat = pos.coords.latitude; const lon = pos.coords.longitude;
          const addrInput = form.querySelector("[name=address]");
          if (addrInput && !addrInput.value.trim()) addrInput.value = "Near " + lat.toFixed(5) + ", " + lon.toFixed(5);
          try {
            const r = await fetch("https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=" + encodeURIComponent(lat) + "&lon=" + encodeURIComponent(lon), { headers: { Accept: "application/json" } });
            if (r.ok) {
              const data = await r.json();
              const a = data.address || {};
              const street = a.road || a.pedestrian || a.street || "";
              const city = a.city || a.town || a.village || a.suburb || a.county || "";
              if (street && !form.querySelector('[name=street]').value) form.querySelector('[name=street]').value = street;
              if (city && !form.querySelector('[name=city]').value) form.querySelector('[name=city]').value = city;
              if (data.display_name) form.querySelector('[name=address]').value = data.display_name;
              const govRaw = String(a.state || a.city || "").toLowerCase();
              const match = [...govSelect.options].find(o => o.value && govRaw.includes(o.textContent.toLowerCase().split(" ")[0]));
              if (match) { govSelect.value = match.value; render(); }
            }
          } catch (_) {}
          locationStatus.textContent = "Location added. Please review and edit the address before placing your order.";
          toast("Location captured. Please confirm your delivery details.", "success");
        } finally { locationBtn.disabled = false; }
      }, err => {
        locationBtn.disabled = false;
        locationStatus.textContent = err.code === 1 ? "Location permission was denied. Please enter your address manually." : "Could not get your location. Please enter your address manually.";
        toast("Could not access your location. You can still enter the address manually.", "warning");
      }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });

    if (form.dataset.checkoutSubmitReady === "true") return;
    form.dataset.checkoutSubmitReady = "true";
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const cart = cartNow();
      if (!cart.length) { toast("Your cart is empty", "warning"); return; }
      if (!form.reportValidity()) { toast("Please complete the required delivery fields.", "warning"); return; }
      const fd = new FormData(form);
      const customer = {
        name: String(fd.get("name") || "").trim(),
        phone: String(fd.get("phone") || "").trim(),
        email: String(fd.get("email") || "").trim(),
        governorate: String(govSelect?.selectedOptions?.[0]?.textContent || "").trim(),
        governorate_id: String(fd.get("governorate") || "").trim(),
        city: String(fd.get("city") || "").trim(),
        street: String(fd.get("street") || "").trim(),
        building: String(fd.get("building") || "").trim(),
        apartment: String(fd.get("apartment") || "").trim(),
        address: String(fd.get("address") || "").trim(),
        notes: String(fd.get("notes") || "").trim()
      };
      const ship = calcShipping(cartSubtotal(cart));
      if (!ship.zone) { toast("Please select a governorate for shipping.", "warning"); govSelect?.focus(); return; }
      if (ship.fee == null) { toast("Shipping is not available for the selected governorate. Please contact HFD.", "error"); return; }
      const payment_method = fd.get("payment") || "cash_on_delivery";
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Placing order..."; }
      try {
        const headers = { "Content-Type": "application/json" };
        try { const sess = window.HFD_SUPABASE && (await window.HFD_SUPABASE.auth.getSession()).data.session; if (sess?.access_token) headers.Authorization = "Bearer " + sess.access_token; } catch {}
        const signature = cart.map(item => item.key + ":" + item.qty).sort().join("|") + "|" + JSON.stringify(customer) + "|" + (govSelect?.value || "") + "|" + (optionSelect?.value || "") + "|" + payment_method;
        let idempotencyKey = localStorage.getItem("hfd-checkout-key") || "";
        if (!idempotencyKey || localStorage.getItem("hfd-checkout-signature") !== signature) {
          idempotencyKey = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "hfd-" + Date.now() + "-" + Math.random().toString(36).slice(2, 12);
          localStorage.setItem("hfd-checkout-key", idempotencyKey);
          localStorage.setItem("hfd-checkout-signature", signature);
        }
        const res = await fetch("/api/orders", { method: "POST", headers, body: JSON.stringify({ customer, items: cart.map(i => ({ id: i.id, qty: i.qty, color: i.color, size: i.size, size_variant_id: i.sizeVariantId || "", size_dimensions: i.sizeDimensions || "" })), shipping_zone: govSelect?.value, governorate: customer.governorate, shipping_option: optionSelect?.value, payment_method, idempotency_key: idempotencyKey }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Unable to place order");
        localStorage.removeItem("hfd-checkout-key");
        localStorage.removeItem("hfd-checkout-signature");
        localStorage.setItem("hfd-last-order", JSON.stringify(data.order || null));
        // Remove only the items that were actually purchased. If another tab
        // added something while this request was in flight, it stays in the bag.
        const purchased = cart.map(item => ({ id: item.id, key: item.key }));
        const purchasedKeys = new Set(purchased.map(item => item.key));
        writeCart(readCart().filter(item => !purchasedKeys.has(item.key)));
        try {
          if (window.HFD_CLEAR_PURCHASED_CART) await window.HFD_CLEAR_PURCHASED_CART(purchased);
        } catch (cartError) {
          console.warn("Purchased cart cleanup will retry on the next cart sync.", cartError);
        }
        if (data.payment?.iframe_url) {
          toast("Order created. Redirecting to secure payment...", "info");
          window.location.href = data.payment.iframe_url;
          return;
        }
        toast(data.payment?.error ? "Order saved. " + data.payment.error : "Order placed successfully. Estimated delivery: " + formatISODate(data.order?.estimated_delivery_date || addDaysISO(ESTIMATED_DELIVERY_DAYS, serverBase)), data.payment?.error ? "warning" : "success");
        window.location.href = "account.html?order=placed";
      } catch (err) { toast(err.message || "Checkout failed", "error"); }
      finally { if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Place order"; } }
    });
  }

  function setupDemoForms() {
    const contactForm = document.querySelector("#contact-form");
    if (contactForm) contactForm.addEventListener("submit", event => {
      event.preventDefault();
      toast("Thanks — your message is ready for the HFD team");
      contactForm.reset();
    });
    const registerForm = document.querySelector("#register-form");
    if (registerForm) registerForm.addEventListener("submit", async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(registerForm).entries());
      if (window.HFD_AUTH) {
        try {
          const result = await window.HFD_AUTH.signUp(data.email, data.password, data.name, data.phone || "");
          toast(result.session ? "Account created successfully" : "Check your email to confirm your account");
          const ret = new URLSearchParams(location.search).get("returnTo");
          if (result.session) location.href = ret === "ai.html" ? "ai.html" : "index.html";
        }
        catch(error) { toast(error.message || "Registration failed"); }
        return;
      }
      toast("Supabase is not configured. Demo registration is disabled for safety.");
    });
    const loginForm = document.querySelector("#login-form");
    if (loginForm) loginForm.addEventListener("submit", async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(loginForm).entries());
      if (window.HFD_AUTH) {
        try {
          await window.HFD_AUTH.signIn(data.email, data.password);
          toast("Signed in successfully");
          const ret = new URLSearchParams(location.search).get("returnTo");
          location.href = ["ai.html", "hfd-designer.html", "hfd-designer-photo.html", "hfd-designer-floor-plan.html", "admin.html"].includes(ret) ? ret : "account.html";
        }
        catch(error) { toast(error.message || "Unable to sign in"); }
        return;
      }
      toast("Supabase is not configured. Secure login is unavailable.");
    });
    const newsletterForm = document.querySelector(".newsletter-form");
    if (newsletterForm) newsletterForm.addEventListener("submit", event => {
      event.preventDefault();
      toast("Thank you for subscribing!","success");
      newsletterForm.reset();
    });
  }


  function setupSearch() {
    if (!document.querySelector("[data-search-open]")) return;
    const overlay = document.createElement("div");
    overlay.className = "hfd-search-overlay";
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="hfd-search-dialog" role="dialog" aria-modal="true" aria-label="Search products">
        <button type="button" class="hfd-search-close" aria-label="Close search">×</button>
        <label for="hfd-site-search"><span>Search HFD</span><span class="hfd-search-hint">Products · Categories · SKU</span></label>
        <div class="hfd-search-field-wrap">
          <span class="hfd-search-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg></span>
          <input id="hfd-site-search" type="search" placeholder="Search furniture and home pieces…" autocomplete="off">
          <button type="button" class="hfd-visual-search-trigger" aria-label="Search by image" aria-expanded="false" aria-controls="hfd-visual-search-menu">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h-4l-1.5 2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.5L14 4Z"/><circle cx="12" cy="12.5" r="3.2"/></svg>
          </button>
          <div class="hfd-visual-search-menu" id="hfd-visual-search-menu" hidden>
            <button type="button" data-visual-library><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-5-5L5 20"/></svg><span>Photo Library</span></button>
            <button type="button" data-visual-camera><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h-4L8.5 6H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.5L14 4Z"/><circle cx="12" cy="12.5" r="3.2"/></svg><span>Take a Photo</span></button>
          </div>
        </div>
        <input class="hfd-visual-file" id="hfd-visual-library-input" type="file" accept="image/*,.heic,.heif" tabindex="-1" aria-hidden="true">
        <input class="hfd-visual-file" id="hfd-visual-camera-input" type="file" accept="image/*,.heic,.heif" capture="environment" tabindex="-1" aria-hidden="true">
        <section class="hfd-visual-preview" aria-label="Selected image preview" hidden>
          <img class="hfd-visual-preview-image" alt="Selected image preview">
          <div class="hfd-visual-preview-meta"><strong class="hfd-visual-file-name"></strong><span class="hfd-visual-file-size"></span></div>
          <label class="hfd-visual-search-consent"><input class="hfd-visual-search-consent-input" type="checkbox">
            <span>For this search, send this photo to HFD's configured external visual-search provider to find matching products. This is separate from design generation and floor-plan analysis consent.</span>
            <span lang="ar" dir="rtl">لهذا البحث، أوافق على إرسال هذه الصورة إلى مزود البحث البصري الخارجي الذي تستخدمه HFD للعثور على منتجات مطابقة. هذه موافقة منفصلة عن توليد التصميم وتحليل المخطط.</span>
          </label>
          <div class="hfd-visual-preview-actions">
            <button type="button" class="hfd-visual-remove">Remove</button>
            <button type="button" class="hfd-visual-confirm">Confirm &amp; search externally</button>
          </div>
        </section>
        <p class="hfd-visual-search-status" role="status" aria-live="polite" hidden></p>
        <div class="hfd-search-chips" aria-label="Suggested searches"></div>
        <div class="hfd-search-results" aria-live="polite"><p class="hfd-search-empty">Start typing to find products, categories or a SKU.</p></div>
      </div>`;
    document.body.appendChild(overlay);

    const input = overlay.querySelector("#hfd-site-search");
    const results = overlay.querySelector(".hfd-search-results");
    const cameraButton = overlay.querySelector(".hfd-visual-search-trigger");
    const cameraMenu = overlay.querySelector(".hfd-visual-search-menu");
    const libraryInput = overlay.querySelector("#hfd-visual-library-input");
    const cameraInput = overlay.querySelector("#hfd-visual-camera-input");
    const preview = overlay.querySelector(".hfd-visual-preview");
    const previewImage = overlay.querySelector(".hfd-visual-preview-image");
    const status = overlay.querySelector(".hfd-visual-search-status");
    const confirmButton = overlay.querySelector(".hfd-visual-confirm");
    const externalSearchConsent = overlay.querySelector(".hfd-visual-search-consent-input");
    let selectedImage = null;
    let previewUrl = null;

    const catalogue = () => (Array.isArray(window.HFD_PRODUCTS) && window.HFD_PRODUCTS.length ? window.HFD_PRODUCTS : products);
    const normalize = value => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim();
    // Search always offers the shared seven categories, even before the first
    // product exists in a collection. Product values remain a last-resort
    // fallback for deployments where the catalogue script is unavailable.
    const categoryEntries = () => {
      const tree = window.HFD_CATEGORY_CATALOGUE && window.HFD_CATEGORY_CATALOGUE.CATEGORY_TREE;
      if (Array.isArray(tree) && tree.length) return tree.map(category => ({ name: category.name, slug: category.slug }));
      const stored = Array.isArray(window.HFD_CATEGORIES) ? window.HFD_CATEGORIES : [];
      if (stored.length) return stored.map(category => {
        const name = category.name || category.category_name || category.slug || "";
        return { name, slug: category.slug || normalize(name).replace(/\s+/g, "-") };
      }).filter(entry => entry.name && entry.slug);
      const seen = new Map();
      catalogue().forEach(product => {
        const name = product.categoryName || product.category;
        const slug = product.category || normalize(name).replace(/\s+/g, "-");
        if (name && slug && !seen.has(slug)) seen.set(slug, { name, slug });
      });
      return [...seen.values()];
    };
    const resultCard = product => {
      const image = product.image || (product.images || [])[0] || "";
      const category = product.categoryName || product.category || "HFD collection";
      const subcategory = product.subcategoryName || product.subcategory || "";
      return '<a class="hfd-search-result" href="product.html?id=' + encodeURIComponent(product.id) + '">'
        + '<span class="hfd-search-result__media">'
        + (image ? '<img src="' + escapeHTML(image) + '" alt="" loading="lazy" onerror="this.onerror=null;this.style.visibility=\'hidden\'">' : '<span aria-hidden="true">◇</span>')
        + '</span>'
        + '<span class="hfd-search-result__body"><strong>' + escapeHTML(product.name) + '</strong><small>'
        + escapeHTML(category) + (subcategory ? " · " + escapeHTML(subcategory) : "") + (product.sku ? " · " + escapeHTML(product.sku) : "")
        + '</small></span>'
        + '<span class="hfd-search-result__price">' + money(product.price) + '</span></a>';
    };
    const searchCatalogue = query => {
      const q = normalize(query);
      if (!q) return [];
      const tokens = q.split(/[^a-z0-9\u0600-\u06ff]+/i).filter(Boolean);
      return catalogue().map(product => {
        const name = normalize(product.name);
        const category = normalize(product.categoryName || product.category);
        const subcategory = normalize(product.subcategoryName || product.subcategory);
        const description = normalize(product.desc || product.description);
        const sku = normalize(product.sku);
        const id = normalize(product.id);
        const haystack = [name, category, subcategory, description, sku, id].join(" ");
        if (!tokens.every(token => haystack.includes(token))) return null;
        let score = 0;
        if (name === q) score += 120;
        else if (name.startsWith(q)) score += 70;
        else if (name.includes(q)) score += 45;
        if (category.startsWith(q)) score += 25;
        else if (category.includes(q)) score += 12;
        if (subcategory.includes(q)) score += 18;
        if (sku && sku.includes(q)) score += 40;
        if (id.includes(q)) score += 30;
        tokens.forEach(token => {
          if (name.includes(token)) score += 8;
          if (category.includes(token)) score += 4;
        });
        return { product, score };
      }).filter(Boolean).sort((a, b) => b.score - a.score).map(entry => entry.product);
    };
    const renderTextResults = () => {
      const query = input.value.trim();
      if (!query) {
        results.innerHTML = '<p class="hfd-search-empty">Start typing to find products, categories or a SKU.</p>';
        return;
      }
      const matches = searchCatalogue(query);
      if (!matches.length) {
        const categoryHits = categoryEntries()
          .filter(entry => normalize(entry.name).includes(normalize(query)) || normalize(entry.slug).includes(normalize(query)))
          .slice(0, 4);
        results.innerHTML = '<p class="hfd-search-empty">No products match “' + escapeHTML(query) + '”.</p>'
          + (categoryHits.length
            ? '<p class="hfd-search-section-title">Browse a category</p>' + categoryHits.map(entry => '<a class="hfd-search-result" href="shop.html?category=' + encodeURIComponent(entry.slug) + '"><span class="hfd-search-result__media" aria-hidden="true">⌕</span><span class="hfd-search-result__body"><strong>' + escapeHTML(entry.name) + '</strong><small>Category</small></span><span class="hfd-search-result__price">View</span></a>').join("")
            : "");
        return;
      }
      results.innerHTML = '<p class="hfd-search-section-title">' + matches.length + ' product' + (matches.length === 1 ? "" : "s") + ' found</p>'
        + matches.slice(0, 10).map(resultCard).join("");
    };

    const setMenuOpen = open => {
      cameraMenu.hidden = !open;
      cameraButton.setAttribute("aria-expanded", String(open));
    };
    const setStatus = (message, kind = "info") => {
      status.textContent = message;
      status.dataset.kind = kind;
      status.hidden = !message;
    };
    const clearPreview = () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;
      selectedImage = null;
      previewImage.removeAttribute("src");
      previewImage.hidden = false;
      preview.hidden = true;
      confirmButton.disabled = true;
      externalSearchConsent.checked = false;
      libraryInput.value = "";
      cameraInput.value = "";
      setStatus("");
    };
    const close = () => {
      setMenuOpen(false);
      clearPreview();
      input.value = "";
      renderTextResults();
      results.querySelectorAll("a").forEach(link => link.setAttribute("tabindex", "-1"));
      document.body.style.overflow = "";
      document.documentElement.style.overflow = "";
      overlay.hidden = true;
      const trigger = document.querySelector("[data-search-open]");
      trigger?.focus?.({ preventScroll: true });
    };
    document.querySelectorAll("[data-search-open]").forEach(btn => btn.addEventListener("click", () => {
      overlay.hidden = false;
      input.focus();
    }));
    // Header camera buttons open the dialog with the visual-search menu ready.
    document.querySelectorAll("[data-visual-search-open]").forEach(btn => btn.addEventListener("click", () => {
      overlay.hidden = false;
      setMenuOpen(true);
      input.focus();
    }));
    overlay.querySelector(".hfd-search-close").addEventListener("click", close);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) {
        close();
        return;
      }
      // Dismiss the camera menu when the user clicks elsewhere in the search dialog.
      // Keep it open for clicks on the camera trigger or either menu option.
      if (!cameraMenu.hidden && !event.target.closest(".hfd-visual-search-menu") && !event.target.closest(".hfd-visual-search-trigger")) {
        setMenuOpen(false);
      }
    });
    cameraButton.addEventListener("click", () => setMenuOpen(cameraMenu.hidden));
    overlay.querySelector("[data-visual-library]").addEventListener("click", () => { setMenuOpen(false); libraryInput.click(); });
    overlay.querySelector("[data-visual-camera]").addEventListener("click", () => { setMenuOpen(false); cameraInput.click(); });

    const acceptImage = file => {
      if (!file) return;
      const isImage = (file.type && file.type.startsWith("image/")) || /\.(heic|heif)$/i.test(file.name || "");
      if (!isImage) {
        clearPreview();
        setStatus("Please choose an image file (JPG, PNG, WebP or HEIC).", "error");
        return;
      }
      if (file.size > 20 * 1024 * 1024) {
        clearPreview();
        setStatus("This image is larger than 20 MB. Please choose a smaller photo.", "error");
        return;
      }
      clearPreview();
      selectedImage = file;
      previewUrl = URL.createObjectURL(file);
      previewImage.src = previewUrl;
      previewImage.onerror = () => { previewImage.hidden = true; setStatus("Your image is selected. Its preview is not supported by this browser, but you can still confirm it.", "info"); };
      previewImage.onload = () => { previewImage.hidden = false; };
      overlay.querySelector(".hfd-visual-file-name").textContent = file.name || "Selected photo";
      overlay.querySelector(".hfd-visual-file-size").textContent = `${(file.size / (1024 * 1024)).toFixed(2)} MB`;
      preview.hidden = false;
      confirmButton.disabled = !externalSearchConsent.checked;
      setStatus("");
    };
    libraryInput.addEventListener("change", () => acceptImage(libraryInput.files && libraryInput.files[0]));
    cameraInput.addEventListener("change", () => acceptImage(cameraInput.files && cameraInput.files[0]));
    overlay.querySelector(".hfd-visual-remove").addEventListener("click", clearPreview);
    externalSearchConsent.addEventListener("change", () => {
      confirmButton.disabled = !selectedImage || !externalSearchConsent.checked;
    });

    confirmButton.addEventListener("click", async () => {
      if (!selectedImage) return;
      if (!externalSearchConsent.checked) {
        setStatus("Confirm that this photo may be sent to HFD's external visual-search provider.", "error");
        return;
      }
      externalSearchConsent.checked = false;
      confirmButton.disabled = true;
      confirmButton.textContent = "Searching…";
      results.innerHTML = '<p class="hfd-search-empty">Searching for matching HFD products…</p>';
      setStatus("Your photo is confirmed. Checking visual product search availability…");
      try {
        const form = new FormData();
        form.append("image", selectedImage, selectedImage.name || "product-photo");
        form.append("externalSearchConsent", "true");
        form.append("externalSearchPurpose", "visual-product-search");
        const response = await fetch("/api/visual-search", { method: "POST", body: form });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Visual product search is not available yet.");
        const matches = Array.isArray(payload.matches) ? payload.matches : [];
        const cards = matches.map(match => {
          const id = String(match.productId || match.product_id || match.id || "");
          const product = catalogue().find(item => String(item.id) === id);
          return product ? resultCard(product) : "";
        }).filter(Boolean);
        if (cards.length) {
          results.innerHTML = '<p class="hfd-search-section-title">Products matching your photo</p>' + cards.join("");
          setStatus("Visual search complete. Matching HFD products are shown below.", "success");
        } else {
          setStatus("The visual-search service responded, but no matching HFD products were found. Try a clearer photo of a single piece of furniture.", "warning");
        }
      } catch (error) {
        results.innerHTML = '<p class="hfd-search-empty">Visual search could not return matches. Try another photo or use text search.</p>';
        setStatus(error.message || "Visual product search could not be completed.", "warning");
      } finally {
        confirmButton.disabled = !selectedImage || !externalSearchConsent.checked;
        confirmButton.textContent = "Confirm & search externally";
      }
    });

    const chips = overlay.querySelector(".hfd-search-chips");
    if (chips) {
      const buildChips = () => {
        const categoryNames = [...new Set(categoryEntries().map(entry => entry.name).filter(Boolean))];
        chips.innerHTML = categoryNames
          .map(name => '<button type="button" class="hfd-search-chip" data-search-chip="' + escapeHTML(name) + '">' + escapeHTML(name) + '</button>').join("");
      };
      buildChips();
      chips.addEventListener("click", event => {
        const chip = event.target.closest("[data-search-chip]");
        if (!chip) return;
        input.value = chip.dataset.searchChip || "";
        renderTextResults();
        input.focus();
      });
      window.addEventListener("hfd:products-updated", buildChips);
    }
    input.addEventListener("input", renderTextResults);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !overlay.hidden) {
        if (!cameraMenu.hidden) setMenuOpen(false);
        else close();
      }
    });
  }

  function setupHeroSlideshow() {
    const panel = document.querySelector(".hero-panel");
    if (!panel) return;
    const copy = panel.querySelector(".hero-copy");
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let banners = [];
    let layers = [];
    let dots = [];
    let current = 0;
    let activeLayer = 0;
    let timer;
    let paused = false;

    const mobileMedia = window.matchMedia("(max-width: 720px)");
    const bannerImage = banner => (mobileMedia.matches && banner.mobile_image_url)
      ? banner.mobile_image_url : banner.desktop_image_url;
    const bannerBackdrop = banner => {
      const safeUrl = String(bannerImage(banner) || "").replace(/"/g, "%22");
      return 'linear-gradient(90deg,rgba(22,26,22,.72),rgba(22,26,22,.10)),url("' + safeUrl + '")';
    };

    function paintCopy(banner) {
      if (!copy || !banner) return;
      const eyebrow = banner.eyebrow ? `<div class="eyebrow">${escapeHTML(banner.eyebrow)}</div>` : "";
      const description = banner.description ? `<p>${escapeHTML(banner.description)}</p>` : "";
      const button = banner.button_label && banner.destination_url
        ? `<a class="btn btn-light" href="${escapeHTML(banner.destination_url)}">${escapeHTML(banner.button_label)} <span>↗</span></a>`
        : "";
      copy.innerHTML = `${eyebrow}<h1>${escapeHTML(banner.title || "")}</h1>${description}${button}`;
      copy.classList.add("is-swapping");
      window.setTimeout(() => copy.classList.remove("is-swapping"), reduceMotion ? 0 : 180);
    }

    function showSlide(index, fromUser = false) {
      if (!banners.length) return;
      const next = ((index % banners.length) + banners.length) % banners.length;
      if (next === current && layers[activeLayer]?.dataset.ready === "true") {
        if (fromUser) restartTimer();
        return;
      }
      const backdrop = bannerBackdrop(banners[next]);
      if (reduceMotion) {
        layers.forEach((layer, layerIndex) => {
          layer.style.backgroundImage = layerIndex === 0 ? backdrop : "";
          layer.style.transform = "translateX(0)";
          layer.classList.toggle("is-visible", layerIndex === 0);
          layer.dataset.ready = layerIndex === 0 ? "true" : "";
        });
        activeLayer = 0;
      } else {
        const incomingIndex = 1 - activeLayer;
        const incoming = layers[incomingIndex];
        const outgoing = layers[activeLayer];
        incoming.style.transition = "none";
        incoming.style.transform = "translateX(100%)";
        incoming.style.backgroundImage = backdrop;
        incoming.dataset.ready = "true";
        void incoming.offsetWidth;
        incoming.style.transition = "transform .82s cubic-bezier(.22,.72,.2,1)";
        outgoing.style.transition = "transform .82s cubic-bezier(.22,.72,.2,1)";
        incoming.style.transform = "translateX(0)";
        outgoing.style.transform = "translateX(-100%)";
        incoming.classList.add("is-visible");
        outgoing.classList.remove("is-visible");
        activeLayer = incomingIndex;
      }
      current = next;
      dots.forEach((dot, dotIndex) => dot.setAttribute("aria-current", dotIndex === current ? "true" : "false"));
      paintCopy(banners[current]);
      if (fromUser) restartTimer();
    }

    function restartTimer() {
      window.clearInterval(timer);
      if (reduceMotion || paused || banners.length < 2) return;
      timer = window.setInterval(() => { if (!paused) showSlide(current + 1, false); }, 7000);
    }

    async function load() {
      try {
        const response = await fetch("/api/hero-banners", { headers: { Accept: "application/json" }, cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        banners = Array.isArray(data.banners)
          ? data.banners
              .filter(banner => banner?.desktop_image_url)
              .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0))
          : [];
      } catch {
        banners = [];
      }
      // With no active admin banners the original static hero remains visible;
      // no hardcoded slideshow is injected.
      if (!banners.length) return;

      panel.classList.add("has-live-banner");
      layers = [document.createElement("div"), document.createElement("div")];
      layers.forEach(layer => {
        layer.className = "hfd-hero-slide";
        layer.setAttribute("aria-hidden", "true");
        panel.prepend(layer);
      });
      if (banners.length > 1) {
        const pagination = document.createElement("div");
        pagination.className = "hfd-hero-pagination";
        pagination.setAttribute("aria-label", "Hero advertisements");
        dots = banners.map((banner, index) => {
          const dot = document.createElement("button");
          dot.type = "button";
          dot.setAttribute("aria-label", "Show " + (banner.title || "advertisement " + (index + 1)));
          dot.setAttribute("aria-current", index === 0 ? "true" : "false");
          dot.addEventListener("click", () => showSlide(index, true));
          pagination.appendChild(dot);
          return dot;
        });
        panel.appendChild(pagination);
        panel.addEventListener("mouseenter", () => { paused = true; window.clearInterval(timer); });
        panel.addEventListener("mouseleave", () => { paused = false; restartTimer(); });
        panel.addEventListener("focusin", () => { paused = true; window.clearInterval(timer); });
        panel.addEventListener("focusout", () => { paused = false; restartTimer(); });
      }
      layers[0].style.backgroundImage = bannerBackdrop(banners[0]);
      layers[0].dataset.ready = "true";
      layers[0].style.transform = "translateX(0)";
      layers[0].classList.add("is-visible");
      paintCopy(banners[0]);
      restartTimer();

      const refreshActiveBackdrop = () => {
        if (layers[activeLayer] && banners[current]) {
          layers[activeLayer].style.backgroundImage = bannerBackdrop(banners[current]);
        }
      };
      if (typeof mobileMedia.addEventListener === "function") mobileMedia.addEventListener("change", refreshActiveBackdrop);
      else if (typeof mobileMedia.addListener === "function") mobileMedia.addListener(refreshActiveBackdrop);
    }
    load();
  }

  function setupSocialShortcut() {
    const shortcut = document.querySelector(".hfd-social-shortcut");
    const toggle = shortcut && shortcut.querySelector(".hfd-social-main");
    if (!shortcut || !toggle) return;
    const setOpen = open => {
      shortcut.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", String(open));
    };
    toggle.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(!shortcut.classList.contains("is-open"));
    });
    document.addEventListener("click", event => {
      if (!shortcut.contains(event.target)) setOpen(false);
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") setOpen(false);
    });
  }

  window.addEventListener("hfd:products-loading", () => {
    window.HFD_MOTION?.skeleton?.("#category-products", { count: 6, timeout: 6000 });
  });
  window.addEventListener("hfd:products-updated", () => {
    window.HFD_MOTION?.clearSkeleton?.("#category-products");
  });
  window.addEventListener("hfd:products-load-error", () => {
    window.HFD_MOTION?.clearSkeleton?.("#category-products");
  });
  window.addEventListener("hfd:categories-updated", () => {
    renderHomeCategories();
    setupCollectionRendering();
    setupTopSelling();
  });
  window.addEventListener("hfd:products-updated", () => {
    products = window.HFD_PRODUCTS || [];
    setupCollectionRendering();
    setupTopSelling();
    if (document.querySelector("[data-cart-items]")) setupCartPage();
    if (document.querySelector("[data-checkout-items]")) setupCheckoutPage();
    const detailPage = document.querySelector("[data-product-detail]");
    if (detailPage && detailPage.dataset.productInitialized !== "true") setupProductPage();
    else refreshProductPageFromCatalogue();
  });
  window.addEventListener("hfd:products-load-error", event => {
    console.error("HFD catalogue unavailable:", event.detail?.message || "Unknown Supabase error");
    const grids = document.querySelectorAll("#category-products, #top-selling-products, [data-related-products]");
    grids.forEach(grid => { grid.innerHTML = `<p class="empty-state">Products are temporarily unavailable. Please try again later.</p>`; });
  });
  window.addEventListener("hfd:cart-updated", () => updateCartCount());
  window.addEventListener("hfd:wishlist-updated", () => { const grid=document.querySelector("[data-wishlist-grid]"); if(grid){ const items=readWishlist().map(productById).filter(Boolean); grid.innerHTML=items.map(productCard).join(""); const empty=document.querySelector("[data-empty-wishlist]"); if(empty) empty.hidden=items.length>0; } updateWishlistCount(); });

  document.addEventListener("DOMContentLoaded", () => {
    setupNavigation();
    setupHeroSlideshow();
    setupSearch();
    updateCartCount();
    updateAccountLink();
    setupWishlist();
    setupChatbot();
    setupSocialShortcut();
    setupCollectionRendering();
    setupTopSelling();
    renderHomeCategories();
    setupProductPage();
    setupCartPage();
    setupCheckoutPage();
    setupDemoForms();
  });
})();
