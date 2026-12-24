const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const catalogue = require('../assets/js/hfd-categories.js');
const excel = require('../server/services/product-excel.js');

const ROOT = path.join(__dirname, '..');
const categorySource = () => catalogue.CATEGORY_TREE.map(category => ({
  slug: category.slug,
  name: category.name,
  sort_order: category.sort_order || 0,
  subcategories: (category.subcategories || []).map((sub, index) => ({
    slug: sub.slug,
    name: sub.name,
    sort_order: (index + 1) * 10
  }))
}));

async function loadWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

async function sampleWorkbook(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Products');
  sheet.addRow(excel.COLUMN_DEFS.map(definition => definition.header));
  rows.forEach(row => sheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('Excel template contains the Products, Instructions and Categories worksheets', async () => {
  const buffer = await excel.buildProductTemplateBuffer(categorySource());
  assert.ok(buffer.length > 5000, 'template should not be empty');
  const workbook = await loadWorkbook(buffer);
  const names = workbook.worksheets.map(sheet => sheet.name);
  assert.deepEqual(names, ['Products', 'Lists', 'Instructions', 'Categories & Subcategories']);

  const products = workbook.getWorksheet('Products');
  const headers = products.getRow(1).values.slice(1);
  const expected = [
    'Product Name *', 'Description', 'Category *', 'Subcategory', 'SKU',
    'Price EGP *', 'Sale Price EGP', 'Size', 'Colors', 'Material',
    'Main Image URL', 'Image 2 URL', 'Image 3 URL', 'Image 4 URL',
    'Image 5 URL', 'Image 6 URL', 'Stock Quantity', 'Status'
  ];
  assert.deepEqual(headers, expected);
});

test('Excel template includes a real dependent category/subcategory dropdown', async () => {
  const buffer = await excel.buildProductTemplateBuffer(categorySource());
  const workbook = await loadWorkbook(buffer);
  const products = workbook.getWorksheet('Products');
  const validations = products.dataValidations.model;
  const byAddress = Object.values(validations).map(validation => ({
    type: validation.type,
    formulae: validation.formulae || []
  }));
  assert.ok(byAddress.some(validation => validation.type === 'list' && validation.formulae.includes('HFD_CATEGORIES')));
  // The Subcategory dropdown must depend on the row's Category through INDIRECT,
  // not point at one flat list.
  assert.ok(byAddress.some(validation => validation.type === 'list'
    && validation.formulae.some(formula => /INDIRECT\("HFD_SUB_"&/.test(formula))));
  assert.ok(byAddress.some(validation => validation.type === 'list' && validation.formulae.includes('HFD_STATUS')));

  const names = [];
  workbook.definedNames.forEach((name, cell) => names.push({ name, cell }));
  const defined = new Set(names.map(entry => entry.name));
  for (const name of ['HFD_CATEGORIES', 'HFD_SUBCATEGORIES', 'HFD_STATUS']) {
    assert.ok(defined.has(name), `${name} defined name missing`);
  }
  // Every category gets its own subcategory range, including categories with
  // no subcategories (an empty range keeps the cell valid and blank).
  for (const category of catalogue.CATEGORY_TREE) {
    const expected = 'HFD_SUB_' + category.name.replace(/[^A-Za-z0-9_.]/g, '_');
    assert.ok(defined.has(expected), `${expected} defined name missing`);
  }
});

test('Categories worksheet lists every valid parent and child pair', async () => {
  const buffer = await excel.buildProductTemplateBuffer(categorySource());
  const workbook = await loadWorkbook(buffer);
  const sheet = workbook.getWorksheet('Categories & Subcategories');
  const pairs = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    pairs.push([String(row.getCell(1).value || ''), String(row.getCell(2).value || '')]);
  });
  const flat = pairs.map(pair => pair.join(' / '));
  assert.ok(flat.includes('Seating / Sofa'));
  assert.ok(flat.includes('Seating / Poufs'));
  assert.ok(flat.includes('Bedrooms / Nightstands'));
  assert.ok(flat.includes('Tables / Coffee Table'));
  assert.ok(flat.includes('Decoration / Vases & Pots'));
  const direct = pairs.filter(([, child]) => !child).map(([parent]) => parent);
  assert.ok(direct.includes('TV Units'));
  assert.ok(direct.includes('Mirrors'));
  assert.ok(direct.includes('Side Boards'));
});

test('Workbook parser reads aliases, images, colours and money values', async () => {
  const buffer = await sampleWorkbook([[
    'Sofa L - Shape', 'Three-seat sofa', 'Seating', 'Sofa', 'SKU-100',
    '25,000 EGP', '21000', '180x90 CM', 'Natural | #b99a75; Walnut | #6b4a33',
    'Oak', 'https://example.com/one.jpg', 'https://example.com/two.jpg',
    '', '', '', '', '4', 'Active'
  ]]);
  const parsed = await excel.parseProductWorkbook(buffer);
  assert.equal(parsed.rows.length, 1);
  const row = parsed.rows[0];
  assert.equal(row.name, 'Sofa L - Shape');
  assert.equal(row.category, 'Seating');
  assert.equal(row.subcategory, 'Sofa');
  assert.equal(row.sku, 'SKU-100');
  assert.equal(row.price, 25000);
  assert.equal(row.salePrice, 21000);
  assert.equal(row.stock, 4);
  assert.equal(row.status, 'Active');
  assert.equal(row.isActive, true);
  assert.equal(row.imageUrls.length, 2);
  assert.deepEqual(row.colours, [{ name: 'Natural', hex: '#b99a75' }, { name: 'Walnut', hex: '#6b4a33' }]);
});

test('Workbook parser rejects files without the required headers', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Products').addRow(['Product Name', 'Description']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  await assert.rejects(() => excel.parseProductWorkbook(buffer), /Missing required column/);
});

test('Workbook parser rejects duplicate columns and non-workbook bytes', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Products');
  sheet.addRow(['Product Name', 'Category', 'Price EGP', 'Category']);
  const duplicate = Buffer.from(await workbook.xlsx.writeBuffer());
  await assert.rejects(() => excel.parseProductWorkbook(duplicate), /Duplicate column/);
  await assert.rejects(() => excel.parseProductWorkbook(Buffer.from('not an xlsx file')), /not a readable \.xlsx/);
});

test('Import error report contains failed rows, reasons and image errors', async () => {
  const record = {
    fileName: 'products.xlsx',
    summary: {
      totalRows: 2, imported: 1, failed: 1, invalidRows: 1,
      saveFailed: 0, skippedDuplicates: 0, generatedSkus: 0, pending: 0
    },
    rows: [
      {
        rowNumber: 2, name: 'Good Sofa', categoryName: 'Seating', subcategoryName: 'Sofa',
        sku: 'SKU-1', price: 9000, valid: true,
        result: { status: 'imported', sku: 'SKU-1' }
      },
      {
        rowNumber: 3, name: 'Broken Mirror', categoryName: 'Mirrors', subcategoryName: '',
        sku: '', price: 1200, valid: false,
        errors: ['Price EGP must be a valid non-negative number.'],
        imageValidation: [{ url: 'https://example.com/missing.jpg', ok: false, reason: 'HTTP 404' }],
        result: { status: 'skipped', message: 'Row validation failed.' }
      }
    ]
  };
  const buffer = await excel.buildImportErrorReportBuffer(record);
  const workbook = await loadWorkbook(buffer);
  const summary = workbook.getWorksheet('Summary');
  assert.equal(summary.getCell('A1').value, 'HFD Product Import Error Report');
  const failed = workbook.getWorksheet('Failed Rows');
  const values = [];
  failed.eachRow((row, rowNumber) => {
    if (rowNumber > 1) values.push(row.values.slice(1).map(value => String(value ?? '')));
  });
  const flattened = values.flat().join('\n');
  assert.match(flattened, /Broken Mirror/);
  assert.match(flattened, /Price EGP must be a valid non-negative number/);
  assert.match(flattened, /HTTP 404/);
  const valid = workbook.getWorksheet('Valid Rows');
  assert.match(valid.getRow(2).values.join(' '), /Good Sofa/);
});

test('Server exposes authenticated template, preview, run and report routes', () => {
  const app = fs.readFileSync(path.join(ROOT, 'server/app.js'), 'utf8');
  assert.match(app, /\/api\/admin\/products\/template\.xlsx/);
  assert.match(app, /\/api\/admin\/products\/import\/preview/);
  assert.match(app, /\/api\/admin\/products\/import\/run/);
  assert.match(app, /report\\\.xlsx/);
  for (const handler of ['handleProductTemplate', 'handleProductImportPreview', 'handleProductImportRun', 'handleProductImportReport']) {
    assert.match(app, new RegExp(`async function ${handler}[\\s\\S]*?requireAdmin\\(req, supabaseAdmin\\)`), `${handler} must verify the admin session`);
  }
  assert.match(app, /buildProductPayload\(importBodyFromRow/);
  assert.match(app, /insertProductRow\(payload, schema\)/);
  assert.match(app, /ensureProductSku\(inserted, schema\)/);
  assert.match(app, /nextImportSku/);
  assert.match(app, /if \(record\.running\)/);
  assert.match(app, /if \(activeRecord\) activeRecord\.running = false;/);
  assert.match(app, /manualSku: sku \|\| ""/);
  assert.match(app, /manualSkuSet: new Set\(rows\.filter/);
  assert.match(app, /!record\.manualSkuSet\?\.has\(sku\.toUpperCase\(\)\)/);
  assert.match(app, /const manualSku = String\(row\.manualSku \|\| ""\)/);
  assert.match(app, /String\(row\.assignedSku \|\| ""\)/);
  assert.match(app, /fetchExistingSkuSet/);
  assert.match(app, /validateImageReference/);
  assert.match(app, /isPrivateImageHost/);
});

test('Admin Product Management exposes the two import buttons and preview controls', () => {
  const admin = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'assets/js/admin.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'assets/css/admin-dashboard.css'), 'utf8');
  for (const id of ['download-template-btn', 'import-products-btn', 'import-products-file', 'import-panel',
    'import-progress-fill', 'import-summary', 'import-preview', 'import-confirm-btn', 'import-retry-btn',
    'import-download-errors-btn', 'import-cancel-btn']) {
    assert.match(admin, new RegExp(`id="${id}"`), `${id} is missing`);
  }
  assert.match(admin, /Download Excel Template/);
  assert.match(admin, /Import Excel/);
  assert.match(adminJs, /previewProductImport/);
  assert.match(adminJs, /runProductImport/);
  assert.match(adminJs, /downloadImportErrorReport/);
  assert.match(adminJs, /confirmDialog/);
  assert.match(adminJs, /showImportProgress/);
  assert.match(css, /\.import-progress-track\{/);
  assert.match(css, /\.import-summary-grid\{/);
});

test('Admin product updates never allow an existing SKU to change', () => {
  const app = fs.readFileSync(path.join(ROOT, 'server/app.js'), 'utf8');
  assert.match(app, /const existingSku = productText\(existing\.sku \?\? existing\.attributes\?\.sku, 64\);/);
  assert.match(app, /if \(existingSku\) attributes\.sku = existingSku;/);
  assert.match(app, /else delete attributes\.sku;/);
  assert.match(app, /delete patch\.sku;/);
});

test('Bulk import migration keeps SKUs permanent and unique', () => {
  const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/202612090001_product_import_manual_sku.sql'), 'utf8');
  assert.match(migration, /new\.sku := old\.sku/i);
  assert.match(migration, /create unique index if not exists products_sku_key/i);
  assert.match(migration, /if new\.sku is not null and btrim\(new\.sku\) <> ''/i);
  assert.doesNotMatch(migration, /delete\s+from\s+public\.products/i);
});
