"use strict";

/**
 * Email a user their device links from the Users page (#243):
 *   - Enrollment link: a fresh enrollment token, one entry per client format the
 *     user's home agency may use (same list as the Users page Enroll QR picker).
 *   - Preferences link: the ATAK / TAK Aware device preferences link.
 *
 * Each link is sent with its QR code inline (cid image) so it can be opened on the
 * phone or scanned from another screen. The token lifetime is EMAIL_LINK_TTL_MINUTES.
 * Always CC / Always BCC are left out because the mail carries a sign-in token.
 */

const crypto = require("crypto");
const { getInt } = require("./env");

const DEFAULT_TTL_MINUTES = 60;
const MIN_TTL_MINUTES = 5;
const MAX_TTL_MINUTES = 1440;

function getEmailLinkTtlMinutes() {
  const n = getInt("EMAIL_LINK_TTL_MINUTES", DEFAULT_TTL_MINUTES);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TTL_MINUTES;
  return Math.min(MAX_TTL_MINUTES, Math.max(MIN_TTL_MINUTES, Math.round(n)));
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Enrollment entries for one user and token, from the Supported TAK Clients formats
 * (`enrollQrFormatsFor`). Each entry: { id, label, qrPayload, enrollUrl, canOpen? }.
 *   standard  → QR and link are the tak:// enroll URL
 *   itak      → QR is the iTAK JSON payload (one registration id shared); no open-in-app link
 *   scheme:N  → link is the custom client's own URL scheme; QR follows its enrollQr type
 * Shared by POST /api/users/enroll-qr (display QRs) and the emailed links.
 */
function enrollFormatEntries({ settings, viewer, takHost, username, token, enrollUrl }) {
  const qrSvc = require("./qr.service");
  const clientVisibility = require("./clientVisibility.service");
  const out = [];
  let itakPayload = null;
  for (const fmt of clientVisibility.enrollQrFormatsFor(settings || {}, viewer)) {
    const entry = { id: fmt.id, label: fmt.label, qrPayload: enrollUrl, enrollUrl };
    if (fmt.qr === "itak") {
      if (!itakPayload) {
        itakPayload = qrSvc.buildItakEnrollPayload({
          host: takHost,
          username,
          token,
          registrationId: crypto.randomUUID(),
        });
        if (!itakPayload) continue;
      }
      entry.qrPayload = itakPayload;
    }
    if (fmt.urlScheme) {
      entry.enrollUrl = require("./customTakClients.service").buildOpenInAppUrl(fmt.urlScheme, {
        host: takHost || "",
        username,
        token,
      });
    } else if (fmt.qr === "itak") {
      // iTAK enrolls only by scanning: its link is the payload, and it can't be opened.
      entry.enrollUrl = itakPayload;
      entry.canOpen = false;
    }
    out.push(entry);
  }
  return out;
}

// "in 60 minutes (Dec 13, 2026, 1:48 PM UTC)". Intl refuses dateStyle together with
// timeZoneName, so the parts are spelled out.
function formatExpiry(expiresAt, now = Date.now()) {
  const t = new Date(expiresAt);
  if (!Number.isFinite(t.getTime())) return "";
  let at;
  try {
    at = t.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch (_) {
    at = t.toISOString();
  }
  const minutes = Math.max(1, Math.round((t.getTime() - now) / 60000));
  return `in ${minutes} minute${minutes === 1 ? "" : "s"} (${at})`;
}

function linkSectionHtml({ title, url, canOpen, cid, openText }) {
  const parts = [
    `<h3 style="margin:18px 0 8px; font-size:16px; line-height:22px; color:#111827;">${escapeHtml(title)}</h3>`,
  ];
  if (canOpen && url) {
    parts.push(
      `<p style="margin:0 0 10px;"><a href="${escapeHtml(url)}" style="font-size:16px; font-weight:700; color:#2e6da4;">${escapeHtml(openText)}</a></p>`
    );
  }
  parts.push(
    `<p style="margin:0 0 6px; font-size:13px; line-height:19px; color:#6b7280;">${
      canOpen && url ? "Or scan this QR code from another screen:" : "Scan this QR code in the app from another screen:"
    }</p>`,
    `<p style="margin:0 0 12px;"><img src="cid:${escapeHtml(cid)}" width="240" height="240" alt="${escapeHtml(title)} QR Code" style="display:block; width:240px; height:240px; border:0;" /></p>`
  );
  return parts.join("\n");
}

/**
 * Send the email. `enroll` / `pref` pick which links go in it.
 * Returns { to, enroll: {...}|null, pref: {...}|null } for the audit entry (no token).
 * Throws an Error with `.status` (400/500) when it can't be sent.
 */
async function sendDeviceLinksEmail({ targetUser, enroll = true, pref = true } = {}) {
  const emailSvc = require("./email.service");
  const usersSvc = require("./users.service");
  const qrSvc = require("./qr.service");
  const tokensSvc = require("./authentikTokens.service");
  const settingsSvc = require("./settings.service");
  const accessSvc = require("./access.service");
  const { renderTemplate } = require("./emailTemplates.service");

  if (!enroll && !pref) throw httpError(400, "Pick at least one link to email.");
  if (!targetUser || targetUser.pk == null) throw httpError(404, "User not found");
  if (targetUser.is_active === false) throw httpError(400, "This user is disabled.");
  if (!emailSvc.isEmailEnabled()) {
    throw httpError(400, "Email is turned off. Turn it on in Settings → Email.");
  }

  const built = await usersSvc.buildUserAccountWelcomeEmailVars(targetUser, undefined);
  if (!built || !built.to) throw httpError(400, "This user has no email on file.");

  const username = String(targetUser.username || "").trim();
  const sections = [];
  const textLines = [];
  const attachments = [];
  const cidByPayload = new Map();
  async function cidFor(payload) {
    if (cidByPayload.has(payload)) return cidByPayload.get(payload);
    const cid = `qr${cidByPayload.size + 1}@takportal`;
    cidByPayload.set(payload, cid);
    attachments.push({
      filename: `tak-${username}-qr-${cidByPayload.size}.png`,
      content: await qrSvc.generateDownloadPng(payload, username),
      cid,
    });
    return cid;
  }

  const result = { to: built.to, enroll: null, pref: null };
  let expiresText = "";

  if (enroll) {
    if (!qrSvc.getTakUrl()) {
      throw httpError(400, "TAK_URL is not configured. Set it in Settings (TAK URL).");
    }
    const ttlMinutes = getEmailLinkTtlMinutes();
    const { identifier, key, expiresAt } = await tokensSvc.getOrCreateEnrollmentAppPassword({
      username,
      userId: String(targetUser.pk),
      ttlMinutes,
      fresh: true,
    });
    const enrollUrl = qrSvc.buildEnrollUrl({ username, token: key });
    let entries = enrollFormatEntries({
      settings: settingsSvc.getSettings() || {},
      viewer: { agencySuffix: accessSvc.resolveAgencySuffixFromUser(targetUser) || "", isGlobalAdmin: false },
      takHost: qrSvc.getTakHost(),
      username,
      token: key,
      enrollUrl,
    });
    if (!entries.length) {
      entries = [{ id: "standard", label: "TAK", qrPayload: enrollUrl, enrollUrl }];
    }
    for (const e of entries) {
      const canOpen = e.canOpen !== false;
      const title = `Enrollment: ${e.label}`;
      sections.push(
        linkSectionHtml({
          title,
          url: e.enrollUrl,
          canOpen,
          cid: await cidFor(e.qrPayload),
          openText: "Enroll In App",
        })
      );
      textLines.push(title, canOpen ? e.enrollUrl : "Scan the attached QR code in the app.", "");
    }
    expiresText = formatExpiry(expiresAt);
    result.enroll = {
      tokenIdentifier: identifier,
      expiresAt,
      ttlMinutes,
      formats: entries.map((e) => e.id),
    };
  }

  if (pref) {
    const prefQr = await usersSvc.buildPreferenceQrForUser(targetUser);
    const preferenceUrl = prefQr && prefQr.preferenceUrl;
    if (!preferenceUrl) throw httpError(400, "No preferences link could be built for this user.");
    const title = "Device Preferences (ATAK / TAK Aware)";
    sections.push(
      linkSectionHtml({
        title,
        url: preferenceUrl,
        canOpen: true,
        cid: await cidFor(preferenceUrl),
        openText: "Apply Preferences In App",
      })
    );
    textLines.push(title, preferenceUrl, "");
    result.pref = { callsign: prefQr.callsign || null };
  }

  const expiresHtml = expiresText
    ? `<p style="margin:0 0 12px; font-size:14px; line-height:21px; color:#b91c1c; font-weight:700;">The enrollment link expires ${escapeHtml(expiresText)}. Ask your administrator for a new one after that.</p>`
    : "";
  const html = renderTemplate("device_links.html", {
    ...built.vars,
    expiresText,
    expiresBlock: expiresHtml,
    linksBlock: sections.join("\n"),
  });
  const greeting = `Hi ${[built.vars.firstName, built.vars.lastName].filter(Boolean).join(" ") || "there"},`;
  const text = [
    greeting,
    "",
    "Open these links on the device you use for TAK.",
    expiresText ? `The enrollment link expires ${expiresText}.` : "",
    "",
    `Username: ${username}`,
    "",
    ...textLines,
    "This message was sent by TAK Portal. Please do not reply to this email.",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");

  const subject = enroll && pref
    ? "Your TAK Device Setup Links"
    : enroll
      ? "Your TAK Enrollment Link"
      : "Your TAK Device Preferences Link";

  const sent = await emailSvc.sendMail({
    to: built.to,
    subject,
    text,
    html,
    attachments,
    skipCopies: true,
  });
  if (!sent || sent.skipped) throw httpError(400, "Email is turned off. Turn it on in Settings → Email.");
  if (!sent.sent) throw httpError(500, `Email failed to send: ${sent.error || "unknown error"}`);
  return result;
}

module.exports = {
  DEFAULT_TTL_MINUTES,
  getEmailLinkTtlMinutes,
  enrollFormatEntries,
  formatExpiry,
  sendDeviceLinksEmail,
};
