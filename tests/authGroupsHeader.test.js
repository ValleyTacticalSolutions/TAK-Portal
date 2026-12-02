"use strict";

// A group named `x|<admin group>` must not be read as the admin group. While any group name
// contains a header separator, portal auth takes the user's exact groups from the directory.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const directoryRepo = require("../services/directoryRepo.service");
const usersSvc = require("../services/users.service");
const svc = require("../services/authGroupsHeader.service");

(async () => {
  const orig = {
    has: directoryRepo.hasGroupNamesWithSeparators,
    local: usersSvc.getLocalUserForAuth,
    warn: console.warn,
  };
  let hasBad = false;
  let hasCalls = 0;
  let localUser = null;
  let lookups = 0;
  directoryRepo.hasGroupNamesWithSeparators = async () => {
    hasCalls += 1;
    if (hasBad instanceof Error) throw hasBad;
    return hasBad;
  };
  usersSvc.getLocalUserForAuth = async () => {
    lookups += 1;
    return localUser;
  };
  console.warn = () => {};
  try {
    const header = "x|authentik Admins";
    assert.deepStrictEqual(svc.splitGroupsHeader("a; b|c,d"), ["a", "b", "c", "d"]);

    // No bad names: header split as before, no per-user lookup.
    svc._resetForTests();
    let r = await svc.resolveRequestGroups({ username: "alice", uid: "1", header: "tak_users|authentik Admins" });
    assert.deepStrictEqual(r, { groups: ["tak_users", "authentik Admins"], source: "header" });
    assert.strictEqual(lookups, 0);
    await svc.resolveRequestGroups({ username: "alice", uid: "1", header: "tak_users" });
    assert.strictEqual(hasCalls, 1, "the directory flag is cached");

    // Bad name exists: the exact directory names win, so the fake admin group is gone.
    svc._resetForTests();
    hasBad = true;
    localUser = { pk: "5", groupDetails: [{ pk: "9", name: "x|authentik Admins" }] };
    r = await svc.resolveRequestGroups({ username: "mallory", uid: "5", header });
    assert.strictEqual(r.source, "directory");
    assert.deepStrictEqual(r.groups, ["x|authentik Admins"]);
    assert.ok(!r.groups.map((g) => g.toLowerCase()).includes("authentik admins"), "not read as the admin group");

    // A real admin still resolves to the admin group from the directory.
    svc._resetForTests();
    localUser = { pk: "6", groupDetails: [{ pk: "1", name: "authentik Admins" }] };
    r = await svc.resolveRequestGroups({ username: "admin", uid: "6", header: "authentik Admins" });
    assert.deepStrictEqual(r.groups, ["authentik Admins"]);

    // Not in the directory: no groups at all (fail closed), never the header split.
    svc._resetForTests();
    localUser = null;
    r = await svc.resolveRequestGroups({ username: "ghost", uid: "7", header });
    assert.deepStrictEqual(r, { groups: [], source: "unresolved" });

    // Directory check fails before any answer: treated as unsafe.
    svc._resetForTests();
    hasBad = new Error("db down");
    localUser = null;
    r = await svc.resolveRequestGroups({ username: "ghost", uid: "7", header });
    assert.strictEqual(r.source, "unresolved");
  } finally {
    directoryRepo.hasGroupNamesWithSeparators = orig.has;
    usersSvc.getLocalUserForAuth = orig.local;
    console.warn = orig.warn;
    svc._resetForTests();
  }

  // The middleware uses the resolver, not its own split.
  const mw = fs.readFileSync(path.join(__dirname, "..", "services", "portalAuth.middleware.js"), "utf8");
  assert.match(mw, /authGroupsHeader\.resolveRequestGroups\(/);
  assert.doesNotMatch(mw, /\.split\(\/\[;\|,\]\/\)/);

  console.log("authGroupsHeader tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
