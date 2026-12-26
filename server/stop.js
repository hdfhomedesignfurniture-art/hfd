#!/usr/bin/env node
/*
 * Safe stop helper.
 *
 * The port is only stopped when /api/health proves that the listener is HFD.
 * An unrelated application on the same port is reported, never terminated.
 */
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const runtime = require("./services/runtime");

runtime.loadEnv(path.join(__dirname, ".env"), path.join(__dirname, "..", ".env"));
const execFileAsync = promisify(execFile);

async function terminate(pid) {
  if (process.platform === "win32") {
    // Ask Windows to close the process first. Only the fallback uses /F, and
    // only after HFD has already been verified on the port.
    try {
      await execFileAsync("taskkill", ["/PID", String(pid)], { windowsHide: true, timeout: 8000 });
    } catch {
      await execFileAsync("taskkill", ["/PID", String(pid), "/F"], { windowsHide: true, timeout: 8000 });
    }
    return;
  }
  process.kill(Number(pid), "SIGTERM");
}

async function forceTerminate(pid) {
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/PID", String(pid), "/F"], { windowsHide: true, timeout: 8000 });
    return;
  }
  process.kill(Number(pid), "SIGKILL");
}

async function main() {
  let port;
  let host;
  try {
    port = runtime.parsePort(process.env.PORT, 3000);
    host = runtime.normalizeHost(process.env.HOST || "127.0.0.1");
  } catch (error) {
    console.error(`[HFD] ${error.message}`);
    return 1;
  }

  const health = await runtime.probeHealth({ host, port });
  if (!health.reachable) {
    console.log(`[HFD] Nothing is listening at http://${runtime.displayHost(host)}:${port}.`);
    return 0;
  }
  if (!health.isHfd) {
    console.error(`[HFD] Refusing to stop port ${port}: the listener is not HFD.`);
    for (const listener of await runtime.findListeningProcesses(port)) {
      console.error(`[HFD] Listener: ${runtime.formatListener(listener)}`);
    }
    return 1;
  }

  const listeners = await runtime.findListeningProcesses(port);
  if (!listeners.length) {
    console.error(`[HFD] HFD responded on port ${port}, but its owning process could not be identified.`);
    return 1;
  }

  for (const listener of listeners) {
    console.log(`[HFD] Stopping HFD ${runtime.formatListener(listener)} on port ${port}...`);
    try {
      await terminate(listener.pid);
    } catch (error) {
      console.error(`[HFD] Could not stop pid ${listener.pid}: ${error.message}`);
      return 1;
    }
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await runtime.sleep(400);
    const after = await runtime.probeHealth({ host, port, timeoutMs: 700 });
    if (!after.reachable) {
      console.log(`[HFD] Port ${port} is free. HFD stopped.`);
      return 0;
    }
  }

  if (process.platform === "win32") {
    console.error("[HFD] Normal termination was not enough; forcing the verified HFD process to stop.");
    for (const listener of listeners) {
      try { await forceTerminate(listener.pid); } catch { /* reported below */ }
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await runtime.sleep(400);
      const after = await runtime.probeHealth({ host, port, timeoutMs: 700 });
      if (!after.reachable) {
        console.log(`[HFD] Port ${port} is free. HFD stopped.`);
        return 0;
      }
    }
  }

  console.error(`[HFD] HFD did not stop within 12 seconds. Check the process manually.`);
  return 1;
}

main()
  .then(code => { process.exitCode = code; })
  .catch(error => {
    console.error("[HFD] Stop failed:", error && error.stack ? error.stack : error);
    process.exitCode = 1;
  });
