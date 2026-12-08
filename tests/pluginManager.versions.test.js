/**
 * Plugin Manager across ATAK versions (5.7 → 5.8):
 * - one build per plugin per ATAK version; a new version's build never replaces another version's
 * - the move-to-version plan classifies every plugin correctly
 * - version dropdowns default to the latest version
 * - the page groups builds per plugin and works on phones
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pluginsSvc = require("../services/plugins.service");
const planSvc = require("../services/pluginVersionPlan.service");

const root = path.join(__dirname, "..");
const viewSrc = fs.readFileSync(path.join(root, "views", "plugin-manager.ejs"), "utf8");
const serviceSrc = fs.readFileSync(path.join(root, "services", "plugins.service.js"), "utf8");
const routesSrc = fs.readFileSync(path.join(root, "routes", "plugins.routes.js"), "utf8");
const syncSrc = fs.readFileSync(path.join(root, "services", "pluginUpdateSync.service.js"), "utf8");

// ---- replace rules ----
{
  const { findReplaceTarget, pickStoredFilename, inheritedPluginSettings } = pluginsSvc;
  const b57 = { id: "plugin-1", package_name: "com.x.plugin", atakVersion: "5.7.0", filename: "x.apk", favorite: true, description: "Edited" };
  const other = { id: "plugin-2", package_name: "com.y.plugin", atakVersion: "5.8.0", filename: "plugin.apk" };
  const legacy = { id: "plugin-3", filename: "manual.apk" };
  const list = [b57, other, legacy];

  // A 5.8 build of the same plugin with the same file name must not delete the 5.7 build.
  assert.strictEqual(findReplaceTarget(list, { packageName: "com.x.plugin", atakVersion: "5.8.0", filename: "x.apk" }), null);
  // TAK.gov's "plugin.apk" fallback name must not delete a different plugin.
  assert.strictEqual(findReplaceTarget(list, { packageName: "com.z.plugin", atakVersion: "5.8.0", filename: "plugin.apk" }), null);
  // Same plugin, same ATAK major.minor (patch differs) → replaces.
  assert.strictEqual(findReplaceTarget(list, { packageName: "com.x.plugin", atakVersion: "5.7.2", filename: "x-new.apk" }), b57);
  // Package-less files still replace by file name.
  assert.strictEqual(findReplaceTarget(list, { packageName: null, filename: "manual.apk" }), legacy);
  // A packaged build never replaces a package-less file by name.
  assert.strictEqual(findReplaceTarget(list, { packageName: "com.q", atakVersion: "5.8.0", filename: "manual.apk" }), null);

  assert.strictEqual(pickStoredFilename(list, "x.apk", null), "x-2.apk");
  assert.strictEqual(pickStoredFilename(list, "x.apk", b57), "x.apk");
  assert.strictEqual(pickStoredFilename(list, "fresh.apk", null), "fresh.apk");

  // The 5.8 build inherits the plugin's "recommended" star and edited description.
  assert.deepStrictEqual(inheritedPluginSettings(list, "com.x.plugin", null), { favorite: true, description: "Edited" });
  assert.deepStrictEqual(inheritedPluginSettings(list, "com.new", null), { favorite: false, description: null });

  assert.strictEqual(pluginsSvc.atakVersionFromPluginApi("com.atakmap.app@5.8.0.CIV"), "5.8.0");
  assert.strictEqual(pluginsSvc.atakVersionFromPluginApi(""), null);

  // Both download paths and uploads use the rules.
  assert.ok((serviceSrc.match(/findReplaceTarget\(manifest\.plugins/g) || []).length >= 3, "downloads and uploads must use findReplaceTarget");
  // TAK.gov updates pin the ATAK version they looked the plugin up under.
  assert.match(serviceSrc, /atakVersion: getAtakVersionValue\(takGovItem\) \|\| productVersion/);
  // Older uploads learn their ATAK version from the APK at sync time.
  assert.match(syncSrc, /atakVersionFromPluginApi\(meta\.pluginApi\)/);
}

// ---- TAK.gov versions only count when plugins are listed (default = real latest) ----
assert.match(
  serviceSrc,
  /success: out\.success && Array\.isArray\(out\.plugins\) && out\.plugins\.length > 0/,
  "TAK.gov version discovery must skip versions with no plugins"
);

// ---- upgrade plan ----
(async () => {
  const installed = [
    { id: "p1", name: "Alpha", package_name: "com.a", source: "takwerx", atakVersion: "5.7.0", version: "1.0", exists: true },
    { id: "p2", name: "Bravo", package_name: "com.b", source: "tak.gov", atakVersion: "5.7.0", version: "2.0", exists: true },
    { id: "p3", name: "Charlie", package_name: "com.c", source: "upload", atakVersion: "5.7.0", exists: true },
    { id: "p4", name: "Delta", package_name: "com.d", source: "takwerx", atakVersion: "5.7.0", version: "1.0", exists: true },
    { id: "p5", name: "Delta", package_name: "com.d", source: "takwerx", atakVersion: "5.8.0", version: "1.1", exists: true },
    { id: "p6", name: "Echo", package_name: "com.e", source: "tak.gov", atakVersion: "5.7.0", version: "3.0", exists: true },
  ];
  function deps(linked) {
    return {
      listPlugins: () => installed,
      isTakGovLinked: async () => linked,
      takwerxCatalog: async (v) => ({
        success: true,
        versions: ["5.8.0", "5.7.0"],
        plugins: v === "5.8.0" ? [{ package_name: "com.a", version: "1.2", apk_url: "https://github.com/takwerx/a/releases/download/v1/a.apk", atakVersion: "5.8.0" }] : [],
      }),
      takgovVersions: async () => ({ success: true, versions: ["5.8.0", "5.7.0"] }),
      takgovCatalog: async (v) => ({
        success: true,
        plugins: v === "5.8.0" ? [{ package_name: "com.e", version: "3.1 (99) - [5.8.0]", apk_url: "https://tak.gov/e.apk" }] : [],
      }),
    };
  }

  const plan = await planSvc.buildUpgradePlan({}, deps(true));
  assert.strictEqual(plan.success, true);
  assert.strictEqual(plan.to, "5.8.0", "defaults to the latest source version");
  assert.strictEqual(plan.from, "5.7", "defaults to the newest older version on the server");
  const by = Object.fromEntries(plan.items.map((it) => [it.name, it]));
  assert.strictEqual(by.Alpha.status, "ready");
  assert.strictEqual(by.Alpha.remote.atakVersion, "5.8.0");
  assert.strictEqual(by.Alpha.fromId, "p1");
  assert.strictEqual(by.Bravo.status, "unavailable");
  assert.strictEqual(by.Charlie.status, "manual");
  assert.strictEqual(by.Delta.status, "present");
  assert.strictEqual(by.Echo.status, "ready");
  assert.strictEqual(by.Echo.remote.atakVersion, "5.8.0", "TAK.gov remote pinned to target version");
  assert.strictEqual(plan.items[0].status, "ready", "ready items first");

  const unlinked = await planSvc.buildUpgradePlan({ to: "5.8" }, deps(false));
  const ub = Object.fromEntries(unlinked.items.map((it) => [it.name, it]));
  assert.strictEqual(ub.Bravo.status, "unlinked");
  assert.strictEqual(ub.Echo.status, "unlinked");
  assert.strictEqual(unlinked.to, "5.8.0");

  const none = await planSvc.buildUpgradePlan({}, {
    ...deps(false),
    takwerxCatalog: async () => ({ success: false, error: "offline" }),
  });
  assert.strictEqual(none.success, false);

  const versions = await planSvc.listSourceVersions(deps(true));
  assert.deepStrictEqual(versions.versions, ["5.8.0", "5.7.0"]);
  assert.strictEqual(versions.latest, "5.8.0");

  // ---- routes ----
  assert.match(routesSrc, /router\.get\("\/upgrade-plan"/);
  assert.match(routesSrc, /router\.get\("\/atak-versions"/);
  assert.match(routesSrc, /latestVersions: details\.latest/);

  // ---- view: dropdowns default to latest, no hard-coded ATAK version ----
  assert.doesNotMatch(viewSrc, /value="5\.\d\.0"/, "no hard-coded ATAK version option (it beat the latest version as the default)");
  assert.doesNotMatch(viewSrc, /\|\| "5\.\d\.0"/, "no hard-coded ATAK version fallback");
  const fill = viewSrc.match(/function fillVersionSelect[\s\S]*?\n  \}/);
  assert.ok(fill, "fillVersionSelect must exist");
  assert.match(fill[0], /versions\.indexOf\(userPick\) !== -1 \? userPick : versions\[0\]/);
  assert.ok((viewSrc.match(/fillVersionSelect\(els\.(takwerx|takgov)Version/g) || []).length === 2, "both sources use fillVersionSelect");

  // ---- view: grouped builds, bulk actions, move dialog ----
  assert.match(viewSrc, /class=\\"pm-builds\\"/);
  assert.match(viewSrc, /data-banner=\\"update-all\\"/);
  assert.doesNotMatch(viewSrc, /plugins are available|data-banner=\\"upgrade\\"/, "no 'ATAK X plugins are available' banner");
  assert.match(viewSrc, /\/api\/plugins\/upgrade-plan\?/);
  assert.match(viewSrc, /id="upgradeRemoveOld"/);
  assert.match(viewSrc, /class="modalStickyFooter pm-upgrade-footer"/);
  assert.match(viewSrc, /✓ On server/);

  // ---- view: clean card (star toggle, icon actions, older builds dimmed) ----
  assert.match(viewSrc, /pm-icon-btn pm-star/, "recommend is a star toggle, not a text button");
  assert.match(viewSrc, /aria-pressed=\\"" \+ g\.recommended/);
  assert.doesNotMatch(viewSrc, /Unrecommend"|☆ Recommend/, "no text Recommend/Unrecommend buttons");
  assert.doesNotMatch(viewSrc, /btn danger pm-btn-sm\\" type=\\"button\\" data-action=\\"delete\\"/, "per-build Remove is a quiet icon, not a solid red button");
  assert.match(viewSrc, /pm-icon-btn is-danger\\" type=\\"button\\" data-action=\\"delete\\"[^;]*aria-label=/);
  assert.match(viewSrc, /class=\\"pm-icon-btn\\" href=\\"\/api\/plugins\/[^;]*aria-label=/);
  assert.match(viewSrc, /\.pm-build\.is-older \.pm-build-main \{[^}]*opacity/);
  assert.match(viewSrc, /Add a description/);

  // ---- view: mobile ----
  const mobile = viewSrc.match(/@media \(max-width: 640px\) \{([\s\S]*?)\n  \}/);
  assert.ok(mobile, "plugin manager must have a 640px layout");
  assert.match(mobile[1], /\.pm-icon-btn \{[^}]*width: 40px; height: 40px/, "icon buttons get 40px tap targets on phones");
  assert.match(mobile[1], /\.pm-up-row \{[^}]*grid-template-columns/);
  assert.match(viewSrc, /@media \(max-width: 990px\)/);

  console.log("PASS pluginManager.versions.test.js");
})().catch((err) => {
  console.error("FAIL pluginManager.versions.test.js:", err && err.stack ? err.stack : err);
  process.exit(1);
});
