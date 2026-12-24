const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeRoomCategory, matchingProducts } = require("../assets/js/hfd-designer-catalog");

const products = [
  { id: "sofa", name: "HFD Sofa", categoryName: "Seating", subcategoryName: "Sofa", is_active: true },
  { id: "dining-chair", name: "Dining Chair", categoryName: "Seating", subcategoryName: "Dining Chair", is_active: true },
  { id: "bed", name: "Bed", categoryName: "Bedrooms", subcategoryName: "Beds", is_active: true },
  { id: "nightstand", name: "Nightstand", categoryName: "Bedrooms", subcategoryName: "Nightstands", is_active: true },
  { id: "inactive-bed", name: "Bed", categoryName: "Bedrooms", subcategoryName: "Beds", is_active: false },
  { id: "coffee-table", name: "Coffee Table", categoryName: "Tables", subcategoryName: "Coffee Table", is_active: true },
  { id: "dining-table", name: "Dining Table", categoryName: "Tables", subcategoryName: "Dining Table", is_active: true },
  { id: "mirror", name: "Mirror", categoryName: "Mirrors", tags: ["bathroom"], is_active: true },
  { id: "desk", name: "Office Desk", categoryName: "Tables", description: "Compact study workspace", is_active: true },
  { id: "kids-bed", name: "Children's Bed", categoryName: "Bedrooms", subcategoryName: "Beds", is_active: true },
  { id: "patio-bench", name: "Garden Patio Bench", categoryName: "Seating", subcategoryName: "Bench", is_active: true },
  { id: "unrelated", name: "Vase", categoryName: "Decoration", subcategoryName: "Vases & Pots", is_active: true }
];

test("room names normalize to supported categories without losing their source label", () => {
  assert.equal(normalizeRoomCategory("Lounge"), "Living Room");
  assert.equal(normalizeRoomCategory("Reception Room"), "Living Room");
  assert.equal(normalizeRoomCategory("Main Bedroom"), "Bedroom");
  assert.equal(normalizeRoomCategory("Master Bedroom"), "Master Bedroom");
  assert.equal(normalizeRoomCategory("Guest Bedroom"), "Guest Room");
  assert.equal(normalizeRoomCategory("Dining Area"), "Dining Room");
  assert.equal(normalizeRoomCategory("Kids' Nursery"), "Kids Room");
  assert.equal(normalizeRoomCategory("Balcony"), "Outdoor Space");
  assert.equal(normalizeRoomCategory("Unknown Area"), "Other");
});

test("catalog filtering ranks exact HFD category and subcategory matches and excludes inactive items", () => {
  assert.deepEqual(matchingProducts("Living Room", products).map(item => item.id), ["sofa", "coffee-table"]);
  assert.deepEqual(matchingProducts("Bedroom", products).map(item => item.id), ["bed", "nightstand", "kids-bed"]);
  assert.deepEqual(matchingProducts("Master Bedroom", products).map(item => item.id), ["bed", "nightstand", "kids-bed"]);
  assert.deepEqual(matchingProducts("Guest Room", products).map(item => item.id), ["bed", "nightstand", "kids-bed"]);
  assert.deepEqual(matchingProducts("Dining Room", products).map(item => item.id), ["dining-chair", "dining-table"]);
  assert.deepEqual(matchingProducts("Kitchen", products).map(item => item.id), []);
  assert.deepEqual(matchingProducts("Bathroom", products).map(item => item.id), ["mirror"]);
  assert.deepEqual(matchingProducts("Home Office", products).map(item => item.id), ["desk"]);
  assert.deepEqual(matchingProducts("Kids Room", products).map(item => item.id), ["kids-bed", "bed", "nightstand"]);
  assert.deepEqual(matchingProducts("Outdoor Space", products).map(item => item.id), ["patio-bench"]);
  assert.deepEqual(matchingProducts("Other", products), []);
  assert.equal(matchingProducts("Bedroom", products).some(item => item.id === "inactive-bed"), false);
  assert.equal(matchingProducts("Living Room", products).some(item => item.id === "unrelated"), false);
});
