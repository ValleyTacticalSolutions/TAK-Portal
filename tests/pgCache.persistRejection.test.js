const assert = require("assert");
const db = require("../services/db");
const pgCache = require("../services/pgCache");

async function main() {
  let unhandled = null;
  process.on("unhandledRejection", (e) => { unhandled = e; });
  const origErr = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  db.isConfigured = () => true;
  db.withTransaction = async () => { throw new Error("connection dropped"); };

  // Fire and forget, as callers do.
  pgCache.replaceAgencies([{ suffix: "x", name: "X" }]);
  pgCache.replaceTemplates([]);
  pgCache.replacePermissionOverrides?.({});
  await new Promise((r) => setTimeout(r, 50));
  console.error = origErr;

  assert.strictEqual(unhandled, null, "save failure must not be an unhandled rejection");
  assert.ok(logged.some((l) => l.includes("agencies persist failed")), "failure is still logged");
  await pgCache.persistCatch("t", async () => { throw new Error("x"); });
  console.log("ok");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
