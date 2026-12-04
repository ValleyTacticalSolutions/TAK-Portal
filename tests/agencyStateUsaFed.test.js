const assert = require("assert");
const fs = require("fs");
const path = require("path");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

// USA and FED are separate stored values (#237)
const partial = read("views/partials/agency-create-fields.ejs");
const values = [...partial.matchAll(/<option value="(USA|FED)"/g)].map((m) => m[1]);
assert.deepStrictEqual(values, ["USA", "FED"], "dropdown has one USA and one FED option");

for (const f of [
  "routes/agencies.routes.js",
  "views/agencies.ejs",
  "services/stateCodeRename.service.js",
  "services/userRequests.service.js",
]) {
  assert.ok(/"USA", "FED", "OTHER"/.test(read(f)), `${f} lists USA and FED`);
}
console.log("agencyStateUsaFed ok");
