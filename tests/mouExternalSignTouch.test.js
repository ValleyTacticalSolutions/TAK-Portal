/**
 * Proof: the external MOU signing page registers touch handlers, so a signature can be drawn on phones.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const view = fs.readFileSync(path.join(__dirname, "..", "views", "mou_external_sign.ejs"), "utf8");
for (const ev of ["touchstart", "touchmove", "touchend"]) {
  assert.match(view, new RegExp(`canvas\\.addEventListener\\("${ev}"`), `missing ${ev} listener`);
}
assert.match(view, /touchstart[^\n]*passive: false/, "touchstart must be non-passive so preventDefault works");
console.log("mouExternalSignTouch ok");
