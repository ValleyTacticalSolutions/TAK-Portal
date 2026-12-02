// services/authGroupsHeader.service.js
"use strict";

/**
 * Group membership for a forward-auth request.
 *
 * X-Authentik-Groups is one string with the group names joined by a separator. A group whose
 * own name contains a separator (`x|authentik Admins`) splits into a group the user is not in,
 * which could be an admin group. New names with `;`, `|` or `,` are refused, but older ones can
 * still exist. While any such group exists in the directory, the header cannot be trusted, so
 * the user's exact group names come from the local directory instead. If the user cannot be
 * found there, they get no groups (no admin rights) rather than the header's split.
 */

const directoryRepo = require("./directoryRepo.service");

const SEPARATOR_RE = /[;|,]/;
const FLAG_TTL_MS = 60 * 1000;
const USER_TTL_MS = 30 * 1000;
const USER_CACHE_MAX = 500;

let flag = { known: false, value: true, at: 0 };
const userCache = new Map();
const warned = new Set();

function splitGroupsHeader(raw) {
  return String(raw || "")
    .split(SEPARATOR_RE)
    .map((g) => String(g || "").trim())
    .filter(Boolean);
}

/** Cached: does any directory group name contain a separator? Unknown counts as yes. */
async function directoryHasSeparatorGroupNames() {
  if (flag.known && Date.now() - flag.at < FLAG_TTL_MS) return flag.value;
  try {
    const value = await directoryRepo.hasGroupNamesWithSeparators();
    flag = { known: true, value: !!value, at: Date.now() };
  } catch (_) {
    // Keep the last known answer; with none yet, assume the header is unsafe.
    if (flag.known) flag.at = Date.now();
  }
  return flag.value;
}

async function directoryGroupsForUser(username, uid) {
  const key = `${String(username || "").toLowerCase()}\u0000${String(uid || "")}`;
  const hit = userCache.get(key);
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.groups;
  let groups = null;
  try {
    const usersSvc = require("./users.service");
    const user = await usersSvc.getLocalUserForAuth({ username, uid });
    if (user) {
      const details = Array.isArray(user.groupDetails) ? user.groupDetails : [];
      groups = details.map((g) => String((g && g.name) || "").trim()).filter(Boolean);
    }
  } catch (_) {
    groups = null;
  }
  if (userCache.size >= USER_CACHE_MAX) userCache.clear();
  userCache.set(key, { groups, at: Date.now() });
  return groups;
}

/**
 * @returns {Promise<{ groups: string[], source: "header" | "directory" | "unresolved" }>}
 */
async function resolveRequestGroups({ username, uid, header }) {
  const headerGroups = splitGroupsHeader(header);
  if (!headerGroups.length) return { groups: [], source: "header" };
  if (!(await directoryHasSeparatorGroupNames())) return { groups: headerGroups, source: "header" };
  const groups = await directoryGroupsForUser(username, uid);
  if (groups) return { groups, source: "directory" };
  const who = String(username || "").toLowerCase();
  if (!warned.has(who)) {
    warned.add(who);
    console.warn(
      `[portal-auth] ${username}: a group name contains ; | or , so the groups header is not trusted, ` +
        "and this user is not in the local directory. Treating them as having no groups. " +
        "Rename the group(s) with those characters to fix."
    );
  }
  return { groups: [], source: "unresolved" };
}

function _resetForTests() {
  flag = { known: false, value: true, at: 0 };
  userCache.clear();
  warned.clear();
}

module.exports = {
  splitGroupsHeader,
  directoryHasSeparatorGroupNames,
  resolveRequestGroups,
  _resetForTests,
};
