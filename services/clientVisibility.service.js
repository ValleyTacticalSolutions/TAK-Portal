"use strict";

/**
 * Per-agency visibility for Supported TAK Clients (Setup My Device cards).
 *
 * Each client has a mode:
 *   "all"      → everyone sees it (stored "true", custom enabled: true)
 *   "off"      → no one sees it, global admins included (stored "false", custom enabled: false)
 *   "selected" → only users whose home agency is in ALLOWED_CLIENT_AGENCIES[appId]
 *                (stored "selected", custom enabled: "selected"); global admins always see it.
 *
 * Fail closed: "selected" with an empty list behaves as Off, and a user with no
 * (or an unknown) agency who is not a global admin never sees a Selected client.
 *
 * ALLOWED_CLIENT_AGENCIES is a JSON object: appId ("atak", "custom:c1a2b3") → agency suffixes.
 * Suffixes are kept in step with agency renames/deletes by cascadeAgencyRename/cascadeAgencyDelete.
 *
 * The pure functions take the settings object; nothing here reads disk except the cascades.
 */

const customClientsSvc = require("./customTakClients.service");

const AGENCIES_KEY = "ALLOWED_CLIENT_AGENCIES";
const MAX_AGENCIES_PER_CLIENT = 1000;
const MODE_SELECTED = "selected";

/** Built-in clients: their own setting key and default when the key is unset. */
const BUILTIN_CLIENTS = {
  tak_aware: { key: "ALLOWED_CLIENT_TAK_AWARE", defaultOn: () => true },
  tak_tracker: { key: "ALLOWED_CLIENT_TAK_TRACKER", defaultOn: () => true },
  itak: { key: "SHOW_ITAK_LINKS", defaultOn: () => false },
  tak_lite_ios: { key: "ALLOWED_CLIENT_TAK_LITE_IOS", defaultOn: () => false },
  atak: { key: "ALLOWED_CLIENT_ATAK", defaultOn: () => true },
  tak_beacon: { key: "ALLOWED_CLIENT_TAK_BEACON", defaultOn: () => false },
  tak_lite_android: { key: "ALLOWED_CLIENT_TAK_LITE_ANDROID", defaultOn: () => false },
  live_map: { key: "ALLOWED_CLIENT_LIVE_MAP", defaultOn: () => true },
  cloudtak: {
    key: "ALLOWED_CLIENT_CLOUDTAK",
    defaultOn: (s) => !!String((s && s.CLOUDTAK_URL) || "").trim(),
  },
  data_package: { key: "ALLOWED_CLIENT_DATA_PACKAGE", defaultOn: () => false },
};

function normalizeSuffix(v) {
  return String(v == null ? "" : v).trim().toLowerCase();
}

/** Stored value → "all" | "off" | "selected"; anything unknown → the default. */
function parseStoredMode(raw, defaultOn) {
  if (raw === true) return "all";
  if (raw === false) return "off";
  const s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (s === "true") return "all";
  if (s === "false") return "off";
  if (s === MODE_SELECTED) return "selected";
  return defaultOn ? "all" : "off";
}

function customIdFromAppId(appId) {
  const m = /^custom:([a-z0-9_-]{1,40})$/.exec(String(appId || ""));
  return m ? m[1] : "";
}

function customClientsOf(settings) {
  return customClientsSvc.normalizeCustomClients(
    settings && settings[customClientsSvc.SETTINGS_KEY]
  );
}

function allAppIds(settings) {
  return Object.keys(BUILTIN_CLIENTS).concat(
    customClientsOf(settings).map((c) => "custom:" + c.id)
  );
}

/**
 * The mode the admin picked, before the empty-list rule. Unknown appId → "off".
 * The Settings page shows this one.
 */
function storedMode(settings, appId) {
  const s = settings || {};
  const def = BUILTIN_CLIENTS[appId];
  if (def) return parseStoredMode(s[def.key], def.defaultOn(s));
  const customId = customIdFromAppId(appId);
  if (!customId) return "off";
  const c = customClientsOf(s).find((x) => x.id === customId);
  if (!c) return "off";
  return parseStoredMode(c.enabled, true);
}

/** Parse ALLOWED_CLIENT_AGENCIES (JSON string or object) into appId → unique suffixes. No pruning. */
function parseAgencyLists(raw) {
  let obj = raw;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj || "{}");
    } catch (_) {
      obj = {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const appId of Object.keys(obj)) {
    if (!BUILTIN_CLIENTS[appId] && !customIdFromAppId(appId)) continue;
    const list = Array.isArray(obj[appId]) ? obj[appId] : [];
    const seen = new Set();
    for (const v of list) {
      const sfx = normalizeSuffix(v);
      if (!sfx || sfx.length > 64 || seen.has(sfx)) continue;
      seen.add(sfx);
      if (seen.size >= MAX_AGENCIES_PER_CLIENT) break;
    }
    out[appId] = Array.from(seen);
  }
  return out;
}

/**
 * Clean lists for saving: drop appIds that are not a client any more and
 * suffixes that are not an agency (when knownSuffixes is given).
 * Keeps empty lists so flipping back to Selected restores nothing surprising.
 */
function normalizeAgencyLists(raw, { settings, knownSuffixes } = {}) {
  const lists = parseAgencyLists(raw);
  const validApps = new Set(allAppIds(settings || {}));
  const known =
    knownSuffixes == null
      ? null
      : new Set(Array.from(knownSuffixes, normalizeSuffix).filter(Boolean));
  const out = {};
  for (const appId of Object.keys(lists)) {
    if (!validApps.has(appId)) continue;
    out[appId] = known ? lists[appId].filter((s) => known.has(s)) : lists[appId];
  }
  return out;
}

function agencyListFor(settings, appId) {
  const lists = parseAgencyLists(settings && settings[AGENCIES_KEY]);
  return lists[appId] || [];
}

/** Effective mode: "selected" with no agencies listed behaves as "off". */
function clientMode(settings, appId) {
  const mode = storedMode(settings, appId);
  if (mode === "selected" && agencyListFor(settings, appId).length === 0) return "off";
  return mode;
}

/**
 * @param {object} settings
 * @param {string} appId
 * @param {{ agencySuffix?: string, isGlobalAdmin?: boolean }} viewer
 */
function isClientVisibleTo(settings, appId, viewer) {
  const v = viewer || {};
  const mode = clientMode(settings, appId);
  if (mode === "all") return true;
  if (mode === "off") return false;
  if (v.isGlobalAdmin) return true;
  const sfx = normalizeSuffix(v.agencySuffix);
  if (!sfx) return false;
  return agencyListFor(settings, appId).includes(sfx);
}

/** Every appId (built-in and custom:<id>) this viewer may see. Extra per-client conditions stay with the caller. */
function visibleClientsFor(settings, viewer) {
  return allAppIds(settings).filter((appId) => isClientVisibleTo(settings, appId, viewer));
}

/**
 * Enroll QR formats an admin can show for a user (Users page Enroll QR picker).
 * One entry per distinct QR / link, naming every client the user's agency may see that uses it:
 *   "standard" - the tak:// enroll URL: TAK Aware, ATAK, and custom clients set to the standard QR
 *   "itak"     - the iTAK QR: iTAK, and custom clients set to the iTAK QR
 *   "scheme:N" - a custom client with its own Open In App link (urlScheme), one per distinct link
 * Custom clients with no enrollment QR are left out. The first entry is the default.
 * @returns {{ id: string, label: string, qr: "standard" | "itak", urlScheme?: string }[]}
 */
function enrollQrFormatsFor(settings, viewer) {
  const names = { standard: [], itak: [] };
  if (isClientVisibleTo(settings, "tak_aware", viewer)) names.standard.push("TAK Aware");
  if (isClientVisibleTo(settings, "atak", viewer)) names.standard.push("ATAK");
  if (isClientVisibleTo(settings, "itak", viewer)) names.itak.push("iTAK");
  const schemes = [];
  for (const c of customClientsOf(settings)) {
    if (c.enrollQr === "none") continue;
    if (!isClientVisibleTo(settings, "custom:" + c.id, viewer)) continue;
    if (c.urlScheme) {
      let g = schemes.find((x) => x.urlScheme === c.urlScheme && x.qr === c.enrollQr);
      if (!g) schemes.push((g = { urlScheme: c.urlScheme, qr: c.enrollQr, names: [] }));
      g.names.push(c.name);
    } else {
      names[c.enrollQr === "itak" ? "itak" : "standard"].push(c.name);
    }
  }
  const out = [];
  if (names.standard.length) out.push({ id: "standard", label: names.standard.join(" / "), qr: "standard" });
  if (names.itak.length) out.push({ id: "itak", label: names.itak.join(" / "), qr: "itak" });
  schemes.forEach((g, i) =>
    out.push({ id: "scheme:" + i, label: g.names.join(" / "), qr: g.qr, urlScheme: g.urlScheme })
  );
  return out;
}

/**
 * Viewer for a signed-in request. Home agency comes from the local user row
 * (Authentik attributes) or the username tail; global admins are flagged.
 */
function viewerFor(authUser, localUser) {
  let agencySuffix = "";
  try {
    const accessSvc = require("./access.service");
    agencySuffix = accessSvc.resolveAgencySuffixFromUser(localUser || authUser) || "";
  } catch (_) {
    agencySuffix = "";
  }
  return {
    agencySuffix: normalizeSuffix(agencySuffix),
    isGlobalAdmin: !!(authUser && authUser.isGlobalAdmin),
  };
}

function renameAgencyInLists(raw, oldSuffix, newSuffix) {
  const from = normalizeSuffix(oldSuffix);
  const to = normalizeSuffix(newSuffix);
  const lists = parseAgencyLists(raw);
  let changed = false;
  if (!from || !to || from === to) return { lists, changed };
  for (const appId of Object.keys(lists)) {
    if (!lists[appId].includes(from)) continue;
    const next = [];
    for (const s of lists[appId]) {
      const v = s === from ? to : s;
      if (!next.includes(v)) next.push(v);
    }
    lists[appId] = next;
    changed = true;
  }
  return { lists, changed };
}

function removeAgencyFromLists(raw, suffix) {
  const sfx = normalizeSuffix(suffix);
  const lists = parseAgencyLists(raw);
  let changed = false;
  if (!sfx) return { lists, changed };
  for (const appId of Object.keys(lists)) {
    if (!lists[appId].includes(sfx)) continue;
    lists[appId] = lists[appId].filter((s) => s !== sfx);
    changed = true;
  }
  return { lists, changed };
}

/** Agency token (suffix) rename: keep its Selected Agencies entries. Never throws. */
function cascadeAgencyRename(oldSuffix, newSuffix) {
  try {
    const settingsSvc = require("./settings.service");
    const { lists, changed } = renameAgencyInLists(
      settingsSvc.get(AGENCIES_KEY, "{}"),
      oldSuffix,
      newSuffix
    );
    if (changed) settingsSvc.updateSettings({ [AGENCIES_KEY]: JSON.stringify(lists) });
    return changed;
  } catch (err) {
    console.warn("[client-visibility] agency rename cascade failed:", err?.message || err);
    return false;
  }
}

/** Agency delete: drop it from every Selected Agencies list. Never throws. */
function cascadeAgencyDelete(suffix) {
  try {
    const settingsSvc = require("./settings.service");
    const { lists, changed } = removeAgencyFromLists(
      settingsSvc.get(AGENCIES_KEY, "{}"),
      suffix
    );
    if (changed) settingsSvc.updateSettings({ [AGENCIES_KEY]: JSON.stringify(lists) });
    return changed;
  } catch (err) {
    console.warn("[client-visibility] agency delete cascade failed:", err?.message || err);
    return false;
  }
}

module.exports = {
  AGENCIES_KEY,
  BUILTIN_CLIENTS,
  MAX_AGENCIES_PER_CLIENT,
  parseStoredMode,
  storedMode,
  clientMode,
  parseAgencyLists,
  normalizeAgencyLists,
  agencyListFor,
  isClientVisibleTo,
  visibleClientsFor,
  enrollQrFormatsFor,
  viewerFor,
  renameAgencyInLists,
  removeAgencyFromLists,
  cascadeAgencyRename,
  cascadeAgencyDelete,
};
