#!/usr/bin/env node
/* Read-only diagnostics for the local HFD server. Never prints secret values. */
const fs = require("node:fs");
const path = require("node:path");
const runtime = require("./services/runtime");

const siteRoot = path.resolve(__dirname, "..");
const envPath = path.join(__dirname, ".env");
const fallbackEnvPath = path.join(__dirname, "..", ".env");
runtime.loadEnv(envPath, fallbackEnvPath);

function line(label, value) {
  console.log(`${label.padEnd(32)} ${value}`);
}

function envKeys() {
  return [envPath, fallbackEnvPath].flatMap(currentPath => {
    if (!fs.existsSync(currentPath)) return [];
    return fs.readFileSync(currentPath, "utf8").split(/\r?\n/)
      .map(row => row.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/))
      .filter(Boolean)
      .map(match => match[1]);
  });
}

async function main() {
  let port = 3000;
  let host = "127.0.0.1";
  try {
    port = runtime.parsePort(process.env.PORT, 3000);
    host = runtime.normalizeHost(process.env.HOST || "127.0.0.1");
  } catch (error) {
    line("Config", `ERROR: ${error.message}`);
  }

  console.log("\nHFD local server diagnostics");
  console.log("============================");
  line("Project root", siteRoot);
  line("Current directory", process.cwd());
  line("Node version", process.version);
  line("Platform", `${process.platform} ${process.arch}`);
  line("Configured host", host);
  line("Configured port", port);
  line("server/.env", fs.existsSync(envPath)
    ? "found"
    : (fs.existsSync(fallbackEnvPath) ? "MISSING (using root .env)" : "MISSING"));

  const keys = envKeys();
  for (const key of ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "OPENAI_API_KEY", "PAYMENT_PROVIDER"]) {
    line(`Environment: ${key}`, keys.includes(key) ? "present" : "not set");
  }

  const localDeps = path.join(siteRoot, "node_modules");
  line("node_modules", fs.existsSync(localDeps) ? "found" : "MISSING (run npm install)");
  for (const dependency of ["@supabase/supabase-js", "sharp"]) {
    const optional = dependency === "sharp" ? " (optional)" : "";
    line(`Dependency: ${dependency}`, `${fs.existsSync(path.join(localDeps, dependency)) ? "found" : "missing"}${optional}`);
  }

  const health = await runtime.probeHealth({ host, port });
  if (!health.reachable) {
    line("Port health check", "nothing is listening");
  } else if (health.isHfd) {
    line("Port health check", `HFD responded with HTTP ${health.status}`);
    if (health.data) {
      line("  Running PID", health.data.pid || "unknown");
      line("  Uptime", `${health.data.uptimeSeconds ?? 0} seconds`);
      line("  Supabase configured", health.data.supabaseServerConfigured ? "yes" : "no");
      line("  Supabase client ready", health.data.supabaseClientReady ? "yes" : "no");
    }
  } else {
    line("Port health check", `HTTP ${health.status || "?"} from a non-HFD application`);
    const listeners = await runtime.findListeningProcesses(port);
    for (const listener of listeners) line("  Listener", runtime.formatListener(listener));
    console.log("\nThe port is occupied by another application. HFD will not kill it.");
    console.log("Close that application or choose a free PORT in server/.env.");
    return 1;
  }

  console.log("\nSuggested commands");
  console.log("------------------");
  console.log("  npm start        start HFD (safe to run twice; it reports an existing instance)");
  console.log("  npm run stop     stop only a verified HFD instance on the configured port");
  console.log("  npm run doctor   run these diagnostics again");
  console.log("  npm test         run the automated test suite");
  return 0;
}

main()
  .then(code => { process.exitCode = code; })
  .catch(error => {
    console.error("Diagnostics failed:", error && error.stack ? error.stack : error);
    process.exitCode = 1;
  });
