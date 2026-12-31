"use strict";

// Mutual aid Data Sync: create "MA - Title" or attach an existing mission on
// create/edit; on delete/expiry remove the MA channel and archive the mission
// only when no other channel is left (never for a reused group).
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const takSvc = require("../services/tak.service");
const dataSyncSvc = require("../services/dataSync.service");
const dataSyncAccess = require("../services/dataSyncAccess.service");
const channelPatchDataSync = require("../services/channelPatchDataSync.service");
const maDataSync = require("../services/mutualAidDataSync.service");
const store = require("../services/mutualAid.store");
const usersSvc = require("../services/users.service");
const groupsSvc = require("../services/groups.service");
const maSvc = require("../services/mutualAid.service");

takSvc.isTakConfigured = () => true;
channelPatchDataSync.ensureLockedGroupsInMissionBody = (_n, body) => body;
dataSyncAccess.detachMissionFromGeofences = () => {};

let missions = Object.create(null);
let calls = [];
function resetTak(initial) {
  missions = Object.assign(Object.create(null), JSON.parse(JSON.stringify(initial || {})));
  calls = [];
}
function notFound() {
  const e = new Error("404");
  e.response = { status: 404 };
  return e;
}
dataSyncSvc.getMission = async (name) => {
  const m = missions[name.toLowerCase()];
  if (!m) throw notFound();
  return { data: m };
};
dataSyncSvc.putMission = async (name, body) => {
  calls.push(["put", name, body]);
  missions[name.toLowerCase()] = { name, groups: body.groups.map((g) => ({ name: g })) };
};
dataSyncSvc.changeMission = async (name, body) => {
  calls.push(["change", name, body.groups]);
  missions[name.toLowerCase()].groups = body.groups.map((g) => ({ name: g }));
};
dataSyncSvc.deleteMission = async (name) => {
  calls.push(["archive", name]);
  delete missions[name.toLowerCase()];
};

async function rejects(p, status) {
  try {
    await p;
  } catch (e) {
    assert.strictEqual(e.status, status, e.message);
    return e;
  }
  throw new Error("expected rejection");
}

(async () => {
  // ---- preflight
  resetTak({ "ma - fair": { name: "MA - Fair", groups: [{ name: "MA - Fair" }] } });
  assert.deepStrictEqual(await maDataSync.preflight({ mode: "none" }), { mode: "none", name: "" });
  await rejects(maDataSync.preflight({ mode: "new", title: "Search", canUseDataSync: false }), 403);
  await rejects(maDataSync.preflight({ mode: "new", title: "Fair", canUseDataSync: true }), 409);
  const okNew = await maDataSync.preflight({ mode: "new", title: " Search ", canUseDataSync: true });
  assert.deepStrictEqual(okNew, { mode: "new", name: "MA - Search" });
  await rejects(maDataSync.preflight({ mode: "existing", existingName: "", canUseDataSync: true }), 400);

  const origAssert = dataSyncAccess.assertMissionReadable;
  dataSyncAccess.assertMissionReadable = async () => {
    const e = new Error("Forbidden");
    e.code = "FORBIDDEN";
    throw e;
  };
  await rejects(
    maDataSync.preflight({ mode: "existing", existingName: "Ops", canUseDataSync: true }),
    403
  );
  dataSyncAccess.assertMissionReadable = origAssert;

  // ---- link: new mission has only the MA channel, subscriber role, no password
  resetTak({});
  const linkedNew = await maDataSync.link(okNew, { title: "Search", groupName: "tak_MA - Search" });
  assert.deepStrictEqual(linkedNew, {
    dataSyncName: "MA - Search",
    dataSyncCreated: true,
    dataSyncGroupName: "MA - Search",
  });
  assert.strictEqual(calls[0][0], "put");
  assert.deepStrictEqual(calls[0][2].groups, ["MA - Search"]);
  assert.strictEqual(calls[0][2].defaultRole.type, "MISSION_SUBSCRIBER");
  assert.ok(!calls[0][2].password);

  // ---- link: existing mission gets the MA channel added, others kept
  resetTak({ ops: { name: "Ops", groups: [{ name: "HOG - Main" }] } });
  const linkedEx = await maDataSync.link({ mode: "existing", name: "Ops" }, { groupName: "MA - Search" });
  assert.strictEqual(linkedEx.dataSyncCreated, false);
  assert.deepStrictEqual(calls, [["change", "Ops", ["HOG - Main", "MA - Search"]]]);

  // ---- unlink
  const owned = { dataSyncName: "Ops", dataSyncGroupName: "MA - Search", groupName: "MA - Search" };
  assert.strictEqual(await maDataSync.unlink(owned, { ownsGroup: true }), "removed");
  assert.deepStrictEqual(calls.pop(), ["change", "Ops", ["HOG - Main"]]);

  resetTak({ "ma - search": { name: "MA - Search", groups: [{ name: "MA - Search" }] } });
  const ownedNew = { ...owned, dataSyncName: "MA - Search" };
  assert.strictEqual(await maDataSync.unlink(ownedNew, { ownsGroup: true }), "archived");
  assert.deepStrictEqual(calls, [["archive", "MA - Search"]]);

  // Group renamed after linking: the old linked name still matches.
  resetTak({ "ma - search": { name: "MA - Search", groups: [{ name: "MA - Search" }] } });
  assert.strictEqual(
    await maDataSync.unlink({ ...ownedNew, groupName: "MA - Renamed" }, { ownsGroup: true }),
    "archived"
  );

  resetTak({ "ma - search": { name: "MA - Search", groups: [{ name: "MA - Search" }] } });
  assert.strictEqual(await maDataSync.unlink(ownedNew, { ownsGroup: false }), "kept");
  assert.deepStrictEqual(calls, [], "reused group: mission untouched");
  resetTak({});
  assert.strictEqual(await maDataSync.unlink(ownedNew, { ownsGroup: true }), "gone");
  assert.strictEqual(await maDataSync.unlink({}, { ownsGroup: true }), "none");

  // ---- isSameChoice (edit)
  assert.ok(maDataSync.isSameChoice({ mode: "new" }, { dataSyncName: "MA - X", dataSyncCreated: true }));
  assert.ok(maDataSync.isSameChoice({ mode: "existing", name: "ops" }, { dataSyncName: "Ops" }));
  assert.ok(!maDataSync.isSameChoice({ mode: "none" }, { dataSyncName: "Ops" }));
  assert.ok(maDataSync.isSameChoice({ mode: "none" }, {}));

  // ---- create(): a name clash stops before any group or user is made
  resetTak({ "ma - fair": { name: "MA - Fair", groups: [{ name: "MA - Fair" }] } });
  const origCreateGroup = groupsSvc.createGroup;
  const origUserExists = usersSvc.userExists;
  let groupCreated = false;
  groupsSvc.createGroup = async () => {
    groupCreated = true;
    return { pk: "g" };
  };
  usersSvc.userExists = async () => false;
  await rejects(
    maSvc.create({ type: "EVENT", title: "Fair", dataSyncMode: "new", canUseDataSync: true }),
    409
  );
  assert.strictEqual(groupCreated, false);
  groupsSvc.createGroup = origCreateGroup;
  usersSvc.userExists = origUserExists;

  // ---- remove(): archives an orphaned mission; a TAK failure never blocks the delete
  const origLoad = store.load;
  const origSave = store.save;
  const origDeleteUser = usersSvc.deleteUser;
  const origDeleteGroup = groupsSvc.deleteGroupWithCleanup;
  let rows;
  store.load = () => rows;
  store.save = (next) => {
    rows = next;
  };
  usersSvc.deleteUser = async () => {};
  groupsSvc.deleteGroupWithCleanup = async () => {};
  const maItem = {
    id: "ma1",
    type: "INCIDENT",
    title: "Search",
    groupId: "g1",
    groupName: "MA - Search",
    groupMode: "new",
    groupWasCreated: true,
    username: "ma-search",
    userId: "1",
    createdAt: "2026-01-01T00:00:00Z",
    dataSyncName: "MA - Search",
    dataSyncCreated: true,
    dataSyncGroupName: "MA - Search",
  };
  rows = [maItem];
  resetTak({ "ma - search": { name: "MA - Search", groups: [{ name: "MA - Search" }] } });
  const out = await maSvc.remove({ id: "ma1" });
  assert.strictEqual(out.dataSyncResult, "archived");
  assert.deepStrictEqual(rows, []);

  rows = [{ ...maItem, groupMode: "existing", groupWasCreated: false }];
  resetTak({ "ma - search": { name: "MA - Search", groups: [{ name: "MA - Search" }] } });
  assert.strictEqual((await maSvc.remove({ id: "ma1" })).dataSyncResult, "kept");
  assert.deepStrictEqual(calls, []);

  rows = [maItem];
  dataSyncSvc.getMission = async () => {
    throw new Error("tak down");
  };
  const origErr = console.error;
  console.error = () => {};
  try {
    const failed = await maSvc.remove({ id: "ma1" });
    assert.strictEqual(failed.dataSyncResult, "failed");
    assert.deepStrictEqual(rows, [], "delete still completes");
  } finally {
    console.error = origErr;
    store.load = origLoad;
    store.save = origSave;
    usersSvc.deleteUser = origDeleteUser;
    groupsSvc.deleteGroupWithCleanup = origDeleteGroup;
  }

  // ---- "Use Existing Group": other MA groups allowed, within admin scope
  const accessSvc = require("../services/access.service");
  const origAccess = accessSvc.getAgencyAccess;
  const origManaged = accessSvc.getUserManagedAgencySuffixes;
  const origModify = accessSvc.canUserModifyGroup;
  const scopeLoad = store.load;
  store.load = () => [
    { id: "a", type: "INCIDENT", groupId: "gA", groupName: "MA - Alpha", groupMode: "new", groupWasCreated: true,
      createdBy: { role: "agency_admin", agencySuffixes: ["hog"] } },
    { id: "b", type: "INCIDENT", groupId: "gB", groupName: "MA - Bravo", groupMode: "new", groupWasCreated: true,
      createdBy: { role: "agency_admin", agencySuffixes: ["mom"] } },
  ];
  const agencyAdmin = { username: "hogadmin", isGlobalAdmin: false };
  accessSvc.getAgencyAccess = (u) => ({ isGlobalAdmin: !!u?.isGlobalAdmin });
  accessSvc.getUserManagedAgencySuffixes = () => ["hog"];
  accessSvc.canUserModifyGroup = (_u, g) => g.name === "HOG - Main";
  try {
    const useGroup = maSvc._assertCanUseExistingGroup;
    useGroup(agencyAdmin, { pk: "gA", name: "MA - Alpha" }); // own agency's MA group
    useGroup(agencyAdmin, { pk: "gX", name: "HOG - Main" }); // regular in-scope group
    useGroup({ isGlobalAdmin: true }, { pk: "gB", name: "MA - Bravo" }); // global admin: any
    assert.throws(() => useGroup(agencyAdmin, { pk: "gB", name: "MA - Bravo" }), (e) => e.status === 403,
      "another agency's MA group is out of scope");
    assert.throws(() => useGroup(agencyAdmin, { pk: "gY", name: "MOM - Main" }), (e) => e.status === 403);
  } finally {
    store.load = scopeLoad;
    accessSvc.getAgencyAccess = origAccess;
    accessSvc.getUserManagedAgencySuffixes = origManaged;
    accessSvc.canUserModifyGroup = origModify;
  }

  // Deleting an MA deployment also cleans up the data sync of a deployment
  // that reused its group (it is removed with the group).
  {
    const l = store.load, sv = store.save, du = usersSvc.deleteUser, dg = groupsSvc.deleteGroupWithCleanup;
    const gm = dataSyncSvc.getMission;
    let r = [
      { ...maItem, dataSyncName: null, dataSyncCreated: false, dataSyncGroupName: null },
      { id: "reuser", type: "EVENT", title: "Reuse", groupId: "g1", groupName: "MA - Search", groupMode: "existing",
        groupWasCreated: false, username: "ma-reuse", userId: "2", createdAt: "2026-01-02T00:00:00Z",
        dataSyncName: "MA - Reuse", dataSyncCreated: true, dataSyncGroupName: "MA - Search" },
    ];
    store.load = () => r;
    store.save = (n) => { r = n; };
    usersSvc.deleteUser = async () => {};
    groupsSvc.deleteGroupWithCleanup = async () => {};
    dataSyncSvc.getMission = async (name) => {
      const m = missions[name.toLowerCase()];
      if (!m) throw notFound();
      return { data: m };
    };
    resetTak({ "ma - reuse": { name: "MA - Reuse", groups: [{ name: "MA - Search" }] } });
    try {
      await maSvc.remove({ id: "ma1" });
      assert.deepStrictEqual(calls, [["archive", "MA - Reuse"]]);
      assert.deepStrictEqual(r, []);
    } finally {
      store.load = l; store.save = sv; usersSvc.deleteUser = du; groupsSvc.deleteGroupWithCleanup = dg;
      dataSyncSvc.getMission = gm;
    }
  }

  // ---- view + route wiring
  const view = fs.readFileSync(path.join(__dirname, "..", "views", "mutual-aid.ejs"), "utf8");
  const dsIdx = view.indexOf('id="maDataSyncMode"');
  assert.ok(dsIdx > 0, "create form has a Data Sync select");
  assert.ok(dsIdx < view.indexOf('id="maExpireWrap"'), "Data Sync comes before Expires");
  const firstRow = view.indexOf('<div class="createMaFields">');
  const secondRow = view.indexOf('<div class="createMaFields">', firstRow + 1);
  assert.ok(firstRow > 0 && secondRow > firstRow, "form breaks into two field rows");
  assert.ok(dsIdx > secondRow, "Data Sync starts the second row");
  assert.ok(
    view.indexOf('class="row createMaActions"') > secondRow,
    "Create button sits in its own actions row"
  );
  // Visible fields share the full width, whatever the dropdowns show.
  assert.match(
    view,
    /body \.createFormCard \.createForm \.createMaFields \{\s*display: flex;\s*flex-wrap: wrap;/
  );
  assert.match(
    view,
    /body \.createFormCard \.createForm \.createMaField \{[^}]*flex: 1 1 0;/,
    "fields grow equally to fill the row"
  );
  assert.doesNotMatch(view, /repeat\(4, minmax\(0, 1fr\)\)/, "no fixed columns that leave gaps");
  assert.match(
    view,
    /@media \(max-width: 990px\) \{[^}]*\.createMaField \{\s*flex: 1 1 calc\(50% - 5px\);/,
    "two per row on tablets/phones"
  );
  assert.match(
    view,
    /@media \(max-width: 640px\) \{[\s\S]*?\.createMaActions #maCreateBtn \{\s*flex: 1 1 100%;\s*width: 100%;/,
    "full-width Create button on phones"
  );
  assert.match(
    view,
    /@media \(max-width: 640px\) \{[^}]*\.createMaField--wide \{\s*flex-basis: 100%;/,
    "long-value fields take a full row on phones"
  );
  for (const id of ["maExistingGroupWrap", "maExistingDataSyncWrap", "maExpireAtWrap"]) {
    assert.match(view, new RegExp(`id="${id}" class="createMaField createMaField--wide"`), id);
  }
  assert.doesNotMatch(
    view,
    /editDataSyncWrap\.style\.display = showDataSync \? "block"/,
    "edit labels keep their flex column (block put the label beside the select)"
  );
  assert.match(view, /id="maExistingDataSyncWrap"[^>]*>\s*Link Existing Data Sync/);
  assert.match(view, /id="editExistingDataSyncWrap"[^>]*>Link Existing Data Sync/);
  assert.match(
    view,
    /id="maDataSyncMode">\s*<option value="none" selected>None<\/option>\s*<option value="new">Create New Data Sync<\/option>\s*<option value="existing">Use Existing Data Sync<\/option>/
  );
  assert.match(view, /id="maExistingDataSync"/);
  assert.match(view, /<optgroup label="Mutual Aid Groups \/ Channels">/, "MA groups offered under Use Existing Group");
  // The Create New Data Sync option carries the name, not a line under the form.
  assert.match(view, /`Create New Data Sync: \$\{maDataSyncNameForTitle\(t\)\}`/);
  assert.match(view, /maDataSyncMode\?\.querySelector\('option\[value="new"\]'\)/);
  assert.doesNotMatch(view, /id="maDataSyncSavedAs"/);
  assert.match(view, /id="editDataSyncMode"/, "edit modal can change the data sync");
  assert.match(view, /\/api\/mutual-aid\/data-sync\/options/);

  // Phone cards: actions wrap into a two-column strip of real tap targets
  // (the shared phone card's one-row strip overflowed five buttons).
  const phone = view.slice(view.indexOf("Phones: the shared phone card"));
  assert.match(phone, /body \.listCardTable\.maListTable \.cardActionsRow \{\s*display: grid;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);\s*grid-auto-flow: row dense;/);
  assert.match(phone, /\.cardActionsRow \.btn \{\s*width: 100% !important;\s*min-height: 44px;/);
  assert.match(phone, /\.cardActionsRow \.btn\.maAddUser,[\s\S]*?grid-column: 1 \/ -1;/);
  // Status is a legend chip, never a tinted row (DESIGN.md).
  assert.doesNotMatch(view, /ma-status-(active|inactive)/, "no status row tint");
  assert.match(view, /<span class="maStatusChip\$\{it\.certStatus === "active" \? " is-active" : ""\}">/);
  assert.match(view, /\.maStatusChip\.is-active::before \{\s*background: var\(--success\);/);

  const qrBtn = view.indexOf('data-act="qr" data-id=');
  assert.ok(qrBtn > 0 && qrBtn < view.indexOf('data-act="members" data-id='), "Members comes after QR / Packet");

  const routes = fs.readFileSync(path.join(__dirname, "..", "routes", "mutualAid.routes.js"), "utf8");
  assert.match(routes, /permsSvc\.can\(eff, "page\.data_sync"\)/, "gated on the Data Sync permission");
  assert.match(routes, /router\.get\("\/data-sync\/options"/);

  // CodeQL hardening: no innerHTML for mission names, no user text in log format strings.
  assert.doesNotMatch(view, /selectEl\.innerHTML\s*=/, "data sync select is built with DOM nodes");
  const svcSrc = fs.readFileSync(path.join(__dirname, "..", "services", "mutualAid.service.js"), "utf8");
  assert.match(svcSrc, /"\[MUTUAL AID\] data sync cleanup failed for %s:"/);
  assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, "polluted"));
  dataSyncSvc.putMission("__proto__", { groups: [] });
  assert.strictEqual(Object.getPrototypeOf({}), Object.prototype);
  assert.strictEqual({}.groups, undefined, "__proto__ mission name must not touch Object.prototype");

  console.log("mutualAid.dataSync ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
