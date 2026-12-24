/* HFD canonical product hierarchy.
   This is the single source of truth for the seven product categories, their
   exact subcategories, and compatibility aliases from the old room taxonomy.
   It is loaded by the storefront/admin before any category UI and is also
   required directly by the Node server. The SQL migrations seed the same rows
   into public.categories/public.subcategories, so database-backed deployments
   and un-migrated deployments use identical values. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HFD_CATEGORY_CATALOGUE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CATEGORY_TREE = [
    {
      slug: "seating", name: "Seating", image_url: "images/categories/living-room.jpg", sort_order: 10,
      subcategories: [
        { slug: "poufs", name: "Poufs" },
        { slug: "sofa", name: "Sofa" },
        { slug: "arm-chair", name: "Arm Chair" },
        { slug: "dining-chair", name: "Dining Chair" },
        { slug: "ottomans", name: "Ottomans" },
        { slug: "bench", name: "Bench" }
      ]
    },
    {
      slug: "bedrooms", name: "Bedrooms", image_url: "images/categories/bedroom.jpg", sort_order: 20,
      subcategories: [
        { slug: "beds", name: "Beds" },
        { slug: "nightstands", name: "Nightstands" }
      ]
    },
    { slug: "tv-units", name: "TV Units", image_url: "images/categories/tv-units.jpg", sort_order: 30, subcategories: [] },
    { slug: "mirrors", name: "Mirrors", image_url: "images/categories/mirrors.jpg", sort_order: 40, subcategories: [] },
    {
      slug: "tables", name: "Tables", image_url: "images/categories/dining-room.jpg", sort_order: 50,
      subcategories: [
        { slug: "console", name: "Console" },
        { slug: "side-table", name: "Side Table" },
        { slug: "coffee-table", name: "Coffee Table" },
        { slug: "dining-table", name: "Dining Table" }
      ]
    },
    { slug: "side-boards", name: "Side Boards", image_url: "images/categories/accessories.jpg", sort_order: 60, subcategories: [] },
    {
      slug: "decoration", name: "Decoration", image_url: "images/categories/lighting.jpg", sort_order: 70,
      subcategories: [
        { slug: "table-lamp", name: "Table Lamp" },
        { slug: "vases-pots", name: "Vases & Pots" }
      ]
    }
  ];

  // Old room / partial-migration names map to the canonical parents. These
  // aliases are only used for reading legacy product rows; every save writes
  // the canonical slug below.
  const CATEGORY_ALIASES = {
    "living-room": "seating", living: "seating", sofa: "seating",
    bedroom: "bedrooms", "children-bedrooms": "bedrooms", beds: "bedrooms",
    "dining-room": "tables", dining: "tables", table: "tables",
    "tv-unit": "tv-units", tv: "tv-units",
    mirror: "mirrors",
    sideboard: "side-boards", sideboards: "side-boards",
    lighting: "decoration", accessories: "decoration", decor: "decoration",
    outdoor: "seating"
  };

  function slugify(value) {
    return String(value || "").toLowerCase().trim()
      .replace(/&/g, " ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  const bySort = (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0)
    || String(a.name || "").localeCompare(String(b.name || ""));

  function categories() {
    return CATEGORY_TREE.map(category => ({
      id: "canonical-" + category.slug,
      slug: category.slug,
      name: category.name,
      category_name: category.name,
      image_url: category.image_url,
      sort_order: category.sort_order,
      is_active: true,
      canonical: true,
      derived: true
    }));
  }

  function subcategories() {
    return CATEGORY_TREE.flatMap(category => category.subcategories.map((sub, index) => ({
      id: "canonical-" + category.slug + "-" + sub.slug,
      slug: sub.slug,
      name: sub.name,
      category_id: "canonical-" + category.slug,
      category_slug: category.slug,
      sort_order: (index + 1) * 10,
      is_active: true,
      canonical: true,
      derived: true
    })));
  }

  function resolveCategory(value) {
    const key = slugify(value);
    if (!key) return null;
    const direct = CATEGORY_TREE.find(category => category.slug === key
      || slugify(category.name) === key);
    if (direct) return direct;
    const alias = CATEGORY_ALIASES[key];
    return alias ? CATEGORY_TREE.find(category => category.slug === alias) || null : null;
  }

  function findSubcategory(categoryValue, subcategoryValue) {
    const category = resolveCategory(categoryValue);
    const key = slugify(subcategoryValue);
    if (!category || !key) return null;
    return category.subcategories.find(sub => sub.slug === key || slugify(sub.name) === key) || null;
  }

  function validateSelection(categoryValue, subcategoryValue) {
    const category = resolveCategory(categoryValue);
    if (!category) {
      return { ok: false, error: "Select one of the available categories." };
    }
    const sub = String(subcategoryValue || "").trim();
    if (!category.subcategories.length) {
      if (sub) return { ok: false, error: category.name + " does not use subcategories." };
      return { ok: true, category, subcategory: null };
    }
    if (!sub) return { ok: false, error: "Select a subcategory for " + category.name + "." };
    const subcategory = findSubcategory(category.slug, sub);
    if (!subcategory) {
      return { ok: false, error: "The selected subcategory does not belong to " + category.name + "." };
    }
    return { ok: true, category, subcategory };
  }

  return {
    CATEGORY_TREE,
    CATEGORY_ALIASES,
    categories,
    subcategories,
    resolveCategory,
    findSubcategory,
    validateSelection,
    slugify,
    bySort
  };
});
