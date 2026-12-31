"use strict";

/**
 * Every user must stay in at least one group. Admin-role groups (Global Admin,
 * Agency Admin) grant portal access only, so they don't count.
 * See docs/internal/users-agencies-groups.md, "At least one group".
 */

const directoryRepo = require("./directoryRepo.service");
const authzRoles = require("./authzRoles.service");

const LAST_GROUP_ERROR = "A user must be a member of at least one group / channel.";

function countsAsGroup(group) {
  const name = String(group?.name || "").trim();
  // Same names the Users page treats as internal (isInternalAuthGroupName in views/users.ejs).
  if (!name || /^(tak_)?authentik|agencyadmin/i.test(name)) return false;
  const roles = authzRoles.computePortalRolesFromGroupNames([name]);
  return !(roles.isGlobalAdmin || roles.isAgencyAdmin);
}

/** Any id form (Authentik pk or local uuid) of every group in ids that counts -> one key per group. */
async function loadCountingGroups(ids) {
  const list = [...new Set((ids || []).map((x) => String(x ?? "").trim()).filter(Boolean))];
  const rows = list.length ? await directoryRepo.getGroupsByPks(list) : [];
  const keyByToken = new Map();
  for (const g of rows || []) {
    if (!countsAsGroup(g)) continue;
    const key = String(g.pk ?? g.id);
    for (const t of [g.pk, g.id, g.uuid, g.authentik_pk]) {
      if (t != null && t !== "") keyByToken.set(String(t), key);
    }
  }
  return keyByToken;
}

/** Throws when going from beforeIds to afterIds takes away the user's last group. */
async function assertKeepsOneGroup(beforeIds, afterIds) {
  const before = (beforeIds || []).map(String);
  const after = (afterIds || []).map(String);
  const counting = await loadCountingGroups([...before, ...after]);
  if (before.some((id) => counting.has(id)) && !after.some((id) => counting.has(id))) {
    throw new Error(LAST_GROUP_ERROR);
  }
}

/** Splits userPks into those who may leave groupId and those for whom it is the only group. */
async function splitByLastGroup(groupId, userPks) {
  const pks = (userPks || []).map(String);
  const users = pks.length ? await directoryRepo.getUsersByIds(pks) : [];
  const counting = await loadCountingGroups([groupId, ...users.flatMap((u) => u.groups || [])]);
  const target = counting.get(String(groupId));
  // Leaving an admin-role group never takes away a channel.
  if (!target) return { allowed: pks, kept: [] };

  const keep = new Set();
  for (const u of users) {
    const keys = (u.groups || []).map((id) => counting.get(String(id))).filter(Boolean);
    if (keys.some((k) => k !== target)) continue;
    for (const t of [u.pk, u.id, u.uuid, u.authentik_pk]) if (t != null) keep.add(String(t));
  }
  return { allowed: pks.filter((pk) => !keep.has(pk)), kept: pks.filter((pk) => keep.has(pk)) };
}

module.exports = { LAST_GROUP_ERROR, countsAsGroup, assertKeepsOneGroup, splitByLastGroup };
