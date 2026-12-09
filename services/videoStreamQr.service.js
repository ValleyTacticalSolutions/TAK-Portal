"use strict";

/**
 * Video Stream QR for the ICU ATAK plugin (#251).
 *
 * Admins set one stream server globally (global admins) or per agency (global
 * admins for any agency, agency admins for the agencies they manage). An agency
 * entry, even one switched off, overrides the global one for users whose home
 * agency it is. Setup My Device shows the resolved stream as a QR code holding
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
 *   "selected" only agencies with their own stream (the global one is ignored)
 *   "true"     every agency: its own stream, else the global one
 * A store saved before the mode existed derives it (global on → All, any agency → Selected).
 *
 * Stored in settings.json under VIDEO_STREAM_QR:
 *   { mode, global: Entry|null, agencies: { <suffix>: Entry } }
 *   Entry = { enabled, protocol, address, port, username, passwordEnc }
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
    enabled: raw.enabled === true,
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
  const out = { mode: "false", modeSet: false, global: null, agencies: {} };
  if (!raw || typeof raw !== "object") return out;
  out.global = normalizeEntry(raw.global);
  if (raw.agencies && typeof raw.agencies === "object" && !Array.isArray(raw.agencies)) {
    for (const [k, v] of Object.entries(raw.agencies)) {
      const sfx = normalizeSuffix(k);
      const entry = normalizeEntry(v);
      if (sfx && entry) out.agencies[sfx] = entry;
    }
  }
  const mode = raw.mode == null ? "" : String(raw.mode).trim().toLowerCase();
  if (MODES.includes(mode)) {
    out.mode = mode;
    out.modeSet = true;
  } else if (isLive(out.global)) out.mode = "true";
  else if (Object.values(out.agencies).some(isLive)) out.mode = "selected";
  return out;
}

function isLive(entry) {
  return !!(entry && entry.enabled && entry.address);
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
 * Entry that applies to a viewer, by mode: Off → none; Selected → their home
 * agency's entry only; All → their agency's entry if one exists, else the global one.
 * Null when none applies, it is off, or has no address.
 */
function resolveEntryFor(settings, viewer) {
  const store = readStore(settings);
  if (store.mode === "false") return null;
  const sfx = normalizeSuffix(viewer && viewer.agencySuffix);
  const own = sfx ? store.agencies[sfx] : null;
  const entry = own || (store.mode === "true" ? store.global : null);
  return isLive(entry) ? entry : null;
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
    enabled: !!entry.enabled,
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
 */
function editableScopesFor(authUser, agencies) {
  if (!authUser) return [];
  const list = Array.isArray(agencies) ? agencies : [];
  const out = [];
  let allowed;
  if (authUser.isGlobalAdmin) {
    out.push({ scope: "global", label: "All Agencies (Global)" });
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
    seen.add(sfx);
    out.push({ scope: "agency:" + sfx, label: String((a && a.name) || sfx) });
  }
  return out;
}

function canEditScope(authUser, scope, agencies) {
  return editableScopesFor(authUser, agencies).some((s) => s.scope === scope);
}

/** Masked config for the scopes this admin may edit. */
function adminViewFor(settings, authUser, agencies) {
  const store = readStore(settings);
  const scopes = editableScopesFor(authUser, agencies);
  const configs = {};
  for (const s of scopes) {
    if (s.scope === "global") configs.global = maskEntry(store.global);
    else configs[s.scope] = maskEntry(store.agencies[s.scope.slice("agency:".length)] || null);
  }
  return { mode: store.mode, scopes, configs, globalConfigured: isLive(store.global) };
}

/** Off / Selected / All summary for the Settings row: { mode, globalOn, agencies: [suffix] }. */
function summaryOf(settings) {
  const store = readStore(settings);
  return {
    mode: store.mode,
    globalOn: isLive(store.global),
    agencies: Object.keys(store.agencies).filter((k) => isLive(store.agencies[k])).sort(),
  };
}

/** Save the Off / Selected / All mode. Throws on an unknown mode. */
function saveMode(settingsSvc, mode) {
  const m = String(mode == null ? "" : mode).trim().toLowerCase();
  if (!MODES.includes(m)) throw new Error("Mode must be Off, Selected or All.");
  const store = readStore(settingsSvc.getSettings() || {});
  store.mode = m;
  store.modeSet = true;
  writeStore(settingsSvc, store);
  return m;
}

function scopeSuffix(scope) {
  const s = String(scope || "");
  return s.startsWith("agency:") ? normalizeSuffix(s.slice("agency:".length)) : "";
}

// A derived mode (store saved before the mode existed) is not written, so it keeps following the streams.
function writeStore(settingsSvc, store) {
  const current = settingsSvc.getSettings() || {};
  const { mode, modeSet, ...rest } = store;
  const out = modeSet ? { mode, ...rest } : rest;
  settingsSvc.saveSettings({ ...current, [SETTINGS_KEY]: out });
}

/**
 * Validate and save one scope. Password: a non-empty `password` replaces it,
 * `clearPassword` removes it, otherwise the saved one is kept.
 * Throws Error (user-facing message) on bad input.
 */
function saveScope(settingsSvc, scope, input) {
  const body = input || {};
  const enabled = body.enabled === true || body.enabled === "true" || body.enabled === "on";
  const protocolRaw = String(body.protocol || "rtsp").trim().toLowerCase();
  if (!PROTOCOLS.includes(protocolRaw)) throw new Error("Protocol must be RTSP, RTMP or SRT.");
  const addressRaw = String(body.address || "").trim();
  const address = enabled || addressRaw ? validateAddress(addressRaw) : "";
  const port = validatePort(body.port);
  const username = validateText(body.username, "Username", MAX_USERNAME);
  const newPassword = validateText(body.password, "Password", MAX_PASSWORD);

  const store = readStore(settingsSvc.getSettings() || {});
  const sfx = scopeSuffix(scope);
  if (scope !== "global" && !sfx) throw new Error("Unknown scope.");
  const prev = scope === "global" ? store.global : store.agencies[sfx];

  let passwordEnc = prev ? prev.passwordEnc : "";
  if (body.clearPassword === true || body.clearPassword === "true") passwordEnc = "";
  if (newPassword) passwordEnc = require("./cryptoSecrets").encryptSecret(newPassword);

  const entry = { enabled, protocol: protocolRaw, address, port, username, passwordEnc };
  if (scope === "global") store.global = entry;
  else store.agencies[sfx] = entry;
  writeStore(settingsSvc, store);
  return maskEntry(entry);
}

/** Remove an agency's override so it falls back to the global stream. */
function removeAgencyOverride(settingsSvc, scope) {
  const sfx = scopeSuffix(scope);
  if (!sfx) throw new Error("Only an agency override can be removed.");
  const store = readStore(settingsSvc.getSettings() || {});
  if (!store.agencies[sfx]) return false;
  delete store.agencies[sfx];
  writeStore(settingsSvc, store);
  return true;
}

/** Agency token rename: move its entry to the new suffix. Never throws. */
function cascadeAgencyRename(oldSuffix, newSuffix) {
  try {
    const from = normalizeSuffix(oldSuffix);
    const to = normalizeSuffix(newSuffix);
    if (!from || !to || from === to) return false;
    const settingsSvc = require("./settings.service");
    const store = readStore(settingsSvc.getSettings() || {});
    if (!store.agencies[from]) return false;
    store.agencies[to] = store.agencies[from];
    delete store.agencies[from];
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
    if (!store.agencies[sfx]) return false;
    delete store.agencies[sfx];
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
