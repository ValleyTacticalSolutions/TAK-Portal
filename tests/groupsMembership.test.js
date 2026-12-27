const assert = require("assert");
const fs = require("fs");
const path = require("path");

const groupsSrc = fs.readFileSync(
  path.join(__dirname, "..", "services", "groups.service.js"),
  "utf8"
);
const applyStart = groupsSrc.indexOf("async function applyBulkGroupMembership");
const applyEnd = groupsSrc.indexOf("async function restrictPksToAllowedAgencies");
assert.ok(applyStart >= 0 && applyEnd > applyStart, "applyBulkGroupMembership not found");
const applyFn = groupsSrc.slice(applyStart, applyEnd);

assert.ok(
  applyFn.includes("getGroupMemberPks"),
  "group add/remove must use Postgres group_members, not Authentik group.users"
);
assert.ok(
  !applyFn.includes("group?.users") && !applyFn.includes("group.users"),
  "group.users is not populated on local directory group rows"
);

assert.ok(
  groupsSrc.includes("enqueueGroupMembershipOutbox") &&
    groupsSrc.includes("authentikUserPksFromUsers"),
  "membership outbox must send Authentik user pks to the worker"
);
assert.ok(
  /removeLocalMembers[\s\S]{0,400}enqueueGroupMembershipOutbox\(group, "remove_members"/.test(
    groupsSrc
  ),
  "removing a member must write Postgres and enqueue remove_members for the worker"
);
assert.ok(
  /addLocalMembers[\s\S]{0,400}enqueueGroupMembershipOutbox\(group, "add_members"/.test(
    groupsSrc
  ),
  "adding a member must write Postgres and enqueue add_members for the worker"
);

const repoSrc = fs.readFileSync(
  path.join(__dirname, "..", "services", "directoryRepo.service.js"),
  "utf8"
);
assert.ok(
  repoSrc.includes("refreshUserGroupsHashes"),
  "local membership changes must refresh users.groups_hash so inbound sync does not restore them"
);

const outboxSrc = fs.readFileSync(
  path.join(__dirname, "..", "services", "authentikOutbox.service.js"),
  "utf8"
);
assert.ok(
  /add_members[\s\S]{0,200}remove_members[\s\S]{0,300}userPks/.test(outboxSrc),
  "pending outbox keys must include membership userPks so inbound snapshot skips those users"
);

const syncSrc = fs.readFileSync(
  path.join(__dirname, "..", "services", "directorySync.service.js"),
  "utf8"
);
assert.ok(
  /add_user[\s\S]{0,400}remove_user/.test(syncSrc) &&
    syncSrc.includes("for (const userPk of users)"),
  "worker must add/remove Authentik group members one user at a time"
);
assert.ok(
  !/add_user\/`, \{ pk: users \}/.test(syncSrc),
  "worker must not send an array of user pks to Authentik add_user/remove_user"
);
assert.ok(
  !syncSrc.includes("g.data.users"),
  "worker must not rewrite a group's full users list as a membership fallback"
);

const usersSrc = fs.readFileSync(
  path.join(__dirname, "..", "services", "users.service.js"),
  "utf8"
);
assert.ok(
  usersSrc.includes("resolveAuthentikGroupPksForAssignment") &&
    usersSrc.includes("still syncing to Authentik"),
  "setUserGroups must resolve Authentik group pks and reject unsynced groups"
);
const setGroupsStart = usersSrc.indexOf("async function setUserGroups");
const setGroupsEnd = usersSrc.indexOf("async function toggleUserActive");
assert.ok(setGroupsStart >= 0 && setGroupsEnd > setGroupsStart, "setUserGroups not found");
const setGroupsFn = usersSrc.slice(setGroupsStart, setGroupsEnd);
assert.ok(
  /payload:\s*\{[\s\S]*?\bgroupPks\b/.test(setGroupsFn) &&
    setGroupsFn.includes("resolveAuthentikGroupPksForAssignment") &&
    !/groupPks:\s*ids\b/.test(setGroupsFn),
  "set_groups outbox payload must use resolved Authentik group pks, not raw UI ids"
);
assert.ok(
  groupsSrc.includes("not synced to Authentik yet"),
  "membership outbox must fail clearly when a group has no Authentik pk"
);

const tplStart = usersSrc.indexOf("async function syncUsersForTemplateSave");
const tplEnd = usersSrc.indexOf("async function syncUsersForBulkTemplateGroupDelta");
assert.ok(tplStart >= 0 && tplEnd > tplStart, "syncUsersForTemplateSave not found");
const tplFn = usersSrc.slice(tplStart, tplEnd);
assert.ok(
  tplFn.includes("applyBulkGroupMembership"),
  "template group overwrite must use Postgres membership + worker outbox"
);
assert.ok(
  !tplFn.includes("api.patch(`/core/users/${item.userId}/`, item.payload)"),
  "template sync must not live-patch Authentik user groups"
);

const agenciesViewSrc = fs.readFileSync(
  path.join(__dirname, "..", "views", "agencies.ejs"),
  "utf8"
);
assert.ok(
  /removeUserFromAdminsGroup[\s\S]{0,800}out\.updated/.test(agenciesViewSrc),
  "agencies admin Remove must not hide the user unless the API actually updated membership"
);

const viewSrc = fs.readFileSync(
  path.join(__dirname, "..", "views", "groups.ejs"),
  "utf8"
);
assert.ok(
  /removeUserFromGroup[\s\S]{0,800}out\.updated/.test(viewSrc),
  "members Remove must not hide the user unless the API actually updated membership"
);
assert.ok(
  /removeUserFromGroup[\s\S]{0,1200}loadMembersPage/.test(viewSrc),
  "members Remove must reload the Postgres member list after a successful unassign"
);

// Worker: set_groups must send the attribute patch (current_template) to Authentik too,
// or the template name never reaches Authentik and inbound sync reverts it.
(async () => {
  const api = require("../services/authentik");
  const db = require("../services/db");
  const repo = require("../services/directoryRepo.service");
  const { handleOutboxRow } = require("../services/directorySync.service");
  const orig = { patch: api.patch, query: db.query, byPks: repo.getGroupsByPks };
  const patches = [];
  api.patch = async (url, body) => {
    patches.push({ url, body });
    return { data: {} };
  };
  db.query = async () => ({ rows: [] });
  repo.getGroupsByPks = async () => [{ id: "g1", authentik_pk: "ak-g1" }];
  try {
    await handleOutboxRow({
      kind: "set_groups",
      entity_id: "u1",
      authentik_pk: 7,
      payload: {
        authentikPk: 7,
        groupPks: ["ak-g1"],
        patch: { attributes: { current_template: "Patrol", agency: "abc" } },
      },
    });
    assert.deepStrictEqual(patches, [
      {
        url: "/core/users/7/",
        body: { groups: ["ak-g1"], attributes: { current_template: "Patrol", agency: "abc" } },
      },
    ]);

    patches.length = 0;
    await handleOutboxRow({
      kind: "set_groups",
      entity_id: "u1",
      authentik_pk: 7,
      payload: { authentikPk: 7, groupPks: ["ak-g1"] },
    });
    assert.deepStrictEqual(patches[0].body, { groups: ["ak-g1"] }, "no patch: groups only");
  } finally {
    api.patch = orig.patch;
    db.query = orig.query;
    repo.getGroupsByPks = orig.byPks;
  }
  console.log("groupsMembership tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

const routesSrc = fs.readFileSync(
  path.join(__dirname, "..", "routes", "groups.routes.js"),
  "utf8"
);
const membersStart = routesSrc.indexOf("mutualAid.listForUser(authUser)");
assert.ok(
  membersStart >= 0 && !/mutualAid\.list\(\)/.test(routesSrc),
  "group members endpoint must scope mutual aid with listForUser, not list()"
);
assert.ok(
  /password: _pw[\s\S]{0,80}username: _un/.test(routesSrc.slice(membersStart, membersStart + 400)),
  "group members endpoint must strip mutual aid password/username"
);
