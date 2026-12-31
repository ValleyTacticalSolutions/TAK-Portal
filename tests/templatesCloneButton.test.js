"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "templates.ejs"), "utf8");

// .btn-clone carries the shared copy icon (asserted in groupsCreateMatching.test.js).
assert.match(src, /class="btn btn-clone" type="button" onclick="cloneTemplate\(\$\{idx\}\)">Clone</);
assert.match(src, /window\.cloneTemplate = /);
assert.doesNotMatch(src, /duplicateTemplate|btn-duplicate|>Duplicate</);

console.log("templatesCloneButton.test.js: ok");
