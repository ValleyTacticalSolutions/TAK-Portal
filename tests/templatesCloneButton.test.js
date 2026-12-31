"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "templates.ejs"), "utf8");

// .btn-clone carries the shared copy icon (asserted in groupsCreateMatching.test.js).
assert.match(src, /class="btn btn-clone" type="button" onclick="cloneTemplate\(\$\{idx\}\)">Clone</);
assert.match(src, /window\.cloneTemplate = /);
assert.doesNotMatch(src, /duplicateTemplate|btn-duplicate|>Duplicate</);

// Clone shows a yellow outlined Clear in the create card; it resets the form and hides again.
assert.match(src, /<h2>Create New Template<\/h2>\s*<button class="btn caution" type="button" id="clearCloneBtn"[^>]*style="display:none;">Clear</);
const body = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
assert.match(body("window.cloneTemplate = ", "\n};"), /clearCloneBtn\.style\.display = "";/);
assert.match(body("function setCreateMode(", "\n}"), /clearCloneBtn\.style\.display = "none";/);
assert.match(src, /clearCloneBtn\.onclick = setCreateMode;/);

console.log("templatesCloneButton.test.js: ok");
