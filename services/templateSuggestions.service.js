/**
 * Templates page: suggests a template when MIN_USERS or more users on
 * Manual in one agency have exactly the same groups and no template fits them.
 * Dismissing is shared by every admin and lasts; the page keeps those folded away.
 * See docs/internal/users-agencies-groups.md, "Template suggestions".
 */
"use strict";

const crypto = require("crypto");
const directoryRepo = require("./directoryRepo.service");
const agenciesStore = require("./agencies.service");
const settingsSvc = require("./settings.service");
const accessSvc = require("./access.service");
const manageScope = require("./userManageScope.service");
const review = require("./templateReview.service");

const MIN_USERS = 3;
const DISMISSED_KEY = "TEMPLATE_SUGGESTIONS_DISMISSED";
const MAX_DISMISSED = 2000;

const lower = (v) => String(v ?? "").trim().toLowerCase();

const userId = (u) => String(u.uuid || u.id);

function dismissedKeys() {
  try {
    const list = JSON.parse(settingsSvc.get(DISMISSED_KEY, "[]"));
    return Array.isArray(list) ? list.map(String) : [];
  } catch (_) {
    return [];
  }
}

/** Every set the admin may act on, dismissed ones included: [{ key, agency, ids, users }]. */
async function findSets(authUser) {
  const access = accessSvc.getAgencyAccess(authUser);
  const [users, ctx, allGroups] = await Promise.all([
    directoryRepo.listAllLocalUsers({ includeHiddenPrefixes: true, includeGroups: true }),
    review.loadContext(),
    directoryRepo.listAllLocalGroups({ includeHidden: true }),
  ]);
  const adminGroupIds = new Set(
    allGroups.filter((g) => manageScope.isAdminRoleGroupName(g.name)).map((g) => String(g.pk))
  );

  const sets = new Map();
  for (const user of users) {
    if (user.is_active === false || review.isSkipped(user)) continue;
    const agency = lower(user.attributes?.agency || user.agency);
    if (!agency || !accessSvc.isSuffixAllowed(authUser, agency)) continue;
    const current = lower(user.attributes?.current_template || user.current_template);
    if (current && current !== lower(review.MANUAL)) continue;
    const held = (user.groups || []).map(String);
    // A scoped admin must not put other admins on a template they control.
    if (!access.isGlobalAdmin && held.some((id) => adminGroupIds.has(id))) continue;
    const ids = [...new Set(held.filter((id) => ctx.nameById.has(id)))].sort();
    if (!ids.length) continue;
    const key = crypto.createHash("sha256").update(`${agency}|${ids.join("|")}`).digest("hex").slice(0, 16);
    if (!sets.has(key)) sets.set(key, { key, agency, ids, users: [] });
    sets.get(key).users.push(user);
  }

  const taken = (set) =>
    (ctx.byAgency.get(set.agency) || []).some((t) => t.ids.size === set.ids.length && set.ids.every((id) => t.ids.has(id)));
  const active = (set) => {
    const agency = agenciesStore.findAgencyBySuffix(set.agency);
    return !!agency && agenciesStore.isAgencyActive(agency);
  };
  return {
    ctx,
    sets: [...sets.values()].filter((set) => set.users.length >= MIN_USERS && active(set) && !taken(set)),
  };
}

/** Every suggestion, biggest first; `dismissed` marks the ones to fold away. */
async function list(authUser) {
  const { ctx, sets } = await findSets(authUser);
  const dismissed = new Set(dismissedKeys());
  const agencies = agenciesStore.load();
  return sets
    .map((set) => {
      const agency = agenciesStore.findAgencyBySuffix(set.agency);
      return {
        key: set.key,
        dismissed: dismissed.has(set.key),
        agencyName: String(agency.name || set.agency.toUpperCase()),
        agencyColor: review.agencyHex(agency),
        channels: review
          .namesOf(set.ids, ctx)
          .map((name) => review.describeChannel(ctx.groupByName.get(name), agencies))
          .map((c) => (c.agency && c.agency !== agency.name ? `${c.name} (${c.agency})` : c.name)),
        users: set.users.map((u) => ({ id: userId(u), username: u.username, name: u.name || "" })),
        templateNames: (ctx.byAgency.get(set.agency) || []).map((t) => t.name),
      };
    })
    .sort((a, b) => b.users.length - a.users.length || a.agencyName.localeCompare(b.agencyName));
}

async function findOne(authUser, key) {
  const { ctx, sets } = await findSets(authUser);
  const set = sets.find((x) => x.key === String(key || ""));
  if (!set) throw new Error("This suggestion no longer applies. Find suggestions again.");
  return { ctx, set };
}

async function dismiss(authUser, key) {
  const { set } = await findOne(authUser, key);
  const keys = dismissedKeys().filter((k) => k !== set.key);
  settingsSvc.updateSettings({ [DISMISSED_KEY]: JSON.stringify([...keys, set.key].slice(-MAX_DISMISSED)) });
  return { agency: set.agency, users: set.users.length };
}

/** Creates the template and moves the ticked users onto it. Nobody's groups change. */
async function create(authUser, { key, name, userIds }) {
  const { ctx, set } = await findOne(authUser, key);
  const picked = new Set((Array.isArray(userIds) ? userIds : []).map(String));
  if (!picked.size) throw new Error("Select one or more users.");
  const chosen = set.users.filter((u) => picked.has(userId(u)));
  if (!chosen.length) throw new Error("These users changed since you opened this list. Try again.");
  const roles = new Map();
  for (const user of chosen) {
    const role = String(user.attributes?.role || "").trim();
    if (role) roles.set(role, (roles.get(role) || 0) + 1);
  }
  const role = [...roles].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const result = await review.saveNewTemplate({ agencyKey: set.agency, name, ids: set.ids, ctx, source: { role }, users: chosen });

  // The worker puts users with no template name on one that fits (autoFill), so
  // anyone left out is marked Manual or they would land on this one anyway.
  const usersSvc = require("./users.service");
  for (const user of set.users) {
    if (picked.has(userId(user)) || String(user.attributes?.current_template || user.current_template || "").trim()) continue;
    try {
      await usersSvc.enqueueLocalUserAttributePatch(user, { ...user.attributes, current_template: review.MANUAL });
    } catch (err) {
      result.failed.push({ username: String(user.username), error: err?.message || String(err) });
    }
  }
  return { ...result, skipped: picked.size - chosen.length };
}

module.exports = { MIN_USERS, list, dismiss, create };
