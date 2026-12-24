/* HFD product Excel template, parser and import error report.

   The template is generated from the same canonical category catalogue that the
   admin dashboard and storefront use (optionally with the labels/order currently
   stored in the category tables). Import parsing is deliberately strict: the
   server never guesses a category, never silently drops a broken image URL and
   never writes a row that failed validation. */
"use strict";

const ExcelJS = require("exceljs");

const TEMPLATE_ROW_LIMIT = 500;
const VALIDATION_ROW_LIMIT = 1000;

const COLUMN_DEFS = [
  { key: "name", header: "Product Name", required: true, width: 32, note: "Required. The product title shown on the storefront." },
  { key: "description", header: "Description", width: 42, note: "Optional. Long product description." },
  { key: "category", header: "Category", required: true, width: 22, note: "Required. Choose one of the seven HFD categories." },
  { key: "subcategory", header: "Subcategory", width: 22, note: "Required for Seating, Bedrooms, Tables and Decoration. Leave blank for TV Units, Mirrors and Side Boards." },
  { key: "sku", header: "SKU", width: 20, note: "Optional. Leave blank to let HFD generate a permanent SKU. A manual SKU must be unique." },
  { key: "price", header: "Price EGP", required: true, width: 15, note: "Required. Non-negative price in Egyptian pounds." },
  { key: "salePrice", header: "Sale Price EGP", width: 17, note: "Optional. Must be zero or greater and cannot exceed the regular price." },
  { key: "size", header: "Size", width: 24, note: "Optional free text, for example 180 x 90 CM or King Size." },
  { key: "colors", header: "Colors", width: 30, note: "Optional. Use Name | #RRGGBB, separated by semicolons or new lines." },
  { key: "material", header: "Material", width: 24, note: "Optional material description." },
  { key: "image1", header: "Main Image URL", width: 40, note: "Optional. Must be a publicly accessible image URL or a local images/ path." },
  { key: "image2", header: "Image 2 URL", width: 40, note: "Optional gallery image. Maximum six images per product." },
  { key: "image3", header: "Image 3 URL", width: 40, note: "Optional gallery image." },
  { key: "image4", header: "Image 4 URL", width: 40, note: "Optional gallery image." },
  { key: "image5", header: "Image 5 URL", width: 40, note: "Optional gallery image." },
  { key: "image6", header: "Image 6 URL", width: 40, note: "Optional gallery image. Main + Image 2-6 are the six allowed images." },
  { key: "stock", header: "Stock Quantity", width: 17, note: "Optional whole number. Defaults to 0." },
  { key: "status", header: "Status", width: 14, note: "Active or Inactive. Defaults to Active." }
];

const HEADER_ALIASES = {
  productname: "name",
  name: "name",
  producttitle: "name",
  title: "name",
  description: "description",
  productdescription: "description",
  category: "category",
  categoryname: "category",
  subcategory: "subcategory",
  subcategoryname: "subcategory",
  sku: "sku",
  productsku: "sku",
  price: "price",
  priceegp: "price",
  unitprice: "price",
  unitpriceegp: "price",
  saleprice: "salePrice",
  salepriceegp: "salePrice",
  discountprice: "salePrice",
  discountpriceegp: "salePrice",
  size: "size",
  sizemeasurement: "size",
  measurement: "size",
  colors: "colors",
  colours: "colors",
  color: "colors",
  colour: "colors",
  material: "material",
  mainimageurl: "image1",
  mainimage: "image1",
  imageurl: "image1",
  primaryimageurl: "image1",
  image2url: "image2",
  image2: "image2",
  image3url: "image3",
  image3: "image3",
  image4url: "image4",
  image4: "image4",
  image5url: "image5",
  image5: "image5",
  image6url: "image6",
  image6: "image6",
  stock: "stock",
  stockquantity: "stock",
  quantity: "stock",
  qty: "stock",
  status: "status",
  active: "status"
};

const HEADER_LOOKUP = new Map(Object.entries(HEADER_ALIASES));

function normaliseHeader(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function displayHeader(definition) {
  return definition.required ? definition.header + " *" : definition.header;
}

function cellText(cell) {
  const value = cell && cell.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value.richText)) return value.richText.map(part => part.text || "").join("").trim();
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(" ").trim();
    if (value.text !== undefined && value.text !== null) return cellText({ value: value.text });
    if (value.result !== undefined && value.result !== null) return cellText({ value: value.result });
    if (value.hyperlink) return String(value.hyperlink).trim();
    if (value.richText) return cellText({ value });
  }
  return String(value).trim();
}

function parseMoney(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
  const cleaned = text.replace(/[^\d.,-]/g, "").replace(/,/g, "");
  if (!cleaned) return NaN;
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : NaN;
}

function parseStock(value) {
  const text = String(value ?? "").trim();
  if (!text) return 0;
  const cleaned = text.replace(/[^\d-]/g, "");
  if (!cleaned || !/^-?\d+$/.test(cleaned)) return NaN;
  return Math.trunc(Number(cleaned));
}

function parseStatus(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return { status: "Active", isActive: true, raw: "" };
  if (["active", "true", "1", "yes", "enabled", "published"].includes(text)) {
    return { status: "Active", isActive: true, raw: text };
  }
  if (["inactive", "false", "0", "no", "disabled", "draft", "unpublished"].includes(text)) {
    return { status: "Inactive", isActive: false, raw: text };
  }
  return { status: null, isActive: null, raw: text };
}

function parseColours(value) {
  const text = String(value ?? "").trim();
  if (!text) return { colours: [], errors: [] };
  const entries = text.split(/\r?\n|;/).map(entry => entry.trim()).filter(Boolean);
  const colours = [];
  const errors = [];
  for (const entry of entries) {
    const match = entry.match(/^(.+?)\s*[|:=]\s*(#[0-9a-f]{6})$/i);
    if (!match) {
      errors.push(`Colour "${entry.slice(0, 60)}" must use the format Name | #RRGGBB.`);
      continue;
    }
    const name = match[1].trim().slice(0, 60);
    const hex = match[2].toLowerCase();
    if (!name) {
      errors.push("Each colour needs a name before the hex value.");
      continue;
    }
    if (!colours.some(colour => colour.name.toLowerCase() === name.toLowerCase() && colour.hex === hex)) {
      colours.push({ name, hex });
    }
  }
  return { colours, errors };
}

function normaliseSku(value) {
  return String(value ?? "").trim().slice(0, 64);
}

function validateSku(value) {
  const sku = normaliseSku(value);
  if (!sku) return { sku: "", error: "" };
  if (!/^[A-Za-z0-9._-]+$/.test(sku)) {
    return { sku, error: "SKU may only contain letters, numbers, dashes, underscores and dots." };
  }
  return { sku, error: "" };
}

function quoteSheetName(name) {
  return "'" + String(name).replace(/'/g, "''") + "'";
}

function styleHeaderRow(worksheet, rowNumber = 1) {
  const row = worksheet.getRow(rowNumber);
  row.height = 26;
  row.eachCell({ includeEmpty: true }, cell => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F2A24" } };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD8CDBB" } },
      left: { style: "thin", color: { argb: "FFD8CDBB" } },
      bottom: { style: "thin", color: { argb: "FFD8CDBB" } },
      right: { style: "thin", color: { argb: "FFD8CDBB" } }
    };
  });
}

function styleSectionTitle(cell) {
  cell.font = { bold: true, size: 14, color: { argb: "FF2F2A24" } };
  cell.alignment = { vertical: "middle" };
}

function addInfoRow(worksheet, values, options = {}) {
  const row = worksheet.addRow(values);
  row.alignment = { vertical: "top", wrapText: true };
  if (options.bold) row.font = { bold: true };
  if (options.fill) {
    row.eachCell(cell => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: options.fill } };
    });
  }
  return row;
}

function buildProductTemplate(categories, options = {}) {
  const source = Array.isArray(categories) && categories.length ? categories : [];
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "HFD Home Furniture Designs";
  workbook.created = options.generatedAt ? new Date(options.generatedAt) : new Date();
  workbook.modified = workbook.created;
  workbook.lastModifiedBy = "HFD Admin";
  workbook.title = "HFD Product Import Template";
  workbook.subject = "Bulk product import template";
  workbook.description = "Fill the Products sheet, then import it from HFD Admin -> Product Management.";

  /* ---------------------------------------------------------------------- */
  /* Products sheet                                                         */
  /* ---------------------------------------------------------------------- */
  const products = workbook.addWorksheet("Products", {
    views: [{ state: "frozen", ySplit: 1 }],
    properties: { defaultRowHeight: 18 }
  });
  const headers = COLUMN_DEFS.map(displayHeader);
  products.addRow(headers);
  styleHeaderRow(products);
  COLUMN_DEFS.forEach((definition, index) => {
    const column = products.getColumn(index + 1);
    column.width = definition.width;
    column.key = definition.key;
    const headerCell = products.getCell(1, index + 1);
    headerCell.note = definition.note;
  });

  products.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMN_DEFS.length } };
  products.getRow(2).height = 18;
  products.getCell("A2").note = "Start entering products on this row. Delete any unused rows before importing, or leave them blank.";

  // Numeric and list validation. Validation is intentionally generous enough
  // to keep working in Excel, LibreOffice and Google Sheets while the preview
  // step enforces the real parent/child rules.
  const lastValidationRow = VALIDATION_ROW_LIMIT + 1;
  products.dataValidations.add(`C2:C${lastValidationRow}`, {
    type: "list",
    allowBlank: false,
    formulae: ["HFD_CATEGORIES"],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Choose a category",
    error: "Select one of the seven HFD categories from the list."
  });
  // Dependent dropdown: the valid subcategories are resolved from the category
  // chosen on the same row. INDIRECT() references a named range per category,
  // which Microsoft Excel supports in list validation. Categories without
  // subcategories point at a blank cell so the cell stays empty (allowBlank).
  products.dataValidations.add(`D2:D${lastValidationRow}`, {
    type: "list",
    allowBlank: true,
    formulae: [`INDIRECT("HFD_SUB_"&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($C2," ","_"),"&","_"),"-","_"),"/","_"))`],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Choose a valid subcategory",
    error: "Select a subcategory that belongs to the chosen category, or leave this blank when the category has no subcategories (TV Units, Mirrors, Side Boards)."
  });
  products.dataValidations.add(`F2:G${lastValidationRow}`, {
    type: "decimal",
    operator: "greaterThanOrEqual",
    formulae: [0],
    allowBlank: true,
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Invalid amount",
    error: "Enter a zero or positive amount in EGP."
  });
  products.dataValidations.add(`Q2:Q${lastValidationRow}`, {
    type: "whole",
    operator: "greaterThanOrEqual",
    formulae: [0],
    allowBlank: true,
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Invalid stock quantity",
    error: "Stock must be a whole number of zero or more."
  });
  products.dataValidations.add(`R2:R${lastValidationRow}`, {
    type: "list",
    allowBlank: true,
    formulae: ["HFD_STATUS"],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Invalid status",
    error: "Choose Active or Inactive."
  });

  /* ---------------------------------------------------------------------- */
  /* Lists (hidden) used by the dropdowns                                   */
  /* ---------------------------------------------------------------------- */
  // Each category gets its own column and named range so the Subcategory
  // validation can use INDIRECT() against the row's Category cell. This is a
  // genuine Excel dependent dropdown, not a single flat list.
  const subcategoryRangeName = name =>
    "HFD_SUB_" + String(name).trim().replace(/[^A-Za-z0-9_.]/g, "_");
  const lists = workbook.addWorksheet("Lists", { state: "hidden" });
  const categoryNames = source.map(category => category.name);
  const subcategoryNames = [];
  const categoryGroups = source.map(category => {
    const names = (category.subcategories || [])
      .map(subcategory => String(subcategory.name || "").trim())
      .filter(Boolean);
    names.forEach(name => { if (!subcategoryNames.includes(name)) subcategoryNames.push(name); });
    return {
      rangeName: subcategoryRangeName(category.name),
      names
    };
  });
  lists.addRow([
    "Categories", "Subcategories", "Status",
    ...source.map(category => category.name)
  ]);
  const listRows = Math.max(categoryNames.length, subcategoryNames.length, 2);
  for (let index = 0; index < listRows; index += 1) {
    lists.addRow([
      categoryNames[index] || null,
      subcategoryNames[index] || null,
      index === 0 ? "Active" : index === 1 ? "Inactive" : null,
      ...categoryGroups.map(group => group.names[index] || null)
    ]);
  }
  lists.getColumn(1).width = 24;
  lists.getColumn(2).width = 24;
  lists.getColumn(3).width = 14;
  categoryGroups.forEach((group, index) => {
    lists.getColumn(index + 4).width = 24;
  });
  styleHeaderRow(lists);

  // Named ranges are what the data-validation formulas point at. They are
  // understood by Microsoft Excel, LibreOffice Calc and Google Sheets.
  if (categoryNames.length) {
    workbook.definedNames.add(`${quoteSheetName("Lists")}!$A$2:$A$${categoryNames.length + 1}`, "HFD_CATEGORIES");
  }
  if (subcategoryNames.length) {
    workbook.definedNames.add(`${quoteSheetName("Lists")}!$B$2:$B$${subcategoryNames.length + 1}`, "HFD_SUBCATEGORIES");
  }
  workbook.definedNames.add(`${quoteSheetName("Lists")}!$C$2:$C$3`, "HFD_STATUS");
  // One named range per category. A category with no subcategories still gets
  // a range pointing at a single blank cell, so its dropdown is empty instead
  // of throwing a #REF! when INDIRECT() is evaluated.
  categoryGroups.forEach((group, index) => {
    const column = String.fromCharCode(65 + index + 3); // D, E, F...
    const endRow = Math.max(2, group.names.length + 1);
    workbook.definedNames.add(
      `${quoteSheetName("Lists")}!$${column}$2:$${column}$${endRow}`,
      group.rangeName
    );
  });

  /* ---------------------------------------------------------------------- */
  /* Instructions                                                           */
  /* ---------------------------------------------------------------------- */
  const instructions = workbook.addWorksheet("Instructions", {
    views: [{ state: "frozen", ySplit: 2 }]
  });
  instructions.getColumn(1).width = 30;
  instructions.getColumn(2).width = 105;
  const title = instructions.getCell("A1");
  title.value = "HFD Product Import Instructions";
  styleSectionTitle(title);
  instructions.mergeCells("A1:B1");
  instructions.getRow(1).height = 24;

  const instructionRows = [
    ["Before you start", "Use the Products sheet. The header row is row 1; enter one product per row starting at row 2. Do not rename, reorder or delete the header columns."],
    ["Required columns", "Product Name, Category and Price EGP are required for every product."],
    ["Categories", "Use one of the seven categories from the dropdown: Seating, Bedrooms, TV Units, Mirrors, Tables, Side Boards or Decoration."],
    ["Subcategories", "After choosing a Category, the Subcategory dropdown only shows that category's valid options. Seating requires Poufs, Sofa, Arm Chair, Dining Chair, Ottomans or Bench. Bedrooms requires Beds or Nightstands. Tables requires Console, Side Table, Coffee Table or Dining Table. Decoration requires Table Lamp or Vases & Pots. TV Units, Mirrors and Side Boards do not use subcategories - leave the cell blank."],
    ["SKU", "Optional. Leave blank to let HFD generate a permanent, unique SKU when the product is saved. A manual SKU must be unique in the file and must not already exist in the catalogue. Duplicate manual SKUs are never imported."],
    ["Price and sale price", "Enter numbers in EGP. Sale Price EGP is optional; when supplied it must be zero or greater and cannot be higher than the regular price."],
    ["Size and material", "Size is free text (for example 180 x 90 CM or King Size). Material is optional free text and is stored with the product attributes."],
    ["Colors", "Optional. Use Name | #RRGGBB, separated by semicolons or new lines. Example: Natural | #b99a75; Walnut | #6b4a33."],
    ["Images", "Enter a publicly accessible http(s) image URL or a local images/ path. Main Image URL plus Image 2-6 gives a maximum of six images. The import preview checks every image and refuses to save broken references."],
    ["Stock and status", "Stock Quantity is a whole number (default 0). Status is Active or Inactive (default Active). Inactive products are saved but hidden from the storefront."],
    ["Rows with errors", "Invalid rows are highlighted in the preview and are never imported. Download the Import Error Report Excel file to see the exact reason for every failed row."],
    ["Limits and safety", "Maximum 500 product rows and 8 MB per workbook. Nothing is saved until you review the preview and press Import. Existing products are never overwritten, and every save is checked again on the server."],
    ["Retrying", "Rows that fail because of a temporary save error can be retried from the results panel without creating duplicates."]
  ];
  instructionRows.forEach(([label, text]) => {
    const row = addInfoRow(instructions, [label, text], { bold: false });
    row.getCell(1).font = { bold: true, color: { argb: "FF5B5348" } };
    row.getCell(2).alignment = { vertical: "top", wrapText: true };
    row.height = Math.max(20, Math.ceil(String(text).length / 105) * 18 + 4);
  });
  instructions.getCell("A" + (instructionRows.length + 3)).value = "Tip: the Categories & Subcategories sheet lists every valid pair.";
  instructions.getCell("A" + (instructionRows.length + 3)).font = { italic: true, color: { argb: "FF7A7368" } };

  /* ---------------------------------------------------------------------- */
  /* Categories & Subcategories                                             */
  /* ---------------------------------------------------------------------- */
  const categorySheet = workbook.addWorksheet("Categories & Subcategories", {
    views: [{ state: "frozen", ySplit: 1 }]
  });
  categorySheet.addRow(["Category", "Subcategory", "Subcategory required?"]);
  styleHeaderRow(categorySheet);
  categorySheet.getColumn(1).width = 26;
  categorySheet.getColumn(2).width = 26;
  categorySheet.getColumn(3).width = 24;
  source.forEach(category => {
    const children = (category.subcategories || []).filter(subcategory => String(subcategory.name || "").trim());
    if (!children.length) {
      categorySheet.addRow([category.name, "", "No - leave blank"]);
      return;
    }
    children.forEach(subcategory => {
      categorySheet.addRow([category.name, subcategory.name, "Yes"]);
    });
  });
  categorySheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 3 } };
  categorySheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { vertical: "middle" };
    row.getCell(3).alignment = { vertical: "middle" };
  });

  return workbook;
}

async function buildProductTemplateBuffer(categories, options = {}) {
  const workbook = buildProductTemplate(categories, options);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function findHeaderRow(worksheet) {
  const maxScan = Math.min(worksheet.rowCount || 0, 20);
  for (let rowNumber = 1; rowNumber <= maxScan; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    let matches = 0;
    row.eachCell({ includeEmpty: false }, cell => {
      if (HEADER_LOOKUP.has(normaliseHeader(cellText(cell)))) matches += 1;
    });
    if (matches >= 2) return rowNumber;
  }
  return 0;
}

function mapHeaders(worksheet, headerRowNumber) {
  const mapping = {};
  const unknown = [];
  const duplicates = [];
  const row = worksheet.getRow(headerRowNumber);
  const lastColumn = Math.max(row.cellCount || 0, worksheet.columnCount || 0);
  for (let column = 1; column <= lastColumn; column += 1) {
    const text = cellText(row.getCell(column));
    if (!text) continue;
    const key = HEADER_LOOKUP.get(normaliseHeader(text));
    if (!key) {
      unknown.push(text);
      continue;
    }
    if (mapping[key]) {
      duplicates.push(text);
      continue;
    }
    mapping[key] = column;
  }
  return { mapping, unknown, duplicates };
}

function readProductRow(worksheet, rowNumber, mapping) {
  const value = key => mapping[key] ? cellText(worksheet.getRow(rowNumber).getCell(mapping[key])) : "";
  const imageUrls = [];
  for (const key of ["image1", "image2", "image3", "image4", "image5", "image6"]) {
    const text = value(key);
    if (!text) continue;
    text.split(/\r?\n|;/).map(entry => entry.trim()).filter(Boolean).forEach(url => {
      if (!imageUrls.includes(url)) imageUrls.push(url);
    });
  }
  const stockRaw = value("stock");
  const status = parseStatus(value("status"));
  const colours = parseColours(value("colors"));
  const skuResult = validateSku(value("sku"));
  return {
    rowNumber,
    name: value("name"),
    description: value("description"),
    category: value("category"),
    subcategory: value("subcategory"),
    sku: skuResult.sku,
    skuError: skuResult.error,
    priceRaw: value("price"),
    price: parseMoney(value("price")),
    salePriceRaw: value("salePrice"),
    salePrice: parseMoney(value("salePrice")),
    size: value("size"),
    colorsRaw: value("colors"),
    colours: colours.colours,
    colourErrors: colours.errors,
    material: value("material"),
    imageUrls: imageUrls.slice(0, 6),
    extraImageCount: Math.max(0, imageUrls.length - 6),
    stockRaw,
    stock: parseStock(stockRaw),
    statusRaw: status.raw,
    status: status.status,
    isActive: status.isActive
  };
}

function parseProductWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  return workbook.xlsx.load(buffer).then(() => {
    const sheet = workbook.getWorksheet("Products")
      || workbook.worksheets.find(worksheet => normaliseHeader(worksheet.name) === "products")
      || workbook.worksheets[0];
    if (!sheet) {
      throw Object.assign(new Error("The workbook does not contain any worksheets."), { status: 400 });
    }
    const headerRowNumber = findHeaderRow(sheet);
    if (!headerRowNumber) {
      throw Object.assign(new Error("Could not find the header row. Use the HFD template and keep Product Name, Category and Price EGP in the Products sheet."), { status: 400 });
    }
    const { mapping, unknown, duplicates } = mapHeaders(sheet, headerRowNumber);
    const required = COLUMN_DEFS.filter(definition => definition.required);
    const missing = required.filter(definition => !mapping[definition.key]).map(definition => definition.header);
    if (missing.length) {
      throw Object.assign(new Error("Missing required column(s): " + missing.join(", ") + ". Download a fresh HFD template and copy your rows into it."), { status: 400 });
    }
    if (duplicates.length) {
      throw Object.assign(new Error("Duplicate column(s) found: " + duplicates.join(", ") + ". Keep one column per field."), { status: 400 });
    }

    const rows = [];
    let blankRows = 0;
    const lastRow = sheet.lastRow ? sheet.lastRow.number : headerRowNumber;
    for (let rowNumber = headerRowNumber + 1; rowNumber <= lastRow; rowNumber += 1) {
      const row = readProductRow(sheet, rowNumber, mapping);
      const hasContent = Boolean(row.name || row.description || row.category || row.subcategory || row.sku
        || row.priceRaw || row.salePriceRaw || row.size || row.colorsRaw || row.material
        || row.imageUrls.length || row.stockRaw || row.statusRaw);
      if (!hasContent) {
        blankRows += 1;
        continue;
      }
      rows.push(row);
    }
    if (rows.length > TEMPLATE_ROW_LIMIT) {
      throw Object.assign(new Error(`This workbook contains ${rows.length} products. Import at most ${TEMPLATE_ROW_LIMIT} rows at a time.`), { status: 400 });
    }
    return {
      sheetName: sheet.name,
      headerRowNumber,
      headers: { mapping, unknown, duplicates },
      rows,
      blankRows
    };
  }).catch(error => {
    if (error && error.status) throw error;
    throw Object.assign(new Error("This file is not a readable .xlsx workbook. Download a fresh HFD template and try again."), { status: 400 });
  });
}

function addReportHeader(worksheet) {
  styleHeaderRow(worksheet);
  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: worksheet.columnCount || 1 }
  };
}

function setColumnWidths(worksheet, widths) {
  widths.forEach((width, index) => { worksheet.getColumn(index + 1).width = width; });
}

function buildImportErrorReport(record) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "HFD Home Furniture Designs";
  workbook.created = new Date();
  workbook.title = "HFD Product Import Error Report";
  workbook.subject = "Failed and skipped product import rows";

  const rows = Array.isArray(record.rows) ? record.rows : [];
  const summary = record.summary || {};
  const resultRows = rows.map(row => ({ row, result: row.result || {} }));
  const failed = resultRows.filter(({ row, result }) =>
    row.valid === false || ["failed", "skipped"].includes(result.status));

  const summarySheet = workbook.addWorksheet("Summary");
  summarySheet.getColumn(1).width = 34;
  summarySheet.getColumn(2).width = 60;
  summarySheet.addRow(["HFD Product Import Error Report"]);
  summarySheet.mergeCells("A1:B1");
  styleSectionTitle(summarySheet.getCell("A1"));
  summarySheet.getRow(1).height = 26;

  const entries = [
    ["Source file", record.fileName || "Product import"],
    ["Generated", new Date().toISOString()],
    ["Total rows", summary.totalRows || rows.length],
    ["Imported", summary.imported || 0],
    ["Failed rows", summary.failed || 0],
    ["Invalid rows (not imported)", summary.invalidRows || 0],
    ["Save failures", summary.saveFailed || 0],
    ["Duplicate / skipped", summary.skippedDuplicates || 0],
    ["Generated SKUs", summary.generatedSkus || 0],
    ["Pending rows", summary.pending || 0]
  ];
  entries.forEach(([label, value]) => {
    const row = summarySheet.addRow([label, value]);
    row.getCell(1).font = { bold: true, color: { argb: "FF5B5348" } };
  });

  const imported = resultRows.filter(({ result }) => result.status === "imported");
  if (imported.length) {
    summarySheet.addRow([]);
    const generatedTitle = summarySheet.addRow(["Imported product SKUs"]);
    generatedTitle.getCell(1).font = { bold: true, size: 12 };
    imported.forEach(({ row, result }) => {
      summarySheet.addRow([result.productName || row.name || "", result.sku || row.sku || "(generated)"]);
    });
  }

  const failedSheet = workbook.addWorksheet("Failed Rows");
  failedSheet.addRow(["Row", "Product Name", "Category", "Subcategory", "SKU", "Price EGP", "Reasons", "Image errors"]);
  addReportHeader(failedSheet);
  setColumnWidths(failedSheet, [8, 32, 20, 20, 20, 14, 80, 50]);
  if (!failed.length) {
    const row = failedSheet.addRow(["-", "No failed rows", "", "", "", "", "Every processed row was imported successfully.", ""]);
    row.getCell(2).font = { italic: true, color: { argb: "FF5F7A5B" } };
  } else {
    failed.forEach(({ row, result }) => {
      const reasons = [];
      if (Array.isArray(row.errors)) reasons.push(...row.errors);
      if (result.message && !reasons.includes(result.message)) reasons.push(result.message);
      const imageErrors = Array.isArray(row.imageValidation)
        ? row.imageValidation.filter(image => !image.ok).map(image => `${image.url}: ${image.reason}`)
        : [];
      const reportRow = failedSheet.addRow([
        row.rowNumber,
        row.name || "",
        row.categoryName || row.category || "",
        row.subcategoryName || row.subcategory || "",
        row.sku || "(auto)",
        Number.isFinite(row.price) ? row.price : (row.priceRaw || ""),
        reasons.join("\n") || "Row validation failed.",
        imageErrors.join("\n")
      ]);
      reportRow.alignment = { vertical: "top", wrapText: true };
      reportRow.height = Math.max(20, Math.min(160, (reasons.join(" ").length / 80 + 1) * 18));
    });
  }

  const validSheet = workbook.addWorksheet("Valid Rows");
  validSheet.addRow(["Row", "Product Name", "Category", "Subcategory", "SKU", "Price EGP", "Images", "Import status"]);
  addReportHeader(validSheet);
  setColumnWidths(validSheet, [8, 32, 20, 20, 20, 14, 12, 18]);
  const validRows = resultRows.filter(({ row }) => row.valid !== false);
  if (!validRows.length) {
    validSheet.addRow(["-", "No valid rows", "", "", "", "", "", ""]);
  } else {
    validRows.forEach(({ row, result }) => {
      validSheet.addRow([
        row.rowNumber,
        row.name || "",
        row.categoryName || row.category || "",
        row.subcategoryName || row.subcategory || "",
        result.sku || row.sku || "(auto)",
        Number.isFinite(row.price) ? row.price : (row.priceRaw || ""),
        (row.imageUrls || []).length,
        result.status || "pending"
      ]);
    });
  }

  return workbook;
}

async function buildImportErrorReportBuffer(record) {
  const workbook = buildImportErrorReport(record);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = {
  COLUMN_DEFS,
  TEMPLATE_ROW_LIMIT,
  VALIDATION_ROW_LIMIT,
  normaliseHeader,
  normaliseSku,
  parseMoney,
  parseStock,
  parseStatus,
  parseColours,
  validateSku,
  buildProductTemplate,
  buildProductTemplateBuffer,
  parseProductWorkbook,
  buildImportErrorReport,
  buildImportErrorReportBuffer
};
