// GHSA-p9q2-3w37-w9wr: minimatch 11.0.0-11.0.24 has a superlinear compile-time CPU DoS.
// Fails if the override is loosened or the installed/locked minimatch is below 11.0.25.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const ok = (v) => { const [a, b, c] = v.split("-")[0].split(".").map(Number); return a > 11 || (a === 11 && c >= 25 && b === 0) || (a === 11 && b > 0); };
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert.ok(/11\.0\.(2[5-9]|[3-9]\d)|11\.[1-9]/.test(pkg.overrides.minimatch), "override must require minimatch >=11.0.25");
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
for (const [k, v] of Object.entries(lock.packages)) {
  if (k.endsWith("node_modules/minimatch") && v.version.startsWith("11.")) assert.ok(ok(v.version), `${k} locked at vulnerable ${v.version}`);
}
console.log("minimatchOverride ok");
