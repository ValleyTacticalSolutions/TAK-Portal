"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const marketplace = require("../services/cloudtakMarketplace.service");
const pluginPatch = require("../services/cloudtakMarketplace.patch");
const pluginAlign = require("../services/cloudtakMarketplace.align");
const store = require("../services/cloudtakMarketplace.store");
const settingsSvc = require("../services/settings.service");

const catalogPath = path.join(__dirname, "..", "catalog", "cloudtak-plugins.json");
const raw = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const normalized = marketplace.normalizeCatalog(raw);

assert.strictEqual(normalized.version, 1);
assert.ok(normalized.plugins.length >= 10, "seed catalog should include example plugins");

{
  const wmd = normalized.plugins.find((p) => p.id === "wmd-plotter");
  assert.ok(wmd, "wmd-plotter catalog entry present");
  assert.strictEqual(wmd.web.dest, "wmd-plotter");
  assert.ok(/cloudtak_wmdplotter_plugin/.test(wmd.repo), "wmd-plotter repo URL");
}

for (const p of normalized.plugins) {
  assert.ok(p.id, "plugin id");
  assert.ok(p.name, "plugin name");
  assert.ok(p.repo, "plugin repo");
  assert.ok(p.web && p.web.dest, "plugin web.dest");
  assert.ok(
    (p.detect || []).some((d) => String(d).startsWith("api/web/plugins/")),
    p.id + " detect includes legacy api/web path"
  );
  assert.ok(
    (p.detect || []).some((d) => String(d).startsWith("app/plugins/")),
    p.id + " detect includes CloudTAK 13.102+ app path"
  );
}
const matchAppOnlyDetect = marketplace.matchCatalogPlugin(
  { dest: "unexpected", detectHits: ["app/plugins/udash/index.ts"] },
  normalized.plugins
);
assert.strictEqual(matchAppOnlyDetect && matchAppOnlyDetect.id, "udash");
assert.strictEqual(marketplace.destFromPluginPath("app/plugins/rubber-sheet/index.ts"), "rubber-sheet");
assert.ok(marketplace.pluginDetectPaths(rubberSheetEntry()).some((p) => p === "app/plugins/rubber-sheet/index.ts"));
assert.match(marketplace.detectProbeLines(normalized.plugins), /app\/plugins\/rubber-sheet\/index\.ts/);
assert.match(marketplace.detectProbeLines(normalized.plugins), /DETECT_DEST %s/);

function rubberSheetEntry() {
  return normalized.plugins.find((p) => p.id === "rubber-sheet");
}

const scannedRubber = marketplace.parseScanStdout(
  [
    "SCAN_BEGIN",
    "PLUGIN\trubber-sheet\tdir\t1\tcloudtak-plugin-rubber-sheet\t\t\t",
    "DETECT_HIT app/plugins/rubber-sheet/index.ts",
    "DETECT_DEST rubber-sheet",
    "SCAN_END",
  ].join("\n"),
  normalized.plugins
);
assert.ok(scannedRubber.plugins.some((p) => p.dest === "rubber-sheet"));
assert.ok(scannedRubber.plugins.find((p) => p.dest === "rubber-sheet").detectHits.includes("app/plugins/rubber-sheet/index.ts"));
assert.strictEqual(
  marketplace.matchCatalogPlugin(scannedRubber.plugins.find((p) => p.dest === "rubber-sheet"), normalized.plugins).id,
  "rubber-sheet"
);
assert.strictEqual(
  marketplace.matchCatalogPlugin(
    { dest: "host-copy", packageName: "cloudtak-plugin-rubber-sheet", detectHits: [] },
    normalized.plugins
  ).id,
  "rubber-sheet"
);

const prevScan = store.readScanCache();
store.writeScanCache({
  ok: true,
  scannedAt: new Date().toISOString(),
  path: "/root/CloudTAK",
  plugins: [{ dest: "rubber-sheet", catalogId: null, origin: "host", onDisk: true }],
});
try {
  const ui = marketplace.buildUiPlugins({ skipRemoteSha: true });
  const row = ui.plugins.find((p) => p.id === "rubber-sheet");
  assert.ok(row, "rubber-sheet catalog row present");
  assert.strictEqual(row.installed, true, "on-disk rubber-sheet marks catalog row installed even without catalogId");
} finally {
  if (prevScan) store.writeScanCache(prevScan);
  else {
    try {
      fs.unlinkSync(require("path").join(store.DIR, "scan-cache.json"));
    } catch (_) {}
  }
}

const ids = normalized.plugins.map((p) => p.id);
assert.ok(ids.includes("quick-point-dropper"));
assert.ok(ids.includes("helloworld"));
assert.ok(ids.includes("dispatcher"));
assert.ok(ids.includes("livewx"));
assert.ok(ids.includes("replay"));
assert.ok(ids.includes("rubber-sheet"));
assert.ok(ids.includes("sidebar-configurator"));
const rubberSheet = normalized.plugins.find((p) => p.id === "rubber-sheet");
assert.strictEqual(rubberSheet.web.dest, "rubber-sheet");
assert.ok(rubberSheet.detect.some((d) => d.includes("app/plugins/rubber-sheet/")));
assert.match(marketplace.installRemoteScript("/root/CloudTAK", rubberSheet), /install\.sh/);
const sidebarConfigurator = normalized.plugins.find((p) => p.id === "sidebar-configurator");
assert.strictEqual(sidebarConfigurator.web.dest, "sidebar-configurator");
assert.ok(sidebarConfigurator.routes && sidebarConfigurator.routes.source === "server");
assert.ok(sidebarConfigurator.detect.some((d) => d.includes("app/plugins/sidebar-configurator/")));
assert.match(marketplace.installRemoteScript("/root/CloudTAK", sidebarConfigurator), /install\.sh/);
const replay = normalized.plugins.find((p) => p.id === "replay");
assert.strictEqual(replay.web.dest, "replay");
assert.strictEqual(!!replay.hidden, false, "replay is available in the marketplace UI");
assert.match(marketplace.uninstallRemoteScript("/root/CloudTAK", "replay", [], "replay"), /--remove/);
const replayInstall = marketplace.installRemoteScript("/root/CloudTAK", replay);
assert.match(replayInstall, /apply_plugin_patches/);
assert.match(replayInstall, /marketplace-install-status/);
assert.match(replayInstall, /exit "\$ec"/, "install.sh wrapper must exit with install status");
assert.match(replayInstall, /api\/stateless\/lib/, "reclaim/can_write cover Replay server lib paths");
assert.match(replayInstall, /install_ec" != 0[\s\S]*apply_plugin_patches/, "drifted patches only after install.sh failure");
{
  const installBranch = replayInstall.slice(
    replayInstall.indexOf('if [ -f "$REPO_DIR/install.sh" ]'),
    replayInstall.indexOf('elif [ -n "$INSTALL" ]')
  );
  assert.match(installBranch, /refuse_if_cloudtak_outside_plugin_range/);
  assert.match(installBranch, /run_plugin_install/);
  assert.doesNotMatch(installBranch, /run_as_writer/);
  assert.doesNotMatch(installBranch, /Clearing previous plugin files/);
  assert.match(
    installBranch,
    /patch does not apply\|Nothing was changed[\s\S]*drifted patch applicator was not run[\s\S]*apply_plugin_patches/
  );
  // Replay v1.5.0+ declares through v13.122.8 (same "through" / "supports" shapes).
  const replayHeader = "# Supported CloudTAK: v13.109.3 through v13.122.8 (every release in that range";
  const replayErr = "Nothing was changed. This plugin supports CloudTAK v13.109.3 - v13.122.8;";
  assert.deepStrictEqual(marketplace.parsePluginCloudtakRange(replayHeader), { min: "13.109.3", max: "13.122.8" });
  assert.deepStrictEqual(marketplace.parsePluginCloudtakRange(replayErr), { min: "13.109.3", max: "13.122.8" });
  assert.strictEqual(marketplace.parsePluginCloudtakRange("no range here"), null);
  const replayRange = { min: "13.109.3", max: "13.122.8" };
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.114.2", replayRange), "", "Replay v1.5.0 covers 13.114.2");
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.122.8", replayRange), "");
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.122.9", replayRange), "above");
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.109.3", replayRange), "");
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.109.2", replayRange), "below");
  assert.strictEqual(marketplace.cloudtakRangeMismatch("13.9.0", replayRange), "below");
  // Pre-1.5.0 Replay stopped at 13.113.0; marketplace must still refuse that pairing.
  assert.strictEqual(
    marketplace.cloudtakRangeMismatch("13.114.2", { min: "13.109.3", max: "13.113.0" }),
    "above"
  );
  assert.strictEqual(marketplace.compareCloudtakVersions("13.114.2", "13.113.0"), 1);
  assert.match(
    marketplace.summarizeCommandError(
      [
        "ERROR: patch does not apply cleanly: app/src/workers/atlas-database.ts",
        "Nothing was changed. This plugin supports CloudTAK v13.109.3 - v13.122.8;",
        "ERROR: cannot write /home/takwerx/CloudTAK/app/plugins as takwerx, even with sudo/docker elevation. Ask your admin to enable marketplace installs",
      ].join("\n")
    ),
    /supports CloudTAK v13\.109\.3 - v13\.122\.8/
  );
  assert.doesNotMatch(
    marketplace.summarizeCommandError(
      "ERROR: replay supports CloudTAK v13.109.3 - v13.122.8; this checkout is v13.200.0."
    ),
    /ask your admin/i
  );
}
assert.match(replayInstall, /strip_marketplace_plugin_tests/, "Replay api/test copies are stripped before image rebuild");
assert.ok(pluginPatch.isOptionalPatchTarget("api/test/fixtures/get_schema.json"));
assert.ok(!pluginPatch.isOptionalPatchTarget("app/src/workers/atlas-database.ts"));
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-partial-patch-repo-"));
  const ct = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-partial-patch-ct-"));
  const rel = path.join("app", "src", "workers", "atlas-database.ts");
  fs.mkdirSync(path.dirname(path.join(ct, rel)), { recursive: true });
  fs.mkdirSync(path.join(repo, "core-integration", "app", "src", "workers"), { recursive: true });
  const original = "alpha\nbeta\ngamma\n";
  fs.writeFileSync(path.join(ct, rel), original);
  const patch = [
    "--- a/app/src/workers/atlas-database.ts",
    "+++ b/app/src/workers/atlas-database.ts",
    "@@",
    " alpha",
    "-beta",
    "+BETA",
    " gamma",
    "@@",
    " missing-context",
    "-nope",
    "+NOPE",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(repo, "core-integration", rel + ".patch"), patch);
  const partial = pluginPatch.applyRepoPatches(repo, ct);
  assert.strictEqual(partial.ok, false);
  assert.ok(partial.skipped.some((s) => /atlas-database/.test(s)));
  assert.strictEqual(fs.readFileSync(path.join(ct, rel), "utf8"), original, "failed required hunk must not write the file");
}
// Replay v1.5.0: drifted applicator must pick one atlas-database layout variant, not all.
{
  assert.strictEqual(pluginPatch.isVersionedPatchVariant("atlas-database.ts.v13.114.1.patch"), true);
  assert.strictEqual(pluginPatch.isVersionedPatchVariant("atlas-database.ts.patch"), false);
  assert.ok(String(pluginPatch.patchFamilyKey("x/atlas-database.ts.v13.117.2.patch")).endsWith("atlas-database.ts.patch"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-atlas-variants-"));
  const ct = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-atlas-variants-ct-"));
  const rel = path.join("app", "src", "workers", "atlas-database.ts");
  const dir = path.join(repo, "core-integration", "app", "src", "workers");
  fs.mkdirSync(path.dirname(path.join(ct, rel)), { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  // Checkout matches the v13.114.1 layout (outbox), not the main (beta) layout.
  fs.writeFileSync(path.join(ct, rel), "alpha\noutbox\ngamma\n");
  const mainPatch = [
    "--- a/app/src/workers/atlas-database.ts",
    "+++ b/app/src/workers/atlas-database.ts",
    "@@",
    " alpha",
    "-beta",
    "+BETA",
    " gamma",
    "",
  ].join("\n");
  const variantPatch = [
    "--- a/app/src/workers/atlas-database.ts",
    "+++ b/app/src/workers/atlas-database.ts",
    "@@",
    " alpha",
    "-outbox",
    "+OUTBOX",
    " gamma",
    "",
  ].join("\n");
  const otherVariant = [
    "--- a/app/src/workers/atlas-database.ts",
    "+++ b/app/src/workers/atlas-database.ts",
    "@@",
    " alpha",
    "-remove-old",
    "+REMOVE",
    " gamma",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "atlas-database.ts.patch"), mainPatch);
  fs.writeFileSync(path.join(dir, "atlas-database.ts.v13.114.1.patch"), variantPatch);
  fs.writeFileSync(path.join(dir, "atlas-database.ts.v13.117.2.patch"), otherVariant);
  const families = pluginPatch.groupPatchFamilies([
    path.join(dir, "atlas-database.ts.v13.117.2.patch"),
    path.join(dir, "atlas-database.ts.patch"),
    path.join(dir, "atlas-database.ts.v13.114.1.patch"),
  ]);
  assert.strictEqual(families.size, 1);
  const order = [...families.values()][0].map((p) => path.basename(p));
  assert.deepStrictEqual(order, [
    "atlas-database.ts.patch",
    "atlas-database.ts.v13.114.1.patch",
    "atlas-database.ts.v13.117.2.patch",
  ]);
  const result = pluginPatch.applyRepoPatches(repo, ct);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(fs.readFileSync(path.join(ct, rel), "utf8"), "alpha\nOUTBOX\ngamma\n");
}
const helloworld = normalized.plugins.find((p) => p.id === "helloworld");
const udashHidden = normalized.plugins.find((p) => p.id === "udash");
assert.strictEqual(helloworld.hidden, true, "helloworld hidden while upstream repo 404s");
assert.strictEqual(udashHidden.hidden, true, "udash hidden while upstream repo 404s");
{
  const ui = marketplace.buildUiPlugins({ skipRemoteSha: true });
  assert.ok(ui.plugins.some((p) => p.id === "replay"), "replay listed in marketplace UI");
  assert.ok(!ui.plugins.some((p) => p.id === "helloworld"), "hidden helloworld omitted from marketplace list when not installed");
  assert.ok(!ui.plugins.some((p) => p.id === "udash"), "hidden udash omitted from marketplace list when not installed");
  assert.strictEqual(normalized.plugins.find((p) => p.id === "wmd-plotter").hidden, true, "wmd-plotter hidden from catalog (#118)");
  assert.ok(!ui.plugins.some((p) => p.id === "wmd-plotter"), "hidden wmd-plotter omitted from marketplace list when not installed");
  const crosstak = normalized.plugins.find((p) => p.id === "crosstak");
  assert.ok(crosstak, "crosstak catalog entry present (#135)");
  assert.ok(!crosstak.hidden, "crosstak not hidden");
  assert.strictEqual(crosstak.repo, "https://github.com/takwerx/cloudtak-crosstak-plugin.git");
  assert.ok(ui.plugins.some((p) => p.id === "crosstak"), "crosstak listed in marketplace UI (#135)");
  const camDepot = normalized.plugins.find((p) => p.id === "cam-depot");
  assert.ok(camDepot, "cam-depot catalog entry present");
  assert.ok(!camDepot.hidden, "cam-depot not hidden (no @ts-nocheck in upstream)");
  assert.strictEqual(camDepot.repo, "https://github.com/dfndr13/cloudtak-plugin-cam-depot.git");
  assert.strictEqual(camDepot.web.dest, "cam-depot");
  assert.strictEqual(camDepot.routes && camDepot.routes.source, "server");
  assert.ok(ui.plugins.some((p) => p.id === "cam-depot"), "cam-depot listed in marketplace UI");
  const terrainDownloader = normalized.plugins.find((p) => p.id === "terrain-data-downloader");
  assert.ok(terrainDownloader, "terrain-data-downloader catalog entry present");
  assert.ok(!terrainDownloader.hidden, "terrain-data-downloader not hidden");
  assert.strictEqual(
    terrainDownloader.repo,
    "https://github.com/ValleyTacticalSolutions/cloudtak-plugin-terrain-data-downloader.git"
  );
  assert.strictEqual(terrainDownloader.ref, "main");
  assert.strictEqual(terrainDownloader.web.dest, "terrain-data-downloader");
  assert.strictEqual(terrainDownloader.routes && terrainDownloader.routes.source, "server");
  assert.ok(
    !terrainDownloader.additionalActions || terrainDownloader.additionalActions.length === 0,
    "terrain-data-downloader has no additionalActions (egress/disk/refresh are not required manual steps)"
  );
  assert.ok(
    ui.plugins.some((p) => p.id === "terrain-data-downloader"),
    "terrain-data-downloader listed in marketplace UI"
  );
  const airAware = normalized.plugins.find((p) => p.id === "air-aware");
  assert.ok(airAware, "air-aware catalog entry present");
  assert.ok(!airAware.hidden, "air-aware not hidden");
  assert.strictEqual(
    airAware.repo,
    "https://github.com/ValleyTacticalSolutions/cloudtak-plugin-air-aware.git"
  );
  assert.strictEqual(airAware.ref, "main");
  assert.strictEqual(airAware.web.dest, "air-aware");
  // Air Aware 3.x has no server route: every request goes through CloudTAK's plugin proxy.
  assert.strictEqual(airAware.routes, null, "air-aware 3.x has no server route");
  assert.deepStrictEqual(airAware.proxy.origins, [
    "https://mapdepot.takwerx.org",
    "https://tfr.faa.gov",
    "https://services6.arcgis.com",
    "https://aviationweather.gov",
  ]);
  assert.strictEqual(airAware.bundle.minVersion, "3.0.0", "2.x bundles call the removed server route: never publish them");
  assert.ok(
    !airAware.additionalActions || airAware.additionalActions.length === 0,
    "air-aware has no additionalActions (egress/refresh are not required manual steps)"
  );
  assert.ok(ui.plugins.some((p) => p.id === "air-aware"), "air-aware listed in marketplace UI");
  const incidentManager = normalized.plugins.find((p) => p.id === "incident-manager");
  assert.ok(incidentManager, "incident-manager catalog entry present");
  assert.strictEqual(incidentManager.ref, "main", "incident-manager installs from main, not ccso");
  assert.strictEqual(marketplace.stageJob({ kind: "install", pluginId: "wmd-plotter", createdBy: "test" }).ok, false);
  const blockedHello = marketplace.stageJob({ kind: "install", pluginId: "helloworld", createdBy: "test" });
  assert.strictEqual(blockedHello.ok, false);
  assert.match(String(blockedHello.error || ""), /temporarily unavailable/i);
  assert.strictEqual(marketplace.stageJob({ kind: "install", pluginId: "udash", createdBy: "test" }).ok, false);
  // A plugin removed from the catalog can only be uninstalled.
  for (const kind of ["install", "update"]) {
    const gone = marketplace.stageJob({ kind, pluginId: "plugin-removed-from-catalog", createdBy: "test" });
    assert.strictEqual(gone.ok, false, kind + " of a removed plugin is refused");
    assert.match(String(gone.error || ""), /no longer in the CloudTAK Plugin Marketplace/);
  }
}

// #70: failed clone leaves error-only installed.json; must not count as installed or crash check-updates
{
  assert.strictEqual(marketplace.isMarketplaceInstalledRecord({ lastError: "clone failed", dest: "print" }), false);
  assert.strictEqual(
    marketplace.isMarketplaceInstalledRecord({ sha: "abc", installedAt: "2026-01-01T00:00:00.000Z", dest: "print" }),
    true
  );
  assert.strictEqual(
    marketplace.installedShaFromRow({ id: "print", scan: null }, { print: { sha: "deadbeef" } }),
    "deadbeef"
  );
  assert.strictEqual(
    marketplace.installedShaFromRow({ id: "print", scan: null }, { print: { lastError: "clone failed" } }),
    ""
  );
  assert.strictEqual(
    marketplace.installedShaFromRow({ id: "print", scan: { gitHead: "abc1234" } }, {}),
    "abc1234"
  );

  const prevInstalled = store.readInstalled();
  const prevFailScan = store.readScanCache();
  store.writeInstalled({
    plugins: {
      print: {
        dest: "print",
        lastError: "could not read Username for 'https://github.com'",
        lastErrorAt: new Date().toISOString(),
      },
      "rubber-sheet": {
        sha: "1111111",
        dest: "rubber-sheet",
        installedAt: new Date().toISOString(),
      },
    },
  });
  store.writeScanCache({
    ok: true,
    scannedAt: new Date().toISOString(),
    path: "/root/CloudTAK",
    plugins: [{ dest: "rubber-sheet", catalogId: "rubber-sheet", origin: "marketplace", onDisk: true, gitHead: "1111111" }],
  });
  try {
    const ui = marketplace.buildUiPlugins({ skipRemoteSha: true });
    const printRow = ui.plugins.find((p) => p.id === "print");
    assert.ok(printRow, "print catalog row present after failed install");
    assert.strictEqual(printRow.installed, false, "error-only print must not show as installed");
    assert.strictEqual(printRow.error, true);
    assert.match(String(printRow.errorMessage || ""), /could not read Username/);
    assert.strictEqual(printRow.scan, null);
    // Same null-scan path that previously threw in enrichUpdateShas / check-updates
    assert.doesNotThrow(() =>
      marketplace.installedShaFromRow(printRow, store.readInstalled().plugins)
    );
    const rubber = ui.plugins.find((p) => p.id === "rubber-sheet");
    assert.strictEqual(rubber.installed, true, "successful install still marked installed");
  } finally {
    store.writeInstalled(prevInstalled || { plugins: {} });
    if (prevFailScan) store.writeScanCache(prevFailScan);
    else {
      try {
        fs.unlinkSync(path.join(store.DIR, "scan-cache.json"));
      } catch (_) {}
    }
  }
}
const drifted = [
  "import type ConfigStateful from '../config.js';",
  "import { randomUUID } from 'node:crypto';",
  "",
].join("\n");
const driftedPatch = [
  "--- a/pool.ts",
  "+++ b/pool.ts",
  "@@ -1,3 +1,4 @@",
  " import type ConfigStateful from '../config.js';",
  " import Sinks from './sinks.js';",
  "+import Recorder from './replay-recorder.js';",
  " import { randomUUID } from 'node:crypto';",
  "",
].join("\n");
const driftedOnce = pluginPatch.applyPatchToText(drifted, driftedPatch);
assert.ok(driftedOnce.ok);
assert.match(driftedOnce.text, /import Recorder from '\.\/replay-recorder\.js';/);
assert.ok(!driftedOnce.text.includes("Sinks"));
const driftedTwice = pluginPatch.applyPatchToText(driftedOnce.text, driftedPatch);
assert.strictEqual(driftedTwice.applied, 0);
assert.strictEqual(driftedTwice.text, driftedOnce.text);

// Replay hub patch: inserts must land BEFORE `};`, not after it (skipped weak anchor).
const hubSrc = [
  "export type SubmitCotsRequest = {",
  "    connection: number | string;",
  "    cots: CoT[];",
  "    write?: boolean;",
  "    broadcast?: boolean;",
  "    ensureProfile?: boolean;",
  "    ifPooled?: boolean;",
  "};",
  "",
  "export interface HubClient {",
  "    submitCots(req: SubmitCotsRequest): Promise<void>;",
  "}",
  "",
].join("\n");
const hubPatch = [
  "--- a/api/common/hub/index.ts",
  "+++ b/api/common/hub/index.ts",
  "@@ -53,6 +53,10 @@ export type SubmitCotsRequest = {",
  "     broadcast?: boolean;",
  "     ensureProfile?: boolean;",
  "     ifPooled?: boolean;",
  "+    // Tags every emitted feature's properties.replay - set explicitly (see",
  "+    // ConnectionPool.cots()) so a stale replay:true from an earlier playback",
  "+    // never survives on a CoT UID that's now genuinely live.",
  "+    replay?: boolean;",
  " };",
  " ",
  " export interface HubClient {",
  "",
].join("\n");
const hubOnce = pluginPatch.applyPatchToText(hubSrc, hubPatch);
assert.ok(hubOnce.ok, "hub patch applies");
assert.match(
  hubOnce.text,
  /ifPooled\?: boolean;\n    \/\/ Tags every emitted[\s\S]*?\n    replay\?: boolean;\n\};/,
  "replay field stays inside SubmitCotsRequest"
);
assert.doesNotMatch(
  hubOnce.text,
  /\};\n\n    \/\/ Tags every emitted[\s\S]*replay\?: boolean;\nexport interface/,
  "replay field must not be orphaned after closing brace"
);
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-orphan-"));
  fs.mkdirSync(path.join(tmp, "api/common/hub"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "api/stateful/lib"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "api/stateful/lib/replay-recorder.ts"), "export {};\n");
  fs.writeFileSync(
    path.join(tmp, "api/common/hub/index.ts"),
    [
      "export type SubmitCotsRequest = {",
      "    ifPooled?: boolean;",
      "};",
      "",
      "    // Tags every emitted feature's properties.replay - set explicitly (see",
      "    // ConnectionPool.cots()) so a stale replay:true from an earlier playback",
      "    // never survives on a CoT UID that's now genuinely live.",
      "    replay?: boolean;",
      "export interface HubClient {",
      "}",
      "",
    ].join("\n")
  );
  const notes = pluginPatch.repairOrphanedHubReplay(tmp);
  const fixed = fs.readFileSync(path.join(tmp, "api/common/hub/index.ts"), "utf8");
  assert.ok(notes.some((n) => /orphaned/.test(n)));
  assert.match(fixed, /ifPooled\?: boolean;\n    replay\?: boolean;\n\};/);
  assert.doesNotMatch(fixed, /\};\n\n    (?:\/\/[^\n]*\n)*    replay\?: boolean;\nexport interface/);
  const rb = marketplace.rebuildRemoteScript("/root/CloudTAK", "api");
  assert.match(rb, /repair_replay_hub_orphan/);
  assert.match(rb, /stateful\/routes\/cots/);
  assert.ok(rb.indexOf("repair_replay_hub_orphan") < rb.indexOf("docker compose --progress=plain"));
  fs.mkdirSync(path.join(tmp, "api/stateful/routes"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "api/stateful/routes/cots.ts"),
    [
      "            ifPooled: Type.Optional(Type.Boolean()),",
      "        }),",
      "            replay: Type.Optional(Type.Boolean()),",
      "        // comment",
      "",
    ].join("\n")
  );
  const cotsNotes = pluginPatch.repairOrphanedCotsReplay(tmp);
  assert.ok(cotsNotes.some((n) => /moved replay body/.test(n)));
  assert.match(
    fs.readFileSync(path.join(tmp, "api/stateful/routes/cots.ts"), "utf8"),
    /ifPooled: Type\.Optional\(Type\.Boolean\(\)\),\n            replay: Type\.Optional\(Type\.Boolean\(\)\),\n        \}\),/
  );
  fs.rmSync(tmp, { recursive: true, force: true });
}

// TS2353 case: cots.ts still passes replay but SubmitCotsRequest lacks it (no Replay plugin).
// Replay is gone, so the leftover cots wiring is stripped; the hub field is never added back.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hub-cots-replay-mismatch-"));
  fs.mkdirSync(path.join(tmp, "api/common/hub"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "api/stateful/routes"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "api/common/hub/index.ts"),
    ["export type SubmitCotsRequest = {", "    ifPooled?: boolean;", "};", "", "export interface HubClient {", "}", ""].join(
      "\n"
    )
  );
  fs.writeFileSync(
    path.join(tmp, "api/stateful/routes/cots.ts"),
    [
      "        ifPooled: Type.Optional(Type.Boolean()),",
      "        replay: Type.Optional(Type.Boolean()),",
      "    }),",
      "    const body = {",
      "        ifPooled: req.body.ifPooled,",
      "        replay: req.body.replay,",
      "    };",
      "",
    ].join("\n")
  );
  const notes = pluginPatch.repairReplayDriftArtifacts(tmp);
  assert.ok(!notes.some((n) => /replay field inside SubmitCotsRequest/.test(n)), "no hub field without Replay");
  assert.doesNotMatch(fs.readFileSync(path.join(tmp, "api/common/hub/index.ts"), "utf8"), /replay/);
  assert.doesNotMatch(fs.readFileSync(path.join(tmp, "api/stateful/routes/cots.ts"), "utf8"), /replay/);
  const alignNotes = pluginAlign.repairReplayDriftArtifacts(tmp);
  assert.deepStrictEqual(alignNotes, [], "align copy agrees: nothing left to change");
  fs.rmSync(tmp, { recursive: true, force: true });
}
assert.ok(!ids.includes("lightning"));

const gh = marketplace.parseGitHubRepo(
  "https://github.com/ValleyTacticalSolutions/cloudtak-plugin-quick-point-dropper.git"
);
assert.deepStrictEqual(gh, {
  owner: "ValleyTacticalSolutions",
  repo: "cloudtak-plugin-quick-point-dropper",
});

assert.strictEqual(marketplace.normalizeInstallScript("install.sh --no-build"), "./install.sh --no-build");
assert.strictEqual(marketplace.normalizeInstallScript("./setup.sh"), "./setup.sh");

const qpd = normalized.plugins.find((p) => p.id === "quick-point-dropper");
assert.ok(qpd && qpd.web && qpd.web.dest === "quick-point-dropper");
const matchDest = marketplace.matchCatalogPlugin({ dest: "quick-point-dropper" }, normalized.plugins);
assert.strictEqual(matchDest && matchDest.id, "quick-point-dropper");

const matchRepoFolder = marketplace.matchCatalogPlugin(
  { dest: "cloudtak-plugin-quick-point-dropper" },
  normalized.plugins
);
assert.strictEqual(matchRepoFolder && matchRepoFolder.id, "quick-point-dropper");

const matchSpaced = marketplace.matchCatalogPlugin({ dest: "Quick Point Dropper" }, normalized.plugins);
assert.strictEqual(matchSpaced && matchSpaced.id, "quick-point-dropper");

const matchAlias = marketplace.matchCatalogPlugin({ dest: "ping" }, normalized.plugins);
assert.strictEqual(matchAlias && matchAlias.id, "cellphone");

const matchRepo = marketplace.matchCatalogPlugin(
  { dest: "unexpected", gitRemote: qpd.repo },
  normalized.plugins
);
assert.strictEqual(matchRepo && matchRepo.id, "quick-point-dropper");

const unknown = marketplace.matchCatalogPlugin({ dest: "totally-unknown" }, normalized.plugins);
assert.strictEqual(unknown, null);

assert.ok(marketplace.isHostPluginNoise("example.ts"));
assert.ok(marketplace.isHostPluginNoise("README.md"));
assert.ok(marketplace.isHostPluginNoise("readme.md"));
assert.ok(!marketplace.isHostPluginNoise("quick-point-dropper"));
assert.ok(
  marketplace.isHostPluginNoise(
    'OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH'
  ),
  "docker exec failure text is not a plugin dest"
);
assert.ok(marketplace.isHostPluginNoise("has spaces"), "dest names cannot contain spaces");

const ociNoiseScan = marketplace.parseScanStdout(
  [
    "SCAN_BEGIN",
    'PLUGIN\tOCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH\tdir\t1\t\t\t\t',
    "PLUGIN\tlegit-plugin\tdir\t1\t\t\t\t",
    "SCAN_END",
  ].join("\n"),
  normalized.plugins
);
assert.ok(!ociNoiseScan.plugins.some((p) => /OCI runtime/i.test(p.dest)), "parseScanStdout drops OCI noise");
assert.ok(ociNoiseScan.plugins.some((p) => p.dest === "legit-plugin"));

{
  const prevOciScan = store.readScanCache();
  store.writeScanCache({
    ok: true,
    scannedAt: new Date().toISOString(),
    path: "/root/CloudTAK",
    plugins: [
      {
        dest: 'OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH',
        catalogId: null,
        origin: "host",
        onDisk: true,
      },
    ],
  });
  try {
    const ui = marketplace.buildUiPlugins({ skipRemoteSha: true });
    assert.ok(
      !ui.plugins.some((p) => /OCI runtime/i.test(String(p.name || p.dest || ""))),
      "stale scan cache OCI noise must not appear as Not In Catalog plugin"
    );
  } finally {
    if (prevOciScan) store.writeScanCache(prevOciScan);
    else {
      try {
        fs.unlinkSync(path.join(store.DIR, "scan-cache.json"));
      } catch (_) {}
    }
  }
}

const caddy = require("../services/cloudtakMarketplace.caddy");
const caddyFile = [
  "{",
  "\temail admin@example.com",
  "}",
  "",
  "auth.example.com {",
  "\treverse_proxy authentik:9000",
  "}",
  "",
  "cloud.example.com {",
  "\tencode gzip",
  "\treverse_proxy cloudtak-api:5000",
  "}",
  "",
].join("\n");

const print = normalized.plugins.find((p) => p.id === "print");
assert.ok(print.additionalActions.some((a) => /caddy/i.test(JSON.stringify(a))));
assert.ok(print.additionalActions.some((a) => a.snippet && /print-api/.test(a.snippet)));
assert.ok(!print.additionalActions.some((a) => /Deploy the print plugin Docker/i.test(JSON.stringify(a))));
const printScript = marketplace.installRemoteScript("/root/CloudTAK", print);
assert.match(printScript, /Starting plugin Docker service/);
assert.match(printScript, /cloudtak-marketplace-plugins/);
assert.match(printScript, /Cleaning plugin runtime/);
assert.match(printScript, /docker rmi/);
assert.match(printScript, /docker image prune -f/);
assert.match(printScript, /ensure_caddy_on_cloudtak_network/);
assert.match(printScript, /Connected Caddy container/);
assert.doesNotMatch(printScript, /caddy_default/);
assert.doesNotMatch(printScript, /cloudtak_default/);
// Runtime child bash redefines docker()/elevate so depends_on rewrite works without docker group.
assert.match(printScript, /\.ctak-runtime-plugin\.sh[\s\S]*resolve_docker_bin[\s\S]*fix_overlay_depends/);
assert.match(printScript, /fix_overlay_depends[\s\S]*docker_cli run --rm -u 0/);
assert.match(printScript, /fix_overlay_depends[\s\S]*elevate_run "command -v node/);
assert.match(printScript, /host_caddy_needs_loopback/);
assert.match(printScript, /--loopback-publish/);
assert.match(printScript, /plugin repository not found or not accessible/);
assert.match(printScript, /GIT_TERMINAL_PROMPT=0 git_ok clone/);

const uninstallPrint = marketplace.uninstallRemoteScript("/root/CloudTAK", "print", [], "print");
assert.match(uninstallPrint, /Cleaning plugin runtime/);
assert.match(uninstallPrint, /docker rmi/);
assert.match(uninstallPrint, /docker image prune -f/);
assert.match(uninstallPrint, /cloudtak-marketplace-plugins/);
assert.match(uninstallPrint, /\.cache\/cloudtak-marketplace/);
assert.match(uninstallPrint, /api\/web\/src\/plugins/);
assert.match(uninstallPrint, /app\/plugins\/\$DEST/);
assert.match(uninstallPrint, /cloudtak_web_rel/);
assert.match(uninstallPrint, /remove_plugin_tree/);
assert.match(uninstallPrint, /remove_plugin_dest_all_layouts/);
assert.match(uninstallPrint, /also clearing legacy api\/web paths/);
assert.match(uninstallPrint, /plugin path still present after uninstall/);
assert.match(uninstallPrint, /Removing \$target with elevated privileges/);
assert.match(uninstallPrint, /docker(_cli)? run --rm -u 0/);
assert.doesNotMatch(uninstallPrint, /rm -rf "\$TARGET"/);
assert.doesNotMatch(uninstallPrint, /docker compose -f "\$CF" -f "\$OVERRIDE" stop \)/);

const unknownUninstall = marketplace.uninstallRemoteScript("/root/CloudTAK", "host-only-plugin", [], "");
assert.match(unknownUninstall, /if \[ -z "\$ID" \]; then ID="\$DEST"; fi/);
assert.match(unknownUninstall, /api\/web\/plugins\/\$DEST/);
assert.match(unknownUninstall, /api\/web\/src\/plugins\/\$DEST/);
assert.match(unknownUninstall, /plugin-host-only-plugin\.ts/);
assert.match(unknownUninstall, /remove_plugin_tree "\$CT\/api\/stateless\/routes\/plugin-host-only-plugin\.ts"/);
assert.match(unknownUninstall, /cleanup_plugin_runtime/);

// #144: uninstall must remove every server/*.ts the plugin copied (d4h-sync.ts), not only plugin-d4h.ts
assert.deepStrictEqual(marketplace.guessPluginRouteFiles("d4h", "d4h", []), [
  "plugin-d4h.ts",
  "d4h-sync.ts",
  "d4h.ts",
]);
const d4hUninstall = marketplace.uninstallRemoteScript(
  "/root/CloudTAK",
  "d4h",
  marketplace.guessPluginRouteFiles("d4h", "d4h", []),
  "d4h"
);
assert.match(d4hUninstall, /remove_plugin_copied_routes/);
assert.match(d4hUninstall, /"\$root"\/server\/\*\.ts/);
assert.match(d4hUninstall, /remove_plugin_copied_routes "\$CACHE"/);
assert.match(d4hUninstall, /remove_plugin_tree "\$CT\/api\/stateless\/routes\/plugin-d4h\.ts"/);
assert.match(d4hUninstall, /remove_plugin_tree "\$CT\/api\/stateless\/routes\/d4h-sync\.ts"/);
const d4hInstall = marketplace.installRemoteScript("/root/CloudTAK", {
  id: "d4h",
  repo: "https://github.com/clptak/cloudtak-plugin-d4h.git",
  ref: "main",
  web: { dest: "d4h", source: "." },
  routes: { source: "server" },
});
assert.match(d4hInstall, /ROUTE_FILE/);
assert.match(d4hInstall, /basename "\$_rf"/);

const udash = normalized.plugins.find((p) => p.id === "udash");
const udashSnippet = udash.additionalActions.find((a) => caddy.isCaddyAction(a)).snippet;
const printSnippet = print.additionalActions.find((a) => caddy.isCaddyAction(a)).snippet;
const withUdash = caddy.applyCaddySnippets(caddyFile, [udashSnippet]);
assert.strictEqual(withUdash.ok, true);
assert.match(withUdash.text, /cloud\.example\.com \{[\s\S]*handle_path \/udash-api\*[\s\S]*reverse_proxy cloudtak-api:5000/);
assert.doesNotMatch(withUdash.text.split("cloud.example.com")[0], /udash/);
assert.strictEqual(caddy.applyCaddySnippets(withUdash.text, [udashSnippet]).changed, false);
const withPrint = caddy.applyCaddySnippets(caddyFile, [printSnippet]);
assert.strictEqual(withPrint.ok, true);
assert.match(withPrint.text, /^\(cloudtak_print\) \{/m);
assert.match(withPrint.text, /cloud\.example\.com \{[\s\S]*import cloudtak_print[\s\S]*reverse_proxy cloudtak-api:5000/);
assert.doesNotMatch(withPrint.text.split("cloud.example.com")[0], /import cloudtak_print/);
assert.strictEqual(caddy.applyCaddySnippets(withPrint.text, [printSnippet]).changed, false);
{
  // Host/systemd Caddy (infra-TAK): existing (cloudtak_print) pointing at loopback must not be overwritten.
  const hostPrint = [
    "(cloudtak_print) {",
    "\t@cloudtak_print path /print-api /print-api/*",
    "\thandle @cloudtak_print {",
    "\t\treverse_proxy 127.0.0.1:5010",
    "\t}",
    "}",
    "",
    "cloud.example.com {",
    "\timport cloudtak_print",
    "\treverse_proxy cloudtak-api:5000",
    "}",
    "",
  ].join("\n");
  const keepHost = caddy.applyCaddySnippets(hostPrint, [printSnippet]);
  assert.strictEqual(keepHost.ok, true);
  assert.strictEqual(keepHost.changed, false);
  assert.match(keepHost.text, /reverse_proxy 127\.0\.0\.1:5010/);
  assert.doesNotMatch(keepHost.text, /reverse_proxy cloudtak-print:5010/);
  assert.ok(caddy.appliedKeys([print], hostPrint).length > 0);

  // Fresh host/systemd Deploy To Caddy rewrites catalog DNS → loopback.
  assert.deepStrictEqual(caddy.snippetsForCaddyVia([printSnippet], "docker"), [printSnippet]);
  const hostSnips = caddy.snippetsForCaddyVia([printSnippet], "systemd");
  assert.strictEqual(hostSnips.length, 1);
  assert.match(hostSnips[0], /reverse_proxy 127\.0\.0\.1:5010/);
  assert.doesNotMatch(hostSnips[0], /cloudtak-print/);
  assert.deepStrictEqual(caddy.containerUpstreamsFromSnippets(hostSnips), []);
  const fileSnips = caddy.snippetsForCaddyVia([printSnippet], "file");
  assert.match(fileSnips[0], /reverse_proxy 127\.0\.0\.1:5010/);
  const freshHost = caddy.applyCaddySnippets(caddyFile, hostSnips);
  assert.strictEqual(freshHost.ok, true);
  assert.match(freshHost.text, /reverse_proxy 127\.0\.0\.1:5010/);
  assert.doesNotMatch(freshHost.text, /reverse_proxy cloudtak-print:5010/);
  // Re-deploy with loopback snippet must still leave an existing infra-TAK block alone.
  assert.strictEqual(caddy.applyCaddySnippets(hostPrint, hostSnips).changed, false);
}
assert.strictEqual(caddy.applyCaddySnippets("a.example.com {\n\treverse_proxy other:1\n}\n\nb.example.com {\n\treverse_proxy other:2\n}\n", [udashSnippet]).ok, false);
const hostFile = [
  "{",
  "\tgrace_period 10s",
  "}",
  "",
  "portal.example.com {",
  "\trespond <<PAGE",
  "\t\t<style>body{color:#fff</style>",
  "\t\tPAGE 200",
  "}",
  "",
  "# CloudTAK Web UI",
  "map.example.com {",
  "\treverse_proxy 127.0.0.1:5000",
  "}",
  "",
  "# CloudTAK Tile Server",
  "tiles.map.example.com {",
  "\treverse_proxy 127.0.0.1:5002",
  "}",
  "",
].join("\n");
const onMap = caddy.applyCaddySnippets(hostFile, [printSnippet]);
assert.strictEqual(onMap.ok, true);
assert.match(onMap.text, /map\.example\.com \{[\s\S]*import cloudtak_print[\s\S]*reverse_proxy 127\.0\.0\.1:5000/);
assert.doesNotMatch(onMap.text.split("map.example.com")[1].split("tiles.map")[0], /body\{color/);
assert.doesNotMatch(onMap.text.split("tiles.map.example.com")[1], /import cloudtak_print/);
assert.strictEqual(caddy.applyCaddySnippets(onMap.text, [printSnippet], { host: "map.example.com" }).changed, false);
assert.match(onMap.text, /\(cloudtak_print\) \{[\s\S]*map\.example\.com \{/);
assert.doesNotMatch(onMap.text.split("map.example.com")[1], /\(cloudtak_print\)/);
const earlyMarker = [
  "# --- User-added blocks (do not remove) ---",
  "# Anything below this line survives every infra-TAK regeneration.",
  "# Add custom site blocks here (extra domains, redirects, monitors).",
  "",
].join("\n") + hostFile;
const inSection = caddy.applyCaddySnippets(earlyMarker, [printSnippet]);
assert.strictEqual(inSection.ok, true);
const earlyMarkerAt = inSection.text.indexOf("# --- User-added blocks (do not remove) ---");
const earlySnippetAt = inSection.text.indexOf("(cloudtak_print)");
assert.ok(earlySnippetAt > earlyMarkerAt);
assert.ok(earlySnippetAt < inSection.text.indexOf("map.example.com"));
assert.strictEqual(caddy.applyCaddySnippets(inSection.text, [printSnippet]).changed, false);
const lateMarker = hostFile + [
  "# --- User-added blocks (do not remove) ---",
  "# Anything below this line survives every infra-TAK regeneration.",
  "# Add custom site blocks here (extra domains, redirects, monitors).",
  "",
].join("\n");
const beforeSite = caddy.applyCaddySnippets(lateMarker, [printSnippet]);
assert.strictEqual(beforeSite.ok, true);
assert.ok(beforeSite.text.indexOf("(cloudtak_print)") < beforeSite.text.indexOf("map.example.com"));
assert.ok(beforeSite.text.indexOf("(cloudtak_print)") < beforeSite.text.indexOf("# --- User-added blocks (do not remove) ---"));
assert.strictEqual(caddy.applyCaddySnippets(beforeSite.text, [printSnippet]).changed, false);
const udashApplied = caddy.appliedKeys([udash, print], withUdash.text);
assert.strictEqual(caddy.extraConfigStatus(udash.additionalActions, { available: true, applied: udashApplied }).complete, true);
assert.strictEqual(caddy.extraConfigStatus(udash.additionalActions, { available: true, applied: [] }).caddyPending, true);
assert.strictEqual(caddy.extraConfigStatus(print.additionalActions, { available: true, applied: caddy.appliedKeys([print], withPrint.text) }).complete, true);
assert.strictEqual(caddy.extraConfigStatus(print.additionalActions, { available: false, applied: [] }).caddyOnHost, false);
const discover = caddy.discoverScript("/home/takwerx/CloudTAK");
assert.match(discover, /--adapter caddyfile/);
assert.match(discover, /systemctl is-active caddy/);
assert.match(discover, /\$runtime inspect/);
assert.match(discover, /Caddyfile/);
assert.doesNotMatch(discover, /incident-manager/);
const applyHost = caddy.applyScript({
  b64: Buffer.from("{\n}\n", "utf8").toString("base64"),
  hostPath: "/etc/caddy/Caddyfile",
  via: "systemd",
  validateCmd: "caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile",
  reloadCmd: "systemctl reload caddy",
});
assert.match(applyHost, /marketplace-helper apply-caddyfile/);
assert.match(applyHost, /\/etc\/caddy\/Caddyfile/);
assert.match(applyHost, /need write access or marketplace-helper|Install\/grant marketplace-helper/i);
assert.match(applyHost, /caddy_validate_ok/);
assert.match(applyHost, /caddy_validate_permission_inconclusive/);
assert.match(applyHost, /\/var\/log\/caddy/);
assert.match(applyHost, /\/var\/lib\/caddy/);
assert.match(applyHost, /permission denied|EACCES/i);
assert.match(applyHost, /inconclusive.*continuing/i);
assert.doesNotMatch(applyHost, /sed '\/\^\[\[:space:\]\]\*\$\/d'/);
const probed = caddy.parseProbe("CADDY_NONE\n");
assert.strictEqual(probed.available, false);

assert.deepStrictEqual(
  caddy.containerUpstreamsFromSnippets([
    "(cloudtak_print) {\n\treverse_proxy cloudtak-print:5010\n}",
    "handle_path /udash-api* {\n\treverse_proxy cloudtak-plugin-udash-sidecar:3080\n}",
    "reverse_proxy 127.0.0.1:5000",
    "reverse_proxy 172.22.112.36:5000",
    "reverse_proxy map.example.com:443",
  ]),
  ["cloudtak-print", "cloudtak-plugin-udash-sidecar"]
);
const netScript = caddy.ensureSharedNetworkScript({
  caddyContainer: "caddy",
  upstreamNames: ["cloudtak-print"],
});
assert.match(netScript, /network connect/);
assert.match(netScript, /pick_network/);
assert.doesNotMatch(netScript, /caddy_default/);
assert.doesNotMatch(netScript, /cloudtak_default/);
assert.match(netScript, /cloudtak-print/);
const netOk = caddy.parseNetworkResult("NETWORK_OK\nstatus=connected\ncontainer=caddy\nnetwork=tak-stack_default\n");
assert.strictEqual(netOk.ok, true);
assert.strictEqual(netOk.network, "tak-stack_default");
assert.strictEqual(netOk.status, "connected");
assert.ok(udash.additionalActions.some((a) => /webhook sidecar/i.test(JSON.stringify(a))));
assert.ok(!udash.additionalActions.some((a) => /does not start/i.test(JSON.stringify(a))));
const udashScript = marketplace.installRemoteScript("/root/CloudTAK", udash);
assert.match(udashScript, /plugin node sidecar/);

const skydio = normalized.plugins.find((p) => p.id === "skydio");
assert.ok(skydio);
assert.ok(Array.isArray(skydio.sidecars) && skydio.sidecars.some((s) => s && s.dir === "relay-server"));
assert.ok(skydio.additionalActions.some((a) => caddy.isCaddyAction(a) && /skydio-relay/.test(a.snippet)));
const skydioScript = marketplace.installRemoteScript("/root/CloudTAK", skydio);
assert.match(skydioScript, /plugin node sidecar/);
assert.match(skydioScript, /SIDECAR_DIR_HINT='relay-server'/);
assert.match(skydioScript, /SIDECAR_PORT_HINT='8081'/);

assert.deepStrictEqual(
  marketplace.normalizeAdditionalActions({
    sidecars: [{ note: "Add Caddy /example" }],
  }).map((a) => a.text),
  ["Add Caddy /example"]
);
assert.deepStrictEqual(
  marketplace.normalizeAdditionalActions({
    sidecars: [{ note: "Marketplace does not start that sidecar." }],
  }),
  []
);

const bundled = store.readBundledCatalog();
assert.ok(Array.isArray(bundled.plugins) && bundled.plugins.length >= 10);

const livewx = normalized.plugins.find((p) => p.id === "livewx");
assert.ok(livewx);
assert.ok(livewx.csp && livewx.csp["img-src"].includes("https://mesonet.agron.iastate.edu"));
assert.ok(livewx.csp["connect-src"].includes("https://api.weather.gov"));
assert.ok(livewx.csp["connect-src"].includes("wss://ws1.blitzortung.org"));
assert.ok(livewx.csp["connect-src"].includes("wss://ws7.blitzortung.org"));
assert.ok(livewx.csp["connect-src"].includes("wss://ws8.blitzortung.org"));
assert.ok(livewx.csp["connect-src"].includes("wss://*.blitzortung.org"));
assert.ok(!livewx.csp["img-src"].some((s) => /blitzortung/i.test(s)));
assert.ok(!livewx.additionalActions.some((a) => /nginx/i.test(JSON.stringify(a))));
const installScript = marketplace.installRemoteScript("/root/CloudTAK", livewx);
assert.match(installScript, /Fetching latest plugin source/);
assert.match(installScript, /clone --quiet --depth 1 --single-branch --branch/);
assert.doesNotMatch(installScript, /fetch --depth 1 origin/);
assert.match(installScript, /Clearing previous plugin files at/);
assert.match(installScript, /rm -rf "\$PERSIST"/);
assert.match(installScript, /Normalizing flat plugin into lib/);
assert.match(installScript, /index\.ts imports \.\/lib\//);
assert.match(installScript, /rm -rf "\$target\/\.git"/);
assert.match(installScript, /NGINX_CSP_/);
assert.match(installScript, /docker-compose.marketplace.yml/);
assert.match(installScript, /Updating CloudTAK CSP overlay/);
assert.match(installScript, /sync_csp_override/);
assert.match(installScript, /Wrote docker-compose\.override\.yml so \.\/cloudtak\.sh update keeps plugin external sources/);
assert.match(installScript, /pin_csp_compose_file/);
assert.match(installScript, /COMPOSE_FILE=/);
assert.match(installScript, /Pinned COMPOSE_FILE in \.env so \.\/cloudtak\.sh update keeps plugin external sources/);
assert.match(installScript, /mesonet\.agron\.iastate\.edu/);
assert.match(installScript, /wss:\/\/ws1\.blitzortung\.org/);
assert.match(installScript, /wss:\/\/\*\.blitzortung\.org/);
assert.match(installScript, /apply_plugin_csp/);
assert.match(installScript, /cloudtak_web_rel/);
assert.match(installScript, /app\/plugins/);
assert.match(installScript, /Moving \$DEST from api\/web\/plugins to app\/plugins/);
assert.match(installScript, /Removing leftover \$_root\/\$DEST/);
// #177: the scan lists the first copy found, so an old copy in ANY other plugin root
// (e.g. a 0.1.4-ccso tree) must be cleared on install, not only api/web/plugins.
assert.match(installScript, /for _root in app\/plugins api\/web\/plugins api\/web\/src\/plugins app\/src\/plugins/);
assert.match(installScript, /docker compose --progress=plain/);
{
  const rebuild = marketplace.rebuildRemoteScript("/root/CloudTAK", "api");
  assert.match(rebuild, /=== CloudTAK rebuild: docker compose build/);
  assert.match(rebuild, /stdbuf -oL -eL tee/);
  assert.match(rebuild, /docker_compose_with_pull_retry docker compose --progress=plain/);
  assert.match(marketplace.formatRemoteLogLine("#12 DONE 45.2s"), /DONE 45\.2s/);
  assert.match(
    marketplace.formatRemoteLogLine(" => => # /home/etl/api/common/hub/index.ts"),
    /\/home\/etl\/api\/common\/hub\/index\.ts/
  );
  assert.match(marketplace.formatRemoteLogLine(" => => # ✖ 2 problems (2 errors, 0 warnings)"), /✖ 2 problems/);
  assert.strictEqual(marketplace.formatRemoteLogLine("dist/assets/index-abc.js  600.12 kB │ gzip: 180.01 kB"), "");
}
const uninstallScript = marketplace.uninstallRemoteScript("/root/CloudTAK", "livewx-radar", [], "livewx");
assert.match(uninstallScript, /\$CT\/app\/plugins\/\$DEST/);
assert.match(uninstallScript, /\$CT\/api\/web\/plugins\/\$DEST/);
assert.match(uninstallScript, /remove_plugin_dest_all_layouts "\$DEST"/);
assert.match(uninstallScript, /Uninstall: clearing/);
assert.match(uninstallScript, /plugin-livewx-radar\.ts/);
assert.match(uninstallScript, /plugin-livewx\.ts/);

assert.deepStrictEqual(
  marketplace.normalizeCsp({ csp: ["wss://*.example.org", "https://tiles.example.com"] }),
  {
    "connect-src": ["wss://*.example.org", "https://tiles.example.com"],
    "img-src": ["https://tiles.example.com"],
  }
);
assert.deepStrictEqual(
  marketplace.normalizeCsp({
    csp: { connect: "https://api.example.com", img: ["https://cdn.example.com"] },
  })["connect-src"],
  ["https://api.example.com"]
);
assert.ok(
  marketplace.normalizeCsp({
    additionalActions: [{ kind: "nginx-csp", snippet: "wss://*.blitzortung.org" }],
  })["connect-src"].includes("wss://*.blitzortung.org")
);
assert.deepStrictEqual(
  marketplace.normalizeCsp({
    additionalActions: [{ kind: "caddy", snippet: "handle_path /print-api* {\n\treverse_proxy cloudtak-print:5010\n}" }],
  }),
  {}
);

assert.match(uninstallPrint, /apply_plugin_csp/);
assert.match(uninstallPrint, /docker-compose.marketplace.yml/);

function writeFlatPluginFixture(dir, opts) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.ts"),
    opts.entrySource || "import x from './lib/foo.ts';\nexport default class P {}\n"
  );
  fs.writeFileSync(path.join(dir, "foo.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(dir, "MenuTemplate.vue"), "<template></template>\n");
  fs.writeFileSync(path.join(dir, "icon.svg"), "<svg></svg>\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# plugin\n");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "config"), "dummy\n");
}

const flatDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-flat-"));
writeFlatPluginFixture(flatDir, {});
const flatResult = marketplace.normalizeFlatSamplePluginTree(flatDir);
assert.strictEqual(flatResult.ok, true);
assert.strictEqual(flatResult.changed, true);
assert.ok(fs.existsSync(path.join(flatDir, "index.ts")), "index.ts stays at dest root");
assert.ok(fs.existsSync(path.join(flatDir, "lib", "foo.ts")));
assert.ok(fs.existsSync(path.join(flatDir, "lib", "MenuTemplate.vue")));
assert.ok(fs.existsSync(path.join(flatDir, "lib", "icon.svg")));
assert.ok(fs.existsSync(path.join(flatDir, "README.md")), "README stays at dest root");
assert.ok(!fs.existsSync(path.join(flatDir, "foo.ts")));
assert.ok(!fs.existsSync(path.join(flatDir, ".git")));
fs.rmSync(flatDir, { recursive: true, force: true });

const libExistsDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-lib-"));
writeFlatPluginFixture(libExistsDir, {});
fs.mkdirSync(path.join(libExistsDir, "lib"), { recursive: true });
fs.writeFileSync(path.join(libExistsDir, "lib", "already.ts"), "export {}\n");
const libExistsResult = marketplace.normalizeFlatSamplePluginTree(libExistsDir);
assert.strictEqual(libExistsResult.reason, "lib-exists");
assert.ok(fs.existsSync(path.join(libExistsDir, "foo.ts")), "do not nest when lib/ already exists");
assert.ok(!fs.existsSync(path.join(libExistsDir, ".git")), "still strip .git");
fs.rmSync(libExistsDir, { recursive: true, force: true });

const noLibImportDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-nolib-"));
writeFlatPluginFixture(noLibImportDir, {
  entrySource: "import Menu from './MenuTemplate.vue';\nexport default class P {}\n",
});
const noLibResult = marketplace.normalizeFlatSamplePluginTree(noLibImportDir);
assert.strictEqual(noLibResult.changed, false);
assert.ok(fs.existsSync(path.join(noLibImportDir, "foo.ts")), "do not nest without ./lib/ imports");
assert.ok(!fs.existsSync(path.join(noLibImportDir, "lib")));
fs.rmSync(noLibImportDir, { recursive: true, force: true });

assert.ok(marketplace.pluginEntryImportsLib("import x from './lib/foo.ts'"));
assert.ok(!marketplace.pluginEntryImportsLib("import x from './foo.ts'"));

const align = require("../services/cloudtakMarketplace.align");
assert.deepStrictEqual(
  align.readSubscriptionLoadKeys(`
    static async load(guid: string, opts: { reload?: boolean, missiontoken?: string, subscribed?: boolean } = {}) {}
  `),
  ["reload", "missiontoken", "subscribed"]
);
assert.deepStrictEqual(
  align.parseObjectProperties("{ token: await sessionToken(), missiontoken: missionAuthToken(mission), subscribed: true }").map((p) => p.key),
  ["token", "missiontoken", "subscribed"]
);

function writeAlignFixture(root, opts) {
  const webParts = opts.layout === "app" ? ["app"] : ["api", "web"];
  const webSrc = path.join(root, ...webParts, "src");
  const plugin = path.join(root, ...webParts, "plugins", "incident-manager", "src", "lib");
  if (opts.layout === "app") {
    fs.mkdirSync(path.join(root, "app"), { recursive: true });
    fs.writeFileSync(path.join(root, "app", "package.json"), "{}\n");
  }
  fs.mkdirSync(path.join(webSrc, "base"), { recursive: true });
  fs.mkdirSync(path.join(webSrc, "workers"), { recursive: true });
  fs.mkdirSync(path.join(webSrc, "utils"), { recursive: true });
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(
    path.join(webSrc, "base", "subscription.ts"),
    opts.subscription ||
      "export default class Subscription {\n  static async load(guid: string, opts: {\n    reload?: boolean,\n    missiontoken?: string,\n    subscribed?: boolean,\n  } = {}) { return this; }\n}\n"
  );
  fs.writeFileSync(
    path.join(webSrc, "workers", "atlas-connection.ts"),
    opts.atlas ||
      "export default class AtlasConnection {\n  connect(connection: string) { return connection; }\n  private scheduleReconnect(connection: string) { return connection; }\n}\n"
  );
  fs.writeFileSync(path.join(webSrc, "utils", "coordinateFormat.ts"), "export function formatCoordPair() { return ''; }\n");
  if (opts.extraCoord) {
    fs.mkdirSync(path.join(webSrc, "base", "utils"), { recursive: true });
    fs.writeFileSync(path.join(webSrc, "base", "utils", "coordinateFormat.ts"), "export function formatCoordPair() { return ''; }\n");
  }
  fs.writeFileSync(
    path.join(plugin, "irBriefing.ts"),
    "import Subscription from '../../../../src/base/subscription.ts';\nimport { formatCoordPair } from '../../../../src/base/utils/coordinateFormat.ts';\nexport async function loadIrBriefingFromMission(missionGuid: string, missionToken?: string) {\n  const sub = await Subscription.load(missionGuid, { token: missionToken ?? '' });\n  return formatCoordPair(sub);\n}\n"
  );
  fs.writeFileSync(
    path.join(plugin, "incidentSubscription.ts"),
    "import { Preferences } from '@capacitor/preferences';\nimport Subscription from '../../../../src/base/subscription.ts';\nexport async function sessionToken() {\n  const { value } = await Preferences.get({ key: 'token' });\n  return value || '';\n}\nexport async function loadIncidentSubscription(mission: { guid: string }) {\n  const sub = await Subscription.load(mission.guid, {\n    token: await sessionToken(),\n    missiontoken: mission.guid,\n    subscribed: true,\n  });\n  return sub;\n}\n"
  );
  fs.writeFileSync(
    path.join(plugin, "missionFeatures.ts"),
    "import { Preferences } from '@capacitor/preferences';\nimport Subscription from '../../../../src/base/subscription.ts';\nasync function sessionToken() {\n  const { value } = await Preferences.get({ key: 'token' });\n  return value || '';\n}\nasync function ensureConnOpen(worker: { conn: { isOpen: boolean, reconnect: (u: string) => Promise<void> }, username: string }) {\n  if (await worker.conn.isOpen) return;\n  await worker.conn.reconnect(await worker.username);\n}\nexport async function pushFeature(worker: { conn: { isOpen: boolean, reconnect: (u: string) => Promise<void> }, username: string }, missionGuid: string) {\n  await ensureConnOpen(worker);\n  return Subscription.load(missionGuid, {\n    token: await sessionToken(),\n    missiontoken: 'm',\n    subscribed: true,\n  });\n}\n"
  );
}

const alignRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-align-"));
writeAlignFixture(alignRoot, {});
const aligned = align.alignInstalledPlugins(alignRoot);
assert.ok(aligned.ok);
assert.ok(aligned.changes.some((line) => line.includes("coordinateFormat.ts") && line.includes("src/utils/coordinateFormat.ts")));
assert.ok(aligned.changes.some((line) => line.includes("token -> missiontoken")));
assert.ok(aligned.changes.some((line) => line.includes("dropped Subscription.load session token")));
assert.ok(aligned.changes.some((line) => line.includes("conn.reconnect -> conn.connect")));
const briefing = fs.readFileSync(path.join(alignRoot, "api", "web", "plugins", "incident-manager", "src", "lib", "irBriefing.ts"), "utf8");
assert.match(briefing, /from '\.\.\/\.\.\/\.\.\/\.\.\/src\/utils\/coordinateFormat\.ts'/);
assert.match(briefing, /missiontoken: missionToken \?\? ''/);
assert.doesNotMatch(briefing, /\btoken:/);
const incidentSub = fs.readFileSync(path.join(alignRoot, "api", "web", "plugins", "incident-manager", "src", "lib", "incidentSubscription.ts"), "utf8");
assert.match(incidentSub, /export async function sessionToken/);
assert.match(incidentSub, /missiontoken: mission\.guid/);
assert.doesNotMatch(incidentSub, /\btoken:/);
const features = fs.readFileSync(path.join(alignRoot, "api", "web", "plugins", "incident-manager", "src", "lib", "missionFeatures.ts"), "utf8");
assert.match(features, /worker\.conn\.connect\(/);
assert.doesNotMatch(features, /function sessionToken/);
assert.doesNotMatch(features, /Preferences/);
assert.doesNotMatch(features, /\btoken:/);
const alignedAgain = align.alignInstalledPlugins(alignRoot);
assert.deepStrictEqual(alignedAgain.changes, []);
fs.rmSync(alignRoot, { recursive: true, force: true });

const keepTokenRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-align-keep-"));
writeAlignFixture(keepTokenRoot, {
  subscription:
    "export default class Subscription {\n  static async load(guid: string, opts: { token?: string, missiontoken?: string } = {}) { return this; }\n}\n",
  atlas: "export default class AtlasConnection {\n  connect(connection: string) {}\n  reconnect(connection: string) { this.connect(connection); }\n}\n",
  extraCoord: true,
});
const kept = align.alignInstalledPlugins(keepTokenRoot);
assert.deepStrictEqual(kept.changes, []);
const keptBrief = fs.readFileSync(path.join(keepTokenRoot, "api", "web", "plugins", "incident-manager", "src", "lib", "irBriefing.ts"), "utf8");
assert.match(keptBrief, /base\/utils\/coordinateFormat\.ts/);
assert.match(keptBrief, /\{ token: missionToken \?\? '' \}/);
const keptFeatures = fs.readFileSync(path.join(keepTokenRoot, "api", "web", "plugins", "incident-manager", "src", "lib", "missionFeatures.ts"), "utf8");
assert.match(keptFeatures, /conn\.reconnect\(/);
fs.rmSync(keepTokenRoot, { recursive: true, force: true });

const lintRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-align-lint-"));
writeAlignFixture(lintRoot, {});
const lintPkg = path.join(lintRoot, "api", "web", "package.json");
fs.writeFileSync(
  lintPkg,
  JSON.stringify(
    {
      scripts: {
        lint: "eslint --config eslint.config.js ./src/ ./public/ ./plugins/",
        check: "vue-tsc",
      },
    },
    null,
    2
  ) + "\n"
);
const linted = align.alignInstalledPlugins(lintRoot);
assert.ok(linted.changes.some((line) => line.includes("image lint no longer includes marketplace plugin files")));
assert.ok(linted.changes.some((line) => line.includes("image typecheck no longer includes marketplace plugin files")));
const lintScripts = JSON.parse(fs.readFileSync(lintPkg, "utf8")).scripts;
assert.strictEqual(lintScripts.lint, "eslint --config eslint.config.js ./src/ ./public/");
assert.doesNotMatch(lintScripts.lint, /\.\/plugins/);
assert.strictEqual(lintScripts.check, "vue-tsc --project tsconfig.marketplace.json");
const checkConfig = JSON.parse(fs.readFileSync(path.join(lintRoot, "api", "web", "tsconfig.marketplace.json"), "utf8"));
assert.strictEqual(checkConfig.extends, "./tsconfig.json");
assert.ok(checkConfig.exclude.includes("plugins"));
const lintedAgain = align.alignInstalledPlugins(lintRoot);
assert.deepStrictEqual(lintedAgain.changes, []);
fs.rmSync(lintRoot, { recursive: true, force: true });

const appAlignRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-align-app-"));
writeAlignFixture(appAlignRoot, { layout: "app" });
const appLintPkg = path.join(appAlignRoot, "app", "package.json");
fs.writeFileSync(
  appLintPkg,
  JSON.stringify(
    {
      scripts: {
        lint: "eslint --config eslint.config.js ./src/ ./public/ ./plugins/",
        check: "vue-tsc",
      },
    },
    null,
    2
  ) + "\n"
);
fs.writeFileSync(
  path.join(appAlignRoot, "app", "eslint.config.js"),
  "export default tseslint.config(\n    eslint.configs.recommended,\n);\n"
);
fs.writeFileSync(
  path.join(appAlignRoot, "app", "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["src"], exclude: ["node_modules", "dist"] }, null, 2) + "\n"
);
const appLayout = align.detectWebLayout(appAlignRoot);
assert.strictEqual(appLayout.kind, "app");
assert.deepStrictEqual(align.listInstalledPluginDirs(appLayout.pluginsDir), ["incident-manager"]);
const appAligned = align.alignInstalledPlugins(appAlignRoot);
assert.ok(appAligned.ok);
assert.ok(!appAligned.skipped);
assert.ok(appAligned.changes.some((line) => line.includes("app/eslint.config.js")));
assert.ok(appAligned.changes.some((line) => line.includes("app/tsconfig.json")));
assert.ok(appAligned.changes.some((line) => line.startsWith("app/package.json:")));
const appEslint = fs.readFileSync(path.join(appAlignRoot, "app", "eslint.config.js"), "utf8");
assert.match(appEslint, /cloudtak-marketplace-plugins/);
assert.match(appEslint, /plugins\/incident-manager\/\*\*/);
const appTsconfig = JSON.parse(fs.readFileSync(path.join(appAlignRoot, "app", "tsconfig.json"), "utf8"));
assert.ok(appTsconfig.exclude.includes("plugins/incident-manager"));
assert.ok(appTsconfig.exclude.includes("node_modules"));
const appLintScripts = JSON.parse(fs.readFileSync(appLintPkg, "utf8")).scripts;
assert.doesNotMatch(appLintScripts.lint, /\.\/plugins/);
assert.match(appLintScripts.lint, /\.\/src\//);
const appBrief = fs.readFileSync(
  path.join(appAlignRoot, "app", "plugins", "incident-manager", "src", "lib", "irBriefing.ts"),
  "utf8"
);
assert.match(appBrief, /from '\.\.\/\.\.\/\.\.\/\.\.\/src\/utils\/coordinateFormat\.ts'/);
assert.ok(!fs.existsSync(path.join(appAlignRoot, "api", "web", "plugins")));
const appAlignedAgain = align.alignInstalledPlugins(appAlignRoot);
assert.deepStrictEqual(appAlignedAgain.changes, []);
fs.writeFileSync(
  path.join(appAlignRoot, "app", "eslint.config.js"),
  "export default tseslint.config(\n    eslint.configs.recommended,\n);\n"
);
fs.writeFileSync(
  path.join(appAlignRoot, "app", "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["src"], exclude: ["node_modules", "dist"] }, null, 2) + "\n"
);
const appReshield = align.alignInstalledPlugins(appAlignRoot);
assert.ok(appReshield.changes.some((line) => line.includes("app/eslint.config.js")));
assert.ok(appReshield.changes.some((line) => line.includes("app/tsconfig.json")));
assert.ok(!appReshield.changes.some((line) => line.includes("coordinateFormat")));
fs.rmSync(appAlignRoot, { recursive: true, force: true });

const apiLintRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-align-api-lint-"));
writeAlignFixture(apiLintRoot, {
  subscription:
    "export default class Subscription {\n  static async load(guid: string, opts: { token?: string, missiontoken?: string } = {}) { return this; }\n}\n",
  atlas: "export default class AtlasConnection {\n  connect(connection: string) {}\n  reconnect(connection: string) { this.connect(connection); }\n}\n",
  extraCoord: true,
});
const routesDir = path.join(apiLintRoot, "api", "stateless", "routes");
fs.mkdirSync(routesDir, { recursive: true });
fs.writeFileSync(path.join(routesDir, "plugin-demo.ts"), "export default function demo() { return 1 }\n");
fs.writeFileSync(path.join(routesDir, "helper-sync.ts"), "// @ts-nocheck\nexport default function helper() {}\n");
fs.writeFileSync(path.join(routesDir, "video.ts"), "export default function video() { return 1 }\n");
const retentionDir = path.join(apiLintRoot, "api", "stateless", "lib", "retention");
fs.mkdirSync(retentionDir, { recursive: true });
fs.writeFileSync(path.join(retentionDir, "replay.ts"), "const days = setting || 10;\n");
fs.writeFileSync(path.join(retentionDir, "chat.ts"), "export const chat = 1;\n");
fs.writeFileSync(path.join(apiLintRoot, "api", ".marketplace-owned-ts"), "api/stateless/lib/retention/replay.ts\n");
fs.writeFileSync(
  path.join(apiLintRoot, "api", "eslint.config.js"),
  "export default tseslint.config(\n" +
    "    /* cloudtak-marketplace-routes */\n" +
    "    { ignores: ['stateless/routes/plugin-*.ts', 'stateless/routes/replay.ts', 'test/replay*.ts'] },\n" +
    "    eslint.configs.recommended,\n" +
    ");\n"
);
fs.writeFileSync(
  path.join(apiLintRoot, "api", ".oxlintrc.json"),
  JSON.stringify(
    {
      ignorePatterns: ["dist/**", "stateless/routes/plugin-*.ts", "stateless/routes/replay.ts", "test/replay*.ts"],
    },
    null,
    4
  ) + "\n"
);
const apiLinted = align.alignInstalledPlugins(apiLintRoot);
assert.ok(apiLinted.changes.some((line) => line.includes("removed marketplace server-route lint ignores")));
assert.ok(apiLinted.changes.some((line) => line.includes(".marketplace-owned-ts")));
assert.ok(!apiLinted.changes.some((line) => line.includes("skips image typecheck")));
const demoRoute = fs.readFileSync(path.join(routesDir, "plugin-demo.ts"), "utf8");
assert.doesNotMatch(demoRoute, /@ts-nocheck/);
assert.strictEqual(demoRoute, "export default function demo() { return 1 }\n");
// Leftover / plugin-shipped @ts-nocheck must be stripped (#144) so OXLint ban-ts-comment cannot fail Deploy.
assert.ok(apiLinted.changes.some((line) => line.includes("helper-sync.ts") && line.includes("stripped @ts-nocheck")));
const helperRoute = fs.readFileSync(path.join(routesDir, "helper-sync.ts"), "utf8");
assert.doesNotMatch(helperRoute, /@ts-nocheck/);
assert.strictEqual(helperRoute, "export default function helper() {}\n");
const videoRoute = fs.readFileSync(path.join(routesDir, "video.ts"), "utf8");
assert.doesNotMatch(videoRoute, /@ts-nocheck/);
const retentionFile = fs.readFileSync(path.join(retentionDir, "replay.ts"), "utf8");
assert.doesNotMatch(retentionFile, /@ts-nocheck/);
assert.doesNotMatch(fs.readFileSync(path.join(retentionDir, "chat.ts"), "utf8"), /@ts-nocheck/);
assert.ok(!fs.existsSync(path.join(apiLintRoot, "api", ".marketplace-owned-ts")));
const apiEslint = fs.readFileSync(path.join(apiLintRoot, "api", "eslint.config.js"), "utf8");
assert.doesNotMatch(apiEslint, /cloudtak-marketplace-routes/);
assert.doesNotMatch(apiEslint, /plugin-\*\.ts/);
assert.doesNotMatch(apiEslint, /replay/);
const apiOxlint = JSON.parse(fs.readFileSync(path.join(apiLintRoot, "api", ".oxlintrc.json"), "utf8"));
assert.deepStrictEqual(apiOxlint.ignorePatterns, ["dist/**"]);
const apiLintedAgain = align.alignInstalledPlugins(apiLintRoot);
assert.deepStrictEqual(apiLintedAgain.changes, []);
fs.rmSync(apiLintRoot, { recursive: true, force: true });

const overlay = [
  "services:",
  "  cloudtak-print:",
  "    image: print",
  "    depends_on:",
  "      - cloudtak-api",
  "      - cloudtak-tiles",
  "      - cloudtak-store",
  "    environment:",
  "      - API_INTERNAL_URL=http://cloudtak-api:5000",
  "      - TILES_INTERNAL_URL=http://cloudtak-tiles:5002",
].join("\n") + "\n";
const baseServices = ["api", "store", "media", "postgis", "tiles"];
const fixed = align.rewriteComposeDepends(overlay, baseServices, "CloudTAK");
assert.match(fixed.text, /-\s+api/);
assert.match(fixed.text, /-\s+store/);
assert.match(fixed.text, /-\s+tiles/);
assert.doesNotMatch(fixed.text, /cloudtak-store/);
assert.match(fixed.text, /API_INTERNAL_URL=http:\/\/api:5000/);
assert.match(fixed.text, /TILES_INTERNAL_URL=http:\/\/tiles:5002/);
assert.doesNotMatch(fixed.text, /http:\/\/cloudtak-api:/);
assert.doesNotMatch(fixed.text, /http:\/\/cloudtak-tiles:/);
assert.ok(fixed.notes.some((n) => n.includes("cloudtak-api") && n.includes("api")));
assert.ok(fixed.notes.some((n) => /cloudtak-api -> api \(url\)/.test(n)));
assert.ok(fixed.notes.some((n) => /cloudtak-tiles -> tiles \(url\)/.test(n)));
const fixedAgain = align.rewriteComposeDepends(fixed.text, baseServices, "cloudtak");
assert.strictEqual(fixedAgain.text, fixed.text);
assert.deepStrictEqual(fixedAgain.notes, []);
const stackFolder = align.rewriteComposeDepends(overlay, baseServices, "tak-stack");
assert.match(stackFolder.text, /API_INTERNAL_URL=http:\/\/api:5000/);
assert.match(stackFolder.text, /-\s+api/);

// Host/systemd Caddy: Print-style expose-only overlay gets 127.0.0.1 publish.
const printExpose = [
  "services:",
  "  cloudtak-print:",
  "    image: print",
  "    expose:",
  '      - "5010"',
  "    environment:",
  "      - API_INTERNAL_URL=http://api:5000",
].join("\n") + "\n";
const looped = align.ensureLoopbackPublish(printExpose);
assert.match(looped.text, /ports:\n\s+- "127\.0\.0\.1:5010:5010"/);
assert.ok(looped.notes.some((n) => /127\.0\.0\.1:5010:5010/.test(n)));
assert.strictEqual(align.ensureLoopbackPublish(looped.text).text, looped.text);
const unbound = align.ensureLoopbackPublish(
  [
    "services:",
    "  cloudtak-print:",
    "    image: print",
    "    ports:",
    '      - "5010:5010"',
  ].join("\n") + "\n"
);
assert.match(unbound.text, /- "127\.0\.0\.1:5010:5010"/);
assert.doesNotMatch(unbound.text, /- "5010:5010"/);

const inline = align.rewriteComposeDepends(
  "services:\n  sidecar:\n    depends_on: [cloudtak-api, cloudtak-missing]\n",
  ["api"],
  "cloudtak"
);
assert.match(inline.text, /depends_on: \[api\]/);
assert.doesNotMatch(inline.text, /cloudtak-missing/);

const mapped = align.rewriteComposeDepends(
  "services:\n  worker:\n    depends_on:\n      cloudtak-store:\n        condition: service_healthy\n      other:\n        condition: service_started\n",
  ["store"],
  "cloudtak"
);
assert.match(mapped.text, /store:\n {8}condition: service_healthy/);
assert.doesNotMatch(mapped.text, /cloudtak-store/);
assert.doesNotMatch(mapped.text, /^\s+other:/m);

const solve = marketplace.summarizeCommandError(
  "Aligning marketplace plugins to the installed CloudTAK API\n#23 ERROR: process failed\n------\nfailed to solve: process \"/bin/sh -c cd web && npm run lint\" did not complete successfully: exit code: 1\n"
);
assert.match(solve, /failed to solve/);
assert.doesNotMatch(solve, /Aligning marketplace/);
const composeErr = marketplace.summarizeCommandError(
  'WARN The "CLOUDTAK_Hub_URL" variable is not set.\nservice "cloudtak-print" depends on undefined service "cloudtak-store": invalid compose project\n'
);
assert.match(composeErr, /invalid compose/);
assert.ok(composeErr.length < 240);
assert.strictEqual(marketplace.summarizeCommandError("Plugin print is not in the catalog"), "Plugin print is not in the catalog");
assert.strictEqual(
  marketplace.summarizeCommandError(
    "Cloning https://github.com/snstac/CloudTAK-Plugin-HelloWorld.git (main)\nfatal: could not read Username for 'https://github.com': terminal prompts disabled"
  ),
  "plugin repository not found or not accessible"
);
assert.match(
  marketplace.summarizeCommandError("ERROR: plugin repository not found or not accessible: https://github.com/snstac/CloudTAK-Plugin-uDash.git"),
  /plugin repository not found/
);

const installAligned = marketplace.installRemoteScript("/root/CloudTAK", livewx);
assert.match(installAligned, /align_plugins_to_host/);
assert.match(installAligned, /fix_overlay_depends/);
assert.match(installAligned, /--fix-compose-depends/);
assert.match(installAligned, /Aligning marketplace plugins to the installed CloudTAK API/);
assert.match(installAligned, /readSubscriptionLoadKeys/);
assert.doesNotMatch(installAligned, /incident-manager/);
assert.match(installAligned, /restore_marketplace_package_lock/);
assert.match(installAligned, /ensure_marketplace_host_npm_deps/);
assert.match(installAligned, /ensure_marketplace_git_pull_wrap/);
assert.match(installAligned, /cloudtak-marketplace-plugins\/_host\/wrap-git-pull\.sh/);
assert.match(installAligned, /app\/package-lock\.json/);
assert.match(installAligned, /pdfjs-dist/);
assert.match(installAligned, /rubber-sheet/);
assert.match(installAligned, /lib\/vendor\/pdfjs/);
// Command is `git -C "$ct" … restore …` (flags between git and restore), not bare `git restore`.
assert.match(installAligned, /git -C .* restore /);
const wrapPull = marketplace.marketplaceWrapGitPullScript();
assert.match(wrapPull, /app\/package-lock\.json/);
assert.match(wrapPull, /G\(\) \{ git -C "\$CT"/);
assert.match(wrapPull, /^G pull /m);
assert.match(wrapPull, /ensure_marketplace_host_npm_deps "\$CT"/);
assert.match(wrapPull, /pdfjs-dist/);
assert.match(wrapPull, /lib\/vendor\/pdfjs/);
assert.ok(marketplace.MARKETPLACE_GIT_RESTORE_PATHS.includes("app/package-lock.json"));
assert.strictEqual(marketplace.RUBBER_SHEET_PDFJS_VERSION, "4.10.38");
const hostNpmDeps = marketplace.ensureMarketplaceHostNpmDepsBash();
assert.match(hostNpmDeps, /pdfjs-dist/);
assert.match(hostNpmDeps, /lib\/vendor\/pdfjs/);
assert.match(hostNpmDeps, /Removed leftover host pdfjs-dist/);
assert.match(hostNpmDeps, /legacy Rubber Sheet without vendored PDF\.js/);
assert.doesNotMatch(hostNpmDeps, /required by Rubber Sheet/);
const rebuildAligned = marketplace.rebuildRemoteScript("/root/CloudTAK", "api");
assert.match(rebuildAligned, /CloudTAK image build finished\./);
assert.match(rebuildAligned, /CloudTAK container recreate finished\./);
assert.match(rebuildAligned, /align_plugins_to_host/);
assert.match(rebuildAligned, /ensure_marketplace_host_npm_deps/);
assert.match(rebuildAligned, /marketplace_api_lint_preflight/);
assert.match(rebuildAligned, /API lint preflight/);
assert.match(rebuildAligned, /node:22-alpine/);
assert.match(rebuildAligned, /docker(_cli)? run --rm -u 0/);
assert.match(rebuildAligned, /cloudtak-marketplace-plugins\/_host\/wrap-git-pull\.sh/);
assert.match(rebuildAligned, /restore_marketplace_package_lock/);
assert.doesNotMatch(installAligned, /--user /);
assert.doesNotMatch(rebuildAligned, /--user /);
assert.ok(marketplace.rebuildTimeoutMs() >= 60 * 60 * 1000);
// Security hardening (#68): never bootstrap NOPASSWD: ALL; prefer marketplace-helper; honour COMPOSE_FILE.
assert.match(rebuildAligned, /marketplace_helper_run rebuild/);
assert.match(rebuildAligned, /cleanup_leftover_marketplace_sudoers/);
assert.match(rebuildAligned, /ask your admin to enable marketplace installs/);
assert.match(rebuildAligned, /COMPOSE_FILE=/);
// infra-TAK gh261: absolute COMPOSE_FILE paths under the checkout must be accepted (stripped to relative).
assert.match(rebuildAligned, /_ct_abs=/);
assert.match(rebuildAligned, /Refusing compose file outside CloudTAK checkout/);
assert.match(rebuildAligned, /_ct_abs"\/\*/);
assert.match(rebuildAligned, /_f#\$_ct_abs\//);
assert.doesNotMatch(rebuildAligned, /bootstrap_marketplace_sudoers/);
assert.doesNotMatch(rebuildAligned, /\/etc\/sudoers\.d:\/etc\/sudoers\.d/);
assert.doesNotMatch(rebuildAligned, /ALL=NOPASSWD:\s*ALL/);
assert.doesNotMatch(rebuildAligned, /cat > \/etc\/sudoers\.d\/tak-portal-marketplace/);
assert.doesNotMatch(installAligned, /bootstrap_marketplace_sudoers/);
assert.doesNotMatch(installAligned, /\/etc\/sudoers\.d:\/etc\/sudoers\.d/);
assert.doesNotMatch(installAligned, /ALL=NOPASSWD:\s*ALL/);
assert.match(installAligned, /marketplace_helper_run/);
assert.match(installAligned, /CTAK_MARKETPLACE_HELPER=/);
// takwerx / infra-TAK: auto-deploy helper before leftover sudoers cleanup; prefer broker shims.
// Helper source is staged over SFTP (never base64-embedded — keeps remote bash under ARG_MAX).
assert.match(installAligned, /install_marketplace_helper/);
assert.match(installAligned, /CTAK_MARKETPLACE_HELPER_SRC=/);
assert.doesNotMatch(installAligned, /CTAK_MARKETPLACE_HELPER_B64=/);
assert.match(installAligned, /\/tmp\/tak-portal-marketplace-helper\.src/);
assert.match(installAligned, /\/opt\/infratak\/\.shims/);
assert.match(installAligned, /tak-portal-mp-helper/);
assert.match(installAligned, /marketplace_is_infratak/);
assert.match(installAligned, /docker compose run/);
assert.match(installAligned, /elevate: direct \(infra-TAK broker PATH shims\)/);
assert.match(installAligned, /broker denies docker bind of \/usr\/local/);
assert.match(installAligned, /ensure_marketplace_sudoers[\s\S]*install_marketplace_helper[\s\S]*cleanup_leftover_marketplace_sudoers/);
assert.match(installAligned, /\/tmp\/ctak-overlay/);
assert.doesNotMatch(installAligned, /-v "\$OVERRIDE:\/overlay\.yml"/);
{
  const prev = settingsSvc.getSettings() || {};
  settingsSvc.updateSettings({
    CLOUDTAK_MARKETPLACE_USE_TAK_SSH: "false",
    CLOUDTAK_SSH_USER: "takwerx",
    CLOUDTAK_SSH_HOST: "127.0.0.1",
  });
  try {
    assert.strictEqual(marketplace.isTakwerxMarketplaceUser(), true);
    const twInstall = marketplace.installRemoteScript("/home/takwerx/CloudTAK", livewx);
    assert.match(twInstall, /CTAK_AUTO_DEPLOY_HELPER='1'/);
    assert.match(twInstall, /infra-TAK; no Portal SSH handshake/);
    assert.doesNotMatch(twInstall, /CTAK_MARKETPLACE_HELPER_B64=/);
  } finally {
    settingsSvc.updateSettings({
      CLOUDTAK_MARKETPLACE_USE_TAK_SSH: prev.CLOUDTAK_MARKETPLACE_USE_TAK_SSH || "true",
      CLOUDTAK_SSH_USER: prev.CLOUDTAK_SSH_USER || "",
      CLOUDTAK_SSH_HOST: prev.CLOUDTAK_SSH_HOST || "",
    });
  }
}

// Marketplace elevate helpers follow TAK_SSH_PRIVILEGE_CMD (sudo default, dzdo when configured).
assert.match(installAligned, /CTAK_PRIV='sudo'|CTAK_PRIV='dzdo'/);
assert.match(installAligned, /elevate_via_priv/);
assert.match(installAligned, /marketplace_helper_available/);
{
  const prev = String((settingsSvc.getSettings() || {}).TAK_SSH_PRIVILEGE_CMD || "");
  settingsSvc.updateSettings({ TAK_SSH_PRIVILEGE_CMD: "dzdo" });
  try {
    assert.strictEqual(marketplace.marketplacePrivilegeBin(), "dzdo");
    const dzdoInstall = marketplace.installRemoteScript("/root/CloudTAK", livewx);
    assert.match(dzdoInstall, /CTAK_PRIV='dzdo'/);
    assert.match(dzdoInstall, /"\$CTAK_PRIV" -n docker/);
    assert.doesNotMatch(dzdoInstall, /CTAK_PRIV='sudo'/);
  } finally {
    settingsSvc.updateSettings({ TAK_SSH_PRIVILEGE_CMD: prev || "sudo" });
  }
}

const done = { id: "done", kind: "install", status: "complete", batchId: "old", startedAt: "2026-09-25T12:00:00.000Z", log: ["old install"] };
const next = { id: "next", kind: "uninstall", status: "running", batchId: "new", startedAt: "2026-09-25T13:00:00.000Z", log: ["removing"] };
const sibling = { id: "sib", kind: "install", status: "queued", batchId: "new", createdAt: "2026-09-25T12:59:00.000Z", log: [] };
const scan = { id: "scan", kind: "scan", status: "complete", log: ["scanned"] };
const followed = marketplace.selectLogJobs([scan, sibling, next, done]);
assert.deepStrictEqual(followed.map((j) => j.id), ["sib", "next"]);
const after = marketplace.selectLogJobs([
  scan,
  { ...sibling, status: "complete", finishedAt: "2026-09-25T13:10:00.000Z" },
  { ...next, status: "complete", finishedAt: "2026-09-25T13:05:00.000Z" },
  done,
]);
assert.deepStrictEqual(after.map((j) => j.id), ["sib", "next"]);
const onlyFinished = marketplace.selectLogJobs([done, scan]);
assert.deepStrictEqual(onlyFinished.map((j) => j.id), ["done"]);

// Restart recovery: leftover queued/running jobs must fail so the marketplace unlocks (#74).
{
  const prevJobs = store.readJobs().jobs;
  try {
    store.writeJobs({
      jobs: [
        {
          id: "stuck-run",
          kind: "install",
          status: "running",
          createdAt: "2026-10-26T20:07:09.000Z",
          startedAt: "2026-10-26T20:07:09.000Z",
          log: ["Starting plugin node sidecar ..."],
          error: null,
        },
        {
          id: "stuck-queue",
          kind: "uninstall",
          status: "queued",
          createdAt: "2026-10-26T20:07:10.000Z",
          log: [],
          error: null,
        },
        {
          id: "keep-staged",
          kind: "install",
          status: "staged",
          createdAt: "2026-10-26T20:07:11.000Z",
          log: [],
          error: null,
        },
        {
          id: "keep-done",
          kind: "scan",
          status: "complete",
          finishedAt: "2026-10-26T20:00:00.000Z",
          log: ["ok"],
          error: null,
        },
      ],
    });
    assert.strictEqual(marketplace.hasBusyChangeJobs(), true);
    const recovered = marketplace.failInterruptedJobs();
    assert.strictEqual(recovered.count, 2);
    const afterRecover = store.readJobs().jobs;
    const stuckRun = afterRecover.find((j) => j.id === "stuck-run");
    const stuckQueue = afterRecover.find((j) => j.id === "stuck-queue");
    const staged = afterRecover.find((j) => j.id === "keep-staged");
    const complete = afterRecover.find((j) => j.id === "keep-done");
    assert.strictEqual(stuckRun.status, "failed");
    assert.strictEqual(stuckRun.error, "Interrupted by restart.");
    assert.ok(stuckRun.log.includes("Interrupted by restart."));
    assert.strictEqual(stuckQueue.status, "failed");
    assert.strictEqual(stuckQueue.error, "Interrupted by restart.");
    assert.strictEqual(staged.status, "staged");
    assert.strictEqual(complete.status, "complete");
    assert.strictEqual(marketplace.hasBusyChangeJobs(), false);
    assert.strictEqual(typeof marketplace.recoverInterruptedJobsOnce, "function");
    marketplace.recoverInterruptedJobsOnce();
    assert.strictEqual(marketplace.recoverInterruptedJobsOnce().skipped, true);
  } finally {
    store.writeJobs({ jobs: prevJobs });
  }
}

// Align healers are self-contained (no require of patch) so /tmp staging works (#73).
{
  const alignSrc = fs.readFileSync(
    path.join(__dirname, "..", "services", "cloudtakMarketplace.align.js"),
    "utf8"
  );
  assert.doesNotMatch(alignSrc, /require\(["']\.\/cloudtakMarketplace\.patch["']\)/);
  assert.strictEqual(typeof pluginAlign.repairReplayDriftArtifacts, "function");
  assert.strictEqual(typeof pluginAlign.wireCotsReplayFlag, "function");
}

const ssh = require("../services/cloudtakMarketplace.ssh");
assert.strictEqual(typeof ssh.onboardWithPassword, "function");
assert.strictEqual(typeof ssh.ensureCloudtakSshKeyPair, "function");
assert.strictEqual(typeof ssh.runBashScript, "function");
assert.strictEqual(typeof ssh.uploadUtf8, "function");
assert.strictEqual(typeof ssh.abortActiveCommand, "function");
assert.strictEqual(ssh.abortActiveCommand(), false);
const interruptWrites = [];
const interruptSignals = [];
ssh.sendRemoteInterrupt(
  { write: (s) => interruptWrites.push(s), signal: (s) => interruptSignals.push(s) },
  "INT"
);
assert.deepStrictEqual(interruptWrites, ["\x03"]);
assert.deepStrictEqual(interruptSignals, ["INT"]);
const crProgress = ssh.feedPtyChunk("", "Counting objects: 3% (1/30)\rCounting objects: 100% (30/30), done.\n");
assert.deepStrictEqual(crProgress.lines, ["Counting objects: 100% (30/30), done."]);
assert.strictEqual(ssh.stripAnsi("\u001b[1A[+] up 3/4"), "[+] up 3/4");

// CloudTAK 13.x uses `export default ts.config(` — ignore injection must match that shape,
// and ./plugins must be dropped from the lint script so a bad marketplace plugin cannot
// fail docker compose build.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-eslint-"));
  try {
    const eslintPath = path.join(tmp, "eslint.config.js");
    fs.writeFileSync(
      eslintPath,
      [
        "import ts from 'typescript-eslint';",
        "export default ts.config(",
        "    { rules: {} },",
        ")",
        "",
      ].join("\n"),
      "utf8"
    );
    const pkgPath = path.join(tmp, "package.json");
    fs.writeFileSync(
      pkgPath,
      JSON.stringify(
        {
          scripts: {
            lint: "eslint --config eslint.config.js ./src/ ./public/ ./plugins/",
            check: "vue-tsc --noEmit",
          },
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    const eslintChanges = pluginAlign.shieldAppPluginEslint(tmp, ["livewx-radar"]);
    assert.ok(eslintChanges.length, "eslint ignore block should be inserted for ts.config(");
    const eslintText = fs.readFileSync(eslintPath, "utf8");
    assert.match(eslintText, /cloudtak-marketplace-plugins/);
    assert.match(eslintText, /plugins\/livewx-radar\/\*\*/);
    assert.match(eslintText, /export default ts\.config\(\s*\/\* cloudtak-marketplace-plugins \*\//);
    const lintChanges = pluginAlign.relaxHostPluginLint(tmp);
    assert.ok(lintChanges.length, "lint script should drop ./plugins");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    assert.doesNotMatch(pkg.scripts.lint, /\.\/plugins/);
    assert.match(pkg.scripts.lint, /\.\/src\//);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function assertOnboardValidation() {
  await assert.rejects(
    () => ssh.onboardWithPassword({ host: "", username: "cloudtak", password: "x" }),
    /host is required/i
  );
  await assert.rejects(
    () => ssh.onboardWithPassword({ host: "10.0.0.1", username: "cloudtak", password: "" }),
    /password is required/i
  );
}

async function assertSubmitPluginValidation() {
  assert.strictEqual(typeof marketplace.isEmailConfigured, "function");
  assert.strictEqual(typeof marketplace.submitPluginRequest, "function");
  assert.strictEqual(marketplace.PLUGIN_SUBMIT_TO, "justin@valleytactical.io");
  const missingName = await marketplace.submitPluginRequest({
    requestorName: "",
    repoUrl: "https://github.com/clptak/cloudtak-plugin-measure",
  });
  assert.strictEqual(missingName.ok, false);
  assert.match(missingName.error || "", /requestor name/i);
  const badRepo = await marketplace.submitPluginRequest({
    requestorName: "Tester",
    repoUrl: "https://example.com/not-github",
  });
  assert.strictEqual(badRepo.ok, false);
  assert.match(badRepo.error || "", /github/i);
  if (!marketplace.isEmailConfigured()) {
    const noSmtp = await marketplace.submitPluginRequest({
      requestorName: "Tester",
      repoUrl: "https://github.com/clptak/cloudtak-plugin-measure",
      comments: "please add",
    });
    assert.strictEqual(noSmtp.ok, false);
    assert.strictEqual(noSmtp.emailConfigured, false);
    assert.match(noSmtp.error || "", /smtp|email/i);
  }
}

assertOnboardValidation()
  .then(() => assertSubmitPluginValidation())
  .then(() => {
    console.log("cloudtakMarketplace tests passed");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

// #75: docker_cli must not inherit the SSH session's open stdin (infra-TAK shim hangs on it).
{
  const m = printScript.match(/docker_cli\(\) \{[\s\S]*?\n\}/);
  assert.ok(m, "docker_cli function present");
  assert.match(m[0], /-n docker "\$@" <\/dev\/null/, "sudo -n docker path closes stdin");
  assert.match(m[0], /command docker "\$@" <\/dev\/null/, "plain docker path closes stdin");
}

// CodeQL js/bad-tag-filter: the </script> end tag may carry whitespace/attributes
{
  const alignSrc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.align.js"), "utf8");
  const m = alignSrc.match(/const re = (\/<script\\b[^\n]*\/gi);/);
  assert.ok(m, "vue script regexp present");
  const scriptRe = eval(m[1]);
  assert.ok(scriptRe.test("<script>x</script\t\n bar>"));
  scriptRe.lastIndex = 0;
  assert.ok(scriptRe.test("<script>x</script >"));
}

// #177: a stale cached installedVersion must not stick after a reinstall, and the
// host scan must keep the plugin's package.json version.
{
  const scanOut = [
    "PLUGIN\tincident-manager\tdir\t1\tcloudtak-plugin-incident-manager\thttps://github.com/clptak/cloudtak-plugin-incident-manager.git\tnewsha1\t\t1.0.0",
    "SCAN_END",
  ].join("\n");
  const parsed = marketplace.parseScanStdout(scanOut, []);
  assert.strictEqual(parsed.plugins[0].version, "1.0.0", "scan parser keeps version");
  const scanSrc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  assert.match(scanSrc, /version: host\.version \|\| ""/, "scan cache entries keep the host version");

  const prevInstalled = store.readInstalled();
  const prevScan = store.readScanCache();
  const prevSha = store.readShaCache();
  store.writeInstalled({
    plugins: { "incident-manager": { sha: "newsha1", dest: "incident-manager", installedAt: new Date().toISOString() } },
  });
  store.writeScanCache({
    ok: true,
    scannedAt: new Date().toISOString(),
    path: "/root/CloudTAK",
    plugins: [{ dest: "incident-manager", catalogId: "incident-manager", origin: "marketplace", onDisk: true, gitHead: "newsha1" }],
  });
  try {
    const shaDoc = (installedSha) => ({
      updatedAt: new Date().toISOString(),
      byId: { "incident-manager": { installedSha, installedVersion: "0.1.4-ccso", installedVersionSha: installedSha, remoteSha: "newsha1", remoteVersion: "1.0.0" } },
    });
    store.writeShaCache(shaDoc("oldsha0"));
    let row = marketplace.buildUiPlugins({ skipRemoteSha: true }).plugins.find((p) => p.id === "incident-manager");
    assert.strictEqual(row.installedVersion, "", "stale cached version from an older commit is dropped");
    store.writeShaCache(shaDoc("newsha1"));
    row = marketplace.buildUiPlugins({ skipRemoteSha: true }).plugins.find((p) => p.id === "incident-manager");
    assert.strictEqual(row.installedVersion, "0.1.4-ccso", "cached version for the same commit is kept");
    // Poisoned legacy cache: new sha carried with the old version, no installedVersionSha.
    const legacy = shaDoc("newsha1");
    delete legacy.byId["incident-manager"].installedVersionSha;
    store.writeShaCache(legacy);
    row = marketplace.buildUiPlugins({ skipRemoteSha: true }).plugins.find((p) => p.id === "incident-manager");
    assert.strictEqual(row.installedVersion, "", "legacy cache entry without installedVersionSha is not trusted");
  } finally {
    store.writeInstalled(prevInstalled || { plugins: {} });
    if (prevScan) store.writeScanCache(prevScan);
    if (prevSha) store.writeShaCache(prevSha);
  }
}

// #197: uninstall must stop/remove services of a wrapped compose file (4-space indent), not only 2-space ones
{
  const { spawnSync } = require("child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctm-cleanup-"));
  const stack = path.join(tmp, "CloudTAK");
  fs.mkdirSync(stack);
  fs.writeFileSync(path.join(stack, "docker-compose.yml"), "services:\n  api:\n    image: x\n");
  const wrapped = [
    "services:",
    "  # wrapped by installer",
    "    cloudtak-print:",
    "      container_name: cloudtak-print",
    "      restart: unless-stopped",
    "",
  ].join("\n");
  const plain = ["services:", "  other-svc:", "    image: y", ""].join("\n");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const log = path.join(tmp, "cli.log");
  fs.writeFileSync(path.join(bin, "docker"), `#!/bin/bash\necho "$*" >> "${log}"\n`, { mode: 0o755 });
  for (const [id, body, svc] of [["print", wrapped, "cloudtak-print"], ["other", plain, "other-svc"]]) {
    fs.writeFileSync(path.join(stack, `docker-compose.plugin-${id}.yml`), body);
    fs.writeFileSync(log, "");
    const r = spawnSync("bash", ["-c", `${marketplace.pluginRuntimeCleanupBash()}\ncleanup_plugin_runtime "${id}" "${stack}"`], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`Stopping plugin services: ?${svc}`));
    const calls = fs.readFileSync(log, "utf8");
    assert.match(calls, new RegExp(`stop ${svc}`));
    assert.match(calls, new RegExp(`rm -f ${svc}`));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// CloudTAK 14.5+ ships its own core plugins in app/src/plugins (basemaps, chats, ..., index.ts).
// They are not Marketplace plugins: the scan must not list them and no removal may delete them.
{
  const { spawnSync } = require("child_process");
  const toBash = (p) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase()).replace(/\\/g, "/") : p);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctm-core-"));
  const ct = path.join(tmp, "CloudTAK");
  const w = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(ct, rel)), { recursive: true });
    fs.writeFileSync(path.join(ct, rel), body);
  };
  w("api/package.json", "{}");
  w("app/src/plugins/index.ts", "export const corePlugins = [];\n");
  w("app/src/plugins/types.ts", "export {};\n");
  w("app/src/plugins/basemaps/index.ts", "export default {};\n");
  w("app/src/plugins/routes/index.ts", "export default {};\n");
  w("app/plugins/README.md", "# plugins\n");
  const git = (...args) => spawnSync("git", ["-C", ct, "-c", "user.email=test@example.com", "-c", "user.name=test", ...args], { encoding: "utf8" });
  assert.strictEqual(git("init", "-q").status, 0);
  git("add", "-A");
  assert.strictEqual(git("commit", "-qm", "core").status, 0);
  // Untracked: a real Marketplace plugin, and an old Marketplace copy left in app/src/plugins.
  w("app/plugins/myplug/index.ts", "export default {};\n");
  w("app/src/plugins/oldcopy/index.ts", "export default {};\n");
  const CT = toBash(ct);
  const scanNames = () => {
    const r = spawnSync("bash", ["-c", marketplace.scanRemoteScript(CT, [], {})], { encoding: "utf8" });
    return [...String(r.stdout).matchAll(/^PLUGIN\t([^\t]+)\t/gm)].map((m) => m[1]).sort();
  };
  assert.deepStrictEqual(scanNames(), ["myplug", "oldcopy"], "core plugins (basemaps, routes, index.ts, types.ts) are not listed");
  // Uninstall removal keeps a same-named core plugin and still clears untracked copies.
  const remove = (dest) =>
    spawnSync("bash", ["-c", `CT=${JSON.stringify(CT)}\nDEST=${JSON.stringify(dest)}\n${marketplace.pluginRemoveBash()}\nremove_plugin_dest_all_layouts "$DEST"; echo rc=$?`], { encoding: "utf8" });
  let rr = remove("routes");
  assert.match(rr.stdout, /keeping CloudTAK core path .*app\/src\/plugins\/routes/);
  assert.match(rr.stdout, /rc=0/, "keeping core is not a failure");
  assert.ok(fs.existsSync(path.join(ct, "app/src/plugins/routes/index.ts")), "core plugin never deleted");
  rr = remove("oldcopy");
  assert.ok(!fs.existsSync(path.join(ct, "app/src/plugins/oldcopy")), "untracked old copy is removed");
  // The helper's rm-plugin follows the same rule.
  const helper = path.join(__dirname, "..", "host-helpers", "marketplace-helper");
  const hr = spawnSync("bash", [helper, "rm-plugin", CT, "basemaps"], { encoding: "utf8" });
  assert.strictEqual(hr.status, 0, hr.stderr);
  assert.match(hr.stdout, /kept .*app\/src\/plugins\/basemaps \(part of CloudTAK\)/);
  assert.ok(fs.existsSync(path.join(ct, "app/src/plugins/basemaps/index.ts")));
  // Without git: app/src/plugins is CloudTAK's when its index.ts declares corePlugins.
  fs.rmSync(path.join(ct, ".git"), { recursive: true, force: true });
  w("app/src/plugins/oldcopy/index.ts", "export default {};\n");
  assert.deepStrictEqual(scanNames(), ["myplug"], "no git: everything under a corePlugins app/src/plugins is core");
  rr = remove("basemaps");
  assert.ok(fs.existsSync(path.join(ct, "app/src/plugins/basemaps/index.ts")), "no git: core plugin still kept");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Orphaned plugin container (overlay already gone, e.g. "Found orphan containers (cloudtak-print)"):
// uninstall removes the catalog's declared service by compose labels; CloudTAK core services never.
{
  const { spawnSync } = require("child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctm-orphan-"));
  const stack = path.join(tmp, "CloudTAK");
  fs.mkdirSync(stack);
  fs.writeFileSync(path.join(stack, "docker-compose.yml"), "services:\n  api:\n    image: x\n");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const log = path.join(tmp, "cli.log");
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/bash\necho "$*" >> "${log}"\ncase "$1" in ps) echo cid-1 ;; inspect) echo sha256:img-1 ;; esac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(log, "");
  const r = spawnSync("bash", ["-c", `${marketplace.pluginRuntimeCleanupBash()}\ncleanup_plugin_runtime print "${stack}" "cloudtak-print api cloudtak-api bad;name"`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const calls = fs.readFileSync(log, "utf8");
  assert.match(calls, /ps -a -q --filter label=com\.docker\.compose\.project\.working_dir=.* --filter label=com\.docker\.compose\.service=cloudtak-print/);
  assert.match(calls, /^rm -f cid-1$/m, "orphaned plugin container removed");
  assert.match(calls, /^rmi sha256:img-1$/m, "its image removed");
  assert.match(r.stdout, /Removing plugin container cloudtak-print \(cid-1\)/);
  assert.ok(!/service=(api|cloudtak-api)\b/.test(calls), "CloudTAK core services are never touched");
  assert.ok(!/bad;name/.test(calls), "unsafe service names are skipped");
  // Uninstall passes the catalog's declared services; reinstall passes the compose service hint.
  const un = marketplace.uninstallRemoteScript("/root/CloudTAK", "print", [], "print", { pluginServices: ["cloudtak-print", "x;y"] });
  assert.match(un, /^PLUGIN_SVCS='cloudtak-print'$/m);
  assert.match(un, /cleanup_plugin_runtime "\$ID" "\$CT" "\$PLUGIN_SVCS"/);
  const svcSrc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  assert.match(svcSrc, /'cleanup_plugin_runtime "\$plugin_id" "\$target_ct" "\$compose_svc_hint"'/);
  assert.match(svcSrc, /pluginServices: pluginComposeServices\(plugin, installedRow\)/);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// #217: uninstall also removes the plugin's image by name, containers still built from it, and
// never-started `compose run` leftovers (state Created).
{
  const { spawnSync } = require("child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctm-image-"));
  const stack = path.join(tmp, "CloudTAK");
  fs.mkdirSync(stack);
  fs.writeFileSync(path.join(stack, "docker-compose.yml"), "services:\n  api:\n    image: x\n");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const log = path.join(tmp, "cli.log");
  const mock = [
    "#!/bin/bash",
    `echo "$*" >> "${log}"`,
    'case "$1" in',
    '  ps) case "$*" in *service=cloudtak-print*) echo cid-print ;; *ancestor=*) echo cid-leftover ;; *oneoff=True*) echo cid-run ;; esac ;;',
    '  inspect) case "$*" in *Config.Image*) echo cloudtak-cloudtak-print:latest ;; *) echo sha256:img-1 ;; esac ;;',
    "esac",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(bin, "docker"), mock, { mode: 0o755 });
  const r = spawnSync("bash", ["-c", `${marketplace.pluginRuntimeCleanupBash()}\ncleanup_plugin_runtime print "${stack}" "cloudtak-print"`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const calls = fs.readFileSync(log, "utf8");
  assert.match(calls, /^rm -f cid-print$/m);
  assert.match(calls, /^rm -f cid-leftover$/m, "other containers built from the plugin image are removed");
  assert.match(calls, /^rm -f cid-run$/m, "stopped compose run container removed");
  assert.match(calls, /^rmi cloudtak-cloudtak-print:latest$/m, "image removed by name");
  assert.match(calls, /^rmi sha256:img-1$/m, "image removed by id");
  assert.match(r.stdout, /Removing plugin image cloudtak-cloudtak-print:latest/);
  fs.rmSync(tmp, { recursive: true, force: true });
}
