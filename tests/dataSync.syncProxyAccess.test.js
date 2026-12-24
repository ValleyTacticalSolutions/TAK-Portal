// /sync/search, /sync/content and /sync/upload must apply the agency group checks (ops #251).
const assert = require("assert");
const access = require("../services/dataSyncAccess.service");
const dataPackagesSvc = require("../services/dataPackages.service");
const dataSyncSvc = require("../services/dataSync.service");
const accessSvc = require("../services/access.service");
const groupsSvc = require("../services/groups.service");
const agenciesSvc = require("../services/agencies.service");

const admin = { agency: true };
const global = { global: true };
accessSvc.getAgencyAccess = (u) =>
  u.global ? { isGlobalAdmin: true } : { isGlobalAdmin: false, allowedAgencySuffixes: ["HCSO"] };
accessSvc.normalizeSuffix = (s) => String(s || "").toUpperCase();
accessSvc.filterAgencySpecificGroupsForDashboard = (gs) => gs;
groupsSvc.getGroupsForAuthUser = async () => [{ name: "HCSO Main" }];
agenciesSvc.load = () => [{ suffix: "HCSO", name: "HCSO", groupPrefix: "HCSO" }];
dataPackagesSvc.listDataPackages = async () => ({
  items: [{ hash: "AAA", groups: "HCSO Main", keywords: ["archived_mission"], tool: "data_sync" }],
});
dataSyncSvc.getMission = async (n) => ({
  data: { name: n, groups: ["HCSO Main"], contents: [{ hash: "BBB" }] },
});

const rejects = async (p) => {
  try {
    await p;
  } catch (e) {
    assert.strictEqual(e.code, "FORBIDDEN");
    return;
  }
  assert.fail("expected FORBIDDEN");
};

(async () => {
  const payload = { data: [{ hash: "AAA", groups: "HCSO Main" }, { hash: "X", groups: "Other Main" }] };
  assert.strictEqual((await access.filterSyncSearchPayloadForUser(global, payload)).data.length, 2);
  const f = await access.filterSyncSearchPayloadForUser(admin, payload);
  assert.deepStrictEqual(f.data.map((r) => r.hash), ["AAA"]);
  assert.deepStrictEqual((await access.filterSyncSearchPayloadForUser(admin, { weird: 1 })).data, []);

  await access.assertSyncContentAllowed(global, "ZZZ");
  await access.assertSyncContentAllowed(admin, "aaa");
  await access.assertSyncContentAllowed(admin, "BBB", "M1");
  await rejects(access.assertSyncContentAllowed(admin, "ZZZ"));
  await rejects(access.assertSyncContentAllowed(admin, "ZZZ", "M1"));

  await access.assertSyncUploadAllowed(global, {});
  await access.assertSyncUploadAllowed(admin, { groups: "HCSO Main" });
  await rejects(access.assertSyncUploadAllowed(admin, {}));
  await rejects(access.assertSyncUploadAllowed(admin, { groups: "HCSO Main,Other Main" }));
  console.log("dataSync.syncProxyAccess.test.js passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
