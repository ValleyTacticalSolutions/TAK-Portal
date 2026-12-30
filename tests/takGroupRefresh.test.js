"use strict";

// #344: once Authentik has a group change, TAK Server is asked to refresh the affected users.
const assert = require("assert");

const db = require("../services/db");
const api = require("../services/authentik");
const outbox = require("../services/authentikOutbox.service");
const repo = require("../services/directoryRepo.service");
const tak = require("../services/tak.service");
const groupsSvc = require("../services/groups.service");

const posts = [];
let configured = true;
let bypassed = false;
let takFails = false;
let authentikFails = false;
let rows = [];
let deletedRows = [];
let members = ["1", "2"];

console.warn = () => {};
db.query = async () => ({ rows: [] });
const authentikCall = async () => {
  if (authentikFails) throw new Error("Authentik down");
  return { data: {} };
};
api.get = async () => ({ data: { results: [] } }); // no cached LDAP provider to reload
api.patch = authentikCall;
api.post = authentikCall;
api.delete = authentikCall;
outbox.claimBatch = async () => rows;
outbox.deleteRow = async (id) => deletedRows.push(id);
outbox.markAttempt = async () => {};
repo.getGroupsByPks = async (pks) => pks.map((pk) => ({ authentik_pk: pk, pk }));
repo.getGroupMemberPks = async () => members;
repo.getUsersByIds = async (ids) => ids.map((id) => ({ username: `User${id}` }));
repo.deleteLocalGroup = async () => {
  members = [];
};
tak.isTakConfigured = () => configured;
tak.isTakBypassed = () => bypassed;
tak.buildTakAxios = () => ({
  post: async (url, body) => {
    posts.push({ url, body });
    if (takFails) throw new Error("TAK down");
  },
});

const { drainOutbox } = require("../services/directorySync.service");
const refresh = require("../services/takGroupRefresh.service");
const ldapReload = require("../services/ldapCacheReload.service");
const later = () => Date.now() + 60000;

async function run(...list) {
  posts.length = 0;
  deletedRows = [];
  rows = list.map((r, i) => ({ id: i + 1, authentik_pk: "9", entity_id: "e1", ...r }));
  await drainOutbox();
  await ldapReload.flushDue(later());
  await refresh.flushDue(later());
  return posts.flatMap((p) => p.body);
}

(async () => {
  const setGroups = { kind: "set_groups", username: "UserA", payload: { groupPks: ["5"] } };

  assert.deepStrictEqual(await run(setGroups), ["UserA"]);
  assert.strictEqual(posts[0].url, "/api/groups/update");

  // Bulk change: one request, each user once.
  assert.deepStrictEqual(
    await run(
      setGroups,
      { kind: "add_members", payload: { userPks: ["1", "2"] } },
      { kind: "remove_members", payload: { userPks: ["2", "3"] } }
    ),
    ["UserA", "User1", "User2", "User3"]
  );
  assert.strictEqual(posts.length, 1);

  // Renames refresh members; a description-only edit or profile edit does not.
  const patch = { name: "tak_X" };
  assert.deepStrictEqual(
    await run({ kind: "patch_group", payload: { patch, refreshMembers: true } }),
    ["User1", "User2"]
  );
  assert.deepStrictEqual(await run({ kind: "patch_group", payload: { patch } }), []);
  assert.deepStrictEqual(await run({ kind: "patch_user", username: "UserA", payload: {} }), []);

  // Members are read before the delete removes them.
  assert.deepStrictEqual(await run({ kind: "delete_group", payload: {} }), ["User1", "User2"]);

  // Not sent until Authentik accepted the change, or when TAK is off.
  authentikFails = true;
  assert.deepStrictEqual(await run(setGroups), []);
  authentikFails = false;
  bypassed = true;
  assert.deepStrictEqual(await run(setGroups), []);
  bypassed = false;
  configured = false;
  assert.deepStrictEqual(await run(setGroups), []);
  configured = true;

  // Failures of the refresh or the user lookup never fail the group change.
  takFails = true;
  await run(setGroups);
  assert.deepStrictEqual(deletedRows, [1]);
  takFails = false;
  repo.getUsersByIds = async () => {
    throw new Error("db down");
  };
  await run({ kind: "add_members", payload: { userPks: ["1"] } });
  assert.deepStrictEqual(deletedRows, [1]);

  // Waits for a quiet moment, then splits large changes into batches.
  posts.length = 0;
  refresh.queueRefresh(Array.from({ length: 120 }, (_, i) => `u${i}`));
  await refresh.flushDue();
  assert.strictEqual(posts.length, 0);
  await refresh.flushDue(later());
  assert.deepStrictEqual(posts.map((p) => p.body.length), [50, 50, 20]);

  // The group editor flags only edits that change the name TAK Server sees.
  const queued = [];
  db.withTransaction = async (fn) => fn({});
  outbox.enqueue = async (row) => queued.push(row.payload.refreshMembers);
  outbox.waitForOutbox = async () => ({ done: true });
  repo.updateLocalGroup = async () => {};
  repo.getGroupById = async () => ({
    id: "g1",
    authentik_pk: "g1",
    name: "tak_Old",
    attributes: { CN: "Old" },
  });
  await groupsSvc.patchGroupNameAndCn("g1", "tak_New", { skipActionLock: true });
  await groupsSvc.patchGroupNameAndCn("g1", "tak_Old", { skipActionLock: true });
  assert.strictEqual(queued[0], true);
  assert.strictEqual(queued[1], false);

  console.log("takGroupRefresh.test.js: ok");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
