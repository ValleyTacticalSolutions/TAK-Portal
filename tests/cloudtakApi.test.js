"use strict";

// CloudTAK API integration (#189 follow-up, #190, #132): API client, runtime bundles,
// API-first install/migration, and user sync. Everything is mocked: no network, SSH or disk.
const assert = require("assert");
const crypto = require("crypto");
const zlib = require("zlib");
const settingsSvc = require("../services/settings.service");
const cryptoSecrets = require("../services/cryptoSecrets");
const outbound = require("../services/outboundUrl");
const store = require("../services/cloudtakMarketplace.store");
const ssh = require("../services/cloudtakMarketplace.ssh");

// Mock routing compares the parsed hostname, never a substring of the URL.
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ""; } };
const isGithubApiRepos = (url) => hostOf(url) === "api.github.com" && new URL(url).pathname.startsWith("/repos");

// ---- in-memory settings (identity "encryption") ----
let settings = { CLOUDTAK_API_URL: "https://cloudtak.example.com", CLOUDTAK_API_TOKEN: "etl.abc.def" };
settingsSvc.getSettings = () => settings;
settingsSvc.saveSettings = (s) => { settings = { ...s }; };
cryptoSecrets.encryptSecret = (t) => "enc:" + t;
cryptoSecrets.decryptSecret = (t) => String(t).replace(/^enc:/, "");

const api = require("../services/cloudtakApi.service");
const bundleSvc = require("../services/cloudtakBundle.service");
const userSync = require("../services/cloudtakUserSync.service");

// ---- tiny tar.gz builder ----
function tarGz(files) {
  const blocks = [];
  for (const [name, data] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write("0000644\0", 100);
    h.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write("0", 156);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}
function makeBundle({ name = "demo", version = "1.2.0", badSha = false, extra = false } = {}) {
  const index = Buffer.from("export default { install() {} }");
  const sha = badSha ? "0".repeat(64) : crypto.createHash("sha256").update(index).digest("hex");
  const files = { "manifest.json": Buffer.from(JSON.stringify({ name, version, sha256: sha, api_version: 1 })), "index.js": index };
  if (extra) files["extra.txt"] = Buffer.from("x");
  return tarGz(files);
}

// ---- mock CloudTAK server through the guarded fetch ----
let serverVersion = "14.4.1";
let plugins = [];
let proxyCfg = {};
const calls = [];
function installFakeFetch() {
  const real = outbound.guardedFetch;
  outbound.guardedFetch = async (url, init) => {
    const u = new URL(url);
    calls.push(init.method + " " + u.pathname + u.search);
    assert.match(init.headers.Authorization, /^Bearer etl\./);
    const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
    if (u.pathname === "/api/server") return json(200, { version: serverVersion });
    if (u.pathname === "/api/config" && init.method === "GET") return json(200, { ...proxyCfg });
    if (u.pathname === "/api/config" && init.method === "PUT") { proxyCfg = JSON.parse(init.body); return json(200, proxyCfg); }
    if (u.pathname === "/api/user" && init.method === "GET") return json(200, { items: [] });
    if (u.pathname === "/api/plugin" && init.method === "GET") return json(200, { total: plugins.length, items: plugins });
    if (u.pathname === "/api/plugin/bundle") {
      const file = init.body.get("bundle");
      const buf = Buffer.from(await file.arrayBuffer());
      const { manifest } = bundleSvc.parseBundle(buf);
      if (plugins.some((p) => p.name === manifest.name && p.version === manifest.version)) {
        return json(400, { message: `${manifest.name} ${manifest.version} has already been uploaded` });
      }
      plugins = plugins.filter((p) => p.name !== manifest.name).concat({ id: "id-" + manifest.name, name: manifest.name, version: manifest.version, enabled: false });
      return json(200, plugins[plugins.length - 1]);
    }
    const m = u.pathname.match(/^\/api\/plugin\/([^/]+)$/);
    if (m && init.method === "PATCH") {
      plugins.find((p) => p.id === m[1]).enabled = JSON.parse(init.body).enabled;
      return json(200, {});
    }
    if (m && init.method === "DELETE") {
      plugins = plugins.filter((p) => p.id !== m[1]);
      return json(200, { status: 200 });
    }
    const um = u.pathname.match(/^\/api\/user\/([^/]+)$/);
    if (um && um[1] === "ghost") return json(404, { message: "Not Found" });
    if (um && um[1] === "broken") return json(500, { message: "boom" });
    if (um) return json(200, { status: 200 });
    return json(404, { message: "no route " + u.pathname });
  };
  return () => { outbound.guardedFetch = real; };
}

(async () => {
  // Bundle parsing: valid, bad sha256, extra file, junk.
  assert.strictEqual(bundleSvc.parseBundle(makeBundle()).manifest.name, "demo");
  assert.throws(() => bundleSvc.parseBundle(makeBundle({ badSha: true })), /sha256 does not match/);
  assert.throws(() => bundleSvc.parseBundle(makeBundle({ extra: true })), /exactly manifest.json and index.js/);
  assert.throws(() => bundleSvc.parseBundle(Buffer.from("nope")), /not a valid/);

  // Proxy allowlist: additive, normalized to origins, skipped when nothing is missing.
  {
    const restoreFetch = installFakeFetch();
    try {
      assert.deepStrictEqual(api.cleanProxyOrigins(["https://a.example.com/path", "https://a.example.com", "nope", "ftp://x.example.com"]), ["https://a.example.com"]);
      proxyCfg = { "proxy::enabled": false, "proxy::whitelist": ["https://existing.example.com"] };
      let r = await api.ensureProxyOrigins(["https://a.example.com", "https://existing.example.com/"]);
      assert.deepStrictEqual(r, { changed: true, added: ["https://a.example.com"] });
      assert.strictEqual(proxyCfg["proxy::enabled"], true);
      assert.deepStrictEqual(proxyCfg["proxy::whitelist"], ["https://existing.example.com", "https://a.example.com"], "existing origins are kept");
      const before = calls.length;
      r = await api.ensureProxyOrigins(["https://a.example.com"]);
      assert.strictEqual(r.changed, false);
      assert.ok(!calls.slice(before).some((x) => x.startsWith("PUT")), "no PUT when nothing is missing");
    } finally {
      restoreFetch();
    }
    const lw = require("../services/cloudtakMarketplace.service").loadCatalog().plugins.find((p) => p.id === "livewx");
    assert.strictEqual(lw.proxy.origins.length, 30, "LiveWX lists the 30 origins from its README");
    assert.ok(lw.proxy.origins.every((o) => /^https:\/\/[^/]+$/.test(o)));
  }

  // Layout: only bundle-only plugins can skip SSH.
  assert.strictEqual(bundleSvc.isBundleOnlyLayout({ routes: null, sidecars: [] }), true);
  assert.strictEqual(bundleSvc.isBundleOnlyLayout({ routes: { source: "server" }, sidecars: [] }), false);
  assert.strictEqual(bundleSvc.isBundleOnlyLayout({ routes: null, sidecars: [{ dir: "x" }] }), false);

  // supportsBundles: 14.2.0+ only.
  assert.strictEqual(api.supportsBundles("14.1.1"), false);
  assert.strictEqual(api.supportsBundles("14.2.0"), true);
  assert.strictEqual(api.supportsBundles("14.4.1"), true);

  // Token handling: validated, stored encrypted, never plain.
  assert.throws(() => api.saveToken("not-a-token"), /etl\./);
  api.saveToken("Bearer etl.xyz.123");
  assert.strictEqual(settings.CLOUDTAK_API_TOKEN, "enc:etl.xyz.123");
  assert.strictEqual(api.isConfigured(), true);

  const restore = installFakeFetch();
  try {
    const t = await api.testConnection();
    assert.deepStrictEqual({ ok: t.ok, version: t.version, bundles: t.bundles }, { ok: true, version: "14.4.1", bundles: true });

    // Publish: upload + enable; second publish treats "already uploaded" as success.
    const plugin = { id: "demo", name: "Demo", repo: "https://github.com/example/demo", ref: "main", routes: null, sidecars: [], web: { dest: "demo" }, bundle: { name: "demo", asset: "demo-{version}.tar.gz", minVersion: "" } };
    const bundle = makeBundle();
    const deps = {
      noCache: true,
      get: async (url) => {
        if (isGithubApiRepos(url)) {
          return { data: [{ tag_name: "v1.2.0", assets: [{ name: "demo-1.2.0.tar.gz", browser_download_url: "https://github.com/example/demo/releases/download/v1.2.0/demo-1.2.0.tar.gz" }] }] };
        }
        return { data: bundle };
      },
    };
    let pub = await bundleSvc.publishPlugin(plugin, { deps });
    assert.deepStrictEqual({ s: pub.status, v: pub.version }, { s: "published", v: "1.2.0" });
    assert.strictEqual(plugins[0].enabled, true, "bundle is enabled automatically, no prompt");
    pub = await bundleSvc.publishPlugin(plugin, { deps });
    assert.strictEqual(pub.status, "already");

    // CloudTAK < 14.2 skips the upload.
    serverVersion = "14.1.1";
    calls.length = 0;
    pub = await bundleSvc.publishPlugin(plugin, { deps });
    assert.strictEqual(pub.status, "unsupported");
    assert.ok(!calls.some((c) => c.startsWith("POST /api/plugin/bundle")));
    serverVersion = "14.4.1";

    // No release asset => no-bundle, nothing uploaded.
    const none = await bundleSvc.publishPlugin(plugin, { deps: { noCache: true, get: async () => ({ data: [{ tag_name: "v1", assets: [] }] }) } });
    assert.strictEqual(none.status, "no-bundle");

    // Bad sha256 is refused before any upload.
    const badDeps = { ...deps, get: async (url) => (isGithubApiRepos(url) ? deps.get(url) : { data: makeBundle({ badSha: true }) }) };
    plugins = [];
    calls.length = 0;
    const bad = await bundleSvc.publishPlugin(plugin, { deps: badDeps });
    assert.strictEqual(bad.status, "failed");
    assert.match(bad.message, /sha256/);
    assert.ok(!calls.some((c) => c.startsWith("POST /api/plugin/bundle")));

    // Bundle asset must be declared: no "first .tar.gz" guess, never a *-source.tar.gz.
    {
      const src = { name: "demo-plugin-v1.2.0-source.tar.gz", browser_download_url: "https://github.com/example/demo/releases/download/v1.2.0/src.tar.gz" };
      const real = { name: "demo-1.2.0.tar.gz", browser_download_url: "https://github.com/example/demo/releases/download/v1.2.0/demo-1.2.0.tar.gz" };
      const rel = (assets) => ({ noCache: true, get: async () => ({ data: [{ tag_name: "v1.2.0", assets }] }) });
      assert.strictEqual(await bundleSvc.findReleaseBundle({ ...plugin, bundle: null }, rel([src, real])), null, "no bundle declared => no bundle");
      assert.strictEqual(await bundleSvc.findReleaseBundle({ ...plugin, bundle: { name: "demo", asset: "" } }, rel([src, real])), null, "bundle without asset => no bundle");
      assert.strictEqual(await bundleSvc.findReleaseBundle(plugin, rel([src])), null, "source tarball is never picked");
      assert.strictEqual((await bundleSvc.findReleaseBundle(plugin, rel([src, real]))).name, "demo-1.2.0.tar.gz", "exact asset is picked");
      // Plugins without a declared bundle (Dispatcher/CrossTAK style) never publish.
      calls.length = 0;
      const srcOnly = await bundleSvc.publishPlugin({ ...plugin, bundle: null }, { deps: rel([src]) });
      assert.strictEqual(srcOnly.status, "no-bundle");
      assert.ok(!calls.some((c) => c.startsWith("POST /api/plugin/bundle")));
      assert.strictEqual(bundleSvc.installPath(plugin), "api");
      assert.strictEqual(bundleSvc.installPath({ ...plugin, routes: { source: "server" } }), "hybrid");
      assert.strictEqual(bundleSvc.installPath({ ...plugin, bundle: null }), "legacy");
      assert.strictEqual(bundleSvc.installPath({ ...plugin, bundle: null, routes: { source: "server" } }), "legacy");
      // Manifest name must match the catalog bundle.name, checked before upload.
      plugins = [];
      calls.length = 0;
      const wrong = await bundleSvc.publishPlugin({ ...plugin, bundle: { ...plugin.bundle, name: "other" } }, { deps });
      assert.strictEqual(wrong.status, "failed");
      assert.match(wrong.message, /manifest name is demo/);
      assert.ok(!calls.some((c) => c.startsWith("POST /api/plugin/bundle")));
    }

    // GitHub API rate-limited (403): fall back to the website redirects, which have no API limit.
    {
      const rateLimited = Object.assign(new Error("Request failed with status code 403"), { response: { status: 403 } });
      const notFound = Object.assign(new Error("Request failed with status code 404"), { response: { status: 404 } });
      const web = ({ latestTag = "v1.2.0", assetExists = true, webDown = false } = {}) => ({
        noCache: true,
        get: async (url, cfg) => {
          if (isGithubApiRepos(url)) throw rateLimited;
          if (webDown) throw Object.assign(new Error("ECONNRESET"), { code: "ECONNRESET" });
          assert.strictEqual(cfg.maxRedirects, 0, "website lookups never follow redirects");
          const p = new URL(url).pathname;
          if (p.endsWith("/releases/latest")) return { status: 302, headers: { location: "https://github.com/example/demo/releases/tag/" + latestTag } };
          if (p.includes("/releases/download/")) {
            if (!assetExists) throw notFound;
            return { status: 302, headers: { location: "https://release-assets.githubusercontent.com/x" } };
          }
          throw notFound;
        },
      });
      let r = await bundleSvc.lookupReleaseBundle(plugin, web());
      assert.deepStrictEqual(r, {
        value: { url: "https://github.com/example/demo/releases/download/v1.2.0/demo-1.2.0.tar.gz", name: "demo-1.2.0.tar.gz", tag: "v1.2.0", version: "1.2.0" },
        error: "",
      }, "rate-limited API: found through the website");
      r = await bundleSvc.lookupReleaseBundle(plugin, web({ assetExists: false }));
      assert.deepStrictEqual(r, { value: null, error: "" }, "latest release without the asset: no bundle");
      r = await bundleSvc.lookupReleaseBundle({ ...plugin, bundle: { ...plugin.bundle, minVersion: "2.0.0" } }, web());
      assert.deepStrictEqual(r, { value: null, error: "" }, "latest release below minVersion: no bundle");
      r = await bundleSvc.lookupReleaseBundle(plugin, web({ webDown: true }));
      assert.strictEqual(r.value, null);
      assert.match(r.error, /rate limit reached \(HTTP 403\)/, "both unreachable: says why");
      // Publish reports the rate limit instead of "no phone bundle".
      calls.length = 0;
      const limited = await bundleSvc.publishPlugin(plugin, { deps: web({ webDown: true }) });
      assert.strictEqual(limited.status, "failed");
      assert.match(limited.message, /Could not check the plugin's releases .*rate limit/);
      assert.ok(!calls.some((c) => c.startsWith("POST /api/plugin/bundle")));
      // A lookup error is not cached: the next lookup (cache allowed) asks GitHub again.
      bundleSvc.clearCache();
      await bundleSvc.lookupReleaseBundle(plugin, { ...web({ webDown: true }), noCache: false });
      r = await bundleSvc.lookupReleaseBundle(plugin, { ...web(), noCache: false });
      assert.strictEqual(r.value && r.value.version, "1.2.0", "error was not cached");
      bundleSvc.clearCache();
    }

    // Remove deletes it by manifest name.
    plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
    await bundleSvc.unpublishPlugin("demo");
    assert.strictEqual(plugins.length, 0);

    // ---- API-first install + SSH migration ----
    const marketplace = require("../services/cloudtakMarketplace.service");
    let installed = { plugins: {} };
    let scan = { ok: true, plugins: [] };
    store.readInstalled = () => JSON.parse(JSON.stringify(installed));
    store.writeInstalled = (r) => { installed = JSON.parse(JSON.stringify(r)); };
    store.readScanCache = () => scan;
    store.appendJobLog = undefined;
    const sshCalls = [];
    ssh.runCommand = async (cmd) => { sshCalls.push(cmd); return { ok: true, stdout: "", stderr: "" }; };
    ssh.runBashScript = async (script) => { sshCalls.push(script); return { ok: true, stdout: "", stderr: "" }; };
    ssh.getConnectConfig = () => null;

    // Fresh install of a bundle-only plugin over the API: no SSH at all.
    plugins = [];
    const realGet = require("axios").get;
    let pkgVersion = "";
    let servedBundle = bundle;
    let hostCommit = "h1";
    let hostLookupFails = false;
    // Repo paths that are gone at a release tag (contents API answers 404); "error" = GitHub 500.
    let goneAtTag = new Set();
    let contentsError = false;
    const contentsCalls = [];
    require("axios").get = async (url) => {
      if (url.includes("/commits/")) return { data: { sha: "abc1234567" } };
      if (isGithubApiRepos(url) && new URL(url).pathname.includes("/contents/")) {
        const u = new URL(url);
        const p = decodeURIComponent(u.pathname.split("/contents/")[1]);
        contentsCalls.push(p + "@" + u.searchParams.get("ref"));
        if (contentsError) throw Object.assign(new Error("server error"), { response: { status: 500 } });
        if (goneAtTag.has(p)) throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
        return { data: [] };
      }
      if (isGithubApiRepos(url) && new URL(url).pathname.endsWith("/commits")) {
        if (hostLookupFails) throw new Error("rate limited");
        return { data: [{ sha: hostCommit + ":" + new URL(url).searchParams.get("path") }] };
      }
      if (isGithubApiRepos(url)) return deps.get(url);
      if (hostOf(url) === "raw.githubusercontent.com") {
        if (pkgVersion && url.endsWith("/package.json")) return { data: { version: pkgVersion } };
        throw new Error("404");
      }
      return { data: servedBundle };
    };
    bundleSvc.clearCache();
    try {
      const job = { id: "job1" };
      const r = await marketplace.tryApiInstall(job, plugin);
      assert.strictEqual(r.via, "api");
      assert.strictEqual(r.skipRebuild, true, "no image rebuild for API installs");
      assert.strictEqual(sshCalls.length, 0, "no SSH used");
      assert.strictEqual(installed.plugins.demo.installMethod, "api");
      assert.strictEqual(installed.plugins.demo.bundleName, "demo");

      // Uninstall of an API-installed plugin: bundle deleted, no SSH, no rebuild.
      const un = await marketplace.performUninstall(job, "demo", plugin);
      assert.strictEqual(un.via, "api");
      assert.strictEqual(installed.plugins.demo, undefined);
      assert.strictEqual(plugins.length, 0);
      assert.strictEqual(sshCalls.length, 0);

      // A plugin with routes is not handled by the API path (falls back to SSH).
      assert.strictEqual(await marketplace.tryApiInstall(job, { ...plugin, routes: { source: "server" } }), null);

      // phoneStatus strings
      const ps = (o) => marketplace.phoneStatus({ plugin, apiOn: true, serverVer: "14.4.1", ...o });
      assert.strictEqual(ps({ apiOn: false }).code, "no-token");
      assert.strictEqual(ps({ serverVer: "14.1.1" }).code, "needs-version");
      assert.strictEqual(ps({ rec: { bundleName: "demo", bundleVersion: "1.2.0" } }).code, "published");
      assert.strictEqual(ps({ bundle: { version: "1.2.0" } }).code, "available");
      assert.strictEqual(ps({}).code, "none");

      // SSH-installed plugin + new phone-capable release => Update appears (migration to the API).
      installed = { plugins: { demo: { sha: "abc1234567", dest: "demo", installedAt: "2026-01-01" } } };
      bundleSvc.clearCache();
      const [row] = await marketplace.enrichUpdateShas([
        { id: "demo", installed: true, catalog: plugin, scan: null, installedVersion: "" },
      ]);
      assert.strictEqual(row.updateAvailable, true, "update offered even though the commit is unchanged");
      assert.strictEqual(row.migratesToApi, true);
      // Already on the API: no migration prompt.
      installed.plugins.demo.installMethod = "api";
      plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
      const [row2] = await marketplace.enrichUpdateShas([
        { id: "demo", installed: true, catalog: plugin, scan: null, installedVersion: "" },
      ]);
      assert.ok(!row2.migratesToApi);
      assert.strictEqual(row2.updateAvailable, false);
      // API-managed plugins: updates come from CloudTAK's own plugin list vs the latest bundle.
      installed.plugins.demo = { sha: "abc1234567", dest: "demo", installMethod: "api", bundleName: "demo", bundleVersion: "1.1.0" };
      const apiRow = async () => (await marketplace.enrichUpdateShas([
        { id: "demo", installed: true, catalog: plugin, scan: null, installedVersion: "" },
      ]))[0];
      plugins = [{ id: "id-demo", name: "demo", version: "1.1.0", enabled: true }];
      let ar = await apiRow();
      assert.strictEqual(ar.updateAvailable, true, "server has 1.1.0, release bundle is 1.2.0");
      assert.deepStrictEqual({ i: ar.installedVersion, r: ar.remoteVersion }, { i: "1.1.0", r: "1.2.0" });
      plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
      assert.strictEqual((await apiRow()).updateAvailable, false, "server already on the release version");
      plugins = [];
      assert.strictEqual((await apiRow()).updateAvailable, true, "removed from CloudTAK outside TAK Portal: republish");
      // Updates follow the package.json version in the repo, not the release tag.
      plugins = [{ id: "id-demo", name: "demo", version: "1.1.0", enabled: true }];
      pkgVersion = "1.3.0";
      marketplace.remoteVersionCache.clear();
      ar = await apiRow();
      assert.strictEqual(ar.updateAvailable, false, "repo is at 1.3.0 but only the 1.2.0 bundle exists: no update offered yet");
      assert.match(ar.bundlePending, /v1\.3\.0/, "card says the bundle is still pending");
      assert.strictEqual(ar.remoteVersion, "1.3.0");
      plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
      pkgVersion = "1.2.0";
      marketplace.remoteVersionCache.clear();
      ar = await apiRow();
      assert.strictEqual(ar.updateAvailable, false, "installed 1.2.0 matches package.json 1.2.0");
      pkgVersion = "";
      // API-managed + no bundle for the new version: stop, never fall back to an SSH rebuild.
      const noBundle = { ...plugin, bundle: { ...plugin.bundle, minVersion: "9.0.0" } };
      bundleSvc.clearCache();
      sshCalls.length = 0;
      await assert.rejects(() => marketplace.tryApiInstall({ id: "job2" }, noBundle), /No phone bundle exists/);
      assert.strictEqual(sshCalls.length, 0, "no SSH, no rebuild");
      // Recorded as an SSH install (e.g. after an old fallback) but the catalog says it ships a bundle: still no SSH rebuild.
      const savedRec = JSON.parse(JSON.stringify(installed));
      installed.plugins.demo = { sha: "abc1234567", dest: "demo", installedAt: "2026-01-01" };
      await assert.rejects(() => marketplace.tryApiInstall({ id: "job3" }, noBundle), /No phone bundle exists/);
      assert.strictEqual(sshCalls.length, 0, "SSH-recorded bundle plugin is not rebuilt either");
      installed = savedRec;
      const checkSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "routes", "cloudtakMarketplace.routes.js"), "utf8");
      assert.match(checkSrc, /canSkipHostScan\(\) \? \{ ok: true, skipped: true \} : await marketplace\.scanHost\(\)/);
      // Host scan is skipped only when the API is set up and every installed plugin runs through it.
      assert.strictEqual(marketplace.canSkipHostScan(), true);
      installed.plugins.other = { sha: "x", dest: "other", installedAt: "2026-01-01" };
      assert.strictEqual(marketplace.canSkipHostScan(), false, "an SSH-installed plugin still needs the scan");
      delete installed.plugins.other;
      const viewSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "cloudtak-marketplace.ejs"), "utf8");
      assert.ok(!/adds phone app support/i.test(viewSrc), "update button never says it adds phone app support");
      // The migration runs the old-file cleanup after publishing (source check).
      const svcSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
      const iPub = svcSrc.indexOf("cloudtakBundle.publishPlugin(plugin, { serverVersion })");
      const iUn = svcSrc.indexOf("performUninstall(job, plugin.web.dest, plugin, { keepBundle: true })");
      assert.ok(iPub > 0 && iUn > iPub, "bundle is published before the old SSH files are removed");

      // ---- API-only plugins never touch the host ----
      bundleSvc.clearCache();
      installed = { plugins: {} };
      plugins = [];
      sshCalls.length = 0;
      let r1 = await marketplace.performInstall({ id: "job-api", kind: "install" }, plugin);
      assert.deepStrictEqual({ via: r1.via, skip: r1.skipRebuild, path: r1.path }, { via: "api", skip: true, path: "" }, "API-only install: no rebuild");
      assert.strictEqual(sshCalls.length, 0, "API-only install: no SSH");
      // Update to the same version is a no-op publish ("already"), still no SSH or rebuild.
      r1 = await marketplace.performInstall({ id: "job-api2", kind: "update" }, plugin);
      assert.strictEqual(r1.skipRebuild, true);
      assert.strictEqual(sshCalls.length, 0);
      // Uninstall with no installed.json row (e.g. lost state): bundle removed by catalog name, still no SSH.
      installed = { plugins: {} };
      const un2 = await marketplace.performUninstall({ id: "job-api3" }, "demo", plugin);
      assert.strictEqual(un2.via, "api");
      assert.strictEqual(plugins.length, 0, "bundle deleted by catalog bundle.name");
      assert.strictEqual(sshCalls.length, 0);
      // A failed API-only fresh install never runs the SSH rollback.
      assert.strictEqual(await marketplace.rollbackFailedInstall({ id: "job-api4", kind: "install", pluginId: "livewx" }), false);
      assert.strictEqual(sshCalls.length, 0);
      // No API connection: refuse clearly, never fall back to SSH.
      const savedToken = settings.CLOUDTAK_API_TOKEN;
      settings = { ...settings, CLOUDTAK_API_TOKEN: "" };
      await assert.rejects(() => marketplace.performInstall({ id: "job-api5", kind: "install" }, plugin), /installs over the CloudTAK API.*Nothing was changed/);
      // #247: Uninstall with no API connection refuses too: bundle stays listed, row kept, no SSH.
      installed = { plugins: { demo: { sha: "abc1234567", dest: "demo", installedAt: "2026-01-01", installMethod: "api", bundleName: "demo" } } };
      plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
      await assert.rejects(() => marketplace.performUninstall({ id: "job-api5u" }, "demo", plugin), /Set the API connection.*Nothing was changed/);
      assert.strictEqual(installed.plugins.demo.bundleName, "demo", "installed row kept");
      assert.strictEqual(plugins.length, 1, "bundle still published");
      // Same for a plugin no longer in the catalog (found by its row).
      await assert.rejects(() => marketplace.performUninstall({ id: "job-api5v", pluginId: "demo" }, "demo", null), /Nothing was changed/);
      assert.ok(installed.plugins.demo, "row kept");
      assert.strictEqual(sshCalls.length, 0, "no SSH when the uninstall is refused");
      installed = { plugins: {} };
      plugins = [];
      // CloudTAK older than 14.2: same.
      settings = { ...settings, CLOUDTAK_API_TOKEN: savedToken };
      serverVersion = "14.1.1";
      await assert.rejects(() => marketplace.performInstall({ id: "job-api6", kind: "install" }, plugin), /needs CloudTAK v14\.2\.0/);
      serverVersion = "14.4.1";
      assert.strictEqual(sshCalls.length, 0, "no SSH without an API connection or on old CloudTAK");

      // Migration: a failed publish stops before any host file is removed.
      installed = { plugins: { demo: { sha: "abc1234567", dest: "demo", installedAt: "2026-01-01" } } };
      scan = { ok: true, plugins: [{ catalogId: "demo", dest: "demo", onDisk: true }] };
      servedBundle = makeBundle({ badSha: true });
      bundleSvc.clearCache();
      await assert.rejects(() => marketplace.performInstall({ id: "job-mig", kind: "update" }, plugin), /could not be published/);
      assert.strictEqual(sshCalls.length, 0, "old SSH files are kept when publish fails");
      assert.strictEqual(installed.plugins.demo.installMethod, undefined, "row still says SSH");
      servedBundle = bundle;
      scan = { ok: true, plugins: [] };

      // ---- Hybrid: UI-only bump skips the host half; host change or first install does not ----
      const hybridPlugin = { ...plugin, id: "hy", name: "Hybrid", routes: { source: "server" }, web: { dest: "hy" } };
      assert.deepStrictEqual(marketplace.hostInputPaths(hybridPlugin), ["server", "install.sh"]);
      marketplace.remoteHostShaCache.clear();
      const hostSha = await marketplace.remoteHostShaForPlugin(hybridPlugin);
      assert.strictEqual(hostSha, "server=h1:server,install.sh=h1:install.sh");
      bundleSvc.clearCache();
      plugins = [{ id: "id-demo", name: "demo", version: "1.1.0", enabled: true }];
      installed = { plugins: { hy: { sha: "old", dest: "hy", installedAt: "2026-01-01", installMethod: "hybrid", hostSha, bundleName: "demo", bundleVersion: "1.1.0", routeFiles: ["plugin-hy.ts"] } } };
      sshCalls.length = 0;
      const hr = await marketplace.performInstall({ id: "job-hy", kind: "update" }, hybridPlugin);
      assert.deepStrictEqual({ skip: hr.skipRebuild, path: hr.path }, { skip: true, path: "" }, "UI-only hybrid update: no rebuild");
      assert.strictEqual(sshCalls.length, 0, "UI-only hybrid update: no SSH");
      assert.strictEqual(plugins.find((p) => p.name === "demo").version, "1.2.0", "UI bundle republished over the API");
      assert.deepStrictEqual(
        { m: installed.plugins.hy.installMethod, v: installed.plugins.hy.bundleVersion, h: installed.plugins.hy.hostSha, r: installed.plugins.hy.routeFiles },
        { m: "hybrid", v: "1.2.0", h: hostSha, r: ["plugin-hy.ts"] }
      );
      // Install / Reinstall always does the host half.
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "install" }, hybridPlugin), null);
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "update", extra: { reinstall: true } }, hybridPlugin), null);
      // Host half changed upstream: full SSH install.
      hostCommit = "h2";
      marketplace.remoteHostShaCache.clear();
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "update" }, hybridPlugin), null, "host inputs changed");
      // Lookup failed: unknown counts as changed.
      hostLookupFails = true;
      marketplace.remoteHostShaCache.clear();
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "update" }, hybridPlugin), null, "unknown host state");
      hostLookupFails = false;
      hostCommit = "h1";
      marketplace.remoteHostShaCache.clear();
      // First install (no row) or an old fully-SSH row: full SSH install.
      installed = { plugins: {} };
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "update" }, hybridPlugin), null);
      installed = { plugins: { hy: { sha: "old", dest: "hy", installedAt: "2026-01-01" } } };
      assert.strictEqual(await marketplace.tryHybridUiOnlyUpdate({ id: "j", kind: "update" }, hybridPlugin), null);
      // And performInstall then takes the SSH path (here: fails because SSH is not set up) instead of the API.
      plugins = [];
      await assert.rejects(() => marketplace.performInstall({ id: "job-hy2", kind: "update" }, hybridPlugin));
      assert.strictEqual(plugins.length, 0, "SSH path ran first; nothing published before the host half");
      // The SSH path records hybrid + hostSha so later UI-only bumps can skip the host.
      assert.match(svcSrc, /row\.installMethod = "hybrid";\s*\r?\n\s*if \(hostSha\) row\.hostSha = hostSha;/);
      // A newer bundle on a hybrid row is offered as an update even if the commit SHA matched.
      installed = { plugins: { hy: { sha: "abc1234567", dest: "hy", installedAt: "2026-01-01", installMethod: "hybrid", hostSha, bundleName: "demo", bundleVersion: "1.1.0" } } };
      bundleSvc.clearCache();
      const [hyRow] = await marketplace.enrichUpdateShas([{ id: "hy", installed: true, catalog: hybridPlugin, scan: null, installedVersion: "" }]);
      assert.strictEqual(hyRow.updateAvailable, true, "bundle 1.2.0 > recorded 1.1.0");
      installed.plugins.hy.bundleVersion = "1.2.0";
      const [hyRow2] = await marketplace.enrichUpdateShas([{ id: "hy", installed: true, catalog: hybridPlugin, scan: null, installedVersion: "" }]);
      assert.strictEqual(hyRow2.updateAvailable, false);

      // ---- Auto-detect: a hybrid plugin whose latest release has no server-side files is API-only ----
      marketplace.hostGoneCache.clear();
      bundleSvc.clearCache();
      contentsCalls.length = 0;
      assert.strictEqual(await marketplace.hostHalfGoneAtRelease(hybridPlugin), null, "server/ still in v1.2.0: stays hybrid");
      assert.strictEqual(contentsCalls[0], "server@v1.2.0", "checked at the release tag that has the bundle");
      assert.strictEqual(await marketplace.hostHalfGoneAtRelease(plugin), null, "API-only plugins are not checked");
      // GitHub error: unknown, keep the catalog path, and do not cache it.
      marketplace.hostGoneCache.clear();
      contentsError = true;
      assert.strictEqual(await marketplace.hostHalfGoneAtRelease(hybridPlugin), null);
      assert.strictEqual(marketplace.hostGoneCache.size, 0, "an error is retried later");
      contentsError = false;
      // Only server/ gone but install.sh still there: stays hybrid.
      goneAtTag = new Set(["server"]);
      assert.strictEqual(await marketplace.hostHalfGoneAtRelease(hybridPlugin), null);
      // Every host input gone at the release: API-only, without any catalog edit.
      marketplace.hostGoneCache.clear();
      goneAtTag = new Set(["server", "install.sh"]);
      assert.deepStrictEqual(await marketplace.hostHalfGoneAtRelease(hybridPlugin), { tag: "v1.2.0", paths: ["server", "install.sh"] });
      const eff = await marketplace.effectivePlugin(hybridPlugin);
      assert.strictEqual(bundleSvc.installPath(eff), "api");
      assert.strictEqual(eff.routes, null);
      assert.deepStrictEqual(eff.autoApi, { tag: "v1.2.0", paths: ["server", "install.sh"] });
      assert.strictEqual(hybridPlugin.routes.source, "server", "catalog object is not changed");
      // Cached per tag: no more GitHub calls.
      contentsCalls.length = 0;
      await marketplace.effectivePlugin(hybridPlugin);
      assert.strictEqual(contentsCalls.length, 0);
      // Card: the hybrid row is offered the move to the API.
      installed = { plugins: { hy: { sha: "abc1234567", dest: "hy", installedAt: "2026-01-01", installMethod: "hybrid", hostSha, bundleName: "demo", bundleVersion: "1.2.0", routeFiles: ["plugin-hy.ts"] } } };
      plugins = [{ id: "id-demo", name: "demo", version: "1.2.0", enabled: true }];
      const [autoRow] = await marketplace.enrichUpdateShas([{ id: "hy", installed: true, catalog: hybridPlugin, scan: null, installedVersion: "" }]);
      assert.deepStrictEqual({ u: autoRow.updateAvailable, m: autoRow.migratesToApi }, { u: true, m: true });
      // Update: published over the API, row moves to "api", never the SSH install script.
      sshCalls.length = 0;
      const auto = await marketplace.performInstall({ id: "job-auto", kind: "update" }, hybridPlugin);
      assert.strictEqual(auto.via, "api");
      assert.strictEqual(installed.plugins.hy.installMethod, "api");
      assert.ok(!sshCalls.some((s) => /INSTALL_SHA|install-plugin/.test(String(s))), "no SSH install of the host half");
      goneAtTag = new Set();
      marketplace.hostGoneCache.clear();
      installed = { plugins: {} };

      // ---- A failed attempt's error-only row is not an old SSH install (no migration, no rebuild) ----
      {
        bundleSvc.clearCache();
        installed = { plugins: { demo: { lastError: "No phone bundle exists for the latest version yet", dest: "demo" } } };
        scan = { ok: true, plugins: [] };
        plugins = [];
        sshCalls.length = 0;
        const r = await marketplace.tryApiInstall({ id: "job-errrow" }, plugin);
        assert.deepStrictEqual({ via: r.via, skip: r.skipRebuild, path: r.path }, { via: "api", skip: true, path: "" });
        assert.strictEqual(sshCalls.length, 0, "error-only row: no SSH uninstall, no rebuild");
        assert.strictEqual(installed.plugins.demo.installMethod, "api");
        // Uninstall with an error-only row for an API-only plugin: API path, row cleared, no SSH.
        installed = { plugins: { demo: { lastError: "boom", dest: "demo" } } };
        const un = await marketplace.performUninstall({ id: "job-errrow2" }, "demo", plugin);
        assert.strictEqual(un.via, "api");
        assert.strictEqual(installed.plugins.demo, undefined);
        assert.strictEqual(sshCalls.length, 0);
        // Uninstall output decides whether a rebuild is needed (lines taken from a real job log).
        const notPresent = [
          "CloudTAK plugin directory: /home/user/CloudTAK/app/plugins (also clearing legacy api/web paths)",
          "WARNING: could not reclaim plugin paths; continuing and elevating per-operation",
          "Uninstall: not present /home/user/CloudTAK/app/plugins/air-aware",
          "Uninstall: not present /home/user/CloudTAK/api/web/plugins/air-aware",
        ].join("\n");
        assert.strictEqual(marketplace.uninstallChangedHost({ stdout: notPresent }), false, "nothing removed: no rebuild");
        assert.strictEqual(marketplace.uninstallChangedHost({ stdout: notPresent + "\nRemoving plugin route plugin-air-aware.ts\nRemoved /home/user/CloudTAK/api/stateless/routes/plugin-air-aware.ts" }), true);
        assert.strictEqual(marketplace.uninstallChangedHost({ stdout: "Uninstall: clearing /home/user/CloudTAK/app/plugins/x" }), true);
        assert.strictEqual(marketplace.uninstallChangedHost({ stdout: "" }), true, "unknown output: rebuild (safe default)");
        assert.match(svcSrc, /if \(loc\.changed\) \{\s*\r?\n\s*path = loc\.path;/, "migration rebuilds only when files were removed");
        assert.match(svcSrc, /!\(un && un\.changed === false\)\) needsRebuild = true;/, "uninstall job rebuilds only when files were removed");
      }

      // ---- Elevated reclaim uses numeric uid:gid (docker fallback has no host user names) ----
      {
        const fnStart = svcSrc.indexOf("reclaim_cloudtak_plugin_paths() {");
        const fnBody = svcSrc.slice(fnStart, svcSrc.indexOf("\n}", fnStart));
        assert.ok(!/chown -R '\$me:\$grp'|chown '\$me:\$grp'|printf '%q' "\$me:\$grp"/.test(fnBody), "no name-based chown in elevated reclaim");
        assert.ok(fnBody.includes(`elevate_run "chown -R $(printf '%q' "$ids") $q`), "elevated reclaim chowns by uid:gid");
        const idsLines = fnBody.split(/\r?\n/).filter((l) => /^\s*(ids=|case "\$ids")/.test(l)).join("\n");
        const { spawnSync } = require("child_process");
        const r = spawnSync("bash", ["-c", 'me=$(id -un); grp=$(id -gn)\n' + idsLines + '\necho "$ids"'], { encoding: "utf8" });
        assert.match(r.stdout.trim(), /^\d+:\d+$/, "resolves to numeric uid:gid: " + r.stdout + r.stderr);
      }

      // ---- Reclaim never creates checkout folders as root (they block the operator's git pull) ----
      {
        const fs2 = require("fs");
        const os2 = require("os");
        const path2 = require("path");
        const { spawnSync } = require("child_process");
        const start = svcSrc.indexOf("reclaim_cloudtak_plugin_paths() {");
        const helperStart = svcSrc.indexOf("reclaim_mkdir_missing_as_user() {", start);
        const end = svcSrc.indexOf("\n}", helperStart);
        assert.ok(start > 0 && helperStart > start && end > helperStart);
        // The bash lives in a JS template literal: evaluate it the same way the service does.
        const bashFns = new Function("return `" + svcSrc.slice(start, end + 2) + "`")();
        assert.ok(!/elevate_run "mkdir/.test(bashFns), "no elevated mkdir in reclaim");
        const tmp = fs2.mkdtempSync(path2.join(os2.tmpdir(), "ctm-reclaim-"));
        const toBash = (p) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase()).replace(/\\/g, "/") : p);
        const ct = path2.join(tmp, "CloudTAK");
        // CloudTAK 14.x layout: app/src exists, api/web does not.
        for (const d of ["app/src", "api/stateless", "api/stateful"]) fs2.mkdirSync(path2.join(ct, d), { recursive: true });
        const log = path2.join(tmp, "elevate.log");
        fs2.writeFileSync(log, "");
        const script = [
          `CT=${JSON.stringify(toBash(ct))}`,
          `HOME=${JSON.stringify(toBash(tmp))}`,
          "cloudtak_owner() { :; }",
          "ensure_marketplace_sudoers() { :; }",
          "marketplace_helper_run() { return 1; }",
          `elevate_run() { echo "$1" >> ${JSON.stringify(toBash(log))}; return 0; }`,
          bashFns,
          "reclaim_cloudtak_plugin_paths",
        ].join("\n");
        const rr = spawnSync("bash", ["-c", script], { encoding: "utf8" });
        assert.strictEqual(rr.status, 0, rr.stderr);
        assert.match(rr.stdout, /Reclaim complete/);
        assert.ok(fs2.existsSync(path2.join(ct, "app", "src", "plugins")), "missing folder created as this user");
        assert.ok(fs2.existsSync(path2.join(ct, "app", "plugins")));
        assert.ok(!fs2.existsSync(path2.join(ct, "api", "web")), "never creates a missing parent (api/web)");
        assert.strictEqual(fs2.readFileSync(log, "utf8"), "", "nothing to hand back: no root at all");
        fs2.rmSync(tmp, { recursive: true, force: true });
        // The helper's own reclaim (root) creates missing folders already owned by the user, under existing parents only.
        const helperSrc = fs2.readFileSync(path2.join(__dirname, "..", "host-helpers", "marketplace-helper"), "utf8");
        const cmd = helperSrc.slice(helperSrc.indexOf("cmd_reclaim() {"), helperSrc.indexOf('echo "reclaim ok"'));
        assert.ok(!/mkdir -p/.test(cmd), "helper reclaim never mkdir -p as root");
        assert.match(cmd, /mkdir -m 0755 -- "\$leaf" && chown -h -- "\$user:\$group" "\$leaf"/);
        assert.match(cmd, /enter_dir_below "\$real" "\$\(dirname "\$rel"\)" \|\| exit 0/);
        assert.match(helperSrc, /^HELPER_VERSION=12$/m);
      }

      // ---- Plugin removed from the catalog: "no longer supported" card, uninstall only ----
      {
        installed = {
          plugins: {
            "gone-api": { sha: "", dest: "gone-api", name: "Gone API Plugin", installedAt: "2026-01-01", installMethod: "api", bundleName: "gone-bundle", bundleVersion: "1.0.0" },
          },
        };
        scan = { ok: true, plugins: [
          { dest: "gone-ssh", catalogId: "gone-ssh", origin: "marketplace", onDisk: true },
          { dest: "handmade", origin: "host", onDisk: true },
        ] };
        const snap = marketplace.buildUiPlugins({ skipRemoteSha: true });
        const row = (id) => snap.plugins.find((p) => p.id === id);
        assert.deepStrictEqual(
          { r: row("gone-api").removed, u: row("gone-api").unknown, n: row("gone-api").name, i: row("gone-api").installed },
          { r: true, u: true, n: "Gone API Plugin", i: true },
          "recorded plugin missing from the catalog: removed card with its saved name"
        );
        assert.match(row("gone-api").description, /No longer supported/);
        assert.strictEqual(row("gone-ssh").removed, true, "scan matched it to a catalog id that is gone");
        const hand = snap.plugins.find((p) => p.dest === "handmade");
        assert.deepStrictEqual({ r: hand.removed, u: hand.unknown }, { r: false, u: true }, "never-in-catalog host plugin is not 'removed'");
        // Uninstall of the removed API-only plugin: finds the row by job plugin id, deletes the bundle, no SSH.
        plugins = [{ id: "id-gone", name: "gone-bundle", version: "1.0.0", enabled: true }];
        sshCalls.length = 0;
        const un = await marketplace.performUninstall({ id: "job-gone", pluginId: "gone-api" }, "gone-api", null);
        assert.strictEqual(un.via, "api");
        assert.strictEqual(plugins.length, 0, "bundle deleted from CloudTAK");
        assert.strictEqual(installed.plugins["gone-api"], undefined, "row cleared");
        assert.strictEqual(sshCalls.length, 0, "no SSH for an API-only plugin");
        // Once the row is gone and nothing is on disk, the card goes away.
        scan = { ok: true, plugins: [] };
        assert.ok(!marketplace.buildUiPlugins({ skipRemoteSha: true }).plugins.some((p) => p.id === "gone-api"));
        // The page keeps removed plugins' ids for uninstall and shows a "No Longer Supported" pill.
        const viewSrc2 = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "cloudtak-marketplace.ejs"), "utf8");
        assert.match(viewSrc2, /pluginId: p\.unknown && !p\.removed \? null : p\.id/);
        assert.match(viewSrc2, /pillLabel = "No Longer Supported"/);
        assert.match(viewSrc2, /\.plugin-version-pill\.is-removed\s*\{/);
      }

      // ---- After a job: buttons refresh without a page reload ----
      {
        // The web process rebuilds its cached snapshot as soon as installed.json changes (no 20 s lag).
        settings = { ...settings, CLOUDTAK_MARKETPLACE_ENABLED: true };
        installed = { plugins: {} };
        scan = { ok: true, plugins: [] };
        marketplace.refreshUiSnapshot();
        assert.ok(!marketplace.uiSnapshot().plugins.some((p) => p.id === "late-row"));
        installed = { plugins: { "late-row": { sha: "", dest: "late-row", name: "Late", installedAt: "2026-01-01", installMethod: "api" } } };
        assert.ok(marketplace.uiSnapshot().plugins.some((p) => p.id === "late-row"), "snapshot follows the new installed record at once");
        settings = { ...settings, CLOUDTAK_MARKETPLACE_ENABLED: false };
        installed = { plugins: {} };
        // Jobs are marked complete only after the rescan and update check, so the page's last poll is fresh.
        const batch = svcSrc.slice(svcSrc.indexOf("async function runChangeBatch("), svcSrc.indexOf("async function claimAndRunJobs("));
        const iRefresh = batch.indexOf("await refreshShaCache();");
        const iComplete = batch.indexOf('for (const j of toComplete) {');
        assert.ok(iRefresh > 0 && iComplete > iRefresh, "complete after refresh");
        // Only "Update All with nothing to update" completes earlier (it changed nothing).
        const early = batch.slice(0, iRefresh).match(/status: "complete"/g) || [];
        assert.strictEqual(early.length, 1, "no successful change is marked complete before the refresh");
        assert.match(batch.slice(0, iRefresh), /No updates available\.[\s\S]{0,120}status: "complete"/);
        // The page reloads once more when jobs finish (the job log is kept, no page reload).
        const viewSrc3 = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "cloudtak-marketplace.ejs"), "utf8");
        assert.match(viewSrc3, /if \(wasBusy && !jobBusy\) window\.setTimeout\(loadAll, 1500\);/);
      }

      // ---- Separate CloudTAK SSH host: never try the TAK Server sudo password there ----
      {
        const saved = { ...settings };
        const realCfg = ssh.getConnectConfig;
        const realGetSetting = settingsSvc.get;
        settingsSvc.get = (k, d) => (Object.prototype.hasOwnProperty.call(settings, k) ? settings[k] : d);
        settings = { ...settings, TAK_SSH_SUDO_PASSWORD: "tak-server-password", CLOUDTAK_SSH_SUDO_PASSWORD: "" };
        ssh.getConnectConfig = () => ({ host: "host1", username: "user", source: "cloudtak" });
        assert.strictEqual(marketplace.marketplaceSudoPassword(), "", "CloudTAK host without its own password: none (not the TAK one)");
        settings = { ...settings, CLOUDTAK_SSH_SUDO_PASSWORD: "enc:cloudtak-password" };
        assert.strictEqual(marketplace.marketplaceSudoPassword(), "cloudtak-password", "CloudTAK host: its own saved password, decrypted");
        ssh.getConnectConfig = () => ({ host: "host1", username: "user", source: "tak" });
        assert.strictEqual(marketplace.marketplaceSudoPassword(), "tak-server-password", "Marketplace using the TAK SSH connection: TAK password");
        ssh.getConnectConfig = realCfg;
        settingsSvc.get = realGetSetting;
        settings = saved;
        // CloudTAK SSH setup installs the helper + a sudoers grant for only that helper on the CloudTAK host.
        const script = ssh.cloudtakHelperInstallScript("user1");
        assert.match(script, /'user1 ALL=\(root\) NOPASSWD: \/usr\/local\/libexec\/tak-portal\/marketplace-helper'/);
        assert.ok(!/NOPASSWD: ALL/.test(script), "never NOPASSWD: ALL");
        assert.match(script, /visudo -cf "\$TMP"/);
        assert.match(script, /mv "\$TMP" '\/etc\/sudoers\.d\/tak-portal-mp-helper'/);
        const b64 = script.match(/echo '([A-Za-z0-9+/=]+)' \| base64 -d > "\$HELPER"/)[1];
        assert.strictEqual(Buffer.from(b64, "base64").toString("utf8"), require("../services/takSsh.service").readMarketplaceHelperSource(), "installs the shipped helper");
        assert.throws(() => ssh.cloudtakHelperInstallScript("bad user; rm -rf /"), /Unsupported SSH username/);
        const { spawnSync } = require("child_process");
        assert.strictEqual(spawnSync("bash", ["-n"], { input: script }).status, 0, "install script parses");
        // Setup saves the password (encrypted) only when sudo accepted it.
        const sshSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "services", "cloudtakMarketplace.ssh.js"), "utf8");
        assert.match(sshSrc, /CLOUDTAK_SSH_SUDO_PASSWORD: priv\.ok \? cryptoSecrets\.encryptSecret\(p\) : ""/);
        // The SSH test checks root access with `sudo -n -l` (asks about the grant, runs nothing, no mail to root).
        const probe = ssh.privilegeProbeScript();
        assert.match(probe, /sudo -n -l "\$H"/);
        assert.ok(!/sudo -n true|sudo -S/.test(probe), "no probes that sudo reports as failures");
        const pr = spawnSync("bash", ["-c", probe], { encoding: "utf8" });
        assert.match(pr.stdout.trim(), /^PRIV=(root|no-helper|helper|not-granted)$/);
        const settingsView = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "settings.ejs"), "utf8");
        assert.match(settingsView, /lines\.push\("Root access: "/, "SSH test shows root access");
      }

      // ---- infra-TAK API token import (helper `cloudtak-api`) ----
      const script = marketplace.infratakApiConnectionScript();
      assert.match(script, /"\$CTAK_PRIV" -n "\$CTAK_MARKETPLACE_HELPER" cloudtak-api/);
      const goodOut = 'noise\nCTAK_API_JSON_BEGIN\n{"url":"https://cloudtak.infra.example.com/","token":"etl.new.tok","version":"14.5.1"}\nCTAK_API_JSON_END\n';
      assert.deepStrictEqual(marketplace.parseInfratakApiConnection(goodOut), { url: "https://cloudtak.infra.example.com", token: "etl.new.tok" });
      assert.strictEqual(marketplace.parseInfratakApiConnection("CTAK_API_IMPORT_NONE\n"), null);
      assert.strictEqual(marketplace.parseInfratakApiConnection('CTAK_API_JSON_BEGIN\n{"url":"https://x.example.com","token":"nope"}\nCTAK_API_JSON_END'), null);
      assert.strictEqual(marketplace.parseInfratakApiConnection('CTAK_API_JSON_BEGIN\n{"url":"file:///etc","token":"etl.a.b"}\nCTAK_API_JSON_END'), null);
      const savedSettings = { ...settings };
      let helperOut = "CTAK_API_IMPORT_NONE\n";
      ssh.getConnectConfig = () => ({ host: "host1", username: "user" });
      ssh.runBashScript = async () => ({ ok: true, stdout: helperOut, stderr: "" });
      // Already configured: nothing runs.
      assert.deepStrictEqual(await marketplace.importInfratakApiConnection({ force: true }), { imported: false });
      settings = { ...settings, CLOUDTAK_API_TOKEN: "", CLOUDTAK_API_URL: "" };
      const unset = { ...settings };
      // Helper missing/refused: settings unchanged.
      assert.deepStrictEqual(await marketplace.importInfratakApiConnection({ force: true }), { imported: false });
      assert.deepStrictEqual(settings, unset, "failed import leaves settings unchanged");
      helperOut = 'CTAK_API_JSON_BEGIN\n{"url":"https://cloudtak.infra.example.com","token":"bad token"}\nCTAK_API_JSON_END\n';
      assert.deepStrictEqual(await marketplace.importInfratakApiConnection({ force: true }), { imported: false });
      assert.deepStrictEqual(settings, unset);
      // Throttled: a second try within the window does not run SSH.
      let runs = 0;
      ssh.runBashScript = async () => { runs += 1; return { ok: true, stdout: goodOut, stderr: "" }; };
      assert.deepStrictEqual(await marketplace.importInfratakApiConnection(), { imported: false }, "throttled");
      assert.strictEqual(runs, 0);
      // Success: URL saved, token saved encrypted.
      assert.deepStrictEqual(await marketplace.importInfratakApiConnection({ force: true }), { imported: true });
      assert.strictEqual(settings.CLOUDTAK_API_URL, "https://cloudtak.infra.example.com");
      assert.strictEqual(settings.CLOUDTAK_API_TOKEN, "enc:etl.new.tok");
      // The API connection route never returns the token.
      settings = { ...settings, CLOUDTAK_API_TOKEN: "", CLOUDTAK_API_URL: "" };
      marketplace.resetInfratakImportThrottle();
      const router = require("../routes/cloudtakMarketplace.routes");
      const layer = router.stack.find((l) => l.route && l.route.path === "/api-connection" && l.route.methods.get);
      let body = null;
      await layer.route.stack[0].handle({ query: {} }, { json: (b) => { body = b; }, status() { return this; } });
      assert.strictEqual(body.imported, true);
      assert.strictEqual(body.configured, true);
      assert.ok(!JSON.stringify(body).includes("etl."), "token never in the API JSON");
      settings = savedSettings;
      ssh.getConnectConfig = () => null;
    } finally {
      require("axios").get = realGet;
    }

    // ---- user sync (#132) ----
    calls.length = 0;
    assert.strictEqual(userSync.setDisabled, undefined, "disable never touches the CloudTAK profile");
    const usersSrc = require("fs").readFileSync(require("path").join(__dirname, "..", "services", "users.service.js"), "utf8");
    assert.ok(!/cloudtakUserSync\.setDisabled/.test(usersSrc), "toggleUserActive does not call CloudTAK");
    assert.ok(/cloudtakUserSync\.erase\(/.test(usersSrc), "deleteUser erases the CloudTAK profile");
    let r = await userSync.erase("alice");
    assert.strictEqual(r.ok, true);
    assert.ok(calls.includes("DELETE /api/user/alice?username=alice"));
    r = await userSync.erase("ghost");
    assert.deepStrictEqual({ ok: r.ok, found: r.found }, { ok: true, found: false }, "404 counts as done");
    r = await userSync.erase("broken");
    assert.strictEqual(r.ok, false, "CloudTAK errors are reported, never thrown");
    settings = { ...settings, CLOUDTAK_USER_SYNC: false };
    assert.strictEqual((await userSync.erase("alice")).skipped, true, "switch off skips");
    settings = { ...settings, CLOUDTAK_API_TOKEN: "" };
    assert.strictEqual((await userSync.erase("alice")).skipped, true, "no token skips");
  } finally {
    restore();
  }
  console.log("cloudtakApi tests passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
