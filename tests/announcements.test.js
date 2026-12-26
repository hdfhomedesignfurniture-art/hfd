"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createAnnouncementHandlers, validatePayload, MIGRATION_FILE } = require("../server/services/announcements");

const adminId = "4f268d68-b624-4f4e-91a6-f68d6e52b94e";
const firstId = "d408a2b3-c826-4ce8-9d5a-6084ad08468d";

function payload() {
  return {
    announcements: [
      { id: firstId, text: "Thoughtful design", language: "en", is_active: true },
      { text: "بيت دافئ", language: "ar", is_active: false }
    ],
    settings: { duration_seconds: 48, direction: "right", is_animated: true, pause_on_hover: false }
  };
}

test("announcement validation preserves ordered individual records and creates IDs for new entries", () => {
  const result = validatePayload(payload());
  assert.equal(result.announcements.length, 2);
  assert.equal(result.announcements[0].display_order, 1);
  assert.equal(result.announcements[0].text, "Thoughtful design");
  assert.equal(result.announcements[1].language, "ar");
  assert.match(result.announcements[1].id, /^[0-9a-f-]{36}$/i);
  assert.equal(result.announcements[1].display_order, 2);
  assert.deepEqual(result.settings, {
    duration_seconds: 48,
    direction: "right",
    is_animated: true,
    pause_on_hover: false
  });
  assert.deepEqual(result.deletedAnnouncementIds, []);
});

test("announcement validation rejects unsupported language and unsafe loop duration", () => {
  const invalidLanguage = payload();
  invalidLanguage.announcements[0].language = "fr";
  assert.throws(() => validatePayload(invalidLanguage), { status: 400 });

  const invalidDuration = payload();
  invalidDuration.settings.duration_seconds = 10;
  assert.throws(() => validatePayload(invalidDuration), { status: 400 });

  const invalidText = payload();
  invalidText.announcements[0].text = "\u0000";
  assert.throws(() => validatePayload(invalidText), { status: 400 });

  const invalidDeletedId = payload();
  invalidDeletedId.deletedAnnouncementIds = ["not-a-uuid"];
  assert.throws(() => validatePayload(invalidDeletedId), { status: 400 });

  const conflictingDelete = payload();
  conflictingDelete.deletedAnnouncementIds = [firstId];
  assert.throws(() => validatePayload(conflictingDelete), { status: 400 });
});

test("public announcements degrade to an empty bar when Supabase is not configured", async () => {
  const handlers = createAnnouncementHandlers({
    getSupabaseAdminClient: () => null,
    sendJson: (_res, status, data) => {
      _res.status = status;
      _res.data = data;
    }
  });
  const response = {};

  await handlers.handlePublicGet(response);

  assert.equal(response.status, 200);
  assert.deepEqual(response.data.announcements, []);
  assert.equal(response.data.settings.duration_seconds, 54);
});

test("saving the announcement bar requires admin authorization and calls the atomic database save", async () => {
  let rpcCall = null;
  let authorized = false;
  const handlers = createAnnouncementHandlers({
    getSupabaseAdminClient: () => ({
      rpc: async (name, args) => {
        rpcCall = { name, args };
        return { error: null };
      }
    }),
    checkOrigin: () => true,
    readJson: async () => payload(),
    sendJson: (_res, status, data) => {
      _res.status = status;
      _res.data = data;
    },
    requireAdmin: async () => authorized
      ? { user: { id: adminId } }
      : { error: { status: 403, message: "Administrator access required." } }
  });

  const denied = {};
  await handlers.handleAdmin({ method: "PUT" }, denied);
  assert.equal(denied.status, 403);
  assert.equal(rpcCall, null);

  authorized = true;
  const accepted = {};
  await handlers.handleAdmin({ method: "PUT" }, accepted);
  assert.equal(accepted.status, 200);
  assert.equal(rpcCall.name, "admin_save_announcement_bar");
  assert.equal(rpcCall.args.p_updated_by, adminId);
  assert.deepEqual(rpcCall.args.p_announcements.map(item => item.display_order), [1, 2]);
  assert.deepEqual(rpcCall.args.p_deleted_ids, []);
});

test("announcement save sends explicit deleted IDs and preserves record updates, order, and active state", async () => {
  const deletedId = "60b6bfae-91d0-44a2-a70a-1aa18fbad09e";
  let rpcArgs;
  const request = payload();
  request.announcements[0].text = "Updated copy";
  request.announcements[0].is_active = false;
  request.announcements.reverse();
  request.deletedAnnouncementIds = [deletedId];
  const handlers = createAnnouncementHandlers({
    getSupabaseAdminClient: () => ({
      rpc: async (_name, args) => {
        rpcArgs = args;
        return { error: null };
      }
    }),
    checkOrigin: () => true,
    readJson: async () => request,
    sendJson: (_res, status, data) => {
      _res.status = status;
      _res.data = data;
    },
    requireAdmin: async () => ({ user: { id: adminId } })
  });
  const response = {};
  await handlers.handleAdmin({ method: "PUT" }, response);

  assert.equal(response.status, 200);
  assert.deepEqual(rpcArgs.p_deleted_ids, [deletedId]);
  assert.deepEqual(rpcArgs.p_announcements.map(item => item.display_order), [1, 2]);
  assert.equal(rpcArgs.p_announcements[1].id, firstId);
  assert.equal(rpcArgs.p_announcements[1].text, "Updated copy");
  assert.equal(rpcArgs.p_announcements[1].is_active, false);
});

test("announcement save surfaces the database error instead of reporting a generic failure", async () => {
  const handlers = createAnnouncementHandlers({
    getSupabaseAdminClient: () => ({
      rpc: async () => ({ error: { code: "XX000", message: "database write conflict" } })
    }),
    checkOrigin: () => true,
    readJson: async () => payload(),
    sendJson: (_res, status, data) => {
      _res.status = status;
      _res.data = data;
    },
    requireAdmin: async () => ({ user: { id: adminId } })
  });
  const response = {};
  await handlers.handleAdmin({ method: "PUT" }, response);
  assert.equal(response.status, 500);
  assert.equal(response.data.error, "database write conflict");
});

test("announcement migration seeds legacy copy and restricts database writes", () => {
  assert.equal(MIGRATION_FILE, "supabase/migrations/202612230004_announcement_bar_explicit_record_sync.sql");
  const initialMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612230002_announcement_bar.sql"), "utf8");
  const syncMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612230003_announcement_bar_record_sync.sql"), "utf8");
  const explicitSyncMigration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612230004_announcement_bar_explicit_record_sync.sql"), "utf8");
  assert.match(initialMigration, /where not exists \(select 1 from public\.announcement_bar_items\)/i);
  assert.match(initialMigration, /alter table public\.announcement_bar_items enable row level security/i);
  assert.match(initialMigration, /hfd_has_role\(array\['admin'\]\)/i);
  assert.match(syncMigration, /drop function if exists public\.admin_save_announcement_bar\(jsonb, jsonb, uuid\)/i);
  assert.match(syncMigration, /delete from public\.announcement_bar_items\s+where id = any\(p_deleted_ids\)/i);
  assert.doesNotMatch(syncMigration, /delete from public\.announcement_bar_items\s*;/i);
  assert.match(syncMigration, /on conflict \(id\) do update set/i);
  assert.match(syncMigration, /revoke all on function public\.admin_save_announcement_bar[\s\S]*from public, anon, authenticated/i);
  assert.match(syncMigration, /grant execute on function public\.admin_save_announcement_bar[\s\S]*to service_role/i);
  assert.match(explicitSyncMigration, /drop function if exists public\.admin_save_announcement_bar\(jsonb, jsonb, uuid\)/i);
  assert.match(explicitSyncMigration, /if cardinality\(p_deleted_ids\) > 0 then\s+delete from public\.announcement_bar_items\s+where id = any\(p_deleted_ids\)/i);
  assert.match(explicitSyncMigration, /update public\.announcement_bar_items[\s\S]*where id = announcement\.id/i);
  assert.match(explicitSyncMigration, /if not found then\s+insert into public\.announcement_bar_items/i);
  assert.doesNotMatch(explicitSyncMigration, /delete from public\.announcement_bar_items\s*;/i);
  assert.match(explicitSyncMigration, /revoke all on function public\.admin_save_announcement_bar[\s\S]*from public, anon, authenticated/i);
  assert.match(explicitSyncMigration, /grant execute on function public\.admin_save_announcement_bar[\s\S]*to service_role/i);
});
