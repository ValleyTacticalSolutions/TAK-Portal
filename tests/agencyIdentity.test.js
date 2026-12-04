/**
 * #230: permanent agency id (agencies.id, users' agency_id), admin group
 * linked by agency_id, and agency colour changes reaching existing users.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const db = require("../services/db");
const pgCache = require("../services/pgCache");
const agenciesStore = require("../services/agencies.service");
const directoryRepo = require("../services/directoryRepo.service");
const authentikOutbox = require("../services/authentikOutbox.service");
const groupsService = require("../services/groups.service");
const accessSvc = require("../services/access.service");
const settingsSvc = require("../services/settings.service");
const agencyAdminGroupSvc = require("../services/agencyAdminGroup.service");
const backfill = require("../services/agencyIdentityBackfill.service");
const { prepareAgencyRowsForRestore } = require("../services/backup/import");
const { extractUserColumns } = require("../services/userAttributes.util");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const src = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const saved = {
  agencies: pgCache.caches.agencies,
  withTransaction: db.withTransaction,
  query: db.query,
  enqueue: authentikOutbox.enqueue,
  getGroupById: directoryRepo.getGroupById,
  getByAgencyId: directoryRepo.getAgencyAdminGroupByAgencyId,
  updateLocalUser: directoryRepo.updateLocalUser,
  updateLocalGroup: directoryRepo.updateLocalGroup,
  patchGroup: groupsService.patchGroupNameAndCn,
  createGroup: groupsService.createGroup,
  isSuffixAllowed: accessSvc.isSuffixAllowed,
  getSettings: settingsSvc.getSettings,
  updateSettings: settingsSvc.updateSettings,
};
function restore() {
  pgCache.caches.agencies = saved.agencies;
  db.withTransaction = saved.withTransaction;
  db.query = saved.query;
  authentikOutbox.enqueue = saved.enqueue;
  directoryRepo.getGroupById = saved.getGroupById;
  directoryRepo.getAgencyAdminGroupByAgencyId = saved.getByAgencyId;
  directoryRepo.updateLocalUser = saved.updateLocalUser;
  directoryRepo.updateLocalGroup = saved.updateLocalGroup;
  groupsService.patchGroupNameAndCn = saved.patchGroup;
  groupsService.createGroup = saved.createGroup;
  accessSvc.isSuffixAllowed = saved.isSuffixAllowed;
  settingsSvc.getSettings = saved.getSettings;
  settingsSvc.updateSettings = saved.updateSettings;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

(async () => {
  try {
    // ---------- 1. Permanent agency id in pgCache ----------
    const keep = "0b6f8a52-3c1d-4e2f-9a7b-1c2d3e4f5a6b";
    const list = [
      { suffix: "cfd", name: "City Fire", groupPrefix: "CFD", color: "Red" },
      { suffix: "pd", name: "Police", groupPrefix: "PD", color: "Blue", id: keep },
    ];
    await pgCache.replaceAgencies(list);
    assert.ok(UUID_RE.test(list[0].id), "agency without id gets one on save");
    assert.strictEqual(list[1].id, keep, "existing id is never replaced");
    assert.strictEqual(pgCache.caches.agencies[0].id, list[0].id, "cache and caller share the id");
    const firstId = list[0].id;
    agenciesStore.save(agenciesStore.load());
    agenciesStore.save(agenciesStore.load());
    assert.strictEqual(agenciesStore.load()[0].id, firstId, "saving twice keeps ids");
    assert.strictEqual(agenciesStore.findAgencyById(keep).suffix, "pd");

    // A copied agency object must not share an id (unique index would fail every save).
    const dup = [{ suffix: "a", id: keep }, { suffix: "b", id: keep }];
    pgCache.ensureAgencyIds(dup);
    assert.notStrictEqual(dup[0].id, dup[1].id);
    assert.strictEqual(dup[0].id, keep);

    // Row mapping: id is a real column, never duplicated into extra.
    const row = { id: keep, suffix: "pd", name: "Police", extra: { custom: 1 } };
    const ag = pgCache.rowToAgency(row);
    assert.strictEqual(ag.id, keep);
    assert.deepStrictEqual(pgCache.agencyToRow(ag), { custom: 1 });

    // persistAgenciesSql writes the id explicitly (DELETE + re-INSERT keeps it).
    const inserted = [];
    db.withTransaction = async (fn) =>
      fn({ query: async (sql, params) => { if (/INSERT INTO agencies/.test(sql)) inserted.push({ sql, params }); return { rows: [] }; } });
    await pgCache.persistAgenciesSql([{ suffix: "pd", id: keep, name: "Police" }]);
    await pgCache.persistAgenciesSql([{ suffix: "pd", id: keep, name: "Police" }]);
    assert.strictEqual(inserted.length, 2);
    for (const ins of inserted) {
      assert.match(ins.sql, /\(\s*id, suffix/);
      assert.strictEqual(ins.params[20], keep, "id param is the agency's own id");
    }
    db.withTransaction = saved.withTransaction;

    // Migration adds the column, fills it, and keeps suffix as the key.
    const mig = src("db/migrations/013_agency_id.sql");
    assert.match(mig, /ADD COLUMN IF NOT EXISTS id UUID/);
    assert.match(mig, /SET id = gen_random_uuid\(\) WHERE id IS NULL/);
    assert.match(mig, /UNIQUE INDEX IF NOT EXISTS agencies_id_key/);
    assert.match(mig, /users ADD COLUMN IF NOT EXISTS agency_id/);

    // Create paths assign the id before the admin group is made; PUT keeps it.
    const routesSrc = src("routes/agencies.routes.js");
    const createFn = routesSrc.slice(
      routesSrc.indexOf("async function createAgencyFromPayload"),
      routesSrc.indexOf('router.post("/", async')
    );
    assert.ok(
      createFn.indexOf("store.ensureAgencyId(a)") > 0 &&
        createFn.indexOf("store.ensureAgencyId(a)") < createFn.indexOf("ensureAgencyAdminGroupExists(a)"),
      "create agency assigns id before ensuring the admin group"
    );
    assert.match(routesSrc, /store\.ensureAgencyId\(candidate\);\s*try \{\s*await ensureAgencyAdminGroupExists\(candidate\)/);
    assert.match(routesSrc, /if \(existing\.id\) a\.id = existing\.id;/);

    // Backup restore never changes an existing agency's id.
    const other = "11111111-2222-4333-8444-555555555555";
    const restored = prepareAgencyRowsForRestore(
      [
        { suffix: "pd", id: other, name: "Police" },
        { suffix: "new", id: "22222222-2222-4333-8444-555555555555" },
        { suffix: "clash", id: keep },
        { suffix: "old" },
      ],
      [{ suffix: "pd", id: keep }]
    );
    assert.ok(!("id" in restored[0]), "existing suffix keeps its current id");
    assert.strictEqual(restored[1].id, "22222222-2222-4333-8444-555555555555");
    assert.ok(!("id" in restored[2]), "id used by another agency is dropped");
    assert.ok(!("id" in restored[3]), "old backup row gets the column default");

    // ---------- users carry agency_id ----------
    assert.strictEqual(extractUserColumns({ agency_id: keep.toUpperCase() }).agency_id, keep);
    assert.strictEqual(extractUserColumns({}).agency_id, null);
    const usersSrc = src("services/users.service.js");
    assert.match(usersSrc, /agency_name: agency\.name,\s*\.\.\.\(agency\.id \? \{ agency_id: String\(agency\.id\) \} : \{\}\)/);
    assert.match(usersSrc, /if \(integrationAgency\?\.id\) attributes\.agency_id/);
    assert.match(src("services/directorySync.service.js"), /agency_id = EXCLUDED\.agency_id/);
    assert.match(src("services/backup/import.js"), /"agency_id",/);

    // Token rename keeps agency_id on users.
    const tokenSrc = src("services/agencyUsernameTokenRename.service.js");
    assert.match(tokenSrc, /if \(newAgency\.id\) attrs\.agency_id = String\(newAgency\.id\)/);
    assert.match(tokenSrc, /rekeyUsersAgencyAttribute\(oldSuffix, newSuffixRaw, agency\.id\)/);
    let rekeyParams = null;
    db.query = async (sql, params) => { rekeyParams = { sql, params }; return { rows: [] }; };
    await directoryRepo.updateUsersAgencySuffixColumn("hs", "hcso", keep);
    assert.deepStrictEqual(rekeyParams.params, ["hcso", "hs", keep]);
    assert.match(rekeyParams.sql, /'\{agency_id\}'/);
    db.query = saved.query;

    // ---------- 2. Admin group linked by agency_id ----------
    const agency = { id: keep, suffix: "pd", name: "Police", groupPrefix: "PD", countyAbbrev: "ALL" };
    assert.deepStrictEqual(agencyAdminGroupSvc.agencyAdminGroupAttributes(agency), {
      agency_id: keep,
      agency_suffix: "pd",
    });

    const renamedGroup = {
      pk: "ak-1", uuid: "g-1", authentik_pk: "ak-1", name: "PD admins (renamed by hand)",
      pending_delete: false,
      attributes: { created_type: "Agency", created_type_detail: "Police", agency_id: keep, agency_suffix: "pd" },
    };
    directoryRepo.getAgencyAdminGroupByAgencyId = async (id) => (id === keep ? renamedGroup : null);
    directoryRepo.getGroupById = async () => null;
    const found = await agencyAdminGroupSvc.findAgencyAdminGroup(agency);
    assert.strictEqual(found.matchedBy, "agency_id");
    assert.strictEqual(found.group, renamedGroup);

    const patches = [];
    let creates = 0;
    groupsService.patchGroupNameAndCn = async (pk, name, opts) => { patches.push({ pk, name, opts }); return {}; };
    groupsService.createGroup = async () => { creates += 1; return {}; };
    const ensured = await agencyAdminGroupSvc.ensureAgencyAdminGroupExists(agency);
    assert.strictEqual(creates, 0, "a hand-renamed group is not duplicated");
    assert.strictEqual(patches.length, 1);
    assert.strictEqual(patches[0].pk, "ak-1");
    assert.strictEqual(patches[0].name, "authentik-ALL-PD-AgencyAdmin", "renamed back in place");
    assert.strictEqual(patches[0].opts.attributes.agency_id, keep);
    assert.strictEqual(ensured.renamedFrom, "PD admins (renamed by hand)");

    // Nothing by id or name: create carries the stamp.
    directoryRepo.getAgencyAdminGroupByAgencyId = async () => null;
    let createdAttrs = null;
    groupsService.createGroup = async (name, opts) => { createdAttrs = opts.attributes; return {}; };
    const made = await agencyAdminGroupSvc.ensureAgencyAdminGroupExists(agency);
    assert.strictEqual(made.created, true);
    assert.strictEqual(createdAttrs.agency_id, keep);
    assert.strictEqual(createdAttrs.agency_suffix, "pd");

    // A name match stamped for another agency is not adopted.
    directoryRepo.getGroupById = async (n) => ({
      pk: "ak-2", name: n, pending_delete: false, attributes: { agency_id: other },
    });
    assert.strictEqual(await agencyAdminGroupSvc.findAgencyAdminGroup(agency), null);

    // Existing unstamped group found by name gets merged attributes (no wipe).
    const plain = {
      pk: "ak-3", uuid: "g-3", authentik_pk: "ak-3", name: "authentik-ALL-PD-AgencyAdmin",
      pending_delete: false, attributes: { created_type: "Agency", created_type_detail: "Police", CN: "x" },
    };
    const groupWrites = [];
    db.withTransaction = async (fn) => fn({});
    directoryRepo.updateLocalGroup = async (id, patch) => { groupWrites.push({ id, patch }); };
    const queued = [];
    authentikOutbox.enqueue = async (r) => { queued.push(r); return queued.length; };
    assert.strictEqual(await agencyAdminGroupSvc.stampAgencyAdminGroup(plain, agency), true);
    assert.deepStrictEqual(queued[0].payload.patch.attributes, {
      created_type: "Agency", created_type_detail: "Police", CN: "x", agency_id: keep, agency_suffix: "pd",
    });
    assert.strictEqual(
      await agencyAdminGroupSvc.stampAgencyAdminGroup({ ...plain, attributes: queued[0].payload.patch.attributes }, agency),
      false,
      "already stamped: no second write"
    );
    queued.length = 0;

    // Rename paths look the group up by id first.
    for (const f of ["services/agencyAbbrevRename.service.js", "services/agencyNameRename.service.js"]) {
      assert.match(src(f), /agencyAdminGroupSvc\.findAgencyAdminGroup\(/, `${f} uses findAgencyAdminGroup`);
      assert.match(src(f), /\.\.\.agencyAdminGroupSvc\.agencyAdminGroupAttributes\(/, `${f} stamps the group`);
    }
    assert.match(routesSrc, /agencyAdminGroupSvc\.findAgencyAdminGroup\(ag, \{/);
    assert.match(tokenSrc, /stampAgencyAdminGroup\(found\.group, agencies\[idx\]\)/);

    // Ownership prefers agency_id.
    assert.strictEqual(
      agenciesStore.isAgencyOwnedGroup({ attributes: { created_type: "Agency", created_type_detail: "Police", agency_id: other } }, agency),
      false
    );
    assert.strictEqual(
      agenciesStore.findAgencyForGroup({ name: "whatever", attributes: { agency_id: keep } }, [agency]),
      agency
    );

    // ---------- 3. Colour change reaches existing users (proof test) ----------
    pgCache.caches.agencies = [{ ...agency, color: "Blue" }];
    accessSvc.isSuffixAllowed = () => true;
    const userRow = {
      id: "u-1", authentik_pk: "101", username: "1234pd",
      attributes: { agency: "pd", agency_name: "Police", badge_number: "1234", role: "Team Member", agency_color: "Red" },
    };
    const colourSql = [];
    db.withTransaction = async (fn) =>
      fn({
        query: async (sql, params) => {
          colourSql.push({ sql, params });
          if (/UPDATE users u SET\s+agency_color/.test(sql)) return { rows: [userRow] };
          return { rows: [] };
        },
      });
    authentikOutbox.enqueue = async (r, client) => { queued.push({ r, client }); return queued.length; };
    const router = require("../routes/agencies.routes");
    const layer = router.stack.find((l) => l.route && l.route.path === "/:index/color" && l.route.methods.patch);
    assert.ok(layer, "PATCH /:index/color exists");
    const res = response();
    await layer.route.stack[0].handle({ params: { index: "0" }, body: { color: "Red" }, authentikUser: {} }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(pgCache.caches.agencies[0].color, "Red");
    assert.strictEqual(queued.length, 1, "colour change enqueues patch_user for the agency's users");
    const q = queued[0];
    assert.strictEqual(q.r.kind, "patch_user");
    assert.strictEqual(q.r.authentikPk, "101");
    assert.ok(q.client, "enqueue runs on the same transaction as the local update");
    assert.deepStrictEqual(
      q.r.payload.patch.attributes,
      userRow.attributes,
      "full merged attributes are sent, not agency_color alone"
    );
    assert.match(colourSql[0].sql, /lower\(agency\) = \$2/);
    assert.deepStrictEqual(colourSql[0].params, ["Red", "pd", "{}"]);
    assert.strictEqual(res.body.usersUpdated, 1);
    queued.length = 0;

    // ---------- Backfill job: stamps drifted users once, then nothing ----------
    const users = [
      { id: "u-1", authentik_pk: "101", username: "1234pd", agency: "pd", attributes: { agency: "pd", agency_name: "Police", agency_abbreviation: "PD", agency_color: "Red", role: "x" } },
      { id: "u-2", authentik_pk: "102", username: "5678pd", agency: "pd", attributes: { agency: "pd", agency_name: "Police", agency_abbreviation: "PD", agency_color: "Blue", agency_id: keep } },
    ];
    const agencyRow = { id: keep, suffix: "pd", name: "Police", group_prefix: "PD", color: "Blue", extra: {} };
    let flags = {};
    settingsSvc.getSettings = () => flags;
    settingsSvc.updateSettings = (patch) => { flags = { ...flags, ...patch }; };
    directoryRepo.getAgencyAdminGroupByAgencyId = async () => null;
    directoryRepo.getGroupById = async () => null;
    directoryRepo.updateLocalUser = async (id, patch) => {
      const u = users.find((x) => x.id === id);
      u.attributes = { ...u.attributes, ...patch.attributes };
    };
    db.withTransaction = async (fn) => fn({});
    authentikOutbox.enqueue = async (r) => { queued.push(r); return queued.length; };
    db.query = async (sql, params) => {
      if (/FROM directory_sync/.test(sql)) return { rows: [{ completed: true }] };
      if (/SELECT \* FROM agencies/.test(sql)) return { rows: [agencyRow] };
      if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 0 }] };
      if (/FROM users u/.test(sql)) {
        const want = { agency_id: params[1], agency_name: params[2], agency_abbreviation: params[3], agency_color: params[4] };
        const rows = users.filter(
          (u) => u.agency === params[0] &&
            Object.entries(want).some(([k, v]) => v != null && String(u.attributes[k] ?? "") !== v)
        );
        return { rows: rows.slice(0, params[5]).map((u) => ({ ...u, attributes: { ...u.attributes } })) };
      }
      return { rows: [] };
    };

    const first = await backfill.runOnce();
    assert.strictEqual(first.pending, true);
    assert.strictEqual(queued.length, 1, "only the drifted user is patched");
    assert.strictEqual(queued[0].authentikPk, "101");
    assert.deepStrictEqual(queued[0].payload.patch.attributes, {
      agency: "pd", agency_name: "Police", agency_abbreviation: "PD", agency_color: "Blue", role: "x", agency_id: keep,
    });
    const second = await backfill.runOnce();
    assert.strictEqual(queued.length, 1, "second run enqueues nothing");
    assert.strictEqual(second.done, true);
    assert.strictEqual(flags[backfill.MIGRATION_FLAG], "1");
    assert.deepStrictEqual(await backfill.runOnce(), { skipped: true });
    assert.match(src("worker.js"), /agencyIdentityBackfill\.runOnce\(\)/);

    console.log("agencyIdentity.test.js: ok");
  } finally {
    restore();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
