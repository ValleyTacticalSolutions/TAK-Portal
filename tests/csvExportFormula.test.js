"use strict";
// CSV exports must not let spreadsheet formulas through (ops #290).
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { buildUsersExportCsv } = require("../services/users.service");

const csv = buildUsersExportCsv(
  [{ username: "=HYPERLINK(\"http://x\",\"a\")", email: "@evil", attributes: { radio_callsign: "+cmd" }, is_active: true }],
  {}
);
const row = csv.split("\n")[1];
assert(row.startsWith(`"'=HYPERLINK(""http://x"",""a"")"`), "username formula must be prefixed: " + row);
assert(row.includes(`"'@evil"`) && row.includes(`"'+cmd"`), "email/callsign formulas must be prefixed: " + row);
assert(!/(^|,)"[=+\-@]/.test(row), "no cell may start with a formula character");

for (const f of ["services/users.service.js", "services/groups.service.js", "routes/templates.routes.js", "routes/agencies.routes.js"]) {
  const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert(/\^\[=\+\\-@\\t\\r\]/.test(src), f + " csvEscapeCell must neutralise formulas");
}

// Real output for the helper and the MOU export.
const { neutralizeFormula } = require("../services/csvSafe.service");
for (const c of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) {
  assert.strictEqual(neutralizeFormula(c), "'" + c);
}
assert.strictEqual(neutralizeFormula("Jane"), "Jane");
assert.strictEqual(neutralizeFormula(null), "");

const mou = require("../routes/mou.routes");
const mouCsv = mou.rowsToCsv(["signer_name", "agency_name", "mou_title"], [["=1+1", "@evil", "+cmd"]]);
assert.strictEqual(mouCsv.split("\n")[1], "'=1+1,'@evil,'+cmd");

const usersSrc = fs.readFileSync(path.join(__dirname, "..", "routes/users.routes.js"), "utf8");
assert.strictEqual((usersSrc.match(/const s = neutralizeFormula\(v\);/g) || []).length, 2, "both backfill preview csvEscape must neutralise formulas");
console.log("csvExportFormula ok");
