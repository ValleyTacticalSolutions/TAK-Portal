const assert = require("assert");
const path = require("path");
const store = require("../services/agencies.service");
const accessSvc = require("../services/access.service");

// Stub storage and access before loading the router.
const agencies = [{ suffix: "aaa", name: "A" }, { suffix: "bbb", name: "B" }];
store.load = () => agencies;
store.save = () => assert.fail("must not save for a forbidden agency");
accessSvc.isSuffixAllowed = (u, sfx) => u.allowed.includes(sfx);

const router = require(path.join(__dirname, "..", "routes", "agencies.routes.js"));
const paramFn = router.params.index[0];

function run(user, value) {
  let out = { next: false };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  paramFn({ authentikUser: user }, res, () => { out.next = true; }, value);
  return out;
}

const admin = { allowed: ["aaa"] };
assert.strictEqual(run(admin, "1").status, 403, "other agency must be forbidden");
assert.strictEqual(run(admin, "0").next, true, "own agency allowed");
assert.strictEqual(run(admin, "99").next, true, "unknown index falls through to handler 404");

// PUT /:index and POST / check the requested suffix in the body.
const src = require("fs").readFileSync(path.join(__dirname, "..", "routes", "agencies.routes.js"), "utf8");
assert.ok(/router\.post\("\/", async[\s\S]{0,200}isSuffixAllowed/.test(src), "POST / checks new suffix");
assert.ok(/router\.put\("\/:index", async[\s\S]{0,300}isSuffixAllowed\(req\.authentikUser, a\.suffix\)/.test(src), "PUT checks new suffix");
console.log("ok");
