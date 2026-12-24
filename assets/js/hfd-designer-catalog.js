(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HFDDesignerCatalog = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function normalizeRoomCategory(name) {
    const text = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (/\b(kids?|children|nursery)\b/.test(text)) return "Kids Room";
    if (/\bguest\b/.test(text)) return "Guest Room";
    if (/\bmaster\b/.test(text)) return "Master Bedroom";
    if (/\b(main|bed|bedroom)\b/.test(text)) return "Bedroom";
    if (/\b(lounge|living|reception|sitting|family)\b/.test(text)) return "Living Room";
    if (/\b(dining|breakfast)\b/.test(text)) return "Dining Room";
    if (/\b(kitchen|pantry|cook)\b/.test(text)) return "Kitchen";
    if (/\b(bath|washroom|toilet|ensuite|powder)\b/.test(text)) return "Bathroom";
    if (/\b(office|study|workspace|desk)\b/.test(text)) return "Home Office";
    if (/\b(outdoor|garden|patio|balcony|terrace)\b/.test(text)) return "Outdoor Space";
    return "Other";
  }

  const categoryAliases = {
    seating: "seating",
    bedrooms: "bedrooms",
    bedroom: "bedrooms",
    tables: "tables",
    "tv units": "tv-units",
    "tv-units": "tv-units",
    mirrors: "mirrors",
    "side boards": "side-boards",
    "side-boards": "side-boards",
    decoration: "decoration",
    "outdoor space": "outdoor",
    outdoor: "outdoor"
  };

  const slug = value => String(value || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const words = value => ` ${String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const hasAny = (text, terms) => terms.some(term => text.includes(` ${term} `));

  function productRoomScore(category, product) {
    const attrs = product?.attributes && typeof product.attributes === "object" ? product.attributes : {};
    const categoryText = String(product?.categoryName || product?.category_name || product?.category || attrs.categoryName || "");
    const categoryKey = categoryAliases[categoryText.toLowerCase().replace(/-/g, " ")] || categoryAliases[slug(categoryText)] || "";
    const subcategoryText = String(product?.subcategoryName || product?.subcategory_name || product?.subcategory || attrs.subcategory || "");
    const subcategoryKey = slug(subcategoryText);
    const evidence = words([
      product?.name, product?.desc, product?.description, product?.tag, product?.tags,
      attrs.tag, attrs.tags, attrs.description, attrs.categoryName, attrs.subcategory, JSON.stringify(attrs)
    ].flat().join(" "));
    const roomEvidence = {
      "Kitchen": ["kitchen", "pantry", "cook"],
      "Bathroom": ["bathroom", "bath", "washroom", "ensuite", "towel"],
      "Home Office": ["office", "desk", "study", "workspace"],
      "Outdoor Space": ["outdoor", "garden", "patio", "balcony", "terrace"],
      "Kids Room": ["kids", "children", "nursery"]
    };
    const explicitlyOutdoor = hasAny(evidence, ["outdoor", "garden", "patio", "balcony", "terrace"]);
    if (explicitlyOutdoor && category !== "Outdoor Space") return 0;

    if (category === "Bedroom" || category === "Master Bedroom" || category === "Guest Room") {
      return categoryKey === "bedrooms" ? 300 + (subcategoryKey ? 20 : 0) : 0;
    }
    if (category === "Kids Room") {
      if (categoryKey === "bedrooms") return 300 + (hasAny(evidence, roomEvidence[category]) ? 40 : 0);
      return hasAny(evidence, roomEvidence[category]) && ["seating", "tables", "decoration"].includes(categoryKey) ? 100 : 0;
    }
    if (category === "Living Room") {
      if (categoryKey === "seating" && ["sofa", "arm-chair", "poufs", "ottomans", "bench"].includes(subcategoryKey)) return 300;
      if (categoryKey === "tables" && ["coffee-table", "side-table", "console"].includes(subcategoryKey)) return 280;
      if (categoryKey === "tv-units" || categoryKey === "side-boards") return 260;
      if (categoryKey === "decoration" && subcategoryKey === "table-lamp") return 220;
      return hasAny(evidence, ["living room", "lounge", "sofa", "coffee table", "tv unit"]) ? 100 : 0;
    }
    if (category === "Dining Room") {
      if (categoryKey === "tables" && subcategoryKey === "dining-table") return 300;
      if (categoryKey === "seating" && subcategoryKey === "dining-chair") return 300;
      return categoryKey === "side-boards" ? 250 : 0;
    }
    if (category === "Kitchen" || category === "Bathroom" || category === "Home Office" || category === "Outdoor Space") {
      if (category === "Outdoor Space" && categoryKey === "outdoor") return 300;
      const evidenceTerms = roomEvidence[category] || [];
      if (!hasAny(evidence, evidenceTerms)) return 0;
      const allowedCategories = category === "Bathroom"
        ? ["mirrors", "side-boards", "decoration"]
        : ["seating", "tables", "side-boards", "decoration", "outdoor"];
      return allowedCategories.includes(categoryKey) ? 200 : 0;
    }
    return 0;
  }

  function matchingProducts(category, products) {
    if (!Array.isArray(products) || !category || category === "Other") return [];
    return products
      .filter(product => product && product.is_active !== false && product.is_active !== 0)
      .map((product, index) => ({ product, index, score: productRoomScore(category, product) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map(item => item.product);
  }

  return { normalizeRoomCategory, matchingProducts, productRoomScore };
});
