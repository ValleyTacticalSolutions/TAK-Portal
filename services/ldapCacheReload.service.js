/**
 * Make Authentik's LDAP outpost reload its cached directory after a portal change (#345).
 * Re-saving the LDAP provider with its current search mode makes Authentik tell the outpost to reload.
 * Worker only. Best effort: failures are logged, never passed back to the user or group change;
 * the outpost's own 5-minute refresh is the backup.
 */
const api = require("./authentik");
const db = require("./db");

const PROVIDERS_PATH = "/providers/ldap/";
const QUIET_MS = 2000;
const MAX_WAIT_MS = 30000;
const MIN_SETTLE_MS = 15000;
const MAX_SETTLE_MS = 5 * 60 * 1000; // the outpost's own refresh interval

let firstQueuedAt = 0;
let lastQueuedAt = 0;
let running = false;
let lastReloadAt = 0;
let servedUntil = 0;
let settleMs = MIN_SETTLE_MS;
let newUsers = new Set(); // created since the last reload

/**
 * Size the wait to the directory, from how long the portal's own full download took.
 * The outpost waits 0-9s, then loads the same data in smaller pages with group members, so allow 3x.
 */
function setDirectoryLoadMs(ms) {
  settleMs = Math.min(MAX_SETTLE_MS, Math.max(MIN_SETTLE_MS, 10000 + 3 * ms));
}

/** True when an outbox row changes something TAK Server reads from LDAP. */
function changesLdap({ kind, payload }) {
  if (kind === "set_password") return false;
  if (kind === "patch_group") return !!payload?.refreshMembers;
  if (kind === "patch_user") {
    return ["is_active", "username", "groups"].some((k) => k in (payload?.patch || {}));
  }
  return true;
}

/** @param {string} [newUsername] a user just created; enrollment waits until LDAP has them. */
function queueReload(newUsername) {
  if (newUsername) newUsers.add(newUsername);
  lastQueuedAt = Date.now();
  if (!firstQueuedAt) firstQueuedAt = lastQueuedAt;
}

/** LDAP should be serving every change queued before this time. */
function servedBefore(now = Date.now()) {
  if (running || now - lastReloadAt < settleMs) return servedUntil;
  return firstQueuedAt || Infinity;
}

async function flushDue(now = Date.now()) {
  if (running || !firstQueuedAt) return;
  if (now - lastQueuedAt < QUIET_MS && now - firstQueuedAt < MAX_WAIT_MS) return;
  // One reload at a time: the outpost queues extra ones, and each loads the whole directory.
  if (now - lastReloadAt < settleMs) return;
  servedUntil = firstQueuedAt;
  firstQueuedAt = 0;
  running = true;
  const created = [...newUsers];
  newUsers = new Set();
  let reloaded = false;
  try {
    const res = await api.get(PROVIDERS_PATH, { params: { page_size: 100 } });
    for (const p of res.data?.results || []) {
      if (p.search_mode !== "cached") continue;
      await api.patch(`${PROVIDERS_PATH}${p.pk}/`, { search_mode: "cached" });
      lastReloadAt = Date.now();
      reloaded = true;
    }
  } catch (e) {
    console.warn("[ldap-reload] Authentik LDAP reload failed:", e?.message || e);
    reloaded = false;
  }
  try {
    // Nothing to wait for in direct mode, or when the reload failed.
    if (created.length) {
      await db.query(
        `UPDATE users SET ldap_ready_at = CASE WHEN $2::boolean THEN now() + $3 * interval '1 millisecond' END
         WHERE username = ANY($1)`,
        [created, reloaded, settleMs]
      );
    }
  } finally {
    running = false;
  }
}

module.exports = { changesLdap, queueReload, servedBefore, setDirectoryLoadMs, flushDue };
