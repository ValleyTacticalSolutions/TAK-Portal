// TAKwerx catalog stays under GitHub's unauthenticated API limit:
// shared disk cache, per-repo release reuse, and a stop on rate-limit responses.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "takwerx-cache-"));
const cacheFile = path.join(tmpDir, "takwerx-catalog.json");
process.env.TAKWERX_CATALOG_CACHE_FILE = cacheFile;

const outbound = require("../services/outboundUrl");

let apiCalls = [];
let rateLimited = false;
let pushedAt = "2026-01-01T00:00:00Z";

function jsonRes(status, body, headers = {}) {
  const h = new Map(Object.entries(headers));
  return { ok: status >= 200 && status < 300, status, headers: h, text: async () => JSON.stringify(body) };
}

outbound.guardedFetch = async (url) => {
  const u = String(url);
  if (u.startsWith("https://raw.githubusercontent.com/")) {
    return { ok: true, status: 200, headers: new Map(), text: async () => "namespace 'com.example.evac.plugin'" };
  }
  apiCalls.push(u);
  if (rateLimited) {
    return jsonRes(403, { message: "API rate limit exceeded for 192.0.2.1." }, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1800),
    });
  }
  if (u.endsWith("/repos/takwerx/atak-plugins/contents/plugins")) {
    return jsonRes(200, [{ type: "dir", name: "EvacZone" }]);
  }
  if (u.includes("/users/takwerx/repos")) {
    return jsonRes(200, [{ name: "evac-zone", pushed_at: pushedAt, html_url: "https://github.com/takwerx/evac-zone" }]);
  }
  if (u.endsWith("/repos/takwerx/evac-zone/releases/latest")) {
    return jsonRes(200, {
      name: "Evac Zone 0.4",
      tag_name: "v0.4",
      html_url: "https://github.com/takwerx/evac-zone/releases/tag/v0.4",
      assets: [{
        name: "ATAK-Plugin-EvacZone-0.4--5.8.0-civ-release.apk",
        size: 10,
        browser_download_url: "https://github.com/takwerx/evac-zone/releases/download/v0.4/ATAK-Plugin-EvacZone-0.4--5.8.0-civ-release.apk",
      }],
    });
  }
  return jsonRes(404, { message: "Not Found" });
};

const tw = require("../services/takwerxPlugins.service");

function expireDiskCatalog() {
  const s = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  s.catalog.fetchedAt = 0;
  fs.writeFileSync(cacheFile, JSON.stringify(s));
}

(async () => {
  // First load hits GitHub and writes the shared disk cache.
  let r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, true, r.error);
  assert.strictEqual(r.plugins.length, 1);
  assert.strictEqual(apiCalls.length, 3);
  assert.ok(fs.existsSync(cacheFile));

  // Another process (fresh memory) reuses the disk cache: no API calls.
  tw._resetMemoryCache();
  apiCalls = [];
  r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, true);
  assert.strictEqual(apiCalls.length, 0);

  // Catalog expired but the repo was not pushed: the release is not re-fetched.
  tw._resetMemoryCache();
  expireDiskCatalog();
  apiCalls = [];
  r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, true);
  assert.ok(!apiCalls.some((u) => u.includes("/releases/latest")), apiCalls.join("\n"));

  // Repo pushed since: its release is fetched again.
  tw._resetMemoryCache();
  expireDiskCatalog();
  pushedAt = "2026-02-01T00:00:00Z";
  apiCalls = [];
  await tw.fetchTakwerxPlugins("5.8.0");
  assert.ok(apiCalls.some((u) => u.includes("/releases/latest")));

  // Rate limited with a stale catalog: serve stale, then make no calls until the reset.
  tw._resetMemoryCache();
  expireDiskCatalog();
  rateLimited = true;
  apiCalls = [];
  r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.plugins.length, 1);
  const callsAtLimit = apiCalls.length;
  assert.ok(callsAtLimit >= 1);
  tw._resetMemoryCache();
  r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, true);
  assert.strictEqual(apiCalls.length, callsAtLimit, "no GitHub calls while rate limited");

  // Rate limited with no cache at all: a clear message, still no calls.
  const s = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  s.catalog = null;
  fs.writeFileSync(cacheFile, JSON.stringify(s));
  tw._resetMemoryCache();
  r = await tw.fetchTakwerxPlugins("5.8.0");
  assert.strictEqual(r.success, false);
  assert.match(r.error, /rate limit reached.*about \d+ minutes/);
  assert.strictEqual(apiCalls.length, callsAtLimit);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("takwerxPlugins tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
