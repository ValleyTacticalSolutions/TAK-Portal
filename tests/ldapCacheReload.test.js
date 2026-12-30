"use strict";

// #345: Authentik's LDAP cache reloads after portal changes, before the TAK Server refresh.
const assert = require("assert");
const db = require("../services/db");
const api = require("../services/authentik");
const outbox = require("../services/authentikOutbox.service");
const tak = require("../services/tak.service");

let providers = [{ pk: 1, search_mode: "cached" }];
let patches = [];
let reloadFails = false;
let rows = [];
let deleted = [];
const posts = [];
console.warn = () => {};
let sql = [];
let ldapPending = false;
db.query = async (text, params) => {
  sql.push({ text, params });
  return { rows: ldapPending && /ldap_ready_at > now/.test(text) ? [{}] : [] };
};
api.get = async (url) => ({ data: url === "/providers/ldap/" ? { results: providers } : {} });
api.post = async () => ({ data: { pk: 7 } });
api.delete = async () => ({ data: {} });
api.patch = async (url, body) => {
  if (url.startsWith("/providers/")) {
    if (reloadFails) throw new Error("HTTP 403");
    patches.push({ url, body });
  }
  return { data: {} };
};
outbox.claimBatch = async () => rows;
outbox.deleteRow = async (id) => deleted.push(id);
outbox.markAttempt = async () => {};
tak.isTakConfigured = () => true;
tak.isTakBypassed = () => false;
tak.buildTakAxios = () => ({ post: async (_url, body) => posts.push(body) });

const { drainOutbox } = require("../services/directorySync.service");
const reload = require("../services/ldapCacheReload.service");
const takRefresh = require("../services/takGroupRefresh.service");
const later = (ms) => Date.now() + ms;

async function run(...list) {
  patches = [];
  deleted = [];
  rows = list.map((r, i) => ({ id: i + 1, authentik_pk: "9", payload: {}, ...r }));
  await drainOutbox();
  await reload.flushDue(later(60000));
  return patches.length;
}

(async () => {
  const createUser = { kind: "create_user", username: "UserA", payload: { username: "UserA" } };

  // One reload per batch, re-saving the current mode.
  await run(createUser, { kind: "delete_user" }, { kind: "create_group" });
  assert.deepStrictEqual(patches, [{ url: "/providers/ldap/1/", body: { search_mode: "cached" } }]);

  // A new user can't enroll from the moment Authentik has them until the reload is done.
  const readyUpdate = () => sql.filter((q) => /ldap_ready_at = CASE/.test(q.text)).pop().params;
  sql = [];
  await run({ ...createUser, entity_id: "e1" });
  assert.ok(sql.some((q) => /authentik_pk = \$2[\s\S]*ldap_ready_at = now\(\) \+/.test(q.text)));
  assert.deepStrictEqual(readyUpdate(), [["UserA"], true, 15000]);
  const tokens = require("../services/authentikTokens.service");
  const login = () => tokens.getOrCreateEnrollmentAppPassword({ username: "UserA", userId: "7" });
  ldapPending = true;
  await assert.rejects(login, /still syncing to TAK Server/);
  ldapPending = false;
  await tokens.assertLdapReady("UserA");
  // They are refreshed too, in case they signed in with their password before that.
  await takRefresh.flushDue(later(16000));
  assert.deepStrictEqual(posts.pop(), ["UserA"]);

  // The TAK Server refresh (#344) waits for the reload to finish.
  takRefresh.queueRefresh(["UserA"]);
  await takRefresh.flushDue(later(12000));
  assert.strictEqual(posts.length, 0);
  await takRefresh.flushDue(later(16000));
  assert.strictEqual(posts.length, 1);

  // During a long import: no second reload until the first is done, and only covered users refresh.
  posts.length = 0;
  await run({ kind: "delete_user" });
  takRefresh.queueRefresh(["Late"]);
  reload.queueReload();
  await reload.flushDue(later(14000));
  assert.strictEqual(patches.length, 1);
  await new Promise((r) => setTimeout(r, 5));
  reload.queueReload();
  await reload.flushDue(later(16000));
  assert.strictEqual(patches.length, 2);
  await takRefresh.flushDue(later(14000));
  assert.strictEqual(posts.length, 0, "second reload not finished");
  await takRefresh.flushDue(later(16000));
  assert.deepStrictEqual(posts, [["Late"]]);

  // Users covered by the previous reload don't wait for the one in progress.
  posts.length = 0;
  takRefresh.queueRefresh(["Early"]);
  await new Promise((r) => setTimeout(r, 5));
  reload.queueReload();
  await reload.flushDue(later(16000));
  takRefresh.queueRefresh(["New"]);
  await takRefresh.flushDue(later(12000));
  assert.deepStrictEqual(posts, [["Early"]]);
  await takRefresh.flushDue(later(16000));
  assert.deepStrictEqual(posts, [["Early"], ["New"]]);

  // A bigger directory gets a longer wait: 10s to download means 40s.
  reload.setDirectoryLoadMs(10000);
  await run({ kind: "delete_user" });
  takRefresh.queueRefresh(["UserA"]);
  await takRefresh.flushDue(later(39000));
  assert.strictEqual(posts.length, 2);
  await takRefresh.flushDue(later(41000));
  assert.strictEqual(posts.length, 3);
  reload.setDirectoryLoadMs(100);

  // Disables and renames count; changes TAK Server doesn't read from LDAP don't.
  assert.strictEqual(await run({ kind: "patch_user", payload: { patch: { is_active: false } } }), 1);
  assert.strictEqual(await run({ kind: "patch_group", payload: { refreshMembers: true } }), 1);
  assert.strictEqual(await run({ kind: "patch_user", payload: { patch: { attributes: {} } } }), 0);
  assert.strictEqual(await run({ kind: "patch_group", payload: { patch: { name: "x" } } }), 0);
  assert.strictEqual(await run({ kind: "set_password", payload: { password: "x" } }), 0);

  // A failed reload never fails the change.
  reloadFails = true;
  assert.strictEqual(await run(createUser), 0);
  assert.deepStrictEqual(deleted, [1]);
  assert.strictEqual(readyUpdate()[1], false, "enrollment is not held when the reload failed");
  reloadFails = false;

  // Only providers in cached mode are re-saved.
  providers = [{ pk: 1, search_mode: "direct" }, { pk: 2, search_mode: "cached" }];
  await run(createUser);
  assert.deepStrictEqual(patches.map((p) => p.url), ["/providers/ldap/2/"]);

  console.log("ldapCacheReload.test.js: ok");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
