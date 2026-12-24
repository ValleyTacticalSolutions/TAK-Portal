"use strict";

// PUT /api/access-control/overrides/:username is gated only by page.access_control, which an
// agency admin can be given by override. It must refuse changing your own overrides, and a
// non-global admin may only change users in their own agencies (ops #249).

const assert = require("assert");
const usersSvc = require("../services/users.service");
const permsSvc = require("../services/permissions.service");
const auditSvc = require("../services/auditLog.service");
const accessSvc = require("../services/access.service");

const saved = [];
const users = {
  alice: { pk: 1, username: "alice", attributes: { agency_abbreviation: "aaa" } },
  bob: { pk: 2, username: "bob", attributes: { agency_abbreviation: "aaa" } },
  carl: { pk: 3, username: "carl", attributes: { agency_abbreviation: "zzz" } },
};
usersSvc.getUserById = async (id) => users[String(id).toLowerCase()] || null;
permsSvc.saveOverridesForUser = (u, o) => saved.push([u, o]);
permsSvc.getOverridesForUser = () => ({ deny: [], allow: [] });
auditSvc.logEvent = () => {};
accessSvc.isUserInAllowedAgencies = (actor, t) =>
  !!actor.isGlobalAdmin || (actor.allowed || []).includes(t.attributes.agency_abbreviation);

const router = require("../routes/accessControl.routes");
const layer = router.stack.find(
  (l) => l.route && l.route.path === "/overrides/:username" && l.route.methods.put
);
assert.ok(layer, "PUT /overrides/:username exists");
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

async function call(actor, username) {
  const res = {
    code: 200,
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  await handler(
    {
      params: { username },
      body: { allow: ["page.settings"], deny: [] },
      authentikUser: actor,
      method: "PUT",
      originalUrl: "/x",
      ip: "1",
    },
    res
  );
  return res.code;
}

(async () => {
  const agencyAdmin = { username: "alice", isAgencyAdmin: true, allowed: ["aaa"] };
  const globalAdmin = { username: "gadmin", isGlobalAdmin: true };

  assert.strictEqual(await call(agencyAdmin, "alice"), 403, "agency admin can't grant self");
  assert.strictEqual(await call(agencyAdmin, "ALICE"), 403, "self check ignores case");
  assert.strictEqual(await call(globalAdmin, "gadmin"), 403, "global admin can't change self");
  assert.strictEqual(await call(agencyAdmin, "carl"), 403, "agency admin can't change other agency");
  assert.strictEqual(await call(agencyAdmin, "nobody"), 404, "unknown user refused for agency admin");
  assert.strictEqual(await call(null, "bob"), 403, "no actor refused");
  assert.strictEqual(saved.length, 0, "nothing saved by refused requests");

  assert.strictEqual(await call(agencyAdmin, "bob"), 200, "agency admin can change own agency user");
  assert.strictEqual(await call(globalAdmin, "carl"), 200, "global admin can change anyone");
  assert.deepStrictEqual(
    saved.map((s) => s[0]),
    ["bob", "carl"]
  );
  console.log("accessControlOverridesAuth ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
