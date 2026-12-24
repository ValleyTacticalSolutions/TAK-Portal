/** #252: bulk add/remove template group crashed with "sfx is not defined" and saved nothing. */
"use strict";
const assert = require("assert");
const store = require("../services/templates.service");
const usersSvc = require("../services/users.service");
const accessSvc = require("../services/access.service");
const router = require("../routes/templates.routes");

(async () => {
  const saved = [];
  const synced = [];
  store.load = () => [{ name: "Responder", agencySuffix: " HOG ", groups: ["A"] }];
  store.save = (t) => saved.push(t);
  accessSvc.isSuffixAllowed = () => true;
  usersSvc.syncUsersForBulkTemplateGroupDelta = async (o) => {
    synced.push(o);
    return {};
  };
  const authUser = { isGlobalAdmin: true };
  await router.runBulkTemplateGroupUpdate({
    action: "add",
    groupName: "B",
    templateIndices: [0],
    authUser,
  });
  assert.strictEqual(saved.length, 1, "templates saved");
  assert.deepStrictEqual(saved[0][0].groups, ["A", "B"]);
  assert.deepStrictEqual(synced[0].templates, [{ agencySuffix: "hog", name: "Responder" }]);
  console.log("ok");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
