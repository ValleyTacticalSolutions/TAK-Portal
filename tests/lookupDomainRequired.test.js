const assert = require("assert");
const fs = require("fs");
const path = require("path");
const svc = require("../services/agencies.service");

const open = { suffix: "a", lookupEnabled: true, lookupDomain: "" };
const ok = { suffix: "b", lookupEnabled: true, lookupDomain: "b.org, c.org" };
const off = { suffix: "c", lookupEnabled: false, lookupDomain: "d.org" };

assert.strictEqual(svc.findLookupAgencyByEmail([open], "x@evil.com"), undefined, "empty list must not match");
assert.strictEqual(svc.findLookupAgencyByEmail([open, ok], "x@evil.com"), undefined);
assert.strictEqual(svc.findLookupAgencyByEmail([open, ok], "x@C.org"), ok);
assert.strictEqual(svc.findLookupAgencyByEmail([off], "x@d.org"), undefined);

const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
assert(server.includes("findLookupAgencyByEmail(agencies, form.email)"), "/lookup uses the helper");
const routes = fs.readFileSync(path.join(__dirname, "..", "routes/agencies.routes.js"), "utf8");
assert(/!normalized && agencies\[idx\]\.lookupEnabled === true\) agencies\[idx\]\.lookupEnabled = false/.test(routes));
console.log("ok");
