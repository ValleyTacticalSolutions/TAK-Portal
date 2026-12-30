/**
 * Ask TAK Server to re-read LDAP groups for connected users after their groups changed (#344).
 * Worker only: usernames are queued once Authentik has the change, then sent in batches.
 * Best effort: failures are logged and dropped, never passed back to the group change.
 */
const tak = require("./tak.service");

// Also gives Authentik LDAP time to serve the new groups: at 2s a live TAK Server still got the old ones.
const QUIET_MS = 10000;
const MAX_WAIT_MS = 60000;
const BATCH_SIZE = 50;
const TIMEOUT_MS = 60000; // TAK repeats the LDAP lookup for each user in the request

const pending = new Set();
let firstQueuedAt = 0;
let lastQueuedAt = 0;
let flushing = false;

/** Usernames are case-sensitive on TAK Server, so they are sent exactly as stored. */
function queueRefresh(usernames) {
  const names = (usernames || []).map((u) => String(u || "").trim()).filter(Boolean);
  if (!names.length) return;
  const now = Date.now();
  if (!pending.size) firstQueuedAt = now;
  lastQueuedAt = now;
  for (const name of names) pending.add(name);
}

async function flushDue(now = Date.now()) {
  if (flushing || !pending.size) return;
  if (now - lastQueuedAt < QUIET_MS && now - firstQueuedAt < MAX_WAIT_MS) return;

  const names = [...pending];
  pending.clear();
  if (!tak.isTakConfigured() || tak.isTakBypassed()) return;

  flushing = true;
  try {
    for (let i = 0; i < names.length; i += BATCH_SIZE) {
      const batch = names.slice(i, i + BATCH_SIZE);
      try {
        await tak.buildTakAxios({ timeout: TIMEOUT_MS }).post("/api/groups/update", batch);
      } catch (e) {
        // Rebuild the client next time, in case the TAK certificate or CA was replaced.
        tak.clearMartiAxiosCache();
        console.warn(
          `[tak-group-refresh] TAK Server refresh failed for ${batch.length} user(s):`,
          e?.message || e
        );
      }
    }
  } finally {
    flushing = false;
  }
}

module.exports = { queueRefresh, flushDue };
