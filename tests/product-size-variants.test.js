const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(ROOT, file), "utf8");

test("size variation migration is additive, validated and backfilled", () => {
  const sql = read("supabase/migrations/202612120001_product_size_variants.sql");
  assert.match(sql, /add column if not exists size_variants jsonb not null default '\[\]'::jsonb/i);
  assert.match(sql, /jsonb_typeof\(size_variants\) = 'array'/i);
  assert.match(sql, /attributes -> 'size_variants'/i);
  assert.match(sql, /create index if not exists products_size_variants_gin/i);
  assert.match(sql, /notify pgrst, 'reload schema'/i);
  assert.doesNotMatch(sql, /delete\s+from\s+public\.products/i);
  assert.doesNotMatch(sql, /drop\s+table/i);
});

test("admin replaces the main image URL with a file upload and preview", () => {
  const html = read("admin.html");
  assert.match(html, /name="main_image_file"[^>]*type="file"/i);
  assert.match(html, /id="main-image-preview"/);
  assert.match(html, /id="main-image-remove"/);
  assert.match(html, /name="image_url" id="main-image-url"/);
  assert.doesNotMatch(html, /Main image URL/i);
});

test("admin manages multiple sizes with cm dimensions and individual prices", () => {
  const html = read("admin.html");
  const js = read("assets/js/admin.js");
  assert.match(html, /id="size-variants"/);
  assert.match(html, /id="add-size-variant-btn"/);
  assert.match(html, /name="size_variants"/);
  for (const field of ["data-sv-label", "data-sv-price", "data-sv-width", "data-sv-depth", "data-sv-height", "data-sv-available"]) {
    assert.match(js, new RegExp(field));
  }
  assert.match(js, /function collectSizeVariants\(/);
  assert.match(js, /size_variants: sizeVariants/);
  assert.match(js, /renderSizeVariants\(normaliseSizeVariants\(p\)\)/);
});

test("catalogue mapping reads native or attribute size variants", () => {
  const js = read("assets/js/hfd-supabase.js");
  assert.match(js, /p\.size_variants/);
  assert.match(js, /attrs\.size_variants/);
  assert.match(js, /width_cm/);
  assert.match(js, /depth_cm/);
  assert.match(js, /height_cm/);
  assert.match(js, /available: variant\?\.available !== false/);
});

test("storefront shows available sizes with dimensions and updates the price", () => {
  const js = read("assets/js/store.js");
  assert.match(js, /function productSizeChoices\(product\)/);
  assert.match(js, /function unitPriceFor\(item, product\)/);
  assert.match(js, /sizeDimensionsText/);
  assert.match(js, /filter\(choice => choice\.available !== false\)/);
  assert.match(js, /data-size-id=/);
  assert.match(js, /sizeVariantId/);
  assert.match(js, /sizeDimensions/);
  assert.match(js, /unitPriceFor\(item, product\) \* clampQuantity/);
});

test("cart and checkout submit the selected size variation and current price", () => {
  const js = read("assets/js/store.js");
  assert.match(js, /money\(unitPrice \* qty\)/);
  assert.match(js, /size_variant_id: i\.sizeVariantId/);
  assert.match(js, /function cartSizeDisplay/);
});

test("remote cart keeps the size variation identity, dimensions and price", () => {
  const js = read("assets/js/hfd-supabase.js");
  assert.match(js, /function cartOptions\(item\)/);
  assert.match(js, /size_variant_id: item\.sizeVariantId/);
  assert.match(js, /size_dimensions: item\.sizeDimensions/);
  assert.match(js, /unit_price: item\.price/);
  assert.match(js, /options\.size_variant_id/);
  assert.match(js, /options\.unit_price/);
});

test("admin never duplicates the main image into the gallery", () => {
  const js = read("assets/js/admin.js");
  assert.match(js, /\.filter\(url => url !== payload\.image_url\)/);
  assert.match(js, /image = await uploadToMedia\(mainFile\)/);
});

test("server validates the size variation and never trusts a client price", () => {
  const server = read("server/app.js");
  assert.match(server, /function normalizeSizeVariants\(value\)/);
  assert.match(server, /function normalizeSizeVariantId\(value, used\)/);
  assert.match(server, /size_variants/);
  assert.match(server, /Select an available size for/);
  assert.match(server, /is no longer available/);
  assert.match(server, /const unit = chosenVariant \? Number\(chosenVariant\.price\) : Number\(product\.price\)/);
  assert.match(server, /size_variant_id: chosenVariant\?\.id/);
  assert.match(server, /size_dimensions: dimensionText/);
});

test("AI Studio primary action keeps strong contrast and has focus/active states", () => {
  const css = read("assets/css/ai-designer.css");
  assert.match(css, /\.hfd-studio \.studio-primary[^\n]*color:#fff/);
  assert.match(css, /\.hfd-studio \.studio-primary:hover/);
  assert.match(css, /\.hfd-studio \.studio-primary:active/);
  assert.match(css, /\.hfd-studio \.studio-primary:focus-visible/);
  assert.match(css, /\.hfd-studio \.studio-generate:focus-visible/);
});
