"use strict";

// A user must always stay in at least one (non-admin) group.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const repo = require("../services/directoryRepo.service");
const db = require("../services/db");
const outbox = require("../services/authentikOutbox.service");
const users = require("../services/users.service");
const groupsSvc = require("../services/groups.service");

const GROUPS = [
  { id: "l-a", pk: "a", authentik_pk: "a", name: "tak_Alpha" },
  { id: "l-b", pk: "b", authentik_pk: "b", name: "tak_Bravo" },
  { id: "l-adm", pk: "adm", authentik_pk: "adm", name: "authentik-ABC-AgencyAdmin" },
];
const find = (id) => GROUPS.find((g) => g.pk === String(id) || g.id === String(id)) || null;
const mkUser = (pk, groups) => ({ pk, id: `l-${pk}`, username: `user${pk}`, attributes: {}, groups });
let USERS;
let writes;

repo.getGroupsByPks = async (ids) => GROUPS.filter((g) => ids.some((id) => find(id) === g));
repo.getGroupById = async (id) => find(id);
repo.getUserById = async (id) => USERS.find((u) => u.pk === String(id)) || null;
repo.getUsersByIds = async (ids) => USERS.filter((u) => ids.includes(u.pk));
repo.getGroupMemberPks = async (id) =>
  USERS.filter((u) => u.groups.includes(find(id).pk)).map((u) => u.pk);
repo.setUserMemberships = async (_id, ids) => writes.push(["set", ids]);
repo.removeLocalMembers = async (_g, ids) => {
  writes.push(["remove", ids]);
  return USERS.filter((u) => ids.includes(u.pk)).map((u) => ({ ...u, authentik_pk: u.pk }));
};
db.withTransaction = async (fn) => fn({ query: async () => ({ rows: [] }) });
db.query = async () => ({ rows: [] });
outbox.enqueue = async () => 1;
outbox.waitForOutbox = async () => ({});

function reset() {
  writes = [];
  USERS = [mkUser("1", ["a"]), mkUser("2", ["a", "b"]), mkUser("3", ["a", "adm"]), mkUser("4", ["adm"])];
}

(async () => {
  const opts = { ignoreLocks: true };

  reset();
  await assert.rejects(users.setUserGroups("1", [], opts), /at least one group/);
  await assert.rejects(users.setUserGroups("3", ["adm"], opts), /at least one group/, "admin group alone is not enough");
  await assert.rejects(users.removeUserGroups("1", ["a"], opts), /at least one group/);
  assert.deepStrictEqual(writes, []);

  await users.setUserGroups("1", ["b"], opts);
  await users.removeUserGroups("4", ["adm"], opts);
  assert.deepStrictEqual(writes, [["set", ["b"]], ["set", []]], "swap and admin demotion still work");

  // Mass unassign keeps users whose only group it is, and says how many.
  reset();
  const authUser = { username: "admin", isGlobalAdmin: true, groups: [] };
  const accessSvc = require("../services/access.service");
  accessSvc.getAgencyAccess = () => ({ isGlobalAdmin: true, allowedAgencySuffixes: [] });
  let out = await groupsSvc.massUnassignUsersFromGroup({ groupId: "a", userIds: ["1", "2", "3"], authUser });
  assert.deepStrictEqual(writes, [["remove", ["2"]]]);
  assert.strictEqual(out.updated, 1);
  assert.strictEqual(out.skippedLastGroup, 2);

  // Template sync removes before it adds, so the plain call is not guarded.
  reset();
  out = await groupsSvc.applyBulkGroupMembership("a", "remove", ["1"]);
  assert.strictEqual(out.changed, 1);

  // Removing an admin role is never blocked.
  reset();
  out = await groupsSvc.applyBulkGroupMembership("adm", "remove", ["4"], { keepLastGroup: true });
  assert.strictEqual(out.changed, 1);

  for (const f of ["groups.ejs", "mutual-aid.ejs"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", "views", f), "utf8");
    assert.match(src, /out\.skippedLastGroup/, `${f}: Remove explains the refusal`);
    assert.match(src, /result\.skippedLastGroup/, `${f}: mass unassign reports kept users`);
  }

  console.log("lastGroupGuard tests passed");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
