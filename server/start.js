#!/usr/bin/env node
/*
 * Guarded launcher for the HFD local server.
 *
 * Responsibilities:
 * - resolve PORT/HOST and report bad values clearly;
 * - detect an HFD instance that is already running instead of starting twice;
 * - identify the real owner of an occupied port without killing it;
 * - install error boundaries, logging and graceful shutdown.
 */
const path = require("node:path");
const { spawn } = require("node:child_process");
const runtime = require("./services/runtime");

runtime.loadEnv(path.join(__dirname, ".env"), path.join(__dirname, "..", ".env"));

// Open the local site in the default browser after a successful start. Set
// HFD_NO_BROWSER=1 (or CI=true) to keep the launcher headless.
function browserAutoOpenEnabled() {
  if (process.env.HFD_NO_BROWSER === "1" || process.env.HFD_NO_BROWSER === "true") return false;
  if (process.env.CI || process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) return false;
  return true;
}

function openInBrowser(url) {
  if (!browserAutoOpenEnabled()) return false;
  const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => { /* A headless machine has no browser; the URL is still logged. */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function timestamp() {
  return new Date().toISOString();
}

function log(level, message, detail) {
  const suffix = detail ? ` ${detail && detail.stack ? detail.stack : detail}` : "";
  const line = `[${timestamp()}] [HFD] [${level.toUpperCase()}] [pid ${process.pid}] ${message}${suffix}`;
  if (level === "error" || level === "fatal" || level === "warn") console.error(line);
  else console.log(line);
}

async function describeConflict(port, host) {
  const listeners = await runtime.findListeningProcesses(port);
  if (!listeners.length) {
    log("error", `Port ${port} is in use, but Windows did not report a listening process.`);
  } else {
    for (const listener of listeners) {
      log("error", `Port ${port} is owned by ${runtime.formatListener(listener)}.`);
    }
  }
  log("error", "This launcher will not terminate another process or an unknown application.");
  log("error", `To inspect the conflict, run: npm run doctor`);
  log("error", `If the owner is an old HFD instance, stop it with: npm run stop`);
  log("error", "If it is another application, close it or set PORT to a free port in server/.env.");
}

async function main() {
  let port;
  let host;
  try {
    port = runtime.parsePort(process.env.PORT, 3000);
    host = runtime.normalizeHost(process.env.HOST || "127.0.0.1");
  } catch (error) {
    log("fatal", error.message);
    return 1;
  }

  const url = `http://${runtime.displayHost(host)}:${port}`;
  const existing = await runtime.probeHealth({ host, port });

  if (existing.reachable) {
    if (existing.isHfd) {
      const pid = existing.data && existing.data.pid ? ` (pid ${existing.data.pid})` : "";
      const jobsApi = await runtime.probeAiStudioJobs({ host, port });
      if (!jobsApi.supported) {
        log("error", `The HFD process at ${url}${pid} does not expose the current AI Studio jobs API (HTTP ${jobsApi.status || "unreachable"}). Stop only this verified HFD process with \`npm run stop\`, then run \`npm start\` to load the updated backend.`);
        return 1;
      }
      const musicUploadApi = await runtime.probeMusicUploadApi({ host, port });
      if (!musicUploadApi.supported) {
        log("error", `The HFD process at ${url}${pid} does not expose the current music upload API (HTTP ${musicUploadApi.status || "unreachable"}). Stop only this verified HFD process with \`npm run stop\`, then run \`npm start\` to load the updated backend.`);
        return 1;
      }
      const announcementApi = await runtime.probeAnnouncementApi({ host, port });
      if (!announcementApi.supported) {
        log("error", `The HFD process at ${url}${pid} does not expose the Announcement Bar management API (HTTP ${announcementApi.status || "unreachable"}). Stop only this verified HFD process with \`npm run stop\`, then run \`npm start\` to load the updated backend.`);
        return 1;
      }
      if (jobsApi.status === 503) {
        log("warn", `The AI Studio jobs route is present at ${url}, but returned HTTP 503. Check the Supabase jobs migration and server configuration.`);
      }
      log("info", `HFD is already running at ${url}${pid}. Not starting a second instance.`);
      log("info", `Health check: ${url}/api/health`);
      if (openInBrowser(url)) log("info", "Opening the site in your default browser...");
      return 0;
    }
    log("error", `Port ${port} is already used by another application that does not identify as HFD.`);
    await describeConflict(port, host);
    return 1;
  }

  const { createServer } = require("./app");
  const server = createServer();
  const workerProcesses = new Set();
  const siteRoot = path.resolve(__dirname, "..");
  let shuttingDown = false;
  let forceTimer = null;

  const shutdown = (reason, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("info", `Shutting down (${reason})...`);
    for (const worker of workerProcesses) {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGTERM");
    }
    forceTimer = setTimeout(() => {
      log("error", "Graceful shutdown timed out after 8 seconds; closing remaining connections.");
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      process.exit(exitCode || 1);
    }, 8000);
    if (typeof forceTimer.unref === "function") forceTimer.unref();

    const closeServer = () => {
      server.close(error => {
        if (forceTimer) clearTimeout(forceTimer);
        if (error) log("error", "Error while closing the HTTP server", error);
        log("info", "HFD server stopped.");
        process.exit(exitCode);
      });
    };
    closeServer();
    if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
  };

  process.once("SIGINT", () => shutdown("SIGINT", 0));
  process.once("SIGTERM", () => shutdown("SIGTERM", 0));

  process.on("uncaughtException", error => {
    log("fatal", "Uncaught exception. The process will shut down instead of continuing in an unknown state.", error);
    shutdown("uncaughtException", 1);
  });

  // A rejected promise is a bug, but it is usually isolated to one request.
  // Log it and keep the website available; do not hide it.
  process.on("unhandledRejection", reason => {
    log("error", "Unhandled promise rejection (the server is still running).", reason);
  });

  const listenResult = await new Promise(resolve => {
    const onError = error => {
      server.off("listening", onListening);
      resolve({ error });
    };
    const onListening = () => {
      server.off("error", onError);
      resolve({ ok: true });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  if (listenResult.error) {
    const error = listenResult.error;
    if (error.code === "EADDRINUSE") {
      const raced = await runtime.probeHealth({ host, port });
      if (raced.reachable && raced.isHfd) {
        const pid = raced.data && raced.data.pid ? ` (pid ${raced.data.pid})` : "";
        log("info", `Another HFD launcher started first at ${url}${pid}. This process will exit.`);
        return 0;
      }
      log("error", `Cannot start HFD: port ${port} is already in use (EADDRINUSE).`);
      await describeConflict(port, host);
      return 1;
    }
    if (error.code === "EACCES") {
      log("fatal", `Cannot bind port ${port}: permission denied. Use a port above 1023.`);
      return 1;
    }
    if (error.code === "EADDRNOTAVAIL") {
      log("fatal", `Cannot bind HOST "${host}". Use HOST=127.0.0.1 or HOST=0.0.0.0.`);
      return 1;
    }
    log("fatal", "The HFD HTTP server failed to start.", error);
    return 1;
  }

  server.on("error", error => {
    log("fatal", "HTTP server error after startup.", error);
    shutdown("server error", 1);
  });

  const studioWorker = {
    file: "ai-studio-worker.js",
    label: "AI Studio"
  };
  {
    const entry = studioWorker;
    const worker = spawn(process.execPath, [path.join(__dirname, entry.file)], {
      cwd: siteRoot,
      env: process.env,
      stdio: "inherit",
      windowsHide: true
    });
    workerProcesses.add(worker);
    worker.unref();
    worker.on("error", error => {
      log("error", `${entry.label} worker could not start. Run \`npm run worker:ai-studio\` to start it manually.`, error);
    });
    worker.on("exit", (code, signal) => {
      workerProcesses.delete(worker);
      if (!shuttingDown) {
        log("error", `${entry.label} worker exited unexpectedly (code ${code ?? "none"}, signal ${signal || "none"}). It was not restarted automatically.`);
      }
    });
  }

  log("info", `HFD website and API are running at ${url}`);
  log("info", "Started the AI Studio worker.");
  log("info", `Project root: ${siteRoot}`);
  log("info", `PID: ${process.pid} | Host: ${host} | Port: ${port} | Node: ${process.version}`);
  if (host === "0.0.0.0" || host === "::") {
    log("warn", "HOST is a wildcard address. The site is reachable from other devices on the network.");
    log("info", "Local address: http://127.0.0.1:" + port + " | Network address: http://<this-computer-ip>:" + port);
  }
  if (openInBrowser(url)) log("info", "Opening the site in your default browser...");
  log("info", "Press Ctrl+C to stop gracefully. Run `npm run doctor` to diagnose the local setup.");
  return undefined;
}

if (require.main === module) {
  main()
    .then(code => { if (typeof code === "number") process.exitCode = code; })
    .catch(error => {
      log("fatal", "The HFD server could not start.", error);
      process.exitCode = 1;
    });
}

module.exports = { main };
