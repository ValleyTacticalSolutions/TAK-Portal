/** Templates page suggestions: who counts, scope, dismiss and scan, create. */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const pgCache = require("../services/pgCache");
const directoryRepo = require("../services/directoryRepo.service");
const users = require("../services/users.service");
const settingsSvc = require("../services/settings.service");
const access = require("../services/access.service");
const suggestions = require("../services/templateSuggestions.service");
const review = require("../services/templateReview.service");
const src = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const GROUPS = [
  { pk: "1", name: "tak_CFD - Command" },
  { pk: "2", name: "tak_CFD - Hazmat" },
  { pk: "3", name: "tak_PD - Dispatch" },
  { pk: "9", name: "authentik-CFD-AgencyAdmin" },
];
let seq = 0;
const make = (n, agency, groups, attrs = {}, extra = {}) =>
  Array.from({ length: n }, () => {
    const id = `u${++seq}`;
    return { id, uuid: id, pk: id, username: id, is_active: true, groups, attributes: { agency, role: "Team Lead", current_template: review.MANUAL, ...attrs }, ...extra };
  });
const GLOBAL = { isGlobalAdmin: true };

(async () => {
  pgCache.caches.agencies = [
    { suffix: "cfd", name: "City Fire Department", groupPrefix: "CFD", color: "Red" },
    { suffix: "pd", name: "City Police Department", groupPrefix: "PD" },
  ];
  pgCache.caches.mutualAid = [];
  pgCache.caches.templates = [{ name: "Patrol", agencySuffix: "pd", groups: ["tak_PD - Dispatch"] }];
  pgCache.replaceTemplates = (next) => { pgCache.caches.templates = next; };
  let all = [];
  directoryRepo.listAllLocalUsers = async () => all;
  directoryRepo.listAllLocalGroups = async ({ includeHidden }) => (includeHidden ? GROUPS : GROUPS.slice(0, 3));
  users.enqueueLocalUserAttributePatch = async (u, attributes) => { u.attributes = attributes; };
  const store = {};
  const realGet = settingsSvc.get;
  settingsSvc.get = (k, d) => (k in store ? store[k] : k.startsWith("TEMPLATE_SUGG") ? d : realGet(k, d));
  settingsSvc.updateSettings = (patch) => Object.assign(store, patch);
  access.getAgencyAccess = (u) => (u.isGlobalAdmin ? { isGlobalAdmin: true } : { isGlobalAdmin: false, isAgencyAdmin: true, allowedAgencySuffixes: u.only });
  access.isSuffixAllowed = (u, sfx) => !!u.isGlobalAdmin || u.only.includes(sfx);

  const two = make(2, "cfd", ["1", "3"]);
  all = two;
  assert.deepStrictEqual(await suggestions.list(GLOBAL), [], "2 is not enough");

  // None of these may push it over the line.
  all = [
    ...two,
    ...make(1, "cfd", ["1", "3"], {}, { is_active: false }),
    ...make(1, "cfd", ["1", "3"], { current_template: "Engine" }),
    ...make(1, "cfd", ["1", "3"], { integration_type: "api" }, { username: "integration-x" }),
    ...make(1, "cfd", ["1", "2", "3"]),
    ...make(1, "pd", ["1", "3"]),
    ...make(8, "pd", ["3"]), // the Patrol template already fits these
  ];
  assert.ok(users.isIntegrationUser(all[4]) && review.isSkipped(all[4]), "integration accounts are never put on a template");
  assert.deepStrictEqual(await suggestions.list(GLOBAL), []);

  // Group order does not matter; an admin group is not part of the set.
  const admin = make(1, "cfd", ["3", "9", "1"])[0];
  all = [...two, admin];
  const [found] = await suggestions.list(GLOBAL);
  assert.deepStrictEqual([found.users.length, found.agencyName, found.agencyColor], [3, "City Fire Department", "#e53935"]);
  assert.deepStrictEqual(found.channels, ["Command", "Dispatch (City Police Department)"]);

  // Scoped admins: own agencies only, and never other admins.
  assert.deepStrictEqual(await suggestions.list({ only: ["pd"] }), []);
  assert.deepStrictEqual(await suggestions.list({ only: ["cfd"] }), [], "without the admin it is only 2");
  await assert.rejects(suggestions.create({ only: ["pd"] }, { key: found.key, name: "X", userIds: [admin.id] }), /no longer applies/);
  await assert.rejects(suggestions.dismiss({ only: ["pd"] }, found.key), /no longer applies/);

  // Dismissing marks it for everyone; it stays available behind "Show Dismissed".
  assert.strictEqual(found.dismissed, false);
  await suggestions.dismiss(GLOBAL, found.key);
  await suggestions.dismiss(GLOBAL, found.key);
  assert.deepStrictEqual((await suggestions.list(GLOBAL)).map((x) => x.dismissed), [true]);
  assert.deepStrictEqual(JSON.parse(store.TEMPLATE_SUGGESTIONS_DISMISSED), [found.key], "stored once");

  // Create, also from a dismissed one. Only the template name of the users changes.
  await assert.rejects(suggestions.create(GLOBAL, { key: found.key, name: "", userIds: [admin.id] }), /name is required/);
  await assert.rejects(suggestions.create(GLOBAL, { key: found.key, name: "Officers", userIds: [] }), /Select one or more/);
  await assert.rejects(suggestions.create(GLOBAL, { key: found.key, name: "Officers", userIds: ["someone-else"] }), /changed since/);
  assert.strictEqual(pgCache.caches.templates.length, 1, "a refused request creates nothing");

  // Only the ticked users move. One left out has no template name yet: it must
  // become Manual, or the worker's auto-fill would put them on the new template.
  const [left, blank, ...ticked] = all;
  delete blank.attributes.current_template;
  const made = await suggestions.create(GLOBAL, { key: found.key, name: "Officers", userIds: [...ticked.map((u) => u.id), "gone"] });
  assert.deepStrictEqual([left, blank].map((u) => u.attributes.current_template), [review.MANUAL, review.MANUAL]);
  assert.deepStrictEqual(made.template, { name: "Officers", agencySuffix: "cfd", colorOverride: "", role: "Team Lead", groups: ["tak_CFD - Command", "tak_PD - Dispatch"], isDefault: false });
  assert.deepStrictEqual([made.updated.length, made.skipped], [1, 1]);
  assert.deepStrictEqual([admin.attributes.current_template, admin.groups], ["Officers", ["3", "9", "1"]]);
  assert.deepStrictEqual(await suggestions.list(GLOBAL), [], "settled");

  const view = src("views/templates.ejs");
  assert.match(view, /class="templatesPageHead"[\s\S]*id="suggestTemplatesBtn"[\s\S]*<svg[\s\S]*Suggest Templates/);
  assert.match(view, /class="modalOverlay" id="templateSuggestions" style="display:none;"/);
  const client = src("public/template-suggestions.js");
  assert.strictEqual(client.split("/api/templates/suggestions\"").length, 2);
  assert.match(client, /async function open\(\) \{[\s\S]*\/api\/templates\/suggestions"[\s\S]*opener\.onclick = open/, "looks only when asked");
  assert.match(view, /src="\/template-suggestions\.js"/);
  assert.match(src("public/styles.css"), /\.templateSuggestionActions \.btn \{\s*min-height: 44px/);
  console.log("templateSuggestions ok");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
