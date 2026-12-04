/**
 * Agency colour change (or a template colour override change) → every user of
 * the agency gets the colour they should carry (see effectiveAgencyColor).
 * Same shape as the name/abbreviation renames: update the local row and
 * enqueue patch_user with the full merged attributes (Authentik replaces the
 * attributes map), in one transaction so the UI and the outbox agree.
 */

const db = require("./db");
const directoryRepo = require("./directoryRepo.service");
const authentikOutbox = require("./authentikOutbox.service");
const templatesStore = require("./templates.service");

const MANUAL = "manual group selection";

/**
 * Template colour overrides of one agency: lower-cased template name → colour.
 * A user on such a template carries the override as agency_color; on Manual
 * Group Selection (or a template without an override) the agency colour.
 */
function templateColorOverrides(agencySuffix) {
  const sfx = String(agencySuffix || "").trim().toLowerCase();
  const out = {};
  if (!sfx) return out;
  let all = [];
  try {
    all = templatesStore.load() || [];
  } catch (_) {
    return out;
  }
  for (const t of all) {
    if (String(t?.agencySuffix || "").trim().toLowerCase() !== sfx) continue;
    const name = String(t?.name || "").trim().toLowerCase();
    const color = String(t?.colorOverride || "").trim();
    if (name && name !== MANUAL && color) out[name] = color;
  }
  return out;
}

/** agency_color a user should carry: template override, else the agency colour. */
function effectiveAgencyColor(agencyColor, currentTemplate, overrides) {
  const name = String(currentTemplate || "").trim().toLowerCase();
  const o = name && name !== MANUAL && overrides ? overrides[name] : "";
  return String(o || agencyColor || "").trim();
}

async function propagateAgencyColorToUsers(agencySuffix, color, opts = {}) {
  const sfx = String(agencySuffix || "").trim().toLowerCase();
  const c = String(color || "").trim();
  if (!sfx || !c) return { usersUpdated: 0 };
  const overrides = opts.overrides || templateColorOverrides(sfx);

  const rows = await db.withTransaction(async (client) => {
    const updated = await directoryRepo.updateUsersAgencyColorColumn(sfx, c, client, overrides);
    for (const row of updated) {
      // Not in Authentik yet (pending create): the local row is enough.
      if (!row.authentik_pk) continue;
      await authentikOutbox.enqueue(
        {
          kind: "patch_user",
          entityType: "user",
          entityId: row.id,
          authentikPk: row.authentik_pk,
          username: row.username,
          payload: {
            authentikPk: row.authentik_pk,
            patch: { attributes: row.attributes },
          },
        },
        client
      );
    }
    return updated;
  });

  if (rows.length) {
    try {
      require("./users.service").invalidateUsersCache();
    } catch (_) {}
  }
  return { usersUpdated: rows.length };
}

module.exports = {
  propagateAgencyColorToUsers,
  templateColorOverrides,
  effectiveAgencyColor,
};
