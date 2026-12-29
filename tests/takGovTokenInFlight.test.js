const assert = require("assert");
const fs = require("fs");

// Force an unlinked manifest without touching data/.
const realExists = fs.existsSync;
fs.existsSync = (p) => (String(p).endsWith("plugin-manifest.json") ? false : realExists(p));
const svc = require("../services/plugins.service");

(async () => {
  const r1 = await svc.getTakGovAccessToken();
  assert.strictEqual(r1.success, false);
  assert.match(r1.error, /Not linked/);
  // Let the in-flight clear run.
  await new Promise((r) => setImmediate(r));
  // A later call must run a fresh attempt, not return the stale resolved promise
  // (which would keep failing "Not linked" even after the admin links the account).
  const r2 = await svc.getTakGovAccessToken();
  assert.notStrictEqual(r2, r1, "stale in-flight promise reused after an unlinked early return");
  console.log("takGovTokenInFlight ok");
})().catch((e) => { console.error(e); process.exit(1); });
