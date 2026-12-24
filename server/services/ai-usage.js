/* HFD AI usage log.
 *
 * Phase 1 keeps a small, privacy-conscious activity log so the experimental
 * provider-status dashboard can show what actually happened. Only metadata is
 * stored: surface, provider, model, outcome, error category, duration and a
 * hashed user reference. Prompts, generated images, API keys and customer
 * identity are never written here.
 *
 * The log lives in server/.data/ai-usage.log (JSON Lines, mode 0600) and the
 * directory is git-ignored. Tests and throwaway processes can point
 * AI_USAGE_LOG_FILE at a temporary path, or set AI_USAGE_LOG_DISABLE=1.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_SESSION_EVENTS = 100;
const MAX_SUMMARY_EVENTS = 1000;
const sessionStartedAt = new Date().toISOString();
const sessionEvents = [];

function logPath() {
  const override = String(process.env.AI_USAGE_LOG_FILE || "").trim();
  if (override) return path.resolve(override);
  return path.join(__dirname, "..", ".data", "ai-usage.log");
}

function fileEnabled() {
  if (String(process.env.AI_USAGE_LOG_DISABLE || "") === "1") return false;
  if (process.env.AI_USAGE_LOG_FILE) return true;
  // `npm test` must not append to a developer's real usage log.
  if (process.env.NODE_ENV === "test" || process.env.npm_lifecycle_event === "test") return false;
  return true;
}

function clean(value, max) {
  return String(value || "").replace(/[\r\n\t]/g, " ").trim().slice(0, max);
}

function userRef(userId) {
  const value = String(userId || "").trim();
  if (!value) return "";
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function normalize(event = {}) {
  const duration = Number(event.durationMs);
  const status = Number(event.status);
  const retryCount = Number(event.retryCount);
  const errorDetails = event.errorDetails && typeof event.errorDetails === "object" ? event.errorDetails : {};
  const detailStatus = errorDetails.status == null || errorDetails.status === "" ? null : Number(errorDetails.status);
  return {
    at: new Date().toISOString(),
    processId: process.pid,
    requestId: clean(event.requestId || "", 80),
    jobId: clean(event.jobId || "", 100),
    providerJobId: clean(event.providerJobId || "", 100),
    operation: clean(event.operation || "", 64),
    sourcePage: clean(event.sourcePage || "", 80),
    startedAt: clean(event.startedAt || "", 40),
    endedAt: clean(event.endedAt || "", 40),
    surface: clean(event.surface || "unknown", 32) || "unknown",
    provider: clean(event.provider || "", 40),
    model: clean(event.model || "", 120),
    outcome: event.outcome === "error" ? "error" : "success",
    category: clean(event.category || "", 40),
    status: Number.isFinite(status) && status >= 100 && status <= 599 ? Math.round(status) : null,
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    retryCount: Number.isFinite(retryCount) && retryCount >= 0 ? Math.floor(retryCount) : 0,
    errorDetails: event.outcome === "error" ? {
      name: clean(errorDetails.name || "", 64),
      category: clean(errorDetails.category || event.category || "", 40),
      status: Number.isFinite(detailStatus) ? detailStatus : null,
      code: /^[A-Za-z0-9._-]{1,32}$/.test(String(errorDetails.code || "")) ? String(errorDetails.code) : ""
    } : null,
    userRef: userRef(event.userId)
  };
}

function appendToFile(entry) {
  if (!fileEnabled()) return;
  try {
    const target = logPath();
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.appendFileSync(target, JSON.stringify(entry) + "\n", { mode: 0o600 });
  } catch (error) {
    // Logging must never break a customer request.
    console.warn("HFD AI usage log could not be written:", error.message);
  }
}

function record(event = {}) {
  const entry = normalize(event);
  sessionEvents.push(entry);
  if (sessionEvents.length > MAX_SESSION_EVENTS) sessionEvents.shift();
  appendToFile(entry);
  return entry;
}

async function measure(context, operation, action) {
  const startedAt = new Date().toISOString();
  const start = process.hrtime.bigint();
  try {
    const result = await action();
    record({
      ...context,
      operation,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      outcome: "success",
      retryCount: 0
    });
    return result;
  } catch (error) {
    record({
      ...context,
      operation,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
      outcome: "error",
      category: error?.category || "",
      status: error?.status || error?.upstreamStatus || null,
      retryCount: error?.retryCount || 0,
      errorDetails: {
        name: error?.name || "Error",
        category: error?.category || "",
        status: error?.status || error?.upstreamStatus || null,
        code: error?.code || ""
      }
    });
    throw error;
  }
}

function readFileEvents(limit) {
  if (!fileEnabled()) return [];
  try {
    const target = logPath();
    if (!fs.existsSync(target)) return [];
    const lines = fs.readFileSync(target, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, limit)).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("HFD AI usage log is unreadable:", error.message);
    return [];
  }
}

function summarize(events) {
  const summary = {
    total: 0,
    success: 0,
    errors: 0,
    byProvider: {},
    bySurface: {},
    byCategory: {}
  };
  for (const event of events) {
    summary.total += 1;
    if (event.outcome === "error") summary.errors += 1;
    else summary.success += 1;
    if (event.provider) {
      summary.byProvider[event.provider] = (summary.byProvider[event.provider] || 0) + 1;
    }
    if (event.surface) {
      summary.bySurface[event.surface] = (summary.bySurface[event.surface] || 0) + 1;
    }
    if (event.outcome === "error" && event.category) {
      summary.byCategory[event.category] = (summary.byCategory[event.category] || 0) + 1;
    }
  }
  return summary;
}

/** Safe admin-only summary. No prompts, keys, images or raw user IDs. */
function summary() {
  const events = fileEnabled() ? readFileEvents(MAX_SUMMARY_EVENTS) : sessionEvents.slice();
  const counts = summarize(events);
  return {
    enabled: fileEnabled(),
    startedAt: sessionStartedAt,
    total: counts.total,
    success: counts.success,
    errors: counts.errors,
    byProvider: counts.byProvider,
    bySurface: counts.bySurface,
    byCategory: counts.byCategory,
    recent: events.slice(-20).reverse()
  };
}

module.exports = {
  record,
  measure,
  summary,
  logPath,
  fileEnabled
};
