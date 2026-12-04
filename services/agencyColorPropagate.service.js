/**
 * Agency colour change → every user of the agency gets the new agency_color.
 * Same shape as the name/abbreviation renames: update the local row and
 * enqueue patch_user with the full merged attributes (Authentik replaces the
 * attributes map), in one transaction so the UI and the outbox agree.
 */

const db = require("./db");
const directoryRepo = require("./directoryRepo.service");
const authentikOutbox = require("./authentikOutbox.service");

async function propagateAgencyColorToUsers(agencySuffix, color) {
  const sfx = String(agencySuffix || "").trim().toLowerCase();
  const c = String(color || "").trim();
  if (!sfx || !c) return { usersUpdated: 0 };

  const rows = await db.withTransaction(async (client) => {
    const updated = await directoryRepo.updateUsersAgencyColorColumn(sfx, c, client);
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

module.exports = { propagateAgencyColorToUsers };
