"use strict";

// #113: plugin version bubble. Only plugins that really have a version get one.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const axios = require("axios");
const m = require("../services/cloudtakMarketplace.service");

// cleanPluginVersion keeps plain versions and drops junk.
assert.strictEqual(m.cleanPluginVersion("1.2.3"), "1.2.3");
assert.strictEqual(m.cleanPluginVersion("v2.0.0"), "2.0.0");
assert.strictEqual(m.cleanPluginVersion("0.1.4-ccso"), "0.1.4-ccso");
assert.strictEqual(m.cleanPluginVersion(""), "");
assert.strictEqual(m.cleanPluginVersion(undefined), "");
assert.strictEqual(m.cleanPluginVersion("<script>alert(1)</script>"), "");
assert.strictEqual(m.cleanPluginVersion({ a: 1 }), "");

// Bubble: status-pill version only (Installed/New/grey). Updates use the button text.
assert.strictEqual(m.pluginVersionBubble({ installed: false }).label, "");
assert.strictEqual(m.pluginVersionBubble({ installed: true }).label, "");
assert.strictEqual(m.pluginVersionBubble({ installed: false, remoteVersion: "1.1.0" }).label, "v1.1.0");
assert.strictEqual(m.pluginVersionBubble({ installed: true, installedVersion: "1.0.0", remoteVersion: "1.0.0" }).label, "v1.0.0");
// Update available: Installed pill keeps the installed version (not the remote/target).
assert.strictEqual(
  m.pluginVersionBubble({ installed: true, installedVersion: "1.0.0", remoteVersion: "1.1.0", updateAvailable: true }).label,
  "v1.0.0"
);
assert.strictEqual(
  m.pluginVersionBubble({ installed: true, installedVersion: "2.0.0", remoteVersion: "2.0.1", updateAvailable: true }).label,
  "v2.0.0"
);
assert.strictEqual(m.pluginVersionBubble({ installed: true, remoteVersion: "1.1.0" }).label, "");
assert.match(
  m.pluginVersionBubble({ installed: true, installedVersion: "2.0.0", remoteVersion: "2.0.1", updateAvailable: true }).title,
  /latest v2\.0\.1/
);
// Same package version with a newer SHA: Update button stays plain "Update" (UI); bubble still shows installed.
assert.strictEqual(
  m.pluginVersionBubble({ installed: true, installedVersion: "1.4.0", remoteVersion: "1.4.0", updateAvailable: true }).label,
  "v1.4.0"
);

// Scan: reads version from package.json (root or plugin/), blank when none.
const ct = fs.mkdtempSync(path.join(os.tmpdir(), "ctver-"));
const plugins = path.join(ct, "app", "plugins");
fs.mkdirSync(path.join(ct, "api"), { recursive: true });
fs.mkdirSync(path.join(plugins, "withroot"), { recursive: true });
fs.mkdirSync(path.join(plugins, "withnested", "plugin"), { recursive: true });
fs.mkdirSync(path.join(plugins, "noversion"), { recursive: true });
fs.writeFileSync(path.join(plugins, "withroot", "package.json"), '{\n  "name": "a",\n  "version": "1.2.3"\n}\n');
fs.writeFileSync(path.join(plugins, "withnested", "plugin", "package.json"), '{ "name": "b", "version": "0.4.0" }\n');
fs.writeFileSync(path.join(plugins, "noversion", "index.ts"), "export {}\n");
const out = execFileSync("bash", ["-c", m.scanRemoteScript(ct, [])], { encoding: "utf8" });
const parsed = m.parseScanStdout(out, []);
const by = Object.fromEntries(parsed.plugins.map((p) => [p.dest, p]));
assert.strictEqual(by.withroot.version, "1.2.3");
assert.strictEqual(by.withnested.version, "0.4.0");
assert.strictEqual(by.noversion.version, "");
fs.rmSync(ct, { recursive: true, force: true });

// Remote version: package.json at root, then plugin/; cached; "" when absent.
(async () => {
  const realGet = axios.get;
  const calls = [];
  axios.get = async (url) => {
    calls.push(url);
    if (/\/o1\/r1\/main\/package\.json$/.test(url)) return { data: { version: "3.1.0" } };
    if (/\/o2\/r2\/main\/plugin\/package\.json$/.test(url)) return { data: { version: "1.0.0" } };
    if (/\/o3\/r3\//.test(url)) return { data: { name: "no version here" } };
    throw new Error("404");
  };
  try {
    m.remoteVersionCache.clear();
    const mk = (o, r) => ({ repo: `https://github.com/${o}/${r}.git`, ref: "main" });
    assert.strictEqual(await m.remoteVersionForPlugin(mk("o1", "r1")), "3.1.0");
    assert.strictEqual(await m.remoteVersionForPlugin(mk("o2", "r2")), "1.0.0");
    assert.strictEqual(await m.remoteVersionForPlugin(mk("o3", "r3")), "");
    assert.strictEqual(await m.remoteVersionForPlugin({ repo: "https://example.com/x.git", ref: "main" }), "");
    const n = calls.length;
    assert.strictEqual(await m.remoteVersionForPlugin(mk("o1", "r1")), "3.1.0");
    assert.strictEqual(calls.length, n, "second lookup is served from cache");
  } finally {
    axios.get = realGet;
    m.remoteVersionCache.clear();
  }

  // Latest release counts too: authors often cut releases without bumping package.json
  // (crosstak: package.json 0.1.0, release v0.6.2) or have no package.json at all.
  {
    const realGet2 = axios.get;
    const redirect = (location) => ({ status: 302, headers: { location } });
    axios.get = async (url) => {
      const u = new URL(url);
      if (u.hostname === "raw.githubusercontent.com") {
        if (u.pathname === "/o/stale/main/plugin/package.json") return { data: { version: "0.1.0" } };
        if (u.pathname === "/o/ahead/main/package.json") return { data: { version: "5.0.1" } };
        throw Object.assign(new Error("404"), { response: { status: 404 } });
      }
      if (u.hostname === "github.com") {
        if (u.pathname === "/o/stale/releases/latest") return redirect("https://github.com/o/stale/releases/tag/v0.6.2");
        if (u.pathname === "/o/nopkg/releases/latest") return redirect("https://github.com/o/nopkg/releases/tag/v2.2.1");
        if (u.pathname === "/o/ahead/releases/latest") return redirect("https://github.com/o/ahead/releases/tag/v5.0.0");
        // Renamed repo: GitHub redirects to the new repo's /releases/latest first.
        if (u.pathname === "/o/old-name/releases/latest") return { status: 301, headers: { location: "https://github.com/o/new-name/releases/latest" } };
        if (u.pathname === "/o/new-name/releases/latest") return redirect("https://github.com/o/new-name/releases/tag/v1.0.1");
        if (u.pathname === "/o/norel/releases/latest") return redirect("https://github.com/o/norel/releases");
        if (u.pathname === "/o/offsite/releases/latest") return redirect("https://evil.example/o/x/releases/tag/v9.9.9");
        if (u.pathname === "/o/down/releases/latest") throw Object.assign(new Error("boom"), { response: { status: 500 } });
      }
      throw new Error("unexpected " + url);
    };
    try {
      m.remoteVersionCache.clear();
      m.latestReleaseCache.clear();
      const mk = (r) => ({ repo: `https://github.com/o/${r}.git`, ref: "main" });
      assert.strictEqual(await m.remoteVersionForPlugin(mk("stale")), "0.6.2", "release newer than package.json wins");
      assert.strictEqual(await m.remoteVersionForPlugin(mk("nopkg")), "2.2.1", "release alone gives a version");
      assert.strictEqual(await m.remoteVersionForPlugin(mk("ahead")), "5.0.1", "package.json ahead of the release still wins");
      assert.strictEqual(await m.remoteVersionForPlugin(mk("old-name")), "1.0.1", "renamed repo redirect is followed");
      assert.strictEqual(await m.remoteVersionForPlugin(mk("norel")), "", "repo without releases");
      assert.strictEqual(await m.latestReleaseVersion(mk("offsite")), "", "redirects off github.com are ignored");
      assert.strictEqual(await m.latestReleaseVersion(mk("down")), "", "GitHub error gives no version");
      assert.ok(!m.latestReleaseCache.has("o/down"), "errors are not cached");
      // Installed-commit lookups read only package.json at that commit.
      assert.strictEqual(await m.remoteVersionForPlugin(mk("stale"), Date.now(), "abc1234"), "");
      assert.strictEqual(m.higherPluginVersion("1.10.0", "1.9.0"), "1.10.0");
      assert.strictEqual(m.higherPluginVersion("", "v2.0.0"), "2.0.0");

      // SSH install at the current commit: the Installed pill shows the release version, not the
      // never-bumped package.json version from the host. Behind the commit: keeps the host version.
      let headSha = "abc1234567";
      const prevGet = axios.get;
      axios.get = async (url, cfg) => {
        if (/api\.github\.com\/repos\/o\/stale\/commits\//.test(url)) return { data: { sha: headSha } };
        return prevGet(url, cfg);
      };
      const legacyRow = () => ({ id: "stale", installed: true, installedVersion: "0.1.0", scan: { gitHead: "abc1234567" }, catalog: mk("stale") });
      let [row] = await m.enrichUpdateShas([legacyRow()], "14.6.0");
      assert.strictEqual(row.updateAvailable, false);
      assert.strictEqual(row.remoteVersion, "0.6.2");
      assert.strictEqual(row.versionLabel, "v0.6.2", "installed at HEAD shows the latest release");
      headSha = "def9876543";
      [row] = await m.enrichUpdateShas([legacyRow()], "14.6.0");
      assert.strictEqual(row.updateAvailable, true);
      assert.strictEqual(row.versionLabel, "v0.1.0", "older install keeps its own version");
      assert.match(row.versionTitle, /latest v0\.6\.2/);
    } finally {
      axios.get = realGet2;
      m.remoteVersionCache.clear();
      m.latestReleaseCache.clear();
    }
  }
  console.log("cloudtakMarketplace versions tests passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
