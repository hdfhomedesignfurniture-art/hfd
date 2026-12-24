const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("shared motion CSS covers tokens, reveal states, search, upload, left shop sidebar and skeletons", () => {
  const css = read("assets/css/hfd-motion.css");
  assert.match(css, /--hfd-motion-ease:/);
  assert.match(css, /\.hfd-type-reveal\[data-hfd-text-dir="rtl"\]/);
  assert.match(css, /@keyframes hfd-caret-blink/);
  assert.match(css, /\.header-search-group:focus-within \.header-search-input/);
  assert.match(css, /\.hfd-search-field-wrap:focus-within/);
  assert.match(css, /\.studio-product-picker:focus-within \.studio-input/);
  assert.match(css, /\.hfd-search-overlay \.hfd-search-dialog\{animation:none\}/);
  assert.match(css, /\[data-hfd-upload-state="dragover"\]/);
  assert.match(css, /\[data-hfd-upload-state="success"\]/);
  assert.match(css, /Shop by Items is rendered as the normal left sticky sidebar/);
  assert.match(css, /scrollbar-gutter:stable/);
  assert.match(css, /\.hfd-skeleton-overlay/);
  assert.match(css, /\.hfd-image-skeleton/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  const reducedMotion = css.match(/@media \(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/)?.[1] || "";
  assert.doesNotMatch(reducedMotion, /@media/);
  assert.match(css, /\}\s*@media\(max-width:760px\)/);
  assert.doesNotMatch(css, /\.hfd-page-loader\s*[{,]/);
});

test("motion enhancer is idempotent and excludes inputs and the initial page loader", () => {
  const js = read("assets/js/hfd-motion.js");
  assert.match(js, /if \(window\.HFD_MOTION\) return/);
  assert.match(js, /window\.HFD_MOTION = api/);
  assert.match(js, /closest\?\.\("\.hfd-page-loader,\[data-hfd-no-type\],\[hidden\]"\)/);
  assert.match(js, /\["INPUT", "TEXTAREA", "SELECT", "BUTTON", "OPTION"\]/);
  assert.match(js, /graphemeCount/);
  assert.match(js, /count > 320/);
  assert.match(js, /skeleton: showSkeleton/);
  assert.match(js, /clearSkeleton/);
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /input\[type='search'\]/);
  assert.match(js, /input\[id\$='-search'\]/);
  assert.match(js, /hfd-upload-selection/);
  assert.match(js, /setUploadState\(target, input\.files\?\.length \? "selected" : "idle"\)/);
  assert.doesNotMatch(js, /target\.addEventListener\("drop",\(\) => setUploadState\(target, "uploading"\)\)/);
  assert.match(js, /IMAGE_SELECTORS/);
  assert.match(js, /scanImages\(\)/);
});

test("initial page loader implementation remains unchanged", () => {
  const shell = read("assets/js/hfd-shell.js");
  assert.match(shell, /function setupPageLoader\(\)/);
  assert.match(shell, /loader\.setAttribute\("aria-label", "Loading HFD page"\)/);
  assert.match(shell, /window\.setTimeout\(\(\) => loader\.remove\(\), 450\)/);
  assert.match(shell, /window\.setTimeout\(hide, 7000\)/);
  assert.match(shell, /loader\.classList\.add\("is-navigating"\)/);
  assert.doesNotMatch(shell, /HFD_MOTION[\s\S]{0,80}loader/);
});

test("shared shell loads the enhancer and admin has an explicit fallback", () => {
  const shell = read("assets/js/hfd-shell.js");
  const admin = read("admin.html");
  assert.match(shell, /script\.src = "assets\/js\/hfd-motion\.js"/);
  assert.match(admin, /<script src="assets\/js\/hfd-motion\.js"><\/script>/);
  assert.match(shell, /hfd-shopby-drawer/);
  assert.match(shell, /shop by category/i);
});

test("search closes immediately and resets overlay state", () => {
  const store = read("assets/js/store.js");
  const motion = read("assets/js/hfd-motion.js");
  assert.match(store, /const close = \(\) => \{[\s\S]*clearPreview\(\)[\s\S]*input\.value = ""[\s\S]*overlay\.hidden = true/);
  assert.match(store, /event\.key === "Escape"[\s\S]*close\(\)/);
  assert.match(motion, /function watchOverlay\(overlay\)[\s\S]*overlay\.dataset\.hfdMotionOverlayBound/);
  assert.doesNotMatch(motion, /overlay\.classList\.add\("is-closing"\)/);
});

test("async skeleton hooks clear on catalogue results", () => {
  const supabase = read("assets/js/hfd-supabase.js");
  const store = read("assets/js/store.js");
  assert.match(supabase, /dispatchEvent\(new CustomEvent\("hfd:products-loading"\)\)/);
  assert.match(store, /hfd:products-loading[\s\S]{0,220}HFD_MOTION\?\.skeleton/);
  assert.match(store, /hfd:products-updated[\s\S]{0,120}HFD_MOTION\?\.clearSkeleton/);
  assert.match(store, /HFD_MOTION\?\.skeleton\?\.\(grid, \{ count: 4/);
  assert.match(store, /HFD_MOTION\?\.clearSkeleton\?\.\(grid\)/);
});
