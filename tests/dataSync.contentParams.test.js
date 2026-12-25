// /sync/content forwards only a validated hash to TAK (CodeQL js/request-forgery, ops #257).
const assert = require("assert");
const fs = require("fs");
const src = fs.readFileSync(require("path").join(__dirname, "../routes/dataSync.routes.js"), "utf8");
const i = src.indexOf('router.get("/sync/content"');
const block = src.slice(i, src.indexOf("router.get(", i + 10));
assert.ok(!/\.\.\.contentParams|params:\s*contentParams/.test(block), "must not forward raw query");
assert.ok(/params:\s*\{\s*hash\s*\}/.test(block), "only hash is forwarded");
assert.ok(/Invalid content hash/.test(block), "hash is validated");
console.log("dataSync.contentParams.test.js passed");
