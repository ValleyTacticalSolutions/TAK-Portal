const express = require("express");
const crypto = require("crypto");
const router = express.Router();

const qrSvc = require("../services/qr.service");
const tokensSvc = require("../services/authentikTokens.service");
const usersSvc = require("../services/users.service");
const auditSvc = require("../services/auditLog.service");
const enrollmentPkg = require("../services/enrollmentPackage.service");
const customClientsSvc = require("../services/customTakClients.service");
const settingsSvc = require("../services/settings.service");
const clientVisibility = require("../services/clientVisibility.service");
const videoStreamSvc = require("../services/videoStreamQr.service");
const agenciesSvc = require("../services/agencies.service");
const { getBool } = require("../services/env");

const NOT_AVAILABLE_TO_AGENCY = "This client is not available to your agency.";

function viewerOf(user) {
  return clientVisibility.viewerFor(user, user && user.localUser);
}

function requireLoggedIn(req, res) {
  const u = req.authentikUser;
  if (!u || !u.username) {
    res.status(401).json({ ok: false, error: "Authentication required" });
    return null;
  }
  return u;
}

async function requireActiveLoggedIn(req, res) {
  const user = requireLoggedIn(req, res);
  if (!user) return null;

  // Postgres-only lookup. Authentik uid is often a UUID that is neither local
  // users.id nor authentik_pk, so this falls back to username.
  const localUser = await usersSvc.getLocalUserForAuth(user);
  if (!localUser || localUser.is_active === false) {
    res.status(403).json({ ok: false, error: "Account is disabled" });
    return null;
  }
  user.localUser = localUser;
  return user;
}

router.post("/enroll-qr", async (req, res) => {
  try {
    const user = await requireActiveLoggedIn(req, res);
    if (!user) return;

    const takUrl = qrSvc.getTakUrl();
    if (!takUrl) {
      return res.status(500).json({
        ok: false,
        error:
          "TAK_URL is not configured. Set it in Settings (TAK URL) or via the TAK_URL environment variable.",
      });
    }

    const isItak = req.body && String(req.body.app || "").toLowerCase() === "itak";

    // Optional: which admin-defined custom client asked. It must be visible to this
    // user (Off, or Selected Agencies without the user's agency → 403).
    let customClient = null;
    const customId = String((req.body && req.body.customClientId) || "").trim().toLowerCase();
    if (customId) {
      const cfg = settingsSvc.getSettings() || {};
      if (!clientVisibility.isClientVisibleTo(cfg, "custom:" + customId, viewerOf(user))) {
        return res.status(403).json({ ok: false, error: NOT_AVAILABLE_TO_AGENCY });
      }
      customClient =
        customClientsSvc
          .normalizeCustomClients(cfg[customClientsSvc.SETTINGS_KEY])
          .find((c) => c.id === customId) || null;
    }

    const { identifier, key, expiresAt } =
      await tokensSvc.getOrCreateEnrollmentAppPassword({
        username: user.username,
        userId: user.uid || null,
      });

    let enrollUrl = "";
    let itakPayload = null;
    let qrContent = null;

    if (isItak) {
      const host = qrSvc.getTakHost();
      itakPayload = qrSvc.buildItakEnrollPayload({
        host,
        username: user.username,
        token: key,
        registrationId: crypto.randomUUID(),
      });
      if (!itakPayload) {
        return res.status(500).json({
          ok: false,
          error: "Failed to build iTAK enrollment payload (check TAK_URL / hostname).",
        });
      }
      qrContent = itakPayload;
    } else {
      // Carries callsign, team and role so TAK Aware needs one scan (#342).
      enrollUrl = user.localUser
        ? usersSvc.buildEnrollUrlForUser({ ...user.localUser, username: user.username }, key)
        : qrSvc.buildEnrollUrl({ username: user.username, token: key });
      qrContent = enrollUrl;
    }

    if (!qrContent) {
      return res.status(500).json({
        ok: false,
        error: "Failed to build enrollment QR content.",
      });
    }

    const qrCode = await qrSvc.generateDisplayQrDataUrl(qrContent);

    auditSvc.auditFromRequest(req, {
      action: "SELF_SERVICE_ENROLLMENT_QR",
      targetType: "user",
      targetId: String(user.username || "").trim().toLowerCase(),
      details: {
        username: user.username,
        tokenIdentifier: identifier,
        expiresAt,
        itak: isItak,
        ...(customClient ? { customClient: customClient.name } : {}),
        summary: `User generated own enrollment QR (${isItak ? "iTAK" : "standard"})${
          customClient ? ` for custom client ${customClient.name}` : ""
        }.`,
      },
    });

    return res.json({
      ok: true,
      username: user.username,
      host: qrSvc.getTakHost() || "",
      tokenIdentifier: identifier,
      token: key,
      expiresAt,
      enrollUrl: enrollUrl || "",
      itakPayload: itakPayload || undefined,
      qrCode,
    });
  } catch (err) {
    // Log only a concise error (no header/user dumps)
    console.error(
      "[setup-device] Failed to create enrollment QR:",
      err?.message || err
    );

    return res.status(500).json({
      ok: false,
      error:
        err?.response?.status
          ? `Authentik API error (HTTP ${err.response.status})`
          : (err?.message || "Failed to generate enrollment QR"),
    });
  }
});

// GET preference data + QR for Android Step 3 (Configure Device Preferences)
router.get("/preference-data", async (req, res) => {
  try {
    const user = await requireActiveLoggedIn(req, res);
    if (!user) return;

    const targetUser = user.localUser || (await usersSvc.getLocalUserForAuth(user));
    const prefQr = await usersSvc.buildPreferenceQrForUser(targetUser);
    if (!prefQr) {
      return res.status(404).json({ ok: false, error: "User not found" });
    }

    return res.json({
      ok: true,
      ...prefQr,
    });
  } catch (err) {
    console.error(
      "[setup-device] Failed to get preference data:",
      err?.message || err
    );
    return res.status(500).json({
      ok: false,
      error: err?.message || "Failed to get preference data",
    });
  }
});

router.get("/data-package", async (req, res) => {
  try {
    const user = await requireActiveLoggedIn(req, res);
    if (!user) return;

    if (!enrollmentPkg.isDataPackageAvailable()) {
      return res.status(403).json({
        ok: false,
        error:
          "Data Package is not available. Enable it in Supported TAK Clients after SSH Generate Key + Handshake succeeds with sudo (privileged) access.",
      });
    }
    if (
      !clientVisibility.isClientVisibleTo(settingsSvc.getSettings() || {}, "data_package", viewerOf(user))
    ) {
      return res.status(403).json({ ok: false, error: NOT_AVAILABLE_TO_AGENCY });
    }

    let prefs = { callsign: "", teamLabel: "", roleLabel: "" };
    try {
      const fullUser = user.localUser || (await usersSvc.getLocalUserForAuth(user));
      prefs = usersSvc.getPreferenceDataForUser(fullUser);
    } catch (prefErr) {
      console.warn(
        "[setup-device] preference lookup for data package failed:",
        prefErr?.message || prefErr
      );
    }

    const built = await enrollmentPkg.buildEnrollmentPackageZip({
      username: user.username,
      callsign: prefs.callsign,
      teamLabel: prefs.teamLabel,
      roleLabel: prefs.roleLabel,
    });

    auditSvc.auditFromRequest(req, {
      action: "SELF_SERVICE_DATA_PACKAGE",
      targetType: "user",
      targetId: String(user.username || "").trim().toLowerCase(),
      details: {
        username: user.username,
        packageName: built.packageName,
        summary: "User downloaded a TAK enrollment data package.",
      },
    });

    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${built.packageName}"`
    );
    return res.send(built.buffer);
  } catch (err) {
    console.error(
      "[setup-device] Failed to build data package:",
      err?.message || err
    );
    const status = Number(err?.status) || 500;
    return res.status(status).json({
      ok: false,
      error: err?.message || "Failed to build data package",
    });
  }
});

// --- Video Stream QR for the ICU ATAK plugin (#251) ---

// The user's stream QR: home agency's entry, else the global one. Holds the password,
// so it is only served to a signed-in, active user and never cached.
router.get("/video-stream", async (req, res) => {
  try {
    // Portal login off: the bootstrap visitor is already a global admin with no
    // directory account, so it gets the global stream (same as the page tile).
    const authOff = !getBool("PORTAL_AUTH_ENABLED", false);
    const user = authOff ? requireLoggedIn(req, res) : await requireActiveLoggedIn(req, res);
    if (!user) return;
    res.setHeader("Cache-Control", "no-store");
    const viewer = authOff ? { agencySuffix: "", isGlobalAdmin: true } : viewerOf(user);
    const stream = videoStreamSvc.resolveStreamFor(settingsSvc.getSettings() || {}, viewer);
    if (!stream) {
      return res.status(404).json({ ok: false, error: "No video stream is set up for your agency." });
    }
    const qrCode = await qrSvc.generateDisplayQrDataUrl(stream.url);
    auditSvc.auditFromRequest(req, {
      action: "SELF_SERVICE_VIDEO_STREAM_QR",
      targetType: "user",
      targetId: String(user.username || "").trim().toLowerCase(),
      details: { username: user.username, protocol: stream.protocol, address: stream.address },
    });
    return res.json({ ok: true, ...stream, qrCode });
  } catch (err) {
    console.error("[setup-device] video stream QR failed:", err?.message || err);
    return res.status(500).json({ ok: false, error: "Failed to build the video stream QR code." });
  }
});

// Stream settings are global-admin only (Justin, Dec 11): agency admins can't read or change them.
function requireStreamAdmin(req, res) {
  const user = requireLoggedIn(req, res);
  if (!user) return null;
  if (!user.isGlobalAdmin) {
    res.status(403).json({ ok: false, error: "Global admins only." });
    return null;
  }
  return user;
}

router.get("/video-stream/admin", (req, res) => {
  const user = requireStreamAdmin(req, res);
  if (!user) return;
  res.setHeader("Cache-Control", "no-store");
  return res.json({
    ok: true,
    ...videoStreamSvc.adminViewFor(settingsSvc.getSettings() || {}, user, agenciesSvc.load()),
  });
});

router.put("/video-stream/admin", (req, res) => {
  const user = requireStreamAdmin(req, res);
  if (!user) return;
  const body = req.body || {};
  const scope = String(body.scope || "");
  if (!videoStreamSvc.canEditScope(user, scope, agenciesSvc.load(), settingsSvc.getSettings() || {})) {
    return res.status(403).json({ ok: false, error: "You can't edit that scope." });
  }
  let saved;
  try {
    saved = videoStreamSvc.saveScope(settingsSvc, scope, body);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Invalid video stream settings." });
  }
  auditSvc.auditFromRequest(req, {
    action: "UPDATE_VIDEO_STREAM_QR",
    targetType: "settings",
    targetId: scope,
    details: saved.config
      ? {
          scope,
          protocol: saved.config.protocol,
          address: saved.config.address,
          port: saved.config.port,
          hasPassword: saved.config.hasPassword,
          mode: saved.mode,
        }
      : { scope, removed: true, mode: saved.mode },
  });
  return res.json({ ok: true, scope, config: saved.config, mode: saved.mode });
});

// Off / Selected / All (Settings > Supported TAK Clients). Global admins only.
router.put("/video-stream/admin/mode", (req, res) => {
  const user = requireStreamAdmin(req, res);
  if (!user) return;
  const body = req.body || {};
  let saved;
  try {
    saved = videoStreamSvc.saveMode(settingsSvc, body.mode, body.selectedAgencies);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Invalid mode." });
  }
  auditSvc.auditFromRequest(req, {
    action: "UPDATE_VIDEO_STREAM_QR",
    targetType: "settings",
    targetId: "mode",
    details: saved,
  });
  return res.json({ ok: true, ...saved });
});

router.delete("/video-stream/admin", (req, res) => {
  const user = requireStreamAdmin(req, res);
  if (!user) return;
  const scope = String((req.body && req.body.scope) || req.query.scope || "");
  if (scope === "global" || !videoStreamSvc.canEditScope(user, scope, agenciesSvc.load())) {
    return res.status(403).json({ ok: false, error: "You can't edit that scope." });
  }
  const { removed, mode } = videoStreamSvc.removeAgencyOverride(settingsSvc, scope);
  if (removed) {
    auditSvc.auditFromRequest(req, {
      action: "DELETE_VIDEO_STREAM_QR",
      targetType: "settings",
      targetId: scope,
      details: { scope },
    });
  }
  return res.json({ ok: true, scope, removed, mode });
});

router.requireActiveLoggedIn = requireActiveLoggedIn;
module.exports = router;
