"use strict";

const assert = require("assert");
const router = require("../routes/users.routes");
const usersSvc = require("../services/users.service");
const groupsSvc = require("../services/groups.service");
const accessSvc = require("../services/access.service");
const authzRoles = require("../services/authzRoles.service");
const auditSvc = require("../services/auditLog.service");

const DIRECTORY = {
  "smith-afd": { pk: 1, username: "smith-afd", agency: "afd", groups: [] },
  "jones-bpd": { pk: 2, username: "jones-bpd", agency: "bpd", groups: [] },
  "chief-afd": { pk: 3, username: "chief-afd", agency: "afd", groups: ["g-global"] },
};

const resets = [];
usersSvc.getUserById = async (id) => DIRECTORY[String(id)] || null;
usersSvc.resetPassword = async (id, password) => {
  resets.push({ id: String(id), password });
};
groupsSvc.getGroupById = async (gid) => ({ name: gid === "g-global" ? "tak_global_admins" : gid });
accessSvc.getAgencyAccess = (authUser) => ({
  isGlobalAdmin: !!authUser?.isGlobalAdmin,
  isAgencyAdmin: !authUser?.isGlobalAdmin && (authUser?.agencies || []).length > 0,
  allowedAgencySuffixes: authUser?.isGlobalAdmin ? null : authUser?.agencies || [],
});
accessSvc.isUserInAllowedAgencies = (authUser, target) =>
  !!authUser?.isGlobalAdmin || (authUser?.agencies || []).includes(target.agency);
authzRoles.computePortalRolesFromGroupNames = (names) => ({
  isGlobalAdmin: (names || []).includes("tak_global_admins"),
});
auditSvc.logEvent = () => {};

function getRouteHandler(method, routePath) {
  const layer = (router.stack || []).find(
    (l) => l.route && l.route.path === routePath && l.route.methods && l.route.methods[method]
  );
  assert.ok(layer, `missing ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack[0].handle;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function reset(authentikUser, userId) {
  const handler = getRouteHandler("post", "/:userId/reset-password");
  const res = response();
  await handler(
    { authentikUser, params: { userId }, body: { password: "N3w-Passw0rd!" }, method: "POST", path: "/" },
    res
  );
  return res;
}

(async () => {
  const afdAdmin = { username: "admin-afd", agencies: ["afd"] };
  const globalAdmin = { username: "root", isGlobalAdmin: true };

  let res = await reset(afdAdmin, "smith-afd");
  assert.strictEqual(res.statusCode, 200, "agency admin can reset a user in their agency");
  assert.deepStrictEqual(resets.map((r) => r.id), ["smith-afd"]);

  res = await reset(afdAdmin, "jones-bpd");
  assert.strictEqual(res.statusCode, 403, "agency admin cannot reset a user in another agency");

  res = await reset(afdAdmin, "chief-afd");
  assert.strictEqual(res.statusCode, 403, "agency admin cannot reset a global admin in their agency");

  res = await reset(afdAdmin, "nobody");
  assert.strictEqual(res.statusCode, 404);

  res = await reset({ username: "member", agencies: [] }, "smith-afd");
  assert.strictEqual(res.statusCode, 403, "caller with no agency scope is refused");

  assert.deepStrictEqual(resets.map((r) => r.id), ["smith-afd"], "refused requests never reach resetPassword");

  res = await reset(globalAdmin, "jones-bpd");
  assert.strictEqual(res.statusCode, 200);
  res = await reset(globalAdmin, "chief-afd");
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(resets.map((r) => r.id), ["smith-afd", "jones-bpd", "chief-afd"]);

  console.log("usersResetPasswordScope.test.js OK");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
