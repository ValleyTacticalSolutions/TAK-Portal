/** Template Review: drift detection, actions, mass-assign nudges, auto-fill, page wiring. */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const db = require("../services/db");
const pgCache = require("../services/pgCache");
const directoryRepo = require("../services/directoryRepo.service");
const users = require("../services/users.service");
const audit = require("../services/auditLog.service");
const review = require("../services/templateReview.service");
const src = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const GROUPS = [
  { pk: "1", name: "tak_A" },
  { pk: "2", name: "tak_B" },
  { pk: "3", name: "tak_C" },
  { pk: "8", name: "tak_MA - Flood" },
  { pk: "9", name: "authentik-CFD-AgencyAdmin" },
];
const TEMPLATES = [
  { name: "Engine", agencySuffix: "cfd", groups: ["tak_A", "tak_B"] },
  { name: "Ladder", agencySuffix: "cfd", groups: ["tak_A", "tak_B"] },
  { name: "Chief", agencySuffix: "cfd", groups: ["tak_C"], colorOverride: "Red" },
  { name: "Ghost", agencySuffix: "cfd", groups: ["tak_Deleted"] },
];
let seq = 0;
const user = (template, groups, extra = {}) => {
  const id = `u${++seq}`;
  return {
    id, uuid: id, pk: id, username: id, groups,
    current_template: template || null,
    attributes: { agency: "cfd", role: "Team Member", ...(template ? { current_template: template } : {}), ...extra },
  };
};

(async () => {
  const ctx = review.buildContext({ templates: TEMPLATES, groups: GROUPS, ignoredGroupIds: ["8"] });
  const kind = (u) => review.analyzeUser(u, ctx)?.kind || null;

  // ---- detection ----
  assert.strictEqual(kind(user("Engine", ["1", "2"])), null);
  assert.strictEqual(kind(user("Ladder", ["1", "2"])), null, "a twin template must not flag its users");
  assert.strictEqual(kind(user("Engine", ["1", "2", "8", "9"])), null, "mutual aid and admin groups are not drift");
  assert.strictEqual(kind(user("Ghost", ["1"])), null, "template without real groups can't be compared");
  assert.strictEqual(kind(user(review.MANUAL, ["1"])), null);
  assert.strictEqual(kind(user(review.MANUAL, ["3"])), null, "Manual is a valid choice, never flagged");
  assert.strictEqual(kind(user("Gone", ["1"])), "unknown");
  assert.strictEqual(kind(user("", ["3"])), "blank");
  assert.strictEqual(kind(user("", ["1"])), null);
  const drift = review.analyzeUser(user("Engine", ["1", "3"]), ctx);
  assert.deepStrictEqual([drift.kind, drift.extraIds, drift.missingIds, drift.suggested], ["drift", ["3"], ["2"], review.MANUAL]);

  // ---- with stubbed storage ----
  let all = [];
  const writes = [];
  const resets = [];
  pgCache.caches.templates = TEMPLATES;
  pgCache.caches.agencies = [{ suffix: "cfd", name: "City Fire", color: "Dark Blue" }];
  pgCache.caches.mutualAid = [{ id: "m", groupId: "8", groupName: "tak_MA - Flood" }];
  directoryRepo.listAllLocalGroups = async () => GROUPS;
  directoryRepo.listAllLocalUsers = async () => all;
  directoryRepo.getUsersByIds = async (ids) => all.filter((u) => ids.includes(u.id));
  directoryRepo.getGroupById = async (id) => GROUPS.find((g) => g.pk === id);
  directoryRepo.countCurrentTemplateByAgencySuffix = async () => ({ "cfd::engine": 3 });
  directoryRepo.directoryInboundReady = async () => true;
  users.enqueueLocalUserAttributePatch = async (u, attributes) => { writes.push({ id: u.id, attributes }); u.attributes = attributes; };
  users.setUserGroups = async (id, groups, opts) => { resets.push({ id, groups, opts }); };
  audit.logEvent = () => {};

  const [a, b, c] = (all = [user("Engine", ["1", "2", "3"]), user("Engine", ["1", "2", "3", "9"]), user("Engine", ["1"])]);
  let out = await review.getReview();
  assert.strictEqual(out.count, 3);
  assert.deepStrictEqual([out.sections.length, out.sections[0].template, out.sections[0].total], [1, "Engine", 3]);
  assert.deepStrictEqual(out.sections[0].users[0].extra, ["tak_C"], "full group names: Update Template sends them back");
  assert.strictEqual(out.sections[0].agencyColor, "#0d47a1", "banner follows the agency color");
  assert.deepStrictEqual(out.channels, { tak_B: { name: "B", agency: "" }, tak_C: { name: "C", agency: "" } });

  // Full agency name instead of the abbreviation; unowned or odd names stay whole.
  const AGENCIES = [{ suffix: "cfd", name: "City Fire Department", groupPrefix: "CFD" }];
  const shown = (name, attributes) => review.describeChannel({ name, attributes }, AGENCIES);
  assert.deepStrictEqual(shown("tak_CFD - Wildland - North"), { name: "Wildland - North", agency: "City Fire Department" });
  assert.deepStrictEqual(shown("tak_State - Mutual"), { name: "State - Mutual", agency: "" });
  assert.deepStrictEqual(
    shown("tak_Rescue", { created_type: "agency", created_type_detail: "City Fire Department" }),
    { name: "Rescue", agency: "City Fire Department" }
  );

  // The confirm says whether people get emailed, from the real settings.
  const emailKeys = { EMAIL_ENABLED: "true", EMAIL_GROUP_CHANGES_ENABLED: "true", SMTP_HOST: "smtp.example.com", SMTP_FROM: "tak@example.com" };
  const settingsSvc = require("../services/settings.service");
  const getSetting = settingsSvc.get;
  const emailsOn = async (patch) => {
    const values = { ...emailKeys, ...patch };
    settingsSvc.get = (key, fallback) => (key in values ? values[key] : getSetting(key, fallback));
    return (await review.getReview()).emailsOn;
  };
  assert.strictEqual(await emailsOn({}), true);
  for (const off of [{ EMAIL_ENABLED: "false" }, { EMAIL_GROUP_CHANGES_ENABLED: "false" }, { SMTP_HOST: "" }]) {
    assert.strictEqual(await emailsOn(off), false, JSON.stringify(off));
  }
  settingsSvc.get = getSetting;
  const sig = (u) => out.sections.flatMap((s) => s.users).find((x) => x.id === u.id).signature;

  a.groups = ["1", "3"];

  // A user who changed since the list was opened is left alone.
  const stale = await review.applyReview({ action: "reset", items: [{ id: a.id, signature: sig(a) }] });
  assert.deepStrictEqual([stale.updated.length, stale.skipped, resets.length], [0, 1, 0]);

  // Reset keeps groups that are not the template's business (admin group 9).
  await review.applyReview({ action: "reset", items: [{ id: b.id, signature: sig(b) }] });
  assert.deepStrictEqual(resets[0].groups, ["1", "2", "9"]);
  assert.strictEqual(resets[0].opts.currentTemplate, "Engine");
  assert.strictEqual(resets[0].opts.preserveMutualAidGroups, true);

  // New template: built to fit the users, who keep every group they have.
  const replace = pgCache.replaceTemplates;
  pgCache.replaceTemplates = (next) => { pgCache.caches.templates = next; };
  const make = (input) => review.createTemplateForUsers({ agency: "cfd", ...input });
  const itemsFor = async (...list) => {
    const found = (await review.getReview()).sections.flatMap((x) => x.users);
    return list.map((u) => ({ id: u.id, signature: found.find((x) => x.id === u.id).signature }));
  };
  const allBefore = all;
  const colored = TEMPLATES.map((t) => (t.name === "Engine" ? { ...t, colorOverride: "Red", isDefault: true } : t));
  pgCache.caches.templates = colored;
  const [x1, x2, m1] = (all = [user("Engine", ["1", "2", "3"]), user("Engine", ["1", "3"]), user("Engine", ["1"])]);
  const items = await itemsFor(x1, x2);
  const resetsBefore = resets.length;
  await assert.rejects(make({ template: "Engine", name: "ladder", group: "tak_C", items }), /already exists/);
  await assert.rejects(make({ template: "Engine", name: " ", group: "tak_C", items }), /name is required/);
  await assert.rejects(make({ agency: "other", template: "Engine", name: "X", group: "tak_C", items }), /Invalid agency/);
  await assert.rejects(make({ template: "Engine", name: "X", group: "tak_C", items: [{ id: x1.id, signature: "old" }] }), /changed since/);
  assert.strictEqual(pgCache.caches.templates, colored, "a refused request creates nothing");

  let made = await make({ template: "Engine", name: "Engine Plus", group: "tak_C", items });
  assert.deepStrictEqual(made.template, { name: "Engine Plus", agencySuffix: "cfd", colorOverride: "Red", role: "Team Member", groups: ["tak_A", "tak_B", "tak_C"], isDefault: false });
  assert.deepStrictEqual([made.updated.length, resets.length], [2, resetsBefore], "only the template name changes");
  assert.strictEqual(x1.attributes.current_template, "Engine Plus");
  x1.current_template = x2.current_template = "Engine Plus";
  const left = (await review.getReview()).sections.find((x) => x.template === "Engine Plus");
  assert.deepStrictEqual(left.users.map((u) => [u.id, u.missing]), [[x2.id, ["tak_B"]]], "other differences stay listed");

  made = await make({ template: "Engine", name: "Engine Lite", group: "tak_B", items: await itemsFor(m1) });
  assert.deepStrictEqual(made.template.groups, ["tak_A"], "a missing group is left out");

  // Deleted template: what most of them have, admin groups ignored; the old name can be reused.
  const gone = (all = [user("Gone", ["1", "2", "9"]), user("Gone", ["2", "1"]), user("Gone", ["3"])]);
  assert.deepStrictEqual((await review.getReview()).sections[0].common, { groups: ["tak_A", "tak_B"], count: 2 });
  made = await make({ template: "Gone", name: "Gone", items: await itemsFor(...gone) });
  assert.deepStrictEqual([made.template.groups, made.updated.length], [["tak_A", "tak_B"], 3]);
  pgCache.replaceTemplates = replace;
  pgCache.caches.templates = TEMPLATES;
  all = allBefore;
  writes.length = 0;

  // One group at a time: the other difference stays as it is.
  const two = user("Engine", ["1", "3"]);
  all.push(two);
  const twoSig = (await review.getReview()).sections[0].users.find((x) => x.id === two.id).signature;
  await review.applyReview({ action: "reset", group: "tak_B", items: [{ id: two.id, signature: twoSig }] });
  assert.deepStrictEqual(resets.pop().groups, ["1", "3", "2"], "B added, C not removed");
  await review.applyReview({ action: "reset", group: "tak_C", items: [{ id: two.id, signature: twoSig }] });
  assert.deepStrictEqual(resets.pop().groups, ["1"], "C removed, B not added");
  all.pop();

  // Relabel never touches groups.
  await review.applyReview({ action: "relabel", items: [{ id: c.id, signature: sig(c) }] });
  assert.strictEqual(c.attributes.current_template, review.MANUAL);
  assert.strictEqual(resets.length, 1);
  assert.ok(!(await review.getReview()).sections.some((x) => x.users.some((u) => u.id === c.id)), "switched to Manual = settled");
  await assert.rejects(review.applyReview({ action: "ignore", items: [{ id: "x" }] }), /Unknown action/);

  // ---- a template save reaches its users however many groups exist ----
  const many = Array.from({ length: 1500 }, (_, i) => ({ pk: String(1000 + i), name: `tak_G${String(i).padStart(4, "0")}` }));
  const groupsSvc = require("../services/groups.service");
  const realBulk = groupsSvc.applyBulkGroupMembership;
  const added = [];
  directoryRepo.listAllLocalGroups = async () => many;
  directoryRepo.searchGroupsPaged = async () => ({ groups: many.slice(0, 500) });
  directoryRepo.listUsersByTemplate = async () => [user("Engine", ["1000"])];
  groupsSvc.applyBulkGroupMembership = async (id, action, pks) => { added.push([id, action]); return { affectedPks: pks, changed: pks.length }; };
  await users.syncUsersForTemplateSave({
    agencySuffix: "cfd", fromTemplateName: "Engine", templateGroupNames: ["tak_G0000", "tak_G1400"], applyGroupOverwrite: true,
  });
  assert.deepStrictEqual(added, [["2400", "add"]], "group #1401 is added, not skipped");
  await users.syncUsersForBulkTemplateGroupDelta({ templates: [{ agencySuffix: "cfd", name: "Engine" }], groupName: "tak_G1400", action: "add" });
  assert.strictEqual(added.at(-1)[0], "2400");
  groupsSvc.applyBulkGroupMembership = realBulk;
  directoryRepo.listAllLocalGroups = async () => GROUPS;

  // ---- nudges after mass assign / unassign ----
  all = [user("Engine", ["1", "2", "3"]), user(review.MANUAL, ["3"])];
  const ids = all.map((u) => u.id);
  const [nudge, ...rest] = await review.buildTemplateNudges("3", "add", ids);
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual([nudge.template, nudge.users, nudge.total, nudge.group], ["Engine", 1, 3, "tak_C"]);
  assert.deepStrictEqual(await review.buildTemplateNudges("1", "add", ids), [], "template already has it");
  assert.strictEqual((await review.buildTemplateNudges("1", "remove", ids)).length, 1);
  assert.deepStrictEqual(await review.buildTemplateNudges("8", "add", ids), [], "no nudge for mutual aid groups");

  // ---- worker auto-fill: blanks only ----
  const drifted = user("Engine", ["1"]);
  const noRole = user("Engine", ["1", "2"], { role: "" });
  const blank = user("", ["3"]);
  all = [drifted, noRole, blank];
  writes.length = 0;
  db.query = async (sql) => /FROM users/.test(sql)
    ? { rows: all.map((u) => ({ id: u.id })) }
    : { rows: TEMPLATES.map((t) => ({ name: t.name, agency_suffix: t.agencySuffix, color_override: t.colorOverride, groups: t.groups })) };
  assert.deepStrictEqual(await review.autoFill(), { roles: 1, templates: 1 });
  assert.deepStrictEqual(writes.map((w) => w.id), [noRole.id, blank.id]);
  assert.strictEqual(noRole.attributes.role, "Team Member");
  assert.strictEqual(blank.attributes.current_template, "Chief");
  assert.strictEqual(blank.attributes.agency_color, "Red");
  assert.match(src("worker.js"), /templateReview\.autoFill\(\)/);

  // ---- routes and pages ----
  const routes = src("routes/users.routes.js");
  for (const r of ['router.get("/template-review"', 'router.post("/template-review/apply"']) {
    const i = routes.indexOf(r);
    assert.ok(i > 0 && i < routes.indexOf('router.get("/:userId"'), `${r} before /:userId`);
    assert.match(routes.slice(i, i + 250), /isGlobalAdmin[\s\S]*403/);
  }
  const page = src("views/users.ejs");
  assert.ok(!/Dry Run|backfill-preview|migration pending/i.test(page), "old migration banners are gone");
  const script = src("public/template-review.js");
  for (const [, id] of script.matchAll(/\$\("(\w+)"\)/g)) assert.ok(page.includes(`id="${id}"`), `#${id} in users.ejs`);
  const batch = Number(/const BATCH = (\d+)/.exec(script)[1]);
  assert.ok(batch <= review.MAX_PER_REQUEST);
  const groupsPage = src("views/groups.ejs");
  assert.ok(groupsPage.indexOf("/template-nudge.js") < groupsPage.indexOf("showTemplateNudges"));
  assert.ok(groupsPage.includes('id="templateNudges"'));
  const nudgeWindow = {};
  new Function("window", src("public/template-nudge.js"))(nudgeWindow);
  const say = (action, n) =>
    nudgeWindow.TemplateNudge.message({ action, users: n, template: "Engine", agencyName: "City Fire", group: "tak_C" });
  assert.strictEqual(
    say("add", 1),
    '1 user on the "Engine" template (City Fire) now has "C", but the template doesn\'t include it. ' +
      "They may lose it the next time the template's groups / channels are edited. Add it to the template too?"
  );
  assert.match(say("add", 2), /^2 users .* now have "C"/);
  assert.match(say("remove", 1), /no longer has "C", but the template still includes it\. They may get it back .* Remove it from the template too\?$/);
  assert.match(say("remove", 2), /^2 users .* no longer have "C"/);
  const css = src("public/styles.css");
  const client = fs.readFileSync(path.join(__dirname, "..", "public", "template-review.js"), "utf8");
  // The confirm's two buttons share one row at equal width, phones included.
  assert.match(css, /\.templateReviewWarnActions \{\s*display: grid;\s*grid-template-columns: 1fr 1fr;/);
  assert.match(src("views/users.ejs"), /id="templateReviewWarnFacts"[\s\S]*class="templateReviewWarnActions"/);
  assert.match(client, /agency \? `\$\{title\} \(\$\{agency\}\)` : title/, "another agency's channel names its owner in plain text");
  assert.match(client, /\$\{n\} of \$\{capUsers\(section\.total\)\} \$\{n === 1 \? "Has" : "Have"\} An Extra Group \/ Channel/);
  assert.match(client, /\$\{n\} of \$\{capUsers\(section\.total\)\} \$\{n === 1 \? "Is" : "Are"\} Missing A Group \/ Channel/);
  assert.match(client, /names,\s*el\("div", "templateReviewButtons"/, "names open above the buttons");
  // Every button names its group / channel and who changes, and carries an icon.
  assert.match(client, /`Add \$\{shortName\(group\)\} To \$\{templateTitle\(template\)\}`/);
  assert.match(client, /`Remove \$\{shortName\(group\)\} From \$\{capUsers\(users\.length\)\}`/);
  assert.match(client, /ICONS = \{ "btn-accent": "\+", caution: "⇄", danger: "−", create: "" \}/);
  assert.match(css.slice(css.indexOf("Template Review (Users)")), /max-width: 640px[\s\S]*templateReviewButtons \.btn \{[\s\S]*min-height: 44px/);
  console.log("templateReview ok");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
