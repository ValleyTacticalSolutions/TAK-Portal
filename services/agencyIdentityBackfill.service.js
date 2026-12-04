/**
 * One-time (re-entrant) worker job for #230:
 *  - stamp agency_id on every user of an agency, and refresh agency_name /
 *    agency_abbreviation / agency_color when they drifted from the agency row
 *    (colour changes used to skip users);
 *  - stamp agency_id / agency_suffix on each agency admin group.
 *
 * Only users whose `agency` column equals an agency suffix are touched (no
 * username inference). Users with pending outbox rows are skipped until the
 * outbox drains. Agencies are read from Postgres, not the worker's pgCache
 * (web owns agency writes; the worker copy is only hydrated at start).
 * Marks AGENCY_ID_BACKFILL=1 in settings when nothing is left.
 */
const db = require("./db");
const settingsSvc = require("./settings.service");
const authentikOutbox = require("./authentikOutbox.service");
const directoryRepo = require("./directoryRepo.service");
const pgCache = require("./pgCache");
const agencyColorSvc = require("./agencyColorPropagate.service");

const MIGRATION_FLAG = "AGENCY_ID_BACKFILL";
const USERS_PER_TICK = 200;

let _running = false;
let _complete = false;

function migrationDone() {
  if (_complete) return true;
  const settings = settingsSvc.getSettings() || {};
  return String(settings[MIGRATION_FLAG] || "") === "1";
}

/** Attribute values every user of this agency should carry (non-empty only). */
function expectedAgencyAttributes(agency) {
  const out = {};
  const id = String(agency?.id || "").trim().toLowerCase();
  if (id) out.agency_id = id;
  const name = String(agency?.name || "").trim();
  if (name) out.agency_name = name;
  const abbr = String(agency?.groupPrefix || "").trim();
  if (abbr) out.agency_abbreviation = abbr;
  const color = String(agency?.color || "").trim();
  if (color) out.agency_color = color;
  return out;
}

/** Full merged attributes, or null when the user already matches. */
function mergeAgencyAttributes(attributes, agency, overrides) {
  const attrs = attributes && typeof attributes === "object" ? attributes : {};
  const want = expectedAgencyAttributes(agency);
  // Users on a template with a colour override keep the override.
  if (want.agency_color) {
    want.agency_color = agencyColorSvc.effectiveAgencyColor(
      want.agency_color,
      attrs.current_template,
      overrides
    );
  }
  let changed = false;
  for (const [k, v] of Object.entries(want)) {
    if (String(attrs[k] ?? "") !== v) changed = true;
  }
  return changed ? { ...attrs, ...want } : null;
}

async function directoryInboundReady() {
  try {
    const r = await db.query(
      `SELECT last_success_at, completed FROM directory_sync WHERE id = 1`
    );
    const row = r.rows[0];
    if (!row) return false;
    return !!(row.last_success_at || row.completed === true);
  } catch (_) {
    return false;
  }
}

async function loadAgenciesFromDb() {
  const r = await db.query("SELECT * FROM agencies ORDER BY suffix");
  return r.rows.map(pgCache.rowToAgency);
}

/** Users of this agency whose agency attributes differ from `want`. */
async function listUsersNeedingRefresh(agency, limit) {
  const sfx = String(agency?.suffix || "").trim().toLowerCase();
  const want = expectedAgencyAttributes(agency);
  if (!sfx || !Object.keys(want).length) return [];
  const r = await db.query(
    `SELECT id, authentik_pk, username, attributes
     FROM users u
     WHERE u.pending_delete = false
       AND u.authentik_pk IS NOT NULL
       AND lower(u.agency) = $1
       AND (
         ($2::text IS NOT NULL AND COALESCE(u.attributes->>'agency_id', '') <> $2)
         OR ($3::text IS NOT NULL AND COALESCE(u.attributes->>'agency_name', '') <> $3)
         OR ($4::text IS NOT NULL AND COALESCE(u.attributes->>'agency_abbreviation', '') <> $4)
         OR ($5::text IS NOT NULL AND COALESCE(u.attributes->>'agency_color', '') <>
              COALESCE($7::jsonb ->> lower(btrim(COALESCE(NULLIF(btrim(u.current_template), ''), u.attributes->>'current_template', ''))), $5))
       )
       AND NOT EXISTS (
         SELECT 1 FROM authentik_outbox o WHERE o.entity_id = u.id
       )
     ORDER BY u.username
     LIMIT $6`,
    [
      sfx,
      want.agency_id || null,
      want.agency_name || null,
      want.agency_abbreviation || null,
      want.agency_color || null,
      Math.max(1, Number(limit) || 1),
      JSON.stringify(agencyColorSvc.templateColorOverrides(sfx)),
    ]
  );
  return r.rows;
}

async function refreshUser(row, agency) {
  const attrs = mergeAgencyAttributes(
    row.attributes,
    agency,
    agencyColorSvc.templateColorOverrides(agency?.suffix)
  );
  if (!attrs) return false;
  await db.withTransaction(async (c) => {
    await directoryRepo.updateLocalUser(row.id, { attributes: attrs }, c);
    await authentikOutbox.enqueue(
      {
        kind: "patch_user",
        entityType: "user",
        entityId: row.id,
        authentikPk: row.authentik_pk,
        username: row.username,
        payload: {
          authentikPk: row.authentik_pk,
          patch: { attributes: attrs },
        },
      },
      c
    );
  });
  return true;
}

async function stampAdminGroup(agency) {
  const agencyAdminGroupSvc = require("./agencyAdminGroup.service");
  const found = await agencyAdminGroupSvc.findAgencyAdminGroup(agency);
  if (!found?.group) return { stamped: false, pending: false };
  const stamped = await agencyAdminGroupSvc.stampAgencyAdminGroup(found.group, agency);
  return { stamped, pending: false };
}

function markComplete() {
  settingsSvc.updateSettings({ [MIGRATION_FLAG]: "1" });
  _complete = true;
  console.log("[agency-id-backfill] complete");
}

/** Re-entrant tick: a batch of users + admin groups, until nothing is left. */
async function runOnce() {
  if (_running || migrationDone()) return { skipped: true };
  _running = true;
  try {
    if (!(await directoryInboundReady())) return { waiting: "directory_sync" };

    const agencies = (await loadAgenciesFromDb()).filter((a) => a && a.suffix);
    let budget = USERS_PER_TICK;
    let usersUpdated = 0;
    let groupsStamped = 0;
    let remaining = 0;

    for (const agency of agencies) {
      try {
        const g = await stampAdminGroup(agency);
        if (g.stamped) groupsStamped += 1;
      } catch (e) {
        console.warn(
          `[agency-id-backfill] admin group for ${agency.suffix}:`,
          e?.message || e
        );
      }

      if (budget <= 0) {
        if ((await listUsersNeedingRefresh(agency, 1)).length) remaining += 1;
        continue;
      }
      const rows = await listUsersNeedingRefresh(agency, budget);
      for (const row of rows) {
        budget -= 1;
        try {
          if (await refreshUser(row, agency)) usersUpdated += 1;
        } catch (e) {
          remaining += 1;
          console.warn(
            `[agency-id-backfill] user ${row.username}:`,
            e?.message || e
          );
        }
      }
      if (rows.length && budget <= 0) remaining += 1;
    }

    if (usersUpdated || groupsStamped) {
      console.log(
        `[agency-id-backfill] updated ${usersUpdated} users, stamped ${groupsStamped} admin groups`
      );
      // Re-check next tick: the outbox rows just queued must drain and the
      // listing must come back empty before this is marked complete.
      return { pending: true, usersUpdated, groupsStamped };
    }
    if (remaining > 0) return { pending: true, remaining };

    // Users skipped for pending outbox rows show up here as still differing.
    const waiting = await db.query(
      `SELECT COUNT(*)::int AS n FROM users u
       WHERE u.pending_delete = false
         AND EXISTS (SELECT 1 FROM authentik_outbox o WHERE o.entity_id = u.id)
         AND lower(u.agency) = ANY($1::text[])`,
      [agencies.map((a) => String(a.suffix).trim().toLowerCase())]
    );
    if ((waiting.rows[0]?.n || 0) > 0) return { pending: true, waitingOnOutbox: waiting.rows[0].n };

    markComplete();
    return { done: true };
  } finally {
    _running = false;
  }
}

module.exports = {
  MIGRATION_FLAG,
  expectedAgencyAttributes,
  mergeAgencyAttributes,
  listUsersNeedingRefresh,
  runOnce,
  migrationDone,
};
