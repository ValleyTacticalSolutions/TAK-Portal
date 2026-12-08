"use strict";
/**
 * Plugin Manager: which ATAK versions the plugin sources offer, and the plan for moving the
 * server's plugins from one ATAK version to another (e.g. 5.7 → 5.8).
 *
 * The plan is read-only. The page carries it out one plugin at a time through the normal
 * download endpoints, so each row shows its own progress and one failure stops nothing else.
 */

const pluginsSvc = require("./plugins.service");

const TAKGOV_PRODUCT = "ATAK-CIV";

/** "5.8" → "5.8.0"; leaves non-numeric text alone. */
function normalizeAtakVersion(version) {
  const s = String(version || "").trim();
  const m = s.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return s;
  return `${m[1]}.${m[2]}.${m[3] != null ? m[3] : "0"}`;
}

/** Numeric ascending compare of dotted versions. */
function compareVersions(a, b) {
  const ap = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const bp = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const d = (ap[i] || 0) - (bp[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function compatKey(version) {
  return pluginsSvc.getAtakCompatibilityKey(version);
}

/** One plugin = one package (or, with no package, one display name) across ATAK versions. */
function groupKeyOf(plugin) {
  if (plugin && plugin.package_name) return `pkg:${plugin.package_name}`;
  return `name:${String((plugin && (plugin.name || plugin.filename || plugin.id)) || "").trim().toLowerCase()}`;
}

function defaultDeps() {
  const takwerxSvc = require("./takwerxPlugins.service");
  return {
    listPlugins: () => pluginsSvc.listPlugins(),
    isTakGovLinked: async () => !!(await pluginsSvc.getTakGovLinkState(false)).linked,
    takwerxCatalog: (version) => takwerxSvc.fetchTakwerxPlugins(version),
    takgovVersions: () => pluginsSvc.listTakGovAvailableVersions(TAKGOV_PRODUCT),
    takgovCatalog: (version) => pluginsSvc.fetchTakGovPlugins(TAKGOV_PRODUCT, version),
  };
}

/**
 * ATAK versions each source offers, newest first, and the overall latest.
 * @param {object} [deps]
 */
async function listSourceVersions(deps = defaultDeps()) {
  const errors = {};
  let takwerx = [];
  try {
    const tw = await deps.takwerxCatalog(undefined);
    if (tw && tw.success) takwerx = (tw.versions || []).map(normalizeAtakVersion);
    else errors.takwerx = (tw && tw.error) || "TAKwerx catalog unavailable.";
  } catch (err) {
    errors.takwerx = err?.message || "TAKwerx catalog unavailable.";
  }

  const takgovLinked = await deps.isTakGovLinked().catch(() => false);
  let takgov = [];
  if (takgovLinked) {
    try {
      const tg = await deps.takgovVersions();
      if (tg && tg.success) takgov = (tg.versions || []).map(normalizeAtakVersion);
      else errors.takgov = (tg && tg.error) || "TAK.gov versions unavailable.";
    } catch (err) {
      errors.takgov = err?.message || "TAK.gov versions unavailable.";
    }
  }

  const versions = Array.from(new Set([...takwerx, ...takgov].filter(Boolean))).sort(
    (a, b) => compareVersions(b, a)
  );
  return { versions, latest: versions[0] || null, takwerx, takgov, takgovLinked, errors };
}

/** ATAK major.minor keys present on the server, newest first. */
function installedVersionKeys(plugins) {
  return Array.from(
    new Set(
      (plugins || [])
        .map((p) => compatKey(pluginsSvc.getAtakVersionValue(p)))
        .filter((k) => /^\d+\.\d+$/.test(k))
    )
  ).sort((a, b) => compareVersions(b, a));
}

/**
 * Plan moving plugins from one ATAK version to another.
 * Each plugin that has a build for `from` gets one item:
 *   ready       — the source publishes a `to` build; `remote` is the item to download
 *   present     — the server already has a `to` build
 *   unavailable — the source has no `to` build (yet)
 *   unlinked    — a TAK.gov plugin while TAK.gov is not linked
 *   manual      — uploaded by hand; the operator uploads the `to` build
 *   error       — the source could not be reached
 * @param {{ to?: string, from?: string }} [opts]
 * @param {object} [deps]
 */
async function buildUpgradePlan(opts = {}, deps = defaultDeps()) {
  const sources = await listSourceVersions(deps);
  const plugins = deps.listPlugins().filter((p) => p && p.exists !== false);
  const installedKeys = installedVersionKeys(plugins);

  const to = normalizeAtakVersion(opts.to || sources.latest || "");
  if (!to || !/^\d+\.\d+\.\d+$/.test(to)) {
    return {
      success: false,
      error: "No ATAK versions are available from TAKwerx or TAK.gov to move to.",
      versions: sources.versions,
      installedVersions: installedKeys,
    };
  }
  const toKey = compatKey(to);
  let fromKey = opts.from ? compatKey(opts.from) : "";
  if (!fromKey) {
    // Newest version on the server below the target; else any other version on the server.
    fromKey =
      installedKeys.find((k) => compareVersions(k, toKey) < 0) ||
      installedKeys.find((k) => k !== toKey) ||
      "";
  }

  const groups = new Map();
  for (const p of plugins) {
    const key = groupKeyOf(p);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  // Source catalogs for the target version, fetched once and only when needed.
  let takwerxList = null;
  let takgovList = null;
  async function takwerxForTarget() {
    if (!takwerxList) {
      try {
        const r = await deps.takwerxCatalog(to);
        takwerxList = r && r.success ? { plugins: r.plugins || [] } : { error: (r && r.error) || "TAKwerx catalog unavailable." };
      } catch (err) {
        takwerxList = { error: err?.message || "TAKwerx catalog unavailable." };
      }
    }
    return takwerxList;
  }
  async function takgovForTarget() {
    if (!takgovList) {
      try {
        const r = await deps.takgovCatalog(to);
        takgovList = r && r.success ? { plugins: r.plugins || [] } : { error: (r && r.error) || "TAK.gov catalog unavailable." };
      } catch (err) {
        takgovList = { error: err?.message || "TAK.gov catalog unavailable." };
      }
    }
    return takgovList;
  }

  const items = [];
  if (fromKey && fromKey !== toKey) {
    for (const [key, builds] of groups) {
      const fromBuild = builds.find((b) => compatKey(pluginsSvc.getAtakVersionValue(b)) === fromKey);
      if (!fromBuild) continue;
      const item = {
        key,
        name: fromBuild.name || fromBuild.package_name || fromBuild.filename,
        source: fromBuild.source || "upload",
        packageName: fromBuild.package_name || null,
        fromId: fromBuild.id,
        fromVersion: fromBuild.version || null,
        status: "unavailable",
        toVersion: null,
        remote: null,
        message: "",
      };
      const present = builds.find((b) => compatKey(pluginsSvc.getAtakVersionValue(b)) === toKey);
      if (present) {
        item.status = "present";
        item.toVersion = present.version || null;
        item.toId = present.id;
      } else if (!fromBuild.package_name) {
        item.status = "manual";
        item.message = "No package name; upload the new build by hand.";
      } else if (fromBuild.source === "takwerx") {
        const list = await takwerxForTarget();
        const remote = list.plugins && list.plugins.find((r) => r.package_name === fromBuild.package_name && r.apk_url);
        if (list.error) {
          item.status = "error";
          item.message = list.error;
        } else if (remote) {
          item.status = "ready";
          item.toVersion = remote.version || null;
          item.remote = { ...remote, atakVersion: normalizeAtakVersion(remote.atakVersion || to) };
        }
      } else if (fromBuild.source === "tak.gov") {
        if (!sources.takgovLinked) {
          item.status = "unlinked";
          item.message = "Link TAK.gov to fetch this plugin.";
        } else {
          const list = await takgovForTarget();
          const remote = list.plugins && list.plugins.find((r) => r.package_name === fromBuild.package_name && r.apk_url);
          if (list.error) {
            item.status = "error";
            item.message = list.error;
          } else if (remote) {
            item.status = "ready";
            item.toVersion = remote.version || null;
            // Pin the target ATAK version: it decides which build the download replaces.
            item.remote = { ...remote, atakVersion: pluginsSvc.getAtakVersionValue(remote) || to };
          }
        }
      } else {
        item.status = "manual";
        item.message = "Uploaded by hand; upload the new build the same way.";
      }
      items.push(item);
    }
  }

  const order = { ready: 0, error: 1, unlinked: 2, manual: 3, unavailable: 4, present: 5 };
  items.sort((a, b) => (order[a.status] - order[b.status]) || String(a.name).localeCompare(String(b.name)));
  const counts = {};
  for (const it of items) counts[it.status] = (counts[it.status] || 0) + 1;

  return {
    success: true,
    to,
    toKey,
    from: fromKey || null,
    versions: sources.versions,
    latest: sources.latest,
    installedVersions: installedKeys,
    takgovLinked: sources.takgovLinked,
    items,
    counts,
  };
}

module.exports = {
  normalizeAtakVersion,
  compareVersions,
  groupKeyOf,
  installedVersionKeys,
  listSourceVersions,
  buildUpgradePlan,
};
