/* Live end-to-end verification for the HFD Excel product import.
   Run manually with: node scripts/verify-product-import-e2e.js
   It creates clearly-labelled test products, verifies them in Supabase and the
   storefront data source, then deletes only the products it created. */
"use strict";

const path = require("path");
const assert = require("node:assert/strict");

const ROOT = path.resolve(__dirname, "..");
const { loadEnv } = require(path.join(ROOT, "server/services/runtime"));
loadEnv(path.join(ROOT, "server/.env"));

const { createClient } = require(path.join(ROOT, "node_modules/@supabase/supabase-js"));
const ExcelJS = require(path.join(ROOT, "node_modules/exceljs"));
const { createServer } = require(path.join(ROOT, "server/app"));

const URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SECRET_KEY;
const PUBLISHABLE_KEY = "sb_publishable_2Y7oZqqCCTqU1wfH-icAcg_GW9eLcpL";
const ADMIN_ID = "c343588d-3841-40f4-95a1-30f5818d4423";

if (!URL || !SERVICE_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY in server/.env");
  process.exit(1);
}

const admin = createClient(URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(URL, PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const publicClient = createClient(URL, PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const stamp = Date.now();
const prefix = `E2E Import ${stamp}`;
const skuPrefix = `HFD-E2E-${stamp}`;
const createdIds = [];
let server = null;
let base = "";
let collisionSku = "";

function log(message) { console.log(`[e2e] ${message}`); }

async function authenticatedToken() {
  const { data: userData, error: userError } = await admin.auth.admin.getUserById(ADMIN_ID);
  if (userError) throw userError;
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email: userData.user.email });
  if (linkError) throw linkError;
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({
    token_hash: link.properties.hashed_token,
    type: "magiclink"
  });
  if (verifyError) throw verifyError;
  return verified.session.access_token;
}

async function api(pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  return response;
}

async function apiJson(pathname, options = {}) {
  const response = await api(pathname, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${pathname} failed (${response.status}): ${data.error || "unknown error"}`);
  return data;
}

const CATEGORY_IMAGES = {
  seating: "images/categories/living-room.jpg",
  bedrooms: "images/categories/bedroom.jpg",
  "tv-units": "images/categories/tv-units.jpg",
  mirrors: "images/categories/mirrors.jpg",
  tables: "images/categories/dining-room.jpg",
  "side-boards": "images/categories/accessories.jpg",
  decoration: "images/categories/lighting.jpg"
};

const validSpecs = [
  { key: "SOFA", name: `${prefix} Sofa`, category: "Seating", subcategory: "Sofa", price: 15000, sale: 13500, size: "180x90 CM", stock: 3 },
  { key: "BED", name: `${prefix} Bed`, category: "Bedrooms", subcategory: "Beds", price: 22000, size: "King Size", stock: 2 },
  { key: "TV", name: `${prefix} TV Unit`, category: "TV Units", subcategory: "", price: 9000, stock: 1 },
  { key: "MIRROR", name: `${prefix} Mirror`, category: "Mirrors", subcategory: "", price: 4500, stock: 5 },
  { key: "COFFEE", name: `${prefix} Coffee Table`, category: "Tables", subcategory: "Coffee Table", price: 6500, stock: 4 },
  { key: "SIDEBOARD", name: `${prefix} Side Board`, category: "Side Boards", subcategory: "", price: 12000, stock: 2 },
  { key: "VASES", name: `${prefix} Vases`, category: "Decoration", subcategory: "Vases & Pots", price: 1800, stock: 10 }
];

function productRow(spec) {
  const slug = spec.category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return [
    spec.name,
    `${spec.name} created by the automated Excel import verification.`,
    spec.category,
    spec.subcategory,
    spec.sku === null ? "" : (spec.sku || `${skuPrefix}-${spec.key}`),
    spec.price,
    spec.sale ?? "",
    spec.size || "",
    "Natural | #b99a75",
    "Oak",
    CATEGORY_IMAGES[slug],
    "", "", "", "", "",
    spec.stock,
    "Active"
  ];
}

async function buildImportWorkbook(templateBuffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(templateBuffer);
  const sheet = workbook.getWorksheet("Products");
  assert.ok(sheet, "Products worksheet is missing from the downloaded template");

  // One valid row with no manual SKU goes first so the generated SKU is
  // allocated before the manual SKUs. The manual SOFA SKU is deliberately set
  // to the first free HFD-###### value: generation must skip it instead of
  // making the valid manual row look like a duplicate.
  sheet.addRow(productRow({
    key: "AUTO", name: `${prefix} Generated Lamp`, category: "Decoration",
    subcategory: "Table Lamp", price: 2500, stock: 1, sku: null
  }));
  validSpecs.forEach(spec => sheet.addRow(productRow(spec)));
  // Deliberately invalid rows.
  sheet.addRow(["E2E Invalid Pair", "", "Seating", "Beds", `${skuPrefix}-BADPAIR`, 1000, "", "", "", "", "", "", "", "", "", "", 0, "Active"]);
  sheet.addRow(["E2E Direct With Child", "", "Mirrors", "Sofa", `${skuPrefix}-BADCHILD`, 1000, "", "", "", "", "", "", "", "", "", "", 0, "Active"]);
  sheet.addRow(["E2E Duplicate SKU", "", "Mirrors", "", collisionSku, 1000, "", "", "", "", "", "", "", "", "", "", 0, "Active"]);
  sheet.addRow(["", "", "Tables", "Coffee Table", `${skuPrefix}-MISSING`, "", "", "", "", "", "", "", "", "", "", "", 0, "Active"]);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function main() {
  const token = await authenticatedToken();
  const authHeaders = { Authorization: `Bearer ${token}` };
  log(`authenticated as admin ${ADMIN_ID}`);

  const { count: beforeCount, error: countError } = await admin.from("products").select("id", { count: "exact", head: true });
  if (countError) throw countError;
  let beforeRows = null;
  const fullRows = await admin.from("products").select("id,name,sku,attributes").limit(1000);
  if (!fullRows.error) {
    beforeRows = fullRows.data;
  } else {
    const legacyRows = await admin.from("products").select("id,name,attributes").limit(1000);
    if (legacyRows.error) throw legacyRows.error;
    beforeRows = legacyRows.data;
  }
  const existingSkuKeys = new Set();
  (beforeRows || []).forEach(row => {
    [row.sku, row.attributes?.sku].forEach(value => {
      const sku = String(value || "").trim().toUpperCase();
      if (sku) existingSkuKeys.add(sku);
    });
  });
  let collisionNumber = 1001;
  while (existingSkuKeys.has(`HFD-${String(collisionNumber).padStart(6, "0")}`)) collisionNumber += 1;
  collisionSku = `HFD-${String(collisionNumber).padStart(6, "0")}`;
  validSpecs[0].sku = collisionSku;
  const existingIds = new Set((beforeRows || []).map(row => row.id));
  log(`catalogue starts with ${beforeCount} product(s); manual/generated collision SKU is ${collisionSku}`);

  server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  log(`server listening at ${base}`);

  // 1. Template download.
  const templateResponse = await api("/api/admin/products/template.xlsx", { headers: authHeaders });
  assert.equal(templateResponse.status, 200, "template download must succeed for an admin");
  const templateBuffer = Buffer.from(await templateResponse.arrayBuffer());
  const templateWorkbook = new ExcelJS.Workbook();
  await templateWorkbook.xlsx.load(templateBuffer);
  const sheetNames = templateWorkbook.worksheets.map(sheet => sheet.name);
  assert.ok(sheetNames.includes("Products"));
  assert.ok(sheetNames.includes("Instructions"));
  assert.ok(sheetNames.includes("Categories & Subcategories"));
  log(`template downloaded (${templateBuffer.length} bytes, sheets: ${sheetNames.join(", ")})`);

  // 2. Preview only: nothing is saved yet.
  const workbookBuffer = await buildImportWorkbook(templateBuffer);
  const previewForm = new FormData();
  previewForm.append("file", new Blob([workbookBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "hfd-e2e-import.xlsx");
  const preview = await apiJson("/api/admin/products/import/preview", {
    method: "POST",
    headers: authHeaders,
    body: previewForm
  });
  assert.equal(preview.previewSummary.totalRows, 12);
  assert.equal(preview.previewSummary.validRows, 8);
  assert.equal(preview.previewSummary.invalidRows, 4);
  assert.equal(preview.previewSummary.duplicateSkus, 1);
  assert.ok(preview.previewSummary.missingFields >= 1, "missing fields must be reported");
  assert.equal(preview.previewSummary.invalidPairs, 2);
  assert.equal(preview.previewSummary.imageErrors, 0, "all local images in the workbook exist");
  assert.equal(preview.previewSummary.generatedSkus, 1);

  const { count: afterPreviewCount, error: previewCountError } = await admin.from("products").select("id", { count: "exact", head: true });
  if (previewCountError) throw previewCountError;
  assert.equal(afterPreviewCount, beforeCount, "preview must not save any product");
  log(`preview validated 8 valid / 4 invalid rows and saved nothing`);

  // 3. Batched confirmation with progress responses.
  let done = false;
  let batches = 0;
  let lastSummary = null;
  const importedResults = [];
  while (!done) {
    const run = await apiJson("/api/admin/products/import/run", {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ importId: preview.importId, limit: 3 })
    });
    batches += 1;
    lastSummary = run.summary;
    importedResults.push(...(run.results || []).filter(result => result.status === "imported"));
    log(`batch ${batches}: processed ${run.summary.processed}/${run.summary.totalRows}, imported ${run.summary.imported}, failed ${run.summary.failed}`);
    done = run.done;
    if (!done) assert.ok((run.results || []).length > 0, "every non-final batch must make progress");
  }
  assert.ok(batches >= 3, "batched import should require multiple progress calls");
  assert.equal(lastSummary.imported, 8);
  assert.equal(lastSummary.invalidRows, 4);
  assert.equal(lastSummary.pending, 0);

  importedResults.forEach(result => { if (result.productId) createdIds.push(result.productId); });
  assert.equal(createdIds.length, 8, "all eight valid products must report a real database product ID");

  // 4. Verify the saved products in Supabase.
  const { data: savedRows, error: savedError } = await admin
    .from("products")
    .select("*")
    .in("id", createdIds);
  if (savedError) throw savedError;
  assert.equal(savedRows.length, 8, "each imported product must exist in Supabase");

  const byCategory = new Map();
  savedRows.forEach(row => {
    byCategory.set(row.category, (byCategory.get(row.category) || 0) + 1);
    assert.equal(row.is_active, true);
    assert.ok(Array.isArray(row.images) && row.images.length === 1, `${row.name} must keep its image`);
    assert.ok(row.image_url, `${row.name} must have a main image`);
    assert.ok(String(row.attributes?.sku || "").trim(), `${row.name} must have a SKU`);
    if (row.category === "tv-units" || row.category === "mirrors" || row.category === "side-boards") {
      assert.ok(!row.attributes?.subcategory, `${row.name} must not store a subcategory`);
    } else {
      assert.ok(row.attributes?.subcategory, `${row.name} must store its subcategory`);
    }
  });
  for (const category of ["seating", "bedrooms", "tv-units", "mirrors", "tables", "side-boards"]) {
    assert.equal(byCategory.get(category), 1, `expected one imported product in ${category}`);
  }
  assert.equal(byCategory.get("decoration"), 2, "Decoration should contain the vases and the generated-SKU lamp");
  const manualSofa = savedRows.find(row => row.name === `${prefix} Sofa`);
  assert.equal(manualSofa.attributes.sku, collisionSku, "the valid manual SKU must be preserved even when it matches a generated candidate");
  assert.equal(manualSofa.attributes.sale_price, 13500);
  assert.equal(manualSofa.attributes.material, "Oak");
  assert.equal(manualSofa.price, 15000);
  const generatedLamp = savedRows.find(row => row.name === `${prefix} Generated Lamp`);
  assert.match(generatedLamp.attributes.sku, /^HFD-\d{6}$/);
  assert.notEqual(generatedLamp.attributes.sku, collisionSku, "generated SKUs must skip manual SKUs reserved by the same workbook");
  log(`Supabase confirmed 8 real products with images, SKUs and correct category pairs`);

  // 5. Verify the storefront's public data source sees every category.
  for (const category of ["seating", "bedrooms", "tv-units", "mirrors", "tables", "side-boards", "decoration"]) {
    const { data: publicRows, error: publicError } = await publicClient
      .from("products")
      .select("id,name,category,is_active")
      .eq("category", category)
      .eq("is_active", true)
      .ilike("name", `${prefix}%`);
    if (publicError) throw publicError;
    assert.ok(publicRows.some(row => row.name.startsWith(prefix)), `storefront data source is missing ${category}`);
  }
  log(`storefront data source returns the imported product in all seven categories`);

  // 6. Error report downloads and lists the failed rows.
  const reportResponse = await api(`/api/admin/products/import/${encodeURIComponent(preview.importId)}/report.xlsx`, { headers: authHeaders });
  assert.equal(reportResponse.status, 200);
  const reportBuffer = Buffer.from(await reportResponse.arrayBuffer());
  const reportWorkbook = new ExcelJS.Workbook();
  await reportWorkbook.xlsx.load(reportBuffer);
  const failedSheet = reportWorkbook.getWorksheet("Failed Rows");
  const failedText = [];
  failedSheet.eachRow((row, rowNumber) => { if (rowNumber > 1) failedText.push(row.values.join(" | ")); });
  const failedJoined = failedText.join("\n");
  assert.match(failedJoined, /E2E Invalid Pair/);
  assert.match(failedJoined, /E2E Direct With Child/);
  assert.match(failedJoined, /E2E Duplicate SKU/);
  assert.match(failedJoined, /Subcategory is required|does not belong|Duplicate SKU/);
  log(`error report downloaded (${reportBuffer.length} bytes) with all failed rows`);

  // 7. Manual admin create/edit still works and keeps its SKU permanent.
  const manualPayload = {
    name: `${prefix} Manual Product`,
    description: "Manual product create/edit verification.",
    category: "tables",
    subcategory: "side-table",
    size_text: "50 x 50 CM",
    price: 3200,
    currency: "EGP",
    image_url: "images/categories/dining-room.jpg",
    images: ["images/categories/dining-room.jpg"],
    is_active: true,
    attributes: { stock: 2, colors: [], sizes: [], categoryName: "Tables" }
  };
  const createdManual = await apiJson("/api/admin/products", {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify(manualPayload)
  });
  const manualProduct = createdManual.product;
  assert.ok(manualProduct.id, "manual create must return a real product ID");
  createdIds.push(manualProduct.id);
  const manualSku = String(manualProduct.sku || manualProduct.attributes?.sku || "").trim();
  assert.ok(manualSku, "manual create must assign a permanent SKU");
  assert.equal(manualProduct.category, "tables");
  assert.equal(manualProduct.attributes?.subcategory, "side-table");

  const updatedManual = await apiJson(`/api/admin/products/${encodeURIComponent(manualProduct.id)}`, {
    method: "PATCH",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
      ...manualPayload,
      name: `${prefix} Manual Product Updated`,
      price: 3500,
      sku: `${skuPrefix}-OVERRIDE`,
      attributes: { ...manualPayload.attributes, sku: `${skuPrefix}-OVERRIDE` }
    })
  });
  const savedManual = updatedManual.product;
  assert.equal(savedManual.name, `${prefix} Manual Product Updated`);
  assert.equal(savedManual.price, 3500);
  assert.equal(String(savedManual.sku || savedManual.attributes?.sku || "").trim(), manualSku, "an existing SKU must never change");

  const { data: publicManual, error: publicManualError } = await publicClient
    .from("products")
    .select("id,name,price,is_active")
    .eq("id", manualProduct.id)
    .maybeSingle();
  if (publicManualError) throw publicManualError;
  assert.ok(publicManual && publicManual.is_active, "edited manual product must be publicly visible");
  assert.equal(publicManual.name, `${prefix} Manual Product Updated`);

  const { error: manualDeleteError } = await admin.from("products").delete().eq("id", manualProduct.id);
  if (manualDeleteError) throw manualDeleteError;
  createdIds.pop();
  log(`manual create/edit kept SKU ${manualSku}, saved the edit and cleaned up`);

  // 8. Ensure no existing product was touched.
  const { count: afterCount, error: afterCountError } = await admin.from("products").select("id", { count: "exact", head: true });
  if (afterCountError) throw afterCountError;
  assert.equal(afterCount, beforeCount + 8);
  const { data: existingRows, error: existingError } = await admin
    .from("products")
    .select("id,name")
    .in("id", [...existingIds]);
  if (existingError) throw existingError;
  assert.equal(existingRows.length, existingIds.size, "all pre-existing products must remain");
  log(`all ${existingIds.size} pre-existing product(s) are untouched`);

  log("E2E PASSED");
}

async function cleanup() {
  if (createdIds.length) {
    const { error } = await admin.from("products").delete().in("id", createdIds);
    if (error) {
      console.error("[e2e] cleanup failed:", error.message);
      return;
    }
    const { data } = await admin.from("products").select("id").in("id", createdIds);
    log(`cleanup removed ${createdIds.length - (data || []).length} test product(s)`);
  }
  if (server) await new Promise(resolve => server.close(resolve));
}

main()
  .catch(error => {
    console.error("[e2e] FAILED:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
  });
