const { createClient } = require("@supabase/supabase-js");

function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function verifiedSessionId(token) {
  const payload = String(token || "").split(".")[1];
  if (!payload) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  const sessionId = String(claims.session_id || "");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)
    ? sessionId
    : null;
}

async function getAuthContext(req, supabase) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !supabase) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  return { user: data.user, sessionId: verifiedSessionId(token) };
}

async function getAuthUser(req, supabase) {
  const context = await getAuthContext(req, supabase);
  return context?.user || null;
}

async function getProfile(supabase, userId) {
  const { data } = await supabase.from("profiles").select("id,role,full_name,phone").eq("id", userId).maybeSingle();
  return data || null;
}

async function requireAdmin(req, supabase) {
  const user = await getAuthUser(req, supabase);
  if (!user) return { error: { status: 401, message: "Authentication required." } };
  const profile = await getProfile(supabase, user.id);
  if (profile?.role !== "admin") return { error: { status: 403, message: "Administrator access required." } };
  return { user, profile };
}

module.exports = { getSupabaseAdmin, getAuthContext, getAuthUser, getProfile, requireAdmin };
