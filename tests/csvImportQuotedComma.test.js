"use strict";
// CSV user import: a quoted field containing a comma must stay one column (ops #270).
const assert = require("assert");
const { importUsersFromCsvBuffer } = require("../services/users.service");

(async () => {
  const csv = 'badge,agency,firstname,lastname,password,template\n1001,zzzunknown,Al,"Smith, Jr.",,Responder\n';
  let res;
  try {
    res = await importUsersFromCsvBuffer(Buffer.from(csv));
  } catch (e) {
    res = e;
  }
  const failed = (res && res.failed) || [];
  assert.strictEqual(failed.length, 1, "row should fail validation: " + JSON.stringify(res && res.message));
  assert.deepStrictEqual(
    failed[0].messages,
    ['Unknown agency "zzzunknown"'],
    "only the agency error expected; extra errors mean the quoted comma shifted columns"
  );
  console.log("ok csvImportQuotedComma");
})().catch((e) => { console.error(e); process.exit(1); });

// Row cap: an oversized CSV is rejected before any per-row work (CodeQL 243).
(async () => {
  const csv = "badge,agency,firstname,lastname,password,template\n" + "1,a,b,c,,t\n".repeat(20001);
  await assert.rejects(() => importUsersFromCsvBuffer(Buffer.from(csv)), /too many rows/);
  console.log("ok csvImportRowCap");
})().catch((e) => { console.error(e); process.exit(1); });

// Scope check: an empty allowed-agency list (non-global admin managing no agency) rejects every row (ops #303).
(async () => {
  const agenciesStore = require("../services/agencies.service");
  const orig = agenciesStore.load;
  agenciesStore.load = () => [{ suffix: "hog", groupPrefix: "HOG", name: "Hogwarts" }];
  try {
    const csv = "badge,agency,firstname,lastname,password,template\n1001,hog,Al,Smith,,Responder\n";
    const res = await importUsersFromCsvBuffer(Buffer.from(csv), { allowedAgencySuffixes: [] });
    const msgs = ((res.failed || [])[0] || {}).messages || [];
    assert.ok(msgs.includes('You do not have access to agency "hog"'), "empty scope must reject: " + JSON.stringify(res));
  } finally {
    agenciesStore.load = orig;
  }
  console.log("ok csvImportEmptyScope");
})().catch((e) => { console.error(e); process.exit(1); });
