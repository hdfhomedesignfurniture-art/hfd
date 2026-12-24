/* HFD AI chat provider.
 *
 * Security: API keys stay in server/.env or server/.data/ai-settings.json and
 * are never sent to the browser. The browser only sees the answer, the
 * provider name, the public model name and a small structured summary.
 *
 * Free-tier first:
 *   - `auto` (default) uses Gemini's genuinely free text models when a Gemini
 *     key is configured, otherwise OpenAI when OPENAI_API_KEY is configured.
 *   - Gemini image models are not free, so they are never used by this chat
 *     service. The free text tier is rate-limited; daily/per-minute limits are
 *     surfaced as clear quota/rate errors instead of retrying forever.
 *
 * Structured output:
 *   Gemini is asked for JSON (reply + intent + quick replies + safe internal
 *   links). Text is validated and normalised on the server so the model cannot
 *   invent external links or break the response shape. OpenAI responses are
 *   parsed the same way when they contain JSON and otherwise become a plain
 *   reply with an empty structure.
 */
const { getAiSettings } = require("./ai-settings");

const DEFAULT_GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
const GEMINI_CHAT_FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-flash-lite"];
const ALLOWED_LINKS = new Set([
  "index.html", "shop.html", "ai.html", "cart.html", "wishlist.html",
  "account.html", "contact.html", "login.html"
]);
const INTENTS = new Set([
  "product_discovery", "room_design", "visual_search", "order_help",
  "account_help", "general"
]);
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    intent: {
      type: "string",
      enum: ["product_discovery", "room_design", "visual_search", "order_help", "account_help", "general"]
    },
    quickReplies: { type: "array", items: { type: "string" } },
    links: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          href: { type: "string" }
        },
        required: ["label", "href"]
      }
    }
  },
  required: ["reply"]
};

async function loadProductContext(_siteRoot, clientOverride = null) {
  try {
    let client = clientOverride;
    if (!client) {
      const { getSupabaseAdmin } = require("./supabase-admin");
      client = getSupabaseAdmin();
    }
    if (!client) return "The live HFD product catalogue is unavailable because the server Supabase connection is not configured.";

    const { data, error } = await client
      .from("products")
      .select("id,name,category,price,description,currency,attributes,is_active")
      .eq("is_active", true)
      .order("created_at", { ascending: true });

    if (error) throw error;
    const products = data || [];
    if (!products.length) return "The live HFD product catalogue is currently empty.";
    return products.slice(0, 100).map(product => {
      const price = Number(product.price);
      return [
        `ID: ${String(product.id || "").slice(0, 80)}`,
        `Name: ${String(product.name || "").slice(0, 120)}`,
        `Category: ${String(product.attributes?.categoryName || product.category || "").slice(0, 80)}`,
        Number.isFinite(price) ? `Price: ${product.currency || "EGP"} ${price.toLocaleString("en-US")}` : "",
        `Description: ${String(product.description || "").slice(0, 240)}`
      ].filter(Boolean).join(" | ");
    }).join("\n");
  } catch (error) {
    console.error("HFD AI could not load products from Supabase:", error.message);
    return "The live HFD product catalogue is temporarily unavailable. Do not guess product details or prices.";
  }
}

function extractResponseText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) return payload.output_text.trim();
  const parts = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if ((content.type === "output_text" || content.type === "text") && content.text) parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

function extractGeminiText(payload) {
  const parts = [];
  for (const candidate of payload.candidates || []) {
    for (const part of candidate.content?.parts || []) {
      if (typeof part.text === "string" && part.text.trim()) parts.push(part.text);
    }
  }
  return parts.join("\n").trim();
}

function geminiApiKey() {
  try {
    return String(getAiSettings().keys.gemini || process.env.GEMINI_API_KEY || "").trim();
  } catch {
    return String(process.env.GEMINI_API_KEY || "").trim();
  }
}

function openaiApiKey() {
  const value = String(process.env.OPENAI_API_KEY || "").trim();
  return value && value !== "your_private_openai_api_key_here" ? value : "";
}

function chatPreference() {
  const value = String(process.env.AI_CHAT_PROVIDER || "auto").trim().toLowerCase();
  return ["auto", "gemini", "openai"].includes(value) ? value : "auto";
}

function modelFor(provider) {
  if (provider === "gemini") {
    return String(process.env.GEMINI_CHAT_MODEL || DEFAULT_GEMINI_CHAT_MODEL).trim() || DEFAULT_GEMINI_CHAT_MODEL;
  }
  return String(process.env.OPENAI_CHAT_MODEL || "gpt-4.1-mini").trim() || "gpt-4.1-mini";
}

/** Resolve the chat provider without throwing, so health checks can describe it. */
function selectedProvider() {
  const preference = chatPreference();
  if (preference === "gemini") return geminiApiKey() ? "gemini" : "";
  if (preference === "openai") return openaiApiKey() ? "openai" : "";
  // `auto` is free-first and never starts a paid OpenAI call on its own.
  // Operators who want the existing OpenAI chat can set AI_CHAT_PROVIDER=openai
  // (or AI_CHAT_ALLOW_PAID=1) explicitly.
  if (geminiApiKey()) return "gemini";
  if (openaiApiKey() && String(process.env.AI_CHAT_ALLOW_PAID || "") === "1") return "openai";
  return "";
}

function describeChat() {
  const provider = selectedProvider();
  return {
    preference: chatPreference(),
    provider: provider || null,
    configured: Boolean(provider),
    model: provider ? modelFor(provider) : null,
    freeTier: provider === "gemini",
    geminiKeyConfigured: Boolean(geminiApiKey()),
    openaiKeyConfigured: Boolean(openaiApiKey())
  };
}

function configurationError() {
  const preference = chatPreference();
  const error = new Error(
    preference === "gemini"
      ? "HFD AI Chat is set to Gemini but no Gemini key is configured. Add GEMINI_API_KEY to server/.env or save one in the admin dashboard, then restart the server."
      : preference === "openai"
        ? "HFD AI Chat is set to OpenAI but no OpenAI key is configured. Add OPENAI_API_KEY to server/.env and restart the server."
        : "HFD AI Chat is not configured for the free tier yet. Add a GEMINI_API_KEY (recommended) to server/.env and restart the server. To use the paid OpenAI chat, set AI_CHAT_PROVIDER=openai (or AI_CHAT_ALLOW_PAID=1) and add OPENAI_API_KEY."
  );
  error.status = 503;
  error.category = "configuration";
  return error;
}

function cleanText(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function parseJsonObject(text) {
  const source = String(text || "").trim();
  if (!source) return null;
  const unfenced = source.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    const parsed = JSON.parse(unfenced);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(unfenced.slice(start, end + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

function normalizeStructured(parsed, fallbackReply) {
  const source = parsed && typeof parsed === "object" ? parsed : {};
  const reply = cleanText(source.reply, 6000) || cleanText(fallbackReply, 6000);
  const intent = INTENTS.has(source.intent) ? source.intent : "general";
  const quickReplies = [];
  for (const value of Array.isArray(source.quickReplies) ? source.quickReplies : []) {
    const text = cleanText(value, 80);
    if (text && !quickReplies.includes(text)) quickReplies.push(text);
    if (quickReplies.length >= 4) break;
  }
  const links = [];
  for (const item of Array.isArray(source.links) ? source.links : []) {
    if (!item || typeof item !== "object") continue;
    const href = cleanText(item.href, 80);
    const label = cleanText(item.label, 40);
    if (!ALLOWED_LINKS.has(href) || !label) continue;
    if (links.some(link => link.href === href)) continue;
    links.push({ label, href });
    if (links.length >= 3) break;
  }
  return { reply, structured: { intent, quickReplies, links } };
}

function buildInstructions(catalogue) {
  return [
    "You are HFD AI, the helpful shopping and interior-design assistant for HFD Home Furniture Designs in Egypt.",
    "Be warm, concise, practical, and helpful. Reply in the language used by the customer (Arabic or English).",
    "Help customers discover furniture, compare products, understand listed prices, and navigate HFD website features.",
    "Use only the product catalogue below for product names, categories, descriptions, and prices. Never invent products, prices, stock, delivery promises, return policies, payment options, or contact details.",
    "If the catalogue does not answer a question, say so clearly and direct the customer to the Contact page.",
    "When useful, suggest the customer use the AI Room Designer at ai.html to redesign a room photo, or the camera button in the website search dialog for visual product search. Do not claim to have seen an image unless one was actually provided to this chat.",
    "Do not claim to place orders, change accounts, access private customer data, or perform actions that are not available in this chat.",
    "Keep answers focused. For product suggestions, include exact catalogue prices in EGP when available.",
    "Return valid JSON only with this shape:",
    '{"reply":"customer-facing answer","intent":"product_discovery|room_design|visual_search|order_help|account_help|general","quickReplies":["short follow-up"],"links":[{"label":"Shop","href":"shop.html"}]}',
    `Allowed link href values: ${[...ALLOWED_LINKS].join(", ")}. Never return external URLs.`,
    "",
    "HFD PRODUCT CATALOGUE:",
    catalogue
  ].join("\n");
}

function toGeminiContents(messages) {
  return messages.map(item => ({
    role: item.role === "assistant" ? "model" : "user",
    parts: [{ text: item.content }]
  }));
}

function toOpenAIInput(messages) {
  return messages.map(item => ({
    role: item.role,
    content: [{ type: item.role === "assistant" ? "output_text" : "input_text", text: item.content }]
  }));
}

function retryAfterFrom(errorPayload, response) {
  const header = Number(response.headers?.get?.("retry-after"));
  if (Number.isFinite(header) && header > 0) return header;
  for (const detail of errorPayload?.error?.details || []) {
    const type = String(detail["@type"] || "");
    if (!type.includes("RetryInfo")) continue;
    const match = String(detail.retryDelay || "").match(/^(\d+(?:\.\d+)?)s$/i);
    if (match) return Math.max(1, Math.round(Number(match[1])));
  }
  return null;
}

function geminiError(response, payload, model) {
  const status = Number(response.status) || 502;
  const message = String(payload?.error?.message || "").trim();
  const lower = message.toLowerCase();
  let category = "provider";
  let retryable = false;
  let clientStatus = 502;
  let friendly = message || `The Gemini API returned HTTP ${status}.`;

  if (status === 401 || status === 403) {
    category = "auth";
    friendly = "The Gemini API key was rejected. Check GEMINI_API_KEY or the key saved in the admin dashboard.";
  } else if (status === 429) {
    const quota = /quota|daily|billing|limit:\s*0|free tier/.test(lower);
    category = quota ? "quota" : "rate";
    retryable = !quota;
    clientStatus = 429;
    friendly = quota
      ? "The Gemini free-tier quota for this model is exhausted. Wait for the daily reset or configure a free model with remaining quota."
      : "Gemini is rate-limiting free-tier chat requests. Please wait a moment and try again.";
  } else if (status === 400 && /model|not found|not available/.test(lower)) {
    category = "model";
    friendly = `The Gemini chat model "${model}" is not available for this key. Set GEMINI_CHAT_MODEL to a free-tier model.`;
  } else if (status === 400) {
    category = "request";
    friendly = "The Gemini API rejected the chat request. Please shorten the conversation and try again.";
  } else if (status === 404) {
    category = "model";
    friendly = `The Gemini chat model "${model}" was not found. Set GEMINI_CHAT_MODEL to a free-tier model.`;
  } else if (status === 408 || status === 504) {
    category = "timeout";
    retryable = true;
    clientStatus = 504;
  } else if (status >= 500) {
    category = "overload";
    retryable = true;
  }

  const error = new Error(friendly);
  error.status = clientStatus;
  error.category = category;
  error.retryable = retryable;
  error.retryAfterSeconds = retryAfterFrom(payload, response);
  error.upstreamStatus = status;
  error.model = model;
  return error;
}

async function requestGemini({ apiKey, model, instructions, messages }) {
  const base = String(process.env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const response = await fetch(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instructions }] },
      contents: toGeminiContents(messages),
      generationConfig: {
        temperature: 0.55,
        maxOutputTokens: 900,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA
      }
    }),
    signal: AbortSignal.timeout(Number(process.env.AI_CHAT_TIMEOUT_MS || 45000))
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw geminiError(response, payload, model);

  const blocked = payload?.promptFeedback?.blockReason
    || (payload.candidates || []).some(candidate => candidate.finishReason === "SAFETY");
  if (blocked) {
    const error = new Error("The AI provider blocked this response for safety reasons. Please rephrase your question.");
    error.status = 422;
    error.category = "safety";
    throw error;
  }

  const text = extractGeminiText(payload);
  if (!text) {
    const error = new Error("The AI provider returned an empty response. Please try again.");
    error.status = 502;
    error.category = "empty";
    throw error;
  }
  return text;
}

async function requestOpenAI({ apiKey, model, instructions, messages }) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      instructions,
      input: toOpenAIInput(messages),
      max_output_tokens: 700
    }),
    signal: AbortSignal.timeout(Number(process.env.AI_CHAT_TIMEOUT_MS || 45000))
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `The AI provider returned HTTP ${response.status}.`;
    const error = new Error(message);
    error.status = response.status === 429 ? 429 : 502;
    error.category = response.status === 429 ? "rate" : "provider";
    error.retryable = response.status === 429 || response.status >= 500;
    throw error;
  }
  const text = extractResponseText(payload);
  if (!text) {
    const error = new Error("The AI provider returned an empty response. Please try again.");
    error.status = 502;
    error.category = "empty";
    throw error;
  }
  return text;
}

function geminiModelCandidates() {
  const configured = modelFor("gemini");
  const extra = String(process.env.GEMINI_CHAT_FALLBACK_MODELS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return [...new Set([configured, ...extra, ...GEMINI_CHAT_FALLBACK_MODELS].filter(Boolean))];
}

async function replyWithGemini({ apiKey, instructions, messages }) {
  let lastError = null;
  for (const model of geminiModelCandidates()) {
    try {
      const text = await requestGemini({ apiKey, model, instructions, messages });
      const normalized = normalizeStructured(parseJsonObject(text), text);
      return { ...normalized, provider: "gemini", model, freeTier: true };
    } catch (error) {
      lastError = error;
      // Only an unavailable model is worth trying with another model name.
      // Auth, quota, rate, safety and validation errors are reported as-is.
      if (error.category !== "model") throw error;
    }
  }
  throw lastError || Object.assign(new Error("No free Gemini chat model is available for this key."), { status: 503, category: "model" });
}

async function replyWithOpenAI({ apiKey, instructions, messages }) {
  const model = modelFor("openai");
  const text = await requestOpenAI({ apiKey, model, instructions, messages });
  const normalized = normalizeStructured(parseJsonObject(text), text);
  return { ...normalized, provider: "openai", model, freeTier: false };
}

const HFDChatProvider = {
  describe: describeChat,

  async reply({ messages, siteRoot }) {
    const provider = selectedProvider();
    if (!provider) throw configurationError();

    const catalogue = await loadProductContext(siteRoot);
    const instructions = buildInstructions(catalogue);

    try {
      if (provider === "gemini") {
        return await replyWithGemini({ apiKey: geminiApiKey(), instructions, messages });
      }
      return await replyWithOpenAI({ apiKey: openaiApiKey(), instructions, messages });
    } catch (error) {
      // Attach routing metadata for the privacy-safe usage log and dashboard.
      error.provider = error.provider || provider;
      throw error;
    }
  }
};

module.exports = {
  HFDChatProvider,
  loadProductContext,
  extractResponseText,
  extractGeminiText,
  describeChat,
  normalizeStructured,
  parseJsonObject,
  DEFAULT_GEMINI_CHAT_MODEL
};
