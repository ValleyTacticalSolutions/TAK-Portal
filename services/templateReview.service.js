/**
 * Template Review: which users' groups differ from the template they are on,
 * and what an admin can do about it. Nothing here relabels a drifted user on
 * its own; only blank roles / labels are filled in by the worker (autoFill).
 * See docs/internal/users-agencies-groups.md, "Template Review".
 */
"use strict";

const crypto = require("crypto");
const db = require("./db");
const directoryRepo = require("./directoryRepo.service");
const templatesStore = require("./templates.service");
const agenciesStore = require("./agencies.service");
const mutualAidStore = require("./mutualAid.store");
const lastGroupGuard = require("./lastGroupGuard.service");

const MANUAL = "Manual Group Selection";
const DEFAULT_ROLE = "Team Member";
const MAX_PER_REQUEST = 50;
const AUTOFILL_PER_TICK = 200;
const AUTOFILL_RETRY_MS = 24 * 60 * 60 * 1000;

const lower = (v) => String(v ?? "").trim().toLowerCase();
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * How a group / channel is shown: its name without the agency abbreviation, and
 * the full name of the agency that owns it ("" when none does). Pure.
 */
function describeChannel(group, agencies) {
  const name = String(group?.name || "").trim().replace(/^tak_/i, "");
  const owner = agenciesStore.findAgencyForGroup(group, agencies);
  const agency = String(owner?.name || "").trim();
  const prefix = String(owner?.groupPrefix || "").trim();
  if (!agency || !prefix || !name.toLowerCase().startsWith(prefix.toLowerCase())) return { name, agency };
  const rest = name.slice(prefix.length).match(/^\s*-\s*(\S.*)$/);
  return { name: rest ? rest[1] : name, agency };
}

/** Lookup tables for analyzeUser. `groups` = non-hidden groups. Pure. */
function buildContext({ templates, groups, ignoredGroupIds }) {
  const ignored = new Set([...(ignoredGroupIds || [])].map(String));
  const nameById = new Map();
  const groupByName = new Map();
  const idByName = new Map();
  for (const g of groups || []) {
    const id = String(g?.pk ?? "").trim();
    // Admin groups and mutual aid groups are never part of a template.
    if (!id || ignored.has(id) || !lastGroupGuard.countsAsGroup(g)) continue;
    nameById.set(id, String(g.name).trim());
    idByName.set(lower(g.name), id);
    groupByName.set(String(g.name).trim(), g);
  }
  const byAgency = new Map();
  for (const t of templates || []) {
    const sfx = lower(t?.agencySuffix);
    const name = String(t?.name || "").trim();
    if (!sfx || !name) continue;
    const ids = new Set((t.groups || []).map((g) => idByName.get(lower(g))).filter(Boolean));
    if (!byAgency.has(sfx)) byAgency.set(sfx, []);
    byAgency.get(sfx).push({ name, ids, colorOverride: String(t.colorOverride || "").trim() });
  }
  return { nameById, byAgency, groupByName };
}

/**
 * null when nothing is wrong, else { kind, current, suggested, extraIds, missingIds, signature }.
 *   blank    no template saved, groups exactly match one (worker fills it in)
 *   unknown  the saved template no longer exists
 *   drift    groups differ from the saved template
 */
function analyzeUser(user, ctx) {
  const attrs = user?.attributes || {};
  const templates = ctx.byAgency.get(lower(attrs.agency || user?.agency));
  const agency = lower(attrs.agency || user?.agency);
  if (!agency) return null;

  const userIds = new Set((user.groups || []).map(String).filter((id) => ctx.nameById.has(id)));
  const match = (templates || []).find((t) => t.ids.size && sameSet(t.ids, userIds));
  const current = String(attrs.current_template || user.current_template || "").trim();
  const issue = (kind, suggested, extraIds = [], missingIds = []) => ({
    kind,
    current,
    suggested,
    extraIds,
    missingIds,
    signature: crypto
      .createHash("sha256")
      .update(JSON.stringify([kind, current, suggested, [...extraIds].sort(), [...missingIds].sort()]))
      .digest("hex")
      .slice(0, 16),
  });

  if (!current) return match ? issue("blank", match.name) : null;
  if (lower(current) === lower(MANUAL)) return null; // Manual is a valid choice

  const saved = (templates || []).find((t) => t.name === current);
  if (!saved) return issue("unknown", match?.name || MANUAL);
  // Compared with the saved template first, so two templates with the same
  // groups never flag each other's users. No resolvable groups = nothing to compare.
  if (!saved.ids.size || sameSet(saved.ids, userIds)) return null;
  return issue(
    "drift",
    match?.name || MANUAL,
    [...userIds].filter((id) => !saved.ids.has(id)),
    [...saved.ids].filter((id) => !userIds.has(id))
  );
}

function mutualAidGroupIds() {
  return [...mutualAidStore.getMutualAidGroupIdSet(), ...mutualAidStore.getCreatedGroupIdSet()];
}

async function loadContext(templates = templatesStore.load()) {
  return buildContext({
    templates,
    groups: await directoryRepo.listAllLocalGroups({ includeHidden: false }),
    ignoredGroupIds: mutualAidGroupIds(),
  });
}

/** The agency's TAK team color as #rrggbb, "" when it has none. */
function agencyHex(agency) {
  return require("./mapMeta.service").ATAK_TEAM_COLORS_LC[lower(agency?.color)] || "";
}

/** Accounts templates never apply to: service, mutual aid, hidden and integration users. */
function isSkipped(user) {
  const usersSvc = require("./users.service");
  return usersSvc.isUserManagedElsewhere(user) || usersSvc.isIntegrationUser(user);
}

/** Most common set of template-type groups among users: { ids, count }. */
function commonGroups(users, ctx) {
  const sets = new Map();
  for (const user of users) {
    const ids = [...new Set((user.groups || []).map(String).filter((id) => ctx.nameById.has(id)))].sort();
    if (!ids.length) continue;
    const key = ids.join("|");
    const entry = sets.get(key) || { ids, count: 0 };
    entry.count += 1;
    sets.set(key, entry);
  }
  return [...sets.values()].sort((a, b) => b.count - a.count)[0] || { ids: [], count: 0 };
}

const namesOf = (ids, ctx) => [...ids].map((id) => ctx.nameById.get(id)).sort();

/** Users to review, one section per template. */
async function getReview() {
  const usersSvc = require("./users.service");
  const [users, ctx, totals] = await Promise.all([
    directoryRepo.listAllLocalUsers({ includeHiddenPrefixes: true, includeGroups: true }),
    loadContext(),
    directoryRepo.countCurrentTemplateByAgencySuffix(),
  ]);

  const sections = new Map();
  const members = new Map(); // section -> full user rows
  let count = 0;
  for (const user of users) {
    if (isSkipped(user)) continue;
    const issue = analyzeUser(user, ctx);
    if (!issue || issue.kind === "blank") continue;
    count += 1;

    const agency = lower(user.attributes?.agency || user.agency);
    const key = `${agency}|${issue.current}`;
    if (!sections.has(key)) {
      sections.set(key, {
        kind: issue.kind,
        agency,
        agencyName: String(agenciesStore.findAgencyBySuffix(agency)?.name || agency.toUpperCase()),
        agencyColor: agencyHex(agenciesStore.findAgencyBySuffix(agency)),
        template: issue.current,
        total: Number(totals[`${agency}::${lower(issue.current)}`] || 0),
        users: [],
      });
    }
    const section = sections.get(key);
    if (!members.has(section)) members.set(section, []);
    members.get(section).push(user);
    section.users.push({
      id: String(user.uuid || user.id),
      username: user.username,
      name: user.name || "",
      signature: issue.signature,
      suggested: issue.suggested,
      extra: issue.extraIds.map((id) => ctx.nameById.get(id)).sort(),
      missing: issue.missingIds.map((id) => ctx.nameById.get(id)).sort(),
    });
  }

  const out = [...sections.values()];
  for (const section of out) {
    // For "New Template": names already taken, and what a deleted template's users have.
    section.templateNames = (ctx.byAgency.get(section.agency) || []).map((t) => t.name);
    if (section.kind === "unknown") {
      const common = commonGroups(members.get(section), ctx);
      section.common = { groups: namesOf(common.ids, ctx), count: common.count };
    }
    section.total = Math.max(section.total, section.users.length);
    section.users.sort((a, b) => String(a.username).localeCompare(String(b.username)));
  }
  out.sort((a, b) => a.agencyName.localeCompare(b.agencyName) || a.template.localeCompare(b.template));
  // Full group name -> what to show. The full name is still what actions send back.
  const channels = {};
  const agencies = agenciesStore.load();
  const shown = out.flatMap((x) => [x.common?.groups || [], ...x.users.flatMap((u) => [u.extra, u.missing])]).flat();
  for (const name of shown) channels[name] ||= describeChannel(ctx.groupByName.get(name), agencies);
  return { count, sections: out, channels, emailsOn: usersSvc.groupChangeEmailsOn() };
}

/**
 * action: "relabel" (keep groups, change the template name) or "reset" (make
 * one `group`, or every group when left out, match the template).
 * items: [{ id, signature }]. Each user is checked again first; one whose
 * difference changed since the list was opened is skipped, never overwritten.
 */
async function applyReview({ action, items, group }) {
  if (!["relabel", "reset"].includes(action)) throw new Error("Unknown action.");
  const wanted = new Map(
    (Array.isArray(items) ? items : []).map((x) => [String(x?.id || ""), String(x?.signature || "")])
  );
  wanted.delete("");
  if (!wanted.size) throw new Error("Select one or more users.");
  if (wanted.size > MAX_PER_REQUEST) throw new Error(`Select at most ${MAX_PER_REQUEST} users per request.`);

  const usersSvc = require("./users.service");
  const ctx = await loadContext();
  const only = lower(group);
  const wantedGroup = (id) => !only || lower(ctx.nameById.get(id)) === only;
  const users = await directoryRepo.getUsersByIds([...wanted.keys()]);
  const result = { updated: [], skipped: wanted.size - users.length, failed: [] };

  for (const user of users) {
    const id = String(user.uuid || user.id);
    const issue = isSkipped(user) ? null : analyzeUser(user, ctx);
    if (!issue || issue.signature !== wanted.get(id) || (action === "reset" && issue.kind !== "drift")) {
      result.skipped += 1;
      continue;
    }
    try {
      if (action === "relabel") {
        await usersSvc.enqueueLocalUserAttributePatch(
          user,
          usersSvc.withEffectiveAgencyColor({ ...user.attributes, current_template: issue.suggested })
        );
      } else {
        const extra = new Set(issue.extraIds.filter(wantedGroup));
        await usersSvc.setUserGroups(
          id,
          [...user.groups.map(String).filter((g) => !extra.has(g)), ...issue.missingIds.filter(wantedGroup)],
          { currentTemplate: issue.current, preserveMutualAidGroups: true, bulk: true }
        );
      }
      result.updated.push(String(user.username));
    } catch (err) {
      result.failed.push({ username: String(user.username), error: err?.message || String(err) });
    }
  }
  if (result.updated.length) usersSvc.invalidateUsersCache();
  return result;
}

/**
 * New template for the listed users, who are then put on it. Their groups never
 * change, so nobody gains or loses access. What the template holds:
 *   group given   their current template plus (extra) or minus (missing) that group
 *   no group      their template was deleted: what most of them have
 * Anyone with further differences stays in the review, now against the new template.
 * All users in one call: creating the template changes their signatures.
 */
async function createTemplateForUsers({ agency, template, name, group, items }) {
  const agencyKey = lower(agency);
  if (!String(name || "").trim()) throw new Error("Template name is required.");
  agenciesStore.assertAgencyActiveBySuffix(agencyKey);
  const wanted = new Map((Array.isArray(items) ? items : []).map((x) => [String(x?.id || ""), String(x?.signature || "")]));
  wanted.delete("");
  if (!wanted.size) throw new Error("Select one or more users.");

  const usersSvc = require("./users.service");
  const ctx = await loadContext();
  const users = (await directoryRepo.getUsersByIds([...wanted.keys()])).filter((user) => {
    if (isSkipped(user) || lower(user.attributes?.agency || user.agency) !== agencyKey) return false;
    const issue = analyzeUser(user, ctx);
    return issue?.signature === wanted.get(String(user.uuid || user.id)) && issue.current === template;
  });
  if (!users.length) throw new Error("These users changed since you opened this list. Try again.");

  let ids;
  if (group) {
    const saved = (ctx.byAgency.get(agencyKey) || []).find((t) => t.name === template);
    const groupId = [...ctx.nameById].find(([, n]) => lower(n) === lower(group))?.[0];
    if (!saved || !groupId) throw new Error("The template or group / channel no longer exists.");
    ids = new Set(saved.ids);
    if (!ids.delete(groupId)) ids.add(groupId);
  } else {
    ids = new Set(commonGroups(users, ctx).ids);
  }
  const source = templatesStore
    .load()
    .find((t) => lower(t?.agencySuffix) === agencyKey && String(t.name || "").trim() === template);
  const result = await saveNewTemplate({ agencyKey, name, ids, ctx, source, users });
  return { ...result, skipped: wanted.size - users.length };
}

/**
 * Saves a new template and puts `users` on it. Changes only their template
 * name; the caller makes sure the groups fit. source: color override and role.
 */
async function saveNewTemplate({ agencyKey, name, ids, ctx, source, users }) {
  const newName = String(name || "").trim();
  if (!newName) throw new Error("Template name is required.");
  if (lower(newName) === lower(MANUAL)) throw new Error("That name is reserved.");
  const groups = namesOf(ids, ctx);
  if (!groups.length) throw new Error("A template needs at least one group / channel.");
  // No await between reading the list and saving it.
  const templates = templatesStore.load();
  if (templates.some((t) => lower(t?.agencySuffix) === agencyKey && lower(t.name) === lower(newName))) {
    throw new Error("Template already exists for the selected agency");
  }
  const created = {
    name: newName,
    agencySuffix: agencyKey,
    colorOverride: String(source?.colorOverride || ""),
    role: String(source?.role || "").trim() || DEFAULT_ROLE,
    groups,
    isDefault: false,
  };
  templatesStore.save([...templates, created]);

  const usersSvc = require("./users.service");
  const result = { template: created, updated: [], skipped: 0, failed: [] };
  for (const user of users) {
    try {
      await usersSvc.enqueueLocalUserAttributePatch(
        user,
        usersSvc.withEffectiveAgencyColor({ ...user.attributes, current_template: newName })
      );
      result.updated.push(String(user.username));
    } catch (err) {
      result.failed.push({ username: String(user.username), error: err?.message || String(err) });
    }
  }
  usersSvc.invalidateUsersCache();
  return result;
}

/**
 * After a mass assign / unassign: templates that now disagree with their users.
 * Saving such a template would undo the change for them, so the page offers to
 * update the template too. Never throws (the group change already happened).
 */
async function buildTemplateNudges(groupId, action, userPks) {
  try {
    if (!userPks?.length) return [];
    const group = await directoryRepo.getGroupById(groupId);
    if (!group || !lastGroupGuard.countsAsGroup(group)) return [];
    if (mutualAidGroupIds().includes(String(group.pk))) return [];

    const byKey = new Map();
    for (const t of templatesStore.load()) {
      byKey.set(`${lower(t?.agencySuffix)}::${String(t?.name || "").trim()}`, t);
    }
    const affected = new Map();
    for (const u of await directoryRepo.getUsersByIds(userPks)) {
      const key = `${lower(u.attributes?.agency || u.agency)}::${String(u.current_template || "").trim()}`;
      const has = (byKey.get(key)?.groups || []).some((g) => lower(g) === lower(group.name));
      if (byKey.has(key) && has === (action === "remove")) affected.set(key, (affected.get(key) || 0) + 1);
    }
    if (!affected.size) return [];
    const totals = await directoryRepo.countCurrentTemplateByAgencySuffix();
    return [...affected].map(([key, n]) => {
      const t = byKey.get(key);
      const agency = lower(t.agencySuffix);
      const template = String(t.name).trim();
      return {
        action,
        group: group.name,
        agency,
        agencyName: String(agenciesStore.findAgencyBySuffix(agency)?.name || agency.toUpperCase()),
        template,
        users: n,
        total: Math.max(n, Number(totals[`${agency}::${lower(template)}`] || 0)),
      };
    });
  } catch (err) {
    console.warn("[template-review] nudge:", err?.message || err);
    return [];
  }
}

let _filling = false;
const _lastTried = new Map();

/**
 * Worker: users without a role get Team Member, users without a template name
 * get the template their groups exactly match. Blank labels without a match
 * stay blank (shown as Manual). Groups are never touched.
 */
async function autoFill() {
  if (_filling) return { skipped: true };
  _filling = true;
  try {
    if (!(await directoryRepo.directoryInboundReady())) return { waiting: "directory_sync" };
    const r = await db.query(
      `SELECT u.id FROM users u
       WHERE u.pending_delete = false
         AND u.authentik_pk IS NOT NULL
         AND (COALESCE(NULLIF(btrim(u.role), ''), btrim(u.attributes->>'role'), '') = ''
           OR COALESCE(NULLIF(btrim(u.current_template), ''), btrim(u.attributes->>'current_template'), '') = '')
         AND NOT EXISTS (SELECT 1 FROM authentik_outbox o WHERE o.entity_id = u.id)`
    );
    // A write Authentik keeps refusing is reverted; don't requeue it every tick.
    const now = Date.now();
    const ids = r.rows
      .map((x) => String(x.id))
      .filter((id) => now - (_lastTried.get(id) || 0) > AUTOFILL_RETRY_MS);
    if (!ids.length) return { roles: 0, templates: 0 };

    const usersSvc = require("./users.service");
    // Templates are edited in the web process; the worker's cache is stale.
    const t = await db.query("SELECT name, agency_suffix, color_override, groups FROM agency_templates");
    const ctx = await loadContext(
      t.rows.map((x) => ({
        name: x.name,
        agencySuffix: x.agency_suffix,
        colorOverride: x.color_override,
        groups: x.groups || [],
      }))
    );

    const filled = { roles: [], templates: [] };
    let writes = 0;
    for (const user of await directoryRepo.getUsersByIds(ids)) {
      if (writes >= AUTOFILL_PER_TICK) break;
      if (isSkipped(user)) continue;
      const patch = {};
      if (!String(user.attributes.role || "").trim()) patch.role = DEFAULT_ROLE;
      const issue = analyzeUser(user, ctx);
      if (issue?.kind === "blank") {
        patch.current_template = issue.suggested;
        const tpl = ctx.byAgency.get(lower(user.attributes.agency)).find((x) => x.name === issue.suggested);
        if (tpl.colorOverride) patch.agency_color = tpl.colorOverride;
      }
      if (!Object.keys(patch).length) continue;
      _lastTried.set(String(user.id), now);
      writes += 1;
      try {
        await usersSvc.enqueueLocalUserAttributePatch(user, { ...user.attributes, ...patch });
        if (patch.role) filled.roles.push(user.username);
        if (patch.current_template) filled.templates.push(user.username);
      } catch (err) {
        console.warn(`[template-review] auto-fill ${user.username}:`, err?.message || err);
      }
    }

    const out = { roles: filled.roles.length, templates: filled.templates.length };
    if (out.roles || out.templates) {
      console.log(`[template-review] auto-fill: ${out.roles} roles, ${out.templates} template names`);
      require("./auditLog.service").logEvent({
        action: "AUTO_FILL_USER_ROLE_TEMPLATE",
        targetType: "user",
        targetId: "bulk",
        details: {
          ...out,
          defaultRole: DEFAULT_ROLE,
          roleUsers: filled.roles.slice(0, 100),
          templateUsers: filled.templates.slice(0, 100),
        },
      });
    }
    return out;
  } finally {
    _filling = false;
  }
}

module.exports = {
  agencyHex,
  isSkipped,
  loadContext,
  namesOf,
  saveNewTemplate,
  createTemplateForUsers,
  describeChannel,
  MANUAL,
  MAX_PER_REQUEST,
  buildContext,
  analyzeUser,
  loadContext,
  getReview,
  applyReview,
  buildTemplateNudges,
  autoFill,
};
