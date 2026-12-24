const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const runtime = require("../server/services/runtime");
const { createServer, safeHandler, guardSingleResponse, logServer } = require("../server/app");

function listen(server) {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

test("package scripts expose safe start, stop and diagnostics commands", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  assert.equal(pkg.scripts.start, "node server/start.js");
  assert.equal(pkg.scripts.stop, "node server/stop.js");
  assert.equal(pkg.scripts.doctor, "node server/doctor.js");
  assert.equal(pkg.scripts["start:direct"], "node server/app.js");
});

test("PORT validation rejects invalid values and accepts valid ones", () => {
  assert.equal(runtime.parsePort(undefined), 3000);
  assert.equal(runtime.parsePort("3100"), 3100);
  assert.throws(() => runtime.parsePort("0"), /Invalid PORT/);
  assert.throws(() => runtime.parsePort("70000"), /Invalid PORT/);
  assert.throws(() => runtime.parsePort("abc"), /Invalid PORT/);
});

test("health endpoint identifies the HFD process without exposing secrets", async () => {
  const server = createServer();
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.service, "hfd");
    assert.equal(typeof body.pid, "number");
    assert.equal(typeof body.uptimeSeconds, "number");
    assert.equal("SUPABASE_SECRET_KEY" in body, false);
    assert.equal("apiKey" in body, false);
    const probe = await runtime.probeHealth({ port, timeoutMs: 2000 });
    assert.equal(probe.reachable, true);
    assert.equal(probe.isHfd, true);
    const jobsApi = await runtime.probeAiStudioJobs({ port, timeoutMs: 2000 });
    assert.equal(jobsApi.reachable, true);
    assert.equal(jobsApi.supported, true);
    const musicUploadApi = await runtime.probeMusicUploadApi({ port, timeoutMs: 2000 });
    assert.equal(musicUploadApi.reachable, true);
    assert.equal(musicUploadApi.supported, true);
    const announcementApi = await runtime.probeAnnouncementApi({ port, timeoutMs: 2000 });
    assert.equal(announcementApi.reachable, true);
    assert.equal(announcementApi.supported, true);
  } finally {
    await close(server);
  }
});

test("launcher refuses to reuse an HFD process without the AI Studio jobs API", async () => {
  const stale = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "hfd", pid: process.pid }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found." }));
  });
  const port = await listen(stale);
  const previousPort = process.env.PORT;
  const previousBrowser = process.env.HFD_NO_BROWSER;
  process.env.PORT = String(port);
  process.env.HFD_NO_BROWSER = "1";
  try {
    const probe = await runtime.probeAiStudioJobs({ port, timeoutMs: 2000 });
    assert.equal(probe.supported, false);
    assert.equal(probe.status, 404);
    const { main } = require("../server/start");
    assert.equal(await main(), 1);
    assert.equal(stale.listening, true);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousBrowser === undefined) delete process.env.HFD_NO_BROWSER;
    else process.env.HFD_NO_BROWSER = previousBrowser;
    await close(stale);
  }
});

test("launcher refuses to reuse an HFD process without the music upload API", async () => {
  const stale = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "hfd", pid: process.pid }));
      return;
    }
    if (req.url === "/api/ai-studio/jobs" && req.method === "GET") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Authentication required." }));
      return;
    }
    if (req.url === "/api/admin/music/upload" && req.method === "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed." }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found." }));
  });
  const port = await listen(stale);
  const previousPort = process.env.PORT;
  const previousBrowser = process.env.HFD_NO_BROWSER;
  process.env.PORT = String(port);
  process.env.HFD_NO_BROWSER = "1";
  try {
    const jobsApi = await runtime.probeAiStudioJobs({ port, timeoutMs: 2000 });
    assert.equal(jobsApi.supported, true);
    const musicUploadApi = await runtime.probeMusicUploadApi({ port, timeoutMs: 2000 });
    assert.equal(musicUploadApi.supported, false);
    assert.equal(musicUploadApi.status, 405);
    const { main } = require("../server/start");
    assert.equal(await main(), 1);
    assert.equal(stale.listening, true);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousBrowser === undefined) delete process.env.HFD_NO_BROWSER;
    else process.env.HFD_NO_BROWSER = previousBrowser;
    await close(stale);
  }
});

test("launcher refuses to reuse an HFD process without the Announcement Bar API", async () => {
  const stale = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "hfd", pid: process.pid }));
      return;
    }
    if (req.url === "/api/ai-studio/jobs" && req.method === "GET") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Authentication required." }));
      return;
    }
    if (req.url === "/api/admin/music/upload" && req.method === "POST") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Authentication required." }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found." }));
  });
  const port = await listen(stale);
  const previousPort = process.env.PORT;
  const previousBrowser = process.env.HFD_NO_BROWSER;
  process.env.PORT = String(port);
  process.env.HFD_NO_BROWSER = "1";
  try {
    const announcementApi = await runtime.probeAnnouncementApi({ port, timeoutMs: 2000 });
    assert.equal(announcementApi.supported, false);
    assert.equal(announcementApi.status, 404);
    const { main } = require("../server/start");
    assert.equal(await main(), 1);
    assert.equal(stale.listening, true);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousBrowser === undefined) delete process.env.HFD_NO_BROWSER;
    else process.env.HFD_NO_BROWSER = previousBrowser;
    await close(stale);
  }
});

test("a non-HFD listener is detected but never identified as HFD", async () => {
  const other = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("another application");
  });
  const port = await listen(other);
  try {
    const probe = await runtime.probeHealth({ port, timeoutMs: 2000 });
    assert.equal(probe.reachable, true);
    assert.equal(probe.isHfd, false);
  } finally {
    await close(other);
  }
});

test("launcher exits cleanly when an HFD instance already owns the port", async () => {
  const server = createServer();
  const port = await listen(server);
  const previousPort = process.env.PORT;
  const previousBrowser = process.env.HFD_NO_BROWSER;
  process.env.PORT = String(port);
  process.env.HFD_NO_BROWSER = "1";
  try {
    const musicUploadApi = await runtime.probeMusicUploadApi({ port, timeoutMs: 2000 });
    assert.equal(musicUploadApi.supported, true);
    const announcementApi = await runtime.probeAnnouncementApi({ port, timeoutMs: 2000 });
    assert.equal(announcementApi.supported, true);
    const { main } = require("../server/start");
    const code = await main();
    assert.equal(code, 0);
    assert.equal(server.listening, true);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousBrowser === undefined) delete process.env.HFD_NO_BROWSER;
    else process.env.HFD_NO_BROWSER = previousBrowser;
    await close(server);
  }
});

test("request boundary converts a thrown route error into a logged HTTP 500", async () => {
  const response = {
    headersSent: false,
    writableEnded: false,
    status: null,
    body: "",
    setHeader() {},
    writeHead(status) { this.status = status; this.headersSent = true; },
    end(body) { this.body = String(body || ""); this.writableEnded = true; }
  };
  const request = {
    method: "GET",
    headers: {},
    url: { toString() { throw new Error("simulated route failure"); } }
  };
  await safeHandler(request, response);
  assert.equal(response.status, 500);
  assert.match(JSON.parse(response.body).error, /could not complete/i);
});

test("single-response guard prevents a late route from sending a second HTTP response", () => {
  let headCalls = 0;
  let endCalls = 0;
  const raw = {
    headersSent: false,
    writableEnded: false,
    body: "",
    setHeader() {},
    writeHead(status) { headCalls += 1; this.headersSent = true; this.status = status; return this; },
    end(body) { endCalls += 1; this.body = String(body || ""); this.writableEnded = true; return this; }
  };
  const res = guardSingleResponse(raw);
  res.writeHead(200);
  res.end('{"ok":true}');
  res.writeHead(500);
  res.end('{"error":"duplicate"}');
  assert.equal(headCalls, 1);
  assert.equal(endCalls, 1);
  assert.equal(raw.status, 200);
  assert.equal(raw.body, '{"ok":true}');
});

test("server logs redact provider authorization credentials in messages and error details", () => {
  const env = {
    FAL_KEY: process.env.FAL_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN
  };
  const falKey = "test-fal-secret-for-log-redaction";
  const geminiKey = "test-gemini-secret-for-log-redaction";
  const cloudflareToken = "test-cloudflare-token-for-log-redaction";
  const originalError = console.error;
  const output = [];
  process.env.FAL_KEY = falKey;
  process.env.GEMINI_API_KEY = geminiKey;
  process.env.CLOUDFLARE_API_TOKEN = cloudflareToken;
  console.error = line => output.push(String(line));

  try {
    logServer(
      "error",
      `fal request Authorization: Key ${falKey}; Cloudflare token ${cloudflareToken}`,
      new Error(`Provider failure contained ${falKey}, ${geminiKey} and ${cloudflareToken}`)
    );
  } finally {
    console.error = originalError;
    if (env.FAL_KEY === undefined) delete process.env.FAL_KEY;
    else process.env.FAL_KEY = env.FAL_KEY;
    if (env.GEMINI_API_KEY === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = env.GEMINI_API_KEY;
    if (env.CLOUDFLARE_API_TOKEN === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = env.CLOUDFLARE_API_TOKEN;
  }

  const logged = output.join("\n");
  assert.doesNotMatch(logged, new RegExp(falKey));
  assert.doesNotMatch(logged, new RegExp(geminiKey));
  assert.doesNotMatch(logged, new RegExp(cloudflareToken));
  assert.match(logged, /Authorization: Key \[redacted\]/);
  assert.equal((logged.match(/\[redacted\]/g) || []).length, 5);
});

test("launcher and server contain explicit crash and shutdown guards", () => {
  const app = fs.readFileSync(path.join(__dirname, "../server/app.js"), "utf8");
  const start = fs.readFileSync(path.join(__dirname, "../server/start.js"), "utf8");
  for (const marker of ["safeHandler", "clientError", "stream.on(\"error\"", "sendJson"]) {
    assert.ok(app.includes(marker), `app.js should include ${marker}`);
  }
  for (const marker of ["uncaughtException", "unhandledRejection", "SIGINT", "SIGTERM", "EADDRINUSE", "closeIdleConnections"]) {
    assert.ok(start.includes(marker), `start.js should include ${marker}`);
  }
  assert.match(start, /ai-studio-worker\.js/);
  assert.match(start, /Started the AI Studio worker/);
  assert.match(app, /require\("\.\/start"\)\.main\(\)/);
});

test("Windows netstat parser finds only LISTENING owners of the requested port", () => {
  const output = [
    "  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       1111",
    "  TCP    127.0.0.1:3000         127.0.0.1:55555        ESTABLISHED     2222",
    "  TCP    127.0.0.1:3100         0.0.0.0:0              LISTENING       3333"
  ].join("\r\n");
  assert.deepEqual(runtime.parseWindowsNetstat(output, 3000), ["1111"]);
  assert.deepEqual(runtime.parseWindowsNetstat(output, 3100), ["3333"]);
});
