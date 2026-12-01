/**
 * Serving a mission attachment to the browser (Live Map "Contents" list opens
 * it in a new tab). Files are user uploads served from the portal origin, so
 * only types a browser renders without running script open inline; everything
 * else downloads. Every response also carries a sandbox CSP and nosniff.
 */
const {
  listMissionAttachmentEntries,
  contentHash,
  contentName,
  contentMime,
} = require("./missionContents.util");

const INLINE_EXT = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  txt: "text/plain; charset=utf-8",
  csv: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  json: "text/plain; charset=utf-8",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || "").trim());
  return m ? m[1].toLowerCase() : "";
}

/** Header-safe download name (no path, quotes or control characters). */
function safeFileName(name, fallback) {
  const base = String(name || "")
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f"\r\n]/g, "")
    .trim();
  return (base || fallback || "attachment").slice(0, 150);
}

/**
 * @returns {{ contentType: string, disposition: "inline"|"attachment", fileName: string }}
 */
function describeAttachment(entry, hash) {
  const fileName = safeFileName(contentName(entry), hash);
  const ext = extOf(fileName);
  const mime = contentMime(entry);
  let inlineType = INLINE_EXT[ext] || "";
  if (!inlineType && /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|wav))$/.test(mime)) {
    inlineType = mime;
  }
  if (inlineType) {
    return { contentType: inlineType, disposition: "inline", fileName };
  }
  return {
    contentType: "application/octet-stream",
    disposition: "attachment",
    fileName,
  };
}

/** The mission's attachment entry for a hash, or null (never serve a hash the mission does not list). */
function findAttachmentEntry(missionPayload, hash) {
  const key = String(hash || "").trim().toLowerCase();
  if (!key) return null;
  return (
    listMissionAttachmentEntries(missionPayload).find(
      (e) => contentHash(e).toLowerCase() === key
    ) || null
  );
}

function applyAttachmentHeaders(res, info, length) {
  res.setHeader("Content-Type", info.contentType);
  res.setHeader(
    "Content-Disposition",
    `${info.disposition}; filename="${info.fileName}"`
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Chrome's PDF viewer does not load under a sandbox CSP; PDFs run no page script.
  if (info.contentType !== "application/pdf") {
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src 'self'");
  }
  res.setHeader("Cache-Control", "private, max-age=300");
  if (length != null) res.setHeader("Content-Length", String(length));
}

module.exports = {
  describeAttachment,
  findAttachmentEntry,
  applyAttachmentHeaders,
  safeFileName,
};
