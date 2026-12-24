"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { createServer } = require("../server/app");
const HeroBanners = require("../server/services/hero-banners");

function createPngBuffer(width, height) {
  // Minimal valid PNG header + IHDR chunk (enough for magic-byte + dimension detection)
  const buf = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 2; // color type
  return buf;
}

function createMemoryHeroSupabase({ missingTable = false } = {}) {
  const rows = [];
  const uploaded = new Map();

  function makeQuery(table) {
    const state = {
      filters: [],
      orders: [],
      mode: "select",
      payload: null,
      singleMode: null
    };

    const execute = async () => {
      if (missingTable) {
        return {
          data: null,
          error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }
        };
      }
      if (table !== "hero_banners") {
        return { data: null, error: { code: "PGRST205", message: `Unexpected table ${table}` } };
      }

      const matchesFilters = row => state.filters.every(fn => fn(row));

      if (state.mode === "insert") {
        const row = { id: crypto.randomUUID(), ...state.payload };
        if (row.is_active !== false && rows.some(r => r.is_active !== false && Number(r.sort_order) === Number(row.sort_order))) {
          return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint hero_banners_active_position_key" } };
        }
        rows.push(row);
        return { data: { ...row }, error: null };
      }

      if (state.mode === "update") {
        const targets = rows.filter(matchesFilters);
        for (const target of targets) {
          const next = { ...target, ...state.payload };
          if (next.is_active !== false && rows.some(r => r.id !== target.id && r.is_active !== false && Number(r.sort_order) === Number(next.sort_order))) {
            return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint hero_banners_active_position_key" } };
          }
          Object.assign(target, next);
        }
        const first = targets[0] ? { ...targets[0] } : null;
        return { data: state.singleMode ? first : targets.map(r => ({ ...r })), error: null };
      }

      if (state.mode === "delete") {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (matchesFilters(rows[i])) rows.splice(i, 1);
        }
        return { data: null, error: null };
      }

      let result = rows.filter(matchesFilters).map(r => ({ ...r }));
      if (state.orders.length) {
        result.sort((a, b) => {
          for (const ord of state.orders) {
            const av = a[ord.col];
            const bv = b[ord.col];
            if (av === bv) continue;
            if (av < bv) return ord.ascending ? -1 : 1;
            return ord.ascending ? 1 : -1;
          }
          return 0;
        });
      }
      if (state.singleMode === "maybeSingle") return { data: result[0] || null, error: null };
      if (state.singleMode === "single") {
        if (!result[0]) return { data: null, error: { code: "PGRST116", message: "No rows" } };
        return { data: result[0], error: null };
      }
      return { data: result, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { state.mode = "insert"; state.payload = payload; return builder; },
      update(payload) { state.mode = "update"; state.payload = payload; return builder; },
      delete() { state.mode = "delete"; return builder; },
      eq(col, val) { state.filters.push(r => r[col] === val); return builder; },
      order(col, opts = {}) { state.orders.push({ col, ascending: opts.ascending !== false }); return builder; },
      single() { state.singleMode = "single"; return execute(); },
      maybeSingle() { state.singleMode = "maybeSingle"; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return builder;
  }

  return {
    rows,
    uploaded,
    from: table => makeQuery(table),
    storage: {
      from(bucket) {
        return {
          async upload(objectPath, buffer, options) {
            uploaded.set(`${bucket}/${objectPath}`, { size: buffer.length, contentType: options?.contentType });
            return { data: { path: objectPath }, error: null };
          },
          getPublicUrl(objectPath) {
            return { data: { publicUrl: `https://cdn.example.test/storage/v1/object/public/${bucket}/${objectPath}` } };
          }
        };
      }
    }
  };
}

test("Hero banner migration is independent of AI Studio and enforces unique active positions", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612110001_hero_banners.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.hero_banners/i);
  assert.match(sql, /desktop_image_width integer/i);
  assert.match(sql, /desktop_image_height integer/i);
  assert.match(sql, /desktop_image_size_bytes bigint/i);
  assert.match(sql, /create unique index if not exists hero_banners_active_position_key/i);
  assert.match(sql, /where is_active = true/i);
  assert.match(sql, /hero_banners_public_read/i);
  assert.match(sql, /hero_banners_admin_all/i);
  assert.match(sql, /notify pgrst, 'reload schema'/i);
  assert.doesNotMatch(sql, /ai_creations|ai_designs|ai_studio/i);
});

test("Image dimension detector and container specs match HFD storefront layout", () => {
  assert.equal(HeroBanners.HERO_IMAGE_SPECS.desktop.containerWidth, 1184);
  assert.equal(HeroBanners.HERO_IMAGE_SPECS.desktop.containerHeight, 540);
  assert.equal(HeroBanners.HERO_IMAGE_SPECS.desktop.recommendedWidth, 2368);
  assert.equal(HeroBanners.HERO_IMAGE_SPECS.desktop.recommendedHeight, 1080);
  assert.equal(HeroBanners.HERO_IMAGE_SPECS.desktop.maxFileSizeMB, 10);

  const png = createPngBuffer(2368, 1080);
  assert.deepEqual(HeroBanners.readImageDimensions(png), { width: 2368, height: 1080 });

  // WebP VP8X 780x960
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  webp.writeUIntLE(780 - 1, 24, 3);
  webp.writeUIntLE(960 - 1, 27, 3);
  assert.deepEqual(HeroBanners.readImageDimensions(webp), { width: 780, height: 960 });
});

test("Hero banners accept project-relative image paths", () => {
  const banner = HeroBanners.bannerPayload({
    title: "Local image banner",
    desktop_image_url: "images/hero/home-banner.jpg"
  }, null);
  assert.equal(banner.desktop_image_url, "images/hero/home-banner.jpg");
});

test("Missing hero_banners table returns clear independent migration error without mentioning AI Studio", async () => {
  const memDb = createMemoryHeroSupabase({ missingTable: true });
  const srv = createServer({
    heroSupabaseAdmin: memDb,
    heroRequireAdmin: async () => ({ user: { id: "admin-1" }, profile: { role: "admin" } })
  });
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const getRes = await fetch(`${base}/api/admin/hero-banners`);
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.available, false);
    assert.equal(getBody.migrationRequired, true);
    assert.equal(getBody.migrationFile, "supabase/migrations/202612110001_hero_banners.sql");
    assert.doesNotMatch(getBody.message, /AI Studio/i);

    const postRes = await fetch(`${base}/api/admin/hero-banners`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({
        title: "Test Banner",
        desktop_image_url: "https://example.com/banner.jpg",
        sort_order: 1
      })
    });
    assert.equal(postRes.status, 503);
    const postBody = await postRes.json();
    assert.match(postBody.error, /202612110001_hero_banners\.sql/);
    assert.doesNotMatch(postBody.error, /AI Studio/i);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

test("End-to-end hero banner upload, CRUD, display order, duplicate prevention, toggle, and homepage fetch", async () => {
  const memDb = createMemoryHeroSupabase();
  const srv = createServer({
    heroSupabaseAdmin: memDb,
    heroRequireAdmin: async () => ({ user: { id: "admin-1" }, profile: { role: "admin" } })
  });
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    // 1. Upload image via /api/admin/hero-banners/upload
    const form = new FormData();
    form.append("image", new Blob([createPngBuffer(2368, 1080)], { type: "image/png" }), "hero-1.png");
    const upRes = await fetch(`${base}/api/admin/hero-banners/upload`, {
      method: "POST",
      headers: { Origin: base },
      body: form
    });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    assert.equal(upData.width, 2368);
    assert.equal(upData.height, 1080);
    assert.equal(upData.mimeType, "image/png");
    assert.match(upData.url, /hfd-product-media\/hero\//);

    // Reject unsupported upload format
    const badForm = new FormData();
    badForm.append("image", new Blob([Buffer.from("not-an-image")], { type: "text/plain" }), "bad.txt");
    const badUp = await fetch(`${base}/api/admin/hero-banners/upload`, { method: "POST", headers: { Origin: base }, body: badForm });
    assert.equal(badUp.status, 415);

    // 2. Create Banner 1 at Position 1 & Banner 2 at Position 2 & Banner 3 at Position 3
    const createBanner = async body => {
      const r = await fetch(`${base}/api/admin/hero-banners`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body)
      });
      return { status: r.status, body: await r.json() };
    };

    const b1 = await createBanner({
      title: "Living Room Season",
      eyebrow: "New Arrival",
      desktop_image_url: upData.url,
      desktop_image_width: upData.width,
      desktop_image_height: upData.height,
      desktop_image_size_bytes: upData.sizeBytes,
      sort_order: 1,
      is_active: true
    });
    assert.equal(b1.status, 201);
    const id1 = b1.body.banner.id;

    // Duplicate active Position 1 must be rejected
    const dup = await createBanner({
      title: "Duplicate Pos 1",
      desktop_image_url: upData.url,
      sort_order: 1,
      is_active: true
    });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /Position 1/i);

    const b2 = await createBanner({ title: "Bedroom Edit", desktop_image_url: upData.url, sort_order: 2, is_active: true });
    const b3 = await createBanner({ title: "Dining Offer", desktop_image_url: upData.url, sort_order: 3, is_active: true });
    assert.equal(b2.status, 201);
    assert.equal(b3.status, 201);
    const id2 = b2.body.banner.id;
    const id3 = b3.body.banner.id;

    // 3. Homepage fetch returns active banners in exact order (1, 2, 3)
    let pub = await (await fetch(`${base}/api/hero-banners`)).json();
    assert.deepEqual(pub.banners.map(b => b.title), ["Living Room Season", "Bedroom Edit", "Dining Offer"]);

    // 4. Reorder banners via /api/admin/hero-banners/reorder (move Banner 3 first)
    const reorderRes = await fetch(`${base}/api/admin/hero-banners/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ order: [id3, id1, id2] })
    });
    assert.equal(reorderRes.status, 200);
    pub = await (await fetch(`${base}/api/hero-banners`)).json();
    assert.deepEqual(pub.banners.map(b => b.title), ["Dining Offer", "Living Room Season", "Bedroom Edit"]);
    assert.deepEqual(pub.banners.map(b => b.sort_order), [1, 2, 3]);

    // 5. Disable Banner 1 (currently Position 2) -> disappears from homepage
    const disableRes = await fetch(`${base}/api/admin/hero-banners/${id1}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ is_active: false })
    });
    assert.equal(disableRes.status, 200);
    pub = await (await fetch(`${base}/api/hero-banners`)).json();
    assert.deepEqual(pub.banners.map(b => b.title), ["Dining Offer", "Bedroom Edit"]);

    // 6. Enable Banner 1 again -> returns to homepage
    const enableRes = await fetch(`${base}/api/admin/hero-banners/${id1}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ is_active: true })
    });
    assert.equal(enableRes.status, 200);
    pub = await (await fetch(`${base}/api/hero-banners`)).json();
    assert.deepEqual(pub.banners.map(b => b.title), ["Dining Offer", "Living Room Season", "Bedroom Edit"]);

    // 7. Edit Banner 2
    const editRes = await fetch(`${base}/api/admin/hero-banners/${id2}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ title: "Bedroom Edit Updated", button_label: "Shop Beds", destination_url: "/shop.html?category=bedrooms" })
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.banner?.title ?? (await editRes.json()).banner.title, "Bedroom Edit Updated");

    // 8. Delete Banner 3 -> disappears from both admin and homepage
    const delRes = await fetch(`${base}/api/admin/hero-banners/${id3}`, {
      method: "DELETE",
      headers: { Origin: base }
    });
    assert.equal(delRes.status, 200);
    pub = await (await fetch(`${base}/api/hero-banners`)).json();
    assert.deepEqual(pub.banners.map(b => b.title), ["Living Room Season", "Bedroom Edit Updated"]);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

test("Admin UI and Storefront Homepage integration contain required hero banner controls", () => {
  const adminHtml = fs.readFileSync(path.join(__dirname, "../admin.html"), "utf8");
  const adminJs = fs.readFileSync(path.join(__dirname, "../assets/js/admin.js"), "utf8");
  const storeJs = fs.readFileSync(path.join(__dirname, "../assets/js/store.js"), "utf8");

  for (const token of [
    "hero-banner-specs",
    "2368 px",
    "1080 px",
    "2.19 : 1",
    "JPG, JPEG, PNG, WebP",
    "Display Order / Banner Position",
    "Add New Banner",
    "Desktop Image Path",
    "images/hero/home-banner.jpg",
    "Mobile Image Path",
    "hero-preview-modal",
    "hero-desktop-meta",
    "hero-mobile-meta"
  ]) {
    assert.ok(adminHtml.includes(token), `admin.html missing ${token}`);
  }

  for (const token of [
    "evaluateHeroImage",
    "readBrowserImageDimensions",
    "heroPositionConflict",
    "openHeroPreviewModal",
    "/api/admin/hero-banners/reorder",
    "/api/admin/hero-banners/upload"
  ]) {
    assert.ok(adminJs.includes(token), `admin.js missing ${token}`);
  }

  assert.match(storeJs, /\/api\/hero-banners/);
  assert.match(storeJs, /sort\(\(a, b\) => Number\(a\.sort_order/);
  assert.match(storeJs, /max-width: 720px/);
});
