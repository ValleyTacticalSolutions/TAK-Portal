/**
 * County name / county abbreviation edits stay inside the county (#235):
 * a State/Federal agency or a blank county edits that agency only, and a local
 * agency's edit never reaches State/Federal agencies.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const scope = require("../services/agencyCountyScope.service");
const store = require("../services/agencies.service");
const groupsService = require("../services/groups.service");
const agencyAdminGroupSvc = require("../services/agencyAdminGroup.service");
const auditSvc = require("../services/auditLog.service");
const directoryRepo = require("../services/directoryRepo.service");

function fixture() {
  return [
    { name: "Fed A", suffix: "feda", groupPrefix: "FEDA", state: "FED", county: "", stateFederalAgency: true },
    { name: "Fed B", suffix: "fedb", groupPrefix: "FEDB", state: "FED", county: "", stateFederalAgency: true },
    { name: "Fed C", suffix: "fedc", groupPrefix: "FEDC", state: "FED", county: "", stateFederalAgency: true },
    { name: "Elm FD", suffix: "elmfd", groupPrefix: "ELMFD", state: "VA", county: "Elm", countyAbbrev: "EL", stateFederalAgency: false },
    { name: "Elm PD", suffix: "elmpd", groupPrefix: "ELMPD", state: "VA", county: "elm ", countyAbbrev: "EL", stateFederalAgency: "no" },
    { name: "State Police Elm", suffix: "vsp", groupPrefix: "VSP", state: "VA", county: "Elm", countyAbbrev: "SP", stateFederalAgency: true },
    { name: "Oak FD", suffix: "oakfd", groupPrefix: "OAKFD", state: "VA", county: "Oak", countyAbbrev: "OK", stateFederalAgency: false },
  ];
}

function findHandler(router, method, routePath) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method]
  );
  assert.ok(layer, `route ${method.toUpperCase()} ${routePath} exists`);
  const handles = layer.route.stack.map((s) => s.handle);
  return handles[handles.length - 1];
}

async function callRoute(handler, index, body) {
  let status = 200;
  let payload = null;
  const req = { params: { index: String(index) }, body, method: "PUT", originalUrl: "/x", path: "/x", ip: "127.0.0.1" };
  const res = {
    status(code) { status = code; return this; },
    json(obj) { payload = obj; return this; },
  };
  await handler(req, res);
  return { status, payload };
}

(async () => {
  const orig = {
    load: store.load,
    save: store.save,
    invalidate: groupsService.invalidateGroupsCache,
    patch: groupsService.patchGroupNameAndCn,
    find: agencyAdminGroupSvc.findAgencyAdminGroup,
    ensure: agencyAdminGroupSvc.ensureAgencyAdminGroupExists,
    log: auditSvc.logEvent,
    search: directoryRepo.searchGroupsPaged,
  };
  let data = fixture();
  store.load = () => data;
  store.save = (next) => { data = next; };
  groupsService.invalidateGroupsCache = () => {};
  groupsService.patchGroupNameAndCn = async () => ({});
  agencyAdminGroupSvc.findAgencyAdminGroup = async () => null;
  const ensured = [];
  agencyAdminGroupSvc.ensureAgencyAdminGroupExists = async (ag) => { ensured.push(ag.suffix); return {}; };
  auditSvc.logEvent = () => {};
  directoryRepo.searchGroupsPaged = async () => ({ groups: [] });

  try {
    // --- helper ---
    const list = fixture();
    assert.deepStrictEqual(scope.countyPeerIndexes(list, 0), [0], "State/Federal + blank county: alone");
    assert.deepStrictEqual(scope.countyPeerIndexes(list, 3), [3, 4], "local: local peers only, not State/Federal");
    assert.deepStrictEqual(scope.countyPeerIndexes(list, 5), [5], "State/Federal with a county: alone");
    const blankLocal = [
      { state: "VA", county: "", stateFederalAgency: false },
      { state: "VA", county: " ", stateFederalAgency: false },
    ];
    assert.deepStrictEqual(scope.countyPeerIndexes(blankLocal, 0), [0], "blank county is never a bucket");
    assert.strictEqual(scope.isStateFederalAgency({ stateFederalAgency: "Yes" }), true);
    assert.strictEqual(scope.isStateFederalAgency({ stateFederalAgency: "no" }), false);

    // --- PUT /:index/county-abbrev: the reported sequence ---
    const router = require("../routes/agencies.routes");
    const abbrevPut = findHandler(router, "put", "/:index/county-abbrev");

    let r = await callRoute(abbrevPut, 0, { countyAbbrev: "aa" });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(data.slice(0, 3).map((a) => a.countyAbbrev || ""), ["AA", "", ""],
      "setting Fed A must not touch Fed B / Fed C");
    r = await callRoute(abbrevPut, 1, { countyAbbrev: "BB" });
    assert.deepStrictEqual(data.slice(0, 3).map((a) => a.countyAbbrev || ""), ["AA", "BB", ""],
      "setting Fed B must not overwrite Fed A");
    r = await callRoute(abbrevPut, 2, { countyAbbrev: "" });
    assert.strictEqual(r.status, 200, "clearing a State/Federal agency still works");

    // Local agency: whole county, but the State/Federal agency in that county keeps its own.
    r = await callRoute(abbrevPut, 3, { countyAbbrev: "EM" });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(data[3].countyAbbrev, "EM");
    assert.strictEqual(data[4].countyAbbrev, "EM", "local peer in the same county follows");
    assert.strictEqual(data[5].countyAbbrev, "SP", "State/Federal agency in that county keeps its abbreviation");
    assert.strictEqual(data[6].countyAbbrev, "OK", "other county untouched");
    assert.ok(!ensured.includes("vsp"), "no admin group change for the State/Federal agency");

    // State/Federal agency with a county edits itself only.
    r = await callRoute(abbrevPut, 5, { countyAbbrev: "VS" });
    assert.deepStrictEqual([data[3].countyAbbrev, data[4].countyAbbrev, data[5].countyAbbrev], ["EM", "EM", "VS"]);

    // --- county name rename ---
    const countyRename = require("../services/countyNameRename.service");
    data = fixture();
    let out = await countyRename.renameCountyName(0, "Capital");
    assert.deepStrictEqual(out.updatedIndexes, [0]);
    assert.deepStrictEqual(data.slice(0, 3).map((a) => a.county), ["Capital", "", ""],
      "setting a State/Federal county must not touch its peers");
    out = await countyRename.renameCountyName(5, "Birch");
    assert.deepStrictEqual(out.updatedIndexes, [5]);
    assert.strictEqual(out.groupsRenamed, 0, "no county group rename for a State/Federal agency");
    assert.deepStrictEqual([data[3].county, data[4].county, data[5].county], ["Elm", "elm ", "Birch"]);

    data = fixture();
    out = await countyRename.renameCountyName(3, "Elmwood");
    assert.deepStrictEqual(out.updatedIndexes, [3, 4]);
    assert.strictEqual(data[5].county, "Elm", "State/Federal agency keeps its county on a local rename");

    // A State/Federal agency using a county name does not block a local rename to it.
    data = fixture();
    data[5].county = "Ash";
    out = await countyRename.renameCountyName(3, "Ash");
    assert.deepStrictEqual(out.updatedIndexes, [3, 4]);

    // --- Agencies page: local propagation skips State/Federal rows ---
    const view = fs.readFileSync(path.join(__dirname, "..", "views", "agencies.ejs"), "utf8");
    const skip = /if \(a !== row && isAgencyStateFederal\(a\)\) continue;/g;
    assert.strictEqual((view.match(skip) || []).length, 2, "county name + abbrev local edits skip State/Federal agencies");
    assert.ok(view.includes('"this agency only"'), "confirm text says when an edit is single-agency");

    console.log("agencyCountyScope.test.js: ok");
  } finally {
    store.load = orig.load;
    store.save = orig.save;
    groupsService.invalidateGroupsCache = orig.invalidate;
    groupsService.patchGroupNameAndCn = orig.patch;
    agencyAdminGroupSvc.findAgencyAdminGroup = orig.find;
    agencyAdminGroupSvc.ensureAgencyAdminGroupExists = orig.ensure;
    auditSvc.logEvent = orig.log;
    directoryRepo.searchGroupsPaged = orig.search;
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
