const assert = require("assert");
const dataSyncSvc = require("../services/dataSync.service");
const groupsSvc = require("../services/groups.service");
const { buildAccessDebug } = require("../services/dataSyncAccess.service");

(async () => {
  const origMissions = dataSyncSvc.listMissions;
  const origGroups = dataSyncSvc.listGroupsAll;
  const origAuth = groupsSvc.getGroupsForAuthUser;
  dataSyncSvc.listMissions = async () => ({
    data: [{ name: "OtherAgencyOps", groups: ["ZZZ Secret Main"] }],
  });
  dataSyncSvc.listGroupsAll = async () => ({ data: [{ name: "ZZZ Secret Main" }] });
  groupsSvc.getGroupsForAuthUser = async () => [];
  try {
    const nonAdmin = await buildAccessDebug({ username: "u", groups: [] });
    const text = JSON.stringify(nonAdmin);
    assert.ok(!text.includes("OtherAgencyOps"), "other agency mission name must not leak");
    assert.ok(!text.includes("ZZZ Secret Main"), "other agency group names must not leak");
    assert.strictEqual(nonAdmin.missions.preview.length, 0);
    assert.deepStrictEqual(nonAdmin.takGroups.sample, []);

    const admin = await buildAccessDebug({ username: "a", isGlobalAdmin: true, groups: [] });
    assert.strictEqual(admin.missions.preview.length, 1, "global admin still sees all missions");
    assert.deepStrictEqual(admin.takGroups.sample, ["ZZZ Secret Main"]);
  } finally {
    dataSyncSvc.listMissions = origMissions;
    dataSyncSvc.listGroupsAll = origGroups;
    groupsSvc.getGroupsForAuthUser = origAuth;
  }
  console.log("dataSyncAccessDebug.test.js: ok");
})().catch((e) => { console.error(e); process.exit(1); });
