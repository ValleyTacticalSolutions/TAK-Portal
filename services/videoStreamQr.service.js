"use strict";

/**
 * Video Stream QR for the ICU ATAK plugin (#251).
 *
 * Admins set one stream server globally (global admins) or per agency (global
 * admins for any agency, agency admins for the agencies they manage). A stream
 * is on when its Server Address is filled (no separate on/off switch); an agency
 * stream overrides the global one for users whose home agency it is. Setup My Device shows the resolved stream as a QR code holding
 * only the plain stream URL, which ICU's StreamUrlParser reads:
 *
 *   rtsp://[user[:pass]@]host[:port]
 *   rtmp://host[:port][?user=..&pass=..]
 *   srt://host[:port][?streamid=publish::user:pass]
 *
 * Path and stream name are never included: one shared QR sets up many phones,
 * and each phone keeps its own unique path/name.
 *
 * Availability mode (Off / Selected / All in Settings > Supported TAK Clients):
 *   "false"    nobody sees the QR
 *   "selected" only the agencies picked in selectedAgencies: their own stream, else the global one
 *   "true"     every agency: its own stream, else the global one
 * Off is the default: a store with no saved mode is Off, whatever streams it holds.
 * Removing the last stream (global and every agency) resets the mode to Off.
 *
 * Stored in settings.json under VIDEO_STREAM_QR:
 *   { mode, selectedAgencies: [suffix], global: Entry|null, agencies: { <suffix>: Entry } }
 *   Entry = { protocol, address, port, username, passwordEnc }
 * The password is encrypted with cryptoSecrets and never sent back to the admin form.
 */

const SETTINGS_KEY = "VIDEO_STREAM_QR";
const PROTOCOLS = ["rtsp", "rtmp", "srt"];
const MODES = ["false", "selected", "true"];
const MAX_USERNAME = 128;
const MAX_PASSWORD = 256;
const HOSTNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV6_RE = /^[0-9A-Fa-f:.]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function normalizeSuffix(v) {
  return String(v == null ? "" : v).trim().toLowerCase();
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const protocol = PROTOCOLS.includes(String(raw.protocol || "").toLowerCase())
    ? String(raw.protocol).toLowerCase()
    : "rtsp";
  const portNum = parseInt(raw.port, 10);
  return {
    protocol,
    address: String(raw.address || "").trim(),
    port: Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : null,
    username: String(raw.username || ""),
    passwordEnc: String(raw.passwordEnc || ""),
  };
}

/** settings → { global, agencies } with every entry normalized. Never throws. */
function readStore(settings) {
  let raw = settings ? settings[SETTINGS_KEY] : null;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch (_) {
      raw = null;
    }
  }
  const out = { mode: "false", selectedAgencies: [], global: null, agencies: {} };
  if (!raw || typeof raw !== "object") return out;
  out.global = normalizeEntry(raw.global);
  if (raw.agencies && typeof raw.agencies === "object" && !Array.isArray(raw.agencies)) {
    for (const [k, v] of Object.entries(raw.agencies)) {
      const sfx = normalizeSuffix(k);
      const entry = normalizeEntry(v);
      if (sfx && entry) out.agencies[sfx] = entry;
    }
  }
  out.selectedAgencies = normalizeSuffixList(raw.selectedAgencies);
  const mode = raw.mode == null ? "" : String(raw.mode).trim().toLowerCase();
  if (MODES.includes(mode)) out.mode = mode;
  return out;
}

function normalizeSuffixList(list) {
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.map(normalizeSuffix).filter(Boolean))).sort();
}

/** A stream is on when its Server Address is filled. */
function isLive(entry) {
  return !!(entry && entry.address);
}

function hasAnyStream(store) {
  return isLive(store.global) || Object.values(store.agencies).some(isLive);
}

function isIpv6(address) {
  return address.includes(":");
}

/** Throws an Error with a user-facing message when the address is not a bare host. */
function validateAddress(address) {
  const a = String(address || "").trim();
  if (!a) throw new Error("Server Address is required.");
  if (/[/@?#\s]/.test(a)) {
    throw new Error("Server Address must be a hostname or IP address (no rtsp://, path or port).");
  }
  const bare = a.startsWith("[") && a.endsWith("]") ? a.slice(1, -1) : a;
  if (isIpv6(bare)) {
    if (!IPV6_RE.test(bare)) throw new Error("Server Address must be a hostname or IP address.");
    return bare;
  }
  if (!HOSTNAME_RE.test(bare)) {
    throw new Error("Server Address must be a hostname or IP address (no rtsp://, path or port).");
  }
  return bare;
}

function validatePort(port) {
  if (port === undefined || port === null || String(port).trim() === "") return null;
  const s = String(port).trim();
  const n = /^\d+$/.test(s) ? parseInt(s, 10) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error("Port must be 1-65535.");
  return n;
}

function validateText(value, label, max) {
  const s = String(value == null ? "" : value);
  if (s.length > max) throw new Error(`${label} is too long.`);
  if (CONTROL_RE.test(s)) throw new Error(`${label} has invalid characters.`);
  return s;
}

/**
 * The plain stream URL ICU reads (see the header). Credentials are URL-encoded.
 * Returns "" when there is no address.
 */
function buildStreamUrl(entry, password) {
  if (!entry || !entry.address) return "";
  const protocol = PROTOCOLS.includes(entry.protocol) ? entry.protocol : "rtsp";
  const host = isIpv6(entry.address) ? `[${entry.address}]` : entry.address;
  const hostPort = entry.port ? `${host}:${entry.port}` : host;
  const user = String(entry.username || "");
  const pass = String(password || "");
  const enc = encodeURIComponent;

  if (protocol === "rtsp") {
    let userinfo = "";
    if (user || pass) userinfo = enc(user) + (pass ? ":" + enc(pass) : "") + "@";
    return `rtsp://${userinfo}${hostPort}`;
  }
  if (protocol === "rtmp") {
    const q = [];
    if (user) q.push("user=" + enc(user));
    if (pass) q.push("pass=" + enc(pass));
    return `rtmp://${hostPort}${q.length ? "?" + q.join("&") : ""}`;
  }
  // SRT: credentials ride in the stream id after an empty path, so ICU keeps the phone's own path.
  if (user || pass) {
    return `srt://${hostPort}?streamid=publish::${enc(user)}${pass ? ":" + enc(pass) : ""}`;
  }
  return `srt://${hostPort}`;
}

function decryptPassword(entry) {
  if (!entry || !entry.passwordEnc) return "";
  return require("./cryptoSecrets").decryptSecret(entry.passwordEnc);
}

/**
 * Entry that applies to a viewer, by mode: Off → none; Selected → only users of
 * a picked agency; All → everyone. Then their agency's stream if it has an
 * address, else the global one. Null when none applies.
 */
function resolveEntryFor(settings, viewer) {
  const store = readStore(settings);
  if (store.mode === "false") return null;
  const sfx = normalizeSuffix(viewer && viewer.agencySuffix);
  if (store.mode === "selected" && (!sfx || !store.selectedAgencies.includes(sfx))) return null;
  const own = sfx ? store.agencies[sfx] : null;
  if (isLive(own)) return own;
  return isLive(store.global) ? store.global : null;
}

function isAvailableFor(settings, viewer) {
  return !!resolveEntryFor(settings, viewer);
}

/** { url, protocol, address, port } for the viewer, or null. Decrypts the password. */
function resolveStreamFor(settings, viewer) {
  const entry = resolveEntryFor(settings, viewer);
  if (!entry) return null;
  const url = buildStreamUrl(entry, decryptPassword(entry));
  if (!url) return null;
  return { url, protocol: entry.protocol, address: entry.address, port: entry.port };
}

/** Admin form view of an entry: never includes the password. */
function maskEntry(entry) {
  if (!entry) return null;
  return {
    protocol: entry.protocol,
    address: entry.address,
    port: entry.port,
    username: entry.username,
    hasPassword: !!entry.passwordEnc,
  };
}

/**
 * Scopes an admin may edit: "global" (global admins) and "agency:<suffix>".
 * Global admins get every agency; agency admins get their allowedAgencySuffixes.
 * With `store` in Selected mode, only the picked agencies are listed and the
 * global scope reads "All Agencies" (it reaches only the picked ones).
 */
function editableScopesFor(authUser, agencies, store) {
  if (!authUser) return [];
  const list = Array.isArray(agencies) ? agencies : [];
  const picked = store && store.mode === "selected" ? new Set(store.selectedAgencies || []) : null;
  const out = [];
  let allowed;
  if (authUser.isGlobalAdmin) {
    out.push({ scope: "global", label: picked ? "All Agencies" : "All Agencies (Global)" });
    allowed = null;
  } else if (authUser.isAgencyAdmin) {
    allowed = new Set(
      (Array.isArray(authUser.allowedAgencySuffixes) ? authUser.allowedAgencySuffixes : [])
        .map(normalizeSuffix)
        .filter(Boolean)
    );
  } else {
    return [];
  }
  const seen = new Set();
  for (const a of list) {
    const sfx = normalizeSuffix(a && a.suffix);
    if (!sfx || seen.has(sfx)) continue;
    if (allowed && !allowed.has(sfx)) continue;
    if (picked && !picked.has(sfx)) continue;
    seen.add(sfx);
    out.push({ scope: "agency:" + sfx, label: String((a && a.name) || sfx) });
  }
  return out;
}

function canEditScope(authUser, scope, agencies, settings) {
  const store = settings ? readStore(settings) : null;
  return editableScopesFor(authUser, agencies, store).some((s) => s.scope === scope);
}

/** Masked config for the scopes this admin may edit. */
function adminViewFor(settings, authUser, agencies) {
  const store = readStore(settings);
  const scopes = editableScopesFor(authUser, agencies, store);
  const configs = {};
  for (const s of scopes) {
    if (s.scope === "global") configs.global = maskEntry(store.global);
    else configs[s.scope] = maskEntry(store.agencies[s.scope.slice("agency:".length)] || null);
  }
  return {
    mode: store.mode,
    selectedAgencies: store.selectedAgencies,
    scopes,
    configs,
    globalConfigured: isLive(store.global),
    anyStream: hasAnyStream(store),
  };
}

/**
 * Summary for the Settings row: { mode, selectedAgencies, globalOn, agencies: [suffix with a stream] }.
 * With no stream anywhere the row shows Off, whatever mode was last picked.
 */
function summaryOf(settings) {
  const store = readStore(settings);
  return {
    mode: hasAnyStream(store) ? store.mode : "false",
    selectedAgencies: store.selectedAgencies,
    globalOn: isLive(store.global),
    agencies: Object.keys(store.agencies).filter((k) => isLive(store.agencies[k])).sort(),
  };
}

/**
 * Save the Off / Selected / All mode, and the Selected agency list when
 * `selectedAgencies` is an array. Throws on an unknown mode.
 */
function saveMode(settingsSvc, mode, selectedAgencies) {
  const m = String(mode == null ? "" : mode).trim().toLowerCase();
  if (!MODES.includes(m)) throw new Error("Mode must be Off, Selected or All.");
  const store = readStore(settingsSvc.getSettings() || {});
  store.mode = m;
  if (Array.isArray(selectedAgencies)) store.selectedAgencies = normalizeSuffixList(selectedAgencies);
  writeStore(settingsSvc, store);
  return { mode: store.mode, selectedAgencies: store.selectedAgencies };
}

/** No stream left anywhere: back to Off (Justin, Dec 9). */
function resetModeIfEmpty(store) {
  if (!hasAnyStream(store)) store.mode = "false";
}

function scopeSuffix(scope) {
  const s = String(scope || "");
  return s.startsWith("agency:") ? normalizeSuffix(s.slice("agency:".length)) : "";
}

function writeStore(settingsSvc, store) {
  const current = settingsSvc.getSettings() || {};
  settingsSvc.saveSettings({ ...current, [SETTINGS_KEY]: store });
}

/**
 * Validate and save one scope. A filled Server Address turns the stream on; a
 * blank one removes that scope's stream (an agency then falls back to global).
 * Password: a non-empty `password` replaces it, `clearPassword` removes it,
 * otherwise the saved one is kept. When no stream is left anywhere the mode
 * resets to Off. Returns { config (masked, null when removed), mode }.
 * Throws Error (user-facing message) on bad input.
 */
function saveScope(settingsSvc, scope, input) {
  const body = input || {};
  const protocolRaw = String(body.protocol || "rtsp").trim().toLowerCase();
  if (!PROTOCOLS.includes(protocolRaw)) throw new Error("Protocol must be RTSP, RTMP or SRT.");
  const addressRaw = String(body.address || "").trim();
  const address = addressRaw ? validateAddress(addressRaw) : "";
  const port = validatePort(body.port);
  const username = validateText(body.username, "Username", MAX_USERNAME);
  const newPassword = validateText(body.password, "Password", MAX_PASSWORD);

  const store = readStore(settingsSvc.getSettings() || {});
  const sfx = scopeSuffix(scope);
  if (scope !== "global" && !sfx) throw new Error("Unknown scope.");
  const prev = scope === "global" ? store.global : store.agencies[sfx];

  if (!address) {
    if (scope === "global") store.global = null;
    else delete store.agencies[sfx];
    resetModeIfEmpty(store);
    writeStore(settingsSvc, store);
    return { config: null, mode: store.mode };
  }

  let passwordEnc = prev ? prev.passwordEnc : "";
  if (body.clearPassword === true || body.clearPassword === "true") passwordEnc = "";
  if (newPassword) passwordEnc = require("./cryptoSecrets").encryptSecret(newPassword);

  const entry = { protocol: protocolRaw, address, port, username, passwordEnc };
  if (scope === "global") store.global = entry;
  else store.agencies[sfx] = entry;
  writeStore(settingsSvc, store);
  return { config: maskEntry(entry), mode: store.mode };
}

/**
 * Remove an agency's override so it falls back to the global stream. Resets the
 * mode to Off when no stream is left. Returns { removed, mode }.
 */
function removeAgencyOverride(settingsSvc, scope) {
  const sfx = scopeSuffix(scope);
  if (!sfx) throw new Error("Only an agency override can be removed.");
  const store = readStore(settingsSvc.getSettings() || {});
  if (!store.agencies[sfx]) return { removed: false, mode: store.mode };
  delete store.agencies[sfx];
  resetModeIfEmpty(store);
  writeStore(settingsSvc, store);
  return { removed: true, mode: store.mode };
}

/** Agency token rename: move its entry to the new suffix. Never throws. */
function cascadeAgencyRename(oldSuffix, newSuffix) {
  try {
    const from = normalizeSuffix(oldSuffix);
    const to = normalizeSuffix(newSuffix);
    if (!from || !to || from === to) return false;
    const settingsSvc = require("./settings.service");
    const store = readStore(settingsSvc.getSettings() || {});
    const picked = store.selectedAgencies.includes(from);
    if (!store.agencies[from] && !picked) return false;
    if (store.agencies[from]) {
      store.agencies[to] = store.agencies[from];
      delete store.agencies[from];
    }
    if (picked) store.selectedAgencies = normalizeSuffixList(store.selectedAgencies.map((s) => (s === from ? to : s)));
    writeStore(settingsSvc, store);
    return true;
  } catch (err) {
    console.warn("[video-stream-qr] agency rename cascade failed:", err?.message || err);
    return false;
  }
}

/** Agency delete: drop its entry. Never throws. */
function cascadeAgencyDelete(suffix) {
  try {
    const sfx = normalizeSuffix(suffix);
    if (!sfx) return false;
    const settingsSvc = require("./settings.service");
    const store = readStore(settingsSvc.getSettings() || {});
    const picked = store.selectedAgencies.includes(sfx);
    if (!store.agencies[sfx] && !picked) return false;
    delete store.agencies[sfx];
    store.selectedAgencies = store.selectedAgencies.filter((s) => s !== sfx);
    resetModeIfEmpty(store);
    writeStore(settingsSvc, store);
    return true;
  } catch (err) {
    console.warn("[video-stream-qr] agency delete cascade failed:", err?.message || err);
    return false;
  }
}

module.exports = {
  SETTINGS_KEY,
  PROTOCOLS,
  MODES,
  readStore,
  isLive,
  summaryOf,
  saveMode,
  buildStreamUrl,
  resolveEntryFor,
  resolveStreamFor,
  isAvailableFor,
  maskEntry,
  editableScopesFor,
  canEditScope,
  adminViewFor,
  saveScope,
  removeAgencyOverride,
  cascadeAgencyRename,
  cascadeAgencyDelete,
  validateAddress,
  validatePort,
};
