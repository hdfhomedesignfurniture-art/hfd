/* HFD Supabase integration. Browser key is publishable; enforce the supplied RLS migration. */
(() => {
  "use strict";
  const cfg = window.HFD_SUPABASE_CONFIG || {};
  const publishableKey = cfg.publishableKey || cfg.anonKey || cfg.publishable_key;
  if (!window.supabase || !cfg.url || !publishableKey) {
    window.HFD_BACKEND_READY = false;
    return;
  }
  const client = window.supabase.createClient(cfg.url, publishableKey);
  window.HFD_SUPABASE = client;
  window.HFD_BACKEND_READY = true;
  const catalogue = window.HFD_CATEGORY_CATALOGUE || null;

  const toast = message => {
    const node = document.querySelector(".toast");
    if (node) {
      node.textContent = message;
      node.classList.add("show");
      setTimeout(() => node.classList.remove("show"), 3500);
    }
  };
  // Build redirect URLs relative to the page that is actually deployed. This
  // keeps auth working on the root domain, GitHub Pages subpaths, and localhost.
  const absolutePage = page => new URL(page, document.baseURI || location.href).href;

  const normalizeImages = p => {
    const imgs = Array.isArray(p.images) ? p.images.filter(Boolean) : [];
    // A product created with only colour-specific photography should still show
    // that product's own first colour image, never another product's image.
    const variants = Array.isArray(p.attributes?.color_variants) ? p.attributes.color_variants : [];
    const firstVariant = variants.find(variant => variant?.active !== false && variant?.image);
    const main = p.image_url || imgs[0] || String(firstVariant?.image || "");
    const all = imgs.length ? imgs : (main ? [main] : []);
    return { image: main, images: all.slice(0, 6), fallbackImage: p.attributes?.fallbackImage || main || all[0] || "",
      fallbackImages: Array.isArray(p.attributes?.fallbackImages) ? p.attributes.fallbackImages : [] };
  };

  const prettify = value => String(value || "").replace(/[-_]+/g, " ").replace(/\b\w/g, char => char.toUpperCase()).trim();
  const slugify = value => String(value || "").toLowerCase().trim()
    .replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const legacySizeText = (value, unit) => {
    if (value === undefined || value === null || value === "") return "";
    const numeric = Number(value);
    const shown = Number.isFinite(numeric) ? String(Number(numeric.toFixed(2))) : String(value);
    return (shown + " " + String(unit || "CM")).trim();
  };

  const mapProduct = p => {
    const media = normalizeImages(p);
    const attrs = p.attributes || {};
    const sizeUnit = ["CM","M"].includes(String(p.size_unit || attrs.size_unit || "").toUpperCase()) ? String(p.size_unit || attrs.size_unit).toUpperCase() : "CM";
    const sizeText = String(p.size_text || attrs.size_text || "").trim() || legacySizeText(p.size_value, sizeUnit);
    return {
      id:p.id, sku:p.sku || attrs.sku || "", name:p.name, category:p.category || "",
      categoryName: catalogue?.resolveCategory(p.category)?.name || attrs.categoryName || prettify(p.category) || "Collection",
      subcategoryName: catalogue?.findSubcategory(p.category, attrs.subcategory)?.name || "",
      categoryId:p.category_id || "", subcategoryId:p.subcategory_id || "",
      price:Number(p.price || 0), desc:p.description || "", ...media,
      colors:Array.isArray(attrs.colors) ? attrs.colors : [],
      colorVariants: (Array.isArray(attrs.color_variants) ? attrs.color_variants : []).map(variant => ({
        name: String(variant?.name || "").trim(),
        hex: /^#[0-9a-f]{6}$/i.test(String(variant?.hex || "")) ? String(variant.hex) : "",
        sku: String(variant?.sku || "").trim(),
        image: String(variant?.image || "").trim(),
        images: Array.isArray(variant?.images) ? variant.images.map(value => String(value || "").trim()).filter(Boolean) : [],
        active: variant?.active !== false
      })).filter(variant => variant.name),
      sizes:Array.isArray(attrs.sizes) ? attrs.sizes : [],
      // Individual size variations keep their own dimensions and price. The
      // native column is used after the size-variants migration; attributes
      // remain the backward-compatible store while it has not been applied.
      sizeVariants: ((Array.isArray(p.size_variants) && p.size_variants.length ? p.size_variants
        : (Array.isArray(attrs.size_variants) ? attrs.size_variants : []))).map((variant, index) => ({
        id: String(variant?.id || ("size-" + (index + 1))),
        label: String(variant?.label || variant?.name || "").trim(),
        width_cm: variant?.width_cm === undefined || variant?.width_cm === null || variant?.width_cm === "" ? null : Number(variant.width_cm),
        depth_cm: variant?.depth_cm === undefined || variant?.depth_cm === null || variant?.depth_cm === "" ? null : Number(variant.depth_cm),
        height_cm: variant?.height_cm === undefined || variant?.height_cm === null || variant?.height_cm === "" ? null : Number(variant.height_cm),
        price: Number(variant?.price ?? p.price ?? 0),
        available: variant?.available !== false
      })).filter(variant => variant.label),
      subcategory:attrs.subcategory || "", stock:attrs.stock === undefined || attrs.stock === null ? null : Number(attrs.stock),
      sizeUnit,
      sizeValue:p.size_value === undefined || p.size_value === null || p.size_value === "" ? null : Number(p.size_value),
      sizeText,
      currency:p.currency || "EGP", attributes:attrs, is_active:p.is_active !== false,
      is_featured:attrs.is_featured === true, tag:attrs.tag || "", oldPrice:attrs.oldPrice || null,
      createdAt:p.created_at || ""
    };
  };

  let categories = [];
  let subcategories = [];

  function applyCategoryNames() {
    const categoryById = new Map(categories.map(c => [c.id, c]));
    const categoryBySlug = new Map(categories.map(c => [String(c.slug || "").toLowerCase(), c]));
    const subById = new Map(subcategories.map(s => [s.id, s]));
    const subBySlug = new Map(subcategories.map(s => [String(s.slug || "").toLowerCase(), s]));
    (window.HFD_PRODUCTS || []).forEach(product => {
      const category = categoryById.get(product.categoryId) || categoryBySlug.get(String(product.category || "").toLowerCase());
      if (category) product.categoryName = category.name;
      const subKey = String(product.attributes?.subcategory || product.subcategory || "").toLowerCase();
      const subcategory = subById.get(product.subcategoryId) || subBySlug.get(subKey);
      if (subcategory) product.subcategoryName = subcategory.name;
    });
  }

  // Convert the central `category` rows into the lightweight shapes used by the
  // shared storefront shell and admin form. The row itself remains the source of
  // truth; these arrays only expose its ten display slots and metadata.
  function categoryRowsToState(rows) {
    const nextCategories = [];
    const nextSubcategories = [];
    (Array.isArray(rows) ? rows : []).forEach(row => {
      if (!row) return;
      const id = row.id;
      const name = String(row.category_name || row.name || "").trim();
      if (!id || !name) return;
      const slug = String(row.slug || slugify(name)).toLowerCase();
      nextCategories.push({
        id, name, category_name: name, slug,
        description: row.description || "", image_url: row.image_url || "",
        sort_order: Number(row.sort_order || 0), is_active: row.is_active !== false
      });
      const entries = Array.isArray(row.subcategory_ids) ? row.subcategory_ids.filter(Boolean) : [];
      if (entries.length) {
        entries.forEach((entry, index) => {
          const subName = String(entry.name || "").trim();
          if (!subName) return;
          nextSubcategories.push({
            id: entry.id || (id + "::sub" + (index + 1)),
            name: subName,
            slug: String(entry.slug || slugify(subName)).toLowerCase(),
            category_id: id,
            description: entry.description || "",
            image_url: entry.image_url || "",
            is_active: entry.is_active !== false,
            sort_order: Number(entry.sort_order ?? index * 10)
          });
        });
      } else {
        // Compatibility fallback for a partial migration where only the ten
        // text columns exist. The database trigger normally fills the metadata.
        for (let index = 1; index <= 10; index += 1) {
          const subName = String(row["subcategory_" + index] || "").trim();
          if (!subName) continue;
          nextSubcategories.push({
            id: id + "::sub" + index,
            name: subName,
            slug: slugify(subName),
            category_id: id,
            is_active: true,
            sort_order: index * 10,
            derived: true
          });
        }
      }
    });
    return { categories: nextCategories, subcategories: nextSubcategories };
  }

  async function loadCategories() {
    let loaded = false;
    const standaloneDesignerPage = ["hfd-designer-photo", "hfd-designer-floor-plan"]
      .includes(document.body?.dataset?.page);
    if (!(catalogue && standaloneDesignerPage)) {
      try {
        // The central table is the storefront source of truth.
        const { data, error } = await client
          .from("category")
          .select("*")
          .order("sort_order", { ascending: true })
          .order("category_name", { ascending: true });
        if (!error && Array.isArray(data) && data.length) {
          window.HFD_CATEGORY_TABLE = data;
          const projected = categoryRowsToState(data);
          categories = projected.categories;
          subcategories = projected.subcategories;
          loaded = true;
        }
      } catch (error) {
        console.warn("HFD central category table unavailable:", error.message);
      }

      if (!loaded) {
        // Compatibility fallback for a database where the central table has not
        // been applied yet. Real category rows win; otherwise the shared
        // catalogue supplies the exact seven fixed collections.
        try {
          const { data, error } = await client.from("categories").select("*").order("sort_order", { ascending: true }).order("name", { ascending: true });
          if (error) throw error;
          categories = data || [];
          const { data: subs, error: subError } = await client.from("subcategories").select("*").order("sort_order", { ascending: true }).order("name", { ascending: true });
          subcategories = subError ? [] : (subs || []);
          window.HFD_CATEGORY_TABLE = [];
          loaded = Boolean(categories.length || subcategories.length);
        } catch (error) {
          categories = [];
          subcategories = [];
          window.HFD_CATEGORY_TABLE = [];
          console.warn("HFD category tables unavailable, using the shared catalogue:", error.message);
        }
      }
    }

    if (!loaded && catalogue) {
      categories = catalogue.categories();
      subcategories = catalogue.subcategories();
      loaded = true;
    }
    if (!loaded) {
      window.HFD_CATEGORIES = [];
      window.HFD_SUBCATEGORIES = [];
      console.warn("HFD categories unavailable.");
      window.dispatchEvent(new CustomEvent("hfd:categories-unavailable", { detail: { message: "Category data is unavailable." } }));
      return;
    }

    window.HFD_CATEGORIES = categories;
    window.HFD_SUBCATEGORIES = subcategories;
    applyCategoryNames();
    window.dispatchEvent(new CustomEvent("hfd:categories-updated"));
  }

  async function loadProducts() {
    window.HFD_PRODUCTS_LOADED = false;
    window.HFD_PRODUCTS = [];
    window.dispatchEvent(new CustomEvent("hfd:products-loading"));
    const {data,error} = await client.from("products").select("*").eq("is_active",true).order("created_at",{ascending:true});
    if (error) {
      window.HFD_PRODUCTS = [];
      window.HFD_PRODUCTS_LOADED = true;
      console.error("HFD products could not be loaded from Supabase:", error.message);
      window.dispatchEvent(new CustomEvent("hfd:products-load-error", {detail:{message:error.message}}));
      window.dispatchEvent(new CustomEvent("hfd:products-updated"));
      return;
    }
    window.HFD_PRODUCTS = (data || []).map(mapProduct);
    applyCategoryNames();
    window.HFD_PRODUCTS_LOADED = true;
    window.dispatchEvent(new CustomEvent("hfd:products-updated"));
  }

  const cartKey = item => [item.id, item.color || "", item.sizeVariantId || item.size_variant_id || item.size || ""].join("|");
  const normalizeCart = items => {
    const merged = new Map();
    (Array.isArray(items) ? items : []).forEach(raw => {
      const id = raw.id || raw.product_id;
      if (!id) return;
      const options = raw.selected_options || {};
      const color = String(raw.color || options.color || "").trim();
      const size = String(raw.size || options.size || "").trim();
      const sizeVariantId = String(raw.sizeVariantId || raw.size_variant_id || options.size_variant_id || "").trim();
      const key = raw.key || raw.item_key || options.key || cartKey({ id, color, size, sizeVariantId });
      const qty = Math.max(1, Math.min(99, Math.trunc(Number(raw.qty || raw.quantity || 1)) || 1));
      const number = value => {
        if (value === undefined || value === null || value === "") return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const item = {
        key, id, qty, color, size,
        sizeVariantId,
        sizeDimensions: String(raw.sizeDimensions || raw.size_dimensions || options.size_dimensions || "").trim(),
        width_cm: number(raw.width_cm ?? options.width_cm),
        depth_cm: number(raw.depth_cm ?? options.depth_cm),
        height_cm: number(raw.height_cm ?? options.height_cm),
        price: number(raw.price ?? options.unit_price)
      };
      const existing = merged.get(key);
      if (existing) existing.qty = Math.max(1, Math.min(99, existing.qty + qty));
      else merged.set(key, item);
    });
    return [...merged.values()];
  };

  let cartHasItemKey = null;
  async function detectCartKeyColumn() {
    if (cartHasItemKey !== null) return cartHasItemKey;
    const { error } = await client.from("cart_items").select("item_key").limit(1);
    cartHasItemKey = !error;
    return cartHasItemKey;
  }

  function cartOptions(item) {
    return {
      color: item.color || "",
      size: item.size || "",
      size_variant_id: item.sizeVariantId || "",
      size_dimensions: item.sizeDimensions || "",
      width_cm: item.width_cm ?? null,
      depth_cm: item.depth_cm ?? null,
      height_cm: item.height_cm ?? null,
      unit_price: item.price ?? null,
      key: item.key
    };
  }

  async function upsertCartItem(user, item) {
    const selected_options = cartOptions(item);
    if (await detectCartKeyColumn()) {
      const { error } = await client.from("cart_items").upsert({
        user_id: user.id, product_id: item.id, quantity: item.qty, item_key: item.key, selected_options
      }, { onConflict: "user_id,item_key" });
      if (!error) return true;
    }
    const { error } = await client.from("cart_items").upsert({
      user_id: user.id, product_id: item.id, quantity: item.qty, selected_options
    }, { onConflict: "user_id,product_id" });
    return !error;
  }

  async function syncCart(user) {
    if (!user) return;
    try {
      const local = normalizeCart(JSON.parse(localStorage.getItem("hfd-cart") || "[]"));
      for (const item of local) await upsertCartItem(user, item);
      const { data, error } = await client.from("cart_items").select("*").eq("user_id", user.id).order("updated_at", { ascending: true });
      if (!error && data) {
        localStorage.setItem("hfd-cart", JSON.stringify(normalizeCart(data.map(row => ({
          id: row.product_id, qty: row.quantity, selected_options: row.selected_options || {}, item_key: row.item_key
        })))));
        window.dispatchEvent(new Event("hfd:cart-updated"));
      }
    } catch (e) { console.warn("Cart sync unavailable", e); }
  }

  async function persistCart() {
    const { data: { user } } = await client.auth.getUser();
    if (!user) return;
    const cart = normalizeCart(JSON.parse(localStorage.getItem("hfd-cart") || "[]"));
    const hasItemKey = await detectCartKeyColumn();
    if (hasItemKey) {
      const keys = new Set(cart.map(item => item.key));
      const { data: existing } = await client.from("cart_items").select("item_key").eq("user_id", user.id);
      for (const row of (existing || [])) {
        if (!keys.has(row.item_key)) await client.from("cart_items").delete().eq("user_id", user.id).eq("item_key", row.item_key);
      }
      for (const item of cart) await upsertCartItem(user, item);
      return;
    }
    // Pre-migration fallback: the legacy table can store only one row per product.
    const legacy = new Map();
    cart.forEach(item => legacy.set(item.id, Math.min(99, (legacy.get(item.id) || 0) + item.qty)));
    const ids = new Set(legacy.keys());
    const { data: existing } = await client.from("cart_items").select("product_id").eq("user_id", user.id);
    for (const item of (existing || [])) {
      if (!ids.has(item.product_id)) await client.from("cart_items").delete().eq("user_id", user.id).eq("product_id", item.product_id);
    }
    for (const [id, qty] of legacy) {
      const item = cart.find(entry => entry.id === id);
      await client.from("cart_items").upsert({
        user_id: user.id, product_id: id, quantity: qty,
        selected_options: { ...cartOptions(item), key: item?.key || cartKey(item || { id }) }
      }, { onConflict: "user_id,product_id" });
    }
  }

  async function clearPurchasedCart(items) {
    const { data: { user } } = await client.auth.getUser();
    if (!user) return;
    const purchased = Array.isArray(items) ? items : [];
    const keys = [...new Set(purchased.map(item => item && item.key).filter(Boolean))];
    const ids = [...new Set(purchased.map(item => item && item.id).filter(Boolean))];
    const hasItemKey = await detectCartKeyColumn();
    if (hasItemKey && keys.length) {
      await client.from("cart_items").delete().eq("user_id", user.id).in("item_key", keys);
      return;
    }
    if (ids.length) {
      await client.from("cart_items").delete().eq("user_id", user.id).in("product_id", ids);
    }
  }

  async function syncWishlist(user) {
    if (!user) return;
    try {
      const local = JSON.parse(localStorage.getItem("hfd-wishlist") || "[]");
      if (local.length) {
        const rows = [...new Set(local)].map(product_id => ({user_id:user.id,product_id}));
        await client.from("wishlist_items").upsert(rows,{onConflict:"user_id,product_id",ignoreDuplicates:true});
      }
      const {data,error} = await client.from("wishlist_items").select("product_id").eq("user_id",user.id);
      if (!error && data) {
        localStorage.setItem("hfd-wishlist",JSON.stringify(data.map(x=>x.product_id)));
        window.dispatchEvent(new Event("hfd:wishlist-updated"));
      }
    } catch(e) { console.warn("Wishlist sync unavailable",e); }
  }

  async function updateAccount(user) {
    if(user) {
      let role = null;
      try {
        const { data } = await client.from("profiles").select("role").eq("id", user.id).maybeSingle();
        role = data?.role || null;
      } catch (error) {
        console.warn("HFD account role unavailable:", error.message);
      }
      localStorage.setItem("hfd-current-user",JSON.stringify({id:user.id,name:user.user_metadata?.full_name||user.email,email:user.email,role}));
      window.dispatchEvent(new CustomEvent("hfd:account-updated",{detail:{user,role}}));
    } else {
      localStorage.removeItem("hfd-current-user");
      window.dispatchEvent(new CustomEvent("hfd:account-updated",{detail:{user:null,role:null}}));
    }
    document.querySelectorAll("[data-account-link]").forEach(a => {
      a.href = user ? "account.html" : "login.html";
      a.setAttribute("aria-label", user ? "My account" : "Login");
    });
    if (user) { await syncWishlist(user); await syncCart(user); }
  }

  client.auth.getSession().then(({data}) => updateAccount(data.session?.user || null));
  client.auth.onAuthStateChange((event,session) => {
    updateAccount(session?.user || null);
    if (event === "SIGNED_IN") {
      sessionStorage.removeItem("hfd-password-recovery");
    }
    if (event === "PASSWORD_RECOVERY") {
      // Remember the recovery state because Supabase may remove the URL hash
      // before the account page finishes attaching its event listeners.
      sessionStorage.setItem("hfd-password-recovery", "1");
      window.dispatchEvent(new CustomEvent("hfd:password-recovery"));
    }
  });

  loadProducts();
  loadCategories();
  window.HFD_PERSIST_CART = persistCart;
  window.HFD_CLEAR_PURCHASED_CART = clearPurchasedCart;
  window.addEventListener("hfd:cart-changed", () => persistCart().catch(e=>console.warn(e)));
  window.addEventListener("hfd:wishlist-changed", async () => {
    const {data:{user}}=await client.auth.getUser(); if(!user)return;
    const ids=JSON.parse(localStorage.getItem("hfd-wishlist")||"[]");
    await client.from("wishlist_items").delete().eq("user_id",user.id);
    if(ids.length) await client.from("wishlist_items").upsert(ids.map(product_id=>({user_id:user.id,product_id})),{onConflict:"user_id,product_id"});
  });

  window.HFD_AUTH = {
    async signIn(email,password) {
      const {data,error}=await client.auth.signInWithPassword({email,password});
      if(error) throw error;
      // A normal password login is not a password-recovery flow.
      sessionStorage.removeItem("hfd-password-recovery");
      return data;
    },
    async signUp(email,password,fullName,phone) {
      const {data,error}=await client.auth.signUp({
        email,
        password,
        options:{
          data:{full_name:fullName,phone},
          emailRedirectTo:absolutePage("account.html")
        }
      });
      if(error) throw error; return data;
    },
    async updatePassword(newPassword) {
      const {data,error}=await client.auth.updateUser({password:newPassword});
      if(error) throw error;
      sessionStorage.removeItem("hfd-password-recovery");
      if (location.hash) history.replaceState(null, document.title, location.pathname + location.search);
      return data;
    },
    async requestPasswordReset(email) {
      const {data,error}=await client.auth.resetPasswordForEmail(email,{
        redirectTo:absolutePage("account.html")
      });
      if(error) throw error;
      return data;
    },
    async signOut() {
      const {error}=await client.auth.signOut();
      if(error) throw error;
      localStorage.removeItem("hfd-current-user");
      localStorage.removeItem("hfd-cart");
      localStorage.removeItem("hfd-wishlist");
      location.href="index.html";
    },
    async oauth(provider) {
      const normalized = String(provider || "").toLowerCase();
      if (!["google", "facebook"].includes(normalized)) throw new Error("Unsupported sign-in provider.");
      const requested = new URLSearchParams(location.search).get("returnTo");
      const target = ["hfd-designer.html", "hfd-designer-photo.html", "hfd-designer-floor-plan.html", "ai.html", "admin.html", "account.html"].includes(requested)
        ? requested
        : "account.html";
      const options = { redirectTo: absolutePage(target) };
      // Ask Google to let the visitor choose the right HFD account.
      if (normalized === "google") options.queryParams = { prompt: "select_account" };
      const { error } = await client.auth.signInWithOAuth({ provider: normalized, options });
      if (error) throw error;
    },
    async currentUser() {
      const {data}=await client.auth.getUser();
      return data.user || null;
    }
  };
})();