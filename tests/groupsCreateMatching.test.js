"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "groups.ejs"), "utf8");

const start = src.indexOf("const MATCHING_BEHAVIORS");
const end = src.indexOf("function showMatchingGroupsModal");
assert.ok(start > 0 && end > start, "matching group helpers must exist");
const matchingGroupOptions = new Function(
  `${src.slice(start, end)}; return matchingGroupOptions;`
)();
const missing = (name, matchingNames) =>
  matchingGroupOptions({ name, matchingNames }).map((o) => o.name);

assert.deepStrictEqual(missing("tak_ABC Fire_READ", []), ["tak_ABC Fire", "tak_ABC Fire_WRITE"]);
assert.deepStrictEqual(missing("tak_ABC Fire", []), ["tak_ABC Fire_READ", "tak_ABC Fire_WRITE"]);
assert.deepStrictEqual(
  missing("tak_ABC Fire_WRITE", ["TAK_abc fire", "tak_ABC Fire Ops_READ"]),
  ["tak_ABC Fire_READ"],
  "names compare case-insensitively and similar names do not count"
);
assert.deepStrictEqual(missing("tak_ABC - Fire_READ", ["tak_ABC - Fire", "tak_ABC - Fire_WRITE"]), []);

assert.match(
  src,
  /matchingGroupOptions\(g\)\.length \? `\s*<button[^>]*?title="Clone to other group \/ channel type"/,
  "the button is hidden when all three exist"
);
assert.match(src, /onclick="openMatchingGroups\('\$\{esc\(g\.pk\)\}'\)">Clone</);
assert.match(src, /id="matchingGroupsTitle">Clone To Other Group \/ Channel Type</);
const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");
assert.match(src, /class="btn btn-clone"/);
assert.match(css, /--icon-clone: url\(/);
assert.match(css, /body \.btn\.btn-clone::before \{[^}]*mask-image: var\(--icon-clone\)/, "Clone shows the copy mark");
assert.match(src, /id="matchingGroupsOverlay"/);
const createBoxes = src.match(/<div class="ma-multiselect[^>]*id="createBehaviors">[\s\S]*?id="privateWrap"/)[0];
assert.deepStrictEqual(
  [...createBoxes.matchAll(/type="checkbox" value="(\w+)"( checked)?/g)].map((m) => [m[1], !!m[2]]),
  [["both", true], ["read", false], ["write", false]],
  "the create form offers all three with only BOTH ticked"
);
const behaviorSummary = new Function(
  `${src.slice(src.indexOf("function behaviorSummary"), src.indexOf("function setCreateBehaviors"))}; return behaviorSummary;`
)();
assert.strictEqual(behaviorSummary([]), "Select Behavior");
assert.strictEqual(behaviorSummary(["READ - Receive Only"]), "READ - Receive Only");
assert.strictEqual(behaviorSummary(["BOTH - Send and Receive", "READ - Receive Only"]), "BOTH, READ");
assert.match(
  src,
  /body \.groupsListTable \.groupActionsRow \{\s*flex-wrap: wrap;/,
  "row buttons must wrap on phones"
);

(async () => {
  // Several groups: one POST each, stopping at the first failure and reporting what was made.
  const createSrc = src.slice(src.indexOf("async function createGroups("), src.indexOf("function createdGroupsText"));
  const posted = [];
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    posted.push(body);
    const ok = !body.name.endsWith("_READ");
    return { ok, json: async () => (ok ? {} : { error: "already exists" }) };
  };
  const createGroups = new Function("fetch", "stripTakPrefix", `${createSrc}; return createGroups;`)(
    fakeFetch,
    (n) => n.replace(/^tak_/, "")
  );
  assert.deepStrictEqual(await createGroups(["tak_A", "tak_A_WRITE"], { groupType: "Global" }), {
    created: ["tak_A", "tak_A_WRITE"],
    error: "",
  });
  assert.deepStrictEqual(posted[1], { name: "tak_A_WRITE", groupType: "Global" });
  assert.deepStrictEqual(await createGroups(["tak_B", "tak_B_READ", "tak_B_WRITE"], {}), {
    created: ["tak_B"],
    error: "B_READ: already exists",
  });
  assert.strictEqual(posted.length, 4, "stops at the first failure");

  // The server reports existing siblings even when they are not on the current page.
  const directoryRepo = require("../services/directoryRepo.service");
  const accessSvc = require("../services/access.service");
  const all = ["tak_A", "tak_A_READ", "tak_A_WRITE", "tak_B_READ", "tak_b"].map((name) => ({ name }));
  accessSvc.getAgencyAccess = () => ({ isGlobalAdmin: true });
  directoryRepo.searchGroupsPaged = async () => ({ groups: [all[0], all[3]], total: 5 });
  directoryRepo.getGroupsByNames = async (names) => {
    const want = new Set(names.map((n) => n.toLowerCase()));
    return all.filter((g) => want.has(g.name.toLowerCase()));
  };
  const out = await require("../services/groups.service").searchGroupsForAuthUser({}, {});
  assert.strictEqual(out.total, 5);
  assert.deepStrictEqual(out.groups.map((g) => g.matchingNames), [
    ["tak_A", "tak_A_READ", "tak_A_WRITE"],
    ["tak_B", "tak_B_READ"],
  ]);
  console.log("groupsCreateMatching.test.js: ok");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
