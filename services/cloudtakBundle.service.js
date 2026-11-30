"use strict";

/**
 * Runtime plugin bundles for CloudTAK >= 14.2 (iOS/Android and web).
 *
 * A bundle is a .tar.gz holding exactly manifest.json and index.js, attached to
 * a plugin repo's GitHub release. Publishing is: find the release asset, check
 * the manifest sha256 against index.js, upload it through the CloudTAK admin API
 * and enable it. No SSH, checkout or image rebuild is involved.
 *
 * installPath() is the single rule for how a catalog plugin installs (api / hybrid /
 * legacy). See docs/internal/cloudtak-marketplace.md for the catalog fields and each path.
 */

const crypto = require("crypto");
const zlib = require("zlib");
const axios = require("axios");
const { guardedAxios } = require("./outboundUrl");
const cloudtakApi = require("./cloudtakApi.service");

const MAX_BUNDLE_BYTES = 25 * 1024 * 1024;
const RELEASE_TTL_MS = 10 * 60 * 1000;
const releaseCache = new Map();

class BundleError extends Error {}

/** Minimal ustar reader: returns Map(name -> Buffer) of regular files. */
function readTarGz(buffer) {
  let tar;
  try {
    tar = zlib.gunzipSync(buffer, { maxOutputLength: MAX_BUNDLE_BYTES });
  } catch (err) {
    throw new BundleError("Bundle is not a valid .tar.gz");
  }
  const files = new Map();
  let off = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.toString("utf8", 0, 100).replace(/\0.*$/, "").replace(/^\.\//, "");
    const size = parseInt(header.toString("utf8", 124, 136).replace(/\0.*$/, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 48);
    off += 512;
    if (!Number.isFinite(size) || size < 0 || off + size > tar.length) throw new BundleError("Bundle archive is corrupt");
    if (type === "0" || type === "\0") {
      if (files.has(name)) throw new BundleError("Bundle has a duplicate entry: " + name);
      files.set(name, Buffer.from(tar.subarray(off, off + size)));
    } else if (type !== "x" && type !== "g" && type !== "5") {
      throw new BundleError("Bundle may only contain manifest.json and index.js");
    }
    off += Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Validate a bundle buffer. Returns { manifest, sha256 }. Throws BundleError. */
function parseBundle(buffer) {
  if (!buffer || !buffer.length) throw new BundleError("Bundle is empty");
  if (buffer.length > MAX_BUNDLE_BYTES) throw new BundleError("Bundle is larger than 25 MiB");
  const files = readTarGz(buffer);
  const names = [...files.keys()].sort();
  if (names.length !== 2 || names[0] !== "index.js" || names[1] !== "manifest.json") {
    throw new BundleError("Bundle must contain exactly manifest.json and index.js");
  }
  let manifest;
  try {
    manifest = JSON.parse(files.get("manifest.json").toString("utf8"));
  } catch (_) {
    throw new BundleError("manifest.json is not valid JSON");
  }
  const name = String((manifest && manifest.name) || "").trim();
  const version = String((manifest && manifest.version) || "").trim();
  if (!name) throw new BundleError("manifest.json has no name");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(version)) throw new BundleError("manifest.json version is not valid");
  const apiVersion = manifest.api_version == null ? 1 : Number(manifest.api_version);
  if (!Number.isInteger(apiVersion) || apiVersion < 1 || apiVersion > cloudtakApi.PLUGIN_API_VERSION) {
    throw new BundleError("Bundle needs plugin API v" + manifest.api_version + " (this portal supports v" + cloudtakApi.PLUGIN_API_VERSION + ")");
  }
  const actual = crypto.createHash("sha256").update(files.get("index.js")).digest("hex");
  if (String(manifest.sha256 || "").toLowerCase() !== actual) {
    throw new BundleError("Bundle sha256 does not match index.js; refusing to upload it");
  }
  return { manifest: { ...manifest, name, version }, sha256: actual };
}

function githubRepo(plugin) {
  const m = String((plugin && plugin.repo) || "").match(/github\.com[:/]+([^/\s]+)\/([^/\s#]+?)(?:\.git)?\/?(?:#.*)?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** True when the plugin only needs a runtime bundle (no server routes, sidecars or core patches). */
function isBundleOnlyLayout(plugin) {
  if (!plugin) return false;
  const sidecars = Array.isArray(plugin.sidecars) ? plugin.sidecars : [];
  return !plugin.routes && !plugin.composeFile && !plugin.composeService && sidecars.length === 0;
}

/** True when the catalog declares a runtime bundle (a release asset name is required). */
function declaresBundle(plugin) {
  return !!(plugin && plugin.bundle && plugin.bundle.asset);
}

/**
 * How Marketplace installs a catalog plugin:
 *  - "api": declares a bundle and needs nothing on the host. Never SSH, never rebuild.
 *  - "hybrid": declares a bundle and has routes/sidecars/compose. UI over the API, host half over SSH.
 *  - "legacy": no bundle. SSH install and CloudTAK rebuild.
 */
function installPath(plugin) {
  if (!declaresBundle(plugin)) return "legacy";
  return isBundleOnlyLayout(plugin) ? "api" : "hybrid";
}

function versionAtLeast(version, min) {
  const parts = (v) => String(v || "").replace(/^v/i, "").split(/[-+]/)[0].split(".").map((p) => parseInt(p, 10) || 0);
  const a = parts(version);
  const m = parts(min);
  for (let i = 0; i < Math.max(a.length, m.length); i += 1) {
    if ((a[i] || 0) !== (m[i] || 0)) return (a[i] || 0) > (m[i] || 0);
  }
  return true;
}

/**
 * Find the bundle asset on the plugin's GitHub release: the asset named exactly
 * `bundle.asset` ({version} = tag without a leading v). No asset name in the
 * catalog means no bundle (source tarballs are never guessed as bundles).
 * Returns { url, name, tag, version } or null. See lookupReleaseBundle for caching
 * and the GitHub API fallback.
 */
async function findReleaseBundle(plugin, deps = {}) {
  return (await lookupReleaseBundle(plugin, deps)).value;
}

/** "No matching release" is re-checked after a minute, so a new release shows up quickly. */
const RELEASE_MISS_TTL_MS = 60 * 1000;

function shortHttpError(err) {
  const status = err && err.response && err.response.status;
  if (status === 403 || status === 429) return "GitHub API rate limit reached (HTTP " + status + ")";
  return status ? "HTTP " + status : (err && err.message) || String(err);
}

/**
 * Like findReleaseBundle, but also says why nothing was found: { value, error }.
 * `error` is set only when GitHub could not be read (value is then null), so callers
 * can tell "no bundle for this version" from "could not check".
 *
 * 1. GitHub API, newest 10 releases: the newest non-draft, non-prerelease release at or
 *    above bundle.minVersion that has the exact asset.
 * 2. If the API fails (unauthenticated calls are limited to 60 an hour per IP), the
 *    website instead: /releases/latest redirects to the latest tag, and
 *    /releases/download/<tag>/<asset> redirects when that asset exists. Neither counts
 *    against the API limit. This only sees the latest release.
 * Found: cached 10 minutes. Not found: cached 1 minute. Error: not cached.
 */
async function lookupReleaseBundle(plugin, deps = {}) {
  if (!declaresBundle(plugin)) return { value: null, error: "" };
  const gh = githubRepo(plugin);
  if (!gh) return { value: null, error: "" };
  // bundle.minVersion: older bundles need host-side parts that are gone, so never publish them.
  const minVersion = (plugin.bundle && plugin.bundle.minVersion) || "";
  const key = gh.owner + "/" + gh.repo + "@" + ((plugin.bundle && plugin.bundle.asset) || "") + ">=" + minVersion;
  const now = Date.now();
  const hit = releaseCache.get(key);
  if (hit && !deps.noCache && now - hit.at < (hit.value ? RELEASE_TTL_MS : RELEASE_MISS_TTL_MS)) {
    return { value: hit.value, error: "" };
  }
  const get = deps.get || ((url, cfg) => guardedAxios(axios).get(url, cfg));
  const pick = (tag) => {
    const version = String(tag || "").replace(/^v(?=\d)/i, "");
    if (!version || (minVersion && !versionAtLeast(version, minVersion))) return null;
    return { version, name: plugin.bundle.asset.replace(/\{version\}/g, version) };
  };
  let value = null;
  try {
    const res = await get(`https://api.github.com/repos/${gh.owner}/${gh.repo}/releases?per_page=10`, {
      timeout: 10000,
      headers: { Accept: "application/vnd.github+json", "User-Agent": "TAK-Portal" },
    });
    const releases = Array.isArray(res.data) ? res.data.filter((r) => r && !r.draft && !r.prerelease) : [];
    for (const rel of releases) {
      const tag = String(rel.tag_name || "");
      const want = pick(tag);
      if (!want) continue;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const asset = assets.find((a) => a && a.name === want.name);
      if (asset && asset.browser_download_url) {
        value = { url: asset.browser_download_url, name: asset.name, tag, version: want.version };
        break;
      }
    }
  } catch (apiErr) {
    try {
      value = await latestReleaseFromWebsite(gh, pick, get);
    } catch (webErr) {
      return { value: null, error: "could not read GitHub releases: " + shortHttpError(apiErr) };
    }
  }
  releaseCache.set(key, { at: now, value });
  return { value, error: "" };
}

/** Website fallback for lookupReleaseBundle. Throws when GitHub cannot be read at all. */
async function latestReleaseFromWebsite(gh, pick, get) {
  const base = `https://github.com/${gh.owner}/${gh.repo}/releases`;
  const noFollow = { timeout: 10000, maxRedirects: 0, validateStatus: (s) => s >= 200 && s < 400, headers: { "User-Agent": "TAK-Portal" } };
  const latest = await get(base + "/latest", noFollow);
  const loc = String((latest && latest.headers && latest.headers.location) || "");
  const m = loc.match(/\/releases\/tag\/([^/?#]+)$/);
  if (!m) return null; // no releases at all
  const tag = decodeURIComponent(m[1]);
  const want = pick(tag);
  if (!want) return null;
  const url = `${base}/download/${encodeURIComponent(tag)}/${encodeURIComponent(want.name)}`;
  try {
    const res = await get(url, noFollow);
    if (res && res.status >= 300 && res.status < 400) return { url, name: want.name, tag, version: want.version };
  } catch (err) {
    if (err && err.response && err.response.status === 404) return null; // release without the asset
    throw err;
  }
  return null;
}

async function downloadBundle(asset, deps = {}) {
  const get = deps.get || ((url, cfg) => guardedAxios(axios).get(url, cfg));
  const res = await get(asset.url, {
    timeout: 60000,
    responseType: "arraybuffer",
    maxContentLength: MAX_BUNDLE_BYTES,
    headers: { "User-Agent": "TAK-Portal" },
  });
  return Buffer.from(res.data);
}

/**
 * Publish a plugin's bundle to CloudTAK and enable it. Never throws for "nothing to do".
 * Returns { status, version?, name?, message? } where status is one of
 * "published" | "already" | "no-bundle" | "unsupported" | "no-api" | "failed".
 */
async function publishPlugin(plugin, { serverVersion, deps } = {}) {
  if (!cloudtakApi.isConfigured()) return { status: "no-api", message: "CloudTAK API token is not set." };
  try {
    const version = serverVersion || (await cloudtakApi.getServerVersion());
    if (!cloudtakApi.supportsBundles(version)) {
      return { status: "unsupported", message: "Needs CloudTAK v" + cloudtakApi.MIN_BUNDLE_CLOUDTAK + " (this server runs v" + version + ")" };
    }
    const { value: asset, error: lookupError } = await lookupReleaseBundle(plugin, deps);
    if (lookupError) return { status: "failed", message: "Could not check the plugin's releases (" + lookupError + "). Try again later." };
    if (!asset) return { status: "no-bundle", message: "No phone bundle in this release." };
    const buffer = await downloadBundle(asset, deps);
    const { manifest } = parseBundle(buffer);
    const wantName = String((plugin.bundle && plugin.bundle.name) || "").trim();
    if (wantName && manifest.name.toLowerCase() !== wantName.toLowerCase()) {
      throw new BundleError("Bundle manifest name is " + manifest.name + ", but the catalog expects " + wantName + "; refusing to upload it");
    }
    const { alreadyUploaded } = await cloudtakApi.uploadBundle(buffer, asset.name);
    const existing = await cloudtakApi.findPluginByName(manifest.name);
    if (existing && existing.id) await cloudtakApi.setPluginEnabled(existing.id, true);
    // Plugins that call out through CloudTAK's proxy need their origins allowed (additive, never fatal).
    let proxy = "";
    const origins = plugin.proxy && plugin.proxy.origins;
    if (origins && origins.length) {
      try {
        const r = await cloudtakApi.ensureProxyOrigins(origins);
        proxy = r.changed ? "Enabled CloudTAK's plugin proxy and allowed " + r.added.length + " new origin(s)." : "CloudTAK's proxy already allows this plugin's origins.";
      } catch (err) {
        proxy = "Could not update CloudTAK's proxy allowlist (" + ((err && err.message) || err) + "). An admin must allow this plugin's origins.";
      }
    }
    return { status: alreadyUploaded ? "already" : "published", version: manifest.version, name: manifest.name, proxy };
  } catch (err) {
    return { status: "failed", message: (err && err.message) || String(err) };
  }
}

/** Remove a published bundle by manifest name. Returns true when it is gone. */
async function unpublishPlugin(name) {
  if (!name || !cloudtakApi.isConfigured()) return false;
  const existing = await cloudtakApi.findPluginByName(name);
  if (existing && existing.id) await cloudtakApi.deletePlugin(existing.id);
  return true;
}

function clearCache() {
  releaseCache.clear();
}

module.exports = {
  BundleError,
  readTarGz,
  parseBundle,
  isBundleOnlyLayout,
  declaresBundle,
  installPath,
  findReleaseBundle,
  lookupReleaseBundle,
  downloadBundle,
  publishPlugin,
  unpublishPlugin,
  clearCache,
};
