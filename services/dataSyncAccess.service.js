/**
 * Access rules for Data Sync missions.
 * A mission is listed when it has at least one channel and every channel is in
 * the caller's scope. Agency admins stay limited to agency-specific groups.
 *
 * TAK Marti uses LDAP CN (no tak_ prefix). Authentik stores tak_<CN>.
 * All matching compares canonical keys after stripping tak_.
 */

const accessSvc = require("./access.service");
const agenciesSvc = require("./agencies.service");
const groupsSvc = require("./groups.service");
const dataSyncSvc = require("./dataSync.service");
const dataPackagesSvc = require("./dataPackages.service");
const packageKind = require("./packageKind.service");
const mutualAidStore = require("./mutualAid.store");
const { packageHash, packageFilename } = require("./common.util");

function canonicalGroupKey(name) {
  let n = String(name || "").trim().toLowerCase();
  if (n.startsWith("tak_")) n = n.slice(4);
  return n.replace(/\s+/g, " ").trim();
}

function takDisplayName(name) {
  return groupsSvc.stripTakPrefix(String(name || "").trim());
}

/** Global admin dropdown: hide internal / LDAP-prefixed TAK group names. */
function isHiddenGlobalAdminGroupName(name) {
  const n = String(name || "").trim();
  if (!n) return true;
  if (n.startsWith("_")) return true;
  const lower = n.toLowerCase();
  if (lower.startsWith("tak_")) return true;
  if (lower.startsWith("cn=")) return true;
  return false;
}

function filterGlobalAdminGroupNames(names) {
  return (Array.isArray(names) ? names : []).filter((n) => !isHiddenGlobalAdminGroupName(n));
}

function isAuthentikAgencyAdminGroupName(name) {
  return /-AgencyAdmin$/i.test(String(name || "").trim());
}

/** Match Groups page visibility for global admins; MA channels remain selectable on Data Sync. */
function filterAuthentikGroupsForGlobalAdminDataSync(authUser, allGroups) {
  const portalHidden = require("./portalHidden.util");
  let filtered = accessSvc.filterGroupsForUser(authUser, allGroups);
  return filtered.filter((g) => !portalHidden.isGroupHidden(g, { includeMutualAid: true }));
}

/**
 * All portal-managed groups for global admin (agency, county, state, global, private agency).
 * Uses Authentik as source of truth; TAK CN display names (no tak_ prefix).
 */
async function getGlobalAdminGroupDisplayNames(authUser) {
  const authentikGroups = await groupsSvc.getGroupsForAuthUser(authUser);
  const visible = filterAuthentikGroupsForGlobalAdminDataSync(authUser, authentikGroups);
  const out = [];
  const seen = new Set();

  for (const g of visible) {
    const authentikName = String(g?.name || "").trim();
    if (!authentikName || isAuthentikAgencyAdminGroupName(authentikName)) continue;
    const display = takDisplayName(authentikName);
    if (!display || display.startsWith("_")) continue;
    if (display.toLowerCase().startsWith("cn=")) continue;
    const key = canonicalGroupKey(display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(display);
  }

  return out;
}

/** Ensure every group referenced by mutual aid appears in the global-admin Data Sync dropdown. */
function mergeMutualAidGroupNames(byKey) {
  const seenNames = new Set();
  for (const item of mutualAidStore.load()) {
    const name = String(item?.groupName || "").trim();
    if (!name) continue;
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);

    const k = canonicalGroupKey(name);
    if (!k || byKey.has(k)) continue;
    byKey.set(k, takDisplayName(name) || name);
  }
}

/**
 * Mutual aid channel groups the user belongs to (from mutual-aid.json groupName / groupId).
 * @returns {Array<{ authentikName, takDisplayName, canonicalKey, agencySuffix, groupPrefix, mutualAid }>}
 */
function resolveMutualAidAllowedGroups(userGroupNames, maRecords) {
  const byKey = new Map();
  const byId = new Map();
  for (const item of Array.isArray(maRecords) ? maRecords : []) {
    const name = String(item?.groupName || "").trim();
    if (!name) continue;
    const canonicalKey = canonicalGroupKey(name);
    if (!canonicalKey) continue;
    const entry = {
      authentikName: name,
      takDisplayName: takDisplayName(name),
      canonicalKey,
      agencySuffix: null,
      groupPrefix: null,
      mutualAid: true,
    };
    byKey.set(canonicalKey, entry);
    const gid = String(item?.groupId || "").trim();
    if (gid) byId.set(gid, entry);
  }
  if (!byKey.size) return [];

  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(userGroupNames) ? userGroupNames : []) {
    const token = String(raw || "").trim();
    if (!token) continue;
    let entry = byKey.get(canonicalGroupKey(token));
    if (!entry && byId.has(token)) entry = byId.get(token);
    if (!entry || seen.has(entry.canonicalKey)) continue;
    seen.add(entry.canonicalKey);
    out.push(entry);
  }
  return out;
}

function getMutualAidAllowedGroupsForUser(authUser) {
  return resolveMutualAidAllowedGroups(authUser?.groups, mutualAidStore.load());
}

/**
 * Unique MA channel groups from records the caller may manage (owner or delegated).
 * @param {Array} maRecords
 * @param {(item: object) => boolean} isManaged
 * @returns {Array<{ authentikName, takDisplayName, canonicalKey, agencySuffix, groupPrefix, mutualAid, managed }>}
 */
function resolveManagedMutualAidGroups(maRecords, isManaged) {
  const byKey = new Map();
  const predicate = typeof isManaged === "function" ? isManaged : () => false;
  for (const item of Array.isArray(maRecords) ? maRecords : []) {
    if (!predicate(item)) continue;
    const name = String(item?.groupName || "").trim();
    if (!name) continue;
    const canonicalKey = canonicalGroupKey(name);
    if (!canonicalKey || byKey.has(canonicalKey)) continue;
    byKey.set(canonicalKey, {
      authentikName: name,
      takDisplayName: takDisplayName(name),
      canonicalKey,
      agencySuffix: null,
      groupPrefix: null,
      mutualAid: true,
      managed: true,
    });
  }
  return Array.from(byKey.values());
}

/**
 * MA channels an agency / multi-agency admin owns or has been delegated —
 * used for Data Sync dropdown + mission access (admins are not group members).
 */
function getManagedMutualAidGroupsForUser(authUser) {
  if (!authUser) return [];
  const access = accessSvc.getAgencyAccess(authUser);
  if (access.isGlobalAdmin) return [];
  // Lazy require avoids circular load with mutualAid.service.
  const mutualAidSvc = require("./mutualAid.service");
  return resolveManagedMutualAidGroups(mutualAidStore.load(), (item) =>
    mutualAidSvc.canViewMutualAid(authUser, item)
  );
}

function entryToGroupName(entry) {
  if (entry == null) return "";
  if (typeof entry === "string") return String(entry).trim();
  if (typeof entry === "object") {
    return String(
      entry.name || entry.groupName || entry.group || entry.title || entry.cn || ""
    ).trim();
  }
  return String(entry).trim();
}

function extractGroupEntries(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== "object") return [];

  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.groups)) return payload.groups;

  const inner = payload.data;
  if (inner && typeof inner === "object" && Array.isArray(inner.groups)) {
    return inner.groups;
  }

  return [];
}

function extractTakGroupNameList(payload) {
  return extractGroupEntries(payload).map(entryToGroupName).filter(Boolean);
}

function extractMissionGroupNames(mission) {
  if (!mission) return [];
  let groups = mission.groups;
  if (typeof groups === "string") {
    groups = parsePackageGroupsField(groups);
  }
  if (!Array.isArray(groups)) return [];
  const names = groups.map(entryToGroupName).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const n of names) {
    const key = canonicalGroupKey(n);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

function missionSingleGroupName(mission) {
  const names = extractMissionGroupNames(mission);
  if (names.length !== 1) return null;
  return names[0];
}

function resolveAssignmentMetaForGroup(rawGroupName) {
  const raw = String(rawGroupName || "").trim();
  if (!raw) {
    return { assignedGroup: null, assignedAgencyName: null };
  }
  const groupDisplay = takDisplayName(raw) || raw;
  const agency = agenciesSvc.findAgencyForGroupName(groupDisplay, agenciesSvc.load());
  const agencyName = agency ? String(agency.name || "").trim() || null : null;
  return {
    assignedGroup: groupDisplay,
    assignedAgencyName: agencyName,
  };
}

function enrichMissionAssignmentMeta(mission) {
  if (!mission || typeof mission !== "object") return mission;
  const groupNames = extractMissionGroupNames(mission);
  if (!groupNames.length) return mission;

  // Resolve through rename aliases so Channels column tracks Authentik renames
  // even when Marti still holds a prior CN briefly (or after a missed propagate).
  let aliasResolve = (n) => takDisplayName(n) || n;
  try {
    const groupRenameAlias = require("./groupRenameAlias.store");
    aliasResolve = (n) => {
      const resolved = groupRenameAlias.resolve(n);
      return takDisplayName(resolved) || resolved || n;
    };
  } catch (_) {}

  const assignedGroups = groupNames.map((n) => aliasResolve(n)).filter(Boolean);
  const displayNames = groupNames.map((n) => aliasResolve(n));
  const single =
    displayNames.length === 1 ? resolveAssignmentMetaForGroup(displayNames[0]) : null;
  return {
    ...mission,
    assignedGroups,
    assignedGroup: single ? single.assignedGroup : null,
    assignedAgencyName: single ? single.assignedAgencyName : null,
  };
}

function enrichMissionListAssignmentMeta(list) {
  return (Array.isArray(list) ? list : []).map(enrichMissionAssignmentMeta);
}

function enrichMissionsPayloadAssignmentMeta(payload) {
  if (Array.isArray(payload)) {
    return payload.map(enrichMissionAssignmentMeta);
  }
  if (payload && typeof payload === "object") {
    if (Array.isArray(payload.data)) {
      return { ...payload, data: payload.data.map(enrichMissionAssignmentMeta) };
    }
    if (Array.isArray(payload.missions)) {
      return { ...payload, missions: payload.missions.map(enrichMissionAssignmentMeta) };
    }
  }
  return payload;
}

function unwrapMission(payload) {
  if (!payload) return null;
  if (payload.data != null) {
    if (Array.isArray(payload.data) && payload.data.length) return payload.data[0];
    if (typeof payload.data === "object" && !Array.isArray(payload.data)) return payload.data;
  }
  if (payload.Mission && typeof payload.Mission === "object") return payload.Mission;
  return payload;
}

/**
 * Agency short name (groupPrefix) for a new mission, from its channels (#277).
 * Only when the agency groups among them belong to exactly one agency;
 * mutual aid and other non-agency channels are ignored. Otherwise "".
 */
function missionAgencyPrefixForGroups(groups, agencies) {
  const list = Array.isArray(agencies) ? agencies : agenciesSvc.load();
  const seen = new Map();
  for (const raw of Array.isArray(groups) ? groups : []) {
    const name = takDisplayName(raw) || String(raw || "").trim();
    if (!name) continue;
    const agency = agenciesSvc.findAgencyForGroupName(name, list);
    const prefix = agenciesSvc.normalizeGroupPrefix(agency?.groupPrefix);
    if (!agency || !prefix) continue;
    seen.set(prefix.toUpperCase(), prefix);
  }
  return seen.size === 1 ? Array.from(seen.values())[0] : "";
}

/**
 * Final name for a new mission: "<groupPrefix> <name>" when the channels belong to
 * one agency, unless the typed name already starts with that prefix.
 * @returns {{ name: string, prefix: string }}
 */
function buildMissionCreateName(name, groups, agencies) {
  const typed = String(name || "").trim();
  const prefix = missionAgencyPrefixForGroups(groups, agencies);
  if (!typed || !prefix) return { name: typed, prefix };
  const upper = typed.toUpperCase();
  const p = prefix.toUpperCase();
  if (
    upper === p ||
    upper.startsWith(p + " ") ||
    upper.startsWith(p + "-") ||
    upper.startsWith(p + "_")
  ) {
    return { name: typed, prefix };
  }
  return { name: `${prefix} ${typed}`, prefix };
}

function takGroupNameAllowed(name, allowedKeySet) {
  if (allowedKeySet === null) return true;
  const key = canonicalGroupKey(name);
  if (!key) return false;
  return allowedKeySet.has(key);
}

/**
 * Agency-specific Authentik groups the user may use for Data Sync.
 * @returns {null} global admin — all groups
 * @returns {Array<{ authentikName, takDisplayName, canonicalKey, agencySuffix, groupPrefix }>}
 */
async function buildAgencyAllowedGroups(authUser) {
  const access = accessSvc.getAgencyAccess(authUser);
  if (access.isGlobalAdmin) return null;

  const authentikGroups = await groupsSvc.getGroupsForAuthUser(authUser);
  const allowedSuffixes = access.allowedAgencySuffixes || [];
  const agencies = agenciesSvc.load();
  const out = [];
  const seenKeys = new Set();

  for (const sfx of allowedSuffixes) {
    const norm = accessSvc.normalizeSuffix(sfx);
    const agency = agencies.find((a) => accessSvc.normalizeSuffix(a?.suffix) === norm);
    if (!agency) continue;
    const gp = String(agency.groupPrefix || "").trim();
    const agencyName = String(agency.name || "").trim();
    if (!agencyName && !gp) continue;
    const filtered = accessSvc.filterAgencySpecificGroupsForDashboard(
      authentikGroups,
      agencyName || gp
    );
    for (const g of filtered) {
      const authentikName = String(g?.name || "").trim();
      if (!authentikName) continue;
      const canonicalKey = canonicalGroupKey(authentikName);
      if (!canonicalKey || seenKeys.has(canonicalKey)) continue;
      seenKeys.add(canonicalKey);
      out.push({
        authentikName,
        takDisplayName: takDisplayName(authentikName),
        canonicalKey,
        agencySuffix: norm,
        groupPrefix: gp,
      });
    }
  }

  return out;
}

/** Map overlay: agency groups plus mutual aid channels the user belongs to. */
const MAP_MISSION_ACCESS = { includeMutualAid: true };

async function getAllowedCanonicalKeySet(authUser, options = {}) {
  const allowed = await buildAgencyAllowedGroups(authUser);
  if (allowed === null) return null;
  const keys = new Set(allowed.map((g) => g.canonicalKey));
  // Owner / delegated MA channels (Data Sync + mission CRUD for agency admins).
  for (const ma of getManagedMutualAidGroupsForUser(authUser)) {
    keys.add(ma.canonicalKey);
  }
  // Optional: MA channels the user belongs to (map overlay).
  if (options.includeMutualAid) {
    for (const ma of getMutualAidAllowedGroupsForUser(authUser)) {
      keys.add(ma.canonicalKey);
    }
  }
  return keys;
}

/**
 * Group names for the create/edit dropdown.
 * Authentik is the source of truth for labels (Groups page spelling).
 * Optional TAK payload is diagnostics-only and must not override Authentik names.
 */
async function resolveGroupsForUser(authUser, takPayload) {
  const access = accessSvc.getAgencyAccess(authUser);
  const takNames = extractTakGroupNameList(takPayload);
  const takByKey = new Map();
  for (const t of takNames) {
    const k = canonicalGroupKey(t);
    if (k && !takByKey.has(k)) takByKey.set(k, t);
  }

  if (access.isGlobalAdmin) {
    const authentikNames = await getGlobalAdminGroupDisplayNames(authUser);
    const byKey = new Map();

    for (const name of authentikNames) {
      const k = canonicalGroupKey(name);
      if (!k) continue;
      byKey.set(k, name);
    }

    const beforeMaMerge = byKey.size;
    mergeMutualAidGroupNames(byKey);

    const groups = Array.from(byKey.values())
      .filter((n) => !String(n || "").trim().toLowerCase().startsWith("cn="))
      .sort((a, b) => a.localeCompare(b));
    return {
      groups,
      debug: {
        scope: "global",
        sourceOfTruth: "authentik",
        authentikGroupCount: authentikNames.length,
        takGroupCount: takNames.length,
        takOnlyIgnoredCount: filterGlobalAdminGroupNames(takNames).filter((t) => {
          const k = canonicalGroupKey(t);
          return k && !byKey.has(k);
        }).length,
        mutualAidGroupsAdded: byKey.size - beforeMaMerge,
        visibleGroupCount: groups.length,
      },
    };
  }

  const allowed = await buildAgencyAllowedGroups(authUser);
  const managedMa = getManagedMutualAidGroupsForUser(authUser);
  const resolved = [];
  const matchDetails = [];
  const seenKeys = new Set();

  const pushGroup = (entry, source) => {
    const chosen = entry.takDisplayName;
    if (!entry.canonicalKey || seenKeys.has(entry.canonicalKey) || !chosen) return;
    seenKeys.add(entry.canonicalKey);
    resolved.push(chosen);
    matchDetails.push({
      authentikName: entry.authentikName,
      takDisplayName: entry.takDisplayName,
      canonicalKey: entry.canonicalKey,
      matchedTakName: takByKey.get(entry.canonicalKey) || null,
      chosenForUi: chosen,
      source,
    });
  };

  for (const ag of allowed) {
    pushGroup(ag, "agency");
  }
  for (const ma of managedMa) {
    pushGroup(ma, "mutual_aid");
  }

  const groups = resolved
    .filter((n) => !String(n || "").trim().toLowerCase().startsWith("cn="))
    .sort((a, b) => a.localeCompare(b));

  return {
    groups,
    debug: {
      scope: "agency",
      sourceOfTruth: "authentik",
      allowedAgencySuffixes: access.allowedAgencySuffixes || [],
      authentikAllowedCount: allowed.length,
      managedMutualAidCount: managedMa.length,
      takGroupCount: takNames.length,
      resolvedGroupCount: groups.length,
      matches: matchDetails,
    },
  };
}

function missionVisibleForAccess(mission, allowedKeySet) {
  const names = extractMissionGroupNames(mission);
  if (!names.length) return false;
  return names.every((g) => takGroupNameAllowed(g, allowedKeySet));
}

function filterMissionsForAccess(missions, allowedKeySet) {
  const list = Array.isArray(missions) ? missions : [];
  return list.filter((m) => missionVisibleForAccess(m, allowedKeySet));
}

function filterMissionsPayload(payload, allowedKeySet) {
  if (allowedKeySet === null) {
    if (Array.isArray(payload)) return filterMissionsForAccess(payload, null);
    if (payload && Array.isArray(payload.data)) {
      return { ...payload, data: filterMissionsForAccess(payload.data, null) };
    }
    return payload;
  }

  if (Array.isArray(payload)) return filterMissionsForAccess(payload, allowedKeySet);
  if (payload && Array.isArray(payload.data)) {
    return { ...payload, data: filterMissionsForAccess(payload.data, allowedKeySet) };
  }
  return payload;
}

function assertGroupAllowed(body, allowedKeySet) {
  if (allowedKeySet === null) return;
  const groups = Array.isArray(body?.groups) ? body.groups : [];
  if (!groups.length) return;
  for (const g of groups) {
    const name = entryToGroupName(g);
    if (!takGroupNameAllowed(name, allowedKeySet)) {
      const err = new Error("Forbidden");
      err.code = "FORBIDDEN";
      throw err;
    }
  }
}

async function assertMissionReadable(authUser, missionName, options = {}) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser, options);
  const raw = await dataSyncSvc.getMission(missionName);
  const mission = unwrapMission(raw);
  if (!missionVisibleForAccess(mission, allowedKeySet)) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    throw err;
  }
  return raw;
}

function parsePackageGroupsField(groupsRaw) {
  const raw = String(groupsRaw || "").trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
}

function extractPackageGroupNames(record) {
  if (!record || typeof record !== "object") return [];
  const raw =
    record.groups != null && record.groups !== ""
      ? record.groups
      : record.Groups != null && record.Groups !== ""
        ? record.Groups
        : record.group != null && record.group !== ""
          ? record.group
          : record.Group;
  if (Array.isArray(raw)) {
    return raw.map(entryToGroupName).filter(Boolean);
  }
  return parsePackageGroupsField(raw);
}

function packageAllowedForAccess(record, allowedKeySet) {
  if (allowedKeySet === null) return true;
  const groups = extractPackageGroupNames(record);
  if (!groups.length) return false;
  return groups.some((g) => takGroupNameAllowed(g, allowedKeySet));
}

function filterFileSyncPackagesForAccess(packages, allowedKeySet) {
  const list = Array.isArray(packages) ? packages : [];
  return list.filter((pkg) => {
    if (!packageKind.isDataSyncRecord(pkg)) return false;
    return packageAllowedForAccess(pkg, allowedKeySet);
  });
}

/** Data Package Manager rows (excludes Data Sync archive/mission file-sync). */
function filterDataPackagesForAccess(packages, allowedKeySet) {
  const list = Array.isArray(packages) ? packages : [];
  return list.filter((pkg) => {
    if (!packageKind.isDataPackageRecord(pkg)) return false;
    return packageAllowedForAccess(pkg, allowedKeySet);
  });
}

async function listFileSyncPackagesForUser(authUser) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);
  const data = await dataPackagesSvc.listDataPackages({});
  const items = filterFileSyncPackagesForAccess(data.items || [], allowedKeySet);
  return {
    items,
    source: data.source || "marti_files_metadata",
  };
}

async function listDataPackagesForUser(authUser) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);
  const data = await dataPackagesSvc.listDataPackages({});
  const items = filterDataPackagesForAccess(data.items || [], allowedKeySet);
  return {
    items,
    source: data.source || "marti_files_metadata",
  };
}

async function assertFileSyncPackageAllowed(authUser, hash) {
  const h = String(hash || "").trim();
  if (!h) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    throw err;
  }
  const data = await listFileSyncPackagesForUser(authUser);
  const record = (data.items || []).find(
    (x) => String(x.hash || "").trim().toLowerCase() === h.toLowerCase()
  );
  if (!record) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    throw err;
  }
  return record;
}

async function assertDataPackageAllowed(authUser, hash, options = {}) {
  const h = String(hash || "").trim();
  if (!h) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    throw err;
  }
  const nameHint = String(
    options.name || options.filename || options.fileName || options.title || ""
  ).trim();
  const data = await listDataPackagesForUser(authUser);
  // Only the user's rows with this exact hash may grant access. pickPackageRecord
  // falls back to another row (any name match, or the first item) when nothing
  // matches the hash, which would let any hash through.
  const want = h.toLowerCase();
  const sameHash = (data.items || []).filter(
    (item) => String(item?.hash || item?.Hash || "").trim().toLowerCase() === want
  );
  const record = sameHash.length
    ? dataPackagesSvc.pickPackageRecord(sameHash, { hash: h, name: nameHint }) || sameHash[0]
    : null;
  if (!record) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    throw err;
  }
  return record;
}

function forbidden() {
  const err = new Error("Forbidden");
  err.code = "FORBIDDEN";
  return err;
}

function recordHash(item) {
  if (!item || typeof item !== "object") return "";
  const v = item.hash || item.Hash || item.contentHash || item.data?.hash || item.data?.Hash;
  return String(v || "").trim().toLowerCase();
}

/**
 * GET /sync/search is TAK's unfiltered result. Global admins see all of it; everyone else
 * only rows whose groups they may use, or whose hash is one of their file-sync packages.
 * Unknown payload shapes return nothing (fail closed).
 */
async function filterSyncSearchPayloadForUser(authUser, payload) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);
  if (allowedKeySet === null) return payload;
  const pkgs = await listFileSyncPackagesForUser(authUser);
  const okHashes = new Set((pkgs.items || []).map(recordHash).filter(Boolean));
  const keep = (row) => packageAllowedForAccess(row, allowedKeySet) || okHashes.has(recordHash(row));
  if (Array.isArray(payload)) return payload.filter(keep);
  if (payload && typeof payload === "object") {
    const out = { ...payload };
    let found = false;
    for (const k of ["data", "results", "items"]) {
      if (Array.isArray(payload[k])) {
        out[k] = payload[k].filter(keep);
        found = true;
      }
    }
    if (found) {
      if (typeof out.resultCount === "number") {
        out.resultCount = (out.results || out.data || out.items || []).length;
      }
      return out;
    }
  }
  return { data: [] };
}

/**
 * GET /sync/content: the hash must be one of the user's file-sync packages, or an item in
 * a mission they can read (the mission is named in `missionName`).
 */
async function assertSyncContentAllowed(authUser, hash, missionName) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);
  if (allowedKeySet === null) return;
  const h = String(hash || "").trim().toLowerCase();
  if (!h) throw forbidden();
  const pkgs = await listFileSyncPackagesForUser(authUser);
  if ((pkgs.items || []).some((x) => recordHash(x) === h)) return;
  const name = String(missionName || "").trim();
  if (!name) throw forbidden();
  const raw = await assertMissionReadable(authUser, name);
  const mission = unwrapMission(raw);
  const contents = mission && Array.isArray(mission.contents) ? mission.contents : [];
  if (!contents.some((c) => recordHash(c) === h)) throw forbidden();
}

/** POST /sync/upload: non-global users must name groups, and every one must be allowed. */
async function assertSyncUploadAllowed(authUser, body) {
  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);
  if (allowedKeySet === null) return;
  let names = [];
  for (const k of Object.keys(body && typeof body === "object" ? body : {})) {
    if (!/^groups?$/i.test(k)) continue;
    const v = body[k];
    const list = Array.isArray(v) ? v : [v];
    for (const x of list) names = names.concat(parsePackageGroupsField(x));
  }
  if (!names.length) throw forbidden();
  for (const n of names) {
    if (!takGroupNameAllowed(n, allowedKeySet)) throw forbidden();
  }
}

function normalizeArchiveName(name) {
  return String(name || "")
    .trim()
    .replace(/\.zip$/i, "")
    .toLowerCase();
}

function normalizePackageKeywords(record) {
  if (Array.isArray(record && record.keywords)) {
    return record.keywords.map((k) => String(k || "").trim()).filter(Boolean);
  }
  const raw =
    record && record.Keywords != null && record.Keywords !== ""
      ? record.Keywords
      : record && record.keyword != null
        ? record.keyword
        : "";
  if (!raw) return [];
  return String(raw)
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

function packageHasKeyword(record, keyword) {
  const target = String(keyword || "").trim().toLowerCase();
  return normalizePackageKeywords(record).some(
    (k) => String(k).trim().toLowerCase() === target
  );
}

function isPermanentDeleteFileSyncRecord(record) {
  return (
    packageKind.isDataSyncRecord(record) ||
    packageHasKeyword(record, packageKind.ARCHIVED_KEYWORD) ||
    packageHasKeyword(record, packageKind.DATA_SYNC_KEYWORD)
  );
}

/** Exact name match only (case-insensitive, optional .zip). No prefix/includes. */
function fileSyncNameMatchesMission(missionName, filename) {
  const want = normalizeArchiveName(missionName);
  const fileKey = normalizeArchiveName(filename);
  if (!want || !fileKey) return false;
  return fileKey === want;
}

function findMatchingFileSyncPackagesForMission(missionName, mission, packages, allowedKeySet, opts) {
  opts = opts || {};
  const broad = !!opts.broad;
  const hashes = new Set();
  const contents = mission && Array.isArray(mission.contents) ? mission.contents : [];
  for (const item of contents) {
    const data = item && item.data ? item.data : item;
    const h = data && (data.hash || data.Hash || data.uid)
      ? String(data.hash || data.Hash || data.uid).trim().toLowerCase()
      : "";
    if (h) hashes.add(h);
  }

  const out = [];
  const seen = new Set();
  for (const pkg of Array.isArray(packages) ? packages : []) {
    const hash = packageHash(pkg).toLowerCase();
    const filename = packageFilename(pkg);
    if (!hash || seen.has(hash)) continue;
    if (!packageAllowedForAccess(pkg, allowedKeySet)) continue;

    let match = false;
    if (hashes.has(hash)) match = true;
    if (fileSyncNameMatchesMission(missionName, filename)) match = true;

    if (!match) continue;
    if (!broad && !isPermanentDeleteFileSyncRecord(pkg)) continue;
    seen.add(hash);
    out.push(pkg);
  }
  return out;
}

async function deleteMatchingFileSyncPackages(missionName, mission, allowedKeySet, opts) {
  const data = await dataPackagesSvc.listDataPackages({});
  const targets = findMatchingFileSyncPackagesForMission(
    missionName,
    mission,
    data.items || [],
    allowedKeySet,
    opts
  );
  let deletedFiles = 0;
  for (const pkg of targets) {
    const hash = packageHash(pkg);
    if (!hash) continue;
    await dataPackagesSvc.deleteDataPackage(hash);
    deletedFiles += 1;
  }
  return deletedFiles;
}

/**
 * Remove a Data Sync mission from live-map geofence action lists.
 * Best-effort: never throws into the mission archive/delete path.
 */
function detachMissionFromGeofences(missionName) {
  const name = String(missionName || "").trim();
  if (!name) return { missionName: "", updatedFences: 0 };
  try {
    const geofenceStore = require("./geofence.store");
    return geofenceStore.removeMissionFromAllFences(name);
  } catch (err) {
    console.warn("[data-sync] geofence mission detach failed:", err?.message || err);
    return { missionName: name, updatedFences: 0 };
  }
}

/**
 * Permanently delete a Data Sync mission (same as Data Sync page delete):
 * remove matching file-sync copies, delete the active mission, then remove
 * the ARCHIVED_MISSION row TAK typically writes on delete.
 *
 * @param {string} missionName
 * @param {{ allowedKeySet?: Set<string>|null }} [opts]
 *   allowedKeySet null = unrestricted (system / global admin).
 */
async function permanentlyDeleteMission(missionName, opts = {}) {
  const name = String(missionName || "").trim();
  if (!name) {
    const err = new Error("Mission name is required.");
    err.code = "INVALID_MISSION_NAME";
    throw err;
  }

  detachMissionFromGeofences(name);

  const allowedKeySet = Object.prototype.hasOwnProperty.call(opts, "allowedKeySet")
    ? opts.allowedKeySet
    : null;

  let mission = null;
  let missionExisted = false;

  try {
    const raw = await dataSyncSvc.getMission(name);
    mission = unwrapMission(raw);
    missionExisted = !!mission;
  } catch (err) {
    const status = err?.response?.status;
    if (status && status !== 404) throw err;
  }

  let deletedFiles = 0;

  // Remove any existing file-sync copies before deleting the active mission.
  deletedFiles += await deleteMatchingFileSyncPackages(name, mission, allowedKeySet, {
    broad: true,
  });

  if (missionExisted) {
    try {
      await dataSyncSvc.deleteMission(name);
    } catch (err) {
      const status = err?.response?.status;
      if (!status || status !== 404) throw err;
    }
  }

  // TAK often writes a new ARCHIVED_MISSION file-sync row when a mission is deleted.
  deletedFiles += await deleteMatchingFileSyncPackages(name, mission, allowedKeySet, {
    broad: true,
  });

  return {
    ok: true,
    missionName: name,
    deletedFiles,
    deletedMission: missionExisted,
  };
}

async function permanentlyDeleteMissionForUser(authUser, missionName) {
  const name = String(missionName || "").trim();
  if (!name) {
    const err = new Error("Mission name is required.");
    err.code = "INVALID_MISSION_NAME";
    throw err;
  }

  const allowedKeySet = await getAllowedCanonicalKeySet(authUser);

  try {
    const raw = await dataSyncSvc.getMission(name);
    const mission = unwrapMission(raw);
    if (mission && !missionVisibleForAccess(mission, allowedKeySet)) {
      const err = new Error("Forbidden");
      err.code = "FORBIDDEN";
      throw err;
    }
  } catch (err) {
    const status = err?.response?.status;
    if (err?.code === "FORBIDDEN") throw err;
    if (status && status !== 404) throw err;
  }

  return permanentlyDeleteMission(name, { allowedKeySet });
}

async function buildAccessDebug(authUser) {
  const access = accessSvc.getAgencyAccess(authUser);
  let takGroupsRaw = [];
  let takError = null;
  try {
    const data = await dataSyncSvc.listGroupsAll();
    takGroupsRaw = extractTakGroupNameList(data);
  } catch (err) {
    takError = err?.message || String(err);
  }

  let missionsRaw = [];
  let missionsError = null;
  try {
    const data = await dataSyncSvc.listMissions({});
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    missionsRaw = list.map((m) => ({
      name: m?.name,
      groups: extractMissionGroupNames(m),
      singleGroup: missionSingleGroupName(m),
      singleGroupKey: canonicalGroupKey(missionSingleGroupName(m) || ""),
    }));
  } catch (err) {
    missionsError = err?.message || String(err);
  }

  const allowed = await buildAgencyAllowedGroups(authUser);
  const allowedKeySet = allowed === null ? null : new Set(allowed.map((g) => g.canonicalKey));
  const mapMissionKeySet = await getAllowedCanonicalKeySet(authUser, MAP_MISSION_ACCESS);
  const mutualAidAllowed = getMutualAidAllowedGroupsForUser(authUser);
  const mutualAidManaged = getManagedMutualAidGroupsForUser(authUser);
  const resolved = await resolveGroupsForUser(authUser, takGroupsRaw);

  let missionFilterPreview = missionsRaw.map((m) => ({
    ...m,
    allowed: takGroupNameAllowed(m.singleGroup || "", allowedKeySet),
    allowedOnMap: takGroupNameAllowed(m.singleGroup || "", mapMissionKeySet),
  }));
  // Non-global callers must not see other agencies' missions or TAK group names.
  if (!access.isGlobalAdmin) {
    missionFilterPreview = missionFilterPreview.filter((m) => m.allowed || m.allowedOnMap);
  }

  return {
    user: {
      username: authUser?.username || null,
      isGlobalAdmin: access.isGlobalAdmin,
      isAgencyAdmin: access.isAgencyAdmin,
      allowedAgencySuffixes: access.allowedAgencySuffixes,
    },
    takGroups: {
      count: access.isGlobalAdmin ? takGroupsRaw.length : 0,
      sample: access.isGlobalAdmin ? takGroupsRaw.slice(0, 20) : [],
      error: takError,
    },
    authentikAllowedGroups: allowed,
    mutualAidAllowedGroups: mutualAidAllowed,
    mutualAidManagedGroups: mutualAidManaged,
    resolvedUiGroups: resolved.groups,
    resolvedDebug: resolved.debug,
    missions: {
      count: missionFilterPreview.length,
      preview: missionFilterPreview,
      error: missionsError,
    },
  };
}

module.exports = {
  filterSyncSearchPayloadForUser,
  assertSyncContentAllowed,
  assertSyncUploadAllowed,
  canonicalGroupKey,
  takDisplayName,
  entryToGroupName,
  extractTakGroupNameList,
  extractMissionGroupNames,
  missionSingleGroupName,
  missionVisibleForAccess,
  resolveAssignmentMetaForGroup,
  enrichMissionAssignmentMeta,
  enrichMissionListAssignmentMeta,
  enrichMissionsPayloadAssignmentMeta,
  buildAgencyAllowedGroups,
  missionAgencyPrefixForGroups,
  buildMissionCreateName,
  MAP_MISSION_ACCESS,
  getMutualAidAllowedGroupsForUser,
  resolveMutualAidAllowedGroups,
  getManagedMutualAidGroupsForUser,
  resolveManagedMutualAidGroups,
  getAllowedCanonicalKeySet,
  resolveGroupsForUser,
  filterMissionsForAccess,
  filterMissionsPayload,
  filterFileSyncPackagesForAccess,
  filterDataPackagesForAccess,
  listFileSyncPackagesForUser,
  listDataPackagesForUser,
  assertFileSyncPackageAllowed,
  assertDataPackageAllowed,
  permanentlyDeleteMission,
  permanentlyDeleteMissionForUser,
  detachMissionFromGeofences,
  extractPackageGroupNames,
  assertGroupAllowed,
  assertMissionReadable,
  unwrapMission,
  takGroupNameAllowed,
  buildAccessDebug,
  isHiddenGlobalAdminGroupName,
  filterGlobalAdminGroupNames,
  normalizeArchiveName,
  fileSyncNameMatchesMission,
  findMatchingFileSyncPackagesForMission,
};
