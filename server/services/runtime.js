/*
 * Shared runtime helpers for the local HFD server.
 *
 * The goal is to make startup failures obvious and safe:
 * - never kill an unrelated process that happens to own port 3000;
 * - recognise an HFD instance via /api/health before reporting a duplicate;
 * - identify the real listener so the owner can act on a port conflict.
 */
const fs = require("node:fs");
const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

// Minimal .env reader shared by start/stop/doctor/app. Existing environment
// variables always win, which lets `PORT=3100 npm start` override server/.env.
function loadEnv(envPath, fallbackEnvPath) {
  const paths = [envPath, fallbackEnvPath].filter(Boolean);
  for (const currentPath of paths) {
    if (!fs.existsSync(currentPath)) continue;
    for (const line of fs.readFileSync(currentPath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (match && !Object.hasOwn(process.env, match[1])) {
        process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
      }
    }
  }
}

function parsePort(value, fallback = 3000) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${value}". Use a whole number between 1 and 65535.`);
  }
  return port;
}

function normalizeHost(value = "127.0.0.1") {
  let host = String(value || "127.0.0.1").trim();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  return host || "127.0.0.1";
}

function isLoopbackHost(host) {
  const value = String(host || "").toLowerCase();
  return value === "127.0.0.1" || value === "localhost" || value === "::1" || value === "[::1]";
}

// A browser URL must never use the wildcard bind address.
function displayHost(host) {
  const value = normalizeHost(host);
  if (value === "0.0.0.0" || value === "::" || value === "[::]") return "127.0.0.1";
  if (value === "::1") return "[::1]";
  return value;
}

function healthHost(host) {
  const value = normalizeHost(host);
  if (value === "::1" || value === "[::1]") return "::1";
  if (value === "0.0.0.0" || value === "::" || value === "[::]") return "127.0.0.1";
  if (value === "localhost") return "127.0.0.1";
  return value;
}

function probeHealth({ host = "127.0.0.1", port = 3000, timeoutMs = 2000 } = {}) {
  return new Promise(resolve => {
    const request = http.request({
      host: healthHost(host),
      port,
      path: "/api/health",
      method: "GET",
      timeout: timeoutMs,
      headers: { Accept: "application/json", Connection: "close" }
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => {
        let data = null;
        try { data = JSON.parse(body); } catch { /* non-JSON listener */ }
        resolve({
          reachable: true,
          status: response.statusCode,
          isHfd: Boolean(data && (data.service === "hfd" || (data.ok === true && Object.hasOwn(data, "aiConfigured")))),
          data
        });
      });
    });
    request.on("timeout", () => {
      const error = new Error(`Health check timed out after ${timeoutMs} ms.`);
      error.code = "ETIMEDOUT";
      request.destroy(error);
    });
    request.on("error", error => resolve({ reachable: false, isHfd: false, error }));
    request.end();
  });
}

function probeAiStudioJobs({ host = "127.0.0.1", port = 3000, timeoutMs = 2000 } = {}) {
  return new Promise(resolve => {
    const request = http.request({
      host: healthHost(host),
      port,
      path: "/api/ai-studio/jobs",
      method: "GET",
      timeout: timeoutMs,
      headers: { Accept: "application/json", Connection: "close" }
    }, response => {
      response.resume();
      response.on("end", () => {
        const status = Number(response.statusCode) || 0;
        resolve({
          reachable: true,
          supported: status !== 404 && status !== 405,
          status
        });
      });
    });
    request.on("timeout", () => {
      const error = new Error(`AI Studio jobs API check timed out after ${timeoutMs} ms.`);
      error.code = "ETIMEDOUT";
      request.destroy(error);
    });
    request.on("error", error => resolve({ reachable: false, supported: false, error }));
    request.end();
  });
}

function probeMusicUploadApi({ host = "127.0.0.1", port = 3000, timeoutMs = 2000 } = {}) {
  return new Promise(resolve => {
    const request = http.request({
      host: healthHost(host),
      port,
      path: "/api/admin/music/upload",
      method: "POST",
      timeout: timeoutMs,
      headers: { Accept: "application/json", Connection: "close" }
    }, response => {
      response.resume();
      response.on("end", () => {
        const status = Number(response.statusCode) || 0;
        resolve({
          reachable: true,
          supported: status !== 404 && status !== 405,
          status
        });
      });
    });
    request.on("timeout", () => {
      const error = new Error(`Music upload API check timed out after ${timeoutMs} ms.`);
      error.code = "ETIMEDOUT";
      request.destroy(error);
    });
    request.on("error", error => resolve({ reachable: false, supported: false, error }));
    request.end();
  });
}

function probeAnnouncementApi({ host = "127.0.0.1", port = 3000, timeoutMs = 2000 } = {}) {
  return new Promise(resolve => {
    const request = http.request({
      host: healthHost(host),
      port,
      path: "/api/admin/announcements",
      method: "GET",
      timeout: timeoutMs,
      headers: { Accept: "application/json", Connection: "close" }
    }, response => {
      response.resume();
      response.on("end", () => {
        const status = Number(response.statusCode) || 0;
        resolve({
          reachable: true,
          supported: status !== 404 && status !== 405,
          status
        });
      });
    });
    request.on("timeout", () => {
      const error = new Error(`Announcement API check timed out after ${timeoutMs} ms.`);
      error.code = "ETIMEDOUT";
      request.destroy(error);
    });
    request.on("error", error => resolve({ reachable: false, supported: false, error }));
    request.end();
  });
}

function parseWindowsNetstat(output, port) {
  const pids = new Set();
  for (const line of String(output).split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    if (parts[3] !== "LISTENING") continue;
    if (!parts[1].endsWith(`:${port}`)) continue;
    if (/^\d+$/.test(parts[4])) pids.add(parts[4]);
  }
  return [...pids];
}

async function describeWindowsProcess(pid) {
  try {
    const { stdout } = await execFileAsync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
      windowsHide: true,
      timeout: 5000
    });
    const first = stdout.split(/\r?\n/).find(line => line.trim().startsWith('"'));
    if (!first) return { pid, command: "unknown process" };
    const cells = [...first.matchAll(/"((?:[^"]|"")*)"/g)].map(match => match[1].replace(/""/g, '"'));
    return { pid, command: [cells[0], cells[1]].filter(Boolean).join(" ") || "unknown process" };
  } catch {
    return { pid, command: "unknown process" };
  }
}

async function findListeningProcesses(port) {
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync("netstat", ["-ano", "-p", "tcp"], { windowsHide: true, timeout: 8000 });
      const pids = parseWindowsNetstat(stdout, port);
      return await Promise.all(pids.map(describeWindowsProcess));
    } catch {
      return [];
    }
  }

  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { timeout: 8000 });
    const records = [];
    let current = null;
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith("p")) current = { pid: line.slice(1), command: "unknown process" };
      else if (line.startsWith("c") && current) { current.command = line.slice(1); records.push(current); current = null; }
    }
    return records;
  } catch {
    return [];
  }
}

function formatListener(listener) {
  return `pid ${listener.pid} (${listener.command || "unknown process"})`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
  loadEnv,
  parsePort,
  normalizeHost,
  isLoopbackHost,
  displayHost,
  healthHost,
  probeHealth,
  probeAiStudioJobs,
  probeMusicUploadApi,
  probeAnnouncementApi,
  parseWindowsNetstat,
  findListeningProcesses,
  formatListener,
  sleep
};
