"use strict";

// #189: honor each plugin's minimum CloudTAK version on installs and updates.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const m = require("../services/cloudtakMarketplace.service");

// Min-only declarations parse as {min, max: null}; legacy ranges still work.
assert.deepStrictEqual(m.parsePluginCloudtakRange("MIN_CLOUDTAK=\"14.2.0\""), { min: "14.2.0", max: null });
assert.deepStrictEqual(m.parsePluginCloudtakRange("**Minimum CloudTAK: v14.2.0**"), { min: "14.2.0", max: null });
assert.deepStrictEqual(
  m.parsePluginCloudtakRange("# Supported CloudTAK: v13.109.3 through v13.122.8"),
  { min: "13.109.3", max: "13.122.8" }
);
assert.strictEqual(m.parsePluginCloudtakRange("nothing"), null);

// Mismatch: min-only checks only the minimum (server below / equal / above).
const minOnly = { min: "14.2.0", max: null };
assert.strictEqual(m.cloudtakRangeMismatch("14.1.1", minOnly), "below");
assert.strictEqual(m.cloudtakRangeMismatch("14.2.0", minOnly), "");
assert.strictEqual(m.cloudtakRangeMismatch("14.4.1", minOnly), "");
assert.strictEqual(m.cloudtakRangeMismatch("99.0.0", minOnly), "");

// Blocked message: only when the server is older than the minimum.
assert.strictEqual(m.updateBlockedMessage("14.1.1", "14.2.0"), "Needs CloudTAK v14.2.0 (this server runs v14.1.1)");
assert.strictEqual(m.updateBlockedMessage("14.2.0", "14.2.0"), "");
assert.strictEqual(m.updateBlockedMessage("14.4.1", "14.2.0"), "");
assert.strictEqual(m.updateBlockedMessage("14.4.1", ""), "", "no minimum declared: unchanged");
assert.strictEqual(m.updateBlockedMessage("", "14.2.0"), "", "unknown server version never blocks");

// Remote minimum: package.json cloudtak.minVersion, then README, then install.sh.
(async () => {
  const realGet = axios.get;
  const files = {};
  axios.get = async (url) => {
    const file = String(url).split("/main/")[1];
    if (!(file in files)) throw new Error("404");
    return { data: files[file] };
  };
  try {
    const plugin = (n) => ({ repo: "https://github.com/example/min-" + n, ref: "main" });
    files["package.json"] = { version: "1.0.0", cloudtak: { minVersion: "14.2.0" } };
    assert.strictEqual(await m.remoteMinCloudtakForPlugin(plugin("a")), "14.2.0");
    delete files["package.json"];
    files["plugin/package.json"] = { cloudtak: { minVersion: "14.3.0" } };
    assert.strictEqual(await m.remoteMinCloudtakForPlugin(plugin("b")), "14.3.0");
    delete files["plugin/package.json"];
    files["README.md"] = "# P\n**Minimum CloudTAK: v14.1.0**\n";
    assert.strictEqual(await m.remoteMinCloudtakForPlugin(plugin("c")), "14.1.0");
    delete files["README.md"];
    files["install.sh"] = "#!/bin/bash\nMIN_CLOUDTAK=14.0.5\n";
    assert.strictEqual(await m.remoteMinCloudtakForPlugin(plugin("d")), "14.0.5");
    delete files["install.sh"];
    assert.strictEqual(await m.remoteMinCloudtakForPlugin(plugin("e")), "", "none declared");
  } finally {
    axios.get = realGet;
  }

  // Scan script reports the server version and the parser reads it.
  const script = m.scanRemoteScript("/path/to/CloudTAK", [], {});
  assert.match(script, /CLOUDTAK_VERSION/);
  const parsed = m.parseScanStdout("SCAN_BEGIN\nCLOUDTAK_VERSION 14.4.1\nSCAN_END\n", []);
  assert.strictEqual(parsed.cloudtakVersion, "14.4.1");

  // Fresh install is refused before the host is touched.
  const svc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  assert.match(svc, /remoteMinCloudtakForPlugin\(plugin\)[\s\S]{0,120}if \(blocked\) throw[\s\S]{0,200}stageMarketplaceHelperSource/);

  // Card shows the blocked reason.
  const view = fs.readFileSync(path.join(__dirname, "..", "views", "cloudtak-marketplace.ejs"), "utf8");
  assert.match(view, /p\.updateBlocked/);
  assert.match(view, /\.plugin-update-blocked\s*\{[^}]*overflow-wrap/);
  // Legacy vs mobile architecture label.
  const { pluginArchitecture } = require("../services/cloudtakMarketplace.service");
  assert.strictEqual(pluginArchitecture({ rec: null, bundle: null }), "legacy");
  assert.strictEqual(pluginArchitecture({ rec: { installMethod: "ssh" }, bundle: null }), "legacy");
  assert.strictEqual(pluginArchitecture({ rec: null, bundle: { version: "1.0.0" } }), "mobile");
  assert.strictEqual(pluginArchitecture({ rec: { installMethod: "api" }, bundle: null }), "mobile");
  assert.strictEqual(pluginArchitecture({ rec: { bundleName: "x" }, bundle: null }), "mobile");
  assert.match(view, /"v14 Enabled"/);
  assert.match(view, /p\.architecture === "mobile"/);
  assert.ok(!view.includes("Legacy") && !view.includes("Phone app:"), "no Legacy pill and no Phone app line");
  assert.match(view, /\.plugin-arch\s*\{[^}]*white-space/);
  // API connection lives in Settings (above SSH); Marketplace page only shows a red banner.
  const settingsView = fs.readFileSync(path.join(__dirname, "..", "views", "settings.ejs"), "utf8").replace(/\r\n/g, "\n");
  const iApi = settingsView.indexOf("cloudtakApiSaveBtn");
  const iSsh = settingsView.indexOf(">SSH</h3>");
  assert.ok(iApi > 0 && iSsh > iApi, "API connection section sits before the SSH section in Settings");
  assert.ok(!view.includes("mpApiBox") && !view.includes("mpApiToken"), "no API token form on the Marketplace page");
  assert.match(view, /id="mpApiBanner"[^>]*class="mp-banner error"|class="mp-banner error"[^>]*id="mpApiBanner"/);
  assert.match(view, /\.mp-banner\.error\s*\{[^}]*var\(--danger\)/);
  assert.match(view, /api-connection\?test=1/);
  const srv = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(srv, /api-connection\(\\\/test\)\?/);
  // bundle.minVersion: an older release bundle is never offered or published.
  const bundleSvc = require("../services/cloudtakBundle.service");
  const releases = [
    { tag_name: "v3.0.1", assets: [{ name: "x-3.0.1.tar.gz", browser_download_url: "https://example.com/x-3.0.1.tar.gz" }] },
  ];
  const deps = { noCache: true, get: async () => ({ data: releases }) };
  const base = { id: "x", repo: "https://github.com/example/x.git", ref: "main", routes: null, sidecars: [], bundle: { name: "x", asset: "x-{version}.tar.gz" } };
  assert.strictEqual((await bundleSvc.findReleaseBundle(base, deps)).version, "3.0.1", "no minimum: latest release");
  assert.strictEqual(await bundleSvc.findReleaseBundle({ ...base, bundle: { ...base.bundle, minVersion: "4.0.0" } }, deps), null, "3.0.1 is below 4.0.0");
  releases.unshift({ tag_name: "v4.0.0", assets: [{ name: "x-4.0.0.tar.gz", browser_download_url: "https://example.com/x-4.0.0.tar.gz" }] });
  assert.strictEqual((await bundleSvc.findReleaseBundle({ ...base, bundle: { ...base.bundle, minVersion: "4.0.0" } }, deps)).version, "4.0.0");
  const normalized = require("../services/cloudtakMarketplace.service").normalizeCatalog({
    version: 1,
    plugins: [
      { id: "x", name: "X", repo: base.repo, web: { dest: "x" }, bundle: { asset: "x-{version}.tar.gz", minVersion: "v4.0.0" } },
      { id: "y", name: "Y", repo: base.repo, web: { dest: "y" }, bundle: { minVersion: "1.0.0" } },
      { id: "z", name: "Z", repo: base.repo, web: { dest: "z" }, bundle: { name: "zed", asset: "../evil.tar.gz" } },
    ],
  });
  assert.deepStrictEqual(normalized.plugins[0].bundle, { name: "x", asset: "x-{version}.tar.gz", minVersion: "4.0.0" }, "bundle normalized; name defaults to id");
  assert.strictEqual(normalized.plugins[1].bundle, null, "bundle without asset is ignored (no tarball guessing)");
  assert.strictEqual(normalized.plugins[2].bundle, null, "asset must be a plain file name");
  // Shipped catalog: plugins with phone bundles declare the exact asset; source-tarball plugins declare none.
  const cat = require("../services/cloudtakMarketplace.service").loadCatalog().plugins;
  const byId = (id) => cat.find((p) => p.id === id);
  for (const id of ["livewx", "rubber-sheet", "measure", "quick-point-dropper", "sidebar-configurator", "terrain-data-downloader", "air-aware"]) {
    const p = byId(id);
    assert.ok(p && p.bundle, id + " declares a bundle");
    assert.deepStrictEqual({ n: p.bundle.name, a: p.bundle.asset }, { n: id, a: id + "-{version}.tar.gz" }, id + " bundle name/asset");
  }
  for (const id of ["livewx", "rubber-sheet", "measure", "air-aware", "quick-point-dropper"]) assert.strictEqual(bundleSvc.installPath(byId(id)), "api", id + " is API-only");
  for (const id of ["sidebar-configurator", "terrain-data-downloader"]) {
    assert.ok(byId(id).routes, id + " keeps its routes");
    assert.strictEqual(bundleSvc.installPath(byId(id)), "hybrid", id + " stays hybrid");
  }
  for (const id of ["dispatcher", "crosstak"]) assert.strictEqual(byId(id).bundle, null, id + " ships only a source tarball: no bundle");
  // #211: the listing must disclose that Travel Time sends the CloudTAK token to an outside WiSAR server.
  assert.strictEqual(
    byId("search-containment").description,
    "Find trail-network containment points on a search boundary (ATAK Chokepoint-style). Sends your CloudTAK sign-in token to an outside WiSAR server when you use Travel Time.",
    "search-containment listing discloses the token sent to WiSAR"
  );
  // Every catalog plugin's install path is pinned here. Adding or moving a plugin means updating this table
  // (see docs/internal/cloudtak-marketplace.md), so a catalog edit can never change a path by accident.
  const expectedPaths = {
    livewx: "api", "rubber-sheet": "api", measure: "api",
    "quick-point-dropper": "api", "sidebar-configurator": "hybrid", "terrain-data-downloader": "hybrid", "air-aware": "api",
    helloworld: "legacy", udash: "legacy", print: "legacy", cellphone: "legacy", d4h: "legacy", "location-search": "legacy",
    "incident-manager": "legacy", dispatcher: "legacy", replay: "legacy", skydio: "legacy", "search-containment": "legacy",
    "wmd-plotter": "legacy", crosstak: "legacy", "cam-depot": "legacy",
  };
  // Downloaded catalog moving a plugin to API-only wins over the bundled entry's host half.
  // Otherwise the usual merge applies (bundled entry first, missing fields from the download).
  {
    const mp = require("../services/cloudtakMarketplace.service");
    const entry = (extra) => ({ id: "p", name: "P", repo: base.repo, web: { dest: "p" }, ...extra });
    const merge = (seed, remote) => {
      const n = mp.normalizeCatalog({ plugins: [seed, remote] }).plugins;
      return mp.mergeCatalogPlugin(n[0], n[1]);
    };
    const b = { name: "p", asset: "p-{version}.tar.gz" };
    let m = merge(entry({ bundle: b, routes: { source: "server" } }), entry({ bundle: b }));
    assert.strictEqual(bundleSvc.installPath(m), "api", "remote dropped routes: API-only without a Portal update");
    assert.strictEqual(m.routes, null);
    m = merge(entry({ routes: { source: "server" } }), entry({ bundle: b }));
    assert.strictEqual(bundleSvc.installPath(m), "api", "legacy with routes -> remote API-only");
    m = merge(entry({ bundle: b }), entry({ bundle: b, routes: { source: "server" } }));
    assert.strictEqual(bundleSvc.installPath(m), "hybrid", "remote adding routes (developer added server code) still applies");
    m = merge(entry({ bundle: b, routes: { source: "server" } }), entry({ bundle: b, routes: { source: "server" } }));
    assert.strictEqual(bundleSvc.installPath(m), "hybrid");
    m = merge(entry({ routes: { source: "server" } }), entry({ routes: { source: "srv2" } }));
    assert.deepStrictEqual({ p: bundleSvc.installPath(m), r: m.routes.source }, { p: "legacy", r: "server" }, "bundled entry still wins otherwise");
  }
  const actualPaths = Object.fromEntries(cat.map((p) => [p.id, bundleSvc.installPath(p)]));
  assert.deepStrictEqual(actualPaths, expectedPaths, "catalog install paths (update this table when adding or moving a plugin)");
  const lw = require("../services/cloudtakMarketplace.service").loadCatalog().plugins.find((p) => p.id === "livewx");
  assert.ok(lw && lw.bundle && lw.bundle.minVersion === "4.0.0", "LiveWX only publishes its v4+ (route-less) bundle");
  console.log("cloudtakMarketplace minVersion tests passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
