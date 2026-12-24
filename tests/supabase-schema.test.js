const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612010001_initial_hfd_schema.sql'), 'utf8');

test('Supabase migration creates core HFD customer and commerce tables', () => {
  for (const table of ['profiles', 'products', 'wishlist_items', 'orders', 'order_items', 'ai_designs', 'ai_conversations', 'ai_messages']) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}\\b`, 'i'));
  }
});

test('Supabase migration enables RLS and assigns new users the customer role', () => {
  assert.match(migration, /role text not null default 'customer'/i);
  assert.match(migration, /after insert on auth\.users/i);
  for (const table of ['profiles', 'products', 'wishlist_items', 'orders', 'order_items', 'ai_designs', 'ai_conversations', 'ai_messages']) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, 'i'));
  }
});

test('Legacy Designer cleanup migration only drops project-specific schema objects', () => {
  const cleanup = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612240001_remove_legacy_hfd_designer.sql'), 'utf8');
  const droppedTables = [...cleanup.matchAll(/drop table if exists public\.([a-z0-9_]+)/gi)].map(match => match[1]);
  assert.deepEqual(droppedTables, [
    'ai_project_files',
    'ai_project_rooms',
    'ai_projects',
    'ai_project_deletion_jobs'
  ]);
  assert.match(cleanup, /drop function if exists public\.claim_ai_project_file\(uuid\)/i);
  assert.match(cleanup, /drop function if exists public\.hfd_delete_ai_project_with_cleanup/i);
  assert.doesNotMatch(cleanup, /public\.(?:ai_creations|ai_generation_jobs|profiles|products|orders|payment_transactions)\b/i);
  assert.doesNotMatch(cleanup, /storage\.buckets|hfd-ai-private/i);
});

test('Supabase browser setup does not contain a service-role secret', () => {
  const config = fs.readFileSync(path.join(__dirname, '../supabase/config.example.js'), 'utf8');
  assert.match(config, /anonKey/);
  assert.doesNotMatch(config, /service_role\s*[:=]\s*['\"]|secret_key\s*[:=]\s*['\"]/i);
});


test('Production readiness migration exists and adds shipping/order hardening', () => {
  const m2 = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612030001_production_readiness.sql'), 'utf8');
  assert.match(m2, /create table if not exists public.shipping_settings/i);
  assert.match(m2, /alter table public.orders add column if not exists payment_reference/i);
  assert.match(m2, /shipping_settings_admin_all/i);
});

test('Database-driven upgrade migration adds categories, permanent IDs, and order snapshots', () => {
  const m3 = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612050001_database_driven_upgrade.sql'), 'utf8');
  assert.match(m3, /create table if not exists public\.categories/i);
  assert.match(m3, /create table if not exists public\.subcategories/i);
  assert.match(m3, /categories_admin_all/i);
  assert.match(m3, /subcategories_admin_all/i);
  assert.match(m3, /alter table public\.products add column if not exists category_id/i);
  assert.match(m3, /alter table public\.products add column if not exists subcategory_id/i);
  assert.match(m3, /alter table public\.products add column if not exists size_unit/i);
  assert.match(m3, /alter table public\.products add column if not exists size_value/i);
  assert.match(m3, /hfd_product_id_seq/i);
  assert.match(m3, /hfd_guard_product_id/i);
  assert.match(m3, /alter table public\.cart_items add column if not exists item_key/i);
  assert.match(m3, /alter table public\.orders add column if not exists idempotency_key/i);
  assert.match(m3, /alter table public\.orders add column if not exists order_number/i);
  assert.match(m3, /alter table public\.order_items add column if not exists product_image/i);
  assert.match(m3, /alter table public\.order_items add column if not exists subtotal/i);
  assert.match(m3, /alter table public\.order_items add column if not exists product_details/i);
  assert.match(m3, /hfd_top_selling/i);
  assert.match(m3, /notify pgrst, 'reload schema'/i);
});

test('Admin catalogue uses the canonical category selects and never asks for a product ID', () => {
  const admin = fs.readFileSync(path.join(__dirname, '../admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  const formStart = admin.indexOf('<form id="product-form"');
  const formEnd = admin.indexOf('</form>', formStart);
  const productForm = admin.slice(formStart, formEnd);
  assert.doesNotMatch(admin, /name="id"[^>]*required/i);
  assert.match(productForm, /name="category"[^>]*required/i);
  assert.match(productForm, /name="subcategory"[^>]*disabled/i);
  assert.doesNotMatch(productForm, /category[_-]slug|subcategory[_-]slug/i);
  assert.match(productForm, /name="size_text"[^>]*type="text"/i);
  assert.doesNotMatch(admin, /name="size_value"/i);
  assert.match(admin, /id="add-category-btn"/i);
  assert.match(admin, /id="category-form"/i);
  assert.match(adminJs, /\.insert\(payload\)/);
  assert.match(adminJs, /categoryProductCount/);
  assert.match(adminJs, /catalogue\.validateSelection/);
  assert.match(adminJs, /fillProductSubcategoryOptions/);
  assert.match(adminJs, /canonicalCategories\(\)/);
  // categories() returns flat rows without subcategories, so the admin form
  // must build the dependent list from the canonical tree/subcategory source.
  assert.match(adminJs, /canonicalSubcategories\(\)/);
  assert.match(adminJs, /CATEGORY_TREE/);
  assert.doesNotMatch(adminJs, /\(category\.subcategories \|\| \[\]\)\.map/);
});

test('Storefront publishes a real Top Selling section above Shop by category', () => {
  const index = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const top = index.indexOf('id="top-selling-products"');
  const shop = index.indexOf('Shop by category');
  assert.ok(top > -1 && shop > -1 && top < shop);
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  assert.match(store, /\/api\/top-selling/);
  assert.match(store, /Newest pieces from the HFD collection/);
});

test('Auth redirects resolve relative to the deployed page', () => {
  const auth = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-supabase.js'), 'utf8');
  assert.match(auth, /absolutePage/);
  assert.doesNotMatch(auth, /location\.origin \+ "\/account\.html"/);
});

test('Account, address and SKU migration is additive and enforces ownership', () => {
  const m4 = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612060001_account_addresses_skus.sql'), 'utf8');
  assert.match(m4, /alter table public\.products add column if not exists sku/i);
  assert.match(m4, /create unique index if not exists products_sku_key/i);
  assert.match(m4, /hfd_guard_product_sku/i);
  assert.match(m4, /new\.sku := old\.sku/i);
  assert.match(m4, /alter table public\.order_items add column if not exists sku/i);
  assert.match(m4, /create table if not exists public\.addresses/i);
  assert.match(m4, /addresses_owner_all/i);
  assert.match(m4, /user_id = auth\.uid\(\)/i);
  assert.match(m4, /addresses_one_default_per_user/i);
  assert.match(m4, /hfd_claim_guest_orders/i);
  assert.match(m4, /email_confirmed_at is not null/i);
  assert.match(m4, /notify pgrst, 'reload schema'/i);
});

test('My Account is customer-only and exposes orders, addresses, wishlist and profile', () => {
  const account = fs.readFileSync(path.join(__dirname, '../account.html'), 'utf8');
  for (const tab of ['overview', 'orders', 'addresses', 'wishlist', 'profile']) {
    assert.match(account, new RegExp(`data-account-tab="${tab}"`));
    assert.match(account, new RegExp(`data-account-panel="${tab}"`));
  }
  assert.match(account, /id="address-form"/);
  assert.doesNotMatch(account, /account-admin-link|admin\.html/i);
  assert.match(account, /\/api\/orders\/mine/);
  assert.doesNotMatch(account, /administrator access required/i);
});

test('Checkout uses the redesigned payment-method grid and submits a payment value', () => {
  const checkout = fs.readFileSync(path.join(__dirname, '../checkout.html'), 'utf8');
  assert.match(checkout, /class="payment-grid"/);
  assert.match(checkout, /name="payment" value="cash_on_delivery"/);
  assert.match(checkout, /name="payment" value="paymob_card"/);
  assert.match(checkout, /payment-icon is-visa/);
  assert.match(checkout, /payment-icon is-cod/);
});

test('Admin dashboard persists the active section in the URL hash and shows permanent SKUs', () => {
  const admin = fs.readFileSync(path.join(__dirname, '../admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  assert.match(admin, /id="product-sku-display"/);
  assert.match(adminJs, /sectionFromHash/);
  assert.match(adminJs, /hashchange/);
  assert.match(adminJs, /history\.replaceState/);
  assert.match(adminJs, /skuOf\(p\)/);
  assert.match(adminJs, /SKU " \+ esc\(skuOf\(p\)\)/);
});

test('Admin product writes use the authenticated server endpoint and survive an un-migrated schema', () => {
  const admin = fs.readFileSync(path.join(__dirname, '../admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '../server/app.js'), 'utf8');
  const supabaseJs = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-supabase.js'), 'utf8');
  assert.match(app, /handleAdminProductCreate/);
  assert.match(app, /handleAdminProductUpdate/);
  assert.match(app, /detectProductSchema/);
  assert.match(app, /isProductIdRequiredError/);
  assert.match(app, /skuFromProductId/);
  assert.match(app, /delete patch\.sku/);
  assert.match(app, /subcategoryProvided/);
  assert.match(app, /categoryRecordBySlug\(category\.slug, schema\)/);
  assert.match(app, /subcategoryRecordBySlug\(categoryRecord\.id, subcategory\.slug, schema\)/);
  assert.match(app, /CATALOGUE\.resolveCategory\(trimmedCategory\)/);
  assert.match(app, /CATALOGUE\.findSubcategory\(category\.slug, trimmedSubcategory\)/);
  assert.match(app, /body\.name === undefined \? existing\?\.name : body\.name/);
  assert.match(app, /body\.description === undefined \? \(existing\?\.description \?\? null\)/);
  assert.match(app, /async function handleAdminProductCreate[\s\S]*requireAdmin\(req, supabaseAdmin\)/);
  assert.match(app, /async function handleAdminProductUpdate[\s\S]*requireAdmin\(req, supabaseAdmin\)/);
  assert.match(app, /POST" && url\.pathname === "\/api\/admin\/products/);
  assert.match(app, /PATCH" && url\.pathname\.startsWith\("\/api\/admin\/products\//);
  assert.match(adminJs, /fetch\(editingId \? `\/api\/admin\/products\//);
  assert.match(adminJs, /method: editingId \? "PATCH" : "POST"/);
  assert.doesNotMatch(adminJs, /db\.from\("products"\)\.insert/);
  assert.match(admin, /name="category"/);
  assert.match(admin, /name="subcategory"/);
  assert.match(supabaseJs, /sku:p\.sku \|\| attrs\.sku \|\| ""/);
});

test('Admin product creation retries collisions for automatically assigned SKUs', () => {
  const app = fs.readFileSync(path.join(__dirname, '../server/app.js'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  assert.match(app, /function isProductSkuConflict\(error\)[\s\S]*?code === "23505"[\s\S]*?products_sku_key/);
  assert.match(app, /isProductSkuConflict\(first\.error\) && row\.sku[\s\S]*?already assigned to another product/);
  assert.match(app, /if \(isProductSkuConflict\(first\.error\) && !row\.sku\)[\s\S]*?let candidateId = await nextProductId\(\)[\s\S]*?attempt < 20[\s\S]*?insert\(candidate\)/);
  assert.match(app, /isProductSkuConflict\(retry\.error\)[\s\S]*?nextNumericProductId\(candidateId\)[\s\S]*?await nextProductId\(\)/);
  assert.match(app, /Could not allocate a unique product SKU/);
  assert.match(adminJs, /key\.toLowerCase\(\) === "sku"[\s\S]*?delete attributes\[key\]/);
});

test('Shared search ranks products, offers category chips and renders rich matches', () => {
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../assets/css/hfd-premium.css'), 'utf8');
  assert.match(store, /searchCatalogue/);
  assert.match(store, /hfd-search-chip/);
  assert.match(store, /hfd-search-result__media/);
  assert.match(store, /hfd-search-section-title/);
  assert.match(store, /productId \|\| match\.product_id/);
  assert.match(store, /categoryEntries\(\)/);
  assert.match(store, /HFD_CATEGORY_CATALOGUE\.CATEGORY_TREE/);
  assert.doesNotMatch(store, /\["Living Room", "Bedroom", "Lighting", "Accessories"\]/);
  assert.match(css, /\.hfd-search-chip\{/);
  assert.match(css, /\.hfd-search-result__price\{/);
});

test('Shop by Items migration creates the exact hierarchy additively', () => {
  const m = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612070001_shop_by_items_hierarchy.sql'), 'utf8');
  const parents = [
    ['Seating', 'seating'], ['Bedrooms', 'bedrooms'], ['TV Units', 'tv-units'],
    ['Mirrors', 'mirrors'], ['Tables', 'tables'], ['Side Boards', 'side-boards'],
    ['Decoration', 'decoration']
  ];
  for (const [name, slug] of parents) {
    assert.match(m, new RegExp(`'${name}'\\s*,\\s*'${slug}'`), `${name} parent category missing`);
  }
  const children = [
    ['seating', 'Poufs', 'poufs'], ['seating', 'Sofa', 'sofa'],
    ['seating', 'Arm Chair', 'arm-chair'], ['seating', 'Dining Chair', 'dining-chair'],
    ['seating', 'Ottomans', 'ottomans'], ['seating', 'Bench', 'bench'],
    ['bedrooms', 'Beds', 'beds'], ['bedrooms', 'Nightstands', 'nightstands'],
    ['tables', 'Console', 'console'], ['tables', 'Side Table', 'side-table'],
    ['tables', 'Coffee Table', 'coffee-table'], ['tables', 'Dining Table', 'dining-table'],
    ['decoration', 'Table Lamp', 'table-lamp'], ['decoration', 'Vases & Pots', 'vases-pots']
  ];
  for (const [category, name, slug] of children) {
    assert.match(m, new RegExp(`'${category}'\\s*,\\s*'${name}'\\s*,\\s*'${slug}'`), `${name} subcategory missing`);
  }
  assert.match(m, /set is_active = false/i);
  assert.doesNotMatch(m, /delete\s+from\s+public\.categories/i);
  assert.match(m, /notify pgrst, 'reload schema'/i);
});

test('Central category table projects ten subcategory fields and preserves data', () => {
  const m = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612080001_centralized_category_and_flexible_size.sql'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  const auth = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-supabase.js'), 'utf8');
  assert.match(m, /create table if not exists public\.category/i);
  assert.match(m, /category_name text not null/i);
  assert.match(m, /create unique index if not exists category_name_key/i);
  for (let index = 1; index <= 10; index += 1) {
    assert.match(m, new RegExp(`subcategory_${index} text`), `subcategory_${index} missing`);
  }
  assert.match(m, /hfd_refresh_category_projection/i);
  assert.match(m, /create trigger category_projection_categories/i);
  assert.match(m, /create trigger category_projection_subcategories/i);
  assert.match(m, /alter table public\.products add column if not exists size_text/i);
  assert.doesNotMatch(m, /delete\s+from\s+public\.categories/i);
  assert.match(adminJs, /from\("category"\)/);
  assert.match(auth, /from\("category"\)/);
});

test('Size fields accept free text and never force a unit onto named sizes', () => {
  const admin = fs.readFileSync(path.join(__dirname, '../admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  const auth = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-supabase.js'), 'utf8');
  assert.match(admin, /name="size_text"[^>]*type="text"/i);
  assert.match(admin, /King Size/i);
  assert.match(adminJs, /parseSize/);
  assert.match(adminJs, /size_text: size\.size_text/);
  assert.match(auth, /sizeText/);
  assert.match(store, /const sizeLabel =/);
  assert.doesNotMatch(store, /const sizeLabel = document\.querySelector/);
  assert.match(store, /const selectedSizeLabel = document\.querySelector\("#selected-size"\)/);
  assert.doesNotMatch(store, /`\$\{value\} \$\{product\.sizeUnit\}`/);
});

test('Canonical catalogue contains the exact seven categories and subcategories', () => {
  const catalogue = require('../assets/js/hfd-categories.js');
  const tree = catalogue.CATEGORY_TREE.map(category => [category.name, category.slug, category.subcategories.map(sub => sub.slug)]);
  assert.deepEqual(tree, [
    ['Seating', 'seating', ['poufs', 'sofa', 'arm-chair', 'dining-chair', 'ottomans', 'bench']],
    ['Bedrooms', 'bedrooms', ['beds', 'nightstands']],
    ['TV Units', 'tv-units', []],
    ['Mirrors', 'mirrors', []],
    ['Tables', 'tables', ['console', 'side-table', 'coffee-table', 'dining-table']],
    ['Side Boards', 'side-boards', []],
    ['Decoration', 'decoration', ['table-lamp', 'vases-pots']]
  ]);
  assert.equal(catalogue.validateSelection('Seating', '').ok, false);
  assert.equal(catalogue.validateSelection('Seating', 'sofa').ok, true);
  assert.equal(catalogue.validateSelection('Seating', 'beds').ok, false);
  assert.equal(catalogue.validateSelection('Mirrors', '').ok, true);
  assert.equal(catalogue.validateSelection('Mirrors', 'sofa').ok, false);
  assert.equal(catalogue.validateSelection('TV Units', '').ok, true);
  assert.equal(catalogue.validateSelection('Not a category', '').ok, false);
});

test('Storefront uses the shared exact hierarchy and the inline icon/input/camera search', () => {
  const shell = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-shell.js'), 'utf8');
  const index = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  assert.match(shell, /HFD_CATEGORY_CATALOGUE/);
  assert.match(shell, /CATEGORY_TREE/);
  assert.match(store, /HFD_CATEGORY_CATALOGUE/);
  for (const name of ['Seating', 'Bedrooms', 'TV Units', 'Mirrors', 'Tables', 'Side Boards', 'Decoration']) {
    assert.match(index, new RegExp(`>${name}</span><span class="category-label-arrow" aria-hidden="true">↗</span></span>`));
  }
  assert.doesNotMatch(index, />Children Bedrooms ↗|>Living Room ↗|>Dining Room ↗|>Outdoor ↗/);
  assert.match(store, /category-label-arrow" aria-hidden="true">↗/);
  assert.match(shell, /header-search-input/);
  assert.match(shell, /SEARCH_ICON/);
  assert.match(shell, /\[search, input, camera\]\.forEach/);
  assert.match(store, /hfd-search-field-icon/);
});

test('Admin product form never exposes a Product ID or editable SKU', () => {
  const admin = fs.readFileSync(path.join(__dirname, '../admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  assert.doesNotMatch(admin, /product-id-field|product-id-display|Product ID/i);
  assert.doesNotMatch(adminJs, /syncProductIdDisplay|product-id-display/);
  assert.match(admin, /id="product-sku-display"[^>]*disabled/);
});

test('Admin product media upload paths use URL-safe product folder names', () => {
  const adminJs = fs.readFileSync(path.join(__dirname, '../assets/js/admin.js'), 'utf8');
  assert.match(adminJs, /const productFolder = String\(id \|\| "new"\)\.replace\(\/\[\^a-zA-Z0-9_-\]\/g, "_"\) \|\| "new"/);
  assert.match(adminJs, /const path = `\$\{productFolder\}\//);
  assert.equal(String('#1015').replace(/[^a-zA-Z0-9_-]/g, '_'), '_1015');
});

test('Product SKU is database-generated, permanent and non-reusable', () => {
  const m = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202612060001_account_addresses_skus.sql'), 'utf8');
  assert.match(m, /new\.sku := old\.sku/i);
  assert.match(m, /new\.sku := 'HFD-'/i);
  assert.match(m, /create sequence if not exists public\.hfd_product_sku_seq/i);
  assert.match(m, /create unique index if not exists products_sku_key/i);
  assert.doesNotMatch(m, /new\.sku := upper\(btrim\(new\.sku\)\)/i);
});

test('Checkout clears only purchased items after a successful order', () => {
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  const auth = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-supabase.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '../server/app.js'), 'utf8');
  const successIndex = store.indexOf('if (!res.ok) throw');
  const clearIndex = store.indexOf('!purchasedKeys.has');
  assert.ok(successIndex > -1 && clearIndex > successIndex, 'cart must clear only after a successful response');
  assert.match(store, /HFD_CLEAR_PURCHASED_CART/);
  assert.match(auth, /clearPurchasedCart/);
  assert.match(server, /from\("cart_items"\)\.delete\(\)/);
  assert.match(server, /\.in\("product_id", ids\)/);
  assert.match(store, /submitBtn\.disabled = true/);
  assert.match(store, /idempotencyKey/);
});

test('Collection pages map to the canonical categories and subcategories', () => {
  const store = fs.readFileSync(path.join(__dirname, '../assets/js/store.js'), 'utf8');
  const expected = {
    'poufs.html': ['seating', 'poufs'],
    'sofa.html': ['seating', 'sofa'],
    'arm-chair.html': ['seating', 'arm-chair'],
    'dining-chair.html': ['seating', 'dining-chair'],
    'ottomans.html': ['seating', 'ottomans'],
    'bench.html': ['seating', 'bench'],
    'bed.html': ['bedrooms', 'beds'],
    'nightstand.html': ['bedrooms', 'nightstands'],
    'console.html': ['tables', 'console'],
    'side-table.html': ['tables', 'side-table'],
    'coffee-table.html': ['tables', 'coffee-table'],
    'dining-table.html': ['tables', 'dining-table'],
    'table-lamp.html': ['decoration', 'table-lamp'],
    'vases-pots.html': ['decoration', 'vases-pots']
  };
  for (const [page, mapping] of Object.entries(expected)) {
    assert.match(store, new RegExp(`"${page}": \\["${mapping[0]}", "${mapping[1]}"\\]`), `${page} mapping missing`);
  }
});

test('Official HFD social links live in one central configuration', () => {
  const social = fs.readFileSync(path.join(__dirname, '../assets/js/hfd-social.js'), 'utf8');
  assert.match(social, /https:\/\/web\.facebook\.com\/homefurnituredesign1/);
  assert.match(social, /https:\/\/www\.instagram\.com\/hfdhomefurnituredesign\//);
  assert.match(social, /https:\/\/wa\.me\/201043611502/);
  assert.doesNotMatch(social, /201101079292|110 107 9292/);
  assert.match(social, /data-hfd-social/);
  assert.match(social, /anchor\.dataset\.hfdLabel =/);
  assert.match(social, /Sales & Support · \+20 104 361 1502/);
  assert.match(social, /rel = "noopener noreferrer"/);
  assert.doesNotMatch(social, /https:\/\/wa\.me\/['"]/);
  assert.doesNotMatch(social, /tiktok/i);
  const css = fs.readFileSync(path.join(__dirname, '../assets/css/store.css'), 'utf8');
  assert.match(social, /setAttribute\("aria-label", entry\.ariaLabel\)/);
  assert.doesNotMatch(social, /setAttribute\("title"/);
  assert.doesNotMatch(css, /\.hfd-social-links a::after/);
  // The assistant launcher is gone, so the HFD social button owns the corner.
  assert.match(css, /\.hfd-social-shortcut\{[^}]*bottom:18px !important/);
  assert.doesNotMatch(css, /\.hfd-social-shortcut\{[^}]*bottom:88px/);
});

test('Every storefront page loads the central social links and no placeholders remain', () => {
  const root = path.join(__dirname, '..');
  const pages = fs.readdirSync(root).filter(file => file.endsWith('.html'));
  let socialPages = 0;
  for (const file of pages) {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    if (!html.includes('hfd-social-links')) continue;
    socialPages += 1;
    assert.match(html, /assets\/js\/hfd-social\.js/, `${file} does not load hfd-social.js`);
    assert.match(html, /data-hfd-social="facebook"/, `${file} is missing the Facebook link`);
    assert.match(html, /data-hfd-social="instagram"/, `${file} is missing the Instagram link`);
    assert.match(html, /data-hfd-social="whatsapp"/, `${file} is missing the WhatsApp link`);
    assert.doesNotMatch(html, /data-hfd-social="whatsapp-(sales|support)"/, `${file} still has a retired WhatsApp link`);
    assert.doesNotMatch(html, /href="https:\/\/wa\.me\/"|href="https:\/\/www\.instagram\.com\/"|tiktok/i, `${file} still contains a placeholder social link`);
  }
  assert.ok(socialPages >= 30, `expected the social widget on the storefront pages, found ${socialPages}`);
  const admin = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  assert.match(admin, /assets\/js\/hfd-social\.js/);
  assert.match(admin, /data-hfd-social="whatsapp"/);
  assert.doesNotMatch(admin, /data-hfd-social="whatsapp-(sales|support)"/);
});

test('My Orders renders products, images, quantities, totals and delivery details', () => {
  const account = fs.readFileSync(path.join(__dirname, '../account.html'), 'utf8');
  for (const token of ['order_number', 'created_at', 'product_image', 'quantity', 'subtotal', 'order.total', 'payment_status', 'status', 'estimated_delivery_date', 'orderAddressLine', 'hfd-order-line__image', 'SKU']) {
    assert.ok(account.includes(token), `My Orders is missing ${token}`);
  }
});

