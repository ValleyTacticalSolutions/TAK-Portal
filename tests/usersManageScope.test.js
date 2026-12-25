"use strict";

// Scoped (agency) admins may only act on users in their agencies, never on a Global Admin or an
// admin of agencies outside theirs, and may never add or remove admin-role groups by any route.

const assert = require("assert");
const usersRouter = require("../routes/users.routes");
const groupsRouter = require("../routes/groups.routes");
const templatesRouter = require("../routes/templates.routes");
const requestsRouter = require("../routes/userRequests.routes");
const usersSvc = require("../services/users.service");
const groupsSvc = require("../services/groups.service");
const accessSvc = require("../services/access.service");
const authzRoles = require("../services/authzRoles.service");
const directoryRepo = require("../services/directoryRepo.service");
const auditSvc = require("../services/auditLog.service");
const templatesStore = require("../services/templates.service");
const agenciesSvc = require("../services/agencies.service");
const userRequestsSvc = require("../services/userRequests.service");

// ---------- fake directory ----------
const GROUPS = {
  "g-global": { pk: "g-global", name: "tak_global_admins" },
  "g-afd-admin": { pk: "g-afd-admin", name: "authentik-AFD-AgencyAdmin" },
  "g-bpd-admin": { pk: "g-bpd-admin", name: "authentik-BPD-AgencyAdmin" },
  "g-afd-ops": { pk: "g-afd-ops", name: "AFD Ops" },
  "g-afd-ems": { pk: "g-afd-ems", name: "AFD EMS" },
  "g-bpd-ops": { pk: "g-bpd-ops", name: "BPD Ops" },
  "g-hidden": { pk: "g-hidden", name: "authentik-internal" },
};
const USERS = {
  "smith-afd": { pk: "smith-afd", username: "smith-afd", agency: "afd", groups: ["g-afd-ops", "g-hidden"] },
  "jones-bpd": { pk: "jones-bpd", username: "jones-bpd", agency: "bpd", groups: [] },
  "chief-afd": { pk: "chief-afd", username: "chief-afd", agency: "afd", groups: ["g-global"] },
  "multi-afd": { pk: "multi-afd", username: "multi-afd", agency: "afd", groups: ["g-afd-admin", "g-bpd-admin"] },
  "peer-afd": { pk: "peer-afd", username: "peer-afd", agency: "afd", groups: ["g-afd-admin"] },
};

const calls = [];
const record = (name) => async (id, ...rest) => {
  calls.push(`${name}:${id}`);
  return name.endsWith("Groups") ? rest[0] : true;
};

usersSvc.getUserById = async (id) => USERS[String(id)] || null;
for (const fn of [
  "resetPassword", "updateEmail", "updateName", "updateUserAttributes",
  "updateRadioCallsign", "updatePhone", "setUserGroups", "addUserGroups",
  "removeUserGroups", "toggleUserActive", "deleteUser",
]) {
  usersSvc[fn] = record(fn);
}
usersSvc.resendOnboardingEmail = async (id) => {
  calls.push(`resendOnboardingEmail:${id}`);
  return USERS[id];
};
usersSvc.isUserPhoneNumberFieldEnabled = () => true;
usersSvc.createUser = async (payload, opts) => {
  calls.push(`createUser:${JSON.stringify(opts.allowedAgencySuffixesForAssign ?? null)}`);
  return { user: { pk: "new" }, groups: [] };
};

groupsSvc.getGroupById = async (gid) => {
  const g = GROUPS[String(gid)];
  if (!g) throw new Error("Group not found");
  return g;
};
groupsSvc.getGroupsByPrefix = async (prefix) =>
  Object.values(GROUPS).filter((g) => g.name.startsWith(`${prefix} `));
groupsSvc.massAssignUsersToGroup = async ({ groupId }) => {
  calls.push(`massAssign:${groupId}`);
  return { matched: 0, updated: 0 };
};
groupsSvc.massUnassignUsersFromGroup = async ({ groupId }) => {
  calls.push(`massUnassign:${groupId}`);
  return { matched: 0, updated: 0 };
};
groupsSvc.getDeleteImpact = async (gid) => {
  calls.push(`impact:${gid}`);
  return { groupName: gid, usersAffected: 1, templates: [] };
};
groupsSvc.deleteGroupWithCleanup = async (gid) => {
  calls.push(`deleteGroup:${gid}`);
  return { success: true };
};
directoryRepo.getGroupsByPks = async (ids) =>
  ids.map((id) => GROUPS[String(id)]).filter(Boolean);

accessSvc.getAgencyAccess = (u) => ({
  isGlobalAdmin: !!u?.isGlobalAdmin,
  isAgencyAdmin: !u?.isGlobalAdmin && (u?.agencies || []).length > 0,
  allowedAgencySuffixes: u?.isGlobalAdmin ? null : u?.agencies || [],
});
accessSvc.isUserInAllowedAgencies = (u, target) =>
  !!u?.isGlobalAdmin || (u?.agencies || []).includes(target.agency);
accessSvc.isSuffixAllowed = (u, sfx) => !!u?.isGlobalAdmin || (u?.agencies || []).includes(sfx);
// Deliberately loose: "authentik-AFD-AgencyAdmin" counts as modifiable for AFD, so only the
// admin-role rule can refuse it.
accessSvc.canUserModifyGroup = (u, g) =>
  !!u?.isGlobalAdmin ||
  (u?.agencies || []).some((a) => String(g?.name || "").toUpperCase().includes(a.toUpperCase()));
authzRoles.computePortalRolesFromGroupNames = (names) => {
  const list = (names || []).map((n) => String(n).toLowerCase());
  const suffixes = list
    .map((n) => (n.match(/^authentik-(\w+)-agencyadmin$/) || [])[1])
    .filter(Boolean);
  return {
    isGlobalAdmin: list.includes("tak_global_admins"),
    isAgencyAdmin: suffixes.length > 0,
    allowedAgencySuffixes: suffixes,
  };
};
auditSvc.logEvent = () => {};

let templates = [];
templatesStore.load = () => templates;
templatesStore.save = (t) => { templates = t; };
agenciesSvc.syncAutoApproveForAgencySuffix = () => {};
agenciesSvc.assertAgencyActiveBySuffix = () => {};
agenciesSvc.load = () => [{ suffix: "afd", groupPrefix: "AFD", name: "AFD" }];

// ---------- harness ----------
function handler(router, method, routePath) {
  const layer = (router.stack || []).find(
    (l) => l.route && l.route.path === routePath && l.route.methods && l.route.methods[method]
  );
  assert.ok(layer, `missing ${method.toUpperCase()} ${routePath}`);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

async function call(router, method, routePath, { user, params = {}, body = {} }) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler(router, method, routePath)(
    { authentikUser: user, params, body, method: method.toUpperCase(), path: "/", originalUrl: "/", ip: "127.0.0.1" },
    res
  );
  return res;
}

const PER_USER_ROUTES = [
  ["post", "/:userId/reset-password", { password: "N3w-Passw0rd!" }],
  ["post", "/:userId/resend-onboarding", {}],
  ["put", "/:userId/email", { email: "user@example.com" }],
  ["put", "/:userId/name", { name: "Doe, Jane" }],
  ["put", "/:userId/role", { role: "Team Member" }],
  ["put", "/:userId/radio-callsign", { radioCallsign: "E1" }],
  ["put", "/:userId/phone", { phone: "5550100" }],
  ["put", "/:userId/active", { is_active: false }],
  ["delete", "/:userId", {}],
  ["put", "/:userId/groups", { groupIds: [] }],
  ["post", "/:userId/groups", { groupIds: [] }],
  ["post", "/:userId/groups/add", { groupIds: [] }],
  ["post", "/:userId/groups/remove", { groupIds: [] }],
];

(async () => {
  const afdAdmin = { username: "admin-afd", agencies: ["afd"] };
  const globalAdmin = { username: "root", isGlobalAdmin: true };

  // 1. Every per-user mutation route refuses out-of-scope targets and never reaches the service.
  for (const [method, routePath, body] of PER_USER_ROUTES) {
    const label = `${method.toUpperCase()} ${routePath}`;
    for (const [userId, status] of [
      ["jones-bpd", 403], // other agency
      ["chief-afd", 403], // Global Admin in my agency
      ["multi-afd", 403], // admin of an agency outside mine
      ["nobody", 404],
    ]) {
      calls.length = 0;
      const res = await call(usersRouter, method, routePath, { user: afdAdmin, params: { userId }, body });
      assert.strictEqual(res.statusCode, status, `${label} on ${userId} should be ${status}, got ${res.statusCode}`);
      assert.deepStrictEqual(calls, [], `${label} on ${userId} must not reach the service`);
    }
    calls.length = 0;
    const noUser = await call(usersRouter, method, routePath, { user: null, params: { userId: "smith-afd" }, body });
    assert.strictEqual(noUser.statusCode, 401, `${label} without a signed-in user`);

    // In scope: a plain user and a same-scope admin both work; a Global Admin can act on anyone.
    for (const [user, userId] of [[afdAdmin, "smith-afd"], [afdAdmin, "peer-afd"], [globalAdmin, "chief-afd"]]) {
      calls.length = 0;
      const res = await call(usersRouter, method, routePath, { user, params: { userId }, body: { ...body, groupIds: body.groupIds && (routePath.endsWith("/groups") ? USERS[userId].groups : []) } });
      assert.strictEqual(res.statusCode, 200, `${label} by ${user.username} on ${userId}: ${JSON.stringify(res.body)}`);
      assert.strictEqual(calls.length, 1, `${label} by ${user.username} on ${userId} reaches the service`);
    }
  }

  // 2. Group changes: only the groups that change are checked.
  const groupCase = async (method, routePath, userId, groupIds, extra = {}) => {
    calls.length = 0;
    return call(usersRouter, method, routePath, { user: afdAdmin, params: { userId }, body: { groupIds, ...extra } });
  };
  // Self-escalation: an agency admin cannot add themselves (or anyone) to an admin group.
  for (const [method, routePath, ids] of [
    ["post", "/:userId/groups/add", ["g-global"]],
    ["post", "/:userId/groups/add", ["g-afd-admin"]],
    ["put", "/:userId/groups", ["g-afd-ops", "g-hidden", "g-global"]],
    ["post", "/:userId/groups", ["g-afd-ops", "g-hidden", "g-afd-admin"]],
  ]) {
    const res = await groupCase(method, routePath, "smith-afd", ids);
    assert.strictEqual(res.statusCode, 403, `${method} ${routePath} ${ids} must refuse admin groups`);
    assert.deepStrictEqual(calls, []);
  }
  // Removing a same-scope admin's admin group is a role change: Permissions only.
  let res = await groupCase("post", "/:userId/groups/remove", "peer-afd", ["g-afd-admin"]);
  assert.strictEqual(res.statusCode, 403);
  // Another agency's channel.
  res = await groupCase("post", "/:userId/groups/add", "smith-afd", ["g-bpd-ops"]);
  assert.strictEqual(res.statusCode, 403);
  // Normal Edit User save: full list, hidden group kept as-is, one channel swapped.
  res = await groupCase("post", "/:userId/groups", "smith-afd", ["g-hidden", "g-afd-ems"]);
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(calls, ["setUserGroups:smith-afd"]);
  // An admin-group member keeps that group untouched while channels change.
  res = await groupCase("put", "/:userId/groups", "peer-afd", ["g-afd-admin", "g-afd-ops"]);
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  // Global Admin may change admin groups.
  calls.length = 0;
  res = await call(usersRouter, "post", "/:userId/groups/add", { user: globalAdmin, params: { userId: "smith-afd" }, body: { groupIds: ["g-global"] } });
  assert.strictEqual(res.statusCode, 200);

  // 3. Creating a user: manual groups are checked the same way.
  for (const ids of [["g-global"], ["g-afd-ops", "g-afd-admin"], ["g-bpd-ops"]]) {
    calls.length = 0;
    res = await call(usersRouter, "post", "/", {
      user: afdAdmin,
      body: { agencySuffix: "afd", templateIndex: "Manual Group Selection", manualGroupIds: ids },
    });
    assert.strictEqual(res.statusCode, 403, `create with ${ids}`);
    assert.deepStrictEqual(calls, []);
  }
  calls.length = 0;
  res = await call(usersRouter, "post", "/", {
    user: afdAdmin,
    body: { agencySuffix: "afd", templateIndex: "Manual Group Selection", manualGroupIds: ["g-afd-ops"] },
  });
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));

  // 4. Group-side member changes and delete.
  for (const [routePath, body, fnName] of [
    ["/mass-assign", { groupId: "g-global", userIds: ["admin-afd"] }, "massAssign"],
    ["/mass-unassign", { groupId: "g-afd-admin", userIds: ["peer-afd"] }, "massUnassign"],
    ["/mass-assign", { groupId: "g-bpd-ops", userIds: ["smith-afd"] }, "massAssign"],
  ]) {
    calls.length = 0;
    res = await call(groupsRouter, "post", routePath, { user: afdAdmin, body });
    assert.strictEqual(res.statusCode, 403, `${routePath} ${body.groupId}`);
    assert.deepStrictEqual(calls, []);
    res = await call(groupsRouter, "post", `${routePath}/start`, { user: afdAdmin, body });
    assert.strictEqual(res.statusCode, 403, `${routePath}/start ${body.groupId}`);
    calls.length = 0;
    res = await call(groupsRouter, "post", routePath, { user: globalAdmin, body });
    assert.deepStrictEqual(calls, [`${fnName}:${body.groupId}`]);
  }
  calls.length = 0;
  res = await call(groupsRouter, "post", "/mass-assign", { user: afdAdmin, body: { groupId: "g-afd-ops", userIds: ["smith-afd"] } });
  assert.deepStrictEqual(calls, ["massAssign:g-afd-ops"]);
  for (const gid of ["g-global", "g-bpd-ops"]) {
    calls.length = 0;
    res = await call(groupsRouter, "get", "/:groupId/impact", { user: afdAdmin, params: { groupId: gid } });
    assert.strictEqual(res.statusCode, 403, `impact ${gid}`);
    assert.deepStrictEqual(calls, []);
  }
  calls.length = 0;
  res = await call(groupsRouter, "get", "/:groupId/impact", { user: afdAdmin, params: { groupId: "g-afd-ops" } });
  assert.deepStrictEqual(calls, ["impact:g-afd-ops"]);
  for (const gid of ["g-global", "g-bpd-ops"]) {
    calls.length = 0;
    res = await call(groupsRouter, "delete", "/:groupId", { user: afdAdmin, params: { groupId: gid } });
    assert.strictEqual(res.statusCode, 403, `delete ${gid}`);
    assert.deepStrictEqual(calls, []);
  }

  // 5. Templates: no admin groups from scoped admins, no agency-less templates.
  templates = [
    { name: "Ops", agencySuffix: "afd", role: "Team Member", groups: ["AFD Ops"] },
    { name: "Shared", agencySuffix: "", role: "Team Member", groups: ["AFD Ops"] },
  ];
  res = await call(templatesRouter, "post", "/", { user: afdAdmin, body: { name: "X", agencySuffix: "afd", groups: ["tak_global_admins"] } });
  assert.strictEqual(res.statusCode, 403);
  res = await call(templatesRouter, "post", "/", { user: afdAdmin, body: { name: "Y", agencySuffix: "", groups: ["AFD Ops"] } });
  assert.strictEqual(res.statusCode, 403, "agency-less template is global-only");
  res = await call(templatesRouter, "put", "/:index", { user: afdAdmin, params: { index: "0" }, body: { name: "Ops", agencySuffix: "afd", groups: ["AFD Ops", "authentik-AFD-AgencyAdmin"] } });
  assert.strictEqual(res.statusCode, 403);
  res = await call(templatesRouter, "put", "/:index", { user: afdAdmin, params: { index: "1" }, body: { name: "Shared", agencySuffix: "afd", groups: ["AFD Ops"] } });
  assert.strictEqual(res.statusCode, 403, "cannot take over an agency-less template");
  res = await call(templatesRouter, "delete", "/:index", { user: afdAdmin, params: { index: "1" } });
  assert.strictEqual(res.statusCode, 403, "cannot delete an agency-less template");
  res = await call(templatesRouter, "post", "/bulk-group-update", { user: afdAdmin, body: { action: "add", groupName: "tak_global_admins", templateIndices: [0] } });
  assert.strictEqual(res.statusCode, 400);
  res = await call(templatesRouter, "post", "/bulk-group-update/start", { user: afdAdmin, body: { action: "add", groupName: "tak_global_admins", templateIndices: [0] } });
  assert.strictEqual(res.statusCode, 403);
  assert.deepStrictEqual(templates[0].groups, ["AFD Ops"], "refused edits leave the template unchanged");
  res = await call(templatesRouter, "post", "/", { user: afdAdmin, body: { name: "EMS", agencySuffix: "afd", groups: ["AFD EMS"] } });
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));

  // 6. Access-request review link: manual groups limited to what the link offers.
  userRequestsSvc.getReviewAccessForToken = () => ({
    request: { id: "r1", agencySuffix: "afd" },
    canChangeAgency: false,
    isGlobalAdmin: false,
    allowedAgencySuffixes: ["afd"],
    reviewLink: null,
  });
  userRequestsSvc.isAgencySuffixAllowedForReviewAccess = () => true;
  userRequestsSvc.deleteRequest = () => true;
  const token = "a".repeat(32);
  for (const ids of [["g-global"], ["g-afd-admin"], ["g-bpd-ops"]]) {
    calls.length = 0;
    res = await call(requestsRouter, "post", "/review/:token/approve", {
      user: null,
      params: { token },
      body: { templateIndex: "Manual Group Selection", manualGroupIds: ids },
    });
    assert.strictEqual(res.statusCode, 403, `review link with ${ids}`);
    assert.deepStrictEqual(calls, []);
  }
  calls.length = 0;
  res = await call(requestsRouter, "post", "/review/:token/approve", {
    user: null,
    params: { token },
    body: { templateIndex: "Manual Group Selection", manualGroupIds: ["g-afd-ops"], permissions: "agency_admin", managedAgencySuffixes: ["afd", "bpd"] },
  });
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(calls, ['createUser:["afd"]'], "review link scopes managed agencies to the link");

  // 3. Device-link routes (enrollment token, preference QR, email, data package) use the same scope rule.
  for (const [routePath, extra] of [["/enroll-qr", {}], ["/preference-qr", {}], ["/email-links", {}], ["/data-package", {}]]) {
    for (const userId of ["chief-afd", "multi-afd", "jones-bpd"]) {
      const res = await call(usersRouter, "post", routePath, {
        user: afdAdmin,
        body: { userId, username: userId, ...extra },
      });
      assert.notStrictEqual(res.statusCode, 200, `POST ${routePath} on ${userId} must not succeed`);
      if (routePath === "/enroll-qr" || routePath === "/email-links" || routePath === "/preference-qr") {
        assert.strictEqual(res.statusCode, 403, `POST ${routePath} on ${userId}: ${JSON.stringify(res.body)}`);
      }
      assert.ok(!res.body || !res.body.token, `POST ${routePath} on ${userId} leaks no token`);
    }
  }

  console.log("usersManageScope.test.js OK");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
