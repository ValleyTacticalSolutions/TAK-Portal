"use strict";

// #266: update()/remove() loaded the list, awaited slow identity-provider
// calls, then saved the stale list, erasing deployments created meanwhile.

const assert = require("assert");
const store = require("../services/mutualAid.store");
const usersSvc = require("../services/users.service");
const svc = require("../services/mutualAid.service");

const base = (id, extra = {}) => ({
  id, type: "INCIDENT", title: `T${id}`, groupId: `g${id}`, groupName: `G${id}`,
  groupMode: "existing", username: `u${id}`, userId: "", createdAt: "2026-12-26T00:00:00.000Z",
  ...extra,
});

async function main() {
  let db = [];
  store.load = () => db;
  store.save = (items) => { db = JSON.parse(JSON.stringify(items)); };
  usersSvc.getUserById = async () => null;

  // update(): a sub-deployment sync awaits, and another deployment appears meanwhile.
  db = [base("1", { type: "EVENT", groupId: "g" }), base("2", { type: "SUB-EVENT", groupId: "g", userId: "x" })];
  usersSvc.getUserById = async () => { db = [...db, base("new")]; return null; };
  await svc.update({ id: "1", type: "INCIDENT", title: "Renamed" });
  assert.deepStrictEqual(db.map((x) => x.id).sort(), ["1", "2", "new"], "update kept the concurrent deployment");
  assert.strictEqual(db.find((x) => x.id === "1").title, "Renamed");
  assert.strictEqual(db.find((x) => x.id === "2").type, "SUB-INCIDENT");

  // remove(): deleteUser awaits, and another deployment appears meanwhile.
  db = [base("1", { userId: "u1id" }), base("2", { groupId: "other" })];
  usersSvc.deleteUser = async () => { db = [...db, base("new")]; };
  await svc.remove({ id: "1" });
  assert.deepStrictEqual(db.map((x) => x.id).sort(), ["2", "new"], "remove kept the concurrent deployment");

  console.log("mutualAid.concurrentSave: ok");
}
main().catch((e) => { console.error(e); process.exit(1); });
