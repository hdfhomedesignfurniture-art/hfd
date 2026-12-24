const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const clientPath = path.join(root, "assets/js/hfd-guidance.js");
const client = fs.readFileSync(clientPath, "utf8");

test("shared guidance loads on every customer page and is excluded from admin", () => {
  const pages = fs.readdirSync(root).filter(file => file.endsWith(".html"));
  const customerPages = pages.filter(file => file !== "admin.html");
  assert.ok(customerPages.length > 0);
  for (const page of customerPages) {
    const html = fs.readFileSync(path.join(root, page), "utf8");
    assert.match(html, /assets\/js\/hfd-guidance\.js/, `${page} must load customer guidance`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(root, "admin.html"), "utf8"), /assets\/js\/hfd-guidance\.js/);
  assert.ok(fs.existsSync(path.join(root, "assets/css/hfd-guidance.css")));
});

test("guidance is bilingual and gives contextual explanations for actionable controls", () => {
  const rulesSource = client.match(/  const TIP_RULES = (\[[\s\S]*?\n  \]);/)?.[1];
  const labelSource = client.match(/  function controlLabel\(element\) \{[\s\S]*?\n  \}/)?.[0];
  const tipSource = client.match(/  function controlTip\(element, language = state\.language\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(rulesSource && labelSource && tipSource);
  const helpers = vm.runInNewContext(`(() => {
    const TIP_RULES = ${rulesSource};
    const state = { language: "en" };
    ${labelSource}
    ${tipSource}
    return { controlTip };
  })()`);
  const makeButton = text => ({
    tagName: "BUTTON",
    innerText: text,
    textContent: text,
    labels: [],
    dataset: {},
    matches: () => false,
    closest: () => null,
    getAttribute: name => name === "aria-label" || name === "title" ? "" : null
  });
  const analyze = makeButton("Analyze files & continue");
  assert.match(helpers.controlTip(analyze, "en"), /saved file processing/i);
  assert.match(helpers.controlTip(analyze, "ar"), /معالجة الملفات المحفوظة/);
  const approve = makeButton("Approve boundary");
  assert.match(helpers.controlTip(approve, "en"), /Review the source/i);
  assert.match(helpers.controlTip(approve, "ar"), /راجع المصدر/);
});

test("page introductions persist per signed-in customer and page without exposing session tokens", () => {
  assert.match(client, /hfd\.guidance\.seen\.v1:\$\{state\.storageScope\}:\$\{state\.pageKey\}/);
  assert.match(client, /customer:\$\{userId\}/);
  assert.match(client, /data\?\.session\?\.user\?\.id/);
  assert.doesNotMatch(client, /session\?\.access_token|session\.access_token/);
  assert.match(client, /storageSet\(pageStorageKey\(\), "seen"\)/);
  assert.match(client, /hfd\.guidance\.language\.v1/);
});

test("Help / Tips avoids automatic and hover tooltips while preserving manual guidance and keyboard focus", () => {
  assert.doesNotMatch(client, /document\.addEventListener\("(?:pointerover|pointerout|pointerenter|pointerleave|mouseover|mouseout|mouseenter|mouseleave|focusin|focusout)"/);
  assert.doesNotMatch(client, /setAttribute\("title",/);
  assert.doesNotMatch(client, /hfd-guidance-tooltip|showTooltip|hideTooltip/);
  assert.match(client, /element\.removeAttribute\("title"\)/);
  assert.match(client, /document\.addEventListener\("pointerdown", closeIfOutside\)/);
  assert.match(client, /event\.key === "Escape"/);
  assert.match(client, /function showTourTarget\(\)/);
  assert.match(client, /hfd-guidance-target/);
  assert.match(client, /hfd-guidance-language/);
  assert.match(client, /panel\.dir = state\.language === "ar" \? "rtl" : "ltr"/);
  assert.doesNotMatch(client, /aria-modal=/);
  assert.match(client, /Button and control tips/);
  const css = fs.readFileSync(path.join(root, "assets/css/hfd-guidance.css"), "utf8");
  assert.match(css, /\[data-hfd-guidance-widget\]\s*\{[^}]*pointer-events: none/);
});

test("Help / Tips sits beside the social shortcut on the same footer row and its panel clears the expanded stack", () => {
  const css = fs.readFileSync(path.join(root, "assets/css/hfd-guidance.css"), "utf8");
  const storeCss = fs.readFileSync(path.join(root, "assets/css/store.css"), "utf8");
  assert.match(client, /const footer = \$\("\.site-footer"\)/);
  assert.match(client, /\(footer \|\| document\.body\)\.appendChild\(widget\)/);
  assert.match(client, /footer-beside-social-shortcut/);
  assert.match(client, /mainRect\?\.height/);
  assert.match(client, /mainRect\?\.width/);
  assert.match(client, /--hfd-guidance-social-height/);
  assert.match(client, /--hfd-guidance-social-width/);
  assert.match(css, /\[data-hfd-guidance-widget\]\s*\{[^}]*pointer-events: none/);
  assert.match(css, /#hfd-guidance-help\s*\{[^}]*pointer-events: auto/);
  assert.match(css, /#hfd-guidance-help\s*\{[^}]*right: calc\(max\(22px, env\(safe-area-inset-right\)\) \+ var\(--hfd-guidance-social-width, 58px\) \+ 12px\)/);
  assert.match(css, /#hfd-guidance-panel\s*\{[^}]*pointer-events: auto/);
  assert.match(css, /#hfd-guidance-panel\s*\{[^}]*bottom: calc\(max\(18px, env\(safe-area-inset-bottom\)\) \+ var\(--hfd-guidance-social-height, 58px\) \+ 12px\)/);
  assert.match(css, /max-height: min\(68vh, 620px, calc\(100dvh/);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(css, /@media \(max-height: 480px\)/);
  assert.doesNotMatch(css, /#hfd-guidance-tooltip/);
  assert.doesNotMatch(css, /#hfd-guidance-panel\s*\{[^}]*left:/);
  assert.doesNotMatch(storeCss, /hfd-social-links a::after/);
  assert.doesNotMatch(storeCss, /data-hfd-label/);
});

test("storefront pages and scripts avoid redundant title tooltips while keeping accessible labels", () => {
  const root = path.join(__dirname, "..");
  for (const file of fs.readdirSync(root).filter(name => name.endsWith(".html"))) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    const tagsWithTitle = html.match(/<[^>]+\stitle="[^"]*"[^>]*>/g) || [];
    for (const tag of tagsWithTitle) {
      assert.match(tag, /^<iframe\b/i, `${file} still has a title tooltip on ${tag.slice(0, 60)}`);
    }
  }
  for (const file of ["admin.js", "ai-designer.js", "store.js", "hfd-shell.js", "hfd-social.js"]) {
    const script = fs.readFileSync(path.join(root, "assets/js", file), "utf8");
    assert.doesNotMatch(script, /\stitle="[^"\n]*"/, `${file} still emits a title attribute`);
    assert.doesNotMatch(script, /setAttribute\(["']title["']/, `${file} still sets a title attribute`);
  }
  const html = fs.readFileSync(path.join(root, "ai.html"), "utf8");
  assert.match(html, /<button[^>]*aria-label="Search products"[^>]*>/);
  assert.match(html, /data-studio-style="Japandi"/);
  assert.match(html, /id="meltflex-visualizer"/);
  assert.match(html, /<iframe[\s\S]*title="AI Furniture Visualizer by MeltFlex"/);
});

