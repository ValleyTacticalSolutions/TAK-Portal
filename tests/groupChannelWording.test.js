/**
 * Groups and channels are the same thing, so the UI says "Group / Channel".
 * Only display text changes: stored values, CSV headers and TAK parameters stay.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// The stored value is compared in code and SQL; only its label is reworded.
for (const f of ["users", "pending-user-requests", "request-access-review"]) {
  const src = read(`views/${f}.ejs`);
  assert.match(src, /name: "Manual Group Selection"/, `${f}: stored value kept`);
  assert.match(src, /\? "Manual Group \/ Channel Selection" : esc\(t\.name\)/, `${f}: label reworded`);
}
const users = read("views/users.ejs");
assert.match(users, /encodeURIComponent\("Manual Group Selection"\)\}">Manual Group \/ Channel Selection</);
assert.match(users, /manual\.key === "manual" \? "Manual Group \/ Channel Selection"/);
assert.match(read("routes/users.routes.js"), /label: "Manual Group Selection"/);

// Contracts outside the UI.
assert.match(read("services/groups.service.js"), /\["Group Name", "Behavior"/, "groups CSV header");
assert.match(read("services/users.service.js"), /"Status",\s*"Groups",/, "users CSV header");
assert.match(read("services/dataPackages.service.js"), /params\.append\("Groups", group\)/, "TAK upload parameter");

// Reworded pages, and the names that stay.
assert.match(read("views/groups.ejs"), /Create New Group \/ Channel</);
assert.match(read("views/channel-patch.ejs"), />Side A</);
assert.match(read("views/partials/sidebar.ejs"), /Channel Patching/);
assert.match(read("views/map.ejs"), /id="mapTabChannels">Channels</, "no room in the map tab strip");

console.log("groupChannelWording: ok");

// Members window (Groups and Mutual Aid), Bulk Update: Templates comes first and all five choices share one row on desktop.
for (const view of ["views/groups.ejs", "views/mutual-aid.ejs"]) {
  const page = read(view);
  const block = /id="massSegmented">([\s\S]*?)<\/div>/.exec(page)[1];
  const modes = [...block.matchAll(/data-mode="(\w+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(modes, ["template", "agency", "agencyType", "group", "users"], view);
  assert.match(page, /@media \(min-width: 991px\) \{\s*#membersOverlay #massSegmented \{\s*flex-wrap: nowrap;/, view);
}

// Groups opens Bulk Update on Templates; Mutual Aid stays on Agencies.
for (const [view, mode] of [["views/groups.ejs", "template"], ["views/mutual-aid.ejs", "agency"]]) {
  const page = read(view);
  assert.match(page, new RegExp(`class="segBtn active" type="button" data-mode="${mode}"`), view);
  assert.match(page, new RegExp(`setMassMode\\("${mode}"\\)|massMode = "${mode}"`), view);
}

// Templates tab: a template that already matches the chosen action is greyed out and can't be picked.
for (const view of ["views/groups.ejs", "views/mutual-aid.ejs"]) {
  const page = read(view);
  const fn = (name) => new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}`).exec(page.replace(/\r\n/g, "\n"))[0];
  const show = (massAction, selected) => {
    const templateList = {};
    new Function(
      "templateList", "massAction", "selectedTemplateIndices",
      `const templateSearch = null, activeMassGroupName = "tak_C", esc = String, getAgencyLabelBySuffix = String;
       const templatesCache = [{ idx: 0, name: "Has", agencySuffix: "a", groups: ["tak_C"] }, { idx: 1, name: "Lacks", agencySuffix: "a", groups: ["tak_B"] }];
       ${fn("templateNothingToDo")}\n${fn("renderTemplateSourceList")}\nrenderTemplateSourceList();`
    )(templateList, massAction, selected);
    return templateList.innerHTML.split("</label>");
  };
  for (const [action, grey, open, note] of [["assign", 0, 1, "Already Assigned"], ["unassign", 1, 0, "Not Assigned"]]) {
    const selected = new Set(["0", "1"]);
    const rows = show(action, selected);
    assert.match(rows[grey], /isDisabled[\s\S]* disabled /, `${view} ${action}`);
    assert.ok(rows[grey].includes(`(${note})`), `${view} ${action}`);
    assert.doesNotMatch(rows[open], /disabled/i, `${view} ${action}`);
    assert.deepStrictEqual([...selected], [String(open)], "greyed templates leave the selection");
  }
  assert.match(fn("setMassAction"), /renderTemplateSourceList\(\)/, "switching Assign / Unassign redraws the list");
  assert.ok(page.includes('input.srcTemplateChk:not(:disabled)'), "Select All skips greyed templates");
}
