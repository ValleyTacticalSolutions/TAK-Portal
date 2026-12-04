/**
 * #236: PUT /api/agencies/:index/county-abbrev must not save the new county
 * abbreviation (or create an empty admin group under the new name) when the
 * existing admin group could not be renamed. Otherwise the agency's admins
 * resolve to the empty group and lose access.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pgCache = require("../services/pgCache");
const directoryRepo = require("../services/directoryRepo.service");
const groupsService = require("../services/groups.service");
const auditSvc = require("../services/auditLog.service");

const saved = {
  agencies: pgCache.caches.agencies,
  replaceAgencies: pgCache.replaceAgencies,
  getGroupById: directoryRepo.getGroupById,
  getByAgencyId: directoryRepo.getAgencyAdminGroupByAgencyId,
  patchGroup: groupsService.patchGroupNameAndCn,
  createGroup: groupsService.createGroup,
  logEvent: auditSvc.logEvent,
};
function restore() {
  pgCache.caches.agencies = saved.agencies;
  pgCache.replaceAgencies = saved.replaceAgencies;
  directoryRepo.getGroupById = saved.getGroupById;
  directoryRepo.getAgencyAdminGroupByAgencyId = saved.getByAgencyId;
  groupsService.patchGroupNameAndCn = saved.patchGroup;
  groupsService.createGroup = saved.createGroup;
  auditSvc.logEvent = saved.logEvent;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

(async () => {
  try {
    // Two agencies in the same county; a county abbreviation change touches both.
    pgCache.caches.agencies = [
      { id: ID_A, suffix: "cfd", name: "City Fire", groupPrefix: "CFD", county: "Wilson", state: "TN", countyAbbrev: "WIL" },
      { id: ID_B, suffix: "cpd", name: "City Police", groupPrefix: "CPD", county: "Wilson", state: "TN", countyAbbrev: "WIL" },
    ];
    pgCache.replaceAgencies = async () => {};
    auditSvc.logEvent = () => {};

    // Local directory: both admin groups exist under the old county name.
    const groups = new Map([
      ["authentik-WIL-CFD-AgencyAdmin", { uuid: "g-a", id: "g-a", pk: "501", name: "authentik-WIL-CFD-AgencyAdmin", attributes: { agency_id: ID_A } }],
      ["authentik-WIL-CPD-AgencyAdmin", { uuid: "g-b", id: "g-b", pk: "502", name: "authentik-WIL-CPD-AgencyAdmin", attributes: { agency_id: ID_B } }],
    ]);
    const all = () => Array.from(groups.values());
    directoryRepo.getGroupById = async (key) => {
      const k = String(key || "");
      return all().find((g) => g.name.toLowerCase() === k.toLowerCase() || g.uuid === k || g.pk === k) || null;
    };
    directoryRepo.getAgencyAdminGroupByAgencyId = async (id) =>
      all().find((g) => g.attributes.agency_id === id) || null;

    const created = [];
    groupsService.createGroup = async (name) => { created.push(name); return { name }; };
    groupsService.patchGroupNameAndCn = async (pk, newName) => {
      const g = all().find((x) => x.pk === pk);
      // City Fire's rename fails before anything is written; City Police's works.
      if (g.attributes.agency_id === ID_A) throw new Error("Authentik unavailable");
      groups.delete(g.name);
      g.name = newName;
      groups.set(newName, g);
      return g;
    };

    const router = require("../routes/agencies.routes");
    const layer = router.stack.find(
      (l) => l.route && l.route.path === "/:index/county-abbrev" && l.route.methods.put
    );
    assert.ok(layer, "PUT /:index/county-abbrev exists");

    const res = response();
    await layer.route.stack[0].handle(
      { params: { index: "0" }, body: { countyAbbrev: "WLS" }, authentikUser: {}, method: "PUT", path: "/0/county-abbrev" },
      res
    );
    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));

    const [fire, police] = pgCache.caches.agencies;
    assert.strictEqual(fire.countyAbbrev, "WIL", "failed rename keeps the old county abbreviation");
    assert.deepStrictEqual(created, [], "no empty admin group is created under the new name");
    assert.ok(groups.has("authentik-WIL-CFD-AgencyAdmin"), "City Fire's admin group keeps its name");
    assert.strictEqual(police.countyAbbrev, "WLS", "a successful rename still saves the new abbreviation");
    assert.ok(groups.has("authentik-WLS-CPD-AgencyAdmin"));

    assert.deepStrictEqual(res.body.updatedIndexes, [1]);
    assert.strictEqual(res.body.failedEnsures.length, 1);
    assert.strictEqual(res.body.failedEnsures[0].suffix, "cfd");
    assert.strictEqual(res.body.failedEnsures[0].name, "City Fire");
    assert.match(res.body.failedEnsures[0].error, /Authentik unavailable/);

    // Rename written locally but the Authentik wait threw (still retrying):
    // the group already has the new name, so the abbreviation is saved.
    groupsService.patchGroupNameAndCn = async (pk, newName) => {
      const g = all().find((x) => x.pk === pk);
      groups.delete(g.name);
      g.name = newName;
      groups.set(newName, g);
      throw new Error("Authentik operation failed and remains queued for retry");
    };
    const res2 = response();
    await layer.route.stack[0].handle(
      { params: { index: "0" }, body: { countyAbbrev: "WLS" }, authentikUser: {}, method: "PUT", path: "/0/county-abbrev" },
      res2
    );
    assert.strictEqual(pgCache.caches.agencies[0].countyAbbrev, "WLS", "queued rename saves the new abbreviation");
    assert.deepStrictEqual(res2.body.failedEnsures, []);
    assert.deepStrictEqual(created, []);

    // Agencies page shows the failure instead of a success line.
    const view = fs.readFileSync(path.join(__dirname, "..", "views", "agencies.ejs"), "utf8");
    assert.ok(/data\.failedEnsures[\s\S]{0,400}county abbrev not changed/.test(view),
      "Agencies page reports agencies whose county abbreviation was not changed");

    console.log("agencyCountyAbbrevRenameFail.test.js: ok");
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    restore();
  }
  // Route modules may hold timers/pools open.
  setTimeout(() => process.exit(process.exitCode || 0), 50).unref();
})();
