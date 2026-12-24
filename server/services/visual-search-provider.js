/**
 * Optional visual product-search adapter.
 * Configure VISUAL_SEARCH_ENDPOINT and VISUAL_SEARCH_API_KEY on the server.
 * The configured service must accept multipart field `image` and return
 * JSON shaped as { matches: [{ productId: "existing-hfd-product-id" }] }.
 */
async function searchImage({ image, mimeType, filename }) {
  const endpoint = process.env.VISUAL_SEARCH_ENDPOINT;
  const apiKey = process.env.VISUAL_SEARCH_API_KEY;
  if (!endpoint || !apiKey) {
    const error = new Error("Photo selected successfully. Visual product recognition is not activated yet. Configure VISUAL_SEARCH_ENDPOINT and VISUAL_SEARCH_API_KEY on your server to enable it.");
    error.status = 503;
    throw error;
  }

  let parsed;
  try { parsed = new URL(endpoint); } catch {
    const error = new Error("VISUAL_SEARCH_ENDPOINT must be a valid HTTPS URL.");
    error.status = 500;
    throw error;
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    const error = new Error("Visual search endpoint must use HTTPS.");
    error.status = 500;
    throw error;
  }

  const form = new FormData();
  form.append("image", new Blob([image], { type: mimeType }), filename || "product-photo");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.VISUAL_SEARCH_TIMEOUT_MS || 45000));
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      body: form,
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || `Visual search provider returned HTTP ${response.status}.`);
      error.status = response.status >= 500 ? 502 : 400;
      throw error;
    }
    const rawMatches = Array.isArray(payload.matches) ? payload.matches : Array.isArray(payload.results) ? payload.results : [];
    const matches = rawMatches.map(item => ({ productId: String(item.productId || item.product_id || item.id || "") })).filter(item => item.productId).slice(0, 20);
    return { matches };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Visual product search timed out. Please try again.");
      timeoutError.status = 504;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { searchImage };
