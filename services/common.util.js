/**
 * Small pure helpers shared by routes and services.
 * Must not require any other module, so it can be loaded from anywhere without a cycle.
 */

function safeStr(v) {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(value) {
  return safeStr(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toTitleCaseWords(str) {
  return String(str || "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function normalizeCountyName(raw) {
  let v = String(raw || "").trim().replace(/\s+/g, " ");
  if (!v) return "";
  const lower = v.toLowerCase();
  if (lower.endsWith(" county")) {
    const base = v.slice(0, lower.lastIndexOf(" county"));
    return toTitleCaseWords(base);
  }
  return toTitleCaseWords(v);
}

function stripTakPrefix(name) {
  const n = String(name || "").trim();
  return n.toLowerCase().startsWith("tak_") ? n.slice(4) : n;
}

function withTakPrefix(name, hadTak) {
  const n = String(name || "").trim();
  if (!n) return "";
  if (!hadTak) return n;
  return n.toLowerCase().startsWith("tak_") ? n : `tak_${n}`;
}

function parseCsvLine(line) {
  const raw = String(line ?? "").slice(0, 20000);
  const len = Math.min(raw.length, 20000);
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < len; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

async function runWithConcurrencyLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return;
  let index = 0;
  const workers = [];
  const maxWorkers = Math.max(1, Math.min(Number(limit) || 1, list.length));
  for (let i = 0; i < maxWorkers; i++) {
    workers.push(
      (async () => {
        while (true) {
          const current = index++;
          if (current >= list.length) break;
          await worker(list[current], current);
        }
      })()
    );
  }
  await Promise.all(workers);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function packageHash(record) {
  return String(
    record?.hash || record?.Hash || record?.sha256 || record?.uid || record?.id || ""
  ).trim();
}

function packageFilename(record) {
  return String(
    record?.filename ||
      record?.Filename ||
      record?.name ||
      record?.Name ||
      record?.original_filename ||
      ""
  ).trim();
}

function unwrapMissionList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function takErrMessage(err) {
  const d = err?.response?.data;
  if (d == null) return err?.message || "TAK request failed";
  if (typeof d === "string") return d.slice(0, 2000);
  if (typeof d === "object") {
    return d.error || d.message || d.detail || JSON.stringify(d).slice(0, 1500);
  }
  return String(d);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeFilenamePart(value) {
  return safeStr(value)
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

/** "5.8" → "5.8.0"; leaves non-numeric text alone. */
function normalizeAtakVersion(version) {
  const s = String(version || "").trim();
  const m = s.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return s;
  return `${m[1]}.${m[2]}.${m[3] != null ? m[3] : "0"}`;
}

module.exports = {
  normalizeAtakVersion,
  safeStr,
  escapeHtml,
  escapeXml,
  toTitleCaseWords,
  normalizeCountyName,
  stripTakPrefix,
  withTakPrefix,
  parseCsvLine,
  runWithConcurrencyLimit,
  haversineKm,
  packageHash,
  packageFilename,
  unwrapMissionList,
  takErrMessage,
  sleep,
  sanitizeFilenamePart,
};
