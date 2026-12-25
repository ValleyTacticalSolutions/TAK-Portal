/** Proof: Access Control and Email pages escape user/group/agency names before innerHTML. */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const rd = (f) => fs.readFileSync(path.join(__dirname, "..", "views", f), "utf8");
const ac = rd("access-control.ejs");
const em = rd("email.ejs");
for (const [n, s] of [["access-control", ac], ["email", em]]) {
  assert.match(s, /function escHtml\(/, n + " needs escHtml");
}
assert.doesNotMatch(ac, /\+ username \+/, "username must be escaped");
assert.doesNotMatch(ac, /\+ \((name|email|agency) \|\| "-"\) \+/, "name/email/agency must be escaped");
assert.doesNotMatch(ac, /\+ \(m\.label/, "label must be escaped");
assert.doesNotMatch(em, /<span>\$\{(label|displayName)\}<\/span>/, "agency/group names must be escaped");
assert.doesNotMatch(em, /value="\$\{(x\.suffix|id)\}"/, "values must be escaped");
const m = em.match(/function escHtml\(s\) \{[\s\S]*?\n\}/);
const esc = new Function(m[0] + "; return escHtml;")();
assert.strictEqual(esc('<img src=x onerror=alert(1)>"'), "&lt;img src=x onerror=alert(1)&gt;&quot;");
