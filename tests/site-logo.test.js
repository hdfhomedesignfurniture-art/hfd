"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("../server/app");

function createPngBuffer() {
  const buffer = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(1, 16);
  buffer.writeUInt32BE(1, 20);
  return buffer;
}

test("site logo upload is admin-only, replaces the shared logo atomically, and disables caching", async () => {
  const siteRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hfd-site-logo-"));
  const imagesDir = path.join(siteRoot, "images");
  fs.mkdirSync(imagesDir, { recursive: true });
  const logoPath = path.join(imagesDir, "logo.png");
  fs.writeFileSync(logoPath, "previous logo");

  const supabase = {
    auth: {
      async getUser(token) {
        if (token === "valid-admin-token" || token === "valid-customer-token") {
          return { data: { user: { id: token === "valid-admin-token" ? "admin-user" : "customer-user" } }, error: null };
        }
        return { data: { user: null }, error: new Error("Invalid token") };
      }
    },
    from(table) {
      assert.equal(table, "profiles");
      let userId = "";
      const query = {
        select() { return query; },
        eq(_column, value) { userId = value; return query; },
        async maybeSingle() { return { data: { role: userId === "admin-user" ? "admin" : "customer" }, error: null }; }
      };
      return query;
    }
  };
  const server = createServer({ siteLogoSupabaseAdmin: supabase, siteLogoRoot: siteRoot });

  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const makeUpload = async (token, content) => {
      const form = new FormData();
      form.append("image", new Blob([content], { type: "image/png" }), "logo.png");
      return fetch(`${baseUrl}/api/admin/site-logo`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form
      });
    };

    const denied = await makeUpload("", createPngBuffer());
    assert.equal(denied.status, 401);
    assert.equal(fs.readFileSync(logoPath, "utf8"), "previous logo");

    const forbidden = await makeUpload("valid-customer-token", createPngBuffer());
    assert.equal(forbidden.status, 403);
    assert.equal(fs.readFileSync(logoPath, "utf8"), "previous logo");

    const invalid = await makeUpload("valid-admin-token", Buffer.from("not a PNG"));
    assert.equal(invalid.status, 415);
    assert.equal(fs.readFileSync(logoPath, "utf8"), "previous logo");

    const png = createPngBuffer();
    const uploaded = await makeUpload("valid-admin-token", png);
    assert.equal(uploaded.status, 200);
    const result = await uploaded.json();
    assert.equal(result.ok, true);
    assert.match(result.url, /^\/images\/logo\.png\?v=\d+$/);
    assert.deepEqual(fs.readFileSync(logoPath), png);

    const storefrontLogo = await fetch(`${baseUrl}/images/logo.png`);
    assert.equal(storefrontLogo.status, 200);
    assert.equal(storefrontLogo.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await storefrontLogo.arrayBuffer()), png);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(siteRoot, { recursive: true, force: true });
  }
});
