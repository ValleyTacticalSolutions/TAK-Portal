/**
 * Proof: audit log view escapes user-controlled data (names) in the data-details
 * attribute and in JSON/script blocks, so a name cannot break out and run script.
 */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "audit-log.ejs"), "utf8");

assert.doesNotMatch(src, /data-details='/, "data-details must not use a single-quoted attribute");
assert.doesNotMatch(src, /data-details="<%-/, "data-details must be HTML-escaped (<%=)");
assert.doesNotMatch(src, /<%-\s*JSON\.stringify/, "no raw JSON.stringify output; use safeJson");

// Attribute escaping: the quote/onmouseover payload stays inside the attribute value.
const evil = { name: "x' onmouseover='alert(1)\" </script><script>alert(2)</script>" };
const attr = ejs.render(`<tr data-details="<%= JSON.stringify(d) %>">`, { d: evil });
assert.strictEqual((attr.match(/"/g) || []).length, 2, "attribute must not be closed early");
assert.ok(!attr.includes("'"), "single quotes must be escaped");
assert.ok(!attr.includes("<script"), "tags must be escaped");

// safeJson: pull the helper out of the template and run it.
const m = src.match(/function safeJson\(v\) \{[\s\S]*?\n  \}/);
assert.ok(m, "safeJson helper must exist");
const safeJson = new Function(`${m[0]}; return safeJson;`)();
const out = safeJson({ "1": "Doe</script><script>alert(1)</script>\u2028" });
assert.ok(!/<\/script/i.test(out) && !out.includes("<"), "no raw < in JSON script output");
assert.deepStrictEqual(JSON.parse(out), { "1": "Doe</script><script>alert(1)</script>\u2028" });
assert.strictEqual(safeJson(undefined), "{}");

console.log("auditLog.xss.test.js: ok");
