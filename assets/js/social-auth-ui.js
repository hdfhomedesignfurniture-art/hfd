/* HFD social sign-in controls.
   Shows honest, actionable feedback when Supabase OAuth is not enabled yet.
   Provider secrets live only in the Supabase dashboard, never in this file. */
(() => {
  "use strict";

  const labels = { google: "Google", facebook: "Facebook" };

  function notify(message, type) {
    if (window.toast) return window.toast(message, type || "error");
    const node = document.querySelector(".toast");
    if (node) {
      node.textContent = message;
      node.classList.add("show", "toast--error");
      window.setTimeout(() => node.classList.remove("show"), 6000);
    } else {
      console.warn(message);
    }
  }

  function friendlyError(provider, error) {
    const label = labels[provider] || "Social";
    const raw = String(error?.message || error || "").trim();
    const text = raw.toLowerCase();
    if (text.includes("provider is not enabled") || text.includes("unsupported provider")) {
      return label + " sign-in is not enabled for this HFD project yet. Enable it in Supabase under Authentication → Providers.";
    }
    if (text.includes("redirect") && (text.includes("not allowed") || text.includes("invalid"))) {
      return label + " sign-in redirect is not allowed. Add this site's account URL to the Supabase redirect allow-list.";
    }
    if (text.includes("feature is currently unavailable")) {
      return label + " sign-in is currently unavailable. The provider needs to be configured in Supabase and its developer console.";
    }
    if (text.includes("popup") && text.includes("blocked")) {
      return "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
    }
    if (text.includes("network") || text.includes("failed to fetch")) {
      return "Could not reach the sign-in service. Check your connection and try again.";
    }
    return raw || (label + " sign-in could not be completed. Please try email and password instead.");
  }

  document.querySelectorAll("[data-social-auth]").forEach(button => button.addEventListener("click", async () => {
    const provider = String(button.getAttribute("data-social-auth") || "").toLowerCase();
    if (!window.HFD_AUTH || typeof window.HFD_AUTH.oauth !== "function") {
      notify("Social sign-in is not active yet: the secure account service is not configured.", "error");
      return;
    }
    const original = button.innerHTML;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.innerHTML = '<span class="social-auth-icon" aria-hidden="true">…</span><span>Connecting…</span>';
    try {
      await window.HFD_AUTH.oauth(provider);
      // Supabase redirects the browser. If it does not, the visitor can retry.
      window.setTimeout(() => {
        if (!document.hidden) {
          button.disabled = false;
          button.removeAttribute("aria-busy");
          button.innerHTML = original;
          notify("The sign-in window did not open. Allow pop-ups for this site, or use your email and password.", "warning");
        }
      }, 4000);
    } catch (error) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.innerHTML = original;
      notify(friendlyError(provider, error), "error");
    }
  }));
})();
