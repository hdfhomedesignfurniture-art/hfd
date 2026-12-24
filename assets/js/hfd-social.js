/* HFD official social channels.
   This file is the single source of truth for the HFD Facebook, Instagram and
   WhatsApp links. Pages author anchors with data-hfd-social="<key>" and no
   hardcoded URL; this script applies the official link, external target and
   accessible label at runtime. Updating an account only requires changing the
   values below. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HFD_SOCIAL = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LINKS = {
    facebook: {
      key: "facebook",
      label: "Facebook",
      url: "https://web.facebook.com/homefurnituredesign1",
      ariaLabel: "HFD on Facebook"
    },
    instagram: {
      key: "instagram",
      label: "Instagram",
      url: "https://www.instagram.com/hfdhomefurnituredesign/",
      ariaLabel: "HFD on Instagram"
    },
    whatsapp: {
      key: "whatsapp",
      label: "WhatsApp Sales & Support",
      shortLabel: "Sales & Support · +20 104 361 1502",
      number: "201043611502",
      display: "+20 104 361 1502",
      url: "https://wa.me/201043611502",
      ariaLabel: "WhatsApp HFD Sales & Support on +20 104 361 1502"
    }
  };

  // Accept both the authored keys above and short aliases used by older markup.
  const ALIASES = {
    facebook: "facebook",
    fb: "facebook",
    instagram: "instagram",
    ig: "instagram",
    whatsapp: "whatsapp",
    "whatsapp-sales": "whatsapp",
    sales: "whatsapp",
    "whatsapp-support": "whatsapp",
    support: "whatsapp"
  };

  function links() {
    return Object.values(LINKS);
  }

  function get(key) {
    return LINKS[ALIASES[String(key || "").toLowerCase()] || key] || null;
  }

  function byPlatform(platform) {
    return links().filter(link => link.key.split("-")[0] === platform);
  }

  function apply(anchor, entry) {
    if (!anchor || !entry) return false;
    anchor.href = entry.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.setAttribute("aria-label", entry.ariaLabel);
    anchor.dataset.hfdLabel = entry.shortLabel || entry.label;
    anchor.dataset.hfdSocialReady = "true";
    return true;
  }

  function initialize(scope) {
    const rootNode = scope || (typeof document !== "undefined" ? document : null);
    if (!rootNode || typeof rootNode.querySelectorAll !== "function") return 0;
    let applied = 0;
    rootNode.querySelectorAll("[data-hfd-social]").forEach(anchor => {
      if (apply(anchor, get(anchor.dataset.hfdSocial))) applied += 1;
    });
    return applied;
  }

  function boot() {
    initialize(document);
    // Some widgets are built after DOMContentLoaded. A lightweight observer
    // keeps any later-rendered social anchors on the same central config.
    if (typeof MutationObserver === "function" && document.body) {
      let scheduled = false;
      const observer = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        window.requestAnimationFrame(() => {
          scheduled = false;
          initialize(document);
        });
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  return { LINKS, links, get, byPlatform, initialize };
});
