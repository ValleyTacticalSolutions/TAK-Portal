const api = require("./authentik");
const db = require("./db");
const { getInt } = require("./env");
const outbox = require("./authentikOutbox.service");
const repo = require("./directoryRepo.service");
const takGroupRefresh = require("./takGroupRefresh.service");
const ldapReload = require("./ldapCacheReload.service");
const { extractUserColumns, extractGroupColumns, membershipHash } = require("./userAttributes.util");
const agenciesStore = require("./agencies.service");
const { parseAuthentikLastLogin } = require("./userLoginStatus.service");
const {
  usernameMatchesHiddenPrefix,
  markHiddenAttributes,
} = require("./portalHidden.util");

let _snapshotRunning = false;
let _backupPause = 0;

function pauseInboundSnapshot() {
  _backupPause += 1;
}

function resumeInboundSnapshot() {
  _backupPause = Math.max(0, _backupPause - 1);
}

function pageSize() {
  return getInt("AUTHENTIK_USER_PAGE_SIZE", 500) || 500;
}

async function paginateAuthentik(path, paramsBase = {}) {
  const all = [];
  let page = 1;
  let hasNext = true;
  const size = pageSize();
  while (hasNext) {
    const params = { ...paramsBase, page, page_size: size };
    const res = await api.get(path, { params });
    const data = res?.data || {};
    const results = Array.isArray(data.results) ? data.results : [];
    all.push(...results);
    const pagination = data.pagination || {};
    if (pagination && pagination.next) {
      page = pagination.next;
      hasNext = true;
    } else {
      hasNext = false;
    }
  }
  return all;
}

async function setDirectoryError(message) {
  await db.query(
    `UPDATE directory_sync SET last_error = $1, last_started_at = COALESCE(last_started_at, now()) WHERE id = 1`,
    [message ? String(message).slice(0, 2000) : null]
  );
}

async function getDirectorySyncStatus() {
  const r = await db.query("SELECT * FROM directory_sync WHERE id = 1");
  const row = r.rows[0] || {};
  return {
    ok: !row.last_error,
    lastError: row.last_error || null,
    lastSuccessAt: row.last_success_at || null,
    completed: !!row.completed,
  };
}

async function revertDeadLetter(row) {
  const kind = String(row.kind || "");
  const entityId = row.entity_id;
  try {
    if (kind === "create_user" && entityId) {
      await repo.deleteLocalUser(entityId);
    } else if (kind === "create_group" && entityId) {
      await repo.deleteLocalGroup(entityId);
    } else if (kind === "delete_user" && entityId) {
      await db.query("UPDATE users SET pending_delete = false, sync_status = 'ok' WHERE id = $1", [entityId]);
    } else if (kind === "delete_group" && entityId) {
      await db.query("UPDATE groups SET pending_delete = false, sync_status = 'ok' WHERE id = $1", [entityId]);
    }
  } catch (e) {
    console.warn("[outbox] revert failed:", kind, e?.message || e);
  }
  const label = row.username || entityId || row.authentik_pk || row.id;
  await setDirectoryError(`Authentik could not apply ${kind} for ${label}: ${row.last_error || "unknown error"}`);
}

async function sendOnboardingEmail(user, groups, hasPassword) {
  try {
    const usersSvc = require("./users.service");
    await usersSvc.emailUserCreated({ user, groups, hasPassword });
  } catch (e) {
    console.error("[EMAIL] user creation notice failed:", e?.message || e);
  }
}

function formatOutboxError(err) {
  const status = Number(err?.response?.status || 0);
  const base = err?.message || String(err);
  if (!status) return base;
  let detail = "";
  try {
    const data = err?.response?.data;
    detail = typeof data === "string" ? data : JSON.stringify(data);
  } catch (_) {
    detail = "";
  }
  detail = String(detail || "").trim().slice(0, 500);
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}: ${base}`;
}

function responseDetailText(err) {
  try {
    const data = err?.response?.data;
    return typeof data === "string" ? data : JSON.stringify(data || "");
  } catch (_) {
    return "";
  }
}

/**
 * Map outbox group tokens to Authentik group pks that are safe to PATCH.
 * Local group UUIDs without authentik_pk must never be sent (Authentik 2024+ also uses UUIDs,
 * so isAuthentikPkToken alone cannot distinguish them).
 */
async function resolveSyncedAuthentikGroupPks(tokens) {
  const list = [
    ...new Set((Array.isArray(tokens) ? tokens : []).map((x) => String(x).trim()).filter(Boolean)),
  ];
  if (!list.length) return [];
  const groups = await repo.getGroupsByPks(list);
  const pks = [];
  const matchedLocal = new Set();
  for (const g of groups) {
    const ak = g.authentik_pk != null ? String(g.authentik_pk).trim() : "";
    if (!ak) continue;
    pks.push(ak);
    matchedLocal.add(ak);
    if (g.uuid || g.id) matchedLocal.add(String(g.uuid || g.id).trim());
    if (g.pk != null) matchedLocal.add(String(g.pk).trim());
  }
  // Legacy integer Authentik pks may not be in the local directory yet.
  for (const t of list) {
    if (/^\d+$/.test(t) && !matchedLocal.has(t)) pks.push(t);
  }
  return [...new Set(pks)];
}

async function persistUserAuthentikPk(entityId, pk) {
  if (!entityId || pk == null || pk === "") return;
  // Enrollment waits for LDAP from here (#345). The reload shortens this; if it never runs,
  // the outpost's own 5-minute refresh has the user by then.
  await db.query(
    `UPDATE users SET authentik_pk = $2, sync_status = 'ok', updated_at = now(),
       ldap_ready_at = now() + interval '5 minutes' WHERE id = $1`,
    [entityId, pk]
  );
}

async function findAuthentikUserByUsername(username) {
  const uname = String(username || "").trim();
  if (!uname) return null;
  try {
    const res = await api.get("/core/users/", {
      params: { username: uname, include_groups: true, page_size: 20 },
    });
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    const exact = results.find(
      (u) => String(u.username || "").toLowerCase() === uname.toLowerCase()
    );
    if (exact) return exact;
  } catch (_) {}
  try {
    const res = await api.get("/core/users/", {
      params: { search: uname, include_groups: true, page_size: 50 },
    });
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return (
      results.find((u) => String(u.username || "").toLowerCase() === uname.toLowerCase()) || null
    );
  } catch (_) {
    return null;
  }
}

async function findAuthentikGroupByName(name) {
  const n = String(name || "").trim();
  if (!n) return null;
  try {
    const res = await api.get("/core/groups/", {
      params: { name: n, include_users: false, page_size: 20 },
    });
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    const exact = results.find((g) => String(g.name || "").toLowerCase() === n.toLowerCase());
    if (exact) return exact;
  } catch (_) {}
  try {
    const res = await api.get("/core/groups/", {
      params: { search: n, include_users: false, page_size: 50 },
    });
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return results.find((g) => String(g.name || "").toLowerCase() === n.toLowerCase()) || null;
  } catch (_) {
    return null;
  }
}

async function handleOutboxRow(row) {
  const payload = outbox.decryptPayload(row.payload || {});
  const kind = String(row.kind || "");

  if (kind === "create_user") {
    const body = {
      username: payload.username,
      email: payload.email || "",
      name: payload.name,
      is_active: payload.is_active !== false,
      attributes: payload.attributes || {},
    };
    if (payload.path) body.path = payload.path;

    let created = null;
    let pk = row.authentik_pk || payload.authentikPk || null;
    // Outbox row may still have null pk after an earlier attempt that created the Authentik user.
    if (!pk && row.entity_id) {
      try {
        const r = await db.query(`SELECT authentik_pk FROM users WHERE id = $1`, [row.entity_id]);
        const existingPk = r.rows[0]?.authentik_pk;
        if (existingPk != null && String(existingPk).trim() !== "") pk = existingPk;
      } catch (_) {}
    }
    if (!pk) {
      try {
        const res = await api.post("/core/users/", body);
        created = res.data;
        pk = created.pk;
      } catch (err) {
        const status = Number(err?.response?.status || 0);
        const detail = responseDetailText(err);
        if (status === 400 && /unique|already exists|username/i.test(detail)) {
          const existing = await findAuthentikUserByUsername(payload.username);
          if (!existing?.pk) throw err;
          pk = existing.pk;
          created = existing;
        } else {
          throw err;
        }
      }
    } else {
      try {
        const fresh = await api.get(`/core/users/${pk}/`);
        created = fresh.data;
      } catch (_) {
        created = { pk, username: payload.username, email: payload.email, name: payload.name };
      }
    }

    // Persist pk immediately so retries / later jobs (set_password) do not re-POST create.
    await persistUserAuthentikPk(row.entity_id, pk);

    if (payload.password) {
      await api.post(`/core/users/${pk}/set_password/`, { password: payload.password });
    }
    const groupPks = await resolveSyncedAuthentikGroupPks(payload.groupPks);
    if (groupPks.length) {
      await api.patch(`/core/users/${pk}/`, { groups: groupPks });
    }
    if (payload.sendOnboardingEmail) {
      let user = created;
      try {
        const fresh = await api.get(`/core/users/${pk}/`);
        user = fresh.data;
      } catch (_) {}
      const groups = [];
      if (groupPks.length) {
        const found = await repo.getGroupsByPks(groupPks);
        groups.push(...found);
      }
      // Do not block outbox completion on SMTP; pending-request UX waits on this row.
      void sendOnboardingEmail(user, groups, !!payload.password);
    }
    return;
  }

  if (kind === "set_password") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (!pk) throw new Error("No authentik pk for set_password");
    await api.post(`/core/users/${pk}/set_password/`, { password: payload.password });
    return;
  }

  if (kind === "patch_user") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (!pk) throw new Error("No authentik pk for patch_user");
    const body = { ...(payload.patch || {}) };
    await api.patch(`/core/users/${pk}/`, body);
    if (row.entity_id) {
      await db.query(`UPDATE users SET sync_status = 'ok', updated_at = now() WHERE id = $1`, [row.entity_id]);
    }
    return;
  }

  if (kind === "set_groups") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (!pk) throw new Error("No authentik pk for set_groups");
    const requested = (payload.groupPks || []).map(String).filter(Boolean);
    const groupPks = await resolveSyncedAuthentikGroupPks(requested);
    if (requested.length && !groupPks.length) {
      throw new Error(
        "No synced Authentik group pks for set_groups (groups may still be pending create_group)"
      );
    }
    // setUserGroups puts the user's new attributes (current_template, agency_color) in
    // payload.patch. Send them in the same PATCH, or Authentik keeps the old template and
    // the next inbound snapshot reverts the local row.
    const attrs = payload.patch && payload.patch.attributes;
    const body = { groups: groupPks };
    if (attrs && typeof attrs === "object") body.attributes = attrs;
    await api.patch(`/core/users/${pk}/`, body);
    if (row.entity_id) {
      await db.query(`UPDATE users SET sync_status = 'ok', updated_at = now() WHERE id = $1`, [row.entity_id]);
    }
    return;
  }

  if (kind === "delete_user") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (pk) {
      try {
        await api.delete(`/core/users/${pk}/`);
      } catch (err) {
        // Already gone in Authentik (e.g. deleted outside the portal).
        if (Number(err?.response?.status || 0) !== 404) throw err;
      }
    }
    if (row.entity_id) await repo.deleteLocalUser(row.entity_id);
    return;
  }

  if (kind === "create_group") {
    const body = { name: payload.name, attributes: payload.attributes || {} };
    let pk = row.authentik_pk || payload.authentikPk || null;
    if (!pk && row.entity_id) {
      try {
        const r = await db.query(`SELECT authentik_pk FROM groups WHERE id = $1`, [row.entity_id]);
        const existingPk = r.rows[0]?.authentik_pk;
        if (existingPk != null && String(existingPk).trim() !== "") pk = existingPk;
      } catch (_) {}
    }
    if (!pk) {
      try {
        const res = await api.post("/core/groups/", body);
        pk = res.data.pk;
      } catch (err) {
        const status = Number(err?.response?.status || 0);
        const detail = responseDetailText(err);
        if (status === 400 && /already exists|unique|name/i.test(detail)) {
          const existing = await findAuthentikGroupByName(payload.name);
          if (!existing?.pk) throw err;
          pk = existing.pk;
        } else {
          throw err;
        }
      }
    }
    if (row.entity_id) {
      // Duplicate local row for a name already synced under another groups row:
      // adopting the pk hits groups_authentik_pk_key and retried for ~1h (#141).
      // Drop this orphan and finish the outbox job successfully.
      try {
        const owner = await db.query(
          `SELECT id FROM groups
           WHERE authentik_pk = $1 AND id <> $2::uuid
           LIMIT 1`,
          [String(pk), row.entity_id]
        );
        if (owner.rows[0]) {
          await repo.deleteLocalGroup(row.entity_id);
          return;
        }
        await db.query(
          `UPDATE groups SET authentik_pk = $2, sync_status = 'ok', updated_at = now() WHERE id = $1`,
          [row.entity_id, pk]
        );
      } catch (err) {
        const msg = String(err?.message || err || "");
        if (/groups_authentik_pk_key|unique/i.test(msg)) {
          await repo.deleteLocalGroup(row.entity_id);
          return;
        }
        throw err;
      }
    }
    return;
  }

  if (kind === "patch_group") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (!pk) throw new Error("No authentik pk for patch_group");
    await api.patch(`/core/groups/${pk}/`, payload.patch || {});
    if (row.entity_id) {
      await db.query(`UPDATE groups SET sync_status = 'ok', updated_at = now() WHERE id = $1`, [row.entity_id]);
    }
    return;
  }

  if (kind === "delete_group") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (pk) {
      try {
        await api.delete(`/core/groups/${pk}/`);
      } catch (err) {
        // Already gone in Authentik (e.g. deleted outside the portal).
        if (Number(err?.response?.status || 0) !== 404) throw err;
      }
    }
    if (row.entity_id) await repo.deleteLocalGroup(row.entity_id);
    return;
  }

  if (kind === "add_members" || kind === "remove_members") {
    const pk = row.authentik_pk || payload.authentikPk;
    if (!pk) throw new Error("No authentik pk for membership change");
    const users = [
      ...new Set(
        (Array.isArray(payload.userPks) ? payload.userPks : [])
          .map((x) => String(x || "").trim())
          .filter(Boolean)
      ),
    ];
    const path = kind === "add_members" ? "add_user" : "remove_user";
    for (const userPk of users) {
      const body = { pk: /^\d+$/.test(userPk) ? Number(userPk) : userPk };
      try {
        await api.post(`/core/groups/${pk}/${path}/`, body);
      } catch (err) {
        const status = Number(err?.response?.status || 0);
        // Already absent on Authentik; local membership was already removed.
        if (kind === "remove_members" && (status === 404 || status === 400)) continue;
        throw err;
      }
    }
    return;
  }

  throw new Error(`Unknown outbox kind: ${kind}`);
}

/**
 * Usernames whose TAK groups change when this row is applied. Call before handling the row:
 * delete_group removes the local memberships. Never throws; the TAK refresh is best effort.
 */
async function usernamesWithGroupChange(row) {
  try {
    const kind = String(row.kind || "");
    const payload = row.payload || {};
    // create_user: they may have signed in before LDAP had their groups (#345).
    if ((kind === "set_groups" || kind === "create_user") && row.username) return [row.username];
    let userPks = [];
    if (kind === "set_groups") {
      userPks = [row.entity_id];
    } else if (kind === "add_members" || kind === "remove_members") {
      userPks = payload.userPks;
    } else if (kind === "delete_group" || (kind === "patch_group" && payload.refreshMembers)) {
      userPks = await repo.getGroupMemberPks(row.entity_id);
    }
    if (!userPks?.length) return [];
    return (await repo.getUsersByIds(userPks)).map((u) => u.username);
  } catch (e) {
    console.warn("[tak-group-refresh] user lookup failed:", e?.message || e);
    return [];
  }
}

async function drainOutbox() {
  if (_backupPause > 0) return;
  const batch = await outbox.claimBatch(20);
  for (const row of batch) {
    try {
      const regrouped = await usernamesWithGroupChange(row);
      await handleOutboxRow(row);
      if (ldapReload.changesLdap(row)) ldapReload.queueReload(row.kind === "create_user" ? row.username : "");
      takGroupRefresh.queueRefresh(regrouped);
      await outbox.deleteRow(row.id);
    } catch (e) {
      const attempts = Number(row.attempts || 0) + 1;
      const msg = formatOutboxError(e);
      console.warn(`[outbox] ${row.kind} id=${row.id} attempt ${attempts}:`, msg);
      if (attempts >= 20) {
        row.last_error = msg;
        await revertDeadLetter(row);
        await outbox.deleteRow(row.id);
      } else {
        await outbox.markAttempt(row.id, msg, attempts);
      }
    }
  }
  return batch.length;
}

async function upsertAuthentikUser(akUser, pending, groupUuidByPk) {
  const pk = akUser.pk;
  const username = String(akUser.username || "").trim();
  if (!username) return;
  if (pending.byPk.has(String(pk)) || pending.byUsername.has(username.toLowerCase())) {
    return;
  }
  // Keep built-in hide prefixes (e.g. ak-outpost*) stamped locally so inbound
  // sync cannot resurface them after USERS_HIDDEN_PREFIXES was cleared.
  let attrs =
    akUser.attributes && typeof akUser.attributes === "object"
      ? { ...akUser.attributes }
      : {};
  if (usernameMatchesHiddenPrefix(username)) {
    attrs = markHiddenAttributes(attrs);
  }
  const cols = extractUserColumns(attrs, akUser);
  const hasGroupsField = Array.isArray(akUser.groups);
  const groupPks = hasGroupsField ? akUser.groups.map(String) : [];
  const hash = hasGroupsField ? membershipHash(groupPks) : null;
  const existing = await db.query(
    `SELECT id, groups_hash FROM users WHERE authentik_pk = $1 OR lower(username) = lower($2) LIMIT 1`,
    [pk, username]
  );
  const priorHash = existing.rows[0] ? String(existing.rows[0].groups_hash || "") : "";
  await db.query(
    `INSERT INTO users (
      authentik_pk, username, name, email, is_active, is_superuser, path, type, attributes,
      agency, agency_name, agency_abbreviation, agency_color, badge_number, role,
      radio_callsign, current_template, created_template, created_at_attr, created_method,
      created_by_username, created_by_display_name, mutual_aid, mutual_aid_type, mutual_aid_group,
      integration_type, integration_scope, integration_title, tak_integration_group, state, county,
      tak_portal_hidden, last_login, groups_hash, agency_id, sync_status, pending_delete, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,
      $10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,
      $32, $33::timestamptz, $34, $35,'ok', false, now()
    )
    ON CONFLICT (username) DO UPDATE SET
      authentik_pk = EXCLUDED.authentik_pk,
      name = EXCLUDED.name,
      email = EXCLUDED.email,
      is_active = EXCLUDED.is_active,
      last_login = COALESCE(EXCLUDED.last_login, users.last_login),
      is_superuser = EXCLUDED.is_superuser,
      path = EXCLUDED.path,
      type = EXCLUDED.type,
      attributes = EXCLUDED.attributes,
      agency = EXCLUDED.agency,
      agency_name = EXCLUDED.agency_name,
      agency_abbreviation = EXCLUDED.agency_abbreviation,
      agency_color = EXCLUDED.agency_color,
      agency_id = EXCLUDED.agency_id,
      badge_number = EXCLUDED.badge_number,
      role = EXCLUDED.role,
      radio_callsign = EXCLUDED.radio_callsign,
      current_template = EXCLUDED.current_template,
      created_template = EXCLUDED.created_template,
      created_at_attr = EXCLUDED.created_at_attr,
      created_method = EXCLUDED.created_method,
      created_by_username = EXCLUDED.created_by_username,
      created_by_display_name = EXCLUDED.created_by_display_name,
      mutual_aid = EXCLUDED.mutual_aid,
      mutual_aid_type = EXCLUDED.mutual_aid_type,
      mutual_aid_group = EXCLUDED.mutual_aid_group,
      integration_type = EXCLUDED.integration_type,
      integration_scope = EXCLUDED.integration_scope,
      integration_title = EXCLUDED.integration_title,
      tak_integration_group = EXCLUDED.tak_integration_group,
      state = EXCLUDED.state,
      county = EXCLUDED.county,
      tak_portal_hidden = EXCLUDED.tak_portal_hidden,
      sync_status = 'ok',
      pending_delete = false,
      updated_at = now()`,
    [
      pk, username, akUser.name || null, akUser.email || null, akUser.is_active !== false,
      !!akUser.is_superuser, akUser.path || null, akUser.type || null, JSON.stringify(attrs),
      cols.agency, cols.agency_name, cols.agency_abbreviation, cols.agency_color, cols.badge_number, cols.role,
      cols.radio_callsign, cols.current_template, cols.created_template, cols.created_at_attr, cols.created_method,
      cols.created_by_username, cols.created_by_display_name, cols.mutual_aid, cols.mutual_aid_type, cols.mutual_aid_group,
      cols.integration_type, cols.integration_scope, cols.integration_title, cols.tak_integration_group, cols.state, cols.county,
      !!cols.tak_portal_hidden,
      parseAuthentikLastLogin(akUser.last_login),
      hash || priorHash || null,
      cols.agency_id,
    ]
  );
  if (!hasGroupsField) return;
  const local = await db.query("SELECT id, groups_hash FROM users WHERE authentik_pk = $1", [pk]);
  const localId = local.rows[0]?.id;
  if (!localId) return;
  const uuids = [];
  for (const gpk of groupPks) {
    const uuid = groupUuidByPk && groupUuidByPk.get(String(gpk));
    if (uuid) uuids.push(uuid);
  }
  if (priorHash && priorHash === hash) {
    const existingMembers = await db.query(
      `SELECT COUNT(*)::int AS n FROM group_members WHERE user_id = $1`,
      [localId]
    );
    if (Number(existingMembers.rows[0]?.n || 0) === uuids.length) return;
  }
  await repo.replaceUserMembershipsFromUuids(localId, uuids, hash);
}

async function upsertAuthentikGroup(akGroup, pending) {
  const pk = akGroup.pk;
  const name = String(akGroup.name || "").trim();
  if (!name) return;
  if (pending.byPk.has(String(pk))) return;
  const attrs = akGroup.attributes || {};
  const cols = extractGroupColumns(attrs);
  await db.query(
    `INSERT INTO groups (
      authentik_pk, name, cn, description, is_superuser, parent_pk, num_pk, attributes,
      created_type, created_type_detail, created_at_attr, created_by_username, created_by_display_name,
      is_private, tak_portal_hidden,
      sync_status, pending_delete, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,'ok', false, now()
    )
    ON CONFLICT (authentik_pk) DO UPDATE SET
      name = EXCLUDED.name,
      cn = EXCLUDED.cn,
      description = EXCLUDED.description,
      is_superuser = EXCLUDED.is_superuser,
      parent_pk = EXCLUDED.parent_pk,
      num_pk = EXCLUDED.num_pk,
      attributes = EXCLUDED.attributes,
      created_type = EXCLUDED.created_type,
      created_type_detail = EXCLUDED.created_type_detail,
      created_at_attr = EXCLUDED.created_at_attr,
      created_by_username = EXCLUDED.created_by_username,
      created_by_display_name = EXCLUDED.created_by_display_name,
      is_private = EXCLUDED.is_private,
      tak_portal_hidden = EXCLUDED.tak_portal_hidden,
      sync_status = 'ok',
      pending_delete = false,
      updated_at = now()`,
    [
      pk, name, cols.cn, cols.description,
      !!akGroup.is_superuser, akGroup.parent || null, akGroup.num_pk || null, JSON.stringify(attrs),
      cols.created_type, cols.created_type_detail, cols.created_at_attr, cols.created_by_username, cols.created_by_display_name,
      cols.is_private,
      !!cols.tak_portal_hidden,
    ]
  );
}

async function writeDashboardStats() {
  const agencies = agenciesStore.load() || [];
  const visParams = [];
  // Same filters as the Users list: hidden accounts plus AUTHENTIK_USER_PATH (#249).
  const visHide =
    repo.hiddenUserClause(visParams, false, "u") +
    repo.userPathClause(visParams).replace(/\bpath\b/g, "u.path");
  const vis = await db.query(
    `SELECT COUNT(*)::int AS n FROM users u WHERE pending_delete = false ${visHide}`,
    visParams
  );
  const integ = await db.query(
    `SELECT COUNT(*)::int AS n FROM users
     WHERE pending_delete = false
       AND ${repo.integrationUserMatchSql()}`
  );
  // Match Groups page visibility: tak_ only, excluding portal-hidden / prefix groups.
  const totalGroups = await repo.countGroupsMatching({ prefix: "tak_" });
  const byAgencyParams = [];
  const byAgencyHide =
    repo.hiddenUserClause(byAgencyParams, false) + repo.userPathClause(byAgencyParams);
  const byAgency = await db.query(
    `SELECT COALESCE(NULLIF(agency_name,''), '(unknown)') AS k, COUNT(*)::int AS n
     FROM users WHERE pending_delete = false ${byAgencyHide}
     GROUP BY 1`,
    byAgencyParams
  );
  const byTypeParams = [];
  const byTypeHide =
    repo.hiddenUserClause(byTypeParams, false, "u") +
    repo.userPathClause(byTypeParams).replace(/\bpath\b/g, "u.path");
  const byType = await db.query(
    `SELECT COALESCE(NULLIF(a.type,''), 'Unknown') AS k, COUNT(*)::int AS n
     FROM users u
     LEFT JOIN agencies a ON lower(a.suffix) = lower(u.agency)
     WHERE u.pending_delete = false ${byTypeHide}
     GROUP BY 1`,
    byTypeParams
  );
  const usersByAgency = {};
  let unknownAgency = 0;
  for (const row of byAgency.rows) {
    if (row.k === "(unknown)") unknownAgency += row.n;
    else usersByAgency[row.k] = row.n;
  }
  const usersByType = {};
  let unknownType = 0;
  for (const row of byType.rows) {
    if (row.k === "Unknown") unknownType += row.n;
    else usersByType[row.k] = row.n;
  }
  const payload = {
    stats: {
      totalUsers: vis.rows[0]?.n || 0,
      totalGroups: Number(totalGroups) || 0,
      totalAgencies: agencies.length,
      totalIntegrations: integ.rows[0]?.n || 0,
    },
    charts: { usersByAgency, unknownAgency, usersByType, unknownType },
  };
  await db.query(
    `INSERT INTO dashboard_stats (id, payload, updated_at) VALUES (1, $1::jsonb, now())
     ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
    [JSON.stringify(payload)]
  );
}

async function inboundSnapshot() {
  if (_backupPause > 0) return;
  if (_snapshotRunning) return;
  _snapshotRunning = true;
  try {
    await db.query(`UPDATE directory_sync SET last_started_at = now() WHERE id = 1`);
    // DB clock before anything is read: rows touched at/after this were made or linked while
    // the snapshot ran, so the cleanups below must not delete them (#137).
    const startedRow = await db.query(`SELECT now() AS t`);
    const snapshotStartedAt = startedRow?.rows?.[0]?.t ?? null;
    const pending = await outbox.pendingEntityKeys();
    let users;
    let groups;
    try {
      const loadStartedAt = Date.now();
      groups = await paginateAuthentik("/core/groups/", { include_users: false });
      // Group pks only (not nested group objects). Skip membership rewrite when groups_hash matches.
      users = await paginateAuthentik("/core/users/", { include_groups: true, include_roles: false });
      ldapReload.setDirectoryLoadMs(Date.now() - loadStartedAt);
    } catch (e) {
      await setDirectoryError(e?.message || String(e));
      return;
    }

    const seenUserPks = new Set();
    const seenGroupPks = new Set();
    for (const g of groups) {
      seenGroupPks.add(String(g.pk));
      await upsertAuthentikGroup(g, pending);
    }

    // Remove local groups Authentik no longer has (including orphans left by
    // earlier syncs that only soft-handled users). Skipped when the group list
    // is empty so a failed/empty Authentik response cannot wipe the directory.
    if (groups.length > 0) {
      const pendingGroupIds = pending.rows
        .filter((r) => String(r.entity_type || "") === "group")
        .map((r) => r.entity_id)
        .filter(Boolean);
      await db.query(
        `DELETE FROM groups
         WHERE authentik_pk IS NOT NULL
           AND pending_delete = false
           AND NOT (authentik_pk = ANY($1::text[]))
           AND id <> ALL($2::uuid[])
           AND NOT (authentik_pk = ANY($3::text[]))
           AND ($4::timestamptz IS NULL OR updated_at < $4::timestamptz)`,
        [Array.from(seenGroupPks), pendingGroupIds, Array.from(pending.byPk || []), snapshotStartedAt]
      );
    }

    const localGroups = await db.query(
      `SELECT id, authentik_pk FROM groups WHERE pending_delete = false`
    );
    const groupUuidByPk = new Map();
    for (const row of localGroups.rows) {
      if (row.authentik_pk != null) groupUuidByPk.set(String(row.authentik_pk), row.id);
      groupUuidByPk.set(String(row.id), row.id);
    }
    for (const u of users) {
      seenUserPks.add(String(u.pk));
      await upsertAuthentikUser(u, pending, groupUuidByPk);
    }

    // Hard-delete local users missing from Authentik (same empty-list guard).
    // Previously only set is_active=false, which left zombie rows forever.
    if (users.length > 0) {
      const pendingCreate = new Set(
        pending.rows.filter((r) => r.kind === "create_user").map((r) => String(r.username || "").toLowerCase())
      );
      const pendingUserIds = pending.rows
        .filter((r) => String(r.entity_type || "") === "user")
        .map((r) => r.entity_id)
        .filter(Boolean);
      const seenArr = Array.from(seenUserPks);
      await db.query(
        `DELETE FROM users
         WHERE authentik_pk IS NOT NULL
           AND pending_delete = false
           AND NOT (authentik_pk = ANY($1::text[]))
           AND lower(username) <> ALL($2::text[])
           AND id <> ALL($3::uuid[])
           AND NOT (authentik_pk = ANY($4::text[]))
           AND ($5::timestamptz IS NULL OR updated_at < $5::timestamptz)`,
        [seenArr, Array.from(pendingCreate), pendingUserIds, Array.from(pending.byPk || []), snapshotStartedAt]
      );
    }

    await db.query(
      `UPDATE directory_sync SET
         last_success_at = now(), last_error = NULL, completed = true,
         user_count = $1, group_count = $2
       WHERE id = 1`,
      [users.length, groups.length]
    );
    await writeDashboardStats();
    try {
      const userLoginStatus = require("./userLoginStatus.service");
      await userLoginStatus.refreshStoredUserStatus({ includeTakCerts: false });
    } catch (e) {
      console.warn("[directory-sync] user status refresh failed:", e?.message || e);
    }
  } catch (e) {
    await setDirectoryError(e?.message || String(e));
    console.warn("[directory-sync] snapshot failed:", e?.message || e);
  } finally {
    _snapshotRunning = false;
  }
}

module.exports = {
  drainOutbox,
  inboundSnapshot,
  writeDashboardStats,
  getDirectorySyncStatus,
  revertDeadLetter,
  handleOutboxRow,
  pauseInboundSnapshot,
  resumeInboundSnapshot,
};
