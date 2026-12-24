/* HFD shared storefront shell.
   Adds a consistent premium navigation, the global "Shop by items" hierarchy,
   visual-search entry points, admin-only navigation, social icons and a page
   loading state. The static HTML remains fully usable if this script fails. */
(() => {
  "use strict";

  // Child collections with a dedicated standalone page.
  const DEDICATED = {
    "poufs": "poufs.html",
    "sofa": "sofa.html",
    "arm-chair": "arm-chair.html",
    "dining-chair": "dining-chair.html",
    "ottomans": "ottomans.html",
    "bench": "bench.html",
    "beds": "bed.html",
    "bed": "bed.html",
    "nightstands": "nightstand.html",
    "nightstand": "nightstand.html",
    "console": "console.html",
    "side-table": "side-table.html",
    "coffee-table": "coffee-table.html",
    "dining-table": "dining-table.html",
    "table-lamp": "table-lamp.html",
    "vases-pots": "vases-pots.html"
  };

  // The exact HFD "Shop by items" hierarchy comes from the shared catalogue,
  // which is also used by the admin forms and the server validation. This keeps
  // the storefront from inventing a different taxonomy.
  const CATALOGUE = window.HFD_CATEGORY_CATALOGUE || null;
  const STATIC_TREE = (CATALOGUE ? CATALOGUE.CATEGORY_TREE : []).map(category => ({
    slug: category.slug,
    name: category.name,
    href: DEDICATED[category.slug] || ("shop.html?category=" + encodeURIComponent(category.slug)),
    children: category.subcategories.map(sub => ({
      slug: sub.slug,
      name: sub.name,
      href: DEDICATED[sub.slug] || ("shop.html?category=" + encodeURIComponent(category.slug) + "&subcategory=" + encodeURIComponent(sub.slug))
    }))
  }));

  // Collection pages that belong to a parent category, used for active state.
  const PAGE_PARENT = {
    "seating": "seating",
    "poufs": "seating", "sofa": "seating", "arm-chair": "seating",
    "dining-chair": "seating", "ottomans": "seating", "bench": "seating",
    "bedrooms": "bedrooms", "bedroom": "bedrooms", "bed": "bedrooms",
    "beds": "bedrooms", "nightstand": "bedrooms", "nightstands": "bedrooms",
    "children-bedrooms": "bedrooms",
    "tv-units": "tv-units", "tv-unit": "tv-units",
    "mirrors": "mirrors", "mirror": "mirrors",
    "tables": "tables", "table": "tables", "console": "tables",
    "side-table": "tables", "coffee-table": "tables", "dining-table": "tables",
    "dining-room": "tables",
    "side-boards": "side-boards",
    "decoration": "decoration", "table-lamp": "decoration",
    "vases-pots": "decoration", "lighting": "decoration", "accessories": "decoration",
    "living-room": "seating", "outdoor": "seating"
  };

  const currentFile = () => (window.location.pathname.split("/").pop() || "index.html").toLowerCase();
  const currentPage = () => String(document.body?.dataset?.page || "").toLowerCase();
  const currentParent = () => {
    const page = currentPage();
    return PAGE_PARENT[page] || (STATIC_TREE.some(c => c.slug === page) ? page : "");
  };
  const params = () => new URLSearchParams(window.location.search);
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
  const slugify = value => String(value || "").toLowerCase().trim()
    .replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>';
  const CAMERA_ICON = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14 4h-4L8.5 6H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.5L14 4Z"/><circle cx="12" cy="12.5" r="3.2"/></svg>';
  const CHEVRON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>';
  const FACEBOOK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z"/></svg>';

  function categoryTree() {
    const dbCategories = Array.isArray(window.HFD_CATEGORIES)
      ? window.HFD_CATEGORIES.filter(category => category && category.is_active !== false)
      : [];
    if (!dbCategories.length) return STATIC_TREE;
    const dbSubs = Array.isArray(window.HFD_SUBCATEGORIES) ? window.HFD_SUBCATEGORIES : [];
    const byOrder = (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0)
      || String(a.name || "").localeCompare(String(b.name || ""));
    return [...dbCategories].sort(byOrder).map(category => {
      const slug = String(category.slug || slugify(category.name)).toLowerCase();
      return {
        ...category,
        slug,
        href: DEDICATED[slug] || ("shop.html?category=" + encodeURIComponent(slug)),
        children: dbSubs
          .filter(sub => sub && sub.category_id === category.id && sub.is_active !== false)
          .sort(byOrder)
          .map(sub => {
            const subSlug = String(sub.slug || slugify(sub.name)).toLowerCase();
            return {
              ...sub,
              slug: subSlug,
              href: DEDICATED[subSlug] || ("shop.html?category=" + encodeURIComponent(slug) + "&subcategory=" + encodeURIComponent(subSlug)),
              categorySlug: slug
            };
          })
      };
    });
  }

  function hrefFor(node, parentSlug = "") {
    if (node.href) return node.href;
    const categorySlug = node.categorySlug || "";
    if (categorySlug) {
      return "shop.html?category=" + encodeURIComponent(categorySlug) + "&subcategory=" + encodeURIComponent(node.slug);
    }
    // A child without its own dedicated page filters the parent collection by
    // its item slug, so every hierarchy link always lands on real products.
    if (parentSlug) {
      return "shop.html?category=" + encodeURIComponent(parentSlug) + "&subcategory=" + encodeURIComponent(node.slug);
    }
    return DEDICATED[node.slug] || ("shop.html?category=" + encodeURIComponent(node.slug));
  }

  function activeContext() {
    const query = params();
    return {
      page: currentPage(),
      parent: currentParent(),
      category: String(query.get("category") || "").toLowerCase(),
      subcategory: String(query.get("subcategory") || "").toLowerCase(),
      file: currentFile().replace(/\.html$/, "")
    };
  }

  function isCategoryActive(node, context) {
    return node.slug === context.category || node.slug === context.parent || node.slug === context.file;
  }

  function renderTreeMarkup(tree, context) {
    return tree.map(node => {
      const active = isCategoryActive(node, context);
      const children = Array.isArray(node.children) ? node.children : [];
      const subMarkup = children.map(child => {
        const childActive = child.slug === context.subcategory || child.slug === context.file;
        return `<a class="hfd-shopby-sub${childActive ? " is-active" : ""}" href="${escapeHTML(hrefFor(child, node.slug))}"${childActive ? ' aria-current="page"' : ""}>${escapeHTML(child.name)}</a>`;
      }).join("");
      return `<details class="hfd-shopby-branch${active ? " is-active" : ""}"${active && children.length ? " open" : ""}>
        <summary><span>${escapeHTML(node.name)}</span>${CHEVRON_ICON}</summary>
        <div class="hfd-shopby-links">
          <a class="hfd-shopby-all-link${active && !context.subcategory ? " is-active" : ""}" href="${escapeHTML(hrefFor(node))}"${active && !context.subcategory ? ' aria-current="page"' : ""}>All ${escapeHTML(node.name)}</a>
          ${subMarkup}
        </div>
      </details>`;
    }).join("");
  }

  function buildShopByDrawer() {
    document.querySelectorAll(".hfd-shopby-drawer,.hfd-shopby-tab,.hfd-shopby-scrim").forEach(node => node.remove());
  }

  function refreshShopByDrawer() {
    const tree = document.querySelector(".hfd-shopby-drawer .hfd-shopby-tree");
    if (tree) tree.innerHTML = renderTreeMarkup(categoryTree(), activeContext());
  }

  function enhanceHeader() {
    const inner = document.querySelector(".site-header .header-inner");
    if (!inner) return;

    // Global search layout: [search icon] [text input] [camera icon].
    // hfd-shell loads before store.js, so the dialog and visual-search button
    // are both present before store.js binds its handlers.
    const search = inner.querySelector("[data-search-open]");
    if (search) {
      let group = search.closest(".header-search-group");
      if (!group) {
        group = document.createElement("div");
        group.className = "header-search-group";
        search.parentNode.insertBefore(group, search);
        group.appendChild(search);
      }
      search.classList.add("header-search-icon");
      search.innerHTML = SEARCH_ICON;
      search.setAttribute("aria-label", "Open product search");

      let input = group.querySelector(".header-search-input");
      if (!input) {
        input = document.createElement("input");
        input.type = "search";
        input.className = "header-search-input";
        input.placeholder = "Search HFD…";
        input.setAttribute("aria-label", "Search products");
        input.setAttribute("autocomplete", "off");
        input.setAttribute("enterkeyhint", "search");
        const submitInlineSearch = () => {
          const query = input.value.trim();
          if (!query) { search.click(); return; }
          window.location.href = "shop.html?q=" + encodeURIComponent(query);
        };
        input.addEventListener("keydown", event => {
          if (event.key === "Enter") { event.preventDefault(); submitInlineSearch(); }
        });
        // Opening the full dialog after typing carries the query across.
        search.addEventListener("click", () => {
          const dialogInput = document.querySelector("#hfd-site-search");
          if (dialogInput && input.value.trim()) {
            window.setTimeout(() => {
              dialogInput.value = input.value.trim();
              dialogInput.dispatchEvent(new Event("input"));
            }, 0);
          }
        });
      }

      let camera = group.querySelector("[data-visual-search-open]");
      if (!camera) {
        camera = document.createElement("button");
        camera.type = "button";
        camera.className = "nav-camera-button";
        camera.setAttribute("data-visual-search-open", "");
        camera.setAttribute("aria-label", "Search by image with HFD visual search");
        camera.innerHTML = CAMERA_ICON;
      }

      // Keep the required visual order even if the page already contained part
      // of the group: icon, then the text field, then the camera.
      [search, input, camera].forEach(node => group.appendChild(node));
    }

    // Curate the primary navigation. The legacy per-product dropdown links stay
    // available in the shop-by-items hierarchy; the header carries the brand journey.
    const nav = inner.querySelector(".nav");
    if (nav) {
      const primary = [
        ["index.html", "Home"],
        ["shop.html", "Shop"],
        ["hfd-designer.html", "HFD Designer"],
        ["about.html", "About"],
        ["contact.html", "Contact"]
      ];
      const file = currentFile();
      const page = currentPage();
      const primaryMarkup = primary.map(([href, label]) => {
        const isCurrent = href === file || (href === "shop.html" && (page === "shop" || !!currentParent()));
        return `<a href="${href}"${isCurrent ? ' class="active" aria-current="page"' : ""}>${label}</a>`;
      }).join("");
      nav.innerHTML = primaryMarkup;
      const mobileNav = inner.querySelector(".mobile-nav");
      if (mobileNav) mobileNav.innerHTML = primaryMarkup;
    }

    // Accessible names for the live counters.
    inner.querySelectorAll(".wishlist-header").forEach(link => {
      if (!link.getAttribute("aria-label")) link.setAttribute("aria-label", "Favorites");
    });
    inner.querySelectorAll(".cart-link").forEach(link => {
      if (!link.getAttribute("aria-label")) link.setAttribute("aria-label", "Shopping cart");
    });
  }

  function syncAdminNavigation() {
    let user = null;
    try { user = JSON.parse(localStorage.getItem("hfd-current-user") || "null"); } catch { user = null; }
    const isAdmin = String(user?.role || "").toLowerCase() === "admin";
    document.querySelectorAll(".header-actions").forEach(actions => {
      const existing = actions.querySelector("[data-admin-link]");
      if (isAdmin && !existing) {
        const link = document.createElement("a");
        link.href = "admin.html";
        link.className = "admin-header-link";
        link.setAttribute("data-admin-link", "");
        link.textContent = "Admin";
        const account = actions.querySelector("[data-account-link]");
        if (account) actions.insertBefore(link, account);
        else actions.prepend(link);
      } else if (!isAdmin && existing) {
        existing.remove();
      }
    });
  }

  function enhanceSocialIcons() {
    // All official URLs and phone numbers live in assets/js/hfd-social.js.
    const social = window.HFD_SOCIAL;
    if (social && typeof social.initialize === "function") social.initialize(document);
    document.querySelectorAll(".hfd-social-links").forEach(list => {
      if (list.querySelector('[data-hfd-social="facebook"], [data-hfd-facebook]')) return;
      const entry = social && typeof social.get === "function" ? social.get("facebook") : null;
      if (!entry) return;
      const link = document.createElement("a");
      link.setAttribute("data-hfd-social", "facebook");
      link.innerHTML = FACEBOOK_ICON;
      list.appendChild(link);
      if (typeof social.initialize === "function") social.initialize(list);
    });
  }

  function enhanceCategorySidebar() {
    const layout = document.querySelector(".shop-layout");
    if (!layout) return;
    const aside = layout.querySelector(".filters");
    if (!aside) return;

    Array.from(aside.querySelectorAll(".filter-group")).forEach(group => {
      const heading = group.querySelector("h3");
      if (heading && /^shop by category$/i.test(heading.textContent.trim())) group.remove();
    });

    let group = Array.from(aside.querySelectorAll(".filter-group"))
      .find(node => node.querySelector('a[href="bedroom.html"]') || node.classList.contains("hfd-cat-group"));
    if (!group) {
      group = document.createElement("div");
      group.className = "filter-group";
      aside.insertBefore(group, aside.firstChild);
    }
    group.classList.add("hfd-cat-group");
    group.innerHTML = `
      <h3>Shop by items</h3>
      <nav class="hfd-cat-nav hfd-shopby-tree" aria-label="Furniture categories">${renderTreeMarkup(categoryTree(), activeContext())}</nav>
      <a class="hfd-cat-all" href="shop.html">Shop all furniture &nearr;</a>`;

    // Dedicated mobile toggle so the sidebar collapses cleanly on small screens.
    if (!aside.querySelector(".hfd-cat-toggle")) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "hfd-cat-toggle";
      toggle.setAttribute("aria-expanded", "false");
      toggle.innerHTML = `<span>Shop by items</span>${CHEVRON_ICON}`;
      toggle.addEventListener("click", () => {
        const open = aside.classList.toggle("is-open");
        toggle.setAttribute("aria-expanded", String(open));
      });
      aside.insertBefore(toggle, aside.firstChild);
    }

    aside.classList.add("hfd-cat-sidebar");
  }

  function refreshCategorySidebar() {
    const nav = document.querySelector(".shop-layout .hfd-cat-group .hfd-shopby-tree");
    if (nav) nav.innerHTML = renderTreeMarkup(categoryTree(), activeContext());
  }

  function setupPageLoader() {
    if (document.querySelector(".hfd-page-loader")) return;
    const loader = document.createElement("div");
    loader.className = "hfd-page-loader";
    loader.setAttribute("role", "status");
    loader.setAttribute("aria-live", "polite");
    loader.setAttribute("aria-label", "Loading HFD page");
    loader.innerHTML = '<div class="hfd-page-loader__mark">HFD</div><div class="hfd-page-loader__bar"><span></span></div><small>Home Furniture Designs</small>';
    document.body.appendChild(loader);

    let hidden = false;
    const hide = () => {
      if (hidden) return;
      hidden = true;
      loader.classList.add("is-hidden");
      window.setTimeout(() => loader.remove(), 450);
    };
    if (document.readyState === "complete") hide();
    else window.addEventListener("load", hide, { once: true });
    // Never trap the page behind the loading state if a third-party asset stalls.
    window.setTimeout(hide, 7000);

    const showForNavigation = () => {
      if (hidden) {
        hidden = false;
        document.body.appendChild(loader);
        loader.classList.remove("is-hidden");
      }
      loader.classList.add("is-navigating");
    };
    document.addEventListener("click", event => {
      const anchor = event.target.closest("a[href]");
      if (!anchor) return;
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      let url;
      try { url = new URL(anchor.href, location.href); } catch { return; }
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
      if (/^mailto:|^tel:|^javascript:/i.test(anchor.getAttribute("href") || "")) return;
      showForNavigation();
    }, true);
  }

  function bindCountAnimations() {
    const bump = selector => {
      document.querySelectorAll(selector).forEach(node => {
        node.classList.remove("is-bump");
        // Force a reflow so the animation can restart on rapid updates.
        void node.offsetWidth;
        node.classList.add("is-bump");
      });
    };
    ["hfd:cart-updated", "hfd:cart-changed"].forEach(name => window.addEventListener(name, () => bump("[data-cart-count]")));
    ["hfd:wishlist-updated", "hfd:wishlist-changed"].forEach(name => window.addEventListener(name, () => bump("[data-wishlist-count]")));
    document.addEventListener("click", event => {
      if (event.target.closest("[data-wishlist-toggle]")) {
        window.setTimeout(() => bump("[data-wishlist-count]"), 40);
      }
    }, true);
  }

  function bindVisualSearchEntryPoints() {
    // store.js owns the search dialog. When the dialog already exists we can
    // open it and reveal the camera menu; event delegation covers late mounts.
    document.addEventListener("click", event => {
      const trigger = event.target.closest("[data-visual-search-open]");
      if (!trigger) return;
      event.preventDefault();
      const searchTrigger = document.querySelector("[data-search-open]");
      if (searchTrigger) searchTrigger.click();
      window.setTimeout(() => {
        const camera = document.querySelector(".hfd-visual-search-trigger");
        if (camera && camera.getAttribute("aria-expanded") !== "true") camera.click();
      }, 0);
    });
  }

  function refreshCategories() {
    refreshShopByDrawer();
    refreshCategorySidebar();
  }

  // Exact display names for every hierarchy page. Legacy room pages remain
  // reachable, but their heading, breadcrumb and title now use the canonical
  // Shop by Items taxonomy.
  const CHILD_ALIAS = { bed: "beds", nightstand: "nightstands" };
  const PARENT_PAGES = new Set([
    "seating", "bedrooms", "bedroom", "children-bedrooms", "tv-units", "tv-unit",
    "mirrors", "mirror", "tables", "table", "dining-room", "side-boards",
    "decoration", "lighting", "accessories", "living-room", "outdoor"
  ]);

  function hierarchyInfo(page) {
    const parentSlug = PAGE_PARENT[page];
    if (!parentSlug) return null;
    const parent = STATIC_TREE.find(category => category.slug === parentSlug);
    if (!parent) return null;
    if (PARENT_PAGES.has(page)) return { parent, child: null };
    const childSlug = CHILD_ALIAS[page] || page;
    const child = (parent.children || []).find(item => item.slug === childSlug);
    return { parent, child: child || null };
  }

  function enhanceHierarchyPage() {
    // Dedicated collection pages carry a legacy shared body[data-page] (for
    // example every seating child says "living-room"). The filename is the
    // reliable key, so prefer it whenever it maps to the hierarchy.
    const filePage = currentFile().replace(/\.html$/, "");
    const page = PAGE_PARENT[filePage] ? filePage : (currentPage() || filePage);
    const info = hierarchyInfo(page);
    if (!info) return;
    const selected = params().get("subcategory");
    let label = info.child ? info.child.name : info.parent.name;
    let isChild = Boolean(info.child);
    if (selected) {
      const chosen = (info.parent.children || []).find(item => item.slug === selected);
      if (chosen) { label = chosen.name; isChild = true; }
    }
    document.querySelectorAll(".page-heading h1").forEach(heading => { heading.textContent = label; });
    const crumbs = document.querySelector(".breadcrumbs");
    if (crumbs) {
      const parts = ['<a href="index.html">Home</a>'];
      parts.push('<a href="' + escapeHTML(info.parent.href) + '">' + escapeHTML(info.parent.name) + "</a>");
      if (isChild) parts.push("<span>" + escapeHTML(label) + "</span>");
      crumbs.innerHTML = parts.join(" / ");
    }
    if (/HFD Home Furniture Designs/i.test(document.title)) {
      document.title = label + " | HFD Home Furniture Designs";
    }
  }

  function enhanceFooterExplore() {
    const links = STATIC_TREE
      .map(category => '<a href="' + escapeHTML(category.href) + '">' + escapeHTML(category.name) + "</a>")
      .join("<br>");
    document.querySelectorAll(".site-footer h4").forEach(heading => {
      if (String(heading.textContent || "").trim().toLowerCase() !== "explore") return;
      const box = heading.parentElement;
      if (!box) return;
      box.innerHTML = "<h4>Explore</h4><p>" + links + "</p>";
    });
  }

  function loadMusicPlayer() {
    if (document.querySelector("[data-hfd-music-player]")) return;
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = new URL("assets/css/music-player.css", document.baseURI).href;
    document.head.appendChild(stylesheet);
    const script = document.createElement("script");
    script.src = new URL("assets/js/music-player.js", document.baseURI).href;
    script.async = true;
    document.head.appendChild(script);
  }

  function enableSafeAreaViewport() {
    const viewport = document.querySelector('meta[name="viewport"]');
    if (!viewport) return;
    const content = viewport.getAttribute("content") || "width=device-width, initial-scale=1";
    if (/\bviewport-fit\s*=/i.test(content)) return;
    viewport.setAttribute("content", `${content.replace(/,\s*$/, "")}, viewport-fit=cover`);
  }

  function loadMotionEnhancements() {
    if (window.HFD_MOTION || document.querySelector("script[data-hfd-motion]")) return;
    const script = document.createElement("script");
    script.src = "assets/js/hfd-motion.js";
    script.dataset.hfdMotion = "";
    script.defer = true;
    document.head.appendChild(script);
  }

  function boot() {
    enableSafeAreaViewport();
    enhanceHeader();
    enhanceSocialIcons();
    buildShopByDrawer();
    enhanceCategorySidebar();
    enhanceHierarchyPage();
    enhanceFooterExplore();
    syncAdminNavigation();
    setupPageLoader();
    loadMusicPlayer();
    bindCountAnimations();
    bindVisualSearchEntryPoints();
    loadMotionEnhancements();
    window.addEventListener("hfd:account-updated", syncAdminNavigation);
    window.addEventListener("hfd:categories-updated", refreshCategories);
    window.addEventListener("hfd:products-updated", refreshCategories);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
