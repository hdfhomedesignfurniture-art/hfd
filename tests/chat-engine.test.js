const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("../server/app");
const { loadProductContext, extractResponseText } = require("../server/services/chat-provider");

let server;
let base;

test.before(async () => {
  server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

test("HFD AI chat endpoint validates JSON content type", async () => {
  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "hello"
  });
  assert.equal(response.status, 415);
});

test("HFD AI chat endpoint validates conversation shape", async () => {
  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [] })
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /between 1 and 12/i);
});

test("HFD AI chat endpoint requires the latest message to be from the customer", async () => {
  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "assistant", content: "Hello" }] })
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /latest chat message/i);
});

test("HFD AI chat endpoint returns a clear configuration error when no API key is set", async () => {
  const previous = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    AI_CHAT_PROVIDER: process.env.AI_CHAT_PROVIDER,
    AI_CHAT_ALLOW_PAID: process.env.AI_CHAT_ALLOW_PAID
  };
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  process.env.AI_CHAT_PROVIDER = "auto";
  delete process.env.AI_CHAT_ALLOW_PAID;
  try {
    const response = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Hello HFD" }] })
    });
    assert.equal(response.status, 503);
    // `auto` is free-first, so the message points at the free Gemini key while
    // still explaining how to opt into the paid OpenAI provider.
    const error = (await response.json()).error;
    assert.match(error, /GEMINI_API_KEY/);
    assert.match(error, /OPENAI_API_KEY/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("chat provider fetches active products from Supabase without exposing image payloads", async () => {
  const rows = [{
    id: "bed-aria", name: "Aria Upholstered Bed", category: "bedroom",
    price: 34700, currency: "EGP", description: "An upholstered bed.",
    attributes: { categoryName: "Bedroom" }, is_active: true
  }];
  const client = {
    from(table) {
      assert.equal(table, "products");
      return {
        select(columns) {
          assert.match(columns, /description/);
          return {
            eq(column, value) {
              assert.equal(column, "is_active");
              assert.equal(value, true);
              return {
                order: async () => ({ data: rows, error: null })
              };
            }
          };
        }
      };
    }
  };
  const context = await loadProductContext(null, client);
  assert.match(context, /Aria Upholstered Bed/);
  assert.match(context, /Price: EGP 34,700/);
  assert.doesNotMatch(context, /data:image|image_url|images:/);
});

test("chat provider extracts text from Responses API output", () => {
  assert.equal(extractResponseText({
    output: [{ content: [{ type: "output_text", text: "Welcome to HFD." }] }]
  }), "Welcome to HFD.");
});


test("shared storefront widget is connected to the secure HFD chat API", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const source = fs.readFileSync(path.join(__dirname, "../assets/js/store.js"), "utf8");
  assert.match(source, /endpoint:\s*"\/api\/chat"/);
  assert.match(source, /messages:\s*history\.slice\(-12\)/);
  assert.match(source, /HFD AI mode is not configured yet/);
});

test("chat launcher is removed from every storefront page", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  const pages = fs.readdirSync(root).filter(name => name.endsWith(".html"));
  pages.forEach(name => {
    const html = fs.readFileSync(path.join(root, name), "utf8");
    assert.doesNotMatch(html, /id="hfd-chat-launcher"/, `${name} should not render the chat launcher`);
    assert.doesNotMatch(html, /id="hfd-chat-widget"/, `${name} should not render the chat widget`);
  });
});
