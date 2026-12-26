const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHfdDesignerHandlers } = require("../server/services/hfd-designer");

const repo = path.resolve(__dirname, "..");

function makeDesignerStore(seed) {
  const rows = Object.fromEntries(Object.entries(seed).map(([table, values]) => [table, values.map(value => structuredClone(value))]));
  return {
    rows,
    from(table) {
      const filters = [];
      let updates = null;
      let insertion = null;
      const matches = () => (rows[table] || []).filter(row => filters.every(filter => {
        if (filter.kind === "in") return filter.values.includes(row[filter.key]);
        return row[filter.key] === filter.value;
      }));
      return {
        select() { return this; },
        eq(key, value) { filters.push({ kind: "eq", key, value }); return this; },
        in(key, values) { filters.push({ kind: "in", key, values }); return this; },
        order() { return this; },
        update(values) { updates = values; return this; },
        insert(values) { insertion = values; return this; },
        maybeSingle: async () => ({ data: matches()[0] || null, error: null }),
        single: async () => {
          if (insertion) {
            const row = { ...structuredClone(insertion), id: insertion.id || `generated-${(rows[table] || []).length + 1}` };
            (rows[table] || (rows[table] = [])).push(row);
            return { data: row, error: null };
          }
          const row = matches()[0];
          if (!row) return { data: null, error: { message: "No row matched." } };
          if (updates) Object.assign(row, structuredClone(updates));
          return { data: row, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve({ data: matches(), error: null }).then(resolve, reject);
        }
      };
    },
    storage: {
      from: bucket => ({
        download: async () => ({ data: { arrayBuffer: async () => Buffer.from([0xff, 0xd8]) }, error: null }),
        createSignedUrl: async storagePath => ({
          data: { signedUrl: `https://storage.example/${bucket}/${storagePath}` },
          error: null
        })
      })
    }
  };
}

function makeApiHandlers({ store, user = { id: "owner-1" }, body = {} }) {
  let requestBody = body;
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => store,
    getAuthUser: async () => user,
    readBody: async () => Buffer.from(JSON.stringify(requestBody)),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    logServer: () => {}
  });
  return {
    handlers,
    setBody(value) { requestBody = value; },
    get response() { return response; },
    async request(method, url) {
      response = null;
      await handlers.handle({ method, headers: {} }, {}, new URL(`http://localhost${url}`));
      return response;
    }
  };
}

test("new HFD Designer page exposes exactly two primary options", () => {
  const html = fs.readFileSync(path.join(repo, "hfd-designer.html"), "utf8");
  assert.equal((html.match(/data-designer-start=/g) || []).length, 2);
  assert.match(html, /Design Your Room/);
  assert.match(html, /Design Floor Plan/);
});

test("Designer API and database names are independent of legacy AI project tables", () => {
  const service = fs.readFileSync(path.join(repo, "server", "services", "hfd-designer.js"), "utf8");
  const migration = fs.readFileSync(path.join(repo, "supabase", "migrations", "202612250001_hfd_designer_new_architecture.sql"), "utf8");
  assert.match(service, /\/api\/designer/);
  assert.match(migration, /designer_projects/);
  assert.doesNotMatch(service, /ai_project_rooms|ai_project_files|ai_projects/);
  assert.doesNotMatch(migration, /ai_project_rooms|ai_project_files|ai_projects/);
});

test("HFD Designer honors the server-selected AI image provider", () => {
  const service = fs.readFileSync(path.join(repo, "server", "services", "hfd-designer.js"), "utf8");
  assert.doesNotMatch(service, /providerOverride:\s*["']stablehorde["']/);
});

test("Designer persistence migration only creates missing tables and adds missing columns", () => {
  const migration = fs.readFileSync(path.join(repo, "supabase", "migrations", "202612250002_hfd_designer_persistence.sql"), "utf8");
  for (const table of ["designer_projects", "designer_assets", "designer_rooms", "designer_generations"]) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}`, "i"));
    assert.match(migration, new RegExp(`alter table public\\.${table} add column if not exists`, "i"));
  }
  assert.doesNotMatch(migration, /drop table|truncate table|delete from/i);
  assert.doesNotMatch(migration, /202612240001_remove_legacy_hfd_designer/);
});

test("HFD Designer page links to existing secure login return path", () => {
  const html = fs.readFileSync(path.join(repo, "hfd-designer.html"), "utf8");
  const shell = fs.readFileSync(path.join(repo, "assets", "js", "hfd-shell.js"), "utf8");
  assert.match(html, /hfd-designer\.js/);
  assert.match(shell, /hfd-designer\.html/);
});

test("Floor-plan Designer includes room configuration, cyan polygons and catalogue product selection", () => {
  const html = fs.readFileSync(path.join(repo, "hfd-designer-floor-plan.html"), "utf8");
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  const css = fs.readFileSync(path.join(repo, "assets/css/hfd-designer.css"), "utf8");
  const service = fs.readFileSync(path.join(repo, "server/services/hfd-designer.js"), "utf8");
  for (const id of ["designer-room-name", "designer-style", "designer-ceiling-height", "designer-room-width", "designer-room-length", "designer-palette-grid", "designer-store-grid"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(html, /id="designer-budget"|id="designer-room-type"|id="designer-colors"/);
  assert.match(script, /normalizeRoomCategory/);
  assert.match(script, /selectedProductIds/);
  assert.match(script, /\/api\/designer\/rooms\/\$\{encodeURIComponent/);
  assert.match(css, /stroke:#2F3826/);
  assert.match(css, /fill:rgba\(47,56,38/);
  assert.match(service, /normalizedCategory/);
  assert.match(service, /selectedProductIds/);
});

test("saved-project picker is absent while floor-plan upload and refresh restoration remain", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  for (const file of ["hfd-designer.html", "hfd-designer-floor-plan.html"]) {
    const html = fs.readFileSync(path.join(repo, file), "utf8");
    assert.doesNotMatch(html, /Reopen a saved floor plan|designer-saved-projects|designer-project-select|designer-open-project|designer-new-project/);
  }
  const floorPlan = fs.readFileSync(path.join(repo, "hfd-designer-floor-plan.html"), "utf8");
  assert.match(floorPlan, /id="designer-file" type="file" accept="application\/pdf,image\/jpeg,image\/png,\.dxf"/);
  assert.match(script, /#designer-file"\)\.addEventListener\("change", event => handleFile/);
  assert.match(script, /sessionStorage\.getItem\("hfd-designer-project"\)/);
  assert.match(script, /restoreProject\(rememberedProject\)/);
  assert.match(script, /\/api\/designer\/projects\/\$\{encodeURIComponent\(projectId\)\}/);
  assert.ok(script.indexOf("async function restorePhotoProject") < script.indexOf("async function restoreProject"));
  assert.match(script, /error\.status === 404/);
  assert.match(script, /sessionStorage\.getItem\(storageKey\) === projectId/);
  assert.match(script, /Its saved data was not deleted/);
});

test("color controls update room-scoped state, support native custom colors and reach generation prompts", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  const service = fs.readFileSync(path.join(repo, "server/services/hfd-designer.js"), "utf8");
  for (const file of ["hfd-designer.html", "hfd-designer-photo.html", "hfd-designer-floor-plan.html"]) {
    const html = fs.readFileSync(path.join(repo, file), "utf8");
    assert.match(html, /type="color"/);
    assert.match(html, /data-palette="Warm" aria-pressed="false"/);
    assert.match(html, /--swatch:#f1d2a8/);
    assert.match(html, /id="designer-selected-colors"/);
  }
  assert.match(script, /config\.palette = button\.dataset\.palette/);
  assert.match(script, /#designer-custom-color"\)\?\.addEventListener\("change"/);
  assert.match(script, /button\.setAttribute\("aria-pressed", String\(selected\)\)/);
  assert.match(script, /roomConfigs\[state\.roomId\]/);
  assert.match(script, /JSON\.stringify\(getPaletteColors\(roomConfig\.palette, roomConfig\.customColors, roomConfig\.paletteColors\)\)/);
  assert.match(script, /api\/designer\/projects\/\$\{encodeURIComponent\(state\.projectId\)\}[\s\S]*method: "PATCH"/);
  assert.match(script, /restorePhotoProject\(rememberedPhotoProject\)/);
  assert.match(service, /actual color values \$\{roomConfig\.paletteColors\.join\(", "\)\}/);
});

test("room selection relies on the label's native checkbox activation and excludes invalid boundaries", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  assert.match(script, /function isSelectableRoom\(room\)/);
  assert.match(script, /returnedRooms\.filter\(isSelectableRoom\)/);
  assert.doesNotMatch(script, /input\.checked = !input\.checked/);
  assert.match(script, /const nextRoomId = state\.selectedRoomIds\.values\(\)\.next\(\)\.value/);
  assert.match(script, /button\.disabled = roomRequired/);
  assert.match(script, /Select a detected room before choosing room-specific colors\./);
  assert.doesNotMatch(script, /hfd-designer-room-config:/);
});

test("photo color preferences persist on their owned project and validate palette values", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const store = makeDesignerStore({
    designer_projects: [{
      id: projectId, user_id: "owner-1", workflow: "photo", metadata: { existingSetting: true }
    }],
    designer_assets: [{
      id: "22222222-2222-4222-8222-222222222222", project_id: projectId, user_id: "owner-1",
      kind: "source", storage_path: "photo.jpg", storage_bucket: "hfd-ai-private",
      mime_type: "image/jpeg", metadata: { originalName: "room.jpg" }
    }]
  });
  const api = makeApiHandlers({ store });
  api.setBody({
    colorPreference: {
      palette: "Custom",
      paletteColors: ["#123456"],
      customColors: ["#123456"]
    }
  });
  const saved = await api.request("PATCH", `/api/designer/projects/${projectId}`);
  assert.equal(saved.status, 200);
  assert.equal(store.rows.designer_projects[0].metadata.existingSetting, true);
  assert.deepEqual(store.rows.designer_projects[0].metadata.colorPreference, {
    palette: "Custom",
    paletteColors: ["#123456"],
    customColors: ["#123456"]
  });
  const restored = await api.request("GET", `/api/designer/projects/${projectId}`);
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.payload.project.metadata.colorPreference, {
    palette: "Custom",
    paletteColors: ["#123456"],
    customColors: ["#123456"]
  });

  api.setBody({ colorPreference: { palette: "Unknown", paletteColors: [], customColors: [] } });
  assert.equal((await api.request("PATCH", `/api/designer/projects/${projectId}`)).status, 400);

  const foreign = makeApiHandlers({ store, user: { id: "another-user" } });
  foreign.setBody({
    colorPreference: { palette: "Warm", paletteColors: ["#f1d2a8"], customColors: [] }
  });
  assert.equal((await foreign.request("PATCH", `/api/designer/projects/${projectId}`)).status, 404);
});

test("HFD Designer workspace includes branded loading and server-confirmed preview state", () => {
  const html = fs.readFileSync(path.join(repo, "hfd-designer.html"), "utf8");
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  const css = fs.readFileSync(path.join(repo, "assets/css/hfd-designer.css"), "utf8");
  assert.match(html, /id="designer-loader"/);
  assert.match(html, /images\/logo\.png/);
  assert.match(script, /uploadWithProgress/);
  assert.match(script, /assetId/);
  assert.match(script, /openWorkspace/);
  assert.match(css, /prefers-reduced-motion/);
});

test("all Designer workflows show a live AI request and job-status activity log", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  for (const file of ["hfd-designer.html", "hfd-designer-photo.html", "hfd-designer-floor-plan.html"]) {
    const html = fs.readFileSync(path.join(repo, file), "utf8");
    assert.match(html, /id="designer-diagnostics"/);
    assert.match(html, /id="designer-activity-log"/);
  }
  assert.match(script, /HFD server accepted the request/);
  assert.match(script, /AI job status:/);
  assert.match(script, /Could not check the AI job status/);
  assert.match(script, /AI returned a design/);
});

test("generation is submitted as a job and the page polls without a blocking loader", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  const generate = script.slice(script.indexOf("async function generate()"), script.indexOf("async function downloadMaster()"));
  assert.doesNotMatch(generate, /showLoader\(/);
  assert.match(generate, /Still generating your design/);
  assert.match(generate, /setInterval\(/);
  assert.match(generate, /pollGeneration/);
  assert.match(generate, /api\/designer\/generations\/\$\{encodeURIComponent\(jobId\)\}/);
  assert.doesNotMatch(generate, /xhr\.timeout\s*=|generationTimeout|addEventListener\("timeout"/);
  assert.match(script, /addEventListener\("error"/);
  assert.match(script, /\[HFD Designer\] generation lifecycle/);
  assert.match(script, /xhr-ready-state/);
  assert.match(script, /poll-response/);
  assert.match(script, /apiKey: payload\.generation\?\.apiKeyHint/);
  assert.match(script, /apiKeySource: payload\.generation\?\.apiKeySource/);
  assert.match(script, /AI provider: \$\{provider\}/);
  assert.match(script, /addProviderDiagnostic\(payload\.generation\)/);
});

test("Designer refreshes an expired sign-in before polling a long-running job", () => {
  const script = fs.readFileSync(path.join(repo, "assets/js/hfd-designer.js"), "utf8");
  const generate = script.slice(script.indexOf("async function generate()"), script.indexOf("async function downloadMaster()"));
  assert.match(generate, /response\.status === 401/);
  assert.match(generate, /auth\.refreshSession\(\)/);
  assert.match(generate, /Sign-in refreshed\. Resuming the AI status check\./);
  assert.match(generate, /the submitted job may still be running/);
});

test("HFD Designer provides dedicated Photo and Floor Plan routes", () => {
  const landing = fs.readFileSync(path.join(repo, "hfd-designer.html"), "utf8");
  const photo = fs.readFileSync(path.join(repo, "hfd-designer-photo.html"), "utf8");
  const floor = fs.readFileSync(path.join(repo, "hfd-designer-floor-plan.html"), "utf8");
  assert.match(landing, /href="hfd-designer-photo\.html"/);
  assert.match(landing, /href="hfd-designer-floor-plan\.html"/);
  assert.match(photo, /data-page="hfd-designer-photo"/);
  assert.match(floor, /data-page="hfd-designer-floor-plan"/);
});

test("Designer routes reuse the branded local preview and social shortcut", () => {
  for (const name of ["hfd-designer-photo.html", "hfd-designer-floor-plan.html"]) {
    const html = fs.readFileSync(path.join(repo, name), "utf8");
    assert.doesNotMatch(html, /Selected source preview|designer-upload-preview|designer-preview-source|designer-empty-preview/);
    assert.match(html, /images\/logo\.png/);
    assert.match(html, /hfd-social-shortcut/);
    assert.match(html, /assets\/js\/hfd-social\.js/);
  }
});

test("Standalone Designer pages use the local catalogue instead of optional Supabase category tables", () => {
  const supabase = fs.readFileSync(path.join(repo, "assets", "js", "hfd-supabase.js"), "utf8");
  assert.match(supabase, /\["hfd-designer-photo", "hfd-designer-floor-plan"\]/);
  assert.match(supabase, /if \(!\(catalogue && standaloneDesignerPage\)\)/);
  assert.match(supabase, /if \(!loaded && catalogue\) \{\s*categories = catalogue\.categories\(\);\s*subcategories = catalogue\.subcategories\(\);/);
});

test("missing Designer tables return an actionable schema-setup error", async () => {
  const missingTable = {
    code: "PGRST205",
    message: "Could not find the table 'public.designer_projects' in the schema cache"
  };
  const table = () => ({
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ data: null, error: missingTable }),
    insert() { return this; },
    single: async () => ({ data: null, error: missingTable })
  });
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => ({ from: table }),
    getAuthUser: async () => ({ id: "test-user" }),
    readBody: async () => Buffer.from("test"),
    parseMultipart: () => ({
      fields: {},
      files: { image: { buffer: Buffer.from([0xff, 0xd8]), originalname: "room.jpg" } }
    }),
    sendJson: (_res, status, payload) => {
      response = { status, payload };
      return true;
    },
    checkOrigin: () => true,
    processDocument: async () => null,
    logServer: () => {}
  });

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/analyze-photo")
  );

  assert.equal(response.status, 503);
  assert.equal(response.payload.error.code, "DESIGNER_SCHEMA_PENDING");
  assert.equal(response.payload.error.message, "HFD Designer database setup is pending. Apply the Designer schema migration before retrying.");
});

test("generation returns an accepted job without waiting for the provider", async () => {
  const user = { id: "test-user" };
  const asset = {
    id: "22222222-2222-4222-8222-222222222222",
    project_id: "33333333-3333-4333-8333-333333333333",
    user_id: user.id,
    storage_path: "source.jpg",
    mime_type: "image/jpeg",
    metadata: { originalName: "room.jpg" }
  };
  const project = { id: asset.project_id, user_id: user.id };
  const generation = {
    id: "11111111-1111-4111-8111-111111111111",
    configuration: { style: "Modern", roomType: "Living Room", colors: "Neutral" }
  };
  const scheduled = [];
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => ({
      from: tableName => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: tableName === "designer_projects" ? project : asset, error: null }),
        insert() { return this; },
        single: async () => ({ data: generation, error: null })
      }),
      storage: {
        from: () => ({
          download: async () => ({ data: { arrayBuffer: async () => Buffer.from([0xff, 0xd8]) }, error: null })
        })
      }
    }),
    getAuthUser: async () => user,
    readBody: async () => Buffer.from("form"),
    parseMultipart: () => ({ fields: { assetId: asset.id, projectId: project.id }, files: {} }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    processDocument: async () => null,
    scheduleTask: callback => scheduled.push(callback)
  });

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/generate")
  );

  assert.equal(response.status, 202);
  assert.equal(response.payload.status, "processing");
  assert.equal(response.payload.job_id, generation.id);
  assert.equal(scheduled.length, 1);
});

test("generation status preserves the provider's actionable queue-timeout message", async () => {
  const user = { id: "test-user" };
  const asset = {
    id: "22222222-2222-4222-8222-222222222222",
    project_id: "33333333-3333-4333-8333-333333333333",
    user_id: user.id,
    storage_path: "source.jpg",
    mime_type: "image/jpeg",
    metadata: { originalName: "room.jpg" }
  };
  const project = { id: asset.project_id, user_id: user.id };
  const generation = {
    id: "11111111-1111-4111-8111-111111111111",
    configuration: { style: "Modern", roomType: "Living Room", colors: "Neutral" }
  };
  const scheduled = [];
  let resolveFailureSaved;
  const failureSaved = new Promise(resolve => { resolveFailureSaved = resolve; });
  const providerMessage = "Stable Horde's free queue did not finish within 600 seconds.";
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => ({
      from: tableName => {
        let updateValues;
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle: async () => ({
            data: tableName === "designer_projects" ? project : tableName === "designer_generations" ? generation : asset,
            error: null
          }),
          insert() { return this; },
          single: async () => ({ data: generation, error: null }),
          update(values) { updateValues = values; return this; },
          then(resolve, reject) {
            if (tableName === "designer_generations" && updateValues) {
              Object.assign(generation, updateValues);
              resolveFailureSaved();
            }
            return Promise.resolve({ error: null }).then(resolve, reject);
          }
        };
      },
      storage: {
        from: () => ({
          download: async () => ({ data: { arrayBuffer: async () => Buffer.from([0xff, 0xd8]) }, error: null })
        })
      }
    }),
    getAuthUser: async () => user,
    readBody: async () => Buffer.from("form"),
    parseMultipart: () => ({ fields: { assetId: asset.id, projectId: project.id }, files: {} }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    processDocument: async () => null,
    logServer: () => {},
    scheduleTask: callback => scheduled.push(callback),
    generateImage: async () => {
      throw Object.assign(new Error(providerMessage), { category: "queue", status: 504 });
    }
  });
  let response;

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/generate")
  );
  scheduled[0]();
  await failureSaved;

  await handlers.handle(
    { method: "GET", headers: {} },
    {},
    new URL(`http://localhost/api/designer/generations/${generation.id}`)
  );

  assert.equal(response.status, 200);
  assert.equal(response.payload.status, "failed");
  assert.equal(response.payload.error.message, providerMessage);
});

test("generation status returns the completed watermarked preview", async () => {
  const generation = {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "test-user",
    status: "completed",
    provider: "stablehorde",
    model: "test-model",
    preview_asset_id: "22222222-2222-4222-8222-222222222222"
  };
  const preview = { id: generation.preview_asset_id, user_id: "test-user", storage_path: "preview.jpg" };
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => ({
      from: tableName => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: tableName === "designer_generations" ? generation : preview, error: null })
      }),
      storage: {
        from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/preview" }, error: null }) })
      }
    }),
    getAuthUser: async () => ({ id: "test-user" }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; }
  });

  await handlers.handle(
    { method: "GET", headers: {} },
    {},
    new URL(`http://localhost/api/designer/generations/${generation.id}`)
  );

  assert.equal(response.status, 200);
  assert.equal(response.payload.status, "completed");
  assert.equal(response.payload.previewUrl, "https://example.test/preview");
});

test("room A and room B save independently and preserve detection geometry and metadata", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const roomAId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const roomBId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const store = makeDesignerStore({
    designer_rooms: [
      {
        id: roomAId, project_id: projectId, user_id: "owner-1", name: "Lounge",
        room_type: "Living Room", polygon: [[1, 2], [30, 2], [30, 20]], confidence: 0.87,
        measurements: { unit: "m", status: "unverified" },
        metadata: { extractedLabel: "Lounge A", reviewRequired: true, labelStatus: "matched" }
      },
      {
        id: roomBId, project_id: projectId, user_id: "owner-1", name: "Room 2",
        room_type: "Bedroom", polygon: [[40, 2], [70, 2], [70, 20]], confidence: 0.62,
        measurements: { unit: "m", status: "unverified" },
        metadata: { extractedLabel: "Bedroom 2", reviewRequired: false, labelStatus: "matched" }
      }
    ],
    products: [
      { id: "sofa-1", is_active: true },
      { id: "bed-1", is_active: true }
    ]
  });
  const api = makeApiHandlers({ store });

  api.setBody({
    projectId, roomName: "Family Lounge", normalizedCategory: "Living Room",
    style: "Modern", customStyle: "", ceilingHeight: 3, width: 4, length: 5,
    area: 20, unit: "m", palette: "Warm", paletteColors: ["#f1d2a8"],
    customColors: ["#123456"], instructions: "Reading and conversation.",
    selectedProductIds: ["sofa-1"]
  });
  assert.equal((await api.request("PATCH", `/api/designer/rooms/${roomAId}`)).status, 200);

  api.setBody({
    projectId, roomName: "Main Bedroom", normalizedCategory: "Bedroom",
    style: "Scandinavian", ceilingHeight: 2.8, width: 3, length: 4,
    area: 12, unit: "m", palette: "Custom", paletteColors: ["#123456"],
    customColors: ["#123456"], instructions: "Quiet sleeping area.",
    selectedProductIds: ["bed-1"]
  });
  assert.equal((await api.request("PATCH", `/api/designer/rooms/${roomBId}`)).status, 200);

  const [roomA, roomB] = store.rows.designer_rooms;
  assert.equal(roomA.name, "Family Lounge");
  assert.equal(roomA.measurements.area, 20);
  assert.equal(roomA.metadata.palette, "Warm");
  assert.deepEqual(roomA.metadata.paletteColors, ["#f1d2a8"]);
  assert.deepEqual(roomA.metadata.customColors, ["#123456"]);
  assert.deepEqual(roomA.metadata.selectedProductIds, ["sofa-1"]);
  assert.equal(roomA.metadata.extractedLabel, "Lounge A");
  assert.equal(roomA.metadata.reviewRequired, true);
  assert.deepEqual(roomA.polygon, [[1, 2], [30, 2], [30, 20]]);
  assert.equal(roomA.confidence, 0.87);
  assert.equal(roomB.name, "Main Bedroom");
  assert.equal(roomB.measurements.area, 12);
  assert.equal(roomB.metadata.palette, "Custom");
  assert.deepEqual(roomB.metadata.paletteColors, ["#123456"]);
  assert.deepEqual(roomB.metadata.customColors, ["#123456"]);
  assert.deepEqual(roomB.metadata.selectedProductIds, ["bed-1"]);
  assert.equal(roomB.metadata.extractedLabel, "Bedroom 2");
  assert.deepEqual(roomB.polygon, [[40, 2], [70, 2], [70, 20]]);
  assert.equal(roomB.confidence, 0.62);
});

test("saved project detail returns its floor-plan preview, rooms and persisted product selections", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const sourceId = "22222222-2222-4222-8222-222222222222";
  const store = makeDesignerStore({
    designer_projects: [{ id: projectId, user_id: "owner-1", workflow: "floor-plan", name: "Family home" }],
    designer_assets: [
      { id: sourceId, project_id: projectId, user_id: "owner-1", kind: "floor-plan", storage_bucket: "hfd-ai-private", storage_path: "source.pdf", mime_type: "application/pdf", metadata: { originalName: "plan.pdf" } },
      { id: "preview-1", project_id: projectId, user_id: "owner-1", kind: "preview", storage_bucket: "hfd-ai-private", storage_path: "preview.jpg", mime_type: "image/jpeg", metadata: { sourceAssetId: sourceId } }
    ],
    designer_rooms: [
      { id: "room-1", project_id: projectId, user_id: "owner-1", name: "Main Bedroom", room_type: "Bedroom", polygon: [[1, 2], [3, 2], [3, 4]], measurements: { width: 3, length: 4, area: 12, unit: "m" }, confidence: 0.9, metadata: { customerName: "Main Bedroom", palette: "Warm", paletteColors: ["#f1d2a8", "#c99067"], customColors: [], selectedProductIds: ["bed-1"] } },
      { id: "room-2", project_id: projectId, user_id: "owner-1", name: "Dining Area", room_type: "Dining Room", polygon: [[5, 6], [7, 6], [7, 8]], measurements: {}, confidence: 0.8, metadata: { customerName: "Dining Area", palette: "Custom", paletteColors: ["#123456"], customColors: ["#123456"], selectedProductIds: ["table-1"] } }
    ]
  });
  const api = makeApiHandlers({ store });
  const response = await api.request("GET", `/api/designer/projects/${projectId}`);

  assert.equal(response.status, 200);
  assert.equal(response.payload.project.id, projectId);
  assert.deepEqual(response.payload.assets.map(asset => asset.id), [sourceId, "preview-1"]);
  assert.equal(response.payload.asset.id, sourceId);
  assert.equal(response.payload.previewUrl, "https://storage.example/hfd-ai-private/preview.jpg");
  assert.deepEqual(response.payload.rooms.map(room => room.polygon), [
    [[1, 2], [3, 2], [3, 4]],
    [[5, 6], [7, 6], [7, 8]]
  ]);
  assert.deepEqual(response.payload.rooms.map(room => room.metadata.selectedProductIds), [["bed-1"], ["table-1"]]);
  assert.deepEqual(response.payload.rooms.map(room => room.metadata.paletteColors), [["#f1d2a8", "#c99067"], ["#123456"]]);

  const missing = makeApiHandlers({ store: makeDesignerStore({ designer_projects: [], designer_assets: [], designer_rooms: [] }) });
  assert.equal((await missing.request("GET", `/api/designer/projects/${projectId}`)).status, 404);
  const foreign = makeApiHandlers({ store, user: { id: "another-user" } });
  assert.equal((await foreign.request("GET", `/api/designer/projects/${projectId}`)).status, 404);
  const unauthenticated = makeApiHandlers({ store, user: null });
  assert.equal((await unauthenticated.request("GET", `/api/designer/projects/${projectId}`)).status, 401);
});

test("room updates reject unauthenticated users, foreign rooms and unavailable product IDs", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const roomId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const store = makeDesignerStore({
    designer_rooms: [{
      id: roomId, project_id: projectId, user_id: "owner-1", name: "Room",
      room_type: "Other", polygon: [], confidence: 0.5, measurements: {}, metadata: {}
    }],
    products: [{ id: "active-product", is_active: true }]
  });
  const unauthenticated = makeApiHandlers({ store, user: null, body: { projectId } });
  assert.equal((await unauthenticated.request("PATCH", `/api/designer/rooms/${roomId}`)).status, 401);

  const foreign = makeApiHandlers({ store, user: { id: "another-user" }, body: { projectId, roomName: "No access" } });
  assert.equal((await foreign.request("PATCH", `/api/designer/rooms/${roomId}`)).status, 404);
  store.rows.designer_projects = [{ id: projectId, user_id: "owner-1", workflow: "floor-plan" }];
  const foreignProject = makeApiHandlers({ store, user: { id: "another-user" } });
  assert.equal((await foreignProject.request("GET", `/api/designer/projects/${projectId}`)).status, 404);

  const invalidProduct = makeApiHandlers({
    store,
    body: { projectId, roomName: "Room", normalizedCategory: "Other", selectedProductIds: ["not-in-catalog"] }
  });
  const response = await invalidProduct.request("PATCH", `/api/designer/rooms/${roomId}`);
  assert.equal(response.status, 400);
  assert.equal(response.payload.error.code, "INVALID_PRODUCT_SELECTION");

  const invalidDimensions = makeApiHandlers({
    store,
    body: { projectId, roomName: "Room", normalizedCategory: "Other", width: 900 }
  });
  assert.equal((await invalidDimensions.request("PATCH", `/api/designer/rooms/${roomId}`)).status, 400);
});

test("generation snapshots the selected room's saved geometry, dimensions, palette and product IDs", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const assetId = "22222222-2222-4222-8222-222222222222";
  const roomId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const store = makeDesignerStore({
    designer_projects: [{ id: projectId, user_id: "owner-1", workflow: "floor-plan" }],
    designer_assets: [{
      id: assetId, project_id: projectId, user_id: "owner-1", storage_path: "source.jpg",
      storage_bucket: "hfd-ai-private", mime_type: "image/jpeg", metadata: { originalName: "plan.jpg" }
    }],
    designer_rooms: [{
      id: roomId, project_id: projectId, user_id: "owner-1", name: "Lounge",
      room_type: "Living Room", polygon: [[4, 5], [100, 5], [100, 80]],
      measurements: { ceilingHeight: 3, width: 4, length: 5, area: 20, unit: "m" },
      confidence: 0.9,
      metadata: {
        customerName: "Family Lounge", normalizedCategory: "Living Room",
        interiorStyle: "Japandi", customStyle: "", palette: "Custom",
        paletteColors: ["#112233", "#abcdef"], customColors: ["#112233", "#abcdef"],
        instructions: "Keep a reading corner.", selectedProductIds: ["sofa-1"]
      }
    }],
    products: [{
      id: "sofa-1", name: "HFD Linen Sofa", category: "seating",
      description: "Three-seat sofa.", attributes: { subcategory: "sofa" }, is_active: true
    }],
    designer_generations: []
  });
  let response;
  const scheduled = [];
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => store,
    getAuthUser: async () => ({ id: "owner-1" }),
    readBody: async () => Buffer.from("form"),
    parseMultipart: () => ({ fields: { projectId, assetId, roomId }, files: {} }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    scheduleTask: callback => scheduled.push(callback),
    logServer: () => {}
  });

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/generate")
  );

  assert.equal(response.status, 202);
  assert.equal(scheduled.length, 1);
  const configuration = store.rows.designer_generations[0].configuration;
  assert.equal(configuration.roomName, "Family Lounge");
  assert.equal(configuration.roomType, "Living Room");
  assert.deepEqual(configuration.polygon, [[4, 5], [100, 5], [100, 80]]);
  assert.deepEqual([configuration.width, configuration.length, configuration.area, configuration.unit], [4, 5, 20, "m"]);
  assert.equal(configuration.ceilingHeight, 3);
  assert.equal(configuration.style, "Japandi");
  assert.equal(configuration.palette, "Custom");
  assert.deepEqual(configuration.paletteColors, ["#112233", "#abcdef"]);
  assert.deepEqual(configuration.customColors, ["#112233", "#abcdef"]);
  assert.deepEqual(configuration.selectedProductIds, ["sofa-1"]);
  assert.equal(configuration.selectedProducts[0].name, "HFD Linen Sofa");
  assert.equal(configuration.instructions, "Keep a reading corner.");
});

test("generation accepts two selected rooms with independent configurations and products", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const assetId = "22222222-2222-4222-8222-222222222222";
  const roomIds = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"];
  const store = makeDesignerStore({
    designer_projects: [{ id: projectId, user_id: "owner-1", workflow: "floor-plan" }],
    designer_assets: [{
      id: assetId, project_id: projectId, user_id: "owner-1", storage_path: "source.jpg",
      storage_bucket: "hfd-ai-private", mime_type: "image/jpeg", metadata: { originalName: "plan.jpg" }
    }],
    designer_rooms: [
      {
        id: roomIds[0], project_id: projectId, user_id: "owner-1", name: "Lounge",
        room_type: "Living Room", polygon: [[1, 1], [20, 1], [20, 15]],
        measurements: { width: 4, length: 5, area: 20, ceilingHeight: 3, unit: "m" },
        confidence: 0.8,
        metadata: {
          palette: "Warm", paletteColors: ["#f1d2a8"], customerName: "Family Lounge",
          normalizedCategory: "Living Room", interiorStyle: "Japandi",
          instructions: "Add a reading chair.", selectedProductIds: ["sofa-1"]
        }
      },
      {
        id: roomIds[1], project_id: projectId, user_id: "owner-1", name: "Bedroom",
        room_type: "Bedroom", polygon: [[25, 1], [40, 1], [40, 15]],
        measurements: { width: 3, length: 4, ceilingHeight: 2.8, area: 12, unit: "m" },
        confidence: 0.9,
        metadata: {
          palette: "Custom", paletteColors: ["#123456"], customColors: ["#123456"],
          interiorStyle: "Scandinavian", instructions: "Keep it calm.", selectedProductIds: ["bed-1"]
        }
      }
    ],
    products: [
      { id: "sofa-1", name: "HFD Linen Sofa", category: "seating", attributes: {}, is_active: true },
      { id: "bed-1", name: "HFD Oak Bed", category: "bedroom", attributes: {}, is_active: true }
    ],
    designer_generations: []
  });
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => store,
    getAuthUser: async () => ({ id: "owner-1" }),
    readBody: async () => Buffer.from("form"),
    parseMultipart: () => ({ fields: { projectId, assetId, roomIds: JSON.stringify(roomIds) }, files: {} }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    scheduleTask: () => {},
    logServer: () => {}
  });

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/generate")
  );

  assert.equal(response.status, 202, JSON.stringify(response));
  const configuration = store.rows.designer_generations[0].configuration;
  assert.deepEqual(configuration.roomIds, roomIds);
  assert.equal(configuration.rooms.length, 2);
  assert.equal(configuration.rooms[0].roomName, "Family Lounge");
  assert.equal(configuration.rooms[0].paletteColors[0], "#f1d2a8");
  assert.equal(configuration.rooms[0].width, 4);
  assert.equal(configuration.rooms[0].instructions, "Add a reading chair.");
  assert.equal(configuration.rooms[0].selectedProducts[0].name, "HFD Linen Sofa");
  assert.equal(configuration.rooms[1].roomName, "Bedroom");
  assert.equal(configuration.rooms[1].paletteColors[0], "#123456");
  assert.equal(configuration.rooms[1].width, 3);
  assert.equal(configuration.rooms[1].instructions, "Keep it calm.");
  assert.equal(configuration.rooms[1].selectedProducts[0].name, "HFD Oak Bed");
});

test("an incomplete selected room does not block generation", async () => {
  const projectId = "33333333-3333-4333-8333-333333333333";
  const assetId = "22222222-2222-4222-8222-222222222222";
  const roomId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const store = makeDesignerStore({
    designer_projects: [{ id: projectId, user_id: "owner-1", workflow: "floor-plan" }],
    designer_assets: [{
      id: assetId, project_id: projectId, user_id: "owner-1", storage_path: "source.jpg",
      storage_bucket: "hfd-ai-private", mime_type: "image/jpeg", metadata: { originalName: "plan.jpg" }
    }],
    designer_rooms: [{
      id: roomId, project_id: projectId, user_id: "owner-1", name: "Unconfigured Room",
      room_type: "Other", polygon: [[1, 1], [20, 1], [20, 15]], measurements: {},
      confidence: 0.5, metadata: {}
    }],
    designer_generations: []
  });
  let response;
  const handlers = createHfdDesignerHandlers({
    getSupabase: () => store,
    getAuthUser: async () => ({ id: "owner-1" }),
    readBody: async () => Buffer.from("form"),
    parseMultipart: () => ({ fields: { projectId, assetId, roomIds: JSON.stringify([roomId]) }, files: {} }),
    sendJson: (_res, status, payload) => { response = { status, payload }; return true; },
    checkOrigin: () => true,
    scheduleTask: () => {},
    logServer: () => {}
  });

  await handlers.handle(
    { method: "POST", headers: { "content-type": "multipart/form-data" } },
    {},
    new URL("http://localhost/api/designer/generate")
  );

  assert.equal(response.status, 202);
  assert.equal(store.rows.designer_generations[0].configuration.roomName, "Unconfigured Room");
});
