const assert = require("assert");

const db = require("../services/db");
let failFirst = true;
let started = 0;
db.query = async (sql) => {
  if (/SET last_started_at/.test(sql)) {
    started++;
    if (failFirst) {
      failFirst = false;
      throw new Error("db down");
    }
  }
  return { rows: [] };
};

const { inboundSnapshot } = require("../services/directorySync.service");

(async () => {
  await inboundSnapshot().catch(() => {});
  await inboundSnapshot().catch(() => {});
  assert.strictEqual(started, 2, "a failed start query must not leave the running flag set");
  console.log("directorySync.snapshotFlag.test.js: ok");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
