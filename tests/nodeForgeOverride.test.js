// node-forge must be forced to the single direct dependency via "$node-forge".
// A literal range in overrides conflicts with the direct dependency (npm EOVERRIDE / Dependabot failure).
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
assert.ok(pkg.dependencies && pkg.dependencies["node-forge"], "node-forge must be a direct dependency");
assert.strictEqual(pkg.overrides && pkg.overrides["node-forge"], "$node-forge",
  'overrides["node-forge"] must reference the direct dependency as "$node-forge"');
console.log("nodeForgeOverride.test.js: ok");
