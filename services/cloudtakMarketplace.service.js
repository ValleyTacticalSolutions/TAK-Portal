"use strict";

const fs = require("fs");
const { guardedAxios } = require("./outboundUrl");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");
const { getString, getInt, getBool } = require("./env");
const emailSvc = require("./email.service");
const store = require("./cloudtakMarketplace.store");
const ssh = require("./cloudtakMarketplace.ssh");
const cloudtakApi = require("./cloudtakApi.service");
const cloudtakBundle = require("./cloudtakBundle.service");
const caddyMod = require("./cloudtakMarketplace.caddy");
const settingsSvc = require("./settings.service");
const takSshSvc = require("./takSsh.service");
const { escapeHtml } = require("./common.util");

const NEW_DAYS = 14;
const SCAN_INTERVAL_MS = 5 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const REBUILD_TIMEOUT_MS = 60 * 60 * 1000;

let _jobRunning = false;
let _cancelRequested = false;
let _lastBackgroundAt = 0;
let _uiSnapshot = null;
let _uiSnapshotAt = 0;
let _uiSnapshotKey = "";
/** One-shot: clear queued/running jobs left over from a previous process. */
let _recoveredInterruptedJobs = false;
/** Job ids that were queued/running when this process first loaded the store. */
let _interruptedJobIdsAtBoot = null;

function cancelledError() {
  const err = new Error("Cancelled.");
  err.cancelled = true;
  return err;
}

function isCancelledError(err) {
  if (!err) return false;
  if (err.cancelled) return true;
  return /cancelled/i.test(String(err.message || err));
}

function throwIfCancelled() {
  if (_cancelRequested) throw cancelledError();
}

function isEnabled() {
  return getBool("CLOUDTAK_MARKETPLACE_ENABLED", false);
}

function notifyEnabled() {
  return isEnabled() && getBool("CLOUDTAK_MARKETPLACE_NOTIFY_ENABLED", false) && emailSvc.isEmailEnabled();
}

function pollIntervalMs() {
  const minutes = getInt("CLOUDTAK_MARKETPLACE_POLL_MINUTES", 60) || 60;
  return Math.max(5, minutes) * 60 * 1000;
}

function defaultCatalogUrl() {
  const override = String(getString("CLOUDTAK_MARKETPLACE_CATALOG_URL", "")).trim();
  if (override) return override;
  const repo = process.env.GITHUB_REPO || "ValleyTacticalSolutions/TAK-Portal";
  const ref = String(getString("CLOUDTAK_MARKETPLACE_CATALOG_REF", "main") || "main").trim() || "main";
  return `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/catalog/cloudtak-plugins.json`;
}

function repoBasename(repo) {
  return String(repo || "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean)
    .pop() || "";
}

function pluginMatchKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\.git$/i, "")
    .replace(/^(cloudtak-plugin-|cloudtak-|plugin-)/, "")
    .replace(/[^a-z0-9]+/g, "");
}

/** Plugin folder names on disk / in catalog must be simple path segments. */
function safeDestName(name) {
  return /^[A-Za-z0-9._-]+$/.test(String(name || ""));
}

function isHostPluginNoise(dest) {
  const name = String(dest || "")
    .trim()
    .replace(/^.*\//, "");
  if (!name || name === "." || name === ".." || name.startsWith(".")) return true;
  // Host scan occasionally captures docker/OCI stderr as a "plugin" name when
  // docker exec fails (e.g. distroless images with no `sh`). Reject anything
  // that is not a valid dest folder name.
  if (!safeDestName(name)) return true;
  if (/oci\s+runtime|exec\s+failed|executable file not found|permission denied/i.test(name)) {
    return true;
  }
  const lower = name.toLowerCase();
  if (/^example\.(ts|js|tsx|jsx)$/.test(lower)) return true;
  if (/\.(md|markdown|txt|rst)$/.test(lower)) return true;
  if (/^(readme|license|licence|changelog|contributing|copying|notice|authors|credits)(\.|$)/.test(lower)) {
    return true;
  }
  if (lower === "package.json" || lower === "tsconfig.json" || lower === "dockerfile") return true;
  return false;
}

function parseGitHubRepo(repoUrl) {
  const s = String(repoUrl || "").trim();
  if (s.length > 2048) return null;
  const idx = s.toLowerCase().indexOf("github.com");
  if (idx < 0) return null;
  // Linear parse of "github.com[:/]+owner/repo[.git]" (no backtracking regex).
  const rest = s.slice(idx + "github.com".length);
  let i = 0;
  while (i < rest.length && (rest[i] === ":" || rest[i] === "/")) i++;
  if (i === 0) return null;
  const parts = rest.slice(i).split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const repo = parts[1].replace(/\.git$/i, "");
  if (!repo) return null;
  return { owner: parts[0], repo };
}

const CSP_DIRECTIVES = new Set([
  "connect-src",
  "img-src",
  "media-src",
  "font-src",
  "worker-src",
  "style-src-elem",
  "style-src-attr",
  "default-src",
]);
const CSP_SOURCE_RE = /^[A-Za-z0-9.:/*_'~%+-]+$/;
const CSP_DIR_ALIASES = {
  connect: "connect-src",
  connectsrc: "connect-src",
  "connect-src": "connect-src",
  img: "img-src",
  image: "img-src",
  images: "img-src",
  imgsrc: "img-src",
  "img-src": "img-src",
  media: "media-src",
  "media-src": "media-src",
  font: "font-src",
  "font-src": "font-src",
  worker: "worker-src",
  "worker-src": "worker-src",
  style: "style-src-elem",
  "style-src": "style-src-elem",
  "style-src-elem": "style-src-elem",
  "style-src-attr": "style-src-attr",
  default: "default-src",
  "default-src": "default-src",
};

function cspDirectiveName(raw) {
  const key = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  return CSP_DIR_ALIASES[key] || (CSP_DIRECTIVES.has(key) ? key : "");
}

function cspSourcesFromText(text) {
  return String(text || "")
    .split(/[\s,]+/)
    .map((s) => String(s || "").trim())
    .filter((s) => CSP_SOURCE_RE.test(s) && /^(https?:|wss?:)/i.test(s));
}

function inferCspDirectives(src) {
  if (/^wss?:/i.test(src)) return ["connect-src"];
  if (/^https?:/i.test(src)) return ["connect-src", "img-src"];
  return ["connect-src"];
}

function addCspSource(out, dir, src) {
  const directive = cspDirectiveName(dir);
  const source = String(src || "").trim();
  if (!directive || !CSP_SOURCE_RE.test(source)) return;
  if (!out[directive]) out[directive] = [];
  if (!out[directive].includes(source)) out[directive].push(source);
}

function addCspSourceInferred(out, src, dirs) {
  const source = String(src || "").trim();
  const list = Array.isArray(dirs) && dirs.length ? dirs : inferCspDirectives(source);
  list.forEach((dir) => addCspSource(out, dir, source));
}

function ingestCspValue(out, value, dir) {
  if (value == null || value === "") return;
  if (Array.isArray(value)) {
    value.forEach((item) => ingestCspValue(out, item, dir));
    return;
  }
  if (typeof value === "string") {
    const sources = cspSourcesFromText(value);
    (sources.length ? sources : [value.trim()]).forEach((src) => {
      if (dir) addCspSource(out, dir, src);
      else addCspSourceInferred(out, src);
    });
    return;
  }
  if (typeof value !== "object") return;
  const src = String(value.src || value.source || value.host || value.url || "").trim();
  const nestedDirs = []
    .concat(value.directives || value.directive || value.kind || [])
    .map(cspDirectiveName)
    .filter(Boolean);
  if (src) {
    addCspSourceInferred(out, src, nestedDirs.length ? nestedDirs : dir ? [dir] : null);
    return;
  }
  Object.entries(value).forEach(([key, nested]) => {
    if (["src", "source", "host", "url", "directives", "directive", "kind"].includes(key)) return;
    const mapped = cspDirectiveName(key);
    if (mapped) ingestCspValue(out, nested, mapped);
    else if (key === "sources" || key === "hosts") ingestCspValue(out, nested, dir);
  });
}

function cspFromAdditionalActions(p) {
  const raw = p && p.additionalActions;
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const out = {};
  items.forEach((item) => {
    const action = additionalActionFromRaw(item);
    if (!action) return;
    const blob = [action.kind, action.title, action.text, action.snippet].join(" ");
    if (/\b(caddy|reverse_proxy|handle_path|Caddyfile)\b/i.test(blob)) return;
    const kind = String(action.kind || "").toLowerCase();
    const snippetSources = cspSourcesFromText(action.snippet);
    const kindIsCsp = /\b(csp|nginx)\b/.test(kind);
    const snippetIsCspOnly =
      snippetSources.length > 0 &&
      action.snippet.split(/[\s,]+/).filter(Boolean).every((t) => cspSourcesFromText(t).length > 0);
    if (!kindIsCsp && !snippetIsCspOnly) return;
    const dirs = [];
    if (/img/.test(kind) || /\bimg-src\b/i.test(blob)) dirs.push("img-src");
    if (/connect|wss|websocket/.test(kind) || /\bconnect-src\b/i.test(blob)) dirs.push("connect-src");
    snippetSources.forEach((src) => addCspSourceInferred(out, src, dirs.length ? dirs : null));
  });
  return out;
}

function normalizeCsp(p) {
  const out = {};
  ingestCspValue(out, p && p.csp);
  ingestCspValue(out, p && p.cspSources);
  ingestCspValue(out, p && p.cspHosts);
  const extra = cspFromAdditionalActions(p);
  Object.entries(extra).forEach(([dir, sources]) => {
    sources.forEach((src) => addCspSource(out, dir, src));
  });
  return out;
}

function cspSpecText(plugin) {
  const csp = normalizeCsp(plugin);
  const lines = [];
  Object.keys(csp)
    .sort()
    .forEach((dir) => {
      csp[dir].forEach((src) => lines.push(`${dir} ${src}`));
    });
  return lines.join("\n");
}

function pluginHasCsp(p) {
  return Object.keys(normalizeCsp(p)).length > 0;
}

function isProxyOperatorNote(text) {
  return /\b(caddy|nginx|csp|connect-src|reverse.?proxy|Caddyfile)\b/i.test(String(text || ""));
}

function isInstallerHandledNote(text) {
  return /\b(docker|sidecar|compose|webhook process|does not start)\b/i.test(String(text || "")) &&
    !isProxyOperatorNote(text);
}

function isInstallerHandledCsp(p, action) {
  if (!pluginHasCsp(p)) return false;
  return /\b(nginx|csp|connect-src|img-src|nginx\.conf)\b/i.test(
    [action && action.title, action && action.text, action && action.snippet].join(" ")
  );
}

function additionalActionFromRaw(item) {
  if (typeof item === "string") {
    const text = item.trim();
    if (!text) return null;
    return { kind: "note", title: "", text, instructions: [], snippet: "" };
  }
  if (!item || typeof item !== "object") return null;
  const text = String(item.text || item.note || item.action || item.label || "").trim();
  const title = String(item.title || "").trim();
  const kind = String(item.kind || item.type || "").trim() || (item.snippet ? "config" : "note");
  const instructions = Array.isArray(item.instructions)
    ? item.instructions.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const snippet = String(item.snippet || item.config || "").trim();
  if (!text && !title && !instructions.length && !snippet) return null;
  return { kind, title, text, instructions, snippet };
}

function additionalActionKey(action) {
  return [
    action.kind,
    action.title,
    action.text,
    (action.instructions || []).join("\n"),
    action.snippet,
  ].join("\0");
}

function normalizeAdditionalActions(p) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const action = additionalActionFromRaw(raw);
    if (!action) return;
    if (isInstallerHandledNote(action.text) && !action.snippet && !action.instructions.length) return;
    if (isInstallerHandledCsp(p, action)) return;
    const key = additionalActionKey(action);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(action);
  };
  const raw = p && p.additionalActions;
  if (Array.isArray(raw)) {
    raw.forEach(push);
  } else if (typeof raw === "string") {
    String(raw)
      .split(/\n|;/)
      .forEach(push);
  }
  if (!out.length && Array.isArray(p && p.sidecars)) {
    for (const s of p.sidecars) {
      if (typeof s === "string") {
        if (isProxyOperatorNote(s)) push(s);
      } else if (s && typeof s === "object") {
        const note = s.note || s.action || s.text;
        if (note && isProxyOperatorNote(note)) push(s);
      }
    }
  }
  return out;
}

function pluginRuntimeHints(plugin) {
  const list = Array.isArray(plugin && plugin.sidecars) ? plugin.sidecars : [];
  const obj = list.find((s) => s && typeof s === "object") || {};
  return {
    composeFile: String((plugin && plugin.composeFile) || obj.file || "").trim(),
    composeService: String((plugin && plugin.composeService) || obj.service || "").trim(),
    sidecarDir: String(obj.dir || obj.path || "").trim(),
    sidecarPort: String(obj.port || "").trim(),
  };
}

/**
 * Catalog `bundle`: { name, asset, minVersion }. `asset` is the exact release asset name
 * ({version} = tag without a leading v) and is required; without it the plugin has no bundle.
 * `name` is the manifest/CloudTAK plugin name and defaults to the catalog id.
 */
function normalizeBundle(raw, id) {
  if (!raw || typeof raw !== "object") return null;
  const asset = String(raw.asset || "").trim();
  if (!asset || /[/\\]/.test(asset)) return null;
  return {
    name: String(raw.name || id || "").trim(),
    asset,
    minVersion: String(raw.minVersion || "").trim().replace(/^v/i, ""),
  };
}

/** Route file names an older release copied into api/stateless/routes (#357). Safe names only. */
function normalizeOldRouteFiles(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const f = String(x || "").trim();
    if (/^[A-Za-z0-9._-]+\.ts$/.test(f) && !out.includes(f)) out.push(f);
  }
  return out;
}

function normalizeCatalog(doc) {
  const plugins = Array.isArray(doc && doc.plugins) ? doc.plugins : [];
  const out = [];
  for (const p of plugins) {
    if (!p || typeof p !== "object") continue;
    const id = String(p.id || "").trim();
    const name = String(p.name || "").trim();
    const repo = String(p.repo || "").trim();
    const web = p.web && typeof p.web === "object" ? p.web : null;
    if (!id || !name || !repo || !web || !web.dest) continue;
    out.push({
      ...p,
      id,
      name,
      repo,
      ref: String(p.ref || "main").trim() || "main",
      web: {
        source: String(web.source || ".").trim() || ".",
        dest: String(web.dest).trim(),
      },
      routes: p.routes && p.routes.source ? { source: String(p.routes.source).trim() } : null,
      oldRouteFiles: normalizeOldRouteFiles(p.oldRouteFiles),
      exclude: Array.isArray(p.exclude) ? p.exclude.map((x) => String(x)) : [],
      detect: Array.isArray(p.detect) ? p.detect.map((x) => String(x)) : [],
      detectAliases: Array.isArray(p.detectAliases) ? p.detectAliases.map((x) => String(x)) : [],
      notes: String(p.notes || ""),
      additionalActions: normalizeAdditionalActions(p),
      description: String(p.description || ""),
      maintainer: String(p.maintainer || ""),
      added: String(p.added || ""),
      hidden: !!p.hidden,
      installScript: String(p.installScript || "").trim(),
      composeService: String(p.composeService || "").trim(),
      composeFile: String(p.composeFile || "").trim(),
      sidecars: Array.isArray(p.sidecars) ? p.sidecars : [],
      csp: normalizeCsp(p),
      bundle: normalizeBundle(p.bundle, id),
      proxy: p.proxy && typeof p.proxy === "object" ? { origins: cloudtakApi.cleanProxyOrigins(p.proxy.origins) } : null,
    });
  }
  return { version: Number(doc && doc.version) || 1, plugins: out, fetchedAt: doc && doc.fetchedAt ? doc.fetchedAt : null };
}

/** Same plugin without its host half: no routes, sidecars, compose or install script. */
function withoutHostHalf(plugin) {
  return { ...plugin, routes: null, sidecars: [], composeFile: "", composeService: "", installScript: "" };
}

function mergeCatalogPlugin(seed, remote) {
  if (seed && remote) {
    const merged = mergeSeedFirst(seed, remote);
    // The bundled entry wins field by field, so an older Portal would keep `routes` the
    // downloaded catalog has removed. When the downloaded entry says the plugin is API-only
    // now, follow it. This override only strips host fields; it never adds any.
    if (cloudtakBundle.installPath(remote) === "api" && cloudtakBundle.installPath(merged) !== "api") {
      return { ...withoutHostHalf(merged), bundle: remote.bundle };
    }
    return merged;
  }
  return seed || remote;
}

function mergeSeedFirst(seed, remote) {
  return {
    ...remote,
    ...seed,
    web: { ...(remote.web || {}), ...(seed.web || {}) },
    routes: seed.routes || remote.routes,
    bundle: seed.bundle || remote.bundle || null,
    installScript: seed.installScript || remote.installScript,
    detect: seed.detect && seed.detect.length ? seed.detect : remote.detect,
    detectAliases: seed.detectAliases && seed.detectAliases.length ? seed.detectAliases : remote.detectAliases,
    exclude: seed.exclude && seed.exclude.length ? seed.exclude : remote.exclude,
    additionalActions:
      seed.additionalActions && seed.additionalActions.length ? seed.additionalActions : remote.additionalActions,
    sidecars: seed.sidecars && seed.sidecars.length ? seed.sidecars : remote.sidecars,
    csp:
      seed.csp && Object.keys(seed.csp).length
        ? seed.csp
        : remote.csp && Object.keys(remote.csp).length
          ? remote.csp
          : {},
    notes: seed.notes || remote.notes,
    description: seed.description || remote.description,
    name: seed.name || remote.name,
    maintainer: seed.maintainer || remote.maintainer,
    // Bundled catalog owns temporary marketplace visibility (e.g. broken upstream).
    hidden: seed.hidden === true || remote.hidden === true,
  };
}

function loadCatalog() {
  const bundled = normalizeCatalog(store.readBundledCatalog());
  const cached = store.readPluginsCache();
  if (!cached || !Array.isArray(cached.plugins) || !cached.plugins.length) {
    return bundled;
  }
  const remote = normalizeCatalog(cached);
  const bundledById = new Map(bundled.plugins.map((p) => [p.id, p]));
  const remoteById = new Map(remote.plugins.map((p) => [p.id, p]));
  const ids = [];
  const seen = new Set();
  for (const p of bundled.plugins) {
    ids.push(p.id);
    seen.add(p.id);
  }
  for (const p of remote.plugins) {
    if (seen.has(p.id)) continue;
    ids.push(p.id);
    seen.add(p.id);
  }
  return {
    version: bundled.version || remote.version,
    fetchedAt: remote.fetchedAt,
    plugins: ids.map((id) => mergeCatalogPlugin(bundledById.get(id), remoteById.get(id))),
  };
}

function isNewPlugin(plugin, now = Date.now()) {
  const added = Date.parse(String(plugin.added || ""));
  if (Number.isFinite(added) && now - added <= NEW_DAYS * 24 * 60 * 60 * 1000) return true;
  const state = store.readNotifyState();
  const seen = Array.isArray(state.seenPluginIds) ? state.seenPluginIds : [];
  if (seen.length && !seen.includes(plugin.id)) return true;
  return false;
}

function catalogAliasKeys(plugin) {
  const aliases = [
    plugin && plugin.web && plugin.web.dest,
    plugin && plugin.id,
    repoBasename(plugin && plugin.repo),
    ...((plugin && plugin.detectAliases) || []),
  ]
    .map((x) => String(x || "").toLowerCase())
    .filter(Boolean);
  return {
    aliases,
    keys: aliases.map(pluginMatchKey).filter((k) => k.length >= 4),
  };
}

function matchCatalogPlugin(hostPlugin, catalogPlugins) {
  const dest = String(hostPlugin.dest || "").toLowerCase();
  const destKey = pluginMatchKey(hostPlugin.dest);
  const pkgName = String(hostPlugin.packageName || "").toLowerCase();
  const pkgKey = pluginMatchKey(hostPlugin.packageName);
  const remote = String(hostPlugin.gitRemote || "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  const remoteKey = pluginMatchKey(repoBasename(hostPlugin.gitRemote));
  const routeFiles = Array.isArray(hostPlugin.routeFiles) ? hostPlugin.routeFiles : [];
  const detectHits = Array.isArray(hostPlugin.detectHits) ? hostPlugin.detectHits : [];
  const hitDestKeys = new Set();
  for (const hit of detectHits) {
    const fromHit = destFromPluginPath(hit);
    if (fromHit) hitDestKeys.add(pluginMatchKey(fromHit));
  }

  for (const p of catalogPlugins) {
    if ((p.detect || []).some((d) => detectHits.includes(d))) return p;
    for (const hit of detectHits) {
      for (const cand of pluginDetectPaths(p)) {
        if (layoutDetectAlts(cand).includes(hit)) return p;
      }
    }
  }
  for (const p of catalogPlugins) {
    const want = pluginMatchKey(p.web && p.web.dest);
    if (want && hitDestKeys.has(want)) return p;
    if (want && destKey && want === destKey) return p;
  }
  for (const p of catalogPlugins) {
    const { aliases, keys } = catalogAliasKeys(p);
    if (aliases.includes(dest)) return p;
    if (destKey && destKey.length >= 4 && keys.includes(destKey)) return p;
  }
  for (const p of catalogPlugins) {
    const { keys } = catalogAliasKeys(p);
    if (
      pkgName &&
      (pkgName === p.id.toLowerCase() ||
        pkgName === String(p.web.dest || "").toLowerCase() ||
        pkgName === repoBasename(p.repo).toLowerCase())
    ) {
      return p;
    }
    if (pkgKey && pkgKey.length >= 4 && keys.includes(pkgKey)) return p;
  }
  for (const p of catalogPlugins) {
    const want = String(p.repo || "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    if (remote && want && (remote === want || remote.endsWith("/" + repoBasename(p.repo).toLowerCase()))) {
      return p;
    }
    const { keys } = catalogAliasKeys(p);
    if (remoteKey && remoteKey.length >= 4 && keys.includes(remoteKey)) return p;
  }
  for (const p of catalogPlugins) {
    if (!p.routes) continue;
    const prefix = `plugin-${p.id}`;
    if (routeFiles.some((f) => String(f).toLowerCase().includes(p.id.toLowerCase()) || String(f).toLowerCase().startsWith(prefix))) {
      return p;
    }
  }
  return null;
}

async function fetchCatalog() {
  const url = defaultCatalogUrl();
  try {
    const response = await guardedAxios(axios).get(url, {
      timeout: 15000,
      headers: {
        Accept: "application/json",
        "User-Agent": "TAK-Portal",
      },
      transformResponse: [(data) => data],
      validateStatus: (s) => s >= 200 && s < 300,
    });
    const parsed = JSON.parse(String(response.data || ""));
    const normalized = normalizeCatalog(parsed);
    normalized.fetchedAt = new Date().toISOString();
    normalized.source = url;
    store.writePluginsCache(normalized);
    const state = store.readNotifyState();
    state.lastCatalogAt = Date.now();
    store.writeNotifyState(state);
    return { ok: true, catalog: normalized, url };
  } catch (err) {
    const fallback = loadCatalog();
    return {
      ok: false,
      message: err?.message || String(err),
      catalog: fallback,
      url,
    };
  }
}

function isEnabledValue(v) {
  return ["1", "true", "yes", "on"].includes(String(v || "").trim().toLowerCase());
}

/** In-memory probe cache so we do not re-SSH on every job step (5 minutes). */
let _checkoutProbeCache = { at: 0, path: "", result: null };
const CHECKOUT_PROBE_TTL_MS = 5 * 60 * 1000;
/** Set when ensureCheckoutPath heals a stale saved path; cleared after reconcile. */
let _pendingPathHeal = null;

async function persistDetectedPath(detected, { overwritePath = false } = {}) {
  if (!detected || !detected.ok || !detected.path) return detected;
  const current = settingsSvc.getSettings() || {};
  const next = { ...current };
  let changed = false;
  const curPath = String(current.CLOUDTAK_MARKETPLACE_PATH || "").trim();
  if (overwritePath || !curPath) {
    if (String(next.CLOUDTAK_MARKETPLACE_PATH || "") !== detected.path) {
      next.CLOUDTAK_MARKETPLACE_PATH = detected.path;
      changed = true;
    }
  }
  const curSvc = String(current.CLOUDTAK_MARKETPLACE_COMPOSE_SERVICE || "").trim();
  if (!curSvc && detected.composeService) {
    next.CLOUDTAK_MARKETPLACE_COMPOSE_SERVICE = detected.composeService;
    changed = true;
  }
  if (changed) settingsSvc.saveSettings(next);
  return detected;
}

async function detectAndPersist({ overwritePath = true } = {}) {
  const detected = await ssh.detectCheckout();
  return persistDetectedPath(detected, { overwritePath });
}

/**
 * Probe a saved CloudTAK path over SSH.
 * Returns { ok, valid, path, reason, runningDir, message } — never treats SSH failure as invalid.
 */
async function probeSavedCheckout(ctPath) {
  const ct = String(ctPath || "").trim();
  if (!ct) {
    return { ok: false, valid: false, path: "", reason: "empty path", message: "CloudTAK path is empty." };
  }
  const now = Date.now();
  if (
    _checkoutProbeCache.result &&
    _checkoutProbeCache.path === ct &&
    now - Number(_checkoutProbeCache.at || 0) < CHECKOUT_PROBE_TTL_MS
  ) {
    return _checkoutProbeCache.result;
  }
  // Non-login shell: a login shell runs ~/.bash_logout, and a failing logout step
  // (e.g. clear_console over a PTY) turned a good probe into exit 1.
  const result = await ssh.runCommand(`bash -c ${ssh.shellQuote(ssh.probeCheckoutScript(ct))}`, 40000);
  const lines = String(result.stdout || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const okLine = lines.find((l) => l.startsWith("CHECKOUT_OK"));
  const badLine = lines.find((l) => l.startsWith("CHECKOUT_INVALID"));
  // The probe prints its verdict as its last step, so a marker line on a run that
  // reached an exit code is trusted even when that exit code is non-zero.
  if (!result.ok && !((okLine || badLine) && ssh.completedRun(result))) {
    return {
      ok: false,
      valid: false,
      path: ct,
      reason: "probe_error",
      message: result.message || "Could not probe CloudTAK path over SSH.",
      sshError: true,
    };
  }
  if (okLine) {
    const runningMatch = okLine.match(/RUNNING_DIR=(\S+)/);
    const out = {
      ok: true,
      valid: true,
      path: ct,
      reason: "ok",
      runningDir: runningMatch ? runningMatch[1] : "",
      message: "",
    };
    _checkoutProbeCache = { at: now, path: ct, result: out };
    return out;
  }
  if (badLine) {
    const reasonMatch = badLine.match(/reason=(.+)$/);
    const reason = reasonMatch ? reasonMatch[1].trim() : "not a CloudTAK checkout";
    const out = {
      ok: true,
      valid: false,
      path: ct,
      reason,
      runningDir: "",
      message: `CloudTAK path ${ct} is not a CloudTAK checkout (${reason}).`,
    };
    _checkoutProbeCache = { at: now, path: ct, result: out };
    return out;
  }
  return {
    ok: false,
    valid: false,
    path: ct,
    reason: "probe_error",
    message: "Unexpected probe response from host.",
    sshError: true,
  };
}

async function ensureCheckoutPath() {
  let ct = ssh.resolvedCheckoutPath();
  if (ct) {
    const probe = await probeSavedCheckout(ct);
    if (probe.sshError || !probe.ok) {
      return {
        ok: false,
        message: probe.message || `Could not verify CloudTAK path ${ct}.`,
        path: ct,
      };
    }
    if (probe.valid) {
      if (probe.runningDir) {
        console.warn(
          `[cloudtak-marketplace] saved path ${ct} is valid, but CloudTAK is running from ${probe.runningDir}`
        );
      }
      return { ok: true, path: ct, composeService: ssh.resolvedComposeService() };
    }
    // Saved path is not a real checkout — self-heal via detect.
    const detected = await ssh.detectCheckout();
    if (!detected.ok || !detected.path) {
      return {
        ok: false,
        message:
          `${probe.message} Detect found no valid CloudTAK checkout (need api/package.json and a compose file). ` +
          `Set Settings → CloudTAK checkout path to the folder that runs docker compose (often ~/CloudTAK), then Detect.`,
        path: ct,
        previousPath: ct,
        reason: probe.reason,
      };
    }
    const previousPath = ct;
    await persistDetectedPath(detected, { overwritePath: true });
    _checkoutProbeCache = { at: 0, path: "", result: null };
    _pendingPathHeal = { from: previousPath, to: detected.path, at: Date.now() };
    console.warn(
      `[cloudtak-marketplace] CloudTAK path ${previousPath} is not a CloudTAK checkout (${probe.reason}); using ${detected.path}`
    );
    return {
      ok: true,
      path: detected.path,
      composeService: detected.composeService || "api",
      composeFile: detected.composeFile,
      healedFrom: previousPath,
      healReason: probe.reason,
    };
  }
  const detected = await ssh.detectCheckout();
  if (!detected.ok) return detected;
  await persistDetectedPath(detected, { overwritePath: false });
  return {
    ok: true,
    path: detected.path,
    composeService: detected.composeService || "api",
    composeFile: detected.composeFile,
  };
}

/**
 * After a path heal, drop installed.json rows whose plugins are not on the new tree.
 * Returns the pruned ids.
 */
function reconcileInstalledAfterPathHeal(scanCache) {
  const heal = _pendingPathHeal;
  if (!heal || !heal.to) return [];
  const scanPath = String((scanCache && scanCache.path) || "").trim();
  if (!scanCache || !scanCache.ok || !scanPath || scanPath !== heal.to) return [];
  const scanPlugins = Array.isArray(scanCache.plugins) ? scanCache.plugins : [];
  const presentIds = new Set(
    scanPlugins.map((s) => s && s.catalogId).filter(Boolean).map((id) => String(id))
  );
  const presentDests = new Set(
    scanPlugins.map((s) => String((s && s.dest) || "").toLowerCase()).filter(Boolean)
  );
  const rec = store.readInstalled();
  const pruned = [];
  for (const [id, row] of Object.entries(rec.plugins || {})) {
    if (!isMarketplaceInstalledRecord(row)) continue;
    const dest = String((row && row.dest) || "").toLowerCase();
    if (presentIds.has(id) || (dest && presentDests.has(dest))) continue;
    pruned.push(id);
    delete rec.plugins[id];
    console.warn(
      `[cloudtak-marketplace] pruned installed record for ${id} after path heal ${heal.from} -> ${heal.to}; reinstall required`
    );
  }
  if (pruned.length) store.writeInstalled(rec);
  _pendingPathHeal = null;
  return pruned;
}

function pluginLayoutBash() {
  return [
    "cloudtak_web_rel() {",
    '  local ct="$1"',
    '  if [ -f "$ct/app/package.json" ] && [ -d "$ct/app/src" ]; then',
    "    printf '%s' app",
    "    return 0",
    "  fi",
    '  if [ -d "$ct/api/web/src" ] || [ -d "$ct/api/web/plugins" ]; then',
    "    printf '%s' api/web",
    "    return 0",
    "  fi",
    '  if [ -f "$ct/app/package.json" ] || [ -d "$ct/app/plugins" ]; then',
    "    printf '%s' app",
    "    return 0",
    "  fi",
    "  printf '%s' api/web",
    "}",
  ].join("\n");
}

/**
 * Sudo password for the host the Marketplace SSHes into. A dedicated CloudTAK SSH connection
 * uses only the CloudTAK password saved by its own setup; the TAK Server password belongs to a
 * different host and user, and trying it there only produces "incorrect password" mail to root.
 */
function marketplaceSudoPassword() {
  let cfg = null;
  try {
    cfg = ssh.getConnectConfig();
  } catch (_) {
    cfg = null;
  }
  if (cfg && cfg.source === "cloudtak") return String(ssh.cloudtakSudoPassword() || "").trim();
  return String(getString("TAK_SSH_SUDO_PASSWORD", "") || "").trim();
}

/** Same binary as TAK SSH (sudo default, or dzdo from TAK_SSH_PRIVILEGE_CMD). */
function marketplacePrivilegeBin() {
  try {
    return takSshSvc.getPrivilegeBin();
  } catch (_) {
    return "sudo";
  }
}

/** CloudTAK marketplace SSH username (infra-TAK sets takwerx outside Portal handshake). */
function marketplaceSshUsername() {
  try {
    const cfg = ssh.getConnectConfig();
    if (cfg && cfg.username) return String(cfg.username).trim();
  } catch (_) {}
  const cloud = String(getString("CLOUDTAK_SSH_USER", "") || "").trim();
  if (cloud) return cloud;
  return String(getString("TAK_SSH_USER", "") || "").trim();
}

function isTakwerxMarketplaceUser() {
  return marketplaceSshUsername().toLowerCase() === "takwerx";
}

/** Narrow sudoers drop-in for the fixed helper only (never NOPASSWD: ALL). */
const MARKETPLACE_HELPER_SUDOERS = "/etc/sudoers.d/tak-portal-mp-helper";
/** Staged helper source on the remote host (SFTP); not embedded in remote bash argv. */
const MARKETPLACE_HELPER_STAGED_SRC = "/tmp/tak-portal-marketplace-helper.src";

/**
 * Elevate helpers for CloudTAK marketplace (issue #68).
 * Never write NOPASSWD: ALL or rewrite tak-portal-repair-certs.sh.
 * Prefer: marketplace-helper (fixed verbs) → stored sudo password → docker on CT paths only.
 * The stored password is the one for the host being SSHed into (marketplaceSudoPassword():
 * CLOUDTAK_SSH_SUDO_PASSWORD for a separate CloudTAK host, TAK_SSH_SUDO_PASSWORD only when the
 * Marketplace uses the TAK Server SSH connection). The docker fallback chowns by numeric uid:gid.
 * reclaim_cloudtak_plugin_paths never creates checkout folders as root.
 * For SSH user takwerx (infra-TAK): auto-deploy the helper before removing leftover broad sudoers.
 * Full write-up: docs/internal/cloudtak-marketplace.md ("SSH and root access on the CloudTAK host").
 */
function pluginPrivilegeBash(options = {}) {
  const sudoPass = marketplaceSudoPassword();
  const privBin = marketplacePrivilegeBin();
  const helperPath = takSshSvc.TAK_PORTAL_MARKETPLACE_HELPER || "/usr/local/libexec/tak-portal/marketplace-helper";
  const leftoverSudoers =
    takSshSvc.TAK_PORTAL_MARKETPLACE_SUDOERS_LEFTOVER || "/etc/sudoers.d/tak-portal-marketplace";
  const autoDeploy = isTakwerxMarketplaceUser() ? "1" : "0";
  const grantUser = marketplaceSshUsername() || "takwerx";
  const composeService = String((options && options.composeService) || "api").trim() || "api";
  // Helper source is staged over SFTP (never embedded — keeps bash -lc under ARG_MAX).
  return `
CTAK_SUDO_PASS=${ssh.shellQuote(sudoPass)}
CTAK_PRIV=${ssh.shellQuote(privBin)}
CTAK_MARKETPLACE_HELPER=${ssh.shellQuote(helperPath)}
CTAK_MARKETPLACE_SUDOERS_LEFTOVER=${ssh.shellQuote(leftoverSudoers)}
CTAK_MARKETPLACE_HELPER_SUDOERS=${ssh.shellQuote(MARKETPLACE_HELPER_SUDOERS)}
CTAK_MARKETPLACE_HELPER_SRC=${ssh.shellQuote(MARKETPLACE_HELPER_STAGED_SRC)}
CTAK_AUTO_DEPLOY_HELPER=${ssh.shellQuote(autoDeploy)}
CTAK_HELPER_GRANT_USER=${ssh.shellQuote(grantUser)}
CTAK_COMPOSE_SERVICE=${ssh.shellQuote(composeService)}
CTAK_DOCKER_BIN=""
CTAK_DOCKER_NOPASS=""
CTAK_DOCKER_PASS=""
CTAK_SUDO_PASS_REJECTED=0
# Keep the job log's stderr on fd 9 so a password rejection is reported even when the
# caller hides its own output.
exec 9>&2

# Every use of the stored password goes through here (#178). A wrong password is an
# "incorrect password attempt" that sudo mails to root, so after the first rejection
# the password is not tried again this run.
ctak_pass_priv() {
  local err ec=0
  [ -n "\${CTAK_SUDO_PASS:-}" ] || return 1
  if [ "\${CTAK_SUDO_PASS_REJECTED:-0}" = "1" ]; then return 1; fi
  err=$(mktemp /tmp/ctak-pass.XXXXXX)
  # stderr streams live (docker build progress) and is also captured for the check.
  { printf '%s\\n' "$CTAK_SUDO_PASS" | "$CTAK_PRIV" -S -p '' "$@" 2>&1 1>&8 8>&- | tee "$err" >&2 8>&-; ec=\${PIPESTATUS[1]}; } 8>&1 || true
  if [ "$ec" -ne 0 ] && grep -qE 'incorrect password attempt|no password was provided|Sorry, try again' "$err"; then
    CTAK_SUDO_PASS_REJECTED=1
    rm -f "$err"
    echo "elevate: stored $CTAK_PRIV password was rejected; not trying it again this run (fix or clear the stored sudo password in TAK Portal)" >&9
    return 1
  fi
  rm -f "$err"
  return "$ec"
}

# infra-TAK: broker PATH shims so docker/chown work for non-root takwerx without docker group.
if [ -d /opt/infratak/.shims ]; then
  case ":\${PATH:-}:" in
    *:/opt/infratak/.shims:*) ;;
    *) export PATH="/opt/infratak/.shims:\${PATH:-/usr/bin:/bin}" ;;
  esac
fi

cloudtak_owner() {
  stat -c '%U' "$CT" 2>/dev/null || stat -f '%Su' "$CT" 2>/dev/null || true
}

marketplace_is_infratak() {
  [ -d /opt/infratak/.shims ] && return 0
  [ -S /run/takwerx-broker.sock ] && return 0
  [ -S /opt/infratak/broker.sock ] && return 0
  return 1
}

marketplace_should_auto_deploy_helper() {
  [ "\${CTAK_AUTO_DEPLOY_HELPER:-0}" = "1" ] && return 0
  [ "$(id -un)" = "takwerx" ] && return 0
  return 1
}

marketplace_admin_enable_msg() {
  if marketplace_is_infratak || marketplace_should_auto_deploy_helper; then
    echo "ask your admin to enable marketplace installs (infra-TAK should install and grant $CTAK_MARKETPLACE_HELPER; broker denies docker bind mounts under /usr and /home)" >&2
  else
    echo "ask your admin to enable marketplace installs (install $CTAK_MARKETPLACE_HELPER and grant it in sudoers: re-run the TAK Portal SSH handshake, or for a separate CloudTAK host use Save SSH, generate key, and test)" >&2
  fi
}

marketplace_helper_available() {
  [ -x "$CTAK_MARKETPLACE_HELPER" ] || return 1
  if "$CTAK_PRIV" -n "$CTAK_MARKETPLACE_HELPER" version >/dev/null 2>&1; then return 0; fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    if ctak_pass_priv "$CTAK_MARKETPLACE_HELPER" version >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

marketplace_helper_run() {
  if ! [ -x "$CTAK_MARKETPLACE_HELPER" ]; then
    echo "elevate: marketplace helper missing at $CTAK_MARKETPLACE_HELPER" >&2
    marketplace_admin_enable_msg
    return 1
  fi
  if "$CTAK_PRIV" -n "$CTAK_MARKETPLACE_HELPER" version >/dev/null 2>&1; then
    echo "elevate: marketplace-helper $*"
    "$CTAK_PRIV" -n "$CTAK_MARKETPLACE_HELPER" "$@"
    return $?
  fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    if ctak_pass_priv "$CTAK_MARKETPLACE_HELPER" version >/dev/null 2>&1; then
      echo "elevate: marketplace-helper (password) $*"
      ctak_pass_priv "$CTAK_MARKETPLACE_HELPER" "$@"
      return $?
    fi
  fi
  echo "elevate: cannot run marketplace helper (no passwordless grant and no usable stored sudo password for this host)" >&2
  marketplace_admin_enable_msg
  return 1
}

# Write a root install script (helper binary + narrow sudoers; never NOPASSWD: ALL).
# Source file is staged by Portal over SFTP (CTAK_MARKETPLACE_HELPER_SRC) — not embedded.
marketplace_helper_write_install_script() {
  local out="$1"
  local grant_user="\${CTAK_HELPER_GRANT_USER:-takwerx}"
  {
    echo '#!/bin/bash'
    echo 'set -euo pipefail'
    echo "HELPER=$(printf '%q' "$CTAK_MARKETPLACE_HELPER")"
    echo "GRANT_FILE=$(printf '%q' "$CTAK_MARKETPLACE_HELPER_SUDOERS")"
    echo "GRANT_USER=$(printf '%q' "$grant_user")"
    echo "SRC=$(printf '%q' "$CTAK_MARKETPLACE_HELPER_SRC")"
    echo 'test -f "$SRC" || { echo "marketplace helper source missing: $SRC" >&2; exit 1; }'
    echo 'mkdir -p "$(dirname "$HELPER")"'
    echo 'cp "$SRC" "$HELPER"'
    echo 'chmod 755 "$HELPER"'
    echo 'chown root:root "$HELPER" 2>/dev/null || true'
    echo 'TMP=$(mktemp)'
    echo 'printf "%s\\n" "Defaults:$GRANT_USER !requiretty" "$GRANT_USER ALL=(root) NOPASSWD: $HELPER" > "$TMP"'
    echo 'chmod 440 "$TMP"'
    echo 'if command -v visudo >/dev/null 2>&1; then visudo -cf "$TMP"; fi'
    echo 'mv "$TMP" "$GRANT_FILE"'
    echo 'echo "marketplace helper installed at $HELPER (grant $GRANT_FILE)"'
  } > "$out"
  chmod 700 "$out"
}

# Refresh an installed helper from the staged Portal source. Narrow grants allow running
# the helper, not \`cp\` over it, so a refused \`-n cp\` mailed root on every elevate (#178).
# Skip when the files already match (no privilege needed) and try at most once per run.
# The helper cannot replace itself (no self-install verb: that let the SSH user swap the
# root-run helper). On infra-TAK the installed helper is infra-TAK's pin and is left alone;
# elsewhere only a stored password may copy it, otherwise the SSH handshake updates it.
marketplace_refresh_helper() {
  [ "\${CTAK_HELPER_REFRESH_TRIED:-0}" = "1" ] && return 0
  CTAK_HELPER_REFRESH_TRIED=1
  [ -f "\${CTAK_MARKETPLACE_HELPER_SRC:-}" ] || return 0
  if cmp -s "$CTAK_MARKETPLACE_HELPER_SRC" "$CTAK_MARKETPLACE_HELPER"; then return 0; fi
  if marketplace_is_infratak; then
    echo "elevate: marketplace helper at $CTAK_MARKETPLACE_HELPER differs from TAK Portal's copy; infra-TAK manages it, so it is left as is (installed helper still used)" >&2
    return 0
  fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ] \\
    && ctak_pass_priv cp "$CTAK_MARKETPLACE_HELPER_SRC" "$CTAK_MARKETPLACE_HELPER" >/dev/null 2>&1 \\
    && ctak_pass_priv chmod 755 "$CTAK_MARKETPLACE_HELPER" >/dev/null 2>&1; then
    echo "elevate: refreshed marketplace helper from staged source (stored password)"
    return 0
  fi
  echo "elevate: marketplace helper at $CTAK_MARKETPLACE_HELPER is older than TAK Portal's copy; re-run the TAK Portal SSH handshake to update it (installed helper still used)" >&2
  return 0
}

# Deploy helper for takwerx BEFORE removing leftover NOPASSWD: ALL (bootstrap once).
install_marketplace_helper() {
  local script
  marketplace_should_auto_deploy_helper || return 1
  if marketplace_helper_available; then
    marketplace_refresh_helper
    return 0
  fi
  if [ ! -f "\${CTAK_MARKETPLACE_HELPER_SRC:-}" ]; then
    echo "elevate: marketplace helper source not staged at \${CTAK_MARKETPLACE_HELPER_SRC:-}; cannot auto-deploy" >&2
    return 1
  fi
  script=$(mktemp /tmp/ctak-helper-install.XXXXXX)
  marketplace_helper_write_install_script "$script"
  echo "elevate: auto-deploying marketplace helper for $(id -un) (infra-TAK; no Portal SSH handshake)"

  # Prefer leftover broad grant while it still exists, then stored password.
  if "$CTAK_PRIV" -n bash "$script" 2>/dev/null; then
    rm -f "$script" || true
    echo "elevate: marketplace helper installed via passwordless $CTAK_PRIV"
    marketplace_helper_available && return 0
  fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    if ctak_pass_priv bash "$script"; then
      rm -f "$script" || true
      echo "elevate: marketplace helper installed via stored password"
      marketplace_helper_available && return 0
    fi
  fi

  # Docker install of /usr/local is impossible on infra-TAK (broker denies /usr bind mounts).
  # On Portal-managed hosts without the broker, install the binary via docker (no sudoers.d mount — #68).
  if marketplace_is_infratak; then
    rm -f "$script" || true
    echo "elevate: note: on infra-TAK the marketplace helper is installed by infra-TAK (its broker denies docker bind of /usr/local), so TAK Portal does not install it; using the fallback. This is expected."
    return 1
  fi
  if resolve_docker_bin; then
    local img helper_dir ec
    helper_dir=$(dirname "$CTAK_MARKETPLACE_HELPER")
    img=$(docker_cli images -q 2>/dev/null | head -n 1 || true)
    if [ -z "$img" ]; then
      docker_cli pull alpine:3.20 || { rm -f "$script"; return 1; }
      img="alpine:3.20"
    else
      img=$(docker_cli images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | awk 'NF && index($0,"none")==0 {print; exit}' || true)
      if [ -z "$img" ]; then img=$(docker_cli images -q 2>/dev/null | head -n 1); fi
    fi
    echo "elevate: installing marketplace helper binary via docker (root)"
    set +e
    docker_cli run --rm -u 0 \\
      -v "$helper_dir:$helper_dir:rw" \\
      -v "$CTAK_MARKETPLACE_HELPER_SRC:$CTAK_MARKETPLACE_HELPER_SRC:ro" \\
      --entrypoint /bin/sh \\
      "$img" \\
      -c "mkdir -p '$helper_dir' && cp '$CTAK_MARKETPLACE_HELPER_SRC' '$CTAK_MARKETPLACE_HELPER' && chmod 755 '$CTAK_MARKETPLACE_HELPER'"
    ec=$?
    set -e
    if [ "$ec" -eq 0 ] && [ -x "$CTAK_MARKETPLACE_HELPER" ]; then
      echo "elevate: marketplace helper binary present at $CTAK_MARKETPLACE_HELPER"
      if marketplace_helper_available; then rm -f "$script" || true; return 0; fi
      if "$CTAK_PRIV" -n bash "$script" 2>/dev/null; then
        rm -f "$script" || true
        marketplace_helper_available && return 0
      fi
      if [ -n "\${CTAK_SUDO_PASS:-}" ] && ctak_pass_priv bash "$script"; then
        rm -f "$script" || true
        marketplace_helper_available && return 0
      fi
      rm -f "$script" || true
      echo "elevate: helper binary deployed; waiting on sudoers grant for $CTAK_MARKETPLACE_HELPER" >&2
      return 0
    fi
  fi

  rm -f "$script" || true
  echo "elevate: could not auto-deploy marketplace helper" >&2
  return 1
}

cleanup_leftover_marketplace_sudoers() {
  local f="$CTAK_MARKETPLACE_SUDOERS_LEFTOVER"
  [ -e "$f" ] || return 0
  echo "elevate: removing leftover $f (security hardening #68)"
  if marketplace_helper_run cleanup-sudoers; then return 0; fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    if ctak_pass_priv rm -f "$f"; then
      echo "elevate: removed leftover sudoers via stored password"
      return 0
    fi
  fi
  # Last resort: only if an older broad NOPASSWD grant is still active — use it once to delete itself.
  if "$CTAK_PRIV" -n rm -f "$f" >/dev/null 2>&1; then
    echo "elevate: removed leftover sudoers via existing passwordless grant"
    return 0
  fi
  echo "WARNING: leftover $f is still present. Ask your admin to remove it; TAK Portal no longer installs NOPASSWD: ALL." >&2
  return 1
}

resolve_docker_bin() {
  if [ -n "$CTAK_DOCKER_BIN" ]; then return 0; fi
  if ! command -v docker >/dev/null 2>&1; then
    echo "elevate: docker binary not found" >&2
    return 1
  fi
  CTAK_DOCKER_NOPASS="$CTAK_PRIV -n docker"
  CTAK_DOCKER_PASS="$CTAK_PRIV -S -p '' docker"
  # Probe the real binary (command bypasses a shell function named docker).
  # $CTAK_PRIV runs /usr/bin/docker from secure_path — not the shell function.
  if command docker info >/dev/null 2>&1; then
    CTAK_DOCKER_BIN="docker"
    return 0
  fi
  if "$CTAK_PRIV" -n docker info >/dev/null 2>&1; then
    echo "elevate: using $CTAK_PRIV -n docker"
    CTAK_DOCKER_BIN="$CTAK_DOCKER_NOPASS"
    return 0
  fi
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    if ctak_pass_priv docker info >/dev/null 2>&1; then
      echo "elevate: using password $CTAK_PRIV docker"
      CTAK_DOCKER_BIN="$CTAK_DOCKER_PASS"
      return 0
    fi
  fi
  echo "elevate: docker not usable by $(id -un) — add user to docker group, store a sudo password, or ask your admin to enable marketplace installs" >&2
  return 1
}

docker_cli() {
  resolve_docker_bin || return 1
  if [ "$CTAK_DOCKER_BIN" = "$CTAK_DOCKER_PASS" ]; then
    ctak_pass_priv docker "$@"
  elif [ "$CTAK_DOCKER_BIN" = "$CTAK_DOCKER_NOPASS" ]; then
    "$CTAK_PRIV" -n docker "$@" </dev/null
  else
    command docker "$@" </dev/null
  fi
}

# Shadow docker so marketplace compose/run/align paths use $CTAK_PRIV when the SSH
# user can elevate but is not in the docker group (common for takwerx).
docker() {
  docker_cli "$@"
}

elevate_via_priv() {
  local cmd="$1"
  # Do not probe \`sudo -n true\` for arbitrary cmds — narrow portal sudoers no longer grant ALL.
  # Only use a stored password for arbitrary bash; passwordless root is helper-only.
  # Run the real command; a \`true\` probe is refused by narrow grants and mails root (#178).
  if [ -n "\${CTAK_SUDO_PASS:-}" ] && [ "\${CTAK_SUDO_PASS_REJECTED:-0}" != "1" ]; then
    echo "elevate: $CTAK_PRIV -S stored password"
    ctak_pass_priv bash -lc "$cmd"
    return $?
  fi
  return 1
}

# Back-compat name used by older log greps / mental model.
elevate_via_sudo() {
  elevate_via_priv "$@"
}

elevate_via_docker() {
  local cmd="$1"
  resolve_docker_bin || return 1
  local img wrapper ec svc
  wrapper=$(mktemp /tmp/ctak-elevate.XXXXXX)
  {
    echo '#!/bin/sh'
    echo 'set -e'
    printf '%s\\n' "$cmd"
  } > "$wrapper"
  chmod 755 "$wrapper"
  set +e
  # infra-TAK broker denies \`docker run -v /home/...\` and \`/usr/...\`.
  # \`docker compose run\` is allowed and can add binds (argv[1]=compose skips mount gate).
  if marketplace_is_infratak || marketplace_should_auto_deploy_helper; then
    svc="\${CTAK_COMPOSE_SERVICE:-api}"
    echo "elevate: docker compose run -u 0 service=$svc (infra-TAK)"
    (
      cd "$CT" || exit 1
      docker_cli compose run --rm --no-deps -u 0 \\
        -v "$CT:$CT:rw" \\
        -v "$HOME:$HOME:rw" \\
        -v /tmp:/tmp:rw \\
        -v "$wrapper:$wrapper:ro" \\
        -e HOME="$HOME" \\
        --entrypoint /bin/sh \\
        "$svc" \\
        "$wrapper"
    )
    ec=$?
  else
    img=$(docker_cli images -q 2>/dev/null | head -n 1 || true)
    if [ -z "$img" ]; then
      echo "elevate: no local images; pulling alpine:3.20"
      docker_cli pull alpine:3.20 || { rm -f "$wrapper"; set -e; return 1; }
      img="alpine:3.20"
    else
      img=$(docker_cli images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | awk 'NF && index($0,"none")==0 {print; exit}' || true)
      if [ -z "$img" ]; then img=$(docker_cli images -q 2>/dev/null | head -n 1); fi
    fi
    echo "elevate: docker run -u 0 image=$img"
    # Mount CloudTAK + /tmp only — never host /etc/sudoers.d or other system paths (#68).
    docker_cli run --rm -u 0 \\
      -v "$CT:$CT:rw" \\
      -v "$HOME:$HOME:rw" \\
      -v /tmp:/tmp:rw \\
      -v "$wrapper:$wrapper:ro" \\
      -e HOME="$HOME" \\
      --entrypoint /bin/sh \\
      "$img" \\
      "$wrapper"
    ec=$?
  fi
  set -e
  rm -f "$wrapper" || true
  if [ "$ec" -ne 0 ]; then
    echo "elevate: docker elevate failed exit $ec" >&2
  fi
  return "$ec"
}

# Kept name for call sites / tests: cleans leftover NOPASSWD drop-in; never installs one.
# For takwerx, deploy the fixed helper first while leftover privilege may still exist.
ensure_marketplace_sudoers() {
  install_marketplace_helper || true
  cleanup_leftover_marketplace_sudoers || true
  if marketplace_helper_available; then
    echo "elevate: marketplace helper ready at $CTAK_MARKETPLACE_HELPER"
    return 0
  fi
  # No \`true\` probe here (#178): the password is checked by the real command that uses it.
  if [ -n "\${CTAK_SUDO_PASS:-}" ]; then
    echo "elevate: stored $CTAK_PRIV password configured (no NOPASSWD: ALL)"
    return 0
  fi
  if resolve_docker_bin; then
    echo "elevate: docker available for CloudTAK-scoped ops (no host sudoers writes)"
    return 0
  fi
  echo "elevate: marketplace privilege not available" >&2
  marketplace_admin_enable_msg
  return 1
}

elevate_run() {
  local cmd="$1"
  local owner
  owner=$(cloudtak_owner)
  install_marketplace_helper || true
  cleanup_leftover_marketplace_sudoers || true
  # infra-TAK: PATH shims mediate chown/mkdir for CloudTAK module dirs — try as self first.
  if marketplace_is_infratak || marketplace_should_auto_deploy_helper; then
    echo "elevate: direct (infra-TAK broker PATH shims)"
    if bash -lc "$cmd"; then return 0; fi
  fi
  if [ -n "$owner" ] && [ "$(id -un)" != "$owner" ] && "$CTAK_PRIV" -n -u "$owner" true >/dev/null 2>&1; then
    echo "elevate: as checkout owner $owner"
    "$CTAK_PRIV" -n -u "$owner" bash -lc "$cmd" && return 0
  fi
  if elevate_via_priv "$cmd"; then return 0; fi
  if elevate_via_docker "$cmd"; then return 0; fi
  echo "elevate: all methods failed for: $cmd" >&2
  marketplace_admin_enable_msg
  return 1
}

reclaim_cloudtak_plugin_paths() {
  local me grp owner_u owner_g ids
  me=$(id -un)
  grp=$(id -gn)
  # Root SSH into a takwerx-owned tree (infra-TAK re-home): reclaim as the checkout owner.
  owner_u=$(cloudtak_owner)
  owner_g=$(stat -c '%G' "$CT" 2>/dev/null || stat -f '%Sg' "$CT" 2>/dev/null || true)
  if [ "$me" = "root" ] && [ -n "$owner_u" ] && [ "$owner_u" != "root" ]; then
    me="$owner_u"
    grp="\${owner_g:-\$owner_u}"
  fi
  # Numeric uid:gid for elevated chown: the docker fallback runs chown inside a container
  # where the host user and group names do not exist ("chown: unknown user/group").
  ids="$(id -u "$me" 2>/dev/null):$(getent group "$grp" 2>/dev/null | cut -d: -f3)"
  case "$ids" in :*|*:) ids="$(id -u "$me" 2>/dev/null):$(id -g "$me" 2>/dev/null)" ;; esac
  case "$ids" in :*|*:) ids="$me:$grp" ;; esac
  echo "Reclaiming CloudTAK plugin paths for $me — fixes root-owned leftovers from prior SSH users"
  # Install helper (takwerx) before stripping leftover NOPASSWD: ALL.
  ensure_marketplace_sudoers || true
  mkdir -p "$HOME/.cache/cloudtak-marketplace" 2>/dev/null || true
  if marketplace_helper_run reclaim "$CT" "$me" "$grp"; then
    chown -R "$me:$grp" "$HOME/.cache/cloudtak-marketplace" 2>/dev/null || \\
      elevate_run "chown -R $(printf '%q' "$ids") $(printf '%q' "$HOME/.cache/cloudtak-marketplace")" || true
    echo "Reclaim complete (marketplace-helper)"
    return 0
  fi
  # Paths the Marketplace writes to. Include cloudtak-marketplace-plugins (runtime persist) and
  # api/*/lib + api/test (Replay install.sh copies server files there; Permission denied on
  # replay-player.ts is common). Prior root SSH installs leave these root-owned.
  local -a paths=(
    "$CT/app/plugins" "$CT/api/web/plugins" "$CT/app/src/plugins" "$CT/api/web/src/plugins"
    "$CT/api/stateless/routes" "$CT/api/stateless/lib" "$CT/api/stateful/lib" "$CT/api/test"
    "$CT/cloudtak-marketplace-plugins" "$HOME/.cache/cloudtak-marketplace"
  )
  local -a fix=()
  local p q
  # Missing folders are created as this user, never as root, and only under a parent that already
  # exists. A root-created folder in the checkout (e.g. app/src/plugins) blocks the operator's own
  # git pull once CloudTAK ships files there ("cannot create directory ... Permission denied").
  reclaim_mkdir_missing_as_user "\${paths[@]}"
  # Root is used only to hand back existing paths that are not owned by this user.
  for p in "\${paths[@]}" "$CT"/docker-compose.plugin-*.yml "$CT/docker-compose.marketplace.yml"; do
    [ -e "$p" ] || continue
    if [ -n "$(find "$p" ! -user "$me" -print -quit 2>/dev/null)" ]; then fix+=("$p"); fi
  done
  if [ "\${#fix[@]}" -gt 0 ]; then
    q=$(printf '%q ' "\${fix[@]}")
    if ! elevate_run "chown -R $(printf '%q' "$ids") $q && chmod -R u+rwX $q"; then
      echo "WARNING: could not reclaim plugin paths; continuing and elevating per-operation" >&2
      return 0
    fi
    # Parents handed back above may now let this user create the rest.
    reclaim_mkdir_missing_as_user "\${paths[@]}"
  fi
  echo "Reclaim complete"
  return 0
}

# Create each missing folder as the current user when its parent exists. Never elevates.
reclaim_mkdir_missing_as_user() {
  local p
  for p in "$@"; do
    [ -e "$p" ] || [ -L "$p" ] && continue
    [ -d "$(dirname "$p")" ] || continue
    mkdir "$p" 2>/dev/null || true
  done
  return 0
}
`.trim();
}

/** Preflight shared by install / uninstall / rebuild remote scripts. */
function checkoutPreflightBash() {
  return `
${ssh.ctakCheckoutOkBash()}
require_cloudtak_checkout() {
  local ct="\${1:-}"
  local reason
  reason=\$(ctak_checkout_reason "\$ct")
  if [ "\$reason" = "ok" ]; then
    return 0
  fi
  echo "CHECKOUT_INVALID path=\$ct reason=\$reason" >&2
  echo "ERROR: \$ct is not a CloudTAK checkout (\$reason). Set Settings → CloudTAK checkout path to the folder with api/package.json and docker-compose.yml (often ~/CloudTAK), then Detect." >&2
  exit 1
}
`.trim();
}

/**
 * Bash: ctak_is_core_path <abs path> is true when the path belongs to CloudTAK itself, never a
 * Marketplace plugin. CloudTAK 14.5+ ships its own core plugins in app/src/plugins (basemaps,
 * channels, chats, ..., index.ts), which the scan must not list and no removal may delete.
 * Rule: with git, tracked by the CloudTAK checkout (git decides; an untracked folder, e.g. an old
 * Marketplace copy, is not core). Without git: under app/src/plugins when its index.ts declares
 * corePlugins (Marketplace installs never go there on that layout).
 * Needs $CT. Docs: docs/internal/cloudtak-marketplace.md ("CloudTAK's own plugin folders").
 */
function cloudtakCorePathBash() {
  return [
    "ctak_is_core_path() {",
    '  local p="$1" rel',
    '  case "$p" in "$CT"/*) rel="${p#"$CT"/}" ;; *) return 1 ;; esac',
    '  if [ -d "$CT/.git" ] && command -v git >/dev/null 2>&1; then',
    "    [ -n \"$(git -C \"$CT\" -c safe.directory='*' ls-files -- \"$rel\" 2>/dev/null | head -n 1)\" ]",
    "    return $?",
    "  fi",
    '  case "$rel" in',
    "    app/src/plugins/*)",
    "      if [ -f \"$CT/app/src/plugins/index.ts\" ] && grep -q 'corePlugins' \"$CT/app/src/plugins/index.ts\" 2>/dev/null; then return 0; fi",
    "      ;;",
    "  esac",
    "  return 1",
    "}",
  ].join("\n");
}

function pluginRemoveBash() {
  return [
    cloudtakCorePathBash(),
    "# Allowed roots: CloudTAK 13.102+ app/plugins and pre-13.102 api/web/plugins (plus src mirrors).",
    "plugin_tree_allowed() {",
    '  local target="$1"',
    '  case "$target" in',
    '    "$CT/app/plugins/$DEST"|"$CT/api/web/plugins/$DEST"|"$CT/app/src/plugins/$DEST"|"$CT/api/web/src/plugins/$DEST") return 0 ;;',
    '    "$CT/api/stateless/routes/"*.ts) return 0 ;;',
    "  esac",
    "  return 1",
    "}",
    "remove_plugin_tree() {",
    '  local target="$1"',
    '  [ -n "$target" ] || return 0',
    '  if [ ! -e "$target" ] && [ ! -L "$target" ]; then return 0; fi',
    '  if ! plugin_tree_allowed "$target"; then',
    '    echo "Refusing to remove $target" >&2',
    "    return 1",
    "  fi",
    '  if ctak_is_core_path "$target"; then',
    '    echo "Keeping $target: it is part of CloudTAK, not a Marketplace plugin"',
    "    return 0",
    "  fi",
    '  if rm -rf "$target" 2>/dev/null && [ ! -e "$target" ] && [ ! -L "$target" ]; then',
    '    echo "Removed $target"',
    "    return 0",
    "  fi",
    '  if [ ! -e "$target" ] && [ ! -L "$target" ]; then return 0; fi',
    '  echo "Removing $target with elevated privileges (not writable by $(id -un))"',
    "  if declare -F elevate_run >/dev/null 2>&1; then",
    '    elevate_run "rm -rf $(printf \'%q\' "$target")" || true',
    "  elif declare -F docker_cli >/dev/null 2>&1 && resolve_docker_bin 2>/dev/null; then",
    '    docker_cli run --rm -u 0 -v "$CT:$CT:rw" alpine:3.20 rm -rf "$target" || true',
    "  fi",
    '  if [ -e "$target" ] || [ -L "$target" ]; then',
    '    echo "ERROR: cannot remove $target as $(id -un)." >&2',
    "    return 1",
    "  fi",
    '  echo "Removed $target (elevated)"',
    "  return 0",
    "}",
    "# Wipe dest from every known layout. Continues on errors; caller checks leftovers.",
    "remove_plugin_dest_all_layouts() {",
    '  local dest="$1"',
    '  local t failed=0',
    '  [ -n "$dest" ] || return 0',
    '  DEST="$dest"',
    '  for t in \\',
    '    "$CT/app/plugins/$DEST" \\',
    '    "$CT/api/web/plugins/$DEST" \\',
    '    "$CT/app/src/plugins/$DEST" \\',
    '    "$CT/api/web/src/plugins/$DEST"',
    "  do",
    '    if ctak_is_core_path "$t"; then',
    '      echo "Uninstall: keeping CloudTAK core path $t"',
    '    elif [ -e "$t" ] || [ -L "$t" ]; then',
    '      echo "Uninstall: clearing $t"',
    '      remove_plugin_tree "$t" || failed=1',
    "    else",
    '      echo "Uninstall: not present $t"',
    "    fi",
    "  done",
    "  return $failed",
    "}",
  ].join("\n");
}

function destFromPluginPath(rel) {
  const s = String(rel || "").replace(/\\/g, "/");
  const m = s.match(/(?:^|\/)plugins\/([^/]+)\//);
  return m ? m[1] : "";
}

function layoutDetectAlts(rel) {
  const pathRel = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!pathRel || !/^[A-Za-z0-9._/-]+$/.test(pathRel)) return [];
  const alts = [pathRel];
  if (pathRel.startsWith("api/web/plugins/")) alts.push("app/plugins/" + pathRel.slice("api/web/plugins/".length));
  else if (pathRel.startsWith("app/plugins/")) alts.push("api/web/plugins/" + pathRel.slice("app/plugins/".length));
  else if (pathRel.startsWith("api/web/src/plugins/")) alts.push("app/src/plugins/" + pathRel.slice("api/web/src/plugins/".length));
  else if (pathRel.startsWith("app/src/plugins/")) alts.push("api/web/src/plugins/" + pathRel.slice("app/src/plugins/".length));
  return [...new Set(alts)];
}

function pluginDetectPaths(plugin) {
  const paths = new Set();
  for (const raw of (plugin && plugin.detect) || []) {
    const rel = String(raw || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (/^[A-Za-z0-9._/-]+$/.test(rel)) paths.add(rel);
  }
  const dest = String((plugin && plugin.web && plugin.web.dest) || "").trim();
  if (dest && /^[A-Za-z0-9._-]+$/.test(dest)) {
    for (const root of ["app/plugins", "api/web/plugins", "app/src/plugins", "api/web/src/plugins"]) {
      paths.add(root + "/" + dest + "/index.ts");
      paths.add(root + "/" + dest + "/index.js");
      paths.add(root + "/" + dest + "/plugin/index.ts");
      paths.add(root + "/" + dest + "/src/index.ts");
    }
  }
  return [...paths];
}

function detectProbeLines(catalogPlugins) {
  const lines = [];
  const seen = new Set();
  for (const plugin of catalogPlugins || []) {
    const dest = String((plugin && plugin.web && plugin.web.dest) || "").trim();
    if (dest && !/^[A-Za-z0-9._-]+$/.test(dest)) continue;
    for (const rel of pluginDetectPaths(plugin)) {
      for (const alt of layoutDetectAlts(rel)) {
        if (seen.has(alt)) continue;
        seen.add(alt);
        const destPrintf = dest ? `printf 'DETECT_DEST %s\\n' "${dest}"; ` : "";
        lines.push(`if [ -e "$CT/${alt}" ]; then printf 'DETECT_HIT %s\\n' "${alt}"; ${destPrintf}fi`);
      }
    }
  }
  return lines.join("\n");
}

const CONTAINER_PLUGIN_DIRS = [
  "app/plugins",
  "/home/etl/app/plugins",
  "web/plugins",
  "/home/node/web/plugins",
  "/usr/src/app/web/plugins",
  "/opt/app/web/plugins",
  "api/web/plugins",
];

function scanRemoteScript(ctPath, catalogPlugins, options) {
  const ct = String(ctPath || "").replace(/'/g, "");
  const rawSvc = String((options && options.composeService) || "api").trim();
  const svc = /^[A-Za-z0-9_-]+$/.test(rawSvc) ? rawSvc : "api";
  return `
set -eu
CT='${ct}'
if [ ! -d "$CT/api" ]; then echo SCAN_FAIL missing api/; exit 1; fi
printf 'SCAN_BEGIN\\n'
${cloudtakCorePathBash()}
emit_plugin() {
  local p="$1"
  [ -e "$p" ] || return 0
  # CloudTAK's own files (e.g. 14.5+ core plugins in app/src/plugins) are never plugins.
  if ctak_is_core_path "$p"; then return 0; fi
  local name kind target has_index pkg ver remote head
  name=$(basename "$p")
  case "$name" in
    example.ts|example.js|example.tsx|README.md|readme.md|README|LICENSE|LICENSE.md|.gitkeep|.DS_Store|package.json|tsconfig.json) return 0 ;;
  esac
  case "$name" in
    *.md|*.markdown|*.txt) return 0 ;;
  esac
  kind=dir
  target=""
  if [ -L "$p" ]; then
    kind=symlink
    target=$(readlink "$p" || true)
  elif [ -f "$p" ]; then
    kind=file
  fi
  has_index=0
  if [ -f "$p/index.ts" ] || [ -f "$p/plugin/index.ts" ] || [ -f "$p/src/index.ts" ] || [ -f "$p/index.js" ]; then has_index=1; fi
  pkg=""
  if [ -f "$p/package.json" ]; then
    pkg=$(grep -m1 '"name"' "$p/package.json" | sed 's/.*"name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/' || true)
  elif [ -f "$p/plugin/package.json" ]; then
    pkg=$(grep -m1 '"name"' "$p/plugin/package.json" | sed 's/.*"name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/' || true)
  fi
  ver=""
  if [ -f "$p/package.json" ]; then
    ver=$(grep -m1 '"version"' "$p/package.json" | sed 's/.*"version"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/' || true)
  elif [ -f "$p/plugin/package.json" ]; then
    ver=$(grep -m1 '"version"' "$p/plugin/package.json" | sed 's/.*"version"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/' || true)
  fi
  remote=""
  head=""
  if [ -d "$p/.git" ]; then
    remote=$(git -C "$p" remote get-url origin 2>/dev/null || true)
    head=$(git -C "$p" rev-parse HEAD 2>/dev/null || true)
  elif [ -d "$p/plugin/.git" ]; then
    remote=$(git -C "$p/plugin" remote get-url origin 2>/dev/null || true)
    head=$(git -C "$p/plugin" rev-parse HEAD 2>/dev/null || true)
  fi
  printf 'PLUGIN\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$name" "$kind" "$has_index" "$pkg" "$remote" "$head" "$target" "$ver"
}
scan_plugin_dir() {
  local dir="$1"
  [ -d "$dir" ] || return 0
  local p
  for p in "$dir"/*; do
    [ -e "$p" ] || continue
    emit_plugin "$p"
  done
}
scan_plugin_dir "$CT/app/plugins"
scan_plugin_dir "$CT/api/web/plugins"
scan_plugin_dir "$CT/api/web/src/plugins"
scan_plugin_dir "$CT/app/src/plugins"
if [ -d "$CT/api/stateless/routes" ]; then
  for f in "$CT/api/stateless/routes"/*.ts; do
    [ -f "$f" ] || continue
    printf 'ROUTE %s\\n' "$(basename "$f")"
  done
fi
web_plugins=""
for f in "$CT/docker-compose.yml" "$CT/docker-compose.yaml" "$CT/docker-compose.override.yml" "$CT/.env"; do
  if [ -f "$f" ]; then
    line=$(grep -E '^[[:space:]]*WEB_PLUGINS=' "$f" | tail -n 1 || true)
    if [ -n "$line" ]; then web_plugins="$web_plugins $line"; fi
  fi
done
printf 'WEB_PLUGINS %s\\n' "$web_plugins"
ct_server_ver=""
for f in "$CT/package.json" "$CT/api/package.json" "$CT/app/package.json"; do
  [ -f "$f" ] || continue
  ct_server_ver=$(sed -n '1,80s/.*"version"[[:space:]]*:[[:space:]]*"\\([0-9][0-9A-Za-z.+-]*\\)".*/\\1/p' "$f" | head -n 1)
  [ -n "$ct_server_ver" ] && break
done
printf 'CLOUDTAK_VERSION %s\\n' "$ct_server_ver"
${detectProbeLines(catalogPlugins)}
if command -v docker >/dev/null 2>&1; then
  # Only the API service holds plugins. Scan its container(s) and fall back to every
  # CloudTAK container only when none matches the service name. One docker exec per
  # container lists every plugin folder (per-folder execs made the scan exceed its timeout).
  SVC='${svc}'
  all_ct=$(docker ps --format '{{.Names}}' 2>/dev/null | grep -iE 'cloudtak|takwerx' || true)
  scan_ct=$(printf '%s\\n' "$all_ct" | grep -E "[-_]\${SVC}([-_][0-9]+)?\\$" || true)
  [ -n "$scan_ct" ] || scan_ct="$all_ct"
  while IFS= read -r c; do
    [ -n "$c" ] || continue
    # Capture only stdout; docker exec failures (no sh in distroless images) go to stderr.
    # Also drop known runtime error text if a runtime still writes it on stdout.
    listing=$(docker exec "$c" sh -c 'for d in ${CONTAINER_PLUGIN_DIRS.join(" ")}; do if [ -d "$d" ]; then echo "@@DIR $d"; ls -1 "$d" 2>/dev/null; fi; done' 2>/dev/null || true)
    [ -n "$listing" ] || continue
    echo "$listing" | grep -qiE 'OCI runtime|exec failed|executable file not found|no such file' && continue
    printf '%s\\n' "$listing" | while IFS= read -r name; do
      [ -n "$name" ] || continue
      case "$name" in
        "@@DIR "*) printf 'CONTAINER %s dir=%s\\n' "$c" "\${name#@@DIR }"; continue ;;
      esac
      case "$name" in
        .|..|.[!.]*|*[!A-Za-z0-9._-]*) continue ;;
      esac
      case "$name" in
        example.ts|example.js|README.md|readme.md|README|LICENSE|.gitkeep|.DS_Store) continue ;;
      esac
      case "$name" in
        *.md|*.txt) continue ;;
      esac
      printf 'PLUGIN\\t%s\\tdir\\t1\\t\\t\\t\\t\\n' "$name"
    done
  done <<CONTAINERS
$scan_ct
CONTAINERS
fi
printf 'SCAN_END\\n'
# Drop errexit before exiting: under bash -lc a failing ~/.bash_logout (Ubuntu's
# clear_console -q over a PTY) would otherwise turn this exit 0 into exit 1.
set +e
exit 0
`.trim();
}

function parseScanStdout(stdout, catalogPlugins) {
  const plugins = [];
  const seenDest = new Set();
  const routeFiles = [];
  let webPluginsRaw = "";
  let cloudtakVersion = "";
  const pushPlugin = (row) => {
    const dest = String(row.dest || "").trim();
    if (!dest || dest === "*" || dest === "." || dest === ".." || isHostPluginNoise(dest)) return;
    const key = dest.toLowerCase();
    if (seenDest.has(key)) return;
    seenDest.add(key);
    plugins.push({
      dest,
      kind: row.kind || "dir",
      hasIndex: row.hasIndex === true || row.hasIndex === "1",
      packageName: row.packageName || "",
      gitRemote: row.gitRemote || "",
      gitHead: row.gitHead || "",
      version: cleanPluginVersion(row.version),
      symlinkTarget: row.symlinkTarget || "",
      routeFiles: [],
      detectHits: [],
    });
  };
  for (const line of String(stdout || "").split("\n")) {
    const t = line.trim();
    if (t.startsWith("PLUGIN\t")) {
      const parts = t.split("\t");
      pushPlugin({
        dest: parts[1] || "",
        kind: parts[2] || "dir",
        hasIndex: parts[3] === "1",
        packageName: parts[4] || "",
        gitRemote: parts[5] || "",
        gitHead: parts[6] || "",
        symlinkTarget: parts[7] || "",
        version: parts[8] || "",
      });
    } else if (t.startsWith("PLUGIN ")) {
      const get = (key) => {
        const m = t.match(new RegExp(`(?:^|\\s)${key}=(\\S*)`));
        return m ? m[1] : "";
      };
      pushPlugin({
        dest: get("dest"),
        kind: get("kind"),
        hasIndex: get("index") === "1",
        packageName: get("pkg"),
        gitRemote: get("remote"),
        gitHead: get("head"),
        symlinkTarget: get("target"),
        version: get("version"),
      });
    } else if (t.startsWith("DETECT_HIT ")) {
      const hit = t.slice(11).trim();
      const destFromDetect = destFromPluginPath(hit);
      if (destFromDetect) {
        pushPlugin({ dest: destFromDetect, kind: "detect", hasIndex: true });
        const row = plugins.find((p) => p.dest === destFromDetect || pluginMatchKey(p.dest) === pluginMatchKey(destFromDetect));
        if (row) {
          row.detectHits = row.detectHits || [];
          if (!row.detectHits.includes(hit)) row.detectHits.push(hit);
          row.hasIndex = true;
        }
      }
    } else if (t.startsWith("DETECT_DEST ")) {
      const destFromDetect = t.slice(12).trim();
      if (destFromDetect && !isHostPluginNoise(destFromDetect)) {
        pushPlugin({ dest: destFromDetect, kind: "detect", hasIndex: true });
      }
    } else if (t.startsWith("ROUTE ")) {
      routeFiles.push(t.slice(6).trim());
    } else if (t.startsWith("WEB_PLUGINS ")) {
      webPluginsRaw += t.slice(12);
    } else if (t.startsWith("CLOUDTAK_VERSION ")) {
      cloudtakVersion = cleanPluginVersion(t.slice(17).trim());
    }
  }
  for (const p of plugins) p.routeFiles = routeFiles;

  // Attach catalog detect paths only when the host already proved that dest exists.
  for (const p of plugins) {
    const hits = Array.isArray(p.detectHits) ? p.detectHits.slice() : [];
    for (const cat of catalogPlugins || []) {
      if (pluginMatchKey(cat.web && cat.web.dest) !== pluginMatchKey(p.dest) && pluginMatchKey(cat.id) !== pluginMatchKey(p.dest)) {
        continue;
      }
      for (const d of cat.detect || []) {
        if (!hits.includes(d)) hits.push(d);
      }
    }
    p.detectHits = [...new Set(hits)];
  }

  const webUrls = [];
  const urlRe = /https?:\/\/[^\s,#]+/gi;
  let m;
  while ((m = urlRe.exec(webPluginsRaw))) webUrls.push(m[0].replace(/"/g, ""));

  return { plugins, routeFiles, webPluginUrls: webUrls, cloudtakVersion };
}

function caddyCacheRecord(probe) {
  return {
    available: !!(probe && probe.available),
    via: (probe && probe.via) || "",
    path: (probe && probe.hostPath) || "",
    checkedAt: (probe && probe.checkedAt) || new Date().toISOString(),
    applied: probe && Array.isArray(probe.applied) ? probe.applied : [],
    message: (probe && probe.message) || "",
  };
}

function saveCaddyCache(probe) {
  const prev = store.readScanCache();
  const record = caddyCacheRecord(probe);
  if (!prev) {
    store.writeScanCache({ plugins: [], caddy: record });
    return record;
  }
  prev.caddy = record;
  store.writeScanCache(prev);
  return record;
}

async function probeHostCaddy(opts = {}) {
  const prev = store.readScanCache();
  const checked = prev && prev.caddy ? Date.parse(prev.caddy.checkedAt || "") : NaN;
  if (!opts.force && prev && prev.caddy && Number.isFinite(checked) && Date.now() - checked < 60 * 1000) {
    return { ...prev.caddy, file: "", cached: true };
  }
  const ct = ssh.resolvedCheckoutPath() || (prev && prev.path) || "";
  const result = await ssh.runCommand(`bash -lc ${ssh.shellQuote(caddyMod.discoverScript(ct))}`, 45000);
  const checkedAt = new Date().toISOString();
  if (!result.ok) {
    const probe = {
      available: false,
      applied: [],
      message: result.message || "Could not look for Caddy.",
      checkedAt,
    };
    if (opts.persist !== false) saveCaddyCache(probe);
    return probe;
  }
  const probe = caddyMod.parseProbe(result.stdout);
  probe.checkedAt = checkedAt;
  probe.applied = probe.file ? caddyMod.appliedKeys(loadCatalog().plugins, probe.file, { host: cloudtakPublicHost() }) : [];
  if (opts.persist !== false) saveCaddyCache(probe);
  return probe;
}

const CADDY_RECHECK_MS = 2 * 60 * 1000;
let _lastCaddyRecheckAt = 0;

async function recheckCaddyFile() {
  if (!isEnabled() || hasBusyChangeJobs()) return null;
  const now = Date.now();
  if (now - _lastCaddyRecheckAt < CADDY_RECHECK_MS) return null;
  _lastCaddyRecheckAt = now;
  const prev = store.readScanCache();
  const hostPath = prev && prev.caddy && prev.caddy.path ? String(prev.caddy.path) : "";
  if (!hostPath) return null;
  const result = await ssh.runCommand(
    `bash -lc ${ssh.shellQuote(`cat -- ${ssh.shellQuote(hostPath)}`)}`,
    20000
  );
  if (!result.ok) return null;
  const applied = caddyMod.appliedKeys(loadCatalog().plugins, result.stdout || "", { host: cloudtakPublicHost() });
  saveCaddyCache({
    ...(prev.caddy || {}),
    available: true,
    applied,
    checkedAt: new Date().toISOString(),
    file: "",
  });
  refreshUiSnapshot();
  return applied;
}

function cloudtakPublicHost() {
  const raw = String(getString("CLOUDTAK_URL", "") || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

async function ensureCaddySharesCloudtakNetwork(probe, actions) {
  const upstreamNames = caddyMod.containerUpstreamsFromSnippets(
    (actions || []).map((action) => action && action.snippet)
  );
  if (!upstreamNames.length && String((probe && probe.via) || "") !== "docker") {
    return { ok: true, skipped: true, message: "" };
  }
  const result = await ssh.runCommand(
    `bash -lc ${ssh.shellQuote(
      caddyMod.ensureSharedNetworkScript({
        caddyContainer: (probe && probe.container) || "",
        upstreamNames,
      })
    )}`,
    45000
  );
  const parsed = caddyMod.parseNetworkResult(`${result.stdout || ""}\n${result.stderr || ""}`);
  if (!result.ok && !parsed.ok) {
    return { ok: false, skipped: false, message: parsed.message || result.message || "Network join failed." };
  }
  return parsed;
}

async function deployPluginCaddy(pluginId, options = {}) {
  const force = !!(options && options.force);
  const catalog = loadCatalog();
  const plugin = catalog.plugins.find((p) => p.id === pluginId);
  if (!plugin) return { ok: false, message: "Plugin is not in the catalog." };
  const actions = (plugin.additionalActions || []).filter(caddyMod.isCaddyAction);
  if (!actions.length) return { ok: false, message: "This plugin has no Caddy configuration." };
  const probe = await probeHostCaddy({ force: true, persist: false });
  if (!probe.available) return { ok: false, message: "Caddy is not running on the CloudTAK host." };
  if (!probe.hostPath || !probe.file) {
    return { ok: false, message: "Caddy is running, but its Caddyfile was not found on the host." };
  }
  // Host/systemd Caddy: use 127.0.0.1 upstreams (compose DNS names do not resolve on the host).
  const snippets = caddyMod.snippetsForCaddyVia(
    actions.map((action) => action.snippet),
    probe.via
  );
  const viaActions = actions.map((action, i) => ({ ...action, snippet: snippets[i] }));
  const edited = caddyMod.applyCaddySnippets(probe.file, snippets, { host: cloudtakPublicHost() });
  const appliedNow = caddyMod.appliedKeys(catalog.plugins, edited.ok ? edited.text : probe.file, { host: cloudtakPublicHost() });
  if (!edited.ok) {
    saveCaddyCache({ ...probe, applied: caddyMod.appliedKeys(catalog.plugins, probe.file, { host: cloudtakPublicHost() }) });
    refreshUiSnapshot();
    return { ok: false, message: edited.message };
  }
  let caddyChanged = false;
  // force=true (Redeploy) rewrites + reloads even when snippets are already present.
  if (edited.changed || force) {
    // Stage/auto-deploy marketplace-helper for takwerx so host /etc/caddy writes
    // do not fall back to password-prompting sudo cp.
    await stageMarketplaceHelperSource([]);
    let ctPath = "";
    try {
      const loc = await ensureCheckoutPath();
      if (loc && loc.ok && loc.path) ctPath = loc.path;
    } catch (_) {}
    const applyBody = caddyMod.applyScript({
      b64: Buffer.from(edited.text, "utf8").toString("base64"),
      hostPath: probe.hostPath,
      via: probe.via,
      validateCmd: probe.validateCmd,
      reloadCmd: probe.reloadCmd,
    });
    const remote = `
set -euo pipefail
CT=${ssh.shellQuote(ctPath || "/tmp")}
${pluginPrivilegeBash({ composeService: "api" })}
ensure_marketplace_sudoers || true
install_marketplace_helper || true
${applyBody}
set +e
exit 0
`.trim();
    const write = await ssh.runCommand(`bash -lc ${ssh.shellQuote(remote)}`, 90000);
    const applied = /APPLY_OK/.test(write.stdout || "") && (write.ok || ssh.completedRun(write));
    if (!applied) {
      const detail = String(write.message || write.stderr || write.stdout || "Caddy update failed.")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-6)
        .join(" ");
      return { ok: false, message: detail || "Caddy update failed." };
    }
    caddyChanged = true;
  }
  const network = await ensureCaddySharesCloudtakNetwork(probe, viaActions);
  saveCaddyCache({ ...probe, applied: appliedNow });
  refreshUiSnapshot();
  if (!network.ok) {
    return {
      ok: false,
      changed: caddyChanged,
      message: caddyChanged
        ? `Updated Caddy routes, but ${network.message}`
        : network.message,
    };
  }
  const parts = [];
  if (caddyChanged) parts.push("Updated the CloudTAK Caddy site and reloaded Caddy");
  else parts.push("Caddy already has this plugin's routes");
  if (network.network && !network.skipped) {
    parts.push(
      network.status === "already"
        ? `Caddy already on network ${network.network}`
        : `joined Caddy to CloudTAK network ${network.network}`
    );
  }
  return {
    ok: true,
    changed: caddyChanged || network.status === "connected",
    message: `${parts.join("; ")}.`,
  };
}

// Stamp every scan attempt (not only successes). Failed scans (SSH down, path not
// found) used to leave lastScanAt unset, so workerBackground retried every 15-30s
// with several SSH sessions each time instead of waiting SCAN_INTERVAL_MS (#165).
function markScanAttempt() {
  const state = store.readNotifyState();
  state.lastScanAt = Date.now();
  store.writeNotifyState(state);
}

async function scanHost() {
  markScanAttempt();
  const catalog = loadCatalog();
  const loc = await ensureCheckoutPath();
  if (!loc.ok) {
    const prev = store.readScanCache();
    const err = {
      ok: false,
      message: loc.message || "Could not resolve CloudTAK path.",
      scannedAt: new Date().toISOString(),
      stale: true,
      path: "",
      plugins: (prev && prev.plugins) || [],
    };
    store.writeScanCache(err);
    return err;
  }
  const result = await ssh.runCommand(`bash -lc ${ssh.shellQuote(scanRemoteScript(loc.path, catalog.plugins, { composeService: loc.composeService }))}`, 60000);
  // SCAN_END is the script's last output, so trust it when the run reached an exit
  // code even if a login-shell logout step made that code non-zero.
  const scanFinished = /^SCAN_END$/m.test(String(result.stdout || "")) && ssh.completedRun(result);
  if (!result.ok && !scanFinished) {
    const prev = store.readScanCache();
    const err = {
      ok: false,
      message: result.message || "Host scan failed.",
      scannedAt: new Date().toISOString(),
      stale: true,
      path: loc.path,
      plugins: (prev && prev.plugins) || [],
    };
    store.writeScanCache(err);
    return err;
  }
  const parsed = parseScanStdout(result.stdout, catalog.plugins);
  const installedRec = store.readInstalled();
  const found = [];

  for (const host of parsed.plugins) {
    const match = matchCatalogPlugin(host, catalog.plugins);
    found.push({
      dest: host.dest,
      kind: host.kind,
      gitHead: host.gitHead || "",
      version: host.version || "",
      gitRemote: host.gitRemote || "",
      onDisk: true,
      inWebPlugins: false,
      catalogId: match ? match.id : null,
      origin: match
        ? installedRec.plugins[match.id]
          ? "marketplace"
          : "host"
        : "unknown",
    });
  }

  for (const url of parsed.webPluginUrls) {
    const match = catalog.plugins.find((p) => {
      const a = String(p.repo || "").replace(/\.git$/i, "").toLowerCase();
      const b = String(url).split("#")[0].replace(/\.git$/i, "").toLowerCase();
      return a && b && a === b;
    });
    if (!match) continue;
    if (found.some((f) => f.catalogId === match.id)) {
      const row = found.find((f) => f.catalogId === match.id);
      row.inWebPlugins = true;
      continue;
    }
    found.push({
      dest: match.web.dest,
      kind: "web_plugins",
      gitHead: "",
      gitRemote: url,
      onDisk: false,
      inWebPlugins: true,
      catalogId: match.id,
      origin: "web_plugins",
    });
  }

  let caddy = { available: false, applied: [], checkedAt: new Date().toISOString() };
  try {
    caddy = await probeHostCaddy({ force: true, persist: false });
  } catch (err) {
    caddy = { available: false, applied: [], message: err?.message || String(err), checkedAt: new Date().toISOString() };
  }
  const cache = {
    scannedAt: new Date().toISOString(),
    path: loc.path,
    composeService: loc.composeService || ssh.resolvedComposeService(),
    ok: true,
    plugins: found,
    routeFiles: parsed.routeFiles,
    cloudtakVersion: parsed.cloudtakVersion || "",
    caddy: caddyCacheRecord(caddy),
  };
  store.writeScanCache(cache);
  const pruned = reconcileInstalledAfterPathHeal(cache);
  if (pruned.length) {
    cache.prunedInstalled = pruned;
  }
  markScanAttempt();
  return cache;
}

function githubHeaders() {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "TAK-Portal",
  };
}

/**
 * Plugin versions come from each plugin's own package.json. Not every plugin has
 * one, so an empty string means "no version" and the UI shows no version bubble.
 * Outside text: only a short, plain version token is kept.
 */
function cleanPluginVersion(v) {
  const s = String(v == null ? "" : v).trim().replace(/^v(?=\d)/i, "");
  return /^[0-9][0-9A-Za-z.+_-]{0,31}$/.test(s) ? s : "";
}

/**
 * Version token shown inside the status pill (Installed / New / grey available).
 * Installed plugins use their on-host version; others use the catalog/remote version.
 * Update targets are not encoded here — the Update button shows "Update to v…".
 */
function pluginVersionBubble(row) {
  const installedV = cleanPluginVersion(row && row.installedVersion);
  const remoteV = cleanPluginVersion(row && row.remoteVersion);
  if (row && row.installed) {
    if (installedV) {
      return {
        label: "v" + installedV,
        title: "Installed version v" + installedV + (remoteV ? ", latest v" + remoteV : ""),
      };
    }
    return { label: "", title: "" };
  }
  if (remoteV) return { label: "v" + remoteV, title: "Latest available version v" + remoteV };
  return { label: "", title: "" };
}

const REMOTE_VERSION_TTL_MS = 10 * 60 * 1000;
const remoteVersionCache = new Map();
const latestReleaseCache = new Map();

/** Higher of two plugin versions ("" when both are empty). */
function higherPluginVersion(a, b) {
  const x = cleanPluginVersion(a);
  const y = cleanPluginVersion(b);
  if (!x) return y;
  if (!y) return x;
  return compareCloudtakVersions(y, x) > 0 ? y : x;
}

/**
 * Version of the repo's latest GitHub release ("" when none or unreadable). Uses the website's
 * /releases/latest redirect, which does not count against the 60-an-hour API limit. A renamed
 * or moved repo answers with a redirect to the new /releases/latest first; up to 3 hops are
 * followed, only on github.com.
 */
async function latestReleaseVersion(plugin, now = Date.now(), deps = {}) {
  const gh = plugin && parseGitHubRepo(plugin.repo);
  if (!gh) return "";
  const key = gh.owner + "/" + gh.repo;
  const hit = latestReleaseCache.get(key);
  if (hit && now - hit.at < REMOTE_VERSION_TTL_MS) return hit.version;
  const get = deps.get || ((url, cfg) => guardedAxios(axios).get(url, cfg));
  const cfg = { timeout: 8000, maxRedirects: 0, validateStatus: (s) => s >= 200 && s < 400, headers: { "User-Agent": "TAK-Portal" } };
  let url = `https://github.com/${gh.owner}/${gh.repo}/releases/latest`;
  let version = "";
  try {
    for (let hop = 0; hop < 4; hop += 1) {
      const res = await get(url, cfg);
      const loc = String((res && res.headers && res.headers.location) || "");
      if (!loc) break;
      const next = new URL(loc, url);
      if (next.hostname !== "github.com") break;
      const tag = next.pathname.match(/^\/[^/]+\/[^/]+\/releases\/tag\/([^/]+)$/);
      if (tag) {
        version = cleanPluginVersion(decodeURIComponent(tag[1]));
        break;
      }
      // Renamed repo: follow to its new /releases/latest. Anything else (e.g. /releases) = no release.
      if (!/^\/[^/]+\/[^/]+\/releases\/latest$/.test(next.pathname)) break;
      url = next.href;
    }
  } catch (err) {
    const status = err && err.response && err.response.status;
    if (status !== 404) return ""; // unknown: not cached, retried next time
  }
  latestReleaseCache.set(key, { at: now, version });
  return version;
}

/**
 * Latest version of a plugin: the higher of its repo package.json version at a ref/SHA
 * (root, then plugin/) and its latest GitHub release tag. Many plugin authors cut releases
 * without bumping package.json (or have none), so the release alone can be the newest.
 * "" if neither exists. Optional `refOverride` is used for installed-commit lookups and
 * reads package.json only (a release says nothing about an older commit).
 */
async function remoteVersionForPlugin(plugin, now = Date.now(), refOverride) {
  const gh = plugin && parseGitHubRepo(plugin.repo);
  if (!gh) return "";
  const ref = String(refOverride || plugin.ref || "main").trim() || "main";
  const key = gh.owner + "/" + gh.repo + "@" + ref + (refOverride ? "" : "+release");
  const hit = remoteVersionCache.get(key);
  if (hit && now - hit.at < REMOTE_VERSION_TTL_MS) return hit.version;
  let version = "";
  for (const file of ["package.json", "plugin/package.json"]) {
    try {
      const url =
        "https://raw.githubusercontent.com/" + gh.owner + "/" + gh.repo + "/" +
        encodeURIComponent(ref) + "/" + file;
      const response = await guardedAxios(axios).get(url, { timeout: 8000, headers: { "User-Agent": "TAK-Portal" }, responseType: "json" });
      const data = response.data;
      version = cleanPluginVersion(data && typeof data === "object" ? data.version : "");
      if (version) break;
    } catch (_) {
      /* no package.json here; try the next location */
    }
  }
  if (!refOverride) version = higherPluginVersion(version, await latestReleaseVersion(plugin, now));
  remoteVersionCache.set(key, { at: now, version });
  return version;
}

const remoteMinCache = new Map();

/**
 * Minimum CloudTAK version a plugin declares at its catalog ref (no upper limit):
 * package.json cloudtak.minVersion (root, then plugin/), then the README
 * "Minimum CloudTAK:" line, then MIN_CLOUDTAK= in install.sh. "" if undeclared.
 */
async function remoteMinCloudtakForPlugin(plugin, now = Date.now(), refOverride) {
  const gh = plugin && parseGitHubRepo(plugin.repo);
  if (!gh) return "";
  const ref = String(refOverride || plugin.ref || "main").trim() || "main";
  const key = gh.owner + "/" + gh.repo + "@" + ref;
  const hit = remoteMinCache.get(key);
  if (hit && now - hit.at < REMOTE_VERSION_TTL_MS) return hit.min;
  const base = "https://raw.githubusercontent.com/" + gh.owner + "/" + gh.repo + "/" + encodeURIComponent(ref) + "/";
  const fetchFile = async (file, json) => {
    try {
      const response = await guardedAxios(axios).get(base + file, {
        timeout: 8000,
        headers: { "User-Agent": "TAK-Portal" },
        responseType: json ? "json" : "text",
        transformResponse: json ? undefined : [(d) => d],
      });
      return response.data;
    } catch (_) {
      return null;
    }
  };
  let min = "";
  for (const file of ["package.json", "plugin/package.json"]) {
    const data = await fetchFile(file, true);
    const declared = data && typeof data === "object" && data.cloudtak && data.cloudtak.minVersion;
    const m = String(declared || "").match(/^v?(\d+(?:\.\d+)*)/);
    if (m) {
      min = m[1];
      break;
    }
  }
  if (!min) min = parsePluginMinCloudtak(await fetchFile("README.md", false));
  if (!min) min = parsePluginMinCloudtak(await fetchFile("install.sh", false));
  remoteMinCache.set(key, { at: now, min });
  return min;
}

/** Message when the server is older than the plugin's minimum; "" when fine or unknown. */
function updateBlockedMessage(serverVersion, minVersion) {
  if (!serverVersion || !minVersion) return "";
  if (compareCloudtakVersions(serverVersion, minVersion) >= 0) return "";
  return "Needs CloudTAK v" + minVersion + " (this server runs v" + String(serverVersion).replace(/^v/i, "") + ")";
}

async function remoteShaForPlugin(plugin) {
  const gh = parseGitHubRepo(plugin.repo);
  if (gh) {
    try {
      const url = `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits/${encodeURIComponent(plugin.ref)}`;
      const response = await guardedAxios(axios).get(url, { timeout: 10000, headers: githubHeaders() });
      const sha = response.data && (response.data.sha || (response.data.commit && response.data.sha));
      if (sha) return String(sha);
    } catch (_) {
      /* fall through to host ls-remote */
    }
  }
  const loc = ssh.resolvedCheckoutPath();
  const result = await ssh.runCommand(
    `git ls-remote ${ssh.shellQuote(plugin.repo)} ${ssh.shellQuote(plugin.ref)} | awk '{print $1}' | head -n 1`,
    20000
  );
  if (!result.ok) return "";
  return String(result.stdout || "").trim().split(/\s+/)[0] || "";
}

/** Repo paths that make up a hybrid plugin's host half: server routes, install script, compose file, sidecar dirs. */
function hostInputPaths(plugin) {
  const paths = [];
  const add = (p) => {
    const s = String(p || "").trim().replace(/^\.\/+/, "").replace(/\/+$/, "");
    if (s && s !== "." && !s.split("/").includes("..") && !paths.includes(s)) paths.push(s);
  };
  if (plugin && plugin.routes && plugin.routes.source) add(plugin.routes.source);
  add((plugin && plugin.installScript) || "install.sh");
  add(plugin && plugin.composeFile);
  for (const sc of (plugin && Array.isArray(plugin.sidecars) && plugin.sidecars) || []) {
    if (sc && typeof sc === "object") {
      add(sc.dir || sc.path);
      add(sc.file);
    }
  }
  return paths;
}

const remoteHostShaCache = new Map();

/**
 * Fingerprint of a hybrid plugin's host half at the catalog ref: the newest commit touching
 * each host input path (GitHub commits?path=), joined. "" when any lookup fails, so the
 * caller treats it as unknown and installs the host half (the safe choice).
 */
async function remoteHostShaForPlugin(plugin, deps = {}) {
  const gh = plugin && parseGitHubRepo(plugin.repo);
  if (!gh) return "";
  const ref = String(plugin.ref || "main").trim() || "main";
  const paths = hostInputPaths(plugin);
  const key = gh.owner + "/" + gh.repo + "@" + ref + ":" + paths.join(",");
  const now = Date.now();
  const hit = remoteHostShaCache.get(key);
  if (hit && now - hit.at < REMOTE_VERSION_TTL_MS && !deps.noCache) return hit.sha;
  const get = deps.get || ((url, cfg) => guardedAxios(axios).get(url, cfg));
  const parts = [];
  try {
    for (const p of paths) {
      const url =
        `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits?per_page=1&sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(p)}`;
      const res = await get(url, { timeout: 10000, headers: githubHeaders() });
      const first = Array.isArray(res && res.data) ? res.data[0] : null;
      parts.push(p + "=" + String((first && first.sha) || "none"));
    }
  } catch (_) {
    return "";
  }
  const sha = parts.join(",");
  remoteHostShaCache.set(key, { at: now, sha });
  return sha;
}

/** repo@tag:paths -> { tag, paths } (host half gone) or null (still there). A tag's tree does not change. */
const hostGoneCache = new Map();

/**
 * Auto-detect a hybrid plugin whose developer moved it to API-only: at the release that
 * carries the catalog bundle asset, none of the host inputs (routes source, install
 * script, compose/sidecar paths; see hostInputPaths) exist any more. Returns
 * { tag, paths } when they are all gone, otherwise null.
 *
 * Only moves toward API-only, only for catalog-hybrid plugins, and only on a clear
 * answer: any lookup that is not 200 or 404 returns null (keep the catalog path) and
 * is not cached, so it is retried later.
 */
async function hostHalfGoneAtRelease(plugin, deps = {}) {
  if (cloudtakBundle.installPath(plugin) !== "hybrid") return null;
  const gh = parseGitHubRepo(plugin.repo);
  if (!gh) return null;
  const rel = await cloudtakBundle.findReleaseBundle(plugin, deps.bundleDeps).catch(() => null);
  if (!rel || !rel.tag) return null;
  const paths = hostInputPaths(plugin);
  if (!paths.length) return null;
  const key = gh.owner + "/" + gh.repo + "@" + rel.tag + ":" + paths.join(",");
  if (hostGoneCache.has(key)) return hostGoneCache.get(key);
  const get = deps.get || ((url, cfg) => guardedAxios(axios).get(url, cfg));
  for (const p of paths) {
    const url =
      `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/` +
      p.split("/").map(encodeURIComponent).join("/") + `?ref=${encodeURIComponent(rel.tag)}`;
    try {
      await get(url, { timeout: 10000, headers: githubHeaders() });
      hostGoneCache.set(key, null); // still present at this release: stays hybrid
      return null;
    } catch (err) {
      const status = err && err.response && err.response.status;
      if (status !== 404) return null; // unknown: keep the catalog path, retry later
    }
  }
  const value = { tag: rel.tag, paths };
  hostGoneCache.set(key, value);
  return value;
}

/**
 * The plugin as Marketplace should treat it right now: the catalog entry, or the same entry
 * without its host half when the latest release shows the developer moved it to API-only.
 * Never throws. The result carries `autoApi: { tag, paths }` when it was detected.
 */
async function effectivePlugin(plugin) {
  if (!plugin || cloudtakBundle.installPath(plugin) !== "hybrid") return plugin;
  const gone = await hostHalfGoneAtRelease(plugin).catch(() => null);
  return gone ? { ...withoutHostHalf(plugin), autoApi: gone } : plugin;
}

/** True when installed.json shows a successful install (not error-only leftovers). */
function isMarketplaceInstalledRecord(rec) {
  return !!(rec && (rec.installedAt || rec.sha));
}

function installedShaFromRow(row, installedPlugins) {
  const rec = installedPlugins && row && installedPlugins[row.id];
  return (rec && rec.sha) || (row.scan && row.scan.gitHead) || "";
}

let apiVersionCache = { at: 0, version: "" };

/** CloudTAK version over the API (cached 5 minutes); "" when no API token or unreachable. */
async function apiServerVersion() {
  if (!cloudtakApi.isConfigured()) return "";
  if (Date.now() - apiVersionCache.at < 5 * 60 * 1000) return apiVersionCache.version;
  let version = "";
  try {
    version = cleanPluginVersion(await cloudtakApi.getServerVersion());
  } catch (_) {
    version = "";
  }
  apiVersionCache = { at: Date.now(), version };
  return version;
}

/**
 * Phone-app status for a catalog plugin: { code, text }. code is one of
 * published | available | none | needs-version | no-token.
 */
function phoneStatus({ plugin, rec, serverVer, bundle, apiOn }) {
  if (!apiOn) return { code: "no-token", text: "Add a CloudTAK API token to publish to phones" };
  if (serverVer && !cloudtakApi.supportsBundles(serverVer)) {
    return { code: "needs-version", text: "Needs CloudTAK v" + cloudtakApi.MIN_BUNDLE_CLOUDTAK };
  }
  if (rec && rec.bundleName) {
    return { code: "published", text: "Published v" + (rec.bundleVersion || "") + ". Users load it in Settings → Plugins in the app" };
  }
  if (bundle) return { code: "available", text: "Phone bundle available (v" + bundle.version + ")" };
  return { code: "none", text: "No phone bundle in this release" };
}

/** True when the API is set up and every plugin TAK Portal installed runs through it (no host scan needed). */
function canSkipHostScan() {
  if (!cloudtakApi.isConfigured() || !store.readScanCache()) return false;
  const rows = Object.values(store.readInstalled().plugins || {}).filter((r) => r && typeof r === "object" && !r.lastError);
  return rows.length > 0 && rows.every((r) => r.installMethod === "api");
}

/** "mobile" = phone-capable runtime bundle architecture; "legacy" = compiled-in web plugin only. */
function pluginArchitecture({ rec, bundle }) {
  if (rec && (rec.installMethod === "api" || rec.bundleName)) return "mobile";
  return bundle ? "mobile" : "legacy";
}

async function enrichUpdateShas(rows, serverVersion) {
  // Judge each row by its effective path (a hybrid that went API-only upstream is offered the migration).
  const uiPlugins = [];
  for (const r of rows) uiPlugins.push(r && r.catalog ? { ...r, catalog: await effectivePlugin(r.catalog) } : r);
  const installed = store.readInstalled();
  const scanCache = store.readScanCache();
  const apiVer = serverVersion ? "" : await apiServerVersion();
  const apiOn = cloudtakApi.isConfigured();
  const serverVer = cleanPluginVersion(serverVersion || apiVer || (scanCache && scanCache.cloudtakVersion) || "");
  const out = [];
  // Plugins TAK Portal manages over the API: ask CloudTAK what is installed (one call) and
  // compare with the latest release bundle. No commit lookup, no SSH.
  const isApiRow = (row) =>
    apiOn && row.installed && row.catalog && installed.plugins && installed.plugins[row.id] &&
    (installed.plugins[row.id].installMethod === "api" ||
      // Declares a bundle and needs nothing else: judged by bundle, even if an old SSH install left it recorded as SSH.
      cloudtakBundle.installPath(row.catalog) === "api");
  let serverPlugins = null;
  if (uiPlugins.some(isApiRow)) {
    try {
      serverPlugins = await cloudtakApi.listPlugins();
    } catch (_) {
      serverPlugins = null;
    }
  }
  for (const row of uiPlugins) {
    const next = { ...row };
    if (isApiRow(row)) {
      const rec = installed.plugins[row.id];
      const bundle = await cloudtakBundle.findReleaseBundle(row.catalog);
      const want = String(rec.bundleName || (row.catalog.bundle && row.catalog.bundle.name) || "").trim().toLowerCase();
      const onServer = serverPlugins && want
        ? serverPlugins.find((p) => String((p && p.name) || "").trim().toLowerCase() === want)
        : null;
      const installedVer = cleanPluginVersion((onServer && onServer.version) || rec.bundleVersion || row.installedVersion || "");
      next.installedSha = rec.sha || "";
      next.remoteSha = "";
      next.installedVersion = installedVer;
      // A new version is a higher package.json version at the catalog ref or a newer release
      // (remoteVersionForPlugin takes the higher). Publishing still needs a bundle for that
      // version, never an older one.
      const pkgVer = await remoteVersionForPlugin(row.catalog);
      const bundleVer = cleanPluginVersion((bundle && bundle.version) || "");
      const targetVer = higherPluginVersion(pkgVer, bundleVer);
      const bundleReady = !!bundle && (!targetVer || compareCloudtakVersions(bundleVer, targetVer) >= 0);
      next.remoteVersion = targetVer;
      const newer = !!(installedVer && targetVer && compareCloudtakVersions(targetVer, installedVer) > 0);
      // Offer the update only once a bundle for the new version exists, so it never starts and then fails.
      next.updateAvailable = !!(
        (bundle && serverPlugins && want && !onServer) || // removed from CloudTAK outside TAK Portal: republish
        (newer && bundleReady)
      );
      // Still recorded as an SSH install: the update moves it to the API and cleans up the old files.
      // Same for an old server route file left on the host (the update removes it).
      if ((rec.installMethod !== "api" || staleHostRoutes(row.catalog).length) && bundle) {
        next.updateAvailable = true;
        next.migratesToApi = true;
      }
      next.bundlePending = newer && !bundleReady ? "v" + targetVer + " is in the repo; waiting for its phone bundle (release)" : "";
      next.minCloudtak = await remoteMinCloudtakForPlugin(row.catalog);
      next.updateBlocked = updateBlockedMessage(serverVer, next.minCloudtak);
      if (next.updateBlocked) next.updateAvailable = false;
      next.architecture = "mobile";
      next.phone = phoneStatus({ plugin: row.catalog, rec, serverVer, bundle, apiOn });
      const bubble = pluginVersionBubble(next);
      next.versionLabel = bubble.label;
      next.versionTitle = bubble.title;
      out.push(next);
      continue;
    }
    if (row.installed && row.catalog) {
      const remoteSha = await remoteShaForPlugin(row.catalog);
      // Host scan can be missing after a failed clone that left an installed.json row (#70).
      const localSha = installedShaFromRow(row, installed.plugins);
      next.remoteSha = remoteSha || "";
      next.installedSha = localSha;
      next.updateAvailable = !!(remoteSha && localSha && remoteSha !== localSha) || !!(remoteSha && !localSha && row.installed);
      if (!localSha && remoteSha) next.updateAvailable = true;
      if (localSha && remoteSha && localSha.startsWith(remoteSha.slice(0, 7))) next.updateAvailable = false;
      if (localSha && remoteSha && remoteSha.startsWith(localSha.slice(0, 7))) next.updateAvailable = false;
      // The new commit was copied but its CloudTAK rebuild never finished (restart, cancel or
      // failed rebuild): the running image still has the previous code, so offer Update (#286).
      const pendingRec = installed.plugins && installed.plugins[row.id];
      if (pendingRec && pendingRec.rebuildPending) {
        next.updateAvailable = true;
        next.rebuildPending = true;
        next.installedSha = String(pendingRec.prevSha || "");
      }
    } else {
      next.updateAvailable = false;
    }
    if (row.catalog) {
      next.remoteVersion = await remoteVersionForPlugin(row.catalog);
      next.minCloudtak = await remoteMinCloudtakForPlugin(row.catalog);
      next.updateBlocked = updateBlockedMessage(serverVer, next.minCloudtak);
      if (next.updateBlocked) next.updateAvailable = false;
      const rec = installed.plugins && installed.plugins[row.id];
      // The release lookup only reads GitHub, so the architecture label works without an API token.
      const bundleLookupOk = !serverVer || cloudtakApi.supportsBundles(serverVer);
      const bundle = bundleLookupOk ? await cloudtakBundle.findReleaseBundle(row.catalog) : null;
      next.architecture = pluginArchitecture({ rec, bundle });
      next.phone = phoneStatus({ plugin: row.catalog, rec, serverVer, bundle, apiOn });
      // Installed over SSH but a phone-capable release now exists: offer the update that
      // moves it to the API and cleans up the old files.
      if (
        row.installed && !next.updateBlocked && bundle &&
        cloudtakBundle.installPath(row.catalog) === "api" && !(rec && rec.installMethod === "api")
      ) {
        next.updateAvailable = true;
        next.migratesToApi = true;
      }
      // Hybrid: a newer UI bundle is an update even when the commit SHA check missed it.
      if (
        row.installed && !next.updateBlocked && bundle && rec && rec.bundleVersion &&
        compareCloudtakVersions(cleanPluginVersion(bundle.version), cleanPluginVersion(rec.bundleVersion)) > 0
      ) {
        next.updateAvailable = true;
      }
    }
    next.installedVersion = next.rebuildPending ? "" : cleanPluginVersion(row.installedVersion);
    // Host scan can omit package.json version; resolve from the installed commit so
    // the Installed pill still shows "Installed vX" when an update is available.
    if (row.installed && !next.installedVersion && next.installedSha && row.catalog) {
      next.installedVersion = await remoteVersionForPlugin(row.catalog, Date.now(), next.installedSha);
    }
    // Installed at the catalog ref's current commit: it already contains the latest release, even
    // when the plugin's package.json was never bumped (e.g. package.json 0.1.0, release v0.6.2).
    if (
      row.installed && !next.updateAvailable && next.remoteSha && next.installedSha &&
      (next.remoteSha.startsWith(next.installedSha.slice(0, 7)) || next.installedSha.startsWith(next.remoteSha.slice(0, 7)))
    ) {
      next.installedVersion = higherPluginVersion(next.installedVersion, next.remoteVersion);
    }
    const bubble = pluginVersionBubble(next);
    next.versionLabel = bubble.label;
    next.versionTitle = bubble.title;
    out.push(next);
  }
  return out;
}

function pluginErrorMessage(installedRec, id, dest) {
  const plugins = (installedRec && installedRec.plugins) || {};
  const byId = id ? plugins[id] : null;
  if (byId && byId.lastError) return String(byId.lastError);
  const destKey = String(dest || "").toLowerCase();
  if (!destKey) return "";
  for (const row of Object.values(plugins)) {
    if (row && String(row.dest || "").toLowerCase() === destKey && row.lastError) {
      return String(row.lastError);
    }
  }
  return "";
}

function setInstalledError(id, dest, message) {
  const key = String(id || dest || "").trim();
  if (!key) return;
  const rec = store.readInstalled();
  const prev = rec.plugins[key] && typeof rec.plugins[key] === "object" ? rec.plugins[key] : {};
  rec.plugins[key] = {
    ...prev,
    dest: dest || prev.dest || "",
    lastError: String(message || "Install failed."),
    lastErrorAt: new Date().toISOString(),
  };
  store.writeInstalled(rec);
}

function clearInstalledError(id) {
  const key = String(id || "").trim();
  if (!key) return;
  const rec = store.readInstalled();
  if (!rec.plugins[key] || !rec.plugins[key].lastError) return;
  const next = { ...rec.plugins[key] };
  delete next.lastError;
  delete next.lastErrorAt;
  rec.plugins[key] = next;
  store.writeInstalled(rec);
}

/** The CloudTAK rebuild for this plugin's install finished: drop the "rebuild pending" marker (#286). */
function clearRebuildPending(id) {
  const key = String(id || "").trim();
  if (!key) return;
  const rec = store.readInstalled();
  const row = rec.plugins[key];
  if (!row || typeof row !== "object" || !row.rebuildPending) return;
  const next = { ...row };
  delete next.rebuildPending;
  delete next.prevSha;
  rec.plugins[key] = next;
  store.writeInstalled(rec);
}

function jobPluginIds(job) {
  const extraIds = job && job.extra && Array.isArray(job.extra.pluginIds) ? job.extra.pluginIds : null;
  if (extraIds && extraIds.length) {
    return extraIds.map((id) => String(id || "").trim()).filter(Boolean);
  }
  return job && job.pluginId ? [String(job.pluginId)] : [];
}

function markJobInstallError(job, message) {
  if (!job || job.kind === "uninstall") return;
  const ids = jobPluginIds(job);
  if (!ids.length) {
    const dest = job.extra && job.extra.dest;
    if (dest) setInstalledError(dest, dest, message);
    return;
  }
  for (const id of ids) {
    const plugin = pluginById(id);
    const dest = (job.extra && job.extra.dest) || (plugin && plugin.web && plugin.web.dest) || "";
    setInstalledError(id, dest, message);
  }
}

function clearJobInstallError(job) {
  for (const id of jobPluginIds(job)) clearInstalledError(id);
}

function buildUiPlugins(options = {}) {
  const catalog = loadCatalog();
  const scan = store.readScanCache();
  const installedRec = store.readInstalled();
  const scanPlugins = ((scan && Array.isArray(scan.plugins) ? scan.plugins : []) || []).filter(
    (s) => s && !isHostPluginNoise(s.dest)
  );
  const now = Date.now();

  const scanHitForCatalog = (p) => {
    const byIdHit = scanPlugins.find((s) => s.catalogId === p.id);
    if (byIdHit) return byIdHit;
    const destKey = pluginMatchKey(p.web && p.web.dest);
    const idKey = pluginMatchKey(p.id);
    return (
      scanPlugins.find((s) => {
        if (s.catalogId && s.catalogId !== p.id) return false;
        const sk = pluginMatchKey(s.dest);
        return !!sk && (sk === destKey || sk === idKey);
      }) || null
    );
  };

  const byId = new Map();
  for (const p of catalog.plugins) {
    const scanHit = scanHitForCatalog(p);
    const rec = installedRec.plugins[p.id];
    const errorMessage = pluginErrorMessage(installedRec, p.id, p.web.dest);
    // Error-only records (failed clone before anything landed) must not count as installed (#70).
    const installed = !!(scanHit || isMarketplaceInstalledRecord(rec));
    // Hidden catalog entries stay in loadCatalog/detect/install paths, but are
    // omitted from the marketplace UI unless already present on the host.
    if (p.hidden && !installed) continue;
    const extra = caddyMod.extraConfigStatus(p.additionalActions, scan && scan.caddy);
    byId.set(p.id, {
      id: p.id,
      name: p.name,
      description: p.description,
      maintainer: p.maintainer,
      repo: p.repo,
      ref: p.ref,
      notes: p.notes,
      additionalActions: Array.isArray(p.additionalActions) ? p.additionalActions : [],
      caddyOnHost: extra.caddyOnHost,
      hasCaddyActions: extra.hasCaddyActions,
      caddyPending: extra.caddyPending,
      extraConfigComplete: extra.complete,
      added: p.added,
      hidden: !!p.hidden,
      isNew: installed ? false : isNewPlugin(p, now),
      installed,
      error: !!errorMessage,
      errorMessage,
      origin: scanHit ? scanHit.origin : isMarketplaceInstalledRecord(rec) ? "marketplace" : "",
      layout: {
        web: true,
        routes: !!p.routes,
        sidecar: !!(p.composeFile || p.composeService || (Array.isArray(p.sidecars) && p.sidecars.length)),
      },
      dest: p.web.dest,
      catalog: p,
      scan: scanHit || null,
      unknown: false,
    });
  }
  const destListed = (dest) =>
    [...byId.values()].some((row) => String(row.dest || "").toLowerCase() === String(dest || "").toLowerCase());
  // A plugin the Marketplace installed (or the scan matched to a catalog id) whose entry has since
  // been removed from the catalog: no Install, "no longer supported", and an Uninstall that stays
  // until every file is gone (the installed.json row is cleared by uninstall; the scan shows disk).
  const catalogIds = new Set(catalog.plugins.map((p) => p.id));
  const removedName = (id) => {
    const rec = installedRec.plugins && installedRec.plugins[id];
    return String((rec && rec.name) || "").trim();
  };
  const hostOnlyPlugin = ({ id, dest, repo, scan, removed = false }) => {
    const errorMessage = pluginErrorMessage(installedRec, id, dest);
    return {
      id,
      name: (removed && removedName(id)) || dest,
      removed,
      description: removed
        ? "No longer supported in the CloudTAK Plugin Marketplace. Uninstall it to remove its files from CloudTAK."
        : "Installed on this CloudTAK host. Not in the marketplace catalog.",
      maintainer: "",
      repo: repo || "",
      ref: "",
      notes: "",
      additionalActions: [],
      added: "",
      isNew: false,
      installed: true,
      error: !!errorMessage,
      errorMessage,
      origin: "unknown",
      layout: { web: true, routes: false, sidecar: false },
      dest,
      catalog: null,
      scan: scan || null,
      unknown: true,
    };
  };
  for (const s of scanPlugins) {
    if (s.catalogId && byId.has(s.catalogId)) continue;
    if (!s.dest || destListed(s.dest)) continue;
    const matched = matchCatalogPlugin(
      { dest: s.dest, gitRemote: s.gitRemote || "", detectHits: [] },
      catalog.plugins
    );
    if (matched && byId.has(matched.id)) {
      const row = byId.get(matched.id);
      if (!row.scan) {
        byId.set(matched.id, {
          ...row,
          installed: true,
          isNew: false,
          origin: s.origin || row.origin || "host",
          scan: { ...s, catalogId: matched.id },
        });
      }
      continue;
    }
    const id = s.catalogId || `unknown:${s.dest}`;
    const removed = !!s.catalogId && !catalogIds.has(s.catalogId);
    byId.set(id, hostOnlyPlugin({ id, dest: s.dest, repo: s.gitRemote || "", scan: s, removed }));
  }
  for (const [id, rec] of Object.entries(installedRec.plugins || {})) {
    if (byId.has(id)) continue;
    if (!isMarketplaceInstalledRecord(rec)) continue;
    const dest = String((rec && rec.dest) || "").trim();
    if (!dest || !safeDestName(dest) || destListed(dest)) continue;
    // Recorded by the Marketplace but gone from the catalog (API-only plugins have no files on disk,
    // so this row is what keeps their card until Uninstall deletes the bundle from CloudTAK).
    byId.set(id, hostOnlyPlugin({ id, dest, repo: (rec && rec.repo) || "", scan: null, removed: !catalogIds.has(id) }));
  }

  const shaCache = store.readShaCache();
  const shaById = shaCache && shaCache.byId && typeof shaCache.byId === "object" ? shaCache.byId : {};
  const plugins = [...byId.values()]
    .map((row) => {
      const sha = shaById[row.id];
      // A cached version only describes the commit it was resolved for. After a
      // reinstall/update the installed sha changes, so a stale cached version
      // (e.g. 0.1.4-ccso) must not stick (#177); enrichUpdateShas re-resolves it.
      const currentSha = installedShaFromRow(row, installedRec.plugins);
      // Older caches carried a stale version forward under the new sha, so only trust
      // entries that record the commit the version itself was resolved for.
      const cachedVersionFresh = !!(sha && sha.installedVersionSha && currentSha && sha.installedVersionSha === currentSha);
      const installedVersion =
        cleanPluginVersion(row.scan && row.scan.version) ||
        (cachedVersionFresh ? cleanPluginVersion(sha.installedVersion) : "");
      const base = sha
        ? {
            ...row,
            updateAvailable: !!sha.updateAvailable,
            remoteSha: sha.remoteSha || "",
            installedSha: sha.installedSha || "",
            remoteVersion: cleanPluginVersion(sha.remoteVersion),
            minCloudtak: sha.minCloudtak || "",
            updateBlocked: sha.updateBlocked || "",
            phone: sha.phone || null,
            architecture: sha.architecture || "legacy",
            migratesToApi: !!sha.migratesToApi,
          }
        : { ...row, updateAvailable: false, remoteSha: "", installedSha: "", remoteVersion: "", minCloudtak: "", updateBlocked: "" };
      base.installedVersion = installedVersion;
      const bubble = pluginVersionBubble(base);
      return { ...base, versionLabel: bubble.label, versionTitle: bubble.title };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    plugins,
    catalogFetchedAt: catalog.fetchedAt || null,
    scannedAt: scan && scan.scannedAt ? scan.scannedAt : null,
    scanOk: !!(scan && scan.ok),
    scanStale: !!(scan && scan.stale) || (scan && scan.scannedAt && now - Date.parse(scan.scannedAt) > SCAN_INTERVAL_MS * 2),
    scanError: scan && !scan.ok ? String(scan.message || "") : "",
    scanPath: scan && scan.path,
    shaUpdatedAt: shaCache && shaCache.updatedAt ? shaCache.updatedAt : null,
    skipRemoteSha: !!options.skipRemoteSha,
  };
}

async function refreshShaCache() {
  const base = buildUiPlugins();
  const enriched = await enrichUpdateShas(base.plugins);
  const byId = {};
  for (const row of enriched) {
    byId[row.id] = {
      remoteSha: row.remoteSha || "",
      installedSha: row.installedSha || "",
      updateAvailable: !!row.updateAvailable,
      remoteVersion: row.remoteVersion || "",
      minCloudtak: row.minCloudtak || "",
      updateBlocked: row.updateBlocked || "",
      phone: row.phone || null,
      architecture: row.architecture || "legacy",
      migratesToApi: !!row.migratesToApi,
      installedVersion: row.installedVersion || "",
      installedVersionSha: row.installedVersion && row.installedSha ? row.installedSha : "",
    };
  }
  store.writeShaCache({ updatedAt: new Date().toISOString(), byId });
  return byId;
}

async function getSnapshot() {
  const base = buildUiPlugins();
  let plugins = base.plugins;
  try {
    plugins = await enrichUpdateShas(base.plugins);
  } catch (err) {
    console.warn("[cloudtak-marketplace] sha enrich:", err?.message || err);
  }
  return { ...base, plugins };
}

function refreshUiSnapshot() {
  if (!isEnabled()) {
    _uiSnapshot = null;
    _uiSnapshotAt = 0;
    return null;
  }
  _uiSnapshot = buildUiPlugins({ skipRemoteSha: true });
  _uiSnapshotAt = Date.now();
  _uiSnapshotKey = uiStateKey();
  return _uiSnapshot;
}

const UI_SNAPSHOT_MS = 20 * 1000;

/**
 * What the UI snapshot is built from. Jobs run in the worker process, so the web process's
 * cached snapshot is rebuilt as soon as the worker writes a new scan, update cache or
 * installed record, instead of up to UI_SNAPSHOT_MS later.
 */
function uiStateKey() {
  try {
    const sha = store.readShaCache();
    const scan = store.readScanCache();
    return [
      (sha && sha.updatedAt) || "",
      (scan && scan.scannedAt) || "",
      JSON.stringify(store.readInstalled().plugins || {}),
    ].join("|");
  } catch (_) {
    return "";
  }
}

function uiSnapshot() {
  if (!isEnabled()) return buildUiPlugins({ skipRemoteSha: true });
  if (_uiSnapshot && Date.now() - _uiSnapshotAt < UI_SNAPSHOT_MS && uiStateKey() === _uiSnapshotKey) return _uiSnapshot;
  return refreshUiSnapshot();
}

function jobKey(job) {
  return String((job && job.pluginId) || (job && job.extra && job.extra.dest) || "").trim();
}

function makeJob({ kind, pluginId, createdBy, extra, status }) {
  return {
    id: crypto.randomUUID(),
    kind: String(kind || "").trim(),
    pluginId: pluginId || null,
    status: status || "queued",
    createdBy: createdBy || null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    log: [],
    error: null,
    extra: extra || null,
  };
}

function enqueueJob({ kind, pluginId, createdBy, extra, status }) {
  const blocked = assertMarketplaceInstallAllowed(kind, pluginId);
  if (blocked) {
    const err = new Error(blocked.error);
    err.code = "MARKETPLACE_PLUGIN_HIDDEN";
    throw err;
  }
  const job = makeJob({ kind, pluginId, createdBy, extra, status: status || "queued" });
  store.withJobs((jobs) => [job, ...jobs].slice(0, store.MAX_JOBS));
  return job;
}

function stageJob({ kind, pluginId, createdBy, extra, toggle }) {
  const blocked = assertMarketplaceInstallAllowed(kind, pluginId);
  if (blocked) return blocked;
  const incoming = makeJob({ kind, pluginId, createdBy, extra, status: "staged" });
  const key = jobKey(incoming);
  let removed = null;
  let replaced = null;
  let job = incoming;
  store.withJobs((jobs) => {
    const same = jobs.find((j) => j.status === "staged" && j.kind === kind && jobKey(j) === key);
    if (same) {
      if (toggle === false) {
        job = same;
        return jobs;
      }
      removed = same;
      return jobs.filter((j) => j.id !== same.id);
    }
    const rest = jobs.filter((j) => {
      if (j.status !== "staged") return true;
      if (jobKey(j) !== key) return true;
      replaced = j;
      return false;
    });
    return [job, ...rest].slice(0, store.MAX_JOBS);
  });
  if (removed) return { ok: true, job: null, removed: true, previous: removed };
  return { ok: true, job, removed: false, replaced: replaced || undefined };
}

function unstageJob(jobId) {
  const id = String(jobId || "").trim();
  let removed = null;
  store.withJobs((jobs) => {
    const hit = jobs.find((j) => j.id === id && j.status === "staged");
    if (!hit) return jobs;
    removed = hit;
    return jobs.filter((j) => j.id !== id);
  });
  return { ok: !!removed, job: removed };
}

function deployStaged() {
  let count = 0;
  const batchId = crypto.randomUUID();
  const queuedAt = new Date().toISOString();
  store.withJobs((jobs) =>
    jobs.map((j) => {
      if (j.status !== "staged") return j;
      count += 1;
      return { ...j, status: "queued", batchId, queuedAt, log: [] };
    })
  );
  return { ok: true, count, batchId: count ? batchId : null };
}

/** A queued job the worker has not picked up after this long has not started (#293). */
const QUEUE_START_TIMEOUT_MS = 5 * 60 * 1000;

function unstartedJobMessage(workerOk) {
  return workerOk === false
    ? "Never started: the TAK Portal worker is not running. Nothing was changed. Restart TAK Portal, then Deploy again."
    : "Never started: the TAK Portal worker is still busy with an earlier Marketplace job. Nothing was changed. Restart TAK Portal, then Deploy again.";
}

/**
 * Fail queued jobs the worker never picked up (no `claimedAt`) within QUEUE_START_TIMEOUT_MS,
 * so the page shows why instead of "Queued" forever (#293). Jobs waiting their turn inside a
 * batch the worker already claimed are not touched. Runs in the web process (status poll),
 * which still works when the worker is down. Returns the number of jobs failed.
 */
function failUnstartedJobs({ workerOk, now } = {}) {
  const at = Number.isFinite(now) ? now : Date.now();
  const stale = (j) => {
    if (!j || j.status !== "queued" || j.claimedAt) return false;
    const since = Date.parse(j.queuedAt || j.createdAt || "");
    return Number.isFinite(since) && at - since > QUEUE_START_TIMEOUT_MS;
  };
  if (!store.readJobs().jobs.some(stale)) return 0;
  const message = unstartedJobMessage(workerOk);
  const finishedAt = new Date(at).toISOString();
  const failed = [];
  store.withJobs((jobs) =>
    jobs.map((j) => {
      if (!stale(j)) return j;
      failed.push(j);
      const log = Array.isArray(j.log) ? j.log.slice() : [];
      log.push(message);
      return { ...j, status: "failed", finishedAt, error: message, log };
    })
  );
  for (const j of failed) {
    console.warn(
      `[cloudtak-marketplace] job ${j.id} (${j.kind} ${j.pluginId || (j.extra && j.extra.dest) || ""}) never started: ${
        workerOk === false ? "worker not running" : "worker busy with an earlier job"
      }`
    );
  }
  return failed.length;
}

function enqueueJobOnce(kind, createdBy) {
  const existing = store
    .readJobs()
    .jobs.find((j) => j.kind === kind && (j.status === "queued" || j.status === "running"));
  if (existing) return existing;
  return enqueueJob({ kind, createdBy });
}

async function onEnabled(opts = {}) {
  const createdBy = opts.createdBy || "settings";
  rememberSeenCatalog();
  enqueueJobOnce("refresh-catalog", createdBy);
  try {
    await detectAndPersist({ overwritePath: false });
  } catch (err) {
    console.warn("[cloudtak-marketplace] detect on enable:", err?.message || err);
  }
  enqueueJobOnce("scan", createdBy);
  refreshUiSnapshot();
  return { ok: true };
}

const MAX_JOB_LOG_LINES = 5000;

function isNoisyBuildLine(s) {
  const t = String(s || "")
    .replace(/^\s*(=>\s*)+/, "")
    .replace(/^#\s*/, "")
    .trim();
  if (!t) return true;
  // Keep lint paths (/home/etl/...), problem summaries, and stage DONE — those are how
  // operators follow a live CloudTAK rebuild. Only drop high-volume asset/type spam.
  if (/^dist\/(?:assets\/|\.vite\/)/.test(t) || /\/dist\/(?:assets\/|\.vite\/)/.test(t)) return true;
  if (/\bkB\b/.test(t) && /gzip:/i.test(t)) return true;
  if (/Unexpected any\. Specify a different type/.test(t)) return true;
  if (/^\d+:\d+\s+warning\b/.test(t)) return true;
  return false;
}

function formatRemoteLogLine(line) {
  let s = String(line || "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007]*\u0007/g, "")
    .replace(/\s+$/, "");
  if (!s) return "";
  if (/^(UNINSTALL_OK|REBUILD_OK|INSTALL_OK)$/.test(s) || s.startsWith("INSTALL_SHA ")) return "";
  if (/^--progress is a global compose flag/.test(s)) return "";
  if (/^\$\s*bash\s+-lc/.test(s)) return "";

  let m = s.match(/^#\d+\s+(\[[^\]]+\])\s+(.*)$/);
  if (m) {
    if (/^(DONE|CACHED)\b/.test(m[2])) return ` => ${m[1]} ${m[2]}`;
    return ` => ${m[1]} ${m[2]}`;
  }
  // Keep bare stage completion markers so the live log advances during long RUN steps.
  m = s.match(/^#(\d+)\s+(DONE\s+.*)$/);
  if (m) return ` => #${m[1]} ${m[2]}`;
  if (/^#\d+\s+CACHED$/.test(s)) return s.replace(/^#(\d+)\s+CACHED$/, " => #$1 CACHED");
  m = s.match(/^#\d+\s+\d+(?:\.\d+)?\s+(.*)$/);
  if (m) s = m[1] ? ` => => # ${m[1]}` : "";
  else {
    m = s.match(/^#\d+\s+(.*)$/);
    if (m) s = m[1] ? ` => => # ${m[1]}` : "";
  }
  if (!s) return "";
  m = s.match(/^Image\s+(.+)\s+Building$/);
  if (m) return `[+] Building ${m[1]}`;
  if (isNoisyBuildLine(s)) return "";
  return s;
}

/**
 * Plugin install.sh support line. Keep the bash preflight in installRemoteScript
 * matched to these two shapes (Replay: "v13.109.3 through v13.122.8" and the
 * "supports CloudTAK vX - vY" error). Empty when the plugin states no range.
 */
function parsePluginCloudtakRange(text) {
  const s = String(text || "");
  const patterns = [
    /supported CloudTAK:\s*v?(\d+(?:\.\d+)*)\s+through\s+v?(\d+(?:\.\d+)*)/i,
    /supports CloudTAK\s+v?(\d+(?:\.\d+)*)\s*-\s*v?(\d+(?:\.\d+)*)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return { min: m[1], max: m[2] };
  }
  const min = parsePluginMinCloudtak(s);
  return min ? { min, max: null } : null;
}

/** Minimum-only declaration (no upper limit): README line or MIN_CLOUDTAK= in install.sh. */
function parsePluginMinCloudtak(text) {
  const s = String(text || "");
  const patterns = [
    /Minimum CloudTAK:?\**:?\s*v?(\d+(?:\.\d+)*)/i,
    /^\s*(?:export\s+)?MIN_CLOUDTAK\s*=\s*["']?v?(\d+(?:\.\d+)*)/im,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return m[1];
  }
  return "";
}

function compareCloudtakVersions(a, b) {
  const parts = (v) =>
    String(v || "")
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((p) => {
        const n = parseInt(String(p).replace(/[^0-9].*$/, ""), 10);
        return Number.isFinite(n) ? n : 0;
      });
  const aa = parts(a);
  const bb = parts(b);
  const n = Math.max(aa.length, bb.length);
  for (let i = 0; i < n; i += 1) {
    const da = aa[i] || 0;
    const db = bb[i] || 0;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return 0;
}

/** "above" | "below" when version is outside range; "" when in range or unknown. */
function cloudtakRangeMismatch(version, range) {
  if (!version || !range || !range.min) return "";
  if (compareCloudtakVersions(version, range.min) < 0) return "below";
  if (range.max && compareCloudtakVersions(version, range.max) > 0) return "above";
  return "";
}

const DOCKER_HUB_RATE_LIMIT_MESSAGE =
  "Docker Hub is limiting pulls from this address, try again later.";
const DOCKER_PULL_RETRY_BEGIN = "# BEGIN docker_pull_retry";
const DOCKER_PULL_RETRY_END = "# END docker_pull_retry";

function dockerPullRetryBash() {
  const src = fs.readFileSync(path.join(__dirname, "..", "host-helpers", "marketplace-helper"), "utf8");
  const start = src.indexOf(DOCKER_PULL_RETRY_BEGIN);
  const end = src.indexOf(DOCKER_PULL_RETRY_END);
  if (start < 0 || end <= start) {
    throw new Error("marketplace-helper is missing the docker pull retry block");
  }
  return src.slice(start, end + DOCKER_PULL_RETRY_END.length);
}

function lineMentionsNpmRegistry(text) {
  // npm registry noise during an image build is not a Docker Hub pull failure.
  return /registry\.npmjs\.org|npmjs\.org/i.test(String(text || ""));
}

function lineIsDockerHubRateLimit(text) {
  const s = String(text || "");
  if (lineMentionsNpmRegistry(s)) return false;
  if (/toomanyrequests|too many requests|pull rate limit|rate limit exceeded|429 Too Many Requests/i.test(s)) {
    return true;
  }
  return /:\s*429(?:[^0-9]|$)/.test(s) && /docker|registry|manifest|blob|pull/i.test(s);
}

function lineIsTransientDockerPull(text) {
  const s = String(text || "");
  if (lineMentionsNpmRegistry(s)) return false;
  if (lineIsDockerHubRateLimit(s)) return false;
  const pullish =
    /docker|registry|failed to copy|failed to fetch|error pulling|blob|manifest|received unexpected HTTP status/i.test(
      s
    );
  if (!pullish) return false;
  return /unexpected EOF|(?:^|[^A-Za-z0-9])EOF(?:[^A-Za-z0-9]|$)|connection reset by peer|broken pipe|i\/o timeout|TLS handshake timeout|Client\.Timeout exceeded|use of closed network connection|short read|http2: server sent GOAWAY|:\s*5\d\d(?:[^0-9]|$)|status(?: code)?:\s*5\d\d(?:[^0-9]|$)|(?:^|[^0-9])5\d\d (?:Bad Gateway|Service Unavailable|Internal Server Error|Gateway Timeout)/i.test(
    s
  );
}

/** "rate-limit" | "transient" | "other". Looks at each line and the line before it. */
function classifyDockerPullFailure(message) {
  const lines = String(message || "")
    .split(/\r?\n/)
    .map((s) => s.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  let transient = false;
  for (let i = 0; i < lines.length; i += 1) {
    const window = `${i > 0 ? lines[i - 1] : ""} ${lines[i]}`;
    if (lineIsDockerHubRateLimit(lines[i]) || lineIsDockerHubRateLimit(window)) return "rate-limit";
    if (lineIsTransientDockerPull(lines[i]) || lineIsTransientDockerPull(window)) transient = true;
  }
  return transient ? "transient" : "other";
}

/** Full pull-error lines for the job log. Not clipped. */
function pullFailureLogLines(message) {
  const lines = String(message || "")
    .split(/\r?\n/)
    .map((s) => s.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const prev = i > 0 ? lines[i - 1] : "";
    const window = `${prev} ${lines[i]}`;
    const kind = classifyDockerPullFailure(window);
    if (kind === "other") continue;
    if (prev && !out.includes(prev)) out.push(prev);
    if (!out.includes(lines[i])) out.push(lines[i]);
  }
  return out.slice(-12);
}

/**
 * Map an API lint path (e.g. api/stateless/lib/retention/replay.ts) to a marketplace
 * plugin id when the failure clearly belongs to one installed plugin (#146).
 */
function pluginIdFromApiLintPath(filePath) {
  const rel = String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^.*\bapi\//, "")
    .replace(/^\.\//, "");
  if (!rel) return "";
  const base = path.basename(rel, ".ts").toLowerCase();
  if (/^plugin-/.test(base)) return base.slice(7);
  if (base === "replay" || /^replay/.test(base) || /\/replay/.test(rel)) return "replay";
  if (/^[a-z0-9._-]+$/.test(base) && !/^(index|server|app|routes|lib)$/.test(base)) {
    return base.replace(/-sync$/, "");
  }
  return "";
}

/** Prefer naming the plugin that owns the lint/build failure over a generic rebuild error. */
function attributeRebuildFailure(message) {
  const raw = String(message || "");
  const fileHits = [];
  const re =
    /(?:^|[\s"'`(])((?:\/?(?:home|root|opt|var|tmp)\/[^\s:'"`)]+\/)?api\/(?:stateless|stateful|common|test)\/[A-Za-z0-9._\/-]+\.ts)(?::\d+)?/g;
  let m;
  while ((m = re.exec(raw))) {
    const rel = m[1].replace(/^.*\b(api\/(?:stateless|stateful|common|test)\/)/, "$1");
    if (!fileHits.includes(rel)) fileHits.push(rel);
  }
  for (const file of fileHits) {
    const id = pluginIdFromApiLintPath(file);
    if (!id) continue;
    return {
      pluginId: id,
      file,
      summary: `Rebuild blocked by installed plugin "${id}" (API lint failed in ${file}). Uninstall ${id} or install a release that supports this CloudTAK, then retry.`,
    };
  }
  // Align WARNING lines only — do not steal install.sh "This plugin supports CloudTAK" refusals.
  const named = raw.match(
    /WARNING:\s+([a-z0-9][a-z0-9._-]*) supports CloudTAK v[\d.]+ - v[\d.]+; this checkout is v/i
  );
  if (named) {
    return {
      pluginId: named[1],
      file: "",
      summary: `Rebuild blocked by installed plugin "${named[1]}" (CloudTAK version outside its supported range). Uninstall ${named[1]} or install a compatible release, then retry.`,
    };
  }
  return null;
}

function summarizeCommandError(message) {
  const raw = String(message || "");
  const pullKind = classifyDockerPullFailure(raw);
  if (pullKind === "rate-limit") return DOCKER_HUB_RATE_LIMIT_MESSAGE;
  if (pullKind === "transient") {
    const full = pullFailureLogLines(raw);
    if (full.length) {
      const last = full[full.length - 1];
      if (classifyDockerPullFailure(last) !== "other") return last;
      return full.slice(-2).join(" ");
    }
  }
  const lines = raw
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return "SSH command failed";
  const clip = (s) => (s.length > 220 ? s.slice(0, 217) + "..." : s);
  const joined = lines.join("\n");
  const compatLine = [...lines].reverse().find((line) =>
    /patch does not apply|supports CloudTAK|outside the plugin's supported range|required plugin patch does not apply|this checkout is v/i.test(
      line
    )
  );
  if (
    compatLine &&
    (/cannot write|ask your admin to enable marketplace installs|Direct write failed/i.test(joined) ||
      /supports CloudTAK|this checkout is v|required plugin patch does not apply|outside the plugin's supported range/i.test(
        compatLine
      ))
  ) {
    // Prefer the install refusal text; only attribute when the failure is an API lint path.
    if (!/api\/(?:stateless|stateful|common|test)\//i.test(joined)) {
      return clip(compatLine.replace(/^ERROR:\s*/i, ""));
    }
  }
  const attributed = attributeRebuildFailure(raw);
  if (attributed && attributed.summary) {
    return attributed.summary.length > 220 ? attributed.summary.slice(0, 217) + "..." : attributed.summary;
  }
  if (
    compatLine &&
    (/cannot write|ask your admin to enable marketplace installs|Direct write failed/i.test(joined) ||
      /supports CloudTAK|this checkout is v|required plugin patch does not apply|outside the plugin's supported range/i.test(
        compatLine
      ))
  ) {
    return clip(compatLine.replace(/^ERROR:\s*/i, ""));
  }
  if (/plugin repository not found/i.test(joined)) {
    const hit = lines.find((line) => /plugin repository not found/i.test(line));
    if (hit) return clip(hit.replace(/^ERROR:\s*/i, ""));
  }
  if (/could not read Username for ['"]?https:\/\/github\.com/i.test(joined) || /Repository not found/i.test(joined)) {
    return "plugin repository not found or not accessible";
  }
  const interesting = /failed to solve|invalid compose|ERROR:|exit code|✖\s+\d+\s+problems|EACCES|permission denied|Could not|not found|Refusing /i;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].replace(/^#\d+\s+/, "").replace(/^(?:=>\s*)+/, "");
    if (line.length > 400) continue;
    if (/^Dockerfile:\d+$/.test(line) || /^-{3,}$/.test(line)) continue;
    if (interesting.test(line)) return clip(line);
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line.length > 240) continue;
    if (/^#\d+\b/.test(line) || /^(?:=>\s*)+/.test(line) || /^Dockerfile:/.test(line) || /^-{3,}$/.test(line)) continue;
    return clip(line);
  }
  return clip(lines[lines.length - 1]);
}

function recordCommandFailure(job, logPrefix, err) {
  const raw = err && err.message ? String(err.message) : String(err || "");
  const summary = summarizeCommandError(raw);
  for (const line of pullFailureLogLines(raw)) {
    if (line === summary) continue;
    appendJobLog(job.id, line);
  }
  updateJob(job.id, {
    status: "failed",
    finishedAt: new Date().toISOString(),
    error: summary,
  });
  appendJobLog(job.id, `${logPrefix}${summary}`);
  markJobInstallError(job, summary);
}

function appendJobLog(jobId, line) {
  const text = formatRemoteLogLine(line);
  if (!text) return;
  store.withJobs((jobs) =>
    jobs.map((j) => {
      if (j.id !== jobId) return j;
      const log = Array.isArray(j.log) ? j.log.slice() : [];
      log.push(text);
      if (log.length > MAX_JOB_LOG_LINES) log.splice(0, log.length - MAX_JOB_LOG_LINES);
      return { ...j, log };
    })
  );
}

function updateJob(jobId, patch) {
  store.withJobs((jobs) =>
    jobs.map((j) => {
      if (j.id !== jobId) return j;
      if (j.status === "cancelled") return j;
      return { ...j, ...patch };
    })
  );
}

function listJobs() {
  return store.readJobs().jobs;
}

function isBusyJob(job) {
  const status = String((job && job.status) || "");
  return status === "queued" || status === "running";
}

function isChangeKind(kind) {
  return ["install", "update", "uninstall", "update-all", "cleanup"].includes(String(kind || ""));
}

function newestJobStamp(job) {
  return String((job && (job.startedAt || job.finishedAt || job.createdAt)) || "");
}

/** Jobs whose log should be on screen: the deploy that is running, or the latest one that finished. */
function selectLogJobs(jobs) {
  const list = (Array.isArray(jobs) ? jobs : []).filter((j) => j && j.status !== "staged");
  const deploy = list.filter((j) => isChangeKind(j.kind));
  const live = deploy.filter((j) => isBusyJob(j));
  if (live.length) {
    const batch = live.map((j) => j.batchId).find(Boolean) || "";
    if (batch) return deploy.filter((j) => j.batchId === batch);
    return live;
  }
  const withBatch = deploy.filter((j) => j.batchId);
  if (withBatch.length) {
    const newest = withBatch.reduce((best, job) => (newestJobStamp(job) > newestJobStamp(best) ? job : best));
    return deploy.filter((j) => j.batchId === newest.batchId);
  }
  const finished = deploy.filter((j) => !isBusyJob(j));
  if (finished.length) return [finished[0]];
  return list.slice(0, 12);
}

function hasBusyChangeJobs() {
  return store.readJobs().jobs.some((j) => isBusyJob(j) && isChangeKind(j.kind));
}

function isKeptJob(job) {
  const status = String((job && job.status) || "");
  return isBusyJob(job) || status === "staged";
}

function clearIdleJobs() {
  const jobs = store.readJobs().jobs;
  if (jobs.some(isBusyJob)) return jobs;
  return store.withJobs((current) => {
    if (current.some(isBusyJob)) return current;
    return current.filter(isKeptJob);
  }).jobs;
}

function cancelCurrentJobs() {
  _cancelRequested = true;
  const interrupted = ssh.abortActiveCommand();
  const now = new Date().toISOString();
  let count = 0;
  const result = store.withJobs((jobs) =>
    jobs.map((j) => {
      if (!isBusyJob(j)) return j;
      count += 1;
      const log = Array.isArray(j.log) ? j.log.slice() : [];
      if (interrupted && j.status === "running") {
        log.push("Sending Ctrl+C to the running host command.");
      }
      if (!log.length || log[log.length - 1] !== "Cancelled.") log.push("Cancelled.");
      return {
        ...j,
        status: "cancelled",
        finishedAt: now,
        error: "Cancelled.",
        log,
      };
    })
  );
  if (!count) _cancelRequested = false;
  return { ok: true, count, jobs: result.jobs };
}

const INTERRUPTED_BY_RESTART = "Interrupted by restart.";

function bootInterruptedJobIds() {
  if (_interruptedJobIdsAtBoot) return _interruptedJobIdsAtBoot;
  try {
    _interruptedJobIdsAtBoot = new Set(
      store
        .readJobs()
        .jobs.filter((j) => {
          const status = String((j && j.status) || "");
          return status === "queued" || status === "running";
        })
        .map((j) => j.id)
        .filter(Boolean)
    );
  } catch (_) {
    _interruptedJobIdsAtBoot = new Set();
  }
  return _interruptedJobIdsAtBoot;
}

/**
 * Mark busy jobs as failed ("Interrupted by restart."). When `jobIds` is set,
 * only those ids are touched (used on startup so post-boot enqueues survive).
 */
function failInterruptedJobs(opts = {}) {
  const filterIds = opts.jobIds || null;
  if (filterIds && !filterIds.size) {
    return { ok: true, count: 0, jobs: store.readJobs().jobs };
  }
  const now = new Date().toISOString();
  let count = 0;
  const result = store.withJobs((jobs) =>
    jobs.map((j) => {
      if (!isBusyJob(j)) return j;
      if (filterIds && !filterIds.has(j.id)) return j;
      count += 1;
      const log = Array.isArray(j.log) ? j.log.slice() : [];
      if (!log.length || log[log.length - 1] !== INTERRUPTED_BY_RESTART) {
        log.push(INTERRUPTED_BY_RESTART);
      }
      return {
        ...j,
        status: "failed",
        finishedAt: now,
        error: INTERRUPTED_BY_RESTART,
        log,
      };
    })
  );
  if (count) {
    console.warn(`[cloudtak-marketplace] marked ${count} leftover job(s) as failed (interrupted by restart)`);
  }
  return { ok: true, count, jobs: result.jobs };
}

function recoverInterruptedJobsOnce() {
  if (_recoveredInterruptedJobs) return { ok: true, count: 0, skipped: true };
  _recoveredInterruptedJobs = true;
  return failInterruptedJobs({ jobIds: bootInterruptedJobIds() });
}

// Capture busy job ids as soon as this module loads so later enqueues in this
// process are not treated as leftovers from a prior restart.
bootInterruptedJobIds();

function pluginById(id) {
  return loadCatalog().plugins.find((p) => p.id === id) || null;
}

/** Block new installs/updates for catalog entries marked hidden; uninstall stays allowed. */
function assertMarketplaceInstallAllowed(kind, pluginId) {
  const k = String(kind || "").trim();
  if (k !== "install" && k !== "update") return null;
  const id = String(pluginId || "").trim();
  if (!id) return null;
  const plugin = pluginById(id);
  if (!plugin) {
    return { ok: false, error: `${id} is no longer in the CloudTAK Plugin Marketplace. It can only be uninstalled.` };
  }
  if (!plugin.hidden) return null;
  return {
    ok: false,
    error: `${plugin.name || id} is temporarily unavailable in the marketplace.`,
  };
}

function normalizeInstallScript(script) {
  const raw = String(script || "").trim();
  if (!raw) return "";
  const parts = raw.split(/\s+/);
  const cmd = parts[0];
  if (cmd && !cmd.startsWith("/") && !cmd.startsWith("./") && cmd !== "bash" && cmd !== "sh") {
    parts[0] = `./${cmd}`;
  }
  return parts.join(" ");
}

/** Entry files that stay at the CloudTAK plugin dest root (Vite glob: plugins/<name>/index.ts). */
const SAMPLE_PLUGIN_ROOT_KEEP = [
  "index.ts",
  "index.js",
  "index.tsx",
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "tsconfig.json",
  "eslint.config.js",
  "eslint.config.ts",
  "env.d.ts",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "README.md",
  "README",
];

/** Assets that belong under lib/ in the official CloudTAK sample layout. */
const SAMPLE_PLUGIN_NEST_EXT = [
  ".ts",
  ".tsx",
  ".vue",
  ".svg",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".scss",
  ".sass",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
];

function pluginEntryImportsLib(source) {
  return /['"]\.\/lib\//.test(String(source || ""));
}

function shouldNestFlatPluginFile(name) {
  const base = String(name || "");
  if (!base || SAMPLE_PLUGIN_ROOT_KEEP.includes(base)) return false;
  const lower = base.toLowerCase();
  return SAMPLE_PLUGIN_NEST_EXT.some((ext) => lower.endsWith(ext));
}

function readPluginEntrySource(destDir) {
  for (const name of ["index.ts", "index.tsx", "index.js"]) {
    const full = path.join(destDir, name);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return { name, source: fs.readFileSync(full, "utf8") };
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Official sample layout is index.ts at dest root and Vue/TS/assets in lib/.
 * Some catalog repos copy that import style but leave the files flat at repo root.
 * Nest those siblings into lib/ so vue-tsc and Vite resolve ./lib/... .
 * No-op when lib/ already exists (HelloWorld, QPD, dispatcher, etc.).
 */
function normalizeFlatSamplePluginTree(destDir) {
  const dest = String(destDir || "").trim();
  if (!dest) return { ok: false, changed: false, moved: 0 };
  let destStat = null;
  try {
    destStat = fs.statSync(dest);
  } catch (_) {
    return { ok: false, changed: false, moved: 0 };
  }
  if (!destStat.isDirectory()) return { ok: false, changed: false, moved: 0 };

  const gitDir = path.join(dest, ".git");
  try {
    if (fs.existsSync(gitDir)) fs.rmSync(gitDir, { recursive: true, force: true });
  } catch (_) {}

  const libDir = path.join(dest, "lib");
  if (fs.existsSync(libDir)) return { ok: true, changed: false, moved: 0, reason: "lib-exists" };

  const entry = readPluginEntrySource(dest);
  if (!entry || !pluginEntryImportsLib(entry.source)) {
    return { ok: true, changed: false, moved: 0 };
  }

  fs.mkdirSync(libDir, { recursive: true });
  let moved = 0;
  for (const name of fs.readdirSync(dest)) {
    if (name === "lib") continue;
    const full = path.join(dest, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch (_) {
      continue;
    }
    if (!st.isFile()) continue;
    if (!shouldNestFlatPluginFile(name)) continue;
    fs.renameSync(full, path.join(libDir, name));
    moved += 1;
  }
  return { ok: true, changed: moved > 0, moved };
}

function flatSampleLibNormalizeBash() {
  const keep = SAMPLE_PLUGIN_ROOT_KEEP.join("|");
  const glob = SAMPLE_PLUGIN_NEST_EXT.map((ext) => `*${ext}`).join("|");
  return [
    'target="$1"',
    '[ -n "$target" ] && [ -d "$target" ] || exit 0',
    'rm -rf "$target/.git" || true',
    'entry=""',
    'if [ -f "$target/index.ts" ]; then entry="$target/index.ts"',
    'elif [ -f "$target/index.tsx" ]; then entry="$target/index.tsx"',
    'elif [ -f "$target/index.js" ]; then entry="$target/index.js"',
    "fi",
    '[ -n "$entry" ] || exit 0',
    '[ -d "$target/lib" ] && exit 0',
    'if grep -q "./lib/" "$entry"; then',
    '  echo "Normalizing flat plugin into lib/ (index.ts imports ./lib/*)"',
    '  mkdir -p "$target/lib"',
    '  for f in "$target"/*; do',
    '    [ -e "$f" ] || continue',
    '    [ -f "$f" ] || continue',
    '    base=$(basename "$f")',
    '    case "$base" in',
    `      ${keep}) continue ;;`,
    "    esac",
    '    case "$base" in',
    `      ${glob})`,
    '        mv "$f" "$target/lib/"',
    "        ;;",
    "    esac",
    "  done",
    "fi",
  ].join("\n");
}

function pluginCspBash() {
  return [
    "apply_plugin_csp() {",
    '  local plugin_id="$1"',
    '  local target_ct="$2"',
    '  local api_svc="${3:-api}"',
    '  local spec_file="$4"',
    '  local remove_only="${5:-}"',
    // #146: batch installs write the overlay now; recreate api once at rebuild time.
    '  local skip_recreate="${6:-}"',
    '  [ -n "$plugin_id" ] || return 0',
    "  local d STACK CF STATE OVERRIDE dir src envn csv line had f key val",
    '  STACK=""',
    '  for d in "$target_ct" "$(dirname "$target_ct")"; do',
    '    [ -n "$d" ] && [ -d "$d" ] || continue',
    '    if [ -f "$d/docker-compose.yml" ] || [ -f "$d/docker-compose.yaml" ] || [ -f "$d/compose.yml" ] || [ -f "$d/compose.yaml" ]; then',
    '      STACK="$d"',
    "      break",
    "    fi",
    "  done",
    '  [ -n "$STACK" ] || return 0',
    '  CF=""',
    "  for f in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do",
    '    if [ -f "$STACK/$f" ]; then CF="$f"; break; fi',
    "  done",
    '  [ -n "$CF" ] || return 0',
    '  mkdir -p "$STACK/cloudtak-marketplace-plugins"',
    '  STATE="$STACK/cloudtak-marketplace-plugins/csp.tsv"',
    '  OVERRIDE="$STACK/docker-compose.marketplace.yml"',
    '  touch "$STATE"',
    '  if ! grep -q "^_host[[:space:]]" "$STATE" 2>/dev/null; then',
    "    for f in .env docker-compose.yml docker-compose.yaml compose.yml compose.yaml docker-compose.override.yml; do",
    '      [ -f "$STACK/$f" ] || continue',
    '      host_lines=$(grep -E "NGINX_CSP_[A-Z0-9_]+" "$STACK/$f" 2>/dev/null || true)',
    '      [ -n "$host_lines" ] || continue',
    '      printf "%s\\n" "$host_lines" | while IFS= read -r line; do',
    '        key=$(printf "%s\\n" "$line" | sed -n "s/.*\\(NGINX_CSP_[A-Z0-9_]*\\).*/\\1/p")',
    '        [ -n "$key" ] || continue',
    '        val=$(printf "%s\\n" "$line" | sed -E "s/.*NGINX_CSP_[A-Z0-9_]*=[[:space:]]*//; s/.*NGINX_CSP_[A-Z0-9_]*:[[:space:]]*//; s/[\\"\\047]//g")',
    '        dir=$(printf "%s\\n" "$key" | sed "s/^NGINX_CSP_//" | tr "[:upper:]" "[:lower:]" | tr "_" "-")',
    '        printf "%s\\n" "$val" | tr "," "\\n" | while IFS= read -r src; do',
    '          src=$(printf "%s" "$src" | tr -d "[:space:]")',
    '          [ -n "$src" ] || continue',
    '          printf "_host\\t%s\\t%s\\n" "$dir" "$src" >> "$STATE"',
    "        done",
    "      done",
    "    done",
    "  fi",
    "  had=$(awk -F '\\t' -v id=\"$plugin_id\" '$1==id { n++ } END { print n+0 }' \"$STATE\")",
    "  awk -F '\\t' -v id=\"$plugin_id\" '$1!=id { print }' \"$STATE\" > \"$STATE.tmp\"",
    '  mv "$STATE.tmp" "$STATE"',
    '  if [ "$remove_only" != "1" ] && [ -n "$spec_file" ] && [ -f "$spec_file" ]; then',
    '    while read -r dir src; do',
    '      [ -n "$dir" ] && [ -n "$src" ] || continue',
    '      case "$dir" in connect-src|img-src|media-src|font-src|worker-src|style-src-elem|style-src-attr|default-src) ;; *) continue ;; esac',
    "      echo \"$src\" | grep -Eq '^[A-Za-z0-9.:/*_~%+-]+$' || continue",
    "      printf '%s\\t%s\\t%s\\n' \"$plugin_id\" \"$dir\" \"$src\" >> \"$STATE\"",
    "    done < \"$spec_file\"",
    "  fi",
    '  if [ "$remove_only" = "1" ] && [ "$had" = "0" ]; then return 0; fi',
    '  if [ "$remove_only" != "1" ] && [ ! -s "$spec_file" ] && [ "$had" = "0" ]; then return 0; fi',
    "  sync_csp_override() {",
    '    local auto="$STACK/docker-compose.override.yml"',
    '    if [ -f "$OVERRIDE" ]; then',
    '      if [ -f "$auto" ] && ! grep -q "Managed by TAK Portal" "$auto"; then',
    '        echo "Leaving existing docker-compose.override.yml in place"',
    "        return 0",
    "      fi",
    '      cp "$OVERRIDE" "$auto"',
    '      echo "Wrote docker-compose.override.yml so ./cloudtak.sh update keeps plugin external sources"',
    "      return 0",
    "    fi",
    '    if [ -f "$auto" ] && grep -q "Managed by TAK Portal" "$auto"; then',
    '      rm -f "$auto"',
    '      echo "Removed marketplace docker-compose.override.yml"',
    "    fi",
    "    return 0",
    "  }",
    "  pin_csp_compose_file() {",
    '    local envf="$STACK/.env" extra="docker-compose.marketplace.yml"',
    '    local current="" rest',
    '    touch "$envf"',
    '    current=$(grep -E "^[[:space:]]*COMPOSE_FILE=" "$envf" | tail -n 1 | cut -d= -f2- || true)',
    '    current=${current%\\"}',
    '    current=${current#\\"}',
    "    current=\${current%\\'}",
    "    current=\${current#\\'}",
    '    if [ -f "$OVERRIDE" ]; then',
    "      if [ -n \"$current\" ] && printf '%s\\n' \"$current\" | tr ':' '\\n' | grep -Fxq \"$extra\"; then",
    '        echo "COMPOSE_FILE already loads the marketplace CSP overlay"',
    "        return 0",
    "      fi",
    '      if [ -z "$current" ]; then',
    '        current="$CF"',
    '        if [ -f "$STACK/docker-compose.override.yml" ]; then current="$current:docker-compose.override.yml"; fi',
    '        if [ -f "$STACK/compose.override.yml" ]; then current="$current:compose.override.yml"; fi',
    "      fi",
    '      current="$current:$extra"',
    "      if grep -qE '^[[:space:]]*COMPOSE_FILE=' \"$envf\"; then",
    "        awk -v val=\"$current\" '",
    "          BEGIN { done=0 }",
    "          /^[[:space:]]*COMPOSE_FILE=/ { if (!done) { print \"COMPOSE_FILE=\" val; done=1 } next }",
    "          { print }",
    "          END { if (!done) print \"COMPOSE_FILE=\" val }",
    "' \"$envf\" > \"$envf.ctak-pin\" && mv \"$envf.ctak-pin\" \"$envf\"",
    "      else",
    "        printf '\\n%s\\n%s\\n' '# TAK Portal marketplace: keep NGINX_CSP_* when running docker compose without -f (./cloudtak.sh update).' \"COMPOSE_FILE=$current\" >> \"$envf\"",
    "      fi",
    '      echo "Pinned COMPOSE_FILE in .env so ./cloudtak.sh update keeps plugin external sources"',
    "      return 0",
    "    fi",
    '    [ -n "$current" ] || return 0',
    "    printf '%s\\n' \"$current\" | tr ':' '\\n' | grep -Fxq \"$extra\" || return 0",
    "    rest=$(printf '%s\\n' \"$current\" | tr ':' '\\n' | while IFS= read -r item; do",
    '      [ -n "$item" ] || continue',
    '      [ "$item" = "$extra" ] && continue',
    "      printf '%s\\n' \"\$item\"",
    "    done | paste -sd: - || true)",
    '    if [ -z "$rest" ]; then',
    "      grep -vE '^[[:space:]]*COMPOSE_FILE=' \"$envf\" | grep -v 'TAK Portal marketplace: keep NGINX_CSP_' > \"$envf.ctak-pin\" || true",
    '      mv "$envf.ctak-pin" "$envf"',
    '      echo "Removed marketplace COMPOSE_FILE pin from .env"',
    "      return 0",
    "    fi",
    "    awk -v val=\"$rest\" '",
    "      BEGIN { done=0 }",
    "      /^[[:space:]]*COMPOSE_FILE=/ { if (!done) { print \"COMPOSE_FILE=\" val; done=1 } next }",
    "      { print }",
    "      END { if (!done) print \"COMPOSE_FILE=\" val }",
    "' \"$envf\" > \"$envf.ctak-pin\" && mv \"$envf.ctak-pin\" \"$envf\"",
    '    echo "Dropped marketplace compose file from COMPOSE_FILE"',
    "    return 0",
    "  }",
    '  echo "Updating CloudTAK CSP overlay $OVERRIDE"',
    '  if [ -f "$target_ct/api/nginx.conf.js" ] && ! grep -q NGINX_CSP_ "$target_ct/api/nginx.conf.js" 2>/dev/null; then',
    '    echo "Note: this CloudTAK nginx.conf.js does not read NGINX_CSP_* (needs 13.53.2+). Overlay is still saved."',
    "  fi",
    "  {",
    '    echo "# Managed by TAK Portal CloudTAK marketplace. Do not edit by hand."',
    '    echo "services:"',
    '    echo "  $api_svc:"',
    '    echo "    environment:"',
    "    csv_any=0",
    "    for dir in connect-src img-src media-src font-src worker-src style-src-elem style-src-attr default-src; do",
    "      csv=$(awk -F \"\\t\" -v d=\"$dir\" '$2==d { print $3 }' \"$STATE\" | awk 'NF && !seen[$0]++' | paste -sd, -)",
    '      [ -n "$csv" ] || continue',
    "      csv_any=1",
    "      envn=$(printf '%s' \"$dir\" | tr '[:lower:]' '[:upper:]' | tr '-' '_')",
    '      echo "      NGINX_CSP_$envn: \\"$csv\\""',
    "    done",
    '    if [ "$csv_any" = "0" ]; then',
    '      rm -f "$OVERRIDE" "$STATE.tmp" || true',
    '      : > "$STATE"',
    "    fi",
    '  } > "$OVERRIDE.tmp"',
    '  if [ -f "$OVERRIDE.tmp" ]; then',
    '    if grep -q NGINX_CSP_ "$OVERRIDE.tmp" 2>/dev/null; then',
    '      mv "$OVERRIDE.tmp" "$OVERRIDE"',
    "    else",
    '      rm -f "$OVERRIDE.tmp" "$OVERRIDE" || true',
    "    fi",
    "  fi",
    "  sync_csp_override",
    "  pin_csp_compose_file",
    '  if [ "$skip_recreate" = "1" ]; then',
    '    echo "CSP overlay updated; deferring $api_svc recreate until CloudTAK rebuild"',
    "    return 0",
    "  fi",
    '  if ! command -v docker >/dev/null 2>&1; then return 0; fi',
    '  echo "Recreating $api_svc so CSP environment applies"',
    '  if [ -f "$OVERRIDE" ]; then',
    '    ( cd "$STACK" && COMPOSE_ANSI=never COMPOSE_PROGRESS=plain docker compose --progress=plain -f "$CF" -f "$OVERRIDE" up -d --force-recreate "$api_svc" )',
    "  else",
    '    ( cd "$STACK" && COMPOSE_ANSI=never COMPOSE_PROGRESS=plain docker compose --progress=plain -f "$CF" up -d --force-recreate "$api_svc" )',
    "  fi",
    "  return 0",
    "}",
  ].join("\n");
}

function pluginRuntimeCleanupBash() {
  return [
    // Remove containers of the plugin's declared compose services in this CloudTAK stack, found by
    // compose labels (project working dir + service), so a container left running after its overlay
    // was deleted still goes away. CloudTAK's own services are never touched.
    "remove_declared_plugin_containers() {",
    '  local stack="$1" svcs="$2" svc cids cid img imgname oc',
    '  [ -n "$stack" ] && [ -n "$svcs" ] || return 0',
    "  command -v docker >/dev/null 2>&1 || declare -F docker >/dev/null 2>&1 || return 0",
    "  for svc in $svcs; do",
    '    case "$svc" in',
    "      api|events|media|store|postgis|tiles|db|caddy|cloudtak-api|cloudtak-events|cloudtak-media|cloudtak-store|cloudtak-postgis|cloudtak-tiles) continue ;;",
    "    esac",
    '    case "$svc" in *[!A-Za-z0-9._-]*|"") continue ;; esac',
    '    cids=$(docker ps -a -q --filter "label=com.docker.compose.project.working_dir=$stack" --filter "label=com.docker.compose.service=$svc" 2>/dev/null || true)',
    "    for cid in $cids; do",
    '      [ -n "$cid" ] || continue',
    "      img=$(docker inspect -f '{{.Image}}' \"$cid\" 2>/dev/null || true)",
    "      imgname=$(docker inspect -f '{{.Config.Image}}' \"$cid\" 2>/dev/null || true)",
    '      echo "Removing plugin container $svc ($cid)"',
    '      docker rm -f "$cid" >/dev/null 2>&1 || echo "WARNING: could not remove plugin container $svc ($cid)" >&2',
    // Other containers of this stack still built from the plugin image (stopped compose-run leftovers)
    // would make the image removal fail.
    '      if [ -n "$img" ]; then',
    '        for oc in $(docker ps -a -q --filter "ancestor=$img" --filter "label=com.docker.compose.project.working_dir=$stack" 2>/dev/null || true); do',
    '          [ -n "$oc" ] && docker rm -f "$oc" >/dev/null 2>&1 || true',
    "        done",
    "      fi",
    // Untag by name first: an image ID with a tag (cloudtak-cloudtak-print:latest) is not removed by ID alone when it has several tags.
    '      if [ -n "$imgname" ] && [ "$imgname" != "$img" ]; then docker rmi "$imgname" >/dev/null 2>&1 || true; fi',
    '      if [ -n "$img" ]; then',
    '        echo "Removing plugin image ${imgname:-$img}"',
    '        docker rmi "$img" >/dev/null 2>&1 || true',
    "      fi",
    "    done",
    "  done",
    // Never-started `docker compose run` containers (state Created) the preflight leaves in this stack.
    '  for oc in $(docker ps -a -q --filter "label=com.docker.compose.project.working_dir=$stack" --filter "label=com.docker.compose.oneoff=True" --filter "status=created" 2>/dev/null || true); do',
    '    [ -n "$oc" ] || continue',
    '    echo "Removing stopped compose run container $oc"',
    '    docker rm -f "$oc" >/dev/null 2>&1 || true',
    "  done",
    "  return 0",
    "}",
    "cleanup_plugin_runtime() {",
    '  local plugin_id="$1"',
    '  local target_ct="$2"',
    // Optional: the plugin's own compose services from the catalog (e.g. cloudtak-print). Their
    // containers are removed even when the overlay file is already gone (orphaned container).
    '  local declared_svcs="${3:-}"',
    '  [ -n "$plugin_id" ] || return 0',
    "  local d STACK CF OVERRIDE SVCS svc cids cid img IMGS",
    '  STACK=""',
    '  for d in "$target_ct" "$(dirname "$target_ct")"; do',
    '    [ -n "$d" ] && [ -d "$d" ] || continue',
    '    if [ -f "$d/docker-compose.yml" ] || [ -f "$d/docker-compose.yaml" ] || [ -f "$d/compose.yml" ] || [ -f "$d/compose.yaml" ]; then',
    '      STACK="$d"',
    "      break",
    "    fi",
    "  done",
    '  [ -n "$STACK" ] || return 0',
    '  CF=""',
    "  for f in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do",
    '    if [ -f "$STACK/$f" ]; then CF="$f"; break; fi',
    "  done",
    '  OVERRIDE="$STACK/docker-compose.plugin-$plugin_id.yml"',
    '  PERSIST_DIR="$STACK/cloudtak-marketplace-plugins/$plugin_id"',
    '  remove_declared_plugin_containers "$STACK" "$declared_svcs"',
    '  if [ ! -f "$OVERRIDE" ] && [ ! -d "$PERSIST_DIR" ]; then return 0; fi',
    '  echo "Cleaning plugin runtime for $plugin_id"',
    '  if [ -n "$CF" ] && [ -f "$OVERRIDE" ]; then',
    "    SVCS=$(awk '",
    "      /^services:[[:space:]]*$/ { s=1; next }",
    "      s && /^[^[:space:]#]/ { s=0 }",
    // Service keys sit at the indent of the first key under services: (2 spaces, or 4 when the installer wrapped a bare compose file).
    '      s && /^[[:space:]]+[A-Za-z0-9._-]+:[[:space:]]*$/ { m=match($0, /[^[:space:]]/); if (ind == "") ind=m; if (m == ind) { n=$0; sub(/^[[:space:]]+/, "", n); sub(/:[[:space:]]*$/, "", n); print n } }',
    "' \"$OVERRIDE\" | tr '\\n' ' ')",
    '    IMGS=""',
    '    if command -v docker >/dev/null 2>&1; then',
    '      for svc in $SVCS; do',
    '        [ -n "$svc" ] || continue',
    '        cids=$(cd "$STACK" && docker compose -f "$CF" -f "$OVERRIDE" ps -a -q "$svc" 2>/dev/null || true)',
    "        for cid in $cids; do",
    '          [ -n "$cid" ] || continue',
    "          img=$(docker inspect -f '{{.Image}}' \"$cid\" 2>/dev/null || true)",
    '          [ -n "$img" ] && IMGS="$IMGS $img"',
    "        done",
    "      done",
    '      if [ -n "$SVCS" ]; then',
    '        echo "Stopping plugin services:$SVCS"',
    '        ( cd "$STACK" && docker compose -f "$CF" -f "$OVERRIDE" stop $SVCS ) || true',
    '        ( cd "$STACK" && docker compose -f "$CF" -f "$OVERRIDE" rm -f $SVCS ) || true',
    "      fi",
    '      cids=$(docker ps -a -q --filter "name=cloudtak-plugin-${plugin_id}" 2>/dev/null || true)',
    "      for cid in $cids; do",
    '        [ -n "$cid" ] || continue',
    "        img=$(docker inspect -f '{{.Image}}' \"$cid\" 2>/dev/null || true)",
    '        [ -n "$img" ] && IMGS="$IMGS $img"',
    '        docker rm -f "$cid" >/dev/null 2>&1 || true',
    "      done",
    "      for img in $IMGS; do",
    '        [ -n "$img" ] || continue',
    '        echo "Removing plugin image $img"',
    '        docker rmi "$img" >/dev/null 2>&1 || true',
    "      done",
    '      echo "Pruning unused Docker images"',
    "      docker image prune -f || true",
    "    fi",
    '    if rm -f "$OVERRIDE" 2>/dev/null; then :; elif declare -F elevate_run >/dev/null 2>&1; then',
    '      elevate_run "rm -f $(printf \'%q\' "$OVERRIDE")" || true',
    "    fi",
    "  fi",
    '  if [ -e "$PERSIST_DIR" ] || [ -L "$PERSIST_DIR" ]; then',
    '    if rm -rf "$PERSIST_DIR" 2>/dev/null && [ ! -e "$PERSIST_DIR" ]; then :; elif declare -F elevate_run >/dev/null 2>&1; then',
    '      elevate_run "rm -rf $(printf \'%q\' "$PERSIST_DIR")" || true',
    "    else",
    '      rm -rf "$PERSIST_DIR" || true',
    "    fi",
    "  fi",
    "  return 0",
    "}",
  ].join("\n");
}

/**
 * Docker / privilege helpers for the plugin runtime child script.
 * That script is `bash`-spawned (not sourced), so it does not inherit the
 * install shell's docker()/elevate_run wrappers — without these, print-style
 * plugins fail depends_on rewrite and compose start when the SSH user is not
 * in the docker group (common for takwerx).
 */
function pluginRuntimePrivilegeBash() {
  const sudoPass = marketplaceSudoPassword();
  const privBin = marketplacePrivilegeBin();
  return [
    `CTAK_SUDO_PASS=${ssh.shellQuote(sudoPass)}`,
    `CTAK_PRIV=${ssh.shellQuote(privBin)}`,
    'CTAK_DOCKER_BIN=""',
    'CTAK_DOCKER_NOPASS=""',
    'CTAK_DOCKER_PASS=""',
    'CTAK_SUDO_PASS_REJECTED=0',
    'exec 9>&2',
    "# Stored-password uses go through here; a rejected password is not retried this run (#178).",
    "ctak_pass_priv() {",
    "  local err ec=0",
    '  [ -n "${CTAK_SUDO_PASS:-}" ] || return 1',
    '  if [ "${CTAK_SUDO_PASS_REJECTED:-0}" = "1" ]; then return 1; fi',
    "  err=$(mktemp /tmp/ctak-pass.XXXXXX)",
    '  { printf \'%s\\n\' "$CTAK_SUDO_PASS" | "$CTAK_PRIV" -S -p \'\' "$@" 2>&1 1>&8 8>&- | tee "$err" >&2 8>&-; ec=${PIPESTATUS[1]}; } 8>&1 || true',
    '  if [ "$ec" -ne 0 ] && grep -qE \'incorrect password attempt|no password was provided|Sorry, try again\' "$err"; then',
    "    CTAK_SUDO_PASS_REJECTED=1",
    '    rm -f "$err"',
    '    echo "elevate: stored $CTAK_PRIV password was rejected; not trying it again this run (fix or clear the stored sudo password in TAK Portal)" >&9',
    "    return 1",
    "  fi",
    '  rm -f "$err"',
    '  return "$ec"',
    "}",
    'if [ -d /opt/infratak/.shims ]; then',
    '  case ":${PATH:-}:" in',
    '    *:/opt/infratak/.shims:*) ;;',
    '    *) export PATH="/opt/infratak/.shims:${PATH:-/usr/bin:/bin}" ;;',
    '  esac',
    'fi',
    "resolve_docker_bin() {",
    '  if [ -n "$CTAK_DOCKER_BIN" ]; then return 0; fi',
    '  if ! command -v docker >/dev/null 2>&1; then',
    '    echo "elevate: docker binary not found" >&2',
    "    return 1",
    "  fi",
    '  CTAK_DOCKER_NOPASS="$CTAK_PRIV -n docker"',
    '  CTAK_DOCKER_PASS="$CTAK_PRIV -S -p \'\' docker"',
    '  if command docker info >/dev/null 2>&1; then',
    '    CTAK_DOCKER_BIN="docker"',
    "    return 0",
    "  fi",
    '  if "$CTAK_PRIV" -n docker info >/dev/null 2>&1; then',
    '    echo "elevate: using $CTAK_PRIV -n docker"',
    '    CTAK_DOCKER_BIN="$CTAK_DOCKER_NOPASS"',
    "    return 0",
    "  fi",
    '  if [ -n "${CTAK_SUDO_PASS:-}" ]; then',
    '    if ctak_pass_priv docker info >/dev/null 2>&1; then',
    '      echo "elevate: using password $CTAK_PRIV docker"',
    '      CTAK_DOCKER_BIN="$CTAK_DOCKER_PASS"',
    "      return 0",
    "    fi",
    "  fi",
    '  echo "elevate: docker not usable by $(id -un) — add user to docker group or enable $CTAK_PRIV docker" >&2',
    "  return 1",
    "}",
    "docker_cli() {",
    "  resolve_docker_bin || return 1",
    '  if [ "$CTAK_DOCKER_BIN" = "$CTAK_DOCKER_PASS" ]; then',
    '    ctak_pass_priv docker "$@"',
    '  elif [ "$CTAK_DOCKER_BIN" = "$CTAK_DOCKER_NOPASS" ]; then',
    '    "$CTAK_PRIV" -n docker "$@"',
    "  else",
    '    command docker "$@"',
    "  fi",
    "}",
    "docker() {",
    '  docker_cli "$@"',
    "}",
    "elevate_run() {",
    '  local cmd="$1"',
    "  local ec err",
    '  err=$(mktemp /tmp/ctak-elevate.XXXXXX)',
    "  # Run the real command with -n; no probe command, narrow grants refuse it.",
    "  # Only the privilege tool's own refusal text falls through to the stored password.",
    '  "$CTAK_PRIV" -n bash -lc "$cmd" 2>"$err" && ec=0 || ec=$?',
    '  if [ "$ec" -eq 0 ] || ! grep -qE \'a password is required|a terminal is required to read the password|no tty present and no askpass\' "$err"; then',
    '    cat "$err" >&2; rm -f "$err"',
    '    echo "elevate: $CTAK_PRIV -n"',
    '    return "$ec"',
    "  fi",
    '  rm -f "$err"',
    '  if [ -n "${CTAK_SUDO_PASS:-}" ] && [ "${CTAK_SUDO_PASS_REJECTED:-0}" != "1" ]; then',
    '    echo "elevate: $CTAK_PRIV -S stored password"',
    '    ctak_pass_priv bash -lc "$cmd"',
    "    return $?",
    "  fi",
    "  return 1",
    "}",
  ].join("\n");
}

function pluginRuntimeExtrasBash() {
  return [
    dockerPullRetryBash(),
    'target_ct="$1"',
    'repo_dir="$2"',
    'plugin_id="$3"',
    'compose_file_hint="$4"',
    'compose_svc_hint="$5"',
    'sidecar_dir_hint="$6"',
    'sidecar_port_hint="$7"',
    '[ -n "$target_ct" ] && [ -d "$repo_dir" ] && [ -n "$plugin_id" ] || exit 0',
    "set -e",
    // Child bash does not inherit install-shell docker()/elevate_run — redefine them.
    pluginRuntimePrivilegeBash(),
    pluginRuntimeCleanupBash(),
    'cleanup_plugin_runtime "$plugin_id" "$target_ct" "$compose_svc_hint"',
    "find_stack() {",
    '  local d',
    '  for d in "$target_ct" "$(dirname "$target_ct")"; do',
    '    [ -n "$d" ] && [ -d "$d" ] || continue',
    '    if [ -f "$d/docker-compose.yml" ] || [ -f "$d/docker-compose.yaml" ] || [ -f "$d/compose.yml" ] || [ -f "$d/compose.yaml" ]; then',
    '      echo "$d"',
    "      return 0",
    "    fi",
    "  done",
    "  return 1",
    "}",
    "stack_compose_file() {",
    '  local d="$1"',
    "  local f",
    "  for f in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do",
    '    if [ -f "$d/$f" ]; then echo "$f"; return 0; fi',
    "  done",
    "  return 1",
    "}",
    "STACK=$(find_stack || true)",
    '[ -n "$STACK" ] || { echo "No docker compose stack next to CloudTAK; skipping plugin runtime services."; exit 0; }',
    'CF=$(stack_compose_file "$STACK" || true)',
    '[ -n "$CF" ] || { echo "No compose file in $STACK; skipping plugin runtime services."; exit 0; }',
    'PERSIST="$STACK/cloudtak-marketplace-plugins/$plugin_id"',
    'REL="cloudtak-marketplace-plugins/$plugin_id"',
    'echo "Persisting plugin runtime files to $PERSIST"',
    'persist_runtime_tree() {',
    '  rm -rf "$PERSIST"',
    '  mkdir -p "$PERSIST"',
    '  cp -a "$repo_dir/." "$PERSIST/"',
    '  rm -rf "$PERSIST/.git" "$PERSIST/.ctak-normalize-plugin.sh" "$PERSIST/.ctak-runtime-plugin.sh"',
    "}",
    'if ! persist_runtime_tree 2>/dev/null; then',
    '  echo "Direct persist not writable by $(id -un); elevating"',
    "  if declare -F elevate_run >/dev/null 2>&1; then",
    '    elevate_run "rm -rf $(printf \'%q\' "$PERSIST") && mkdir -p $(printf \'%q\' "$PERSIST") && cp -a $(printf \'%q\' "$repo_dir")/. $(printf \'%q\' "$PERSIST")/ && rm -rf $(printf \'%q\' "$PERSIST/.git") $(printf \'%q\' "$PERSIST/.ctak-normalize-plugin.sh") $(printf \'%q\' "$PERSIST/.ctak-runtime-plugin.sh") && chown -R $(printf \'%q\' "$(id -un):$(id -gn)") $(printf \'%q\' "$PERSIST")" || {',
    '      echo "ERROR: cannot persist plugin runtime to $PERSIST" >&2',
    "      exit 1",
    "    }",
    "  else",
    "    persist_runtime_tree",
    "  fi",
    "fi",
    'COMPOSE_SRC=""',
    'if [ -n "$compose_file_hint" ] && [ -f "$repo_dir/$compose_file_hint" ]; then',
    '  COMPOSE_SRC="$repo_dir/$compose_file_hint"',
    "else",
    "  for f in \\",
    "    deploy/compose.service.yml deploy/compose.service.yaml \\",
    "    deploy/docker-compose.yml deploy/docker-compose.yaml deploy/compose.yml \\",
    "    docker-compose.yml docker-compose.yaml compose.yml compose.yaml \\",
    "    service/docker-compose.yml service/docker-compose.yaml",
    "  do",
    '    if [ -f "$repo_dir/$f" ]; then COMPOSE_SRC="$repo_dir/$f"; break; fi',
    "  done",
    "fi",
    'OVERRIDE="$STACK/docker-compose.plugin-$plugin_id.yml"',
    'SVC="$compose_svc_hint"',
    "start_overlay() {",
    '  echo "Starting plugin Docker service${SVC:+ $SVC} from $OVERRIDE"',
    '  ( cd "$STACK" && COMPOSE_ANSI=never COMPOSE_PROGRESS=plain docker_compose_with_pull_retry docker compose --progress=plain -f "$CF" -f "$OVERRIDE" up -d --build ${SVC:+$SVC} )',
    "}",
    "ensure_caddy_on_cloudtak_network() {",
    '  local runtime="" caddy="" net="" name id image',
    '  local priv="${CTAK_PRIV:-sudo}"',
    '  if command -v docker >/dev/null 2>&1; then runtime=docker',
    '  elif command -v podman >/dev/null 2>&1; then runtime=podman',
    "  else return 0",
    "  fi",
    "  run_rt() {",
    '    if "$runtime" "$@"; then return 0; fi',
    '    if "$priv" -n "$runtime" "$@" 2>/dev/null; then return 0; fi',
    "    return 1",
    "  }",
    '  for id in $(run_rt ps -q 2>/dev/null || true); do',
    '    [ -n "$id" ] || continue',
    '    name=$(run_rt inspect -f \'{{.Name}}\' "$id" 2>/dev/null | sed \'s#^/##\' || true)',
    '    image=$(run_rt inspect -f \'{{.Config.Image}}\' "$id" 2>/dev/null || true)',
    '    if printf \'%s %s\' "$name" "$image" | grep -qi caddy; then caddy="$name"; break; fi',
    "  done",
    '  [ -n "$caddy" ] || return 0',
    '  for name in ${SVC:+$SVC} cloudtak-print cloudtak-api api; do',
    '    [ -n "$name" ] || continue',
    '    net=$(run_rt inspect -f \'{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}\' "$name" 2>/dev/null | awk \'NF && $0!="bridge" && $0!="host" && $0!="none" {print; exit}\' || true)',
    '    [ -n "$net" ] && break',
    "  done",
    '  if [ -z "$net" ]; then',
    '    for id in $(run_rt ps -q 2>/dev/null || true); do',
    '      name=$(run_rt inspect -f \'{{.Name}}\' "$id" 2>/dev/null | sed \'s#^/##\' || true)',
    '      printf \'%s\' "$name" | grep -Eqi \'cloudtak\' || continue',
    '      printf \'%s\' "$name" | grep -Eqi \'caddy\' && continue',
    '      net=$(run_rt inspect -f \'{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}\' "$name" 2>/dev/null | awk \'NF && $0!="bridge" && $0!="host" && $0!="none" {print; exit}\' || true)',
    '      [ -n "$net" ] && break',
    "    done",
    "  fi",
    '  [ -n "$net" ] || return 0',
    '  if run_rt inspect -f \'{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}\' "$caddy" 2>/dev/null | grep -Fxq "$net"; then',
    '    echo "Caddy container $caddy already on CloudTAK network $net"',
    "    return 0",
    "  fi",
    '  if run_rt network connect "$net" "$caddy"; then',
    '    echo "Connected Caddy container $caddy to CloudTAK network $net"',
    "  else",
    '    echo "WARNING: could not connect Caddy ($caddy) to CloudTAK network $net" >&2',
    "  fi",
    "  return 0",
    "}",
    // Host/systemd Caddy (no Caddy container): publish plugin ports on 127.0.0.1.
    "host_caddy_needs_loopback() {",
    '  local runtime="" id name image',
    '  if command -v docker >/dev/null 2>&1; then runtime=docker',
    '  elif command -v podman >/dev/null 2>&1; then runtime=podman',
    "  fi",
    '  if [ -n "$runtime" ]; then',
    "    run_hc() {",
    '      if "$runtime" "$@"; then return 0; fi',
    '      if "${CTAK_PRIV:-sudo}" -n "$runtime" "$@" 2>/dev/null; then return 0; fi',
    "      return 1",
    "    }",
    '    for id in $(run_hc ps -q 2>/dev/null || true); do',
    '      [ -n "$id" ] || continue',
    '      name=$(run_hc inspect -f \'{{.Name}}\' "$id" 2>/dev/null | sed \'s#^/##\' || true)',
    '      image=$(run_hc inspect -f \'{{.Config.Image}}\' "$id" 2>/dev/null || true)',
    '      if printf \'%s %s\' "$name" "$image" | grep -qi caddy; then return 1; fi',
    "    done",
    "  fi",
    '  if systemctl is-active --quiet caddy 2>/dev/null; then return 0; fi',
    "  return 1",
    "}",
    "fix_overlay_depends() {",
    '  [ -f "$OVERRIDE" ] || return 0',
    '  local script="/tmp/ctak-marketplace-align.cjs"',
    '  [ -f "$script" ] || return 0',
    '  local base="$STACK/$CF"',
    '  local proj loopback_flag=""',
    '  proj=$(basename "$STACK")',
    '  if host_caddy_needs_loopback; then',
    '    loopback_flag="--loopback-publish"',
    '    echo "Host Caddy (no container); will publish plugin ports on 127.0.0.1"',
    "  fi",
    '  echo "Checking plugin compose dependencies against the CloudTAK stack"',
    '  if command -v node >/dev/null 2>&1; then',
    '    if node "$script" --fix-compose-depends "$OVERRIDE" "$base" --project "$proj" $loopback_flag; then return 0; fi',
    '    echo "WARNING: host node could not rewrite plugin depends_on; trying elevate/docker" >&2',
    "  fi",
    // Host may lack node while privileged/root still has it (same pattern as align_plugins_to_host).
    '  if declare -F elevate_run >/dev/null 2>&1; then',
    '    if elevate_run "command -v node >/dev/null 2>&1 && node $(printf \'%q\' "$script") --fix-compose-depends $(printf \'%q\' "$OVERRIDE") $(printf \'%q\' "$base") --project $(printf \'%q\' "$proj") ${loopback_flag}"; then',
    "      return 0",
    "    fi",
    "  fi",
    // Stage under /tmp — infra-TAK broker allows /tmp binds but denies /home binds on docker run.
    '  if declare -F docker_cli >/dev/null 2>&1 && resolve_docker_bin; then',
    '    local tmp_ov tmp_base',
    '    tmp_ov=$(mktemp /tmp/ctak-overlay.XXXXXX.yml)',
    '    tmp_base=$(mktemp /tmp/ctak-base.XXXXXX.yml)',
    '    cp "$OVERRIDE" "$tmp_ov" && cp "$base" "$tmp_base" || { rm -f "$tmp_ov" "$tmp_base"; return 0; }',
    '    if docker_cli run --rm -u 0 \\',
    '      -v "$script:/align.cjs:ro" \\',
    '      -v "$tmp_ov:/overlay.yml" \\',
    '      -v "$tmp_base:/base.yml:ro" \\',
    "      node:22-alpine \\",
    '      node /align.cjs --fix-compose-depends /overlay.yml /base.yml --project "$proj" $loopback_flag; then',
    '      cp "$tmp_ov" "$OVERRIDE"',
    '      rm -f "$tmp_ov" "$tmp_base"',
    "      return 0",
    "    fi",
    '    rm -f "$tmp_ov" "$tmp_base"',
    "  fi",
    '  if command -v docker >/dev/null 2>&1; then',
    '    local tmp_ov tmp_base',
    '    tmp_ov=$(mktemp /tmp/ctak-overlay.XXXXXX.yml)',
    '    tmp_base=$(mktemp /tmp/ctak-base.XXXXXX.yml)',
    '    cp "$OVERRIDE" "$tmp_ov" && cp "$base" "$tmp_base" || { rm -f "$tmp_ov" "$tmp_base"; return 0; }',
    '    if docker run --rm -u 0 \\',
    '      -v "$script:/align.cjs:ro" \\',
    '      -v "$tmp_ov:/overlay.yml" \\',
    '      -v "$tmp_base:/base.yml:ro" \\',
    "      node:22-alpine \\",
    '      node /align.cjs --fix-compose-depends /overlay.yml /base.yml --project "$proj" $loopback_flag; then',
    '      cp "$tmp_ov" "$OVERRIDE"',
    '      rm -f "$tmp_ov" "$tmp_base"',
    "      return 0",
    "    fi",
    '    rm -f "$tmp_ov" "$tmp_base"',
    "  fi",
    '  echo "WARNING: could not check plugin depends_on" >&2',
    "  return 0",
    "}",
    'if [ -n "$COMPOSE_SRC" ]; then',
    '  {',
    '    echo "# Managed by TAK Portal CloudTAK marketplace. Do not edit by hand."',
    '    if grep -qE "^[[:space:]]*services:[[:space:]]*$" "$COMPOSE_SRC"; then',
    '      cat "$COMPOSE_SRC"',
    "    else",
    '      echo "services:"',
    '      sed "s/^/  /" "$COMPOSE_SRC"',
    "    fi",
    '  } > "$OVERRIDE.tmp"',
    '  if [ -d "$PERSIST/service" ]; then',
    '    sed -E "s#(context:[[:space:]]*)[^[:space:]]+#\\1./cloudtak-marketplace-plugins/$plugin_id/service#" "$OVERRIDE.tmp" > "$OVERRIDE"',
    '  elif [ -f "$PERSIST/Dockerfile" ]; then',
    '    sed -E "s#(context:[[:space:]]*)[^[:space:]]+#\\1./cloudtak-marketplace-plugins/$plugin_id#" "$OVERRIDE.tmp" > "$OVERRIDE"',
    "  else",
    '    mv "$OVERRIDE.tmp" "$OVERRIDE"',
    '    OVERRIDE_READY=1',
    "  fi",
    '  if [ -z "${OVERRIDE_READY:-}" ]; then rm -f "$OVERRIDE.tmp"; fi',
    '  if [ -z "$SVC" ]; then',
    '    SVC=$(sed -n "s/^[[:space:]]*\\([A-Za-z0-9._-]*\\):[[:space:]]*$/\\1/p" "$OVERRIDE" | grep -vx services | head -n 1 || true)',
    "  fi",
    "  fix_overlay_depends",
    "  start_overlay",
    "  ensure_caddy_on_cloudtak_network",
    "  exit 0",
    "fi",
    'NODE_DIR=""',
    'if [ -n "$sidecar_dir_hint" ] && [ -d "$repo_dir/$sidecar_dir_hint" ]; then',
    '  NODE_DIR="$sidecar_dir_hint"',
    "else",
    "  for d in server sidecar backend; do",
    '    if [ -f "$repo_dir/$d/package.json" ] && { [ -f "$repo_dir/$d/server.js" ] || [ -f "$repo_dir/$d/index.js" ]; }; then',
    '      if ls "$repo_dir/$d"/*.ts >/dev/null 2>&1; then continue; fi',
    '      NODE_DIR="$d"',
    "      break",
    "    fi",
    "  done",
    "fi",
    '[ -n "$NODE_DIR" ] || exit 0',
    'PORT="$sidecar_port_hint"',
    'if [ -z "$PORT" ]; then',
    '  PORT=$(grep -Eo "listen\\([0-9]+" "$repo_dir/$NODE_DIR/server.js" "$repo_dir/$NODE_DIR/index.js" 2>/dev/null | grep -Eo "[0-9]+" | head -n 1 || true)',
    "fi",
    '[ -n "$PORT" ] || PORT=3080',
    'SVC="cloudtak-plugin-${plugin_id}-sidecar"',
    'echo "Starting plugin node sidecar $SVC (port $PORT) from $NODE_DIR/"',
    'cat > "$OVERRIDE" <<YAML',
    "# Managed by TAK Portal CloudTAK marketplace. Do not edit by hand.",
    "services:",
    '  $SVC:',
    "    image: node:22-alpine",
    '    container_name: $SVC',
    "    working_dir: /app",
    "    volumes:",
    '      - ./cloudtak-marketplace-plugins/$plugin_id/$NODE_DIR:/app',
    '    command: sh -c "npm install --omit=dev && npm start"',
    "    restart: unless-stopped",
    "    expose:",
    '      - "$PORT"',
    "YAML",
    "fix_overlay_depends",
    "start_overlay",
    "ensure_caddy_on_cloudtak_network",
  ].join("\n");
}

/** Tracked CloudTAK paths marketplace may dirty; restored before wrapped git pull. */
const MARKETPLACE_GIT_RESTORE_PATHS = [
  "app/package-lock.json",
  "app/package.json",
  "app/eslint.config.js",
  "app/tsconfig.json",
  "api/eslint.config.js",
  "api/.oxlintrc.json",
];

/**
 * Legacy fallback only: pre-vendor Rubber Sheet imported pdfjs-dist from the CloudTAK app.
 * Current plugin (lib/vendor/pdfjs) must NOT get a host pdfjs-dist re-added (#146).
 */
const RUBBER_SHEET_PDFJS_VERSION = "4.10.38";

/**
 * Bash: Rubber Sheet host dep hygiene for app/package.json.
 * - Vendored PDF.js (lib/vendor/pdfjs): remove leftover host pdfjs-dist; do not re-add.
 * - Legacy installs without vendor: keep adding pdfjs-dist so vite still resolves.
 * Does not run npm on the host (lock stays clean).
 */
function ensureMarketplaceHostNpmDepsBash() {
  return `
ensure_marketplace_host_npm_deps() {
  local ct="$1"
  local pkg="$ct/app/package.json"
  local plugin="$ct/app/plugins/rubber-sheet"
  local version="${RUBBER_SHEET_PDFJS_VERSION}"
  local tmp out
  [ -n "$ct" ] && [ -f "$pkg" ] || return 0
  [ -d "$plugin" ] || return 0

  # Current Rubber Sheet vendors PDF.js; install.sh removes host pdfjs-dist. Do not fight it (#146).
  if [ -d "$plugin/lib/vendor/pdfjs" ]; then
    _ctak_drop_pdfjs_dep() {
      local target="$1"
      if command -v node >/dev/null 2>&1; then
        node - "$target" <<'NODE'
const fs = require("fs");
const path = process.argv[1];
const data = JSON.parse(fs.readFileSync(path, "utf8"));
const deps = data.dependencies || {};
if (!deps["pdfjs-dist"]) {
  process.stdout.write("absent");
  process.exit(0);
}
delete deps["pdfjs-dist"];
if (Object.keys(deps).length) data.dependencies = deps;
else delete data.dependencies;
fs.writeFileSync(path, JSON.stringify(data, null, 2) + "\\n");
process.stdout.write("removed");
NODE
        return $?
      fi
      if command -v python3 >/dev/null 2>&1; then
        python3 - "$target" <<'PY'
import json, sys
path = sys.argv[1]
with open(path) as handle:
    data = json.load(handle)
deps = data.get("dependencies") or {}
if "pdfjs-dist" not in deps:
    sys.stdout.write("absent")
    raise SystemExit(0)
deps.pop("pdfjs-dist", None)
if deps:
    data["dependencies"] = deps
else:
    data.pop("dependencies", None)
with open(path, "w") as handle:
    json.dump(data, handle, indent=2)
    handle.write("\\n")
sys.stdout.write("removed")
PY
        return $?
      fi
      return 1
    }
    out="$(_ctak_drop_pdfjs_dep "$pkg" 2>/dev/null)" && {
      if [ "$out" = "removed" ]; then
        echo "Removed leftover host pdfjs-dist (Rubber Sheet vendors PDF.js under lib/vendor/pdfjs)"
      fi
      return 0
    }
    tmp="$(mktemp /tmp/ctak-app-package.XXXXXX)"
    if ! cp "$pkg" "$tmp" 2>/dev/null; then
      rm -f "$tmp" || true
      return 0
    fi
    out="$(_ctak_drop_pdfjs_dep "$tmp" 2>/dev/null || true)"
    if [ "$out" != "removed" ]; then
      rm -f "$tmp" || true
      return 0
    fi
    if declare -F run_as_writer >/dev/null 2>&1 && run_as_writer "cp $(printf '%q' "$tmp") $(printf '%q' "$pkg")"; then
      echo "Removed leftover host pdfjs-dist (Rubber Sheet vendors PDF.js under lib/vendor/pdfjs)"
    elif declare -F elevate_run >/dev/null 2>&1 && elevate_run "cp $(printf '%q' "$tmp") $(printf '%q' "$pkg")"; then
      echo "Removed leftover host pdfjs-dist (Rubber Sheet vendors PDF.js under lib/vendor/pdfjs)"
    fi
    rm -f "$tmp" || true
    return 0
  fi

  _ctak_write_pdfjs_dep() {
    local target="$1"
    if command -v node >/dev/null 2>&1; then
      node - "$target" "$version" <<'NODE'
const fs = require("fs");
const path = process.argv[1];
const version = process.argv[2];
const data = JSON.parse(fs.readFileSync(path, "utf8"));
data.dependencies = data.dependencies || {};
if (data.dependencies["pdfjs-dist"]) {
  process.stdout.write("present");
  process.exit(0);
}
data.dependencies["pdfjs-dist"] = version;
fs.writeFileSync(path, JSON.stringify(data, null, 2) + "\\n");
process.stdout.write("added");
NODE
      return $?
    fi
    if command -v python3 >/dev/null 2>&1; then
      python3 - "$target" "$version" <<'PY'
import json, sys
path, version = sys.argv[1], sys.argv[2]
with open(path) as handle:
    data = json.load(handle)
deps = data.setdefault("dependencies", {})
if deps.get("pdfjs-dist"):
    sys.stdout.write("present")
    raise SystemExit(0)
deps["pdfjs-dist"] = version
with open(path, "w") as handle:
    json.dump(data, handle, indent=2)
    handle.write("\\n")
sys.stdout.write("added")
PY
      return $?
    fi
    echo "WARNING: cannot ensure pdfjs-dist for legacy Rubber Sheet (node/python3 missing)" >&2
    return 1
  }

  out="$(_ctak_write_pdfjs_dep "$pkg" 2>/dev/null)" && {
    if [ "$out" = "added" ]; then
      echo "Added pdfjs-dist@\${version} to app/package.json (legacy Rubber Sheet without vendored PDF.js)"
    fi
    return 0
  }

  tmp="$(mktemp /tmp/ctak-app-package.XXXXXX)"
  if ! cp "$pkg" "$tmp" 2>/dev/null; then
    rm -f "$tmp" || true
    return 0
  fi
  out="$(_ctak_write_pdfjs_dep "$tmp" 2>/dev/null || true)"
  if [ "$out" != "added" ]; then
    rm -f "$tmp" || true
    return 0
  fi
  if declare -F run_as_writer >/dev/null 2>&1 && run_as_writer "cp $(printf '%q' "$tmp") $(printf '%q' "$pkg")"; then
    echo "Added pdfjs-dist@\${version} to app/package.json (legacy Rubber Sheet without vendored PDF.js)"
  elif declare -F elevate_run >/dev/null 2>&1 && elevate_run "cp $(printf '%q' "$tmp") $(printf '%q' "$pkg")"; then
    echo "Added pdfjs-dist@\${version} to app/package.json (legacy Rubber Sheet without vendored PDF.js)"
  else
    echo "WARNING: legacy Rubber Sheet is installed but pdfjs-dist is missing from app/package.json (could not write $pkg)" >&2
  fi
  rm -f "$tmp" || true
  return 0
}
`.trim();
}

/** Top-level CloudTAK files never credited to a plugin by name alone (the admin's own edits). */
const MARKETPLACE_TOUCH_NAME_SKIP = ["docker-compose*", "compose.y*", ".env*", "cloudtak.sh"];

/**
 * Bash: per-plugin record of the tracked CloudTAK files its installer changed (#273).
 * _host/plugins/<id>.touched lists the paths; <id>.installer holds the plugin source dir,
 * the installer name and its flags so wrap-git-pull.sh can re-run it after a pull.
 */
function marketplacePluginRecordBash() {
  const skip = MARKETPLACE_TOUCH_NAME_SKIP.join("|");
  return `
marketplace_host_dir() {
  local ct="$1" d stack=""
  for d in "$ct" "$(dirname "$ct")"; do
    [ -n "$d" ] && [ -d "$d" ] || continue
    if [ -f "$d/docker-compose.yml" ] || [ -f "$d/docker-compose.yaml" ] || [ -f "$d/compose.yml" ] || [ -f "$d/compose.yaml" ]; then
      stack="$d"
      break
    fi
  done
  [ -n "$stack" ] || stack="$ct"
  printf '%s\\n' "$stack/cloudtak-marketplace-plugins/_host"
}

marketplace_safe_rel() {
  case "$1" in ""|/*|*..*|-*) return 1 ;; esac
  printf '%s' "$1" | grep -qE '^[A-Za-z0-9._/@+-]+$'
}

# Tracked files that differ from HEAD, with a content hash: "path<TAB>hash" per line.
marketplace_dirty_snapshot() {
  local ct="$1" rel h
  [ -n "$ct" ] && [ -d "$ct/.git" ] && command -v git >/dev/null 2>&1 || return 0
  git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' diff --name-only HEAD -- 2>/dev/null | while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    if [ -f "$ct/$rel" ]; then
      h=$(git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' hash-object -- "$ct/$rel" 2>/dev/null || echo unknown)
    else
      h=deleted
    fi
    printf '%s\\t%s\\n' "$rel" "$h"
  done
  return 0
}

# After a plugin installer ran: record which tracked CloudTAK files it changed.
# A file counts when it is changed now and (a) the plugin's package.json
# cloudtakMarketplace.touches lists it, (b) it is new or different since $before,
# (c) this plugin's earlier record lists it, or (d) the plugin's scripts/patches name it
# (a reinstall over an install made before records existed).
marketplace_record_plugin_touches() {
  local ct="$1" id="$2" repo="$3" script="$4" flags="$5" before="$6"
  local host rec tmp_t tmp_s tmp_i rel h n declared
  [ -n "$ct" ] && [ -n "$id" ] && [ -d "$ct/.git" ] || return 0
  marketplace_safe_rel "$id" || return 0
  host=$(marketplace_host_dir "$ct")
  rec="$host/plugins"
  tmp_t=$(mktemp /tmp/ctak-touched.XXXXXX)
  tmp_s=$(mktemp /tmp/ctak-touched-s.XXXXXX)
  tmp_i=$(mktemp /tmp/ctak-installer.XXXXXX)
  declared=$(mktemp /tmp/ctak-declared.XXXXXX)
  [ -f "$before" ] || : > "$before"
  if [ -f "$repo/package.json" ] && command -v node >/dev/null 2>&1; then
    node -e 'try { const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const t = (p.cloudtakMarketplace && p.cloudtakMarketplace.touches) || []; for (const x of Array.isArray(t) ? t : []) if (typeof x === "string") console.log(x); } catch (_) {}' "$repo/package.json" > "$declared" 2>/dev/null || true
  fi
  marketplace_dirty_snapshot "$ct" | while IFS=$'\\t' read -r rel h; do
    [ -n "$rel" ] || continue
    if grep -qxF -- "$rel" "$declared"; then echo "$rel"; continue; fi
    if ! grep -qxF -- "$(printf '%s\\t%s' "$rel" "$h")" "$before"; then echo "$rel"; continue; fi
    if [ -f "$rec/$id.touched" ] && grep -qxF -- "$rel" "$rec/$id.touched"; then echo "$rel"; continue; fi
    case "$rel" in ${skip}) continue ;; esac
    if [ -n "$repo" ] && [ -d "$repo" ] && grep -rqF --include='*.sh' --include='*.patch' --include='*.diff' --exclude-dir=node_modules --exclude-dir=.git -- "$rel" "$repo" 2>/dev/null; then
      echo "$rel"
    fi
  done > "$tmp_t"
  sort -u "$tmp_t" | while IFS= read -r rel; do
    marketplace_safe_rel "$rel" && printf '%s\\n' "$rel"
  done > "$tmp_s" || true
  n=$(grep -c . "$tmp_s" 2>/dev/null || true)
  n="\${n:-0}"
  if [ "$n" = "0" ]; then
    rm -f "$rec/$id.touched" "$rec/$id.installer" 2>/dev/null || true
    rm -f "$tmp_t" "$tmp_s" "$tmp_i" "$declared" || true
    return 0
  fi
  printf '%s\\n%s\\n%s\\n' "$repo" "$script" "$flags" > "$tmp_i"
  _ctak_write_records() {
    mkdir -p "$rec" && cp "$tmp_s" "$rec/$id.touched" && cp "$tmp_i" "$rec/$id.installer" && chmod a+r "$rec/$id.touched" "$rec/$id.installer"
  }
  if _ctak_write_records 2>/dev/null; then
    :
  elif declare -F elevate_run >/dev/null 2>&1 && elevate_run "mkdir -p $(printf '%q' "$rec") && cp $(printf '%q' "$tmp_s") $(printf '%q' "$rec/$id.touched") && cp $(printf '%q' "$tmp_i") $(printf '%q' "$rec/$id.installer") && chmod a+r $(printf '%q' "$rec/$id.touched") $(printf '%q' "$rec/$id.installer")"; then
    :
  else
    echo "WARNING: could not record the CloudTAK files $id changed in $rec" >&2
    rm -f "$tmp_t" "$tmp_s" "$tmp_i" "$declared" || true
    return 0
  fi
  echo "Recorded $n CloudTAK file(s) $id changed (restored and re-applied by the Marketplace pull helper): $(tr '\\n' ' ' < "$tmp_s")"
  rm -f "$tmp_t" "$tmp_s" "$tmp_i" "$declared" || true
  return 0
}

# Uninstall: put back the CloudTAK files only this plugin changed (another plugin's record
# keeps its shared files), then drop the record. git runs as the SSH user only.
marketplace_forget_plugin_touches() {
  local ct="$1" id="$2" rec rel other shared
  [ -n "$ct" ] && [ -n "$id" ] || return 0
  marketplace_safe_rel "$id" || return 0
  rec="$(marketplace_host_dir "$ct")/plugins"
  [ -e "$rec/$id.touched" ] || [ -e "$rec/$id.installer" ] || return 0
  if [ -f "$rec/$id.touched" ] && [ -d "$ct/.git" ] && command -v git >/dev/null 2>&1; then
    while IFS= read -r rel; do
      marketplace_safe_rel "$rel" || continue
      shared=0
      for other in "$rec"/*.touched "$(marketplace_host_dir "$ct")/external"/*.touched; do
        [ -f "$other" ] && [ "$other" != "$rec/$id.touched" ] || continue
        if grep -qxF -- "$rel" "$other"; then shared=1; break; fi
      done
      [ "$shared" = 0 ] || continue
      git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' diff --quiet HEAD -- "$rel" 2>/dev/null && continue
      if git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' restore --source=HEAD --worktree --staged -- "$rel" 2>/dev/null; then
        echo "Restored CloudTAK $rel (changed by $id)"
      fi
    done < "$rec/$id.touched"
  fi
  rm -f "$rec/$id.touched" "$rec/$id.installer" 2>/dev/null \\
    || { declare -F elevate_run >/dev/null 2>&1 && elevate_run "rm -f $(printf '%q' "$rec/$id.touched") $(printf '%q' "$rec/$id.installer")"; } \\
    || true
  return 0
}
`.trim();
}

/**
 * Host helper: refuse to pull over edits the Marketplace didn't make, restore the files it
 * did change (align list + each plugin's recorded list), git pull, re-run the plugin
 * installers that patch CloudTAK files, then re-align (#273).
 * Outside installers (infra-TAK) list the files they edit in _host/external/<name>.touched;
 * those edits are saved as a patch before the pull and put back after it (#357).
 * Written to cloudtak-marketplace-plugins/_host/wrap-git-pull.sh on every align.
 */
function marketplaceWrapGitPullScript() {
  const pathLines = MARKETPLACE_GIT_RESTORE_PATHS.map((p) => `  "${p}"`).join("\n");
  return `#!/usr/bin/env bash
# CloudTAK Marketplace: safe git pull for a checkout with plugin/align dirtied files.
# Usage: wrap-git-pull.sh [/path/to/CloudTAK] [git pull args...]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
HOST_DIR="$SCRIPT_DIR"
RESTORE_PATHS=(
${pathLines}
)

${ensureMarketplaceHostNpmDepsBash()}

resolve_cloudtak() {
  local cand
  if [ "$#" -ge 1 ] && [ -d "$1" ]; then
    cand="$1"
    if [ -d "$cand/.git" ] || [ -f "$cand/app/package.json" ] || [ -d "$cand/api" ]; then
      printf '%s\\n' "$cand"
      return 0
    fi
  fi
  cand="$(pwd -P)"
  while [ -n "$cand" ] && [ "$cand" != "/" ]; do
    if [ -d "$cand/.git" ] && { [ -f "$cand/app/package.json" ] || [ -d "$cand/api" ]; }; then
      printf '%s\\n' "$cand"
      return 0
    fi
    cand="$(dirname "$cand")"
  done
  cand="$(cd "$HOST_DIR/../.." 2>/dev/null && pwd -P || true)"
  if [ -n "$cand" ] && [ -d "$cand/.git" ]; then
    printf '%s\\n' "$cand"
    return 0
  fi
  return 1
}

CT=""
PULL_ARGS=()
if [ "$#" -ge 1 ] && [ -d "$1" ]; then
  CT="$(cd "$1" && pwd -P)"
  shift
  PULL_ARGS=("$@")
else
  PULL_ARGS=("$@")
  CT="$(resolve_cloudtak || true)"
fi
if [ -z "$CT" ] || [ ! -d "$CT/.git" ]; then
  echo "ERROR: CloudTAK git checkout not found. Pass the path: $0 /path/to/CloudTAK" >&2
  exit 1
fi

G() { git -C "$CT" -c safe.directory="$CT" -c safe.directory='*' "$@"; }
safe_rel() {
  case "$1" in ""|/*|*..*|-*) return 1 ;; esac
  printf '%s' "$1" | grep -qE '^[A-Za-z0-9._/@+-]+$'
}
RECORD_DIR="$HOST_DIR/plugins"
EXT_DIR="$HOST_DIR/external"
OURS_FILE="$(mktemp /tmp/ctak-wrap-ours.XXXXXX)"
EXT_WORK="$(mktemp -d /tmp/ctak-wrap-ext.XXXXXX)"
trap 'rm -f "$OURS_FILE"; rm -rf "$EXT_WORK"' EXIT
ext_name_ok() { printf '%s' "$1" | grep -qE '^[A-Za-z0-9._-]+$'; }

echo "CloudTAK: $CT"
# Files the Marketplace may change: the align list plus each plugin installer's record.
{
  printf '%s\\n' "\${RESTORE_PATHS[@]}"
  if [ -d "$RECORD_DIR" ]; then
    for rec in "$RECORD_DIR"/*.touched; do
      [ -f "$rec" ] || continue
      while IFS= read -r rel; do
        safe_rel "$rel" && printf '%s\\n' "$rel"
      done < "$rec"
    done
  fi
  # Files an outside installer (infra-TAK) edits: kept and put back after the pull.
  if [ -d "$EXT_DIR" ]; then
    for rec in "$EXT_DIR"/*.touched; do
      [ -f "$rec" ] && ext_name_ok "$(basename "$rec" .touched)" || continue
      while IFS= read -r rel || [ -n "$rel" ]; do
        safe_rel "$rel" && printf '%s\\n' "$rel"
      done < "$rec"
    done
  fi
} | sort -u > "$OURS_FILE"

# Never throw away an admin's own work: stop before touching anything.
FOREIGN=()
while IFS= read -r rel; do
  [ -n "$rel" ] || continue
  grep -qxF -- "$rel" "$OURS_FILE" || FOREIGN+=("$rel")
done < <(G diff --name-only HEAD -- 2>/dev/null || true)
if [ "\${#FOREIGN[@]}" -gt 0 ]; then
  echo "ERROR: these CloudTAK files have local changes the Marketplace didn't make:" >&2
  printf '  %s\\n' "\${FOREIGN[@]}" >&2
  echo "Nothing was changed. Commit or stash them (git stash), then run this again." >&2
  echo "If a Marketplace plugin changed them, reinstall that plugin from the Marketplace once so they are recorded." >&2
  echo "If another installer (infra-TAK) changed them, it lists them one per line in $EXT_DIR/<name>.touched." >&2
  exit 2
fi

# Save each outside installer's edits before the restore below removes them.
EXT_NAMES=()
if [ -d "$EXT_DIR" ]; then
  for rec in "$EXT_DIR"/*.touched; do
    [ -f "$rec" ] || continue
    name="$(basename "$rec" .touched)"
    ext_name_ok "$name" || continue
    : > "$EXT_WORK/$name.files"
    while IFS= read -r rel || [ -n "$rel" ]; do
      [ -n "$rel" ] && safe_rel "$rel" || continue
      G ls-files --error-unmatch -- "$rel" >/dev/null 2>&1 || continue
      printf '%s\\n' "$rel" >> "$EXT_WORK/$name.files"
    done < "$rec"
    [ -s "$EXT_WORK/$name.files" ] || continue
    ext_files=()
    while IFS= read -r rel; do ext_files+=("$rel"); done < "$EXT_WORK/$name.files"
    G diff --binary HEAD -- "\${ext_files[@]}" > "$EXT_WORK/$name.patch" 2>/dev/null || true
    [ -s "$EXT_WORK/$name.patch" ] || continue
    cp "$EXT_WORK/$name.patch" "$EXT_DIR/$name.patch" 2>/dev/null || true
    echo "Keeping $name's changes to \${#ext_files[@]} CloudTAK file(s)"
    EXT_NAMES+=("$name")
  done
fi

echo "Restoring marketplace-touched tracked files before pull"
while IFS= read -r rel; do
  [ -n "$rel" ] || continue
  G ls-files --error-unmatch -- "$rel" >/dev/null 2>&1 || continue
  G restore --source=HEAD --worktree --staged -- "$rel" 2>/dev/null \\
    || G checkout HEAD -- "$rel" 2>/dev/null \\
    || true
done < "$OURS_FILE"

HEAD_BEFORE="$(G rev-parse HEAD 2>/dev/null || true)"
echo "Pulling CloudTAK"
G pull \${PULL_ARGS[@]+"\${PULL_ARGS[@]}"}
HEAD_AFTER="$(G rev-parse HEAD 2>/dev/null || true)"
echo "MARKETPLACE_PULL_HEAD \${HEAD_BEFORE:-none} \${HEAD_AFTER:-none}"

FAILED_PLUGINS=()
# Put back each outside installer's edits first (plugin installers run on top of them).
for name in \${EXT_NAMES[@]+"\${EXT_NAMES[@]}"}; do
  patch="$EXT_WORK/$name.patch"
  ext_files=()
  while IFS= read -r rel; do ext_files+=("$rel"); done < "$EXT_WORK/$name.files"
  if G apply --whitespace=nowarn "$patch" 2>/dev/null; then
    echo "Re-applied $name's CloudTAK changes"
  elif G apply --3way --whitespace=nowarn "$patch" >/dev/null 2>&1; then
    G reset -q -- "\${ext_files[@]}" 2>/dev/null || true
    echo "Re-applied $name's CloudTAK changes (merged with the new CloudTAK)"
  else
    # Files that merged keep the edits; conflicted (or unapplied) ones go back to the new CloudTAK.
    conflicted=()
    while IFS= read -r rel; do
      [ -n "$rel" ] && conflicted+=("$rel")
    done < <(G diff --name-only --diff-filter=U -- 2>/dev/null || true)
    if [ "\${#conflicted[@]}" -eq 0 ]; then conflicted=("\${ext_files[@]}"); fi
    for rel in "\${conflicted[@]}"; do
      G checkout HEAD -- "$rel" 2>/dev/null || true
    done
    G reset -q -- "\${ext_files[@]}" 2>/dev/null || true
    echo "ERROR: $name's changes to these CloudTAK files don't apply to this CloudTAK version: \${conflicted[*]}. A copy is in $EXT_DIR/$name.patch. Run $name again to re-apply them before a rebuild." >&2
    FAILED_PLUGINS+=("$name")
  fi
done

# Re-apply each plugin's changes to CloudTAK files (the restore above removed them).
if [ -d "$RECORD_DIR" ]; then
  for inst in "$RECORD_DIR"/*.installer; do
    [ -f "$inst" ] || continue
    id="$(basename "$inst" .installer)"
    repo="$(sed -n 1p "$inst")"
    script="$(sed -n 2p "$inst")"
    flags=""
    for t in $(sed -n 3p "$inst"); do
      case "$t" in --no-build|--no-pull) flags="$flags $t" ;; esac
    done
    case "$script" in ""|/*|*..*) script="install.sh" ;; esac
    if [ -z "$repo" ] || [ ! -f "$repo/$script" ]; then
      echo "ERROR: $id's installer is missing ($repo/$script), so its CloudTAK changes were not re-applied. Reinstall $id from the Marketplace." >&2
      FAILED_PLUGINS+=("$id")
      continue
    fi
    echo "Re-applying $id's CloudTAK changes: bash $script$flags"
    before_dirty="$(G diff --name-only HEAD -- 2>/dev/null || true)"
    # shellcheck disable=SC2086
    if ( cd "$repo" && bash "./$script" $flags "$CT" ); then
      while IFS= read -r rel; do
        [ -n "$rel" ] && safe_rel "$rel" || continue
        printf '%s\\n' "$before_dirty" | grep -qxF -- "$rel" && continue
        grep -qxF -- "$rel" "$RECORD_DIR/$id.touched" 2>/dev/null && continue
        printf '%s\\n' "$rel" >> "$RECORD_DIR/$id.touched" 2>/dev/null || true
      done < <(G diff --name-only HEAD -- 2>/dev/null || true)
    else
      echo "ERROR: $id could not re-apply its changes to this CloudTAK version (its patch may not support it). Don't rebuild yet: update or uninstall $id from the Marketplace." >&2
      FAILED_PLUGINS+=("$id")
    fi
  done
fi
if [ -f "$CT/app/package-lock.json" ]; then
  G restore --source=HEAD --worktree --staged -- app/package-lock.json 2>/dev/null || true
fi

ALIGN_JS="$HOST_DIR/align.cjs"
if [ -f "$ALIGN_JS" ] && command -v node >/dev/null 2>&1; then
  echo "Re-aligning marketplace plugins after pull"
  node "$ALIGN_JS" "$CT" || echo "WARNING: align after pull failed; run a marketplace rebuild" >&2
elif [ -f "$ALIGN_JS" ]; then
  echo "WARNING: node not found; skip post-pull align. Run a marketplace rebuild to re-apply shields." >&2
fi

# After restoring app/package.json: drop leftover host pdfjs-dist when Rubber Sheet
# vendors PDF.js, or re-seed it only for legacy installs without lib/vendor/pdfjs.
ensure_marketplace_host_npm_deps "$CT"

if [ "\${#FAILED_PLUGINS[@]}" -gt 0 ]; then
  echo "ERROR: CloudTAK was pulled, but these plugins need attention before a rebuild: \${FAILED_PLUGINS[*]}" >&2
  exit 1
fi
echo "CloudTAK pulled and Marketplace plugins re-applied. Rebuild with ./cloudtak.sh update."
`.trim();
}

/**
 * Snapshot / restore API lint-sensitive files around align + rebuild (#146).
 * Keeps the first snapshot in a batch so a failed rebuild can put oxlintrc /
 * @ts-nocheck / plugin API TS back before later CloudTAK updates also fail.
 */
function marketplaceApiLintTreeGuardBash() {
  return `
marketplace_align_snapshot_dir() {
  printf '%s\\n' "$1/cloudtak-marketplace-plugins/_host/pre-align-snapshot"
}

marketplace_snapshot_api_lint_tree() {
  local ct="$1"
  local snap list f
  [ -n "$ct" ] && [ -d "$ct/api" ] || return 0
  snap=$(marketplace_align_snapshot_dir "$ct")
  if [ -f "$snap/.complete" ]; then
    echo "Keeping existing pre-align API lint snapshot"
    return 0
  fi
  rm -rf "$snap"
  mkdir -p "$snap"
  list="$snap/files.list"
  : > "$list"
  for f in api/.oxlintrc.json api/eslint.config.js; do
    [ -f "$ct/$f" ] && printf '%s\\n' "$f" >> "$list"
  done
  if [ -d "$ct/api/stateless/routes" ] || [ -d "$ct/api/stateless/lib" ] || [ -d "$ct/api/stateful/lib" ] || [ -d "$ct/api/test" ]; then
    (
      cd "$ct" || exit 0
      find api/stateless/routes api/stateless/lib api/stateful/lib api/test -type f -name '*.ts' 2>/dev/null
    ) | head -n 800 >> "$list" || true
  fi
  if [ ! -s "$list" ]; then
    touch "$snap/.complete"
    return 0
  fi
  if tar -C "$ct" -cf "$snap/tree.tar" -T "$list" 2>/dev/null; then
    touch "$snap/.complete"
    echo "Saved pre-align API lint snapshot ($snap)"
  else
    echo "WARNING: could not snapshot API lint tree before align" >&2
    rm -rf "$snap"
  fi
  return 0
}

marketplace_restore_api_lint_tree() {
  local ct="$1"
  local snap
  [ -n "$ct" ] || return 0
  snap=$(marketplace_align_snapshot_dir "$ct")
  [ -f "$snap/tree.tar" ] || return 0
  echo "Restoring API lint tree from pre-align snapshot (so a failed rebuild cannot poison later jobs)"
  if tar -C "$ct" -xf "$snap/tree.tar" 2>/dev/null; then
    echo "Restored API lint tree from $snap"
  elif declare -F elevate_run >/dev/null 2>&1; then
    elevate_run "tar -C $(printf '%q' "$ct") -xf $(printf '%q' "$snap/tree.tar")" 2>/dev/null \\
      && echo "Restored API lint tree from $snap (elevated)" \\
      || echo "WARNING: could not restore API lint snapshot" >&2
  else
    echo "WARNING: could not restore API lint snapshot" >&2
  fi
  rm -rf "$snap"
  return 0
}

marketplace_clear_api_lint_tree_snapshot() {
  local ct="$1"
  local snap
  [ -n "$ct" ] || return 0
  snap=$(marketplace_align_snapshot_dir "$ct")
  rm -rf "$snap"
  return 0
}

# Run CloudTAK API lint against the aligned host tree before an expensive no-cache
# rebuild. On failure: name the file/plugin, restore the pre-align snapshot, abort (#146).
marketplace_api_lint_preflight() {
  local ct="$1"
  local svc="\${2:-api}"
  local log="/tmp/ctak-api-lint-preflight.\$\$.log"
  local ec=0 hit plugin rel
  [ -n "$ct" ] && [ -d "$ct/api" ] || return 0
  echo "=== CloudTAK rebuild: API lint preflight (abort before no-cache build if this fails) ==="

  _ctak_run_api_lint() {
    local cmd
    cmd=$(cat <<'EOS'
set -e
host_api=/host-api
for d in stateless stateful common test; do
  if [ -d "$host_api/$d" ]; then
    rm -rf "/home/etl/api/$d"
    cp -a "$host_api/$d" "/home/etl/api/$d"
  fi
done
for f in .oxlintrc.json eslint.config.js package.json; do
  [ -f "$host_api/$f" ] && cp -a "$host_api/$f" "/home/etl/api/$f"
done
cd /home/etl/api && npm run lint
EOS
)
    if declare -F docker_cli >/dev/null 2>&1 && declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; then
      ( cd "$ct" && docker_cli compose run --rm --no-deps -u 0 \\
        -v "$ct/api:/host-api:ro" \\
        --entrypoint sh \\
        "$svc" -c "$cmd" ) >"$log" 2>&1
      return $?
    fi
    if declare -F docker_cli >/dev/null 2>&1; then
      if ( cd "$ct" && docker_cli compose run --rm --no-deps -u 0 \\
        -v "$ct/api:/host-api:ro" \\
        --entrypoint sh \\
        "$svc" -c "$cmd" ) >"$log" 2>&1; then
        return 0
      fi
      # Fall through to docker run with the built api image if compose run fails.
    fi
    if declare -F docker_cli >/dev/null 2>&1; then
      local img
      img=$(cd "$ct" && docker_cli compose images -q "$svc" 2>/dev/null | head -n 1 || true)
      if [ -n "$img" ]; then
        docker_cli run --rm -u 0 \\
          -v "$ct/api:/host-api:ro" \\
          --entrypoint sh \\
          "$img" -c "$cmd" >"$log" 2>&1
        return $?
      fi
    fi
    if [ -d "$ct/api/node_modules" ] && command -v npm >/dev/null 2>&1; then
      ( cd "$ct/api" && npm run lint ) >"$log" 2>&1
      return $?
    fi
    echo "WARNING: could not run API lint preflight (no docker image / host node_modules); continuing to rebuild" >&2
    rm -f "$log" || true
    return 0
  }

  set +e
  _ctak_run_api_lint
  ec=$?
  set -e
  if [ "$ec" -eq 0 ]; then
    echo "API lint preflight passed"
    rm -f "$log" || true
    return 0
  fi
  if [ -f "$log" ]; then
    cat "$log" || true
  fi
  hit=$(grep -Eo 'api/(stateless|stateful|common|test)/[A-Za-z0-9._/-]+\\.ts' "$log" 2>/dev/null | head -n 1 || true)
  if [ -z "$hit" ]; then
    hit=$(grep -Eo '(stateless|stateful|common|test)/[A-Za-z0-9._/-]+\\.ts' "$log" 2>/dev/null | head -n 1 || true)
    [ -n "$hit" ] && hit="api/\$hit"
  fi
  plugin=""
  rel="\${hit#api/}"
  case "\$rel" in
    *replay*) plugin="replay" ;;
    */plugin-*.ts) plugin=\$(basename "\$rel" .ts | sed 's/^plugin-//') ;;
    *)
      base=\$(basename "\$rel" .ts)
      plugin=\$(printf '%s' "\$base" | sed 's/-sync\$//')
      ;;
  esac
  if [ -n "$hit" ] && [ -n "$plugin" ]; then
    echo "ERROR: API lint preflight failed in \$hit (plugin: \$plugin). Nothing was rebuilt." >&2
    echo "Uninstall \$plugin or install a release that supports this CloudTAK / passes stock OXLint, then retry." >&2
  else
    echo "ERROR: API lint preflight failed. Nothing was rebuilt." >&2
  fi
  marketplace_restore_api_lint_tree "$ct" || true
  rm -f "$log" || true
  return 1
}
`.trim();
}

/** Bash helpers: keep app/package-lock.json clean; refresh _host/wrap-git-pull.sh. */
function pluginMarketplaceGitHygieneBash() {
  const wrap = marketplaceWrapGitPullScript();
  if (wrap.includes("CTAK_WRAP_GIT_PULL")) {
    throw new Error("wrap-git-pull script contains the heredoc delimiter");
  }
  return `
${ensureMarketplaceHostNpmDepsBash()}
${marketplaceApiLintTreeGuardBash()}
${marketplacePluginRecordBash()}

restore_marketplace_package_lock() {
  local ct="$1"
  [ -n "$ct" ] && [ -d "$ct/.git" ] || return 0
  command -v git >/dev/null 2>&1 || return 0
  [ -f "$ct/app/package-lock.json" ] || return 0
  if git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' diff --quiet -- app/package-lock.json 2>/dev/null \\
    && git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' diff --quiet --cached -- app/package-lock.json 2>/dev/null; then
    return 0
  fi
  echo "Restoring CloudTAK app/package-lock.json (keep host lock clean between updates)"
  if git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' restore --worktree --staged -- app/package-lock.json 2>/dev/null; then
    return 0
  fi
  if git -C "$ct" -c safe.directory="$ct" -c safe.directory='*' checkout HEAD -- app/package-lock.json 2>/dev/null; then
    return 0
  fi
  if declare -F elevate_run >/dev/null 2>&1; then
    elevate_run "git -C $(printf '%q' "$ct") -c safe.directory=$(printf '%q' "$ct") -c safe.directory='*' restore --worktree --staged -- app/package-lock.json" 2>/dev/null \\
      || elevate_run "git -C $(printf '%q' "$ct") -c safe.directory=$(printf '%q' "$ct") -c safe.directory='*' checkout HEAD -- app/package-lock.json" 2>/dev/null \\
      || true
  fi
  return 0
}

ensure_marketplace_git_pull_wrap() {
  local ct="$1"
  local align_script="$2"
  local stack="" host_dir tmp_wrap
  [ -n "$ct" ] || return 0
  host_dir=$(marketplace_host_dir "$ct")
  stack="\${host_dir%/cloudtak-marketplace-plugins/_host}"
  tmp_wrap="$(mktemp /tmp/ctak-wrap-git-pull.XXXXXX)"
  cat <<'CTAK_WRAP_GIT_PULL' > "$tmp_wrap"
${wrap}
CTAK_WRAP_GIT_PULL
  install_wrap() {
    mkdir -p "$host_dir"
    cp "$tmp_wrap" "$host_dir/wrap-git-pull.sh"
    chmod a+rx "$host_dir/wrap-git-pull.sh" 2>/dev/null || true
    if [ -n "$align_script" ] && [ -f "$align_script" ]; then
      cp "$align_script" "$host_dir/align.cjs"
      chmod a+r "$host_dir/align.cjs" 2>/dev/null || true
    fi
  }
  if install_wrap 2>/dev/null; then
    echo "Installed marketplace git pull helper: $stack/cloudtak-marketplace-plugins/_host/wrap-git-pull.sh"
  elif declare -F elevate_run >/dev/null 2>&1; then
    local elev_cmd
    elev_cmd="mkdir -p $(printf '%q' "$host_dir") && cp $(printf '%q' "$tmp_wrap") $(printf '%q' "$host_dir/wrap-git-pull.sh") && chmod a+rx $(printf '%q' "$host_dir/wrap-git-pull.sh")"
    if [ -n "$align_script" ] && [ -f "$align_script" ]; then
      elev_cmd="$elev_cmd && cp $(printf '%q' "$align_script") $(printf '%q' "$host_dir/align.cjs") && chmod a+r $(printf '%q' "$host_dir/align.cjs")"
    fi
    if elevate_run "$elev_cmd"; then
      echo "Installed marketplace git pull helper: $stack/cloudtak-marketplace-plugins/_host/wrap-git-pull.sh"
    else
      echo "WARNING: could not install cloudtak-marketplace-plugins/_host/wrap-git-pull.sh" >&2
    fi
  else
    echo "WARNING: could not install cloudtak-marketplace-plugins/_host/wrap-git-pull.sh" >&2
  fi
  rm -f "$tmp_wrap" || true
  if [ -f "$host_dir/wrap-git-pull.sh" ]; then
    echo "To update CloudTAK, run $host_dir/wrap-git-pull.sh before ./cloudtak.sh update (a plain ./cloudtak.sh update stops at git pull)."
  fi
  return 0
}
`.trim();
}

function pluginHostAlignRunnerBash() {
  const js = fs.readFileSync(path.join(__dirname, "cloudtakMarketplace.align.js"), "utf8");
  if (js.includes("\nCTAK_PLUGIN_ALIGN_JS\n")) {
    throw new Error("plugin align script contains the heredoc delimiter");
  }
  return `
${pluginMarketplaceGitHygieneBash()}
align_plugins_to_host() {
  local ct="$1"
  [ -n "$ct" ] || return 0
  # Rubber Sheet: drop host pdfjs-dist when vendored; legacy installs still get it seeded.
  ensure_marketplace_host_npm_deps "$ct"
  if [ -f "$ct/app/package.json" ] && [ -d "$ct/app/src" ] && [ -d "$ct/app/plugins" ]; then
    :
  elif [ -d "$ct/api/web/src" ] && [ -d "$ct/api/web/plugins" ]; then
    :
  else
    restore_marketplace_package_lock "$ct"
    return 0
  fi
  local script="/tmp/ctak-marketplace-align.cjs"
  cat <<'CTAK_PLUGIN_ALIGN_JS' > "$script"
${js}
CTAK_PLUGIN_ALIGN_JS
  chmod a+r "$script" 2>/dev/null || true
  # Plugin server routes under api/ must pass CloudTAK 13.124+ OXLint themselves.
  # Align strips leftover @ts-nocheck; out-of-range installed plugins keep OXLint ignores (#146).
  marketplace_snapshot_api_lint_tree "$ct"
  echo "Aligning marketplace plugins to the installed CloudTAK API"
  if command -v node >/dev/null 2>&1; then
    if declare -F run_as_writer >/dev/null 2>&1; then
      if run_as_writer "command -v node >/dev/null 2>&1 && node $(printf '%q' "$script") $(printf '%q' "$ct")"; then
        ensure_marketplace_git_pull_wrap "$ct" "$script"
        restore_marketplace_package_lock "$ct"
        ensure_marketplace_host_npm_deps "$ct"
        return 0
      fi
      echo "Plugin owner has no usable node; aligning via elevated node/docker"
    else
      node "$script" "$ct"
      ensure_marketplace_git_pull_wrap "$ct" "$script"
      restore_marketplace_package_lock "$ct"
      ensure_marketplace_host_npm_deps "$ct"
      return 0
    fi
  fi
  # Host may lack node in PATH while privileged/root still has it (common after SSH user switch).
  if declare -F elevate_run >/dev/null 2>&1; then
    if elevate_run "command -v node >/dev/null 2>&1 && node $(printf '%q' "$script") $(printf '%q' "$ct")"; then
      ensure_marketplace_git_pull_wrap "$ct" "$script"
      restore_marketplace_package_lock "$ct"
      ensure_marketplace_host_npm_deps "$ct"
      return 0
    fi
  fi
  # Prefer docker_cli. On infra-TAK, broker denies \`docker run -v /home\`; use compose run.
  if declare -F docker_cli >/dev/null 2>&1 && resolve_docker_bin; then
    if declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; then
      echo "Aligning plugin files via docker compose run (infra-TAK)"
      local svc="\${CTAK_COMPOSE_SERVICE:-api}"
      if ( cd "$ct" && docker_cli compose run --rm --no-deps -u 0 \\
        -v "$ct:$ct" \\
        -v "$script:/align.cjs:ro" \\
        --entrypoint node \\
        "$svc" \\
        /align.cjs "$ct" ); then
        ensure_marketplace_git_pull_wrap "$ct" "$script"
        restore_marketplace_package_lock "$ct"
        ensure_marketplace_host_npm_deps "$ct"
        return 0
      fi
      echo "WARNING: docker compose align failed; trying node image via compose" >&2
    else
      echo "Aligning plugin files via docker (root)"
      if docker_cli run --rm -u 0 \\
        -v "$ct:$ct" \\
        -v "$script:/align.cjs:ro" \\
        node:22-alpine \\
        node /align.cjs "$ct"; then
        ensure_marketplace_git_pull_wrap "$ct" "$script"
        restore_marketplace_package_lock "$ct"
        ensure_marketplace_host_npm_deps "$ct"
        return 0
      fi
    fi
  fi
  if command -v docker >/dev/null 2>&1 && ! { declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; }; then
    echo "Aligning plugin files via docker (root)"
    docker run --rm -u 0 \\
      -v "$ct:$ct" \\
      -v "$script:/align.cjs:ro" \\
      node:22-alpine \\
      node /align.cjs "$ct"
    ensure_marketplace_git_pull_wrap "$ct" "$script"
    restore_marketplace_package_lock "$ct"
    ensure_marketplace_host_npm_deps "$ct"
    return 0
  fi
  echo "WARNING: skipped plugin API alignment; node and docker are unavailable" >&2
  ensure_marketplace_git_pull_wrap "$ct" "$script"
  restore_marketplace_package_lock "$ct"
  ensure_marketplace_host_npm_deps "$ct"
  return 0
}
`.trim();
}

function pluginPatchRunnerBash() {
  const js = fs.readFileSync(path.join(__dirname, "cloudtakMarketplace.patch.js"), "utf8");
  if (js.includes("\nCTAK_PLUGIN_PATCH_JS\n")) {
    throw new Error("plugin patch script contains the heredoc delimiter");
  }
  return `
apply_plugin_patches() {
  local ct="$1"
  local repo="$2"
  local tried_runtime=0
  [ -n "$ct" ] && [ -n "$repo" ] && [ -d "$ct" ] && [ -d "$repo" ] || return 0
  local script="/tmp/ctak-marketplace-patch.cjs"
  cat <<'CTAK_PLUGIN_PATCH_JS' > "$script"
${js}
CTAK_PLUGIN_PATCH_JS
  chmod a+r "$script" 2>/dev/null || true
  echo "Applying plugin patches onto this CloudTAK checkout"
  if command -v node >/dev/null 2>&1; then
    if declare -F run_as_writer >/dev/null 2>&1; then
      tried_runtime=1
      if run_as_writer "command -v node >/dev/null 2>&1 && node $(printf '%q' "$script") $(printf '%q' "$repo") $(printf '%q' "$ct")"; then
        return 0
      fi
      echo "Plugin owner has no usable node; applying patches via elevated node/docker"
    else
      tried_runtime=1
      node "$script" "$repo" "$ct"
      return 0
    fi
  fi
  if declare -F elevate_run >/dev/null 2>&1; then
    tried_runtime=1
    if elevate_run "command -v node >/dev/null 2>&1 && node $(printf '%q' "$script") $(printf '%q' "$repo") $(printf '%q' "$ct")"; then
      return 0
    fi
  fi
  if declare -F docker_cli >/dev/null 2>&1 && resolve_docker_bin; then
    tried_runtime=1
    if declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; then
      echo "Applying plugin patches via docker compose run (infra-TAK)"
      local svc="\${CTAK_COMPOSE_SERVICE:-api}"
      if ( cd "$ct" && docker_cli compose run --rm --no-deps -u 0 \\
        -v "$ct:$ct" \\
        -v "$repo:$repo" \\
        -v "$script:/patch.cjs:ro" \\
        --entrypoint node \\
        "$svc" \\
        /patch.cjs "$repo" "$ct" ); then
        return 0
      fi
    else
      echo "Applying plugin patches via docker (root)"
      if docker_cli run --rm -u 0 \\
        -v "$ct:$ct" \\
        -v "$repo:$repo" \\
        -v "$script:/patch.cjs:ro" \\
        node:22-alpine \\
        node /patch.cjs "$repo" "$ct"; then
        return 0
      fi
    fi
  fi
  if command -v docker >/dev/null 2>&1 && ! { declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; }; then
    tried_runtime=1
    echo "Applying plugin patches via docker (root)"
    if docker run --rm -u 0 \\
      -v "$ct:$ct" \\
      -v "$repo:$repo" \\
      -v "$script:/patch.cjs:ro" \\
      node:22-alpine \\
      node /patch.cjs "$repo" "$ct"; then
      return 0
    fi
  fi
  if [ "$tried_runtime" = 1 ]; then
    echo "ERROR: plugin patches failed under elevated node/docker (see patch errors above)" >&2
  else
    echo "ERROR: cannot apply plugin patches; node and docker are unavailable" >&2
  fi
  return 1
}
`.trim();
}

function installRemoteScript(ct, plugin, options = {}) {
  const dest = plugin.web.dest;
  const source = plugin.web.source === "." ? "." : plugin.web.source;
  const routes = plugin.routes ? plugin.routes.source : "";
  const excludes = (plugin.exclude || []).join("\n");
  const installScript = normalizeInstallScript(plugin.installScript || "");
  const repoName = repoBasename(plugin.repo) || plugin.id;
  const runtime = pluginRuntimeHints(plugin);
  const apiSvc = String((options && options.composeService) || "api").trim() || "api";
  const cspSpec = cspSpecText(plugin);
  return `
set -euo pipefail
CT=${ssh.shellQuote(ct)}
ID=${ssh.shellQuote(plugin.id)}
REPO=${ssh.shellQuote(plugin.repo)}
REF=${ssh.shellQuote(plugin.ref)}
DEST=${ssh.shellQuote(dest)}
SRC=${ssh.shellQuote(source)}
ROUTES=${ssh.shellQuote(routes)}
INSTALL=${ssh.shellQuote(installScript)}
WANT=${ssh.shellQuote(repoName)}
COMPOSE_FILE_HINT=${ssh.shellQuote(runtime.composeFile)}
COMPOSE_SVC_HINT=${ssh.shellQuote(runtime.composeService)}
SIDECAR_DIR_HINT=${ssh.shellQuote(runtime.sidecarDir)}
SIDECAR_PORT_HINT=${ssh.shellQuote(runtime.sidecarPort)}
CT_COMPOSE_SVC=${ssh.shellQuote(apiSvc)}
CACHE="$HOME/.cache/cloudtak-marketplace/$ID"
mkdir -p "$(dirname "$CACHE")"
git_ok() {
  git -c "safe.directory=$CACHE" -c safe.directory=* "$@"
}
reset_cache() {
  rm -rf "$CACHE" 2>/dev/null || true
  if [ -e "$CACHE" ]; then
    if declare -F elevate_run >/dev/null 2>&1; then
      elevate_run "rm -rf $(printf '%q' "$CACHE")" || true
    else
      "\${CTAK_PRIV:-sudo}" -n rm -rf "$CACHE" 2>/dev/null || true
    fi
  fi
  if [ -e "$CACHE" ]; then
    echo "ERROR: cannot replace plugin cache $CACHE (owned by another user)." >&2
    exit 1
  fi
}

${checkoutPreflightBash()}
${pluginLayoutBash()}
${pluginPrivilegeBash({ composeService: apiSvc })}
${pluginRemoveBash()}
${pluginMarketplaceGitHygieneBash()}
require_cloudtak_checkout "$CT"
WEB_REL=$(cloudtak_web_rel "$CT")
PLUGIN_ROOT="$CT/$WEB_REL/plugins"
echo "CloudTAK plugin directory: $PLUGIN_ROOT"
reclaim_cloudtak_plugin_paths || true

can_write_plugins() {
  local plugins="$PLUGIN_ROOT"
  local parent d
  parent=$(dirname "$plugins")
  [ -d "$parent" ] && [ -w "$parent" ] || return 1
  if [ -d "$plugins" ] && [ ! -w "$plugins" ]; then return 1; fi
  if [ -e "$plugins/$DEST" ] && [ ! -w "$plugins/$DEST" ]; then return 1; fi
  # install.sh (Replay etc.) also writes routes, api/*/lib, and api/test.
  for d in \
    "$CT/api/stateless/routes" \
    "$CT/api/stateless/lib" \
    "$CT/api/stateful/lib" \
    "$CT/api/test"
  do
    if [ -d "$d" ] && [ ! -w "$d" ]; then return 1; fi
  done
  return 0
}

run_as_writer() {
  local cmd="$1"
  local owner
  owner=$(cloudtak_owner)
  # Prefer elevation whenever privilege/docker works — root leftovers are common after SSH user changes.
  if ! can_write_plugins; then
    echo "Plugin paths not fully writable by $(id -un) (CloudTAK owner: $owner); elevating"
    if elevate_run "$cmd"; then
      return 0
    fi
    echo "ERROR: cannot write $PLUGIN_ROOT as $(id -un), even with \${CTAK_PRIV:-sudo}/docker elevation. Ask your admin to enable marketplace installs (checkout owner: $owner)." >&2
    exit 1
  fi
  if bash -lc "$cmd"; then
    return 0
  fi
  echo "Direct write failed; retrying with elevation"
  if elevate_run "$cmd"; then
    return 0
  fi
  echo "ERROR: cannot write $PLUGIN_ROOT as $(id -un), even with \${CTAK_PRIV:-sudo}/docker elevation. Ask your admin to enable marketplace installs (checkout owner: $owner)." >&2
  exit 1
}

echo "Fetching latest plugin source"
echo "Cloning $REPO ($REF)"
reset_cache
clone_err=$(mktemp)
if ! GIT_TERMINAL_PROMPT=0 git_ok clone --quiet --depth 1 --single-branch --branch "$REF" "$REPO" "$CACHE" 2>"$clone_err"; then
  err=$(cat "$clone_err" 2>/dev/null || true)
  rm -f "$clone_err"
  if printf '%s' "$err" | grep -qiE 'Repository not found|could not read Username|Authentication failed|Permission denied \\(publickey\\)|remote: Not Found'; then
    echo "ERROR: plugin repository not found or not accessible: $REPO" >&2
  elif [ -n "$err" ]; then
    printf 'ERROR: %s\\n' "$err" >&2
  else
    echo "ERROR: git clone failed for $REPO" >&2
  fi
  exit 1
fi
rm -f "$clone_err"
REPO_DIR="$CACHE"
SHA=$(git_ok -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || true)
echo "Plugin source $REPO_DIR @ $SHA"

TARGET="$PLUGIN_ROOT/$DEST"
case "$TARGET" in
  */app/plugins/$DEST|*/api/web/plugins/$DEST) ;;
  *) echo "Refusing dest $TARGET" >&2; exit 1 ;;
esac
# install.sh plugins (Replay) delete and copy only after their own patch check.
# Do not rm the installed tree first: a version rejection must leave it in place.

# Numeric CloudTAK compare. Prints -1, 0, or 1. Patterns match parsePluginCloudtakRange.
ct_ver_cmp() {
  local a="$1" b="$2"
  a="\${a#v}"; a="\${a#V}"; b="\${b#v}"; b="\${b#V}"
  a="\${a%%-*}"; b="\${b%%-*}"
  a="\${a%%+*}"; b="\${b%%+*}"
  local IFS=.
  local -a aa bb
  read -r -a aa <<< "$a"
  read -r -a bb <<< "$b"
  local i na nb
  for i in 0 1 2 3 4 5; do
    na="\${aa[$i]:-0}"
    nb="\${bb[$i]:-0}"
    na="\${na%%[^0-9]*}"
    nb="\${nb%%[^0-9]*}"
    na="\${na:-0}"
    nb="\${nb:-0}"
    if [ "$((10#$na))" -lt "$((10#$nb))" ]; then echo -1; return 0; fi
    if [ "$((10#$na))" -gt "$((10#$nb))" ]; then echo 1; return 0; fi
  done
  echo 0
}

plugin_cloudtak_range() {
  local sh="$1" line vers
  [ -f "$sh" ] || return 1
  line=$(grep -E -m1 -i 'supported CloudTAK:[[:space:]]*v?[0-9]+([.][0-9]+)*[[:space:]]+through[[:space:]]+v?[0-9]+([.][0-9]+)*|supports CloudTAK[[:space:]]+v?[0-9]+([.][0-9]+)*[[:space:]]*-[[:space:]]*v?[0-9]+([.][0-9]+)*' "$sh" || true)
  [ -n "$line" ] || return 1
  vers=$(printf '%s\n' "$line" | grep -oE 'v?[0-9]+([.][0-9]+)*' | head -n 2 | sed 's/^v//')
  [ "$(printf '%s\n' "$vers" | wc -l | tr -d '[:space:]')" -ge 2 ] || return 1
  printf '%s\n' "$vers"
}

cloudtak_checkout_version() {
  local f v found=""
  for f in "$CT/package.json" "$CT/app/package.json" "$CT/api/package.json"; do
    [ -f "$f" ] || continue
    v=$(sed -n '1,80s/.*"version"[[:space:]]*:[[:space:]]*"\\([0-9][0-9A-Za-z.+-]*\\)".*/\\1/p' "$f" | head -n 1)
    [ -n "$v" ] || continue
    if [ -z "$found" ]; then
      found="$v"
    elif [ "$found" != "$v" ]; then
      echo "WARNING: CloudTAK version files disagree ($found vs $v); not blocking install on the declared range" >&2
      return 1
    fi
  done
  [ -n "$found" ] || return 1
  printf '%s\n' "$found"
}

refuse_if_cloudtak_outside_plugin_range() {
  local sh="$1" range_text min max host cmp_min cmp_max
  if range_text=$(plugin_cloudtak_range "$sh"); then
    min=$(printf '%s\n' "$range_text" | sed -n '1p')
    max=$(printf '%s\n' "$range_text" | sed -n '2p')
  else
    # Minimum only (no upper limit): MIN_CLOUDTAK= or a "Minimum CloudTAK: vX" line.
    min=$(grep -E -m1 -i '^[[:space:]]*(export[[:space:]]+)?MIN_CLOUDTAK=|Minimum CloudTAK:' "$sh" | grep -oE '[0-9]+([.][0-9]+)*' | head -n 1 || true)
    max=""
  fi
  [ -n "$min" ] || return 0
  host=$(cloudtak_checkout_version) || return 0
  cmp_min=$(ct_ver_cmp "$host" "$min")
  cmp_max=0
  [ -z "$max" ] || cmp_max=$(ct_ver_cmp "$host" "$max")
  if [ -z "$max" ] && [ "$cmp_min" -lt 0 ]; then
    echo "ERROR: $ID supports CloudTAK v$min or newer; this checkout is v$host." >&2
    echo "Nothing was changed. The plugin patches were not applied." >&2
    exit 1
  fi
  if [ -z "$max" ]; then
    echo "CloudTAK v$host meets the plugin's minimum v$min"
    return 0
  fi
  if [ "$cmp_min" -lt 0 ] || [ "$cmp_max" -gt 0 ]; then
    echo "ERROR: $ID supports CloudTAK v$min - v$max; this checkout is v$host." >&2
    echo "Nothing was changed. The plugin patches were not applied." >&2
    echo "Install a plugin release that supports CloudTAK v$host, or use a CloudTAK version from v$min through v$max." >&2
    exit 1
  fi
  echo "CloudTAK v$host is inside the plugin's declared range v$min - v$max"
}

# Permission denied elevates once. A patch or version rejection is not a write
# failure: do not retry sudo/docker and do not ask to enable marketplace installs.
run_plugin_install() {
  local cmd="$1"
  local log="$REPO_DIR/.marketplace-install.log"
  local owner kind
  owner=$(cloudtak_owner)
  : > "$log" 2>/dev/null || true
  classify_install_log() {
    [ -f "$log" ] || { echo other; return 0; }
    if grep -qiE 'patch does not apply|Nothing was changed|supports CloudTAK|likely diverged|require CloudTAK' "$log"; then
      echo compat
      return 0
    fi
    if grep -qiE 'Permission denied|Operation not permitted' "$log"; then
      echo perm
      return 0
    fi
    echo other
  }
  report_compat() {
    echo "ERROR: required plugin patch does not apply, or this CloudTAK checkout is outside the plugin's supported range. Nothing was changed. This is not a marketplace permissions problem." >&2
    grep -E 'ERROR:|Nothing was changed|supports CloudTAK|likely diverged' "$log" >&2 || true
    exit 1
  }
  if ! can_write_plugins; then
    echo "Plugin paths not fully writable by $(id -un) (CloudTAK owner: $owner); elevating"
    if elevate_run "$cmd"; then return 0; fi
    kind=$(classify_install_log)
    if [ "$kind" = compat ]; then report_compat; fi
    echo "ERROR: cannot write $PLUGIN_ROOT as $(id -un), even with \${CTAK_PRIV:-sudo}/docker elevation. Ask your admin to enable marketplace installs (checkout owner: $owner)." >&2
    exit 1
  fi
  if bash -lc "$cmd"; then return 0; fi
  kind=$(classify_install_log)
  if [ "$kind" = compat ]; then report_compat; fi
  if [ "$kind" = perm ]; then
    echo "Direct write failed (permission denied); retrying with elevation"
    if elevate_run "$cmd"; then return 0; fi
    kind=$(classify_install_log)
    if [ "$kind" = compat ]; then report_compat; fi
    echo "ERROR: cannot write $PLUGIN_ROOT as $(id -un), even with \${CTAK_PRIV:-sudo}/docker elevation. Ask your admin to enable marketplace installs (checkout owner: $owner)." >&2
    exit 1
  fi
  echo "ERROR: install.sh failed. Output did not show a permissions error, so sudo and docker were not used. This is not a marketplace permissions problem." >&2
  grep -E 'ERROR:' "$log" >&2 || true
  exit 1
}

# Generic layouts, in order:
# 1) repo install.sh (pass --no-build / --no-pull only if that script documents them)
# 2) optional catalog installer
# 3) copy web files from catalog source, plugin/, or repo root; copy server/*.ts routes if present
${pluginPatchRunnerBash()}
# Which tracked CloudTAK files were already changed, so the installer's own edits can be
# recorded for the Marketplace pull helper (#273).
TOUCH_BEFORE="$(mktemp /tmp/ctak-touch-before.XXXXXX)"
marketplace_dirty_snapshot "$CT" > "$TOUCH_BEFORE" || true
TOUCH_SCRIPT=""
TOUCH_FLAGS=""
if [ -f "$REPO_DIR/install.sh" ]; then
  refuse_if_cloudtak_outside_plugin_range "$REPO_DIR/install.sh"
  flags=""
  if grep -q -- '--no-build' "$REPO_DIR/install.sh"; then flags="$flags --no-build"; fi
  if grep -q -- '--no-pull' "$REPO_DIR/install.sh"; then flags="$flags --no-pull"; fi
  TOUCH_SCRIPT="install.sh"
  TOUCH_FLAGS="$flags"
  echo "Found install.sh; running: bash ./install.sh$flags $CT"
  chmod +x "$REPO_DIR/install.sh" 2>/dev/null || true
  # Exit with install.sh status. Elevation retries only on Permission denied.
  # A prior always-exit-0 wrapper left half-copied Replay installs as takwerx.
  cat > "$REPO_DIR/.ctak-run-install.sh" <<'EOS'
#!/bin/bash
set +e
repo="$1"
ct="$2"
shift 2
cd "$repo" || exit 1
bash ./install.sh "$@" "$ct" >"$repo/.marketplace-install.log" 2>&1
ec=$?
cat "$repo/.marketplace-install.log"
echo "$ec" > "$repo/.marketplace-install-status"
exit "$ec"
EOS
  chmod a+rX "$REPO_DIR/.ctak-run-install.sh" 2>/dev/null || true
  run_plugin_install "bash $(printf '%q' "$REPO_DIR/.ctak-run-install.sh") $(printf '%q' "$REPO_DIR") $(printf '%q' "$CT")$flags"
  install_ec=1
  if [ -f "$REPO_DIR/.marketplace-install-status" ]; then
    install_ec=$(tr -cd '0-9' < "$REPO_DIR/.marketplace-install-status" || echo 1)
  fi
  rm -f "$REPO_DIR/.ctak-run-install.sh" "$REPO_DIR/.marketplace-install-status" || true
  if [ "$install_ec" != 0 ] && [ -f "$REPO_DIR/.marketplace-install.log" ] && grep -qiE 'patch does not apply|Nothing was changed|supports CloudTAK' "$REPO_DIR/.marketplace-install.log"; then
    echo "ERROR: required plugin patch does not apply. The drifted patch applicator was not run, so core CloudTAK files were left unchanged." >&2
    exit 1
  fi
  if [ "$install_ec" != 0 ] && [ ! -d "$TARGET" ] && [ ! -e "$CT/api/web/plugins/$DEST" ]; then
    echo "ERROR: install.sh failed before plugin files were copied" >&2
    exit 1
  fi
  # Drifted apply is only for a copy that landed while git apply --check failed
  # on offsets. A clean "patch does not apply / nothing was changed" rejection
  # exits above and must not partially rewrite core files such as atlas-database.ts.
  if [ "$install_ec" != 0 ]; then
    if [ -d "$TARGET" ] && find "$REPO_DIR" -name '*.patch' -not -path '*/node_modules/*' -print -quit | grep -q .; then
      echo "install.sh exited $install_ec; applying patches that did not match this CloudTAK checkout"
      apply_plugin_patches "$CT" "$REPO_DIR"
    else
      echo "ERROR: install.sh failed" >&2
      exit 1
    fi
  fi
elif [ -n "$INSTALL" ]; then
  echo "Clearing previous plugin files at $TARGET"
  run_as_writer "rm -rf $(printf '%q' "$TARGET")"
  echo "Running installer: cd $REPO_DIR && bash $INSTALL $CT"
  TOUCH_SCRIPT="$INSTALL"
  run_as_writer "cd $(printf '%q' "$REPO_DIR") && bash $INSTALL $(printf '%q' "$CT")"
else
  echo "Clearing previous plugin files at $TARGET"
  run_as_writer "rm -rf $(printf '%q' "$TARGET")"
  WEBSRC="$REPO_DIR"
  if [ "$SRC" != "." ] && [ -d "$REPO_DIR/$SRC" ]; then
    WEBSRC="$REPO_DIR/$SRC"
    echo "Using catalog web source $SRC"
  elif [ -d "$REPO_DIR/plugin" ]; then
    WEBSRC="$REPO_DIR/plugin"
    echo "Detected plugin/ web layout"
  elif [ -f "$REPO_DIR/index.ts" ] || [ -f "$REPO_DIR/index.js" ]; then
    WEBSRC="$REPO_DIR"
    echo "Detected repo-root web layout"
  else
    echo "Missing web source in $REPO_DIR" >&2
    exit 1
  fi
  TARGET="$PLUGIN_ROOT/$DEST"
  case "$TARGET" in
    */app/plugins/$DEST|*/api/web/plugins/$DEST) ;;
    *) echo "Refusing dest $TARGET" >&2; exit 1 ;;
  esac
  echo "Copying plugin files to $TARGET"
  run_as_writer "mkdir -p $(printf '%q' "$TARGET") && cp -a $(printf '%q' "$WEBSRC")/. $(printf '%q' "$TARGET")/"
  cat <<'EXCL' > /tmp/ctak-marketplace-excludes-$ID
${excludes}
EXCL
  if [ -s /tmp/ctak-marketplace-excludes-$ID ]; then
    while IFS= read -r pat; do
      [ -n "$pat" ] || continue
      base=$(echo "$pat" | sed 's#^\\*\\*/##' | sed 's#/$##')
      run_as_writer "rm -rf $(printf '%q' "$TARGET/$base")" || true
    done < /tmp/ctak-marketplace-excludes-$ID
  fi
  ROUTES_DIR=""
  if [ -n "$ROUTES" ] && [ -d "$REPO_DIR/$ROUTES" ]; then
    ROUTES_DIR="$REPO_DIR/$ROUTES"
  elif [ -d "$REPO_DIR/server" ] && ls "$REPO_DIR/server"/*.ts >/dev/null 2>&1; then
    ROUTES_DIR="$REPO_DIR/server"
  fi
  if [ -n "$ROUTES_DIR" ]; then
    echo "Copying route files from $ROUTES_DIR"
    run_as_writer "mkdir -p $(printf '%q' "$CT/api/stateless/routes") && cp -a $(printf '%q' "$ROUTES_DIR")/*.ts $(printf '%q' "$CT/api/stateless/routes")/" || true
    for _rf in "$ROUTES_DIR"/*.ts; do
      [ -f "$_rf" ] || continue
      printf 'ROUTE_FILE %s\\n' "$(basename "$_rf")"
    done
  fi
fi

# Plugin install.sh may npm-install into app/ and dirty the lock; clear it before align/rebuild.
restore_marketplace_package_lock "$CT"
if [ -n "$TOUCH_SCRIPT" ]; then
  marketplace_record_plugin_touches "$CT" "$ID" "$REPO_DIR" "$TOUCH_SCRIPT" "$TOUCH_FLAGS" "$TOUCH_BEFORE" || true
fi
rm -f "$TOUCH_BEFORE" || true

# Plugin install.sh scripts written for CloudTAK before 13.102 copy into api/web/plugins.
if [ "$WEB_REL" = "app" ] && [ -e "$CT/api/web/plugins/$DEST" ] && [ ! -e "$PLUGIN_ROOT/$DEST" ]; then
  echo "Moving $DEST from api/web/plugins to app/plugins (CloudTAK 13.102+)"
  run_as_writer "mkdir -p $(printf '%q' "$PLUGIN_ROOT") && mv $(printf '%q' "$CT/api/web/plugins/$DEST") $(printf '%q' "$PLUGIN_ROOT/$DEST")"
fi
# The host scan lists the first copy it finds (app/plugins first). An older copy of this
# plugin in any other plugin root would be shown instead of the one just installed
# (e.g. an old 0.1.4-ccso copy, #177), so clear every other root once this install exists.
if [ -e "$PLUGIN_ROOT/$DEST" ]; then
  for _root in app/plugins api/web/plugins api/web/src/plugins app/src/plugins; do
    [ "$CT/$_root" = "$PLUGIN_ROOT" ] && continue
    [ -e "$CT/$_root/$DEST" ] || continue
    # A same-named CloudTAK core plugin (14.5+ app/src/plugins/<name>) is not a leftover.
    ctak_is_core_path "$CT/$_root/$DEST" && continue
    echo "Removing leftover $_root/$DEST"
    if ! remove_plugin_tree "$CT/$_root/$DEST"; then
      echo "WARNING: leftover $CT/$_root/$DEST could not be removed; continuing because $PLUGIN_ROOT/$DEST is installed" >&2
    fi
  done
fi

# Official CloudTAK sample: index.ts at dest root, Vue/TS/assets in lib/.
# Some catalog repos ship those ./lib/ imports with a flat tree; nest siblings into lib/.
# Also drop .git so it is not copied into the api image build context.
cat <<'NORM' > "$REPO_DIR/.ctak-normalize-plugin.sh"
${flatSampleLibNormalizeBash()}
NORM
chmod a+rX "$REPO_DIR/.ctak-normalize-plugin.sh" 2>/dev/null || true
run_as_writer "sh $(printf '%q' "$REPO_DIR/.ctak-normalize-plugin.sh") $(printf '%q' "$TARGET")"
rm -f "$REPO_DIR/.ctak-normalize-plugin.sh" || true

# Plugin unit/srv tests are not shipped in the CloudTAK image path and often trip
# host eslint (Replay copies api/test/replay-*.ts). Drop them before align/rebuild.
strip_marketplace_plugin_tests() {
  local ct="$1"
  local f removed=0
  [ -n "$ct" ] && [ -d "$ct/api/test" ] || return 0
  shopt -s nullglob
  for f in "$ct"/api/test/replay*.ts "$ct"/api/test/replay*.js; do
    [ -e "$f" ] || continue
    if declare -F run_as_writer >/dev/null 2>&1; then
      run_as_writer "rm -f $(printf '%q' "$f")" || true
    else
      rm -f "$f" || true
    fi
    if [ ! -e "$f" ]; then
      echo "Removed plugin test from image build: $f"
    fi
  done
  shopt -u nullglob
  return 0
}
strip_marketplace_plugin_tests "$CT"

# Root SSH into a takwerx-owned tree: re-apply ownership after the copy.
reclaim_cloudtak_plugin_paths || true

# Match plugin calls and imports to this CloudTAK checkout before vue-tsc.
# Applies to every plugin already on disk, not only the one being installed.
${pluginHostAlignRunnerBash()}
# On failure after align, put API lint files back so later jobs are not poisoned (#146).
_ctak_install_ok=0
_ctak_install_cleanup() {
  if [ "\${_ctak_install_ok:-0}" = "1" ]; then return 0; fi
  marketplace_restore_api_lint_tree "$CT" || true
}
trap '_ctak_install_cleanup' EXIT
align_plugins_to_host "$CT"

cat <<'RUNTIME' > "$REPO_DIR/.ctak-runtime-plugin.sh"
${pluginRuntimeExtrasBash()}
RUNTIME
chmod a+rX "$REPO_DIR/.ctak-runtime-plugin.sh" 2>/dev/null || true
bash "$REPO_DIR/.ctak-runtime-plugin.sh" "$CT" "$REPO_DIR" "$ID" "$COMPOSE_FILE_HINT" "$COMPOSE_SVC_HINT" "$SIDECAR_DIR_HINT" "$SIDECAR_PORT_HINT"
rm -f "$REPO_DIR/.ctak-runtime-plugin.sh" || true

${pluginCspBash()}
cat <<'CSPSPEC' > /tmp/ctak-csp-$ID.spec
${cspSpec}
CSPSPEC
# Write CSP overlay now; recreate api once with the deferred CloudTAK rebuild (#146).
apply_plugin_csp "$ID" "$CT" "$CT_COMPOSE_SVC" /tmp/ctak-csp-$ID.spec "" 1
rm -f /tmp/ctak-csp-$ID.spec || true
_ctak_install_ok=1
trap - EXIT
printf 'INSTALL_SHA %s\\n' "$SHA"
`.trim();
}

/** Route basenames a plugin may have copied into api/stateless/routes (beyond plugin-$id.ts). */
function guessPluginRouteFiles(pluginId, dest, extra) {
  const files = [];
  const add = (name) => {
    const f = String(name || "").trim();
    if (/^[A-Za-z0-9._-]+\.ts$/.test(f) && !files.includes(f)) files.push(f);
  };
  for (const f of extra || []) add(f);
  const id = String(pluginId || "").trim();
  const destName = String(dest || "").trim();
  for (const key of [id, destName]) {
    if (!key) continue;
    add(`plugin-${key}.ts`);
    add(`${key}-sync.ts`);
    add(`${key}.ts`);
  }
  return files;
}

/** Compose service names a plugin runs (catalog composeService + sidecar services, or what the install recorded). */
function pluginComposeServices(plugin, row) {
  const out = [];
  const add = (v) => {
    const s = String(v || "").trim();
    if (s && !out.includes(s)) out.push(s);
  };
  if (plugin) {
    add(plugin.composeService);
    for (const sc of Array.isArray(plugin.sidecars) ? plugin.sidecars : []) if (sc && typeof sc === "object") add(sc.service);
  }
  for (const svc of (row && Array.isArray(row.composeServices) && row.composeServices) || []) add(svc);
  return out;
}

function uninstallRemoteScript(ct, dest, routeFiles, pluginId, options = {}) {
  const destName = String(dest || "").trim();
  const id = String(pluginId || "").trim();
  const files = guessPluginRouteFiles(id || destName, destName, routeFiles);
  const routeRm = files
    .map((f) => `remove_plugin_tree "$CT/api/stateless/routes/${f}" || true`)
    .join("\n");
  const apiSvc = String((options && options.composeService) || "api").trim() || "api";
  // The plugin's own compose services (catalog composeService / sidecars), safe names only.
  const pluginSvcs = (Array.isArray(options && options.pluginServices) ? options.pluginServices : [])
    .map((x) => String(x || "").trim())
    .filter((x) => /^[A-Za-z0-9._-]+$/.test(x));
  // Catalog source, so a half-installed plugin whose clone cache is gone still gets its own
  // install.sh --remove (#293). https only; anything else is ignored.
  const srcRepo = /^https:\/\/[^\s'"`$\\]+$/i.test(String((options && options.repo) || "")) ? String(options.repo) : "";
  const srcRef = /^[A-Za-z0-9._/-]+$/.test(String((options && options.ref) || "")) ? String(options.ref) : "main";
  return `
set -euo pipefail
CT=${ssh.shellQuote(ct)}
SRC_REPO=${ssh.shellQuote(srcRepo)}
SRC_REF=${ssh.shellQuote(srcRef)}
PLUGIN_SVCS=${ssh.shellQuote(pluginSvcs.join(" "))}
DEST=${ssh.shellQuote(dest)}
ID=${ssh.shellQuote(id)}
CT_COMPOSE_SVC=${ssh.shellQuote(apiSvc)}
if [ -z "$ID" ]; then ID="$DEST"; fi
${checkoutPreflightBash()}
${pluginLayoutBash()}
${pluginPrivilegeBash({ composeService: apiSvc })}
require_cloudtak_checkout "$CT"
WEB_REL=$(cloudtak_web_rel "$CT")
PLUGIN_ROOT="$CT/$WEB_REL/plugins"
echo "CloudTAK plugin directory: $PLUGIN_ROOT (also clearing legacy api/web paths)"
reclaim_cloudtak_plugin_paths || true
${pluginRemoveBash()}
${pluginRuntimeCleanupBash()}
${pluginCspBash()}
${marketplacePluginRecordBash()}
# Remove every server/*.ts this plugin copied into api/stateless/routes (e.g. d4h-sync.ts),
# not only plugin-$ID.ts. Read the install cache before it is wiped.
remove_plugin_copied_routes() {
  local root="$1"
  local f base
  [ -n "$root" ] && [ -d "$root/server" ] || return 0
  for f in "$root"/server/*.ts; do
    [ -f "$f" ] || continue
    base=$(basename "$f")
    echo "Removing plugin route $base"
    remove_plugin_tree "$CT/api/stateless/routes/$base" || true
  done
}
# install.sh --remove reverses the plugin's patches to CloudTAK core files. When a file changed
# since (Replay: Marketplace drift repair edited hub/cots), it prints "could not cleanly reverse
# <file>" and leaves the plugin's wiring behind, which breaks the next CloudTAK build. Put those
# files back to the checkout's committed version. git runs only as the checkout owner: root must
# never run git in a repo someone else owns (its config can run programs).
restore_unreversed_core_files() {
  local log="$1" rel tmp real ct_real
  [ -s "$log" ] || return 0
  ct_real=$(cd "$CT" && pwd -P) || return 0
  for rel in $(grep -oE 'could not cleanly reverse [A-Za-z0-9._/-]+' "$log" | awk '{print $NF}' | sort -u); do
    case "$rel" in /*|*..*) continue ;; esac
    if [ ! -f "$CT/$rel" ] || [ -L "$CT/$rel" ]; then continue; fi
    real=$(cd "$(dirname "$CT/$rel")" 2>/dev/null && pwd -P) || continue
    case "$real/" in "$ct_real"/*) ;; *) continue ;; esac
    if [ ! -O "$CT/.git" ] || ! command -v git >/dev/null 2>&1; then
      echo "WARNING: $rel still has the plugin's changes. Restore it (git checkout HEAD -- $rel in the CloudTAK folder), then rebuild." >&2
      continue
    fi
    tmp=$(mktemp /tmp/ctak-core-restore.XXXXXX) || continue
    if git -C "$CT" show "HEAD:$rel" > "$tmp" 2>/dev/null; then
      if cat "$tmp" > "$CT/$rel" 2>/dev/null \\
        || { declare -F elevate_run >/dev/null 2>&1 && elevate_run "cat $(printf '%q' "$tmp") > $(printf '%q' "$real/$(basename "$rel")")"; }; then
        echo "Restored CloudTAK core file $rel from git (the plugin could not reverse its changes)"
      else
        echo "WARNING: could not restore $rel. Restore it from git by hand, then rebuild." >&2
      fi
    else
      echo "WARNING: $rel is not in the CloudTAK git checkout. Remove the plugin's changes by hand." >&2
    fi
    rm -f "$tmp"
  done
}
UNINSTALL_FAILED=0
if [ -n "$ID" ]; then
  cleanup_plugin_runtime "$ID" "$CT" "$PLUGIN_SVCS" || true
  # Overlay update only; api recreate happens with the deferred CloudTAK rebuild (#146).
  apply_plugin_csp "$ID" "$CT" "$CT_COMPOSE_SVC" "" 1 1 || true
  CACHE="$HOME/.cache/cloudtak-marketplace/$ID"
  # A failed install's rollback deletes the clone cache, which left files the plugin's
  # install.sh copied (Replay: api/ files) with nothing to remove them (#293). Fetch it again.
  if [ ! -e "$CACHE" ] && [ -n "$SRC_REPO" ] && command -v git >/dev/null 2>&1; then
    echo "Fetching plugin source $SRC_REPO ($SRC_REF) for its own uninstall"
    mkdir -p "$(dirname "$CACHE")" 2>/dev/null || true
    if ! GIT_TERMINAL_PROMPT=0 git -c safe.directory='*' clone --quiet --depth 1 --single-branch --branch "$SRC_REF" "$SRC_REPO" "$CACHE" >/dev/null 2>&1; then
      echo "WARNING: could not fetch $SRC_REPO; files its install.sh copied may be left behind." >&2
      rm -rf "$CACHE" 2>/dev/null || true
    fi
  fi
  remove_plugin_copied_routes "$CACHE"
  if [ -f "$CACHE/install.sh" ] && grep -q -- '--remove' "$CACHE/install.sh"; then
    flags="--remove"
    if grep -q -- '--no-build' "$CACHE/install.sh"; then flags="$flags --no-build"; fi
    echo "Found install.sh; running: bash ./install.sh $flags $CT"
    REMOVE_LOG=$(mktemp /tmp/ctak-plugin-remove.XXXXXX)
    {
      if declare -F elevate_run >/dev/null 2>&1; then
        elevate_run "cd $(printf '%q' "$CACHE") && bash ./install.sh $flags $(printf '%q' "$CT")" || echo "install.sh --remove did not finish cleanly"
      else
        ( cd "$CACHE" && bash ./install.sh $flags "$CT" ) || echo "install.sh --remove did not finish cleanly"
      fi
    } 2>&1 | tee "$REMOVE_LOG"
    restore_unreversed_core_files "$REMOVE_LOG"
    rm -f "$REMOVE_LOG"
  fi
  rm -rf "$HOME/.cache/cloudtak-marketplace/$ID" 2>/dev/null || true
  if [ -e "$HOME/.cache/cloudtak-marketplace/$ID" ] && declare -F elevate_run >/dev/null 2>&1; then
    elevate_run "rm -rf $(printf '%q' "$HOME/.cache/cloudtak-marketplace/$ID")" || true
  fi
  rm -f /tmp/ctak-marketplace-excludes-$ID || true
fi
# Always clear both CloudTAK 13.102+ (app/plugins) and pre-13.102 (api/web/plugins) layouts,
# plus src/ mirrors — do not stop after the first path.
if ! remove_plugin_dest_all_layouts "$DEST"; then
  UNINSTALL_FAILED=1
fi
${routeRm}
# Final verification: nothing left under either layout for this dest.
for leftover in \\
  "$CT/app/plugins/$DEST" \\
  "$CT/api/web/plugins/$DEST" \\
  "$CT/app/src/plugins/$DEST" \\
  "$CT/api/web/src/plugins/$DEST"
do
  if ctak_is_core_path "$leftover"; then continue; fi
  if [ -e "$leftover" ] || [ -L "$leftover" ]; then
    echo "ERROR: plugin path still present after uninstall: $leftover" >&2
    UNINSTALL_FAILED=1
  fi
done
if [ "$UNINSTALL_FAILED" -ne 0 ]; then
  echo "ERROR: uninstall did not fully clear $DEST from app/plugins and api/web/plugins" >&2
  exit 1
fi
marketplace_forget_plugin_touches "$CT" "$ID" || true
echo UNINSTALL_OK
`.trim();
}

/**
 * Source of the Replay healers in cloudtakMarketplace.patch.js, for the rebuild runner below.
 * One implementation, so the runner, the align script and patch.js cannot drift apart.
 */
function replayHealersSource() {
  const healers = require("./cloudtakMarketplace.patch");
  return [
    healers.replayPluginPresent,
    healers.repairOrphanedHubReplay,
    healers.repairOrphanedCotsReplay,
    healers.repairOrphanedLocalReplay,
    healers.repairReplayDriftArtifacts,
  ]
    .map((fn) => fn.toString())
    .join("\n");
}

function hubReplayRepairRunnerBash() {
  // repairReplayDriftArtifacts (patch.js source), run before every rebuild (elevated when
  // needed) so root-owned leftovers from a prior docker elevate still get fixed. With Replay
  // gone it strips Replay's leftover wiring from hub/cots/local instead of adding it back.
  return `
repair_replay_hub_orphan() {
  local ct="\$1"
  [ -n "\$ct" ] && [ -d "\$ct" ] || return 0
  local script="/tmp/ctak-repair-hub-replay.cjs"
  cat <<'CTAK_REPAIR_HUB_JS' > "\$script"
const fs = require("fs");
const path = require("path");
const ct = process.argv[2];
${replayHealersSource()}
const notes = repairReplayDriftArtifacts(ct);
if (notes.length) notes.forEach((n) => console.log("Repaired " + n));
else console.log("Replay drift artifacts ok (hub/cots)");
CTAK_REPAIR_HUB_JS
  chmod a+r "\$script" 2>/dev/null || true
  echo "=== CloudTAK rebuild: repairing Replay drift artifacts (hub/cots) ==="
  if command -v node >/dev/null 2>&1 && node "\$script" "\$ct"; then
    return 0
  fi
  if declare -F elevate_run >/dev/null 2>&1; then
    if elevate_run "command -v node >/dev/null 2>&1 && node \$(printf '%q' "\$script") \$(printf '%q' "\$ct")"; then
      return 0
    fi
  fi
  if declare -F docker_cli >/dev/null 2>&1 && resolve_docker_bin; then
    local svc="\${CTAK_COMPOSE_SERVICE:-api}"
    if declare -F marketplace_is_infratak >/dev/null 2>&1 && marketplace_is_infratak; then
      ( cd "\$ct" && docker_cli compose run --rm --no-deps -u 0 \\
        -v "\$ct:\$ct" -v "\$script:/repair.cjs:ro" --entrypoint node "\$svc" /repair.cjs "\$ct" ) && return 0
    elif docker_cli run --rm -u 0 -v "\$ct:\$ct" -v "\$script:/repair.cjs:ro" node:22-alpine node /repair.cjs "\$ct"; then
      return 0
    fi
  fi
  echo "WARNING: could not repair Replay hub/cots drift; API lint may still fail" >&2
  return 0
}
`.trim();
}

function rebuildRemoteScript(ct, service) {
  const svc = service || "api";
  return `
set -euo pipefail
CT=${ssh.shellQuote(ct)}
SVC=${ssh.shellQuote(svc)}
${checkoutPreflightBash()}
${pluginPrivilegeBash({ composeService: svc })}
require_cloudtak_checkout "$CT"
cd "$CT"
# Prefer fixed marketplace-helper rebuild (narrow sudoers). Fall back to docker compose.
ensure_marketplace_sudoers || true
${hubReplayRepairRunnerBash()}
repair_replay_hub_orphan "$CT" || true
# A plugin copied earlier can still fail vue-tsc and block this rebuild.
${pluginHostAlignRunnerBash()}
echo "=== CloudTAK rebuild: aligning marketplace plugins ==="
align_plugins_to_host "$CT"
repair_replay_hub_orphan "$CT" || true
marketplace_rebuild_fail() {
  echo "CloudTAK rebuild failed; restoring API lint tree so later jobs are not poisoned" >&2
  marketplace_restore_api_lint_tree "$CT" || true
  exit 1
}
if ! marketplace_api_lint_preflight "$CT" "$SVC"; then
  marketplace_rebuild_fail
fi
echo "=== CloudTAK rebuild: docker compose build --no-cache (live output below) ==="
if marketplace_helper_run rebuild "$CT" "$SVC"; then
  echo "CloudTAK image build finished (marketplace-helper)."
  echo "Waiting for $SVC to be running"
  n=0
  while [ "$n" -lt 90 ]; do
    n=$((n+1))
    fmt=$(docker compose ps "$SVC" --format '{{.State}} {{.Health}}' 2>/dev/null || true)
    if [ -z "$fmt" ]; then
      fmt=$(docker compose ps "$SVC" 2>/dev/null | tail -n +2 || true)
    fi
    echo "  $SVC status: $fmt"
    low=$(printf '%s' "$fmt" | tr '[:upper:]' '[:lower:]')
    state=$(printf '%s' "$low" | awk '{print $1}')
    health=$(printf '%s' "$low" | awk '{print $2}')
    if [ "$state" = "running" ] && [ "$health" != "starting" ]; then
      echo "Container $SVC is running"
      break
    fi
    if printf '%s' "$low" | grep -qE '(^|[[:space:]])running([[:space:]]|$)|[[:space:]]up[[:space:]]|\\(healthy\\)'; then
      if ! printf '%s' "$low" | grep -qE 'restarting|starting|exited|dead|created|paused'; then
        echo "Container $SVC is running"
        break
      fi
    fi
    if [ "$n" -ge 90 ]; then
      echo "Timed out waiting for $SVC to be running" >&2
      marketplace_rebuild_fail
    fi
    sleep 2
  done
  marketplace_clear_api_lint_tree_snapshot "$CT"
  echo REBUILD_OK
  echo "Removing unused Docker images"
  docker image prune -f || true
  exit 0
fi
# Fallback: honour COMPOSE_FILE from .env (infra-TAK overlays) instead of hard-coding -f pairs.
# infra-TAK (gh261) writes absolute paths under the checkout; Portal pins relative marketplace.yml.
COMPOSE_ARGS=()
_ct_abs=$(pwd -P 2>/dev/null || pwd)
if [ -f .env ]; then
  _cf=$(grep -E '^[[:space:]]*COMPOSE_FILE=' .env | tail -n 1 | cut -d= -f2- || true)
  _cf=$(printf '%s' "\$_cf" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"\$//' -e "s/^'//" -e "s/'\$//")
  if [ -n "\$_cf" ]; then
    IFS=':' read -r -a _cffiles <<< "\$_cf"
    for _f in "\${_cffiles[@]}"; do
      [ -n "\$_f" ] || continue
      case "\$_f" in *..*) echo "Refusing compose file path: \$_f" >&2; exit 1 ;; esac
      case "\$_f" in
        "\$_ct_abs"/*) _f="\${_f#\$_ct_abs/}" ;;
        "$CT"/*) _f="\${_f#$CT/}" ;;
      esac
      case "\$_f" in
        /*) echo "Refusing compose file outside CloudTAK checkout: \$_f" >&2; exit 1 ;;
      esac
      [ -f "\$_f" ] || { echo "COMPOSE_FILE entry missing: \$_f" >&2; exit 1; }
      COMPOSE_ARGS+=(-f "\$_f")
    done
    echo "Using COMPOSE_FILE from .env"
  fi
fi
if [ "\${#COMPOSE_ARGS[@]}" -eq 0 ]; then
  CF=""
  if [ -f docker-compose.yml ]; then CF=docker-compose.yml
  elif [ -f docker-compose.yaml ]; then CF=docker-compose.yaml
  elif [ -f compose.yml ]; then CF=compose.yml
  elif [ -f compose.yaml ]; then CF=compose.yaml
  else echo "No compose file in $CT" >&2; exit 1
  fi
  COMPOSE_ARGS=(-f "$CF")
  if [ -f docker-compose.marketplace.yml ]; then
    COMPOSE_ARGS+=(-f docker-compose.marketplace.yml)
    echo "Using marketplace CSP overlay"
  fi
fi
export BUILDKIT_PROGRESS=plain
export COMPOSE_ANSI=never
export COMPOSE_PROGRESS=plain
export DOCKER_BUILDKIT=1
# docker() is shadowed by pluginPrivilegeBash to use $CTAK_PRIV docker when needed.
# Line-buffer through stdbuf/tee so the Portal job log keeps advancing during long RUN steps
# (npm install / vue-tsc) instead of looking silenced until the step finishes.
${dockerPullRetryBash()}
cloudtak_data_zip_prefetch "$CT" "\${COMPOSE_ARGS[@]}"
set -o pipefail
set +e
docker_compose_with_pull_retry docker compose --progress=plain "\${COMPOSE_ARGS[@]}" build --no-cache \${CTAK_DATA_ZIP_ARGS[@]+"\${CTAK_DATA_ZIP_ARGS[@]}"} "$SVC"
build_ec=$?
set -e
cloudtak_data_zip_cleanup "$CT"
if [ "$build_ec" -ne 0 ]; then
  marketplace_rebuild_fail
fi
echo "CloudTAK image build finished."
echo "=== CloudTAK rebuild: recreating containers ==="
set +e
docker_compose_with_pull_retry docker compose --progress=plain "\${COMPOSE_ARGS[@]}" up -d --force-recreate "$SVC"
up_ec=$?
set -e
if [ "$up_ec" -ne 0 ]; then
  marketplace_rebuild_fail
fi
echo "CloudTAK container recreate finished."
echo "Waiting for $SVC to be running"
n=0
while [ "$n" -lt 90 ]; do
  n=$((n+1))
  fmt=$(docker compose "\${COMPOSE_ARGS[@]}" ps "$SVC" --format '{{.State}} {{.Health}}' 2>/dev/null || true)
  if [ -z "$fmt" ]; then
    fmt=$(docker compose "\${COMPOSE_ARGS[@]}" ps "$SVC" 2>/dev/null | tail -n +2 || true)
  fi
  echo "  $SVC status: $fmt"
  low=$(printf '%s' "$fmt" | tr '[:upper:]' '[:lower:]')
  state=$(printf '%s' "$low" | awk '{print $1}')
  health=$(printf '%s' "$low" | awk '{print $2}')
  if [ "$state" = "running" ] && [ "$health" != "starting" ]; then
    echo "Container $SVC is running"
    break
  fi
  if printf '%s' "$low" | grep -qE '(^|[[:space:]])running([[:space:]]|$)|[[:space:]]up[[:space:]]|\\(healthy\\)'; then
    if ! printf '%s' "$low" | grep -qE 'restarting|starting|exited|dead|created|paused'; then
      echo "Container $SVC is running"
      break
    fi
  fi
  if [ "$n" -ge 90 ]; then
    echo "Timed out waiting for $SVC to be running" >&2
    marketplace_rebuild_fail
  fi
  sleep 2
done
marketplace_clear_api_lint_tree_snapshot "$CT"
echo REBUILD_OK
echo "Removing unused Docker images"
docker image prune -f || true
`.trim();
}

/** Run a large remote bash script via SFTP + exec (avoids ARG_MAX). */
/** True once a job ran an SSH script on the CloudTAK host (install, align, rebuild). */
let _hostScriptRan = false;

async function runLoggedScript(jobIds, script, timeoutMs) {
  _hostScriptRan = true;
  const ids = (Array.isArray(jobIds) ? jobIds : [jobIds]).filter(Boolean);
  const log = (line) => ids.forEach((id) => appendJobLog(id, line));
  let streamed = false;
  const result = await ssh.runBashScript(script, timeoutMs, (line) => {
    streamed = true;
    log(line);
  });
  if (!streamed) {
    if (result.stdout) {
      String(result.stdout)
        .split("\n")
        .forEach((line) => log(line));
    }
    if (!result.ok && result.stderr) {
      String(result.stderr)
        .split("\n")
        .forEach((line) => log(line));
    }
  }
  if (result.cancelled || _cancelRequested) {
    throw cancelledError();
  }
  if (!result.ok) {
    throw new Error(result.message || "SSH command failed");
  }
  return result;
}

/**
 * For takwerx (infra-TAK): stage marketplace-helper source on the host over SFTP
 * so install scripts can auto-deploy without embedding the file in bash argv.
 */
async function stageMarketplaceHelperSource(jobIds) {
  if (!isTakwerxMarketplaceUser()) return { ok: true, skipped: true };
  const ids = (Array.isArray(jobIds) ? jobIds : [jobIds]).filter(Boolean);
  const log = (line) => ids.forEach((id) => appendJobLog(id, line));
  let source;
  try {
    source = takSshSvc.readMarketplaceHelperSource();
  } catch (err) {
    log(`elevate: could not read marketplace helper source: ${err && err.message ? err.message : err}`);
    return { ok: false, message: err && err.message ? err.message : String(err) };
  }
  log(`Staging marketplace helper source at ${MARKETPLACE_HELPER_STAGED_SRC}`);
  const up = await ssh.uploadUtf8(MARKETPLACE_HELPER_STAGED_SRC, source, 60000);
  if (!up.ok) {
    log(`elevate: failed to stage marketplace helper: ${up.message || "upload failed"}`);
    return up;
  }
  return { ok: true };
}

/** Bash: print infra-TAK's CloudTAK API file through the helper's `cloudtak-api` verb (fails closed). */
function infratakApiConnectionScript() {
  return `
set +e
${pluginPrivilegeBash({ composeService: ssh.resolvedComposeService() || "api" })}
[ -x "$CTAK_MARKETPLACE_HELPER" ] || { echo CTAK_API_IMPORT_NONE; exit 0; }
out=$("$CTAK_PRIV" -n "$CTAK_MARKETPLACE_HELPER" cloudtak-api 2>/dev/null)
if [ -z "$out" ] && [ -n "\${CTAK_SUDO_PASS:-}" ]; then
  out=$(ctak_pass_priv "$CTAK_MARKETPLACE_HELPER" cloudtak-api 2>/dev/null)
fi
[ -n "$out" ] || { echo CTAK_API_IMPORT_NONE; exit 0; }
printf 'CTAK_API_JSON_BEGIN\\n%s\\nCTAK_API_JSON_END\\n' "$out"
`.trim();
}

/** Parse the helper's cloudtak-api output. Returns { url, token } or null. */
function parseInfratakApiConnection(stdout) {
  const m = String(stdout || "").match(/^CTAK_API_JSON_BEGIN\r?\n([\s\S]*?)\r?\nCTAK_API_JSON_END$/m);
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch (_) {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const url = trimTrailingSlashes(String(data.url || "").trim());
  const token = String(data.token || "").trim().replace(/^Bearer\s+/i, "");
  if (!/^https?:\/\/[^\s]+$/i.test(url) || !/^etl\.[A-Za-z0-9._-]+$/.test(token)) return null;
  return { url, token };
}

function trimTrailingSlashes(s) {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end -= 1;
  return s.slice(0, end);
}

const INFRATAK_IMPORT_RETRY_MS = 10 * 60 * 1000;
let _infratakImportAt = 0;

/**
 * infra-TAK writes /etc/infratak/cloudtak-api.json and the helper (v7+) prints it.
 * When no API token is saved and SSH is set up, read it once (throttled) and save the
 * URL and token the same way a pasted token is saved. The token is never logged or
 * returned. Any failure leaves settings unchanged. Returns { imported }.
 */
async function importInfratakApiConnection({ force = false } = {}) {
  if (cloudtakApi.isConfigured()) return { imported: false };
  if (!ssh.getConnectConfig()) return { imported: false };
  if (!force && Date.now() - _infratakImportAt < INFRATAK_IMPORT_RETRY_MS) return { imported: false };
  _infratakImportAt = Date.now();
  try {
    const res = await ssh.runBashScript(infratakApiConnectionScript(), 30000);
    const parsed = parseInfratakApiConnection(res && res.stdout);
    if (!parsed) return { imported: false };
    const current = settingsSvc.getSettings() || {};
    settingsSvc.saveSettings({ ...current, CLOUDTAK_API_URL: parsed.url });
    try {
      cloudtakApi.saveToken(parsed.token);
    } catch (err) {
      settingsSvc.saveSettings(current);
      return { imported: false };
    }
    return { imported: true };
  } catch (_) {
    return { imported: false };
  }
}

function resetInfratakImportThrottle() {
  _infratakImportAt = 0;
}

/** True when the host scan shows this catalog plugin's files on the CloudTAK checkout. */
/**
 * API-only plugins have no server routes, so a `plugin-<id>.ts` / `plugin-<dest>.ts` still in
 * api/stateless/routes is left from an older SSH install (LiveWX before v4). CloudTAK keeps
 * compiling it and a CloudTAK upgrade can break the build on it. Returns those file names.
 */
function staleHostRoutes(plugin) {
  if (!plugin || cloudtakBundle.installPath(plugin) !== "api") return [];
  const scan = store.readScanCache();
  const files = (scan && Array.isArray(scan.routeFiles) ? scan.routeFiles : []).map((f) => String(f || ""));
  const want = new Set(
    [plugin.id, plugin.web && plugin.web.dest]
      .map((k) => String(k || "").trim().toLowerCase())
      .filter(Boolean)
      .map((k) => `plugin-${k}.ts`)
  );
  // Older releases may have named their route differently (Quick Point Dropper: plugin-qpd.ts).
  for (const f of normalizeOldRouteFiles(plugin.oldRouteFiles)) want.add(f.toLowerCase());
  return files.filter((f) => want.has(f.toLowerCase()));
}

function scanShowsPlugin(plugin) {
  if (staleHostRoutes(plugin).length) return true;
  const scan = store.readScanCache();
  const destKey = pluginMatchKey(plugin && plugin.web && plugin.web.dest);
  const idKey = pluginMatchKey(plugin && plugin.id);
  return !!(scan && Array.isArray(scan.plugins) && scan.plugins.some((s) => {
    if (!s || s.onDisk === false) return false;
    if (s.catalogId && s.catalogId === plugin.id) return true;
    const k = pluginMatchKey(s.dest);
    return !!k && (k === destKey || k === idKey);
  }));
}

/** Logged after every API publish: CloudTAK has no "load for everyone". */
const BUNDLE_LOAD_NOTE =
  "Users load it in CloudTAK under Settings → Plugins → Load, once on each device (web and phone).";

/** Waits between version checks while CloudTAK restarts (a test overrides this). */
const API_RESTART_RETRY_MS = { delays: [3000, 5000, 5000, 7000, 10000] };

/** One short line from an API error. Proxies answer a restart with a multi-line HTML page. */
function oneLineApiReason(err) {
  const raw = err && err.message ? String(err.message) : err && typeof err === "string" ? err : "";
  const text = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const base = text || (err && err.code ? String(err.code) : "") || (err && err.name) || "no reason given";
  const status = err && err.status ? ` [HTTP ${err.status}]` : "";
  const out = base.length > 160 ? base.slice(0, 157) + "..." : base;
  return out + (status && !out.includes(String(err.status)) ? status : "");
}

/** A CloudTAK restart looks like: unreachable, a 5xx page, or "No Auth Present" before auth is up. */
function apiErrorLooksLikeRestart(err) {
  if (!err) return false;
  if (err.code === "unreachable" || err.code === "server") return true;
  return err.code === "auth" && /no auth present/i.test(String(err.message || ""));
}

/** Run an API call, retrying (about 30s) while CloudTAK looks like it is restarting. */
async function retryWhileRestarting(job, fn) {
  const delays = API_RESTART_RETRY_MS.delays;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= delays.length || !apiErrorLooksLikeRestart(err)) throw err;
      appendJobLog(
        job.id,
        `CloudTAK API not ready (${oneLineApiReason(err)}). It may be restarting; retrying in ${Math.round(delays[attempt] / 1000)}s.`
      );
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

function getServerVersionWhileRestarting(job) {
  return retryWhileRestarting(job, () => cloudtakApi.getServerVersion());
}

/**
 * Install or update an API-only plugin (catalog `bundle`, no routes/sidecars/compose)
 * entirely over the CloudTAK API. Never falls back to SSH and never rebuilds CloudTAK.
 * A plugin previously installed over SSH is migrated: the bundle is published first,
 * then the old compiled-in files are removed. A publish failure stops before any
 * host change. Returns null for hybrid and legacy plugins.
 */
async function tryApiInstall(job, plugin) {
  if (cloudtakBundle.installPath(plugin) !== "api") return null;
  const name = plugin.name || plugin.id;
  if (plugin.autoApi) {
    appendJobLog(
      job.id,
      `Detected: ${plugin.autoApi.tag} has no server-side files (${plugin.autoApi.paths.join(", ")} gone), so ${name} now installs over the CloudTAK API only.`
    );
  }
  if (!cloudtakApi.isConfigured()) {
    throw new Error(
      `${name} installs over the CloudTAK API. Set the API connection in Settings → CloudTAK Plugin Marketplace first. Nothing was changed.`
    );
  }
  let serverVersion = "";
  try {
    serverVersion = await getServerVersionWhileRestarting(job);
  } catch (err) {
    throw new Error(`CloudTAK API not available (${oneLineApiReason(err)}). Nothing was changed.`);
  }
  if (!cloudtakApi.supportsBundles(serverVersion)) {
    throw new Error(
      `${name} needs CloudTAK v${cloudtakApi.MIN_BUNDLE_CLOUDTAK} or newer (this server runs v${serverVersion || "unknown"}). Nothing was changed.`
    );
  }
  const blocked = updateBlockedMessage(serverVersion, await remoteMinCloudtakForPlugin(plugin));
  if (blocked) throw new Error(blocked + ". Nothing was changed.");
  const pub = await cloudtakBundle.publishPlugin(plugin, { serverVersion });
  if (pub.status !== "published" && pub.status !== "already") {
    throw new Error(
      (pub.status === "no-bundle"
        ? "No phone bundle exists for the latest version yet"
        : "Phone bundle could not be published (" + (pub.message || pub.status) + ")") +
        ". Nothing was changed; no CloudTAK rebuild was started."
    );
  }
  appendJobLog(job.id, `Published ${pub.name} v${pub.version} to CloudTAK over the API (no SSH needed).`);
  if (pub.proxy) appendJobLog(job.id, pub.proxy);
  appendJobLog(job.id, BUNDLE_LOAD_NOTE);
  const prev = store.readInstalled().plugins[plugin.id];
  // Only a real install counts: a failed attempt leaves an error-only row (lastError, no
  // installedAt/sha) that must not trigger an SSH "migration" and a CloudTAK rebuild.
  const viaSsh = (isMarketplaceInstalledRecord(prev) && prev.installMethod !== "api") || scanShowsPlugin(plugin);
  let path = "";
  let composeService = "";
  if (viaSsh) {
    appendJobLog(job.id, "Moving this plugin from the old SSH install to the API: removing the old files.");
    try {
      const loc = await performUninstall(job, plugin.web.dest, plugin, { keepBundle: true });
      // Rebuild only when the uninstall actually removed something from the checkout.
      if (loc.changed) {
        path = loc.path;
        composeService = loc.composeService;
      } else {
        appendJobLog(job.id, "Nothing from the old install was left on the host, so CloudTAK does not need a rebuild.");
      }
    } catch (err) {
      appendJobLog(
        job.id,
        `Old files could not be removed over SSH (${err.message}). The bundle is published. Remove the old ${plugin.web.dest} plugin folder from the CloudTAK checkout by hand, then rebuild CloudTAK.`
      );
    }
  }
  const rec = store.readInstalled();
  rec.plugins[plugin.id] = {
    sha: "",
    dest: plugin.web.dest,
    name: plugin.name || plugin.id,
    installedAt: new Date().toISOString(),
    repo: plugin.repo,
    ref: plugin.ref,
    installMethod: "api",
    bundleName: pub.name,
    bundleVersion: pub.version,
  };
  store.writeInstalled(rec);
  return { sha: "", path, composeService, skipRebuild: !path, via: "api" };
}

/**
 * Hybrid plugins (catalog `bundle` + routes/sidecars/compose): an Update whose host half
 * did not change only republishes the UI bundle over the API (no SSH, no rebuild).
 *
 * Host half unchanged = this is an Update job (not Install/Reinstall), the last install
 * was a hybrid install that recorded `hostSha`, and the remote fingerprint of the host
 * inputs (routes source, install script, compose/sidecar paths; see
 * remoteHostShaForPlugin) is the same. Anything else, including a failed lookup,
 * returns null so the full SSH install runs.
 */
async function tryHybridUiOnlyUpdate(job, plugin) {
  if (cloudtakBundle.installPath(plugin) !== "hybrid" || !cloudtakApi.isConfigured()) return null;
  if (!job || (job.kind !== "update" && job.kind !== "update-all") || (job.extra && job.extra.reinstall)) return null;
  const prev = store.readInstalled().plugins[plugin.id];
  if (!prev || prev.installMethod !== "hybrid" || !prev.hostSha || prev.lastError || prev.rebuildPending) return null;
  const hostSha = await remoteHostShaForPlugin(plugin).catch(() => "");
  if (!hostSha || hostSha !== prev.hostSha) return null;
  let serverVersion = "";
  try {
    serverVersion = await cloudtakApi.getServerVersion();
  } catch (_) {
    return null;
  }
  if (!cloudtakApi.supportsBundles(serverVersion)) return null;
  const blocked = updateBlockedMessage(serverVersion, await remoteMinCloudtakForPlugin(plugin));
  if (blocked) throw new Error(blocked + ". Nothing was changed.");
  const pub = await cloudtakBundle.publishPlugin(plugin, { serverVersion });
  if (pub.status !== "published" && pub.status !== "already") {
    appendJobLog(job.id, `Phone bundle could not be published (${pub.message || pub.status}); running the full install.`);
    return null;
  }
  appendJobLog(job.id, `Published ${pub.name} v${pub.version} to CloudTAK over the API. Server routes did not change, so no SSH install or rebuild.`);
  if (pub.proxy) appendJobLog(job.id, pub.proxy);
  appendJobLog(job.id, BUNDLE_LOAD_NOTE);
  const sha = (await remoteShaForPlugin(plugin).catch(() => "")) || prev.sha || "";
  const rec = store.readInstalled();
  rec.plugins[plugin.id] = {
    ...prev,
    sha,
    name: plugin.name || plugin.id,
    installedAt: new Date().toISOString(),
    repo: plugin.repo,
    ref: plugin.ref,
    bundleName: pub.name,
    bundleVersion: pub.version,
  };
  store.writeInstalled(rec);
  return { sha, path: "", composeService: "", skipRebuild: true, via: "api" };
}

/** Bash: remove the compiled-in web folder for one plugin from every CloudTAK layout. */
function removeCompiledInWebScript(ct, dest) {
  return `
set -uo pipefail
CT=${ssh.shellQuote(ct)}
DEST=${ssh.shellQuote(dest)}
${checkoutPreflightBash()}
${pluginLayoutBash()}
${pluginPrivilegeBash({ composeService: ssh.resolvedComposeService() || "api" })}
require_cloudtak_checkout "$CT"
${pluginRemoveBash()}
remove_plugin_dest_all_layouts "$DEST"
fail=0
for t in "$CT/app/plugins/$DEST" "$CT/api/web/plugins/$DEST" "$CT/app/src/plugins/$DEST" "$CT/api/web/src/plugins/$DEST"; do
  if ctak_is_core_path "$t"; then continue; fi
  if [ -e "$t" ] || [ -L "$t" ]; then fail=1; fi
done
if [ "$fail" -eq 0 ]; then echo WEB_REMOVED_OK; else echo WEB_REMOVED_FAILED; fi
`.trim();
}

/**
 * Once a plugin's phone bundle is published, the bundle is the plugin's UI on web and phone, so
 * the compiled-in web folder is a duplicate. Remove it (server routes and sidecars stay).
 * Returns true when the folder is gone and the image needs a rebuild to stop shipping it.
 */
async function removeCompiledInWeb(job, plugin, ctPath) {
  if (!ctPath || !safeDestName(plugin.web.dest)) return false;
  try {
    const res = await runLoggedScript(job.id, removeCompiledInWebScript(ctPath, plugin.web.dest), 2 * 60 * 1000);
    if (/^WEB_REMOVED_OK$/m.test(String((res && res.stdout) || ""))) {
      appendJobLog(job.id, `Removed the old compiled-in ${plugin.web.dest} web copy. The phone bundle is the plugin's UI now.`);
      return true;
    }
    appendJobLog(job.id, `Could not remove the old compiled-in ${plugin.web.dest} web copy. Remove it from the CloudTAK checkout by hand, then rebuild CloudTAK.`);
  } catch (err) {
    appendJobLog(job.id, `Could not remove the old compiled-in web copy (${err && err.message ? err.message : err}).`);
  }
  return false;
}

/** After an SSH install, also publish the phone bundle when there is one (never fails the install). */
async function publishBundleAfterSshInstall(job, plugin, ctPath) {
  if (!cloudtakApi.isConfigured()) return false;
  const pub = await cloudtakBundle.publishPlugin(plugin);
  if (pub.status === "published" || pub.status === "already") {
    appendJobLog(job.id, `Published ${pub.name} v${pub.version} to the CloudTAK phone app.`);
    if (pub.proxy) appendJobLog(job.id, pub.proxy);
    const rec = store.readInstalled();
    if (rec.plugins[plugin.id]) {
      rec.plugins[plugin.id].bundleName = pub.name;
      rec.plugins[plugin.id].bundleVersion = pub.version;
      store.writeInstalled(rec);
    }
    return removeCompiledInWeb(job, plugin, ctPath);
  } else if (pub.status === "failed") {
    appendJobLog(job.id, `Phone bundle was not published: ${pub.message}`);
  }
  return false;
}

/**
 * Install or update one catalog plugin. The path comes from the catalog entry
 * (cloudtakBundle.installPath; full write-up in docs/internal/cloudtak-marketplace.md):
 *  0. effectivePlugin: a catalog-hybrid plugin whose latest release has no host files
 *     left is treated as "api" (hostHalfGoneAtRelease).
 *  1. "api"    → tryApiInstall: CloudTAK API only. Throws instead of falling back to SSH.
 *  2. "hybrid" → tryHybridUiOnlyUpdate: an Update whose host half (hostSha) is unchanged
 *                republishes only the UI bundle. Otherwise continue to 3.
 *  3. SSH install (hybrid host half or legacy), then publishBundleAfterSshInstall: for
 *     hybrid plugins, publish the UI bundle, remove the duplicate compiled-in web copy
 *     and record installMethod "hybrid" + hostSha.
 * Returns { sha, path, composeService, skipRebuild, via? }. runChangeBatch rebuilds
 * CloudTAK once per batch when any job returns skipRebuild false with a checkout path.
 */
async function performInstall(job, catalogPlugin) {
  if (!safeDestName(catalogPlugin.web.dest)) throw new Error("Invalid plugin dest folder");
  // A hybrid plugin whose latest release has no host half any more installs as API-only.
  const plugin = await effectivePlugin(catalogPlugin);
  const viaApi = (await tryApiInstall(job, plugin)) || (await tryHybridUiOnlyUpdate(job, plugin));
  if (viaApi) return viaApi;
  const hybrid = cloudtakBundle.installPath(plugin) === "hybrid";
  // Read before the host install so the fingerprint matches what gets installed.
  const hostSha = hybrid ? await remoteHostShaForPlugin(plugin).catch(() => "") : "";
  const loc = await ensureCheckoutPath();
  if (!loc.ok) throw new Error(loc.message || "CloudTAK path not found");
  if (loc.healedFrom) {
    appendJobLog(
      job.id,
      `CloudTAK path ${loc.healedFrom} is not a CloudTAK checkout (${loc.healReason || "invalid"}); using ${loc.path}`
    );
  }
  appendJobLog(job.id, `Using CloudTAK at ${loc.path}`);
  // Refuse before anything on the host changes when the plugin needs a newer CloudTAK.
  const scanForMin = store.readScanCache();
  const blocked = updateBlockedMessage(
    cleanPluginVersion((scanForMin && scanForMin.cloudtakVersion) || ""),
    await remoteMinCloudtakForPlugin(plugin)
  );
  if (blocked) throw new Error(blocked + ". Nothing was changed.");
  await stageMarketplaceHelperSource(job.id);
  const result = await runLoggedScript(
    job.id,
    installRemoteScript(loc.path, plugin, { composeService: loc.composeService }),
    INSTALL_TIMEOUT_MS
  );
  const outLines = String(result.stdout || "").split("\n");
  const shaLine = outLines.find((l) => l.startsWith("INSTALL_SHA "));
  const sha = shaLine ? shaLine.slice(12).trim() : "";
  const routeFiles = [];
  for (const line of outLines) {
    if (!line.startsWith("ROUTE_FILE ")) continue;
    const name = line.slice(11).trim();
    if (/^[A-Za-z0-9._-]+\.ts$/.test(name) && !routeFiles.includes(name)) routeFiles.push(name);
  }
  const rec = store.readInstalled();
  const prevRow = rec.plugins[plugin.id];
  // The new commit is on the host but not in the running CloudTAK image until the batch
  // rebuild finishes. Until then the row is "rebuild pending" (#286): a restart, a cancel
  // or a failed rebuild leaves it set, so the card keeps offering Update.
  const prevSha =
    isMarketplaceInstalledRecord(prevRow) ? String((prevRow.rebuildPending ? prevRow.prevSha : prevRow.sha) || "") : "";
  rec.plugins[plugin.id] = {
    sha,
    dest: plugin.web.dest,
    name: plugin.name || plugin.id,
    installedAt: new Date().toISOString(),
    repo: plugin.repo,
    ref: plugin.ref,
    ...(routeFiles.length ? { routeFiles } : {}),
    ...(pluginComposeServices(plugin).length ? { composeServices: pluginComposeServices(plugin) } : {}),
    rebuildPending: true,
    ...(prevSha ? { prevSha } : {}),
  };
  store.writeInstalled(rec);
  const webRemoved = await publishBundleAfterSshInstall(job, plugin, loc.path).catch(() => false);
  if (hybrid) {
    // Hybrid with its UI on CloudTAK: later Updates can skip the host half while hostSha matches.
    const after = store.readInstalled();
    const row = after.plugins[plugin.id];
    if (row && row.bundleName) {
      row.installMethod = "hybrid";
      if (hostSha) row.hostSha = hostSha;
      store.writeInstalled(after);
      appendJobLog(job.id, BUNDLE_LOAD_NOTE);
    }
  }
  const out =String(result.stdout || "") + "\n" + String(result.stderr || "");
  // The old web copy is gone from disk, so a rebuild is needed even if the install script built the image.
  const skipRebuild = webRemoved
    ? false
    : /Rebuilding CloudTAK API image/i.test(out) ||
      (/Plugin installed/i.test(out) && !/Skipped rebuild/i.test(out));
  // The install script rebuilt the image itself: the new code is already running.
  if (skipRebuild) clearRebuildPending(plugin.id);
  return {
    sha,
    path: loc.path,
    composeService: loc.composeService || ssh.resolvedComposeService(),
    skipRebuild,
  };
}

/**
 * Uninstall of an API-only plugin needs no SSH: nothing of it is on the host. A route file an
 * older SSH install left in api/stateless/routes (staleHostRoutes) still needs the SSH uninstall,
 * even with an "api" row (#357).
 */
function apiUninstallSkipsHost(plugin, before, opts = {}) {
  const apiOnly = !!plugin && cloudtakBundle.installPath(plugin) === "api";
  if (before && before.installMethod === "api") return !(apiOnly && staleHostRoutes(plugin).length);
  return apiOnly && !opts.keepBundle && !before && !scanShowsPlugin(plugin);
}

/** Route files the SSH uninstall removes: recorded ones, the usual names, and the catalog's old names (#357). */
function uninstallRouteFiles(plugin, runtimeId, dest, recorded) {
  const old = normalizeOldRouteFiles(plugin && plugin.oldRouteFiles);
  return guessPluginRouteFiles(runtimeId, dest, [...(recorded || []), ...old]);
}

async function performUninstall(job, dest, plugin, opts = {}) {
  if (!safeDestName(dest)) throw new Error("Invalid plugin dest folder");
  // The installed.json row: by catalog id, or (plugin no longer in the catalog) by the job's
  // plugin id, or by dest. That row is how a removed API-only plugin's bundle is found.
  const rows = store.readInstalled().plugins || {};
  const jobPluginId = job && job.pluginId ? String(job.pluginId) : "";
  const rowId = plugin
    ? plugin.id
    : jobPluginId && rows[jobPluginId]
      ? jobPluginId
      : Object.keys(rows).find((id) => rows[id] && String(rows[id].dest || "") === dest) || "";
  // An error-only row (failed attempt) is not an install: keep it only so it gets cleared.
  const before = rowId && isMarketplaceInstalledRecord(rows[rowId]) ? rows[rowId] : null;
  const apiOnly = !!plugin && cloudtakBundle.installPath(plugin) === "api";
  const bundleName = (before && before.bundleName) || (apiOnly && plugin.bundle.name) || "";
  const name = (plugin && (plugin.name || plugin.id)) || (before && before.name) || bundleName;
  // Without the API the bundle can't be deleted: refuse before anything changes, like Install.
  if (!opts.keepBundle && bundleName && !cloudtakApi.isConfigured()) {
    throw new Error(
      `${name} is published in CloudTAK over the API. Set the API connection in Settings → CloudTAK Plugin Marketplace first. Nothing was changed.`
    );
  }
  if (!opts.keepBundle && bundleName) {
    // A failed delete (e.g. 502 while CloudTAK restarts) must fail the job and keep the row (#259).
    try {
      await retryWhileRestarting(job, () => cloudtakBundle.unpublishPlugin(bundleName));
    } catch (err) {
      throw new Error(`Could not remove ${name} from CloudTAK (${oneLineApiReason(err)}). Nothing was changed.`);
    }
    appendJobLog(job.id, `Removed ${bundleName} from CloudTAK over the API.`);
  }
  // API-only plugins with nothing on the host: no SSH and no rebuild.
  if (apiUninstallSkipsHost(plugin, before, opts)) {
    const rec = store.readInstalled();
    if (rowId) delete rec.plugins[rowId];
    store.writeInstalled(rec);
    return { path: "", composeService: "", via: "api", changed: false };
  }
  const loc = await ensureCheckoutPath();
  if (!loc.ok) throw new Error(loc.message || "CloudTAK path not found");
  if (loc.healedFrom) {
    appendJobLog(
      job.id,
      `CloudTAK path ${loc.healedFrom} is not a CloudTAK checkout (${loc.healReason || "invalid"}); using ${loc.path}`
    );
  }
  const extraRoutes = job && job.extra && Array.isArray(job.extra.routeFiles) ? job.extra.routeFiles : [];
  const recBefore = store.readInstalled();
  const installedRow = rowId ? recBefore.plugins[rowId] : null;
  const installedRoutes =
    installedRow && Array.isArray(installedRow.routeFiles) ? installedRow.routeFiles : [];
  const runtimeId = rowId || dest;
  const routeGuess = uninstallRouteFiles(plugin, runtimeId, dest, [...extraRoutes, ...installedRoutes]);
  appendJobLog(job.id, `Removing ${dest} from the CloudTAK plugins directory`);
  await stageMarketplaceHelperSource(job.id);
  const result = await runLoggedScript(
    job.id,
    uninstallRemoteScript(loc.path, dest, routeGuess, runtimeId, {
      composeService: loc.composeService,
      pluginServices: pluginComposeServices(plugin, installedRow),
      // SSH-installed catalog plugins only: API-only ones never ran an install.sh on the host.
      repo: plugin && !apiOnly ? plugin.repo : "",
      ref: plugin && !apiOnly ? plugin.ref : "",
    }),
    5 * 60 * 1000
  );
  const rec = store.readInstalled();
  if (rowId) {
    delete rec.plugins[rowId];
  } else {
    for (const [id, row] of Object.entries(rec.plugins || {})) {
      if (row && String(row.dest || "") === dest) delete rec.plugins[id];
    }
  }
  store.writeInstalled(rec);
  return {
    path: loc.path,
    composeService: loc.composeService || ssh.resolvedComposeService(),
    changed: uninstallChangedHost(result),
  };
}

/**
 * True when the uninstall script removed or ran something on the host (so the CloudTAK image
 * must be rebuilt to stop shipping it). "Uninstall: not present" lines alone mean nothing
 * changed. Unknown output (no stdout) counts as changed, the safe default.
 */
function uninstallChangedHost(result) {
  const out = String((result && result.stdout) || "");
  if (!out.trim()) return true;
  return /^(Removed \/|Uninstall: clearing |Removing plugin route |Cleaning plugin runtime|Found install\.sh)/m.test(out);
}

function rebuildTimeoutMs() {
  const n = getInt("CLOUDTAK_MARKETPLACE_REBUILD_TIMEOUT_MS", REBUILD_TIMEOUT_MS);
  return Math.max(INSTALL_TIMEOUT_MS, n || REBUILD_TIMEOUT_MS);
}

/** CloudTAK package.json files the marketplace align step edits for the build. */
const HOST_PACKAGE_JSON_FILES = ["app/package.json", "api/web/package.json"];

/**
 * Put CloudTAK's package.json files back to the committed version. The align step edits them
 * only so the image build can pass; they must not stay changed once the job has ended.
 * Git checkouts only. A checkout that is not a git repo is left alone.
 */
function restorePackageJsonScript(ct) {
  const files = HOST_PACKAGE_JSON_FILES.map((f) => ssh.shellQuote(f)).join(" ");
  return `
set +e
CT=${ssh.shellQuote(ct)}
${pluginPrivilegeBash({ composeService: ssh.resolvedComposeService() || "api" })}
[ -d "$CT/.git" ] || { echo "PKGJSON_SKIP not a git checkout"; exit 0; }
command -v git >/dev/null 2>&1 || { echo "PKGJSON_SKIP git not installed"; exit 0; }
G() { git -C "$CT" -c safe.directory="$CT" -c safe.directory='*' "$@"; }
for f in ${files}; do
  [ -f "$CT/$f" ] || continue
  if G diff --quiet -- "$f" 2>/dev/null && G diff --quiet --cached -- "$f" 2>/dev/null; then continue; fi
  if G restore --worktree --staged -- "$f" 2>/dev/null || G checkout HEAD -- "$f" 2>/dev/null; then
    echo "PKGJSON_RESTORED $f"
  elif declare -F elevate_run >/dev/null 2>&1 && elevate_run "git -C $(printf '%q' "$CT") -c safe.directory='*' checkout HEAD -- $(printf '%q' "$f")" >/dev/null 2>&1; then
    echo "PKGJSON_RESTORED $f"
  else
    echo "PKGJSON_FAILED $f"
  fi
done
echo PKGJSON_END
`.trim();
}

/** Runs after every change batch, including a cancelled or failed one. Never throws. */
async function restoreHostPackageJson(jobIds) {
  if (!_hostScriptRan) return;
  _hostScriptRan = false;
  const ids = (Array.isArray(jobIds) ? jobIds : []).filter(Boolean);
  const log = (line) => ids.forEach((id) => appendJobLog(id, line));
  try {
    const ct = ssh.resolvedCheckoutPath();
    if (!ct) return;
    const result = await ssh.runBashScript(restorePackageJsonScript(ct), 60 * 1000);
    const out = String(result.stdout || "");
    for (const m of out.matchAll(/^PKGJSON_RESTORED (.+)$/gm)) log(`Restored CloudTAK ${m[1]} (marketplace build edits removed).`);
    for (const m of out.matchAll(/^PKGJSON_FAILED (.+)$/gm)) log(`WARNING: could not restore CloudTAK ${m[1]}; it still has marketplace build edits.`);
  } catch (err) {
    log(`WARNING: could not restore CloudTAK package.json: ${err && err.message ? err.message : err}`);
  }
}

async function performRebuild(jobs, ctPath, service) {
  const ids = (Array.isArray(jobs) ? jobs : [jobs]).map((j) => j.id);
  const primary = ids[0];
  const timeoutMs = rebuildTimeoutMs();
  const timeoutMin = Math.round(timeoutMs / 60000);
  ids.forEach((id) => appendJobLog(id, `$ docker compose --progress=plain build --no-cache ${service}`));
  ids.forEach((id) =>
    appendJobLog(
      id,
      `No-cache CloudTAK rebuild includes npm install, lint, vue-tsc, and vite. Timeout ${timeoutMin} minutes.`
    )
  );
  ids.slice(1).forEach((id) => appendJobLog(id, "CloudTAK rebuild output is on the first job in this batch."));
  try {
    await stageMarketplaceHelperSource(ids);
    await runLoggedScript(primary ? [primary] : [], rebuildRemoteScript(ctPath, service), timeoutMs);
  } catch (err) {
    if (/timed out/i.test(String(err && err.message))) {
      throw new Error(
        `CloudTAK rebuild timed out after ${timeoutMin} minutes. vue-tsc can stay quiet for a long time; the docker build may still be running on the host.`
      );
    }
    throw err;
  }
}

/**
 * A failed fresh install must not leave app/plugins/<dest> behind: a folder-only check
 * would call the plugin installed (#181). Update jobs keep their previous copy.
 * Runs the normal uninstall, then the caller records the failure (error-only row).
 */
async function rollbackFailedInstall(job) {
  if (!job || job.kind !== "install") return false;
  const plugin = job.pluginId ? pluginById(job.pluginId) : null;
  const dest = (job.extra && job.extra.dest) || (plugin && plugin.web && plugin.web.dest) || "";
  if (!dest) return false;
  // API-only installs never write host files, so there is nothing partial to remove.
  if (plugin && cloudtakBundle.installPath(await effectivePlugin(plugin)) === "api") return false;
  try {
    appendJobLog(job.id, `Install failed; removing the partial ${dest} folder so it can be installed again`);
    await performUninstall(job, dest, plugin);
    return true;
  } catch (err) {
    appendJobLog(
      job.id,
      `Could not remove the partial ${dest} folder: ${err && err.message ? err.message : err}. Uninstall it, then install again.`
    );
    return false;
  }
}

async function runChangeBatch(jobs) {
  // infra-TAK hosts: pick up the CloudTAK API token before deciding API vs SSH (no-op when set).
  await importInfratakApiConnection().catch(() => ({ imported: false }));
  const expanded = [];
  for (const job of jobs) {
    if (job.kind === "update-all") {
      updateJob(job.id, { status: "running", startedAt: new Date().toISOString() });
      const snap = await getSnapshot();
      const pending = snap.plugins.filter((p) => p.installed && p.updateAvailable && p.catalog && !p.error);
      if (!pending.length) {
        appendJobLog(job.id, "No updates available.");
        updateJob(job.id, { status: "complete", finishedAt: new Date().toISOString() });
        continue;
      }
      updateJob(job.id, {
        extra: { ...(job.extra || {}), pluginIds: pending.map((p) => p.id) },
      });
      expanded.push({ job, plugins: pending });
    } else {
      const plugin = job.pluginId ? pluginById(job.pluginId) : null;
      const dest = (job.extra && job.extra.dest) || (plugin && plugin.web && plugin.web.dest) || "";
      if (job.pluginId || dest) {
        updateJob(job.id, {
          extra: {
            ...(job.extra || {}),
            dest,
            pluginIds: job.pluginId ? [job.pluginId] : [],
          },
        });
      }
      expanded.push({ job, plugins: null });
    }
  }

  let lastLoc = null;
  let needsRebuild = false;
  const uninstalls = expanded.filter((x) => x.job.kind === "uninstall");
  const installs = expanded.filter((x) => x.job.kind !== "uninstall");

  for (const item of [...uninstalls, ...installs]) {
    const job = item.job;
    const live = store.readJobs().jobs.find((j) => j.id === job.id);
    // "failed" here means the web process gave up on it before it started (failUnstartedJobs).
    if (!live || live.status === "cancelled" || live.status === "failed" || _cancelRequested) continue;
    if (job.status !== "running") updateJob(job.id, { status: "running", startedAt: new Date().toISOString() });
    try {
      throwIfCancelled();
      if (job.kind === "uninstall") {
        const plugin = job.pluginId ? pluginById(job.pluginId) : null;
        const dest = (job.extra && job.extra.dest) || (plugin && plugin.web && plugin.web.dest);
        if (!dest) throw new Error("Missing dest folder");
        const un = await performUninstall(job, dest, plugin);
        // API-only removals need no host rebuild and carry no checkout path.
        if (un && un.path) lastLoc = un;
        // Rebuild only when files actually left the checkout (not for API-only or "not present").
        if (!(un && un.via === "api") && !(un && un.changed === false)) needsRebuild = true;
      } else if (job.kind === "cleanup") {
        const c = await performCleanup(job);
        if (c && c.path) lastLoc = c;
        if (c && c.needsRebuild) needsRebuild = true;
      } else if (job.kind === "update-all") {
        for (const p of item.plugins) {
          appendJobLog(job.id, `Updating ${p.name}`);
          const r = await performInstall(job, p.catalog);
          if (r && r.path) lastLoc = r;
          if (r && !r.skipRebuild) needsRebuild = true;
        }
      } else {
        const plugin = pluginById(job.pluginId);
        if (!plugin) throw new Error(`Plugin ${job.pluginId} is not in the catalog`);
        const r = await performInstall(job, plugin);
        if (r && r.path) lastLoc = r;
        if (r && !r.skipRebuild) needsRebuild = true;
        if (r && r.sha) {
          updateJob(job.id, { extra: { ...(job.extra || {}), sha: r.sha } });
        }
      }
    } catch (err) {
      if (_cancelRequested || isCancelledError(err)) {
        appendJobLog(job.id, "Cancelled.");
        updateJob(job.id, {
          status: "cancelled",
          finishedAt: new Date().toISOString(),
          error: "Cancelled.",
        });
        continue;
      }
      await rollbackFailedInstall(job);
      recordCommandFailure(job, "FAILED ", err);
    }
  }

  const succeeded = store
    .readJobs()
    .jobs.filter((j) => jobs.some((x) => x.id === j.id) && j.status === "running");
  // Jobs that worked stay "running" until the rescan below has refreshed the plugin state, so
  // the page keeps polling and its buttons (Update, Uninstall) match the result without a reload.
  const toComplete = [];
  if (_cancelRequested) {
    // skip rebuild when cancelled
  } else if (succeeded.length && lastLoc && needsRebuild) {
    try {
      const msg = `Applying ${succeeded.length} change${succeeded.length === 1 ? "" : "s"} with one CloudTAK rebuild`;
      succeeded.forEach((j) => appendJobLog(j.id, msg));
      await performRebuild(succeeded, lastLoc.path, lastLoc.composeService);
      for (const j of succeeded) jobPluginIds(j).forEach(clearRebuildPending);
      succeeded.forEach((j) => appendJobLog(j.id, "Containers recreated and running."));
      toComplete.push(...succeeded);
    } catch (err) {
      const cancelled = _cancelRequested || isCancelledError(err);
      if (cancelled) {
        for (const j of succeeded) {
          updateJob(j.id, {
            status: "cancelled",
            finishedAt: new Date().toISOString(),
            error: "Cancelled.",
          });
          appendJobLog(j.id, "Cancelled.");
        }
      } else {
        const raw = err && err.message ? String(err.message) : String(err || "");
        const attributed = attributeRebuildFailure(raw);
        const culpritId = attributed && attributed.pluginId ? attributed.pluginId : "";
        for (const j of succeeded) {
          await rollbackFailedInstall(j);
          if (culpritId && j.pluginId && j.pluginId === culpritId) {
            recordCommandFailure(j, "Rebuild failed: ", err);
            continue;
          }
          if (culpritId) {
            const blocked = `Blocked by installed plugin "${culpritId}" failing the shared CloudTAK API rebuild. ${
              attributed.summary || summarizeCommandError(raw)
            }`;
            updateJob(j.id, {
              status: "failed",
              finishedAt: new Date().toISOString(),
              error: blocked.length > 220 ? blocked.slice(0, 217) + "..." : blocked,
            });
            appendJobLog(j.id, `Rebuild failed: ${blocked}`);
            markJobInstallError(j, blocked);
            continue;
          }
          recordCommandFailure(j, "Rebuild failed: ", err);
        }
      }
    }
  } else if (succeeded.length) {
    toComplete.push(...succeeded);
  }
  if (!_cancelRequested) {
    toComplete.forEach((j) => appendJobLog(j.id, "Refreshing plugin status..."));
    try {
      await scanHost();
      await refreshShaCache();
    } catch (err) {
      console.warn("[cloudtak-marketplace] rescan:", err?.message || err);
    }
  }
  refreshUiSnapshot();
  for (const j of toComplete) {
    updateJob(j.id, { status: "complete", finishedAt: new Date().toISOString() });
    appendJobLog(j.id, "Complete. In CloudTAK use Settings → Refresh App.");
    clearJobInstallError(j);
  }
}

async function claimAndRunJobs() {
  if (_jobRunning) {
    warnJobsWaiting();
    return;
  }
  if (!isEnabled()) return;
  if (!store.readJobs().jobs.some((j) => j.status === "queued")) return;
  _jobRunning = true;
  _jobRunningSince = Date.now();
  // Mark the jobs this batch owns, so the web process never fails them as "never started"
  // while they wait their turn (#293).
  const claimedAt = new Date().toISOString();
  const queued = [];
  store.withJobs((jobs) =>
    jobs.map((j) => {
      if (j.status !== "queued") return j;
      const claimed = { ...j, claimedAt };
      queued.push(claimed);
      return claimed;
    })
  );
  if (!queued.length) {
    _jobRunning = false;
    return;
  }
  console.log(
    `[cloudtak-marketplace] starting ${queued.length} job(s): ${queued
      .map((j) => `${j.kind}${j.pluginId || (j.extra && j.extra.dest) ? ` ${j.pluginId || j.extra.dest}` : ""}`)
      .join(", ")}`
  );
  try {
    const changes = queued.filter((j) => isChangeKind(j.kind));
    const scans = queued.filter((j) => j.kind === "scan");
    const catalogs = queued.filter((j) => j.kind === "refresh-catalog");

    for (const job of catalogs) {
      if (_cancelRequested) break;
      updateJob(job.id, { status: "running", startedAt: new Date().toISOString() });
      appendJobLog(job.id, "Refreshing catalog…");
      const result = await fetchCatalog();
      if (result.ok) {
        appendJobLog(job.id, `Catalog updated (${result.catalog.plugins.length} plugins)`);
        updateJob(job.id, { status: "complete", finishedAt: new Date().toISOString() });
      } else {
        appendJobLog(job.id, `Fetch failed, using cached/bundled catalog: ${result.message}`);
        updateJob(job.id, {
          status: "complete",
          finishedAt: new Date().toISOString(),
          error: result.message,
        });
      }
    }

    for (const job of scans) {
      if (_cancelRequested) break;
      updateJob(job.id, { status: "running", startedAt: new Date().toISOString() });
      appendJobLog(job.id, "Scanning CloudTAK host…");
      const result = await scanHost();
      if (result.ok) {
        appendJobLog(job.id, `Scan complete (${(result.plugins || []).length} plugins on host)`);
        updateJob(job.id, { status: "complete", finishedAt: new Date().toISOString() });
      } else {
        updateJob(job.id, {
          status: "failed",
          finishedAt: new Date().toISOString(),
          error: result.message,
        });
        appendJobLog(job.id, result.message || "Scan failed");
      }
    }

    if (changes.length && !_cancelRequested) await runChangeBatch(changes);
  } finally {
    await restoreHostPackageJson(queued.filter((j) => isChangeKind(j.kind)).map((j) => j.id));
    _jobRunning = false;
    _jobRunningSince = 0;
    _cancelRequested = false;
  }
}

let _jobRunningSince = 0;
let _lastWaitingWarnAt = 0;

/** Worker log line (at most once a minute) when queued jobs wait behind a batch still running. */
function warnJobsWaiting() {
  const now = Date.now();
  if (now - _lastWaitingWarnAt < 60 * 1000) return;
  const waiting = store.readJobs().jobs.filter((j) => j.status === "queued" && !j.claimedAt);
  if (!waiting.length) return;
  _lastWaitingWarnAt = now;
  const since = _jobRunningSince ? new Date(_jobRunningSince).toISOString() : "unknown";
  console.warn(
    `[cloudtak-marketplace] ${waiting.length} queued job(s) waiting: the batch started at ${since} is still running`
  );
}

function notifyRecipients() {
  const explicit = String(getString("CLOUDTAK_MARKETPLACE_NOTIFY_TO", "")).trim();
  if (explicit) return explicit;
  const cc = String(getString("EMAIL_ALWAYS_CC", "")).trim();
  if (cc) return cc;
  return String(getString("SMTP_FROM", "")).trim();
}

async function maybeNotify() {
  if (!notifyEnabled()) return { sent: false, skipped: true };
  const to = notifyRecipients();
  if (!to) return { sent: false, skipped: true, message: "No notify recipients" };

  const catalog = loadCatalog();
  const state = store.readNotifyState();
  const seen = new Set(Array.isArray(state.seenPluginIds) ? state.seenPluginIds : []);
  const mailedNew = state.mailedNewIds && typeof state.mailedNewIds === "object" ? state.mailedNewIds : {};
  const mailedUp = state.mailedUpdateShas && typeof state.mailedUpdateShas === "object" ? state.mailedUpdateShas : {};

  const newPlugins = [];
  if (getBool("CLOUDTAK_MARKETPLACE_NOTIFY_NEW", true)) {
    for (const p of catalog.plugins) {
      if (p.hidden) continue;
      if (seen.size && !seen.has(p.id) && !mailedNew[p.id]) newPlugins.push(p);
    }
  }

  const updates = [];
  if (getBool("CLOUDTAK_MARKETPLACE_NOTIFY_UPDATES", true)) {
    try {
      const snap = await getSnapshot();
      for (const row of snap.plugins) {
        if (!row.updateAvailable || !row.catalog) continue;
        const key = `${row.id}:${row.remoteSha || "unknown"}`;
        if (mailedUp[key]) continue;
        updates.push(row);
      }
    } catch (err) {
      console.warn("[cloudtak-marketplace] notify sha:", err?.message || err);
    }
  }

  const lines = [];
  if (newPlugins.length) {
    lines.push("New CloudTAK plugins in the catalog:");
    newPlugins.forEach((p) => lines.push(`- ${p.name} (${p.id})`));
  }
  if (updates.length) {
    if (lines.length) lines.push("");
    lines.push("Updates available for installed CloudTAK plugins:");
    updates.forEach((p) => lines.push(`- ${p.name} (${p.id})`));
  }
  if (!lines.length) {
    state.seenPluginIds = catalog.plugins.map((p) => p.id);
    state.lastNotifyAt = Date.now();
    store.writeNotifyState(state);
    return { sent: false, skipped: true };
  }

  const text = lines.join("\n");
  const result = await emailSvc.sendMail({
    to,
    subject: "CloudTAK Plugin Marketplace",
    text,
    html: `<pre style="font-family:sans-serif">${text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</pre>`,
  });

  if (result.sent) {
    for (const p of newPlugins) mailedNew[p.id] = true;
    for (const p of updates) mailedUp[`${p.id}:${p.remoteSha || "unknown"}`] = true;
    state.mailedNewIds = mailedNew;
    state.mailedUpdateShas = mailedUp;
    state.seenPluginIds = catalog.plugins.map((p) => p.id);
    state.lastNotifyAt = Date.now();
    store.writeNotifyState(state);
  }
  return result;
}

async function sendTestEmail() {
  const to = notifyRecipients();
  if (!emailSvc.isEmailEnabled()) {
    return { sent: false, message: "Email is disabled. Enable it under Settings → Email." };
  }
  if (!to) {
    return { sent: false, message: "Set notify recipients, Always CC, or SMTP From." };
  }
  const result = await emailSvc.sendMail({
    to,
    subject: "TAK Portal - CloudTAK Plugin Marketplace test",
    text: "CloudTAK Plugin Marketplace email alerts are working.",
  });
  if (result.skipped) return { sent: false, message: "Email is disabled." };
  if (!result.sent) return { sent: false, message: result.error || "Send failed." };
  return { sent: true };
}

const PLUGIN_SUBMIT_TO = "justin@valleytactical.io";

function isEmailConfigured() {
  const cfg = emailSvc.getSmtpConfig();
  return !!(emailSvc.isEmailEnabled() && cfg.host && cfg.from);
}

function emailNotConfiguredMessage() {
  return "Email/SMTP is not configured. Enable Email under Settings → Email and set SMTP host and From address before submitting a plugin.";
}

/**
 * Email a marketplace plugin submission request to Valley Tactical.
 * @param {{ requestorName: string, repoUrl: string, comments?: string, originUrl?: string }} opts
 */
async function submitPluginRequest(opts) {
  const requestorName = String((opts && opts.requestorName) || "").trim();
  const repoUrl = String((opts && opts.repoUrl) || "").trim();
  const comments = String((opts && opts.comments) || "").trim();
  const originUrl = String((opts && opts.originUrl) || "").trim();

  if (!requestorName) {
    return { ok: false, error: "Requestor Name is required." };
  }
  if (!repoUrl) {
    return { ok: false, error: "GitHub Repo URL is required." };
  }
  if (!parseGitHubRepo(repoUrl)) {
    return { ok: false, error: "Enter a valid GitHub repository URL (e.g. https://github.com/org/repo)." };
  }
  if (!isEmailConfigured()) {
    return { ok: false, error: emailNotConfiguredMessage(), emailConfigured: false };
  }

  const lines = [
    "CloudTAK Plugin Marketplace — plugin submission request",
    "",
    `Requestor Name: ${requestorName}`,
    `GitHub Repo URL: ${repoUrl}`,
    `Origin URL: ${originUrl || "(unknown)"}`,
    `Additional Comments: ${comments || "(none)"}`,
  ];
  const text = lines.join("\n");
  const html = [
    "<p><strong>CloudTAK Plugin Marketplace — plugin submission request</strong></p>",
    "<ul>",
    `<li><strong>Requestor Name:</strong> ${escapeHtml(requestorName)}</li>`,
    `<li><strong>GitHub Repo URL:</strong> <a href="${escapeHtml(repoUrl)}">${escapeHtml(repoUrl)}</a></li>`,
    originUrl
      ? `<li><strong>Origin URL:</strong> <a href="${escapeHtml(originUrl)}">${escapeHtml(originUrl)}</a></li>`
      : "<li><strong>Origin URL:</strong> (unknown)</li>",
    `<li><strong>Additional Comments:</strong> ${comments ? escapeHtml(comments).replace(/\n/g, "<br>") : "(none)"}</li>`,
    "</ul>",
  ].join("\n");

  const result = await emailSvc.sendMail({
    to: PLUGIN_SUBMIT_TO,
    subject: `CloudTAK Marketplace plugin submission: ${requestorName}`,
    text,
    html,
  });
  if (result.skipped) {
    return { ok: false, error: emailNotConfiguredMessage(), emailConfigured: false };
  }
  if (!result.sent) {
    return {
      ok: false,
      error: result.error || "Failed to send email. Check SMTP settings and server logs.",
      emailConfigured: true,
    };
  }
  return { ok: true, sent: true, emailConfigured: true };
}

async function workerTick() {
  if (!isEnabled()) return;
  try {
    recoverInterruptedJobsOnce();
    await claimAndRunJobs();
  } catch (err) {
    console.warn("[cloudtak-marketplace] job tick:", err?.message || err);
  }
}

async function workerBackground() {
  if (!isEnabled()) {
    _uiSnapshot = null;
    _uiSnapshotAt = 0;
    return;
  }
  refreshUiSnapshot();
  const now = Date.now();
  if (now - _lastBackgroundAt < 15000) return;
  _lastBackgroundAt = now;
  const state = store.readNotifyState();
  if (!ssh.resolvedCheckoutPath()) {
    try {
      await detectAndPersist({ overwritePath: false });
    } catch (err) {
      console.warn("[cloudtak-marketplace] background detect:", err?.message || err);
    }
  }
  try {
    if (!state.lastCatalogAt || now - Number(state.lastCatalogAt || 0) > pollIntervalMs()) {
      await fetchCatalog();
      await maybeNotify();
    }
  } catch (err) {
    console.warn("[cloudtak-marketplace] catalog poll:", err?.message || err);
  }
  try {
    if (!state.lastScanAt || now - Number(state.lastScanAt || 0) > SCAN_INTERVAL_MS) {
      await scanHost();
      await refreshShaCache();
    }
  } catch (err) {
    console.warn("[cloudtak-marketplace] scan poll:", err?.message || err);
  }
  try {
    await recheckCaddyFile();
  } catch (err) {
    console.warn("[cloudtak-marketplace] caddy recheck:", err?.message || err);
  }
  refreshUiSnapshot();
}

function rememberSeenCatalog() {
  const catalog = loadCatalog();
  const state = store.readNotifyState();
  if (!Array.isArray(state.seenPluginIds) || !state.seenPluginIds.length) {
    state.seenPluginIds = catalog.plugins.map((p) => p.id);
    store.writeNotifyState(state);
  }
}

// ---- Leftover check: old SSH files that remain after a plugin moved to the API ----

const LEFTOVER_KINDS = {
  web: "Old compiled-in plugin folder",
  route: "Old server route file",
  runtime: "Old persisted runtime folder",
  overlay: "Old compose overlay",
  cache: "Old plugin source clone",
};

function leftoverIdOk(id) {
  const s = String(id || "");
  return safeDestName(s) && s !== "." && s !== ".." && !s.startsWith("_") && !s.startsWith(".");
}

/**
 * What to look for, per plugin.
 *  - "api": moved to the API. Every old SSH path is a leftover.
 *  - "ssh-bundle": still installed over SSH for its server routes or sidecars, but its phone bundle
 *    is published, so the compiled-in web folder is a duplicate. Only that folder is a leftover.
 *  - "none": neither recorded nor found on the host. Only stale state is checked.
 * Other SSH-installed plugins and plugins present on the host are never touched. Bare "<id>.ts" routes are not guessed because they
 * could be CloudTAK's own files.
 */
function leftoverPlan() {
  const catalog = loadCatalog();
  const installed = store.readInstalled().plugins || {};
  const scan = store.readScanCache();
  const onDisk = new Set(
    (scan && Array.isArray(scan.plugins) ? scan.plugins : []).filter((p) => p && p.catalogId).map((p) => p.catalogId)
  );
  const entries = [];
  for (const plugin of catalog.plugins || []) {
    const id = String(plugin.id || "");
    const dest = String((plugin.web && plugin.web.dest) || id);
    if (!leftoverIdOk(id) || !leftoverIdOk(dest)) continue;
    const rec = installed[id];
    let mode;
    if (rec && rec.installMethod === "api") mode = "api";
    else if (rec && rec.bundleName && isMarketplaceInstalledRecord(rec)) mode = "ssh-bundle";
    else if (rec || onDisk.has(id)) continue;
    else mode = "none";
    const routes = [];
    const addRoute = (f) => {
      const name = String(f || "").trim();
      if (/^[A-Za-z0-9._-]+\.ts$/.test(name) && !routes.includes(name)) routes.push(name);
    };
    for (const key of [id, dest]) {
      addRoute(`plugin-${key}.ts`);
      addRoute(`${key}-sync.ts`);
    }
    for (const f of (rec && Array.isArray(rec.routeFiles) && rec.routeFiles) || []) addRoute(f);
    for (const f of normalizeOldRouteFiles(plugin.oldRouteFiles)) addRoute(f);
    entries.push({ id, name: plugin.name || id, dest, mode, routes });
  }
  return entries;
}

function leftoverScript(ct, entries, clean) {
  const lines = [
    "set +e",
    `CT=${ssh.shellQuote(ct)}`,
    'CACHE_ROOT="$HOME/.cache/cloudtak-marketplace"',
    '[ -d "$CT" ] || { echo "ERROR: CloudTAK path not found" >&2; exit 1; }',
    cloudtakCorePathBash(),
  ];
  if (clean) {
    lines.push(
      checkoutPreflightBash(),
      pluginLayoutBash(),
      pluginPrivilegeBash({ composeService: ssh.resolvedComposeService() || "api" }),
      'require_cloudtak_checkout "$CT"',
      "rm_path() {",
      '  rm -rf "$2" 2>/dev/null',
      '  if { [ -e "$2" ] || [ -L "$2" ]; } && declare -F elevate_run >/dev/null 2>&1; then',
      '    elevate_run "rm -rf $(printf \'%q\' "$2")" >/dev/null 2>&1',
      "  fi",
      '  if [ -e "$2" ] || [ -L "$2" ]; then',
      '    printf \'FAILED\\t%s\\t%s\\n\' "$1" "$2"',
      "  else",
      '    printf \'REMOVED\\t%s\\t%s\\n\' "$1" "$2"',
      "  fi",
      "}",
      // CloudTAK's own files are never leftovers.
      "act() { if ctak_is_core_path \"$2\"; then return 0; fi; if [ -e \"$2\" ] || [ -L \"$2\" ]; then rm_path \"$1\" \"$2\"; fi; }"
    );
  } else {
    lines.push(
      "act() {",
      '  if ctak_is_core_path "$2"; then return 0; fi',
      '  if [ -e "$2" ] || [ -L "$2" ]; then',
      '    printf \'FOUND\\t%s\\t%s\\t%s\\n\' "$1" "$2" "$(du -sk "$2" 2>/dev/null | cut -f1)"',
      "  fi",
      "}"
    );
  }
  for (const e of entries) {
    const webPaths = [
      `$CT/app/plugins/${e.dest}`,
      `$CT/api/web/plugins/${e.dest}`,
      `$CT/app/src/plugins/${e.dest}`,
      `$CT/api/web/src/plugins/${e.dest}`,
    ];
    const body = [];
    if (e.mode === "api" || e.mode === "ssh-bundle") for (const p of webPaths) body.push(`act "${e.id}|web" "${p}"`);
    if (e.mode !== "ssh-bundle") {
      // ssh-bundle plugins still run their server routes, runtime folder, overlay and clone.
      for (const f of e.routes) body.push(`act "${e.id}|route" "$CT/api/stateless/routes/${f}"`);
      body.push(`act "${e.id}|runtime" "$CT/cloudtak-marketplace-plugins/${e.id}"`);
      body.push(`act "${e.id}|overlay" "$CT/docker-compose.plugin-${e.id}.yml"`);
      body.push(`act "${e.id}|cache" "$CACHE_ROOT/${e.id}"`);
    }
    if (e.mode === "none") {
      // Not recorded as installed: if any plugin folder exists, treat it as installed and skip.
      const guard = webPaths.map((p) => `[ ! -e "${p}" ]`).join(" && ");
      lines.push(`if ${guard}; then`, ...body, "fi");
    } else {
      lines.push(...body);
    }
  }
  lines.push("echo LEFTOVER_END");
  return lines.join("\n");
}

function parseLeftoverOutput(stdout, entries) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const items = [];
  for (const raw of String(stdout || "").split("\n")) {
    const parts = raw.replace(/\r$/, "").split("\t");
    if (!["FOUND", "REMOVED", "FAILED"].includes(parts[0]) || parts.length < 3) continue;
    const [id, kind] = String(parts[1]).split("|");
    const entry = byId.get(id);
    if (!entry || !LEFTOVER_KINDS[kind]) continue;
    items.push({
      state: parts[0].toLowerCase(),
      pluginId: id,
      plugin: entry.name,
      kind,
      label: LEFTOVER_KINDS[kind],
      path: parts[2],
      sizeKb: parseInt(parts[3], 10) || 0,
      needsRebuild: kind === "web" || kind === "route",
    });
  }
  return items;
}

async function runLeftovers(clean, job) {
  if (!isEnabled()) throw new Error("CloudTAK marketplace is not enabled.");
  if (!job && hasBusyChangeJobs()) throw new Error("Wait until the current job is complete.");
  const loc = await ensureCheckoutPath();
  if (!loc.ok) throw new Error(loc.message || "CloudTAK path not found");
  const entries = leftoverPlan();
  if (!entries.length) return { ok: true, items: [], checked: 0 };
  const script = leftoverScript(loc.path, entries, clean);
  const result = job
    ? await runLoggedScript(job.id, script, 5 * 60 * 1000)
    : await ssh.runBashScript(script, 60 * 1000);
  const text = String((result && result.stdout) || "");
  if (!/^LEFTOVER_END$/m.test(text)) throw new Error((result && result.message) || "Leftover check did not finish.");
  return { ok: true, items: parseLeftoverOutput(text, entries), checked: entries.length, path: loc.path, composeService: loc.composeService };
}

/** Read-only: list old SSH files left behind for plugins that now run through the API. */
function checkLeftovers() {
  return runLeftovers(false);
}

/** Queue a cleanup job: removes what checkLeftovers lists (only those exact paths), then one rebuild. */
function queueCleanup(createdBy) {
  return enqueueJob({ kind: "cleanup", createdBy });
}

async function performCleanup(job) {
  appendJobLog(job.id, "Cleaning up old files from plugins that now run through the CloudTAK API");
  await stageMarketplaceHelperSource(job.id);
  const out = await runLeftovers(true, job);
  const removed = out.items.filter((i) => i.state === "removed");
  const failed = out.items.filter((i) => i.state === "failed");
  removed.forEach((i) => appendJobLog(job.id, `Removed ${i.plugin}: ${i.label} (${i.path})`));
  failed.forEach((i) => appendJobLog(job.id, `Could not remove ${i.plugin}: ${i.path}. Check the host's sudo setup.`));
  if (!out.items.length) appendJobLog(job.id, "Nothing to clean up.");
  return { path: out.path || "", composeService: out.composeService || "", needsRebuild: removed.some((i) => i.needsRebuild) };
}

module.exports = {
  pluginRuntimeCleanupBash,
  canSkipHostScan,
  restorePackageJsonScript,
  restoreHostPackageJson,
  HOST_PACKAGE_JSON_FILES,
  checkLeftovers,
  queueCleanup,
  performCleanup,
  leftoverPlan,
  leftoverScript,
  parseLeftoverOutput,
  NEW_DAYS,
  isEnabled,
  notifyEnabled,
  defaultCatalogUrl,
  parseGitHubRepo,
  repoBasename,
  pluginMatchKey,
  isHostPluginNoise,
  normalizeCatalog,
  normalizeAdditionalActions,
  matchCatalogPlugin,
  destFromPluginPath,
  pluginDetectPaths,
  detectProbeLines,
  parseScanStdout,
  cleanPluginVersion,
  pluginVersionBubble,
  remoteVersionForPlugin,
  latestReleaseVersion,
  latestReleaseCache,
  higherPluginVersion,
  remoteMinCloudtakForPlugin,
  updateBlockedMessage,
  tryApiInstall,
  API_RESTART_RETRY_MS,
  oneLineApiReason,
  marketplaceSudoPassword,
  tryHybridUiOnlyUpdate,
  hostInputPaths,
  remoteHostShaForPlugin,
  remoteHostShaCache,
  hostHalfGoneAtRelease,
  uninstallChangedHost,
  hostGoneCache,
  effectivePlugin,
  mergeCatalogPlugin,
  importInfratakApiConnection,
  resetInfratakImportThrottle,
  parseInfratakApiConnection,
  infratakApiConnectionScript,
  enrichUpdateShas,
  performInstall,
  performUninstall,
  phoneStatus,
  pluginArchitecture,
  parsePluginMinCloudtak,
  remoteVersionCache,
  scanRemoteScript,
  pluginRemoveBash,
  cloudtakCorePathBash,
  loadCatalog,
  fetchCatalog,
  scanHost,
  probeHostCaddy,
  deployPluginCaddy,
  getSnapshot,
  buildUiPlugins,
  isMarketplaceInstalledRecord,
  installedShaFromRow,
  refreshUiSnapshot,
  uiSnapshot,
  refreshShaCache,
  enqueueJob,
  enqueueJobOnce,
  stageJob,
  unstageJob,
  deployStaged,
  failUnstartedJobs,
  QUEUE_START_TIMEOUT_MS,
  selectLogJobs,
  summarizeCommandError,
  attributeRebuildFailure,
  pluginIdFromApiLintPath,
  classifyDockerPullFailure,
  pullFailureLogLines,
  dockerPullRetryBash,
  DOCKER_HUB_RATE_LIMIT_MESSAGE,
  parsePluginCloudtakRange,
  compareCloudtakVersions,
  cloudtakRangeMismatch,
  marketplaceApiLintTreeGuardBash,
  formatRemoteLogLine,
  listJobs,
  clearIdleJobs,
  cancelCurrentJobs,
  failInterruptedJobs,
  recoverInterruptedJobsOnce,
  isBusyJob,
  hasBusyChangeJobs,
  claimAndRunJobs,
  workerTick,
  workerBackground,
  sendTestEmail,
  isEmailConfigured,
  emailNotConfiguredMessage,
  submitPluginRequest,
  PLUGIN_SUBMIT_TO,
  maybeNotify,
  rememberSeenCatalog,
  notifyRecipients,
  isEnabledValue,
  detectAndPersist,
  persistDetectedPath,
  ensureCheckoutPath,
  probeSavedCheckout,
  reconcileInstalledAfterPathHeal,
  checkoutPreflightBash,
  onEnabled,
  normalizeInstallScript,
  installRemoteScript,
  rollbackFailedInstall,
  runChangeBatch,
  guessPluginRouteFiles,
  uninstallRemoteScript,
  staleHostRoutes,
  scanShowsPlugin,
  hubReplayRepairRunnerBash,
  rebuildRemoteScript,
  rebuildTimeoutMs,
  normalizeCsp,
  normalizeFlatSamplePluginTree,
  pluginEntryImportsLib,
  marketplacePrivilegeBin,
  marketplaceSshUsername,
  isTakwerxMarketplaceUser,
  MARKETPLACE_HELPER_SUDOERS,
  MARKETPLACE_GIT_RESTORE_PATHS,
  apiUninstallSkipsHost,
  uninstallRouteFiles,
  marketplacePluginRecordBash,
  RUBBER_SHEET_PDFJS_VERSION,
  ensureMarketplaceHostNpmDepsBash,
  marketplaceWrapGitPullScript,
};
