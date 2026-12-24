/** Shared pure helpers: behavior, and no module may grow its own copy again. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const u = require("../services/common.util");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "services", "common.util.js"), "utf8");
assert.ok(!/\brequire\(/.test(src), "common.util must stay dependency-free (no require cycles)");

assert.strictEqual(u.safeStr(null), "");
assert.strictEqual(u.safeStr(0), "0");
assert.strictEqual(u.escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
assert.strictEqual(u.escapeHtml(0), "0");
assert.strictEqual(u.escapeXml("'"), "&apos;");
assert.strictEqual(u.normalizeCountyName("  san  DIEGO county "), "San Diego");
assert.strictEqual(u.stripTakPrefix("TAK_Fire"), "Fire");
assert.strictEqual(u.withTakPrefix("Fire", true), "tak_Fire");
assert.strictEqual(u.withTakPrefix("tak_Fire", true), "tak_Fire");
assert.deepStrictEqual(u.parseCsvLine('a,"b,""c""",'), ["a", 'b,"c"', ""]);
assert.strictEqual(u.parseCsvLine("a,".repeat(30000)).length, 10001, "CSV line is capped at 20000 chars");
const previewSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "scripts", "ui-preview", "server.js"), "utf8");
assert.ok(previewSrc.includes("escapeHtml(String(err.stack || err))") && previewSrc.includes("String(req.query.theme || \"\")"), "ui-preview escapes errors and coerces query params");
assert.ok(previewSrc.includes("escapeHtml(req.url.slice(req.url.indexOf(\"?\")))") && previewSrc.includes("/view/${escapeHtml(v)}${q}\">${escapeHtml(v)}"), "ui-preview page list escapes the query string and view names");
assert.deepStrictEqual(u.unwrapMissionList({ data: [1] }), [1]);
assert.deepStrictEqual(u.unwrapMissionList([2]), [2]);
assert.deepStrictEqual(u.unwrapMissionList(null), []);
assert.strictEqual(u.packageHash({ Hash: " h " }), "h");
assert.strictEqual(u.sanitizeFilenamePart(" a b/c "), "a-b-c");
assert.strictEqual(u.normalizeAtakVersion("5.8"), "5.8.0");
assert.strictEqual(u.normalizeAtakVersion("beta"), "beta");

const moved = ["escapeXml", "unwrapMissionList", "runWithConcurrencyLimit", "haversineKm", "packageHash", "safeStr", "normalizeAtakVersion"];
for (const dir of ["services", "routes"]) {
  for (const f of fs.readdirSync(path.join(root, dir))) {
    if (!f.endsWith(".js") || f === "common.util.js") continue;
    const text = fs.readFileSync(path.join(root, dir, f), "utf8");
    for (const name of moved) {
      assert.ok(
        !new RegExp(`^(async )?function ${name}\\(`, "m").test(text),
        `${dir}/${f} has its own ${name}; use services/common.util.js`
      );
    }
  }
}

(async () => {
  let active = 0;
  let peak = 0;
  const seen = [];
  await u.runWithConcurrencyLimit([1, 2, 3, 4, 5], 2, async (n) => {
    peak = Math.max(peak, ++active);
    await u.sleep(1);
    seen.push(n);
    active--;
  });
  assert.strictEqual(seen.length, 5);
  assert.strictEqual(peak, 2);
  console.log("commonUtil.test.js: ok");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
