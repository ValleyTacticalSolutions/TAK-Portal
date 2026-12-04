/**
 * Create/ensure the hidden Authentik AgencyAdmin group for an agency.
 * Used by Agencies save and Agency Admin assignment paths.
 */

const db = require("./db");
const directoryRepo = require("./directoryRepo.service");
const authentikOutbox = require("./authentikOutbox.service");
const agenciesStore = require("./agencies.service");
const accessSvc = require("./access.service");
const groupsService = require("./groups.service");
const { markHiddenAttributes } = require("./portalHidden.util");

function getAgencyAdminGroupName(agency) {
  const abbr = agenciesStore.normalizeGroupPrefix(agency?.groupPrefix);
  const countyAbbrev = String(agency?.countyAbbrev || "").trim().toUpperCase();
  if (!abbr) return null;
  if (countyAbbrev) {
    return `authentik-${countyAbbrev}-${abbr}-AgencyAdmin`;
  }
  return `authentik-${abbr}-AgencyAdmin`;
}

async function getGroupByNameUnfiltered(groupName) {
  const name = String(groupName || "").trim();
  if (!name) return null;
  return directoryRepo.getGroupById(name);
}

/**
 * Attributes that tie the admin group to its agency for good:
 * agency_id (permanent) and agency_suffix (current username token).
 */
function agencyAdminGroupAttributes(agency) {
  const out = {};
  const id = String(agency?.id || "").trim().toLowerCase();
  if (id) out.agency_id = id;
  const sfx = String(agency?.suffix || "").trim().toLowerCase();
  if (sfx) out.agency_suffix = sfx;
  return out;
}

function groupAttrs(group) {
  return group && typeof group.attributes === "object" && group.attributes
    ? group.attributes
    : {};
}

function groupHasAgencyStamp(group, agency) {
  const want = agencyAdminGroupAttributes(agency);
  const attrs = groupAttrs(group);
  return Object.entries(want).every(
    ([k, v]) => String(attrs[k] || "").trim().toLowerCase() === v
  );
}

/** Group is stamped for a different agency (never adopt it by name). */
function groupStampedForOtherAgency(group, agency) {
  const id = String(agency?.id || "").trim().toLowerCase();
  const stamped = String(groupAttrs(group).agency_id || "").trim().toLowerCase();
  return !!(id && stamped && stamped !== id);
}

/**
 * Find the agency's admin group: by agency_id attribute first (survives a
 * rename made directly in Authentik), then by the computed names.
 * @returns {Promise<{ group: object, matchedBy: "agency_id"|"name" }|null>}
 */
async function findAgencyAdminGroup(agency, opts = {}) {
  const id = String(agency?.id || "").trim().toLowerCase();
  if (id) {
    const g = await directoryRepo.getAgencyAdminGroupByAgencyId(id);
    if (g && !g.pending_delete) return { group: g, matchedBy: "agency_id" };
  }
  const names = Array.isArray(opts.names)
    ? opts.names
    : accessSvc.getAllAgencyAdminGroupNames(agency);
  for (const n of names) {
    const g = await getGroupByNameUnfiltered(n);
    if (!g || g.pending_delete) continue;
    if (groupStampedForOtherAgency(g, agency)) continue;
    return { group: g, matchedBy: "name" };
  }
  return null;
}

/**
 * Merge agency_id / agency_suffix onto the group's attributes when missing
 * or stale. Authentik replaces the attributes map, so the full merged map
 * is sent. No-op when already stamped.
 */
async function stampAgencyAdminGroup(group, agency) {
  if (!group || group.pending_delete) return false;
  if (groupHasAgencyStamp(group, agency)) return false;
  const stamp = agencyAdminGroupAttributes(agency);
  if (!Object.keys(stamp).length) return false;
  const attrs = { ...groupAttrs(group), ...stamp };
  const localId = group.uuid || group.id;
  await db.withTransaction(async (c) => {
    await directoryRepo.updateLocalGroup(localId, { attributes: attrs }, c);
    if (group.authentik_pk != null) {
      await authentikOutbox.enqueue(
        {
          kind: "patch_group",
          entityType: "group",
          entityId: localId,
          authentikPk: group.authentik_pk,
          payload: {
            authentikPk: group.authentik_pk,
            patch: { attributes: attrs },
          },
        },
        c
      );
    }
  });
  groupsService.invalidateGroupsCache();
  return true;
}

/**
 * Idempotent: creates the computed AgencyAdmin group when missing.
 * If the name already exists and is owned by this agency, returns created:false.
 *
 * Must look up first: createGroup inserts a local row before Authentik sync, and
 * groups.name has no unique index — create-then-catch left a duplicate pending row
 * every Agency Admin / agency Save (see #141).
 */
async function ensureAgencyAdminGroupExists(agency) {
  const name = getAgencyAdminGroupName(agency);
  if (!name) throw new Error("Agency abbreviation / short name is required");

  const existing = await getGroupByNameUnfiltered(name);
  if (existing && !existing.pending_delete) {
    if (!groupStampedForOtherAgency(existing, agency)) {
      await stampAgencyAdminGroup(existing, agency);
    }
    if (agenciesStore.isAgencyOwnedGroup(existing, agency)) {
      return { created: false, name };
    }
    // Exact expected admin name already present locally — treat as ensured even if
    // ownership attrs are incomplete (legacy / partial sync), so assign can proceed.
    return { created: false, name, existing: true };
  }

  const detail = String(agency?.name || agency?.groupPrefix || "").trim();

  // Renamed (or moved) directly in Authentik: the group still carries this
  // agency's id, so rename it back in place instead of creating a duplicate.
  const stamp = agencyAdminGroupAttributes(agency);
  if (stamp.agency_id) {
    const byId = await directoryRepo.getAgencyAdminGroupByAgencyId(stamp.agency_id);
    if (byId && !byId.pending_delete && byId.pk != null) {
      await groupsService.patchGroupNameAndCn(byId.pk, name, {
        skipActionLock: true,
        bulk: true,
        attributes: {
          created_type: "Agency",
          created_type_detail: detail || null,
          description: `Agency admin group for ${detail}`,
          ...stamp,
        },
      });
      return { created: false, name, renamedFrom: String(byId.name || "") };
    }
  }

  const attributes = markHiddenAttributes({
    created_at: new Date().toISOString(),
    created_type: "Agency",
    created_type_detail: detail || null,
    description: `Agency admin group for ${detail}`,
    ...stamp,
  });

  try {
    await groupsService.createGroup(name, { attributes });
    return { created: true, name };
  } catch (err) {
    const msg = String(
      err?.response?.data?.detail || err?.response?.data || err?.message || ""
    );
    const lower = msg.toLowerCase();
    if (lower.includes("already") || lower.includes("exists") || lower.includes("unique")) {
      const again = await getGroupByNameUnfiltered(name);
      if (again && agenciesStore.isAgencyOwnedGroup(again, agency)) {
        return { created: false, name };
      }
      if (again) {
        return { created: false, name, existing: true };
      }
      throw new Error(
        `Authentik group "${name}" already exists and is not owned by this agency`
      );
    }
    throw err;
  }
}

function normalizeSuffix(value) {
  return String(value || "").trim().toLowerCase();
}

/**
 * Ensure AgencyAdmin groups for the given agency suffixes (from agencies.json).
 */
async function ensureAgencyAdminGroupsForSuffixes(suffixes) {
  const agencies = agenciesStore.load() || [];
  const wanted = new Set(
    (Array.isArray(suffixes) ? suffixes : []).map(normalizeSuffix).filter(Boolean)
  );
  const results = [];
  for (const agency of agencies) {
    const sfx = normalizeSuffix(agency?.suffix);
    if (!sfx || !wanted.has(sfx)) continue;
    results.push(await ensureAgencyAdminGroupExists(agency));
  }
  return results;
}

module.exports = {
  agencyAdminGroupAttributes,
  findAgencyAdminGroup,
  stampAgencyAdminGroup,
  groupHasAgencyStamp,
  getAgencyAdminGroupName,
  ensureAgencyAdminGroupExists,
  ensureAgencyAdminGroupsForSuffixes,
};
