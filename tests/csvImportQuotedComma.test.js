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
