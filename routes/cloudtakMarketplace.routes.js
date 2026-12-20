"use strict";

const fs = require("fs");
const { trimChar } = require("../services/safeRegex");
const os = require("os");
const path = require("path");
const express = require("express");
const router = express.Router();
const cloudtakApi = require("../services/cloudtakApi.service");
const multer = require("multer");
const marketplace = require("../services/cloudtakMarketplace.service");
const ssh = require("../services/cloudtakMarketplace.ssh");
const store = require("../services/cloudtakMarketplace.store");
const settingsSvc = require("../services/settings.service");
const stackHealth = require("../services/stackHealth.service");
const auditSvc = require("../services/auditLog.service");
const appVersion = require("../services/appVersion.service");
const pkg = require("../package.json");

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 } });
let workerHealthCache = { at: 0, worker: { ok: true } };

/** Portal/host facts for Save .txt troubleshooting footers. */
function marketplaceDiagnostics() {
  try {
    let hostname = "";
    try {
      hostname = os.hostname() || "";
    } catch (_) {}
    let timezone = null;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch (_) {}
    const packageVersion = String((pkg && pkg.version) || "").trim() || "unknown";
    const running = appVersion.runningVersion(pkg);
    return {
      portalVersion: running,
      packageVersion,
      betaVersion: String((pkg && pkg["beta-version"]) || "").trim() || null,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      hostname,
      containerHostname: String(process.env.HOSTNAME || "").trim() || null,
      cwd: process.cwd(),
      timezone,
    };
  } catch (err) {
    return {
      portalVersion: String((pkg && pkg.version) || "").trim() || "unknown",
      error: String((err && err.message) || err || "diagnostics unavailable"),
    };
  }
}

function username(req) {
  return req.authentikUser && req.authentikUser.username ? req.authentikUser.username : "";
}

function busyChangeError(res) {
  if (!marketplace.hasBusyChangeJobs()) return false;
  res.status(409).json({
    ok: false,
    error: "Wait until the current job is complete and containers are recreated and running.",
  });
  return true;
}

let workerHealthInflight = null;

function scheduleWorkerHealth() {
  if (workerHealthInflight || Date.now() - workerHealthCache.at < 20000) return;
  workerHealthInflight = stackHealth.getStackHealth()
    .then((health) => {
      workerHealthCache = { at: Date.now(), worker: (health && health.worker) || { ok: true } };
    })
    .catch(() => {})
    .finally(() => {
      workerHealthInflight = null;
    });
}

function presentJob(job, keepLog) {
  if (!job) return job;
  const log = Array.isArray(job.log) ? job.log : [];
  const next = { ...job };
  if (!keepLog) {
    delete next.log;
    return next;
  }
  next.log = log.length > 5000 ? log.slice(-5000) : log;
  return next;
}

router.get("/status", async (req, res) => {
  try {
    scheduleWorkerHealth();
    // A queued job the worker never picked up fails with the reason, not "Queued" forever (#293).
    marketplace.failUnstartedJobs({ workerOk: workerHealthCache.worker && workerHealthCache.worker.ok });
    if (marketplace.isEnabled()) {
      const scan = store.readScanCache();
      if ((!scan || !scan.scannedAt) && !marketplace.hasBusyChangeJobs()) {
        marketplace.enqueueJobOnce("scan", username(req) || "page");
      }
    }
    const allJobs = marketplace.listJobs();
    res.json({
      ok: true,
      enabled: marketplace.isEnabled(),
      ssh: ssh.sshStatus(),
      catalogUrl: marketplace.defaultCatalogUrl(),
      emailConfigured: marketplace.isEmailConfigured(),
      worker: workerHealthCache.worker,
      busy: marketplace.hasBusyChangeJobs(),
      diagnostics: marketplaceDiagnostics(),
      jobs: allJobs.slice(0, 20).map((job) => presentJob(job, false)),
      logJobs: marketplace.selectLogJobs(allJobs).map((job) => presentJob(job, true)),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.get("/plugins", async (req, res) => {
  try {
    const snapshot = marketplace.uiSnapshot();
    const plugins = Array.isArray(snapshot && snapshot.plugins)
      ? snapshot.plugins.map((plugin) => {
          const copy = { ...plugin };
          delete copy.catalog;
          delete copy.scan;
          return copy;
        })
      : [];
    res.json({ ok: true, ...snapshot, plugins });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.get("/jobs", (req, res) => {
  try {
    res.json({ ok: true, jobs: marketplace.listJobs() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/jobs/clear-idle", (req, res) => {
  try {
    const jobs = marketplace.clearIdleJobs();
    res.json({ ok: true, jobs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/jobs/cancel", (req, res) => {
  try {
    const result = marketplace.cancelCurrentJobs();
    if (!result.count) {
      return res.status(400).json({ ok: false, error: "No current jobs to cancel." });
    }
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_CANCEL",
      targetType: "cloudtak_plugin",
      targetId: "jobs",
      details: { count: result.count, summary: `Cancelled ${result.count} CloudTAK marketplace job(s)` },
    });
    res.json({ ok: true, count: result.count, jobs: result.jobs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/jobs/deploy", (req, res) => {
  try {
    if (busyChangeError(res)) return;
    const result = marketplace.deployStaged();
    if (!result.count) {
      return res.status(400).json({ ok: false, error: "Queue is empty" });
    }
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_DEPLOY",
      targetType: "cloudtak_plugin",
      targetId: "queue",
      details: { count: result.count, summary: `Deployed ${result.count} CloudTAK marketplace change(s)` },
    });
    res.json({ ok: true, count: result.count });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/jobs/unstage", (req, res) => {
  try {
    if (busyChangeError(res)) return;
    const jobId = req.body && req.body.jobId ? String(req.body.jobId).trim() : "";
    const result = marketplace.unstageJob(jobId);
    if (!result.ok) {
      return res.status(404).json({ ok: false, error: "Queue item not found" });
    }
    res.json({ ok: true, job: result.job });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/jobs", (req, res) => {
  try {
    const kind = String((req.body && req.body.kind) || "").trim();
    const allowed = new Set(["install", "update", "update-all", "uninstall", "refresh-catalog", "scan", "cloudtak-update"]);
    if (!allowed.has(kind)) {
      return res.status(400).json({ ok: false, error: "Unknown job kind" });
    }
    const pluginId = req.body && req.body.pluginId ? String(req.body.pluginId).trim() : null;
    const extra = {};
    if (req.body && req.body.dest) extra.dest = String(req.body.dest).trim();
    if (req.body && req.body.reinstall) extra.reinstall = true;
    const createdBy = username(req);
    if (["install", "update", "update-all", "uninstall", "cloudtak-update"].includes(kind) && busyChangeError(res)) return;

    if (kind === "cloudtak-update") {
      if (!marketplace.isEnabled()) {
        return res.status(400).json({ ok: false, error: "CloudTAK marketplace is not enabled." });
      }
      const job = marketplace.queueCloudtakUpdate(createdBy);
      auditSvc.auditFromRequest(req, {
        action: "CLOUDTAK_MARKETPLACE_JOB",
        targetType: "cloudtak_plugin",
        targetId: "cloudtak-update",
        details: { kind, jobId: job.id, summary: "Queued CloudTAK update (git pull, re-apply plugins, rebuild)" },
      });
      return res.json({ ok: true, job });
    }

    if (kind === "update-all") {
      const snap = marketplace.buildUiPlugins({ skipRemoteSha: true });
      const staged = [];
      for (const p of snap.plugins || []) {
        if (p.installed && p.updateAvailable && !p.unknown && !p.error) {
          const result = marketplace.stageJob({ kind: "update", pluginId: p.id, createdBy, toggle: false });
          if (result.job) staged.push(result.job);
        }
      }
      auditSvc.auditFromRequest(req, {
        action: "CLOUDTAK_MARKETPLACE_JOB",
        targetType: "cloudtak_plugin",
        targetId: "update-all",
        details: { kind, count: staged.length, summary: `Staged ${staged.length} CloudTAK plugin update(s)` },
      });
      return res.json({ ok: true, jobs: staged, count: staged.length });
    }

    if (kind === "install" || kind === "update") {
      if (!pluginId) {
        return res.status(400).json({ ok: false, error: "pluginId is required" });
      }
      const result = marketplace.stageJob({ kind, pluginId, createdBy, extra });
      if (!result.ok) {
        return res.status(400).json(result);
      }
      auditSvc.auditFromRequest(req, {
        action: "CLOUDTAK_MARKETPLACE_JOB",
        targetType: "cloudtak_plugin",
        targetId: pluginId,
        details: {
          kind,
          pluginId,
          staged: !result.removed,
          removed: !!result.removed,
          summary: result.removed ? `Removed CloudTAK marketplace ${kind} from queue` : `Staged CloudTAK marketplace ${kind}`,
        },
      });
      return res.json({ ok: true, ...result });
    }

    if (kind === "uninstall") {
      if (!extra.dest) {
        return res.status(400).json({ ok: false, error: "dest is required to uninstall a plugin." });
      }
      const result = marketplace.stageJob({ kind, pluginId, createdBy, extra });
      auditSvc.auditFromRequest(req, {
        action: "CLOUDTAK_MARKETPLACE_JOB",
        targetType: "cloudtak_plugin",
        targetId: pluginId || extra.dest || kind,
        details: { kind, pluginId, staged: !result.removed, summary: "Staged CloudTAK marketplace uninstall" },
      });
      return res.json({ ok: true, ...result });
    }

    const job = marketplace.enqueueJob({
      kind,
      pluginId,
      createdBy,
      extra,
    });
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_JOB",
      targetType: "cloudtak_plugin",
      targetId: pluginId || kind,
      details: { kind, pluginId, jobId: job.id, summary: `Queued CloudTAK marketplace ${kind}` },
    });
    res.json({ ok: true, job });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.get("/caddy", async (req, res) => {
  try {
    const scan = store.readScanCache();
    const cached = scan && scan.caddy;
    if (cached && cached.checkedAt) {
      res.json({
        ok: true,
        available: !!cached.available,
        via: cached.via || "",
        path: cached.path || "",
        message: cached.message || "",
      });
      marketplace.probeHostCaddy().catch(() => {});
      return;
    }
    const probe = await marketplace.probeHostCaddy();
    res.json({
      ok: true,
      available: !!probe.available,
      via: probe.via || "",
      path: probe.hostPath || probe.path || "",
      message: probe.message || "",
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/caddy/deploy", async (req, res) => {
  try {
    if (busyChangeError(res)) return;
    const pluginId = req.body && req.body.pluginId ? String(req.body.pluginId).trim() : "";
    if (!pluginId) return res.status(400).json({ ok: false, error: "pluginId is required" });
    const force = !!(req.body && (req.body.force === true || req.body.force === "true" || req.body.force === 1));
    const result = await marketplace.deployPluginCaddy(pluginId, { force });
    if (!result.ok) return res.status(400).json({ ok: false, error: result.message });
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_CADDY",
      targetType: "cloudtak_plugin",
      targetId: pluginId,
      details: { pluginId, changed: !!result.changed, force, summary: result.message },
    });
    res.json({ ok: true, changed: !!result.changed, message: result.message });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/catalog/refresh", async (req, res) => {
  try {
    const result = await marketplace.fetchCatalog();
    marketplace.refreshUiSnapshot();
    res.json({
      ok: !!result.ok,
      error: result.ok ? undefined : result.message,
      count: result.catalog && result.catalog.plugins ? result.catalog.plugins.length : 0,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.get("/leftovers", async (req, res) => {
  try {
    res.json(await marketplace.checkLeftovers());
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/leftovers/clean", (req, res) => {
  try {
    if (!marketplace.isEnabled()) {
      return res.status(400).json({ ok: false, error: "CloudTAK marketplace is not enabled." });
    }
    if (busyChangeError(res)) return;
    const job = marketplace.queueCleanup(username(req));
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_LEFTOVERS_CLEAN",
      targetType: "cloudtak_plugin",
      targetId: "leftovers",
      details: { summary: "Queued cleanup of old CloudTAK plugin files" },
    });
    res.json({ ok: true, job });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/check-updates", async (req, res) => {
  try {
    if (!marketplace.isEnabled()) {
      return res.status(400).json({ ok: false, error: "CloudTAK marketplace is not enabled." });
    }
    const catalog = await marketplace.fetchCatalog();
    // Everything installed runs through the CloudTAK API: no SSH scan, the API reports what is installed.
    const scan = marketplace.canSkipHostScan() ? { ok: true, skipped: true } : await marketplace.scanHost();
    const byId = await marketplace.refreshShaCache();
    marketplace.refreshUiSnapshot();
    const updates = Object.values(byId || {}).filter((row) => row && row.updateAvailable).length;
    const plugins = byId ? Object.keys(byId).length : 0;
    res.json({
      ok: true,
      updates,
      plugins,
      catalogOk: !!catalog.ok,
      scanOk: !!scan.ok,
      error: catalog.ok && scan.ok ? undefined : (scan.message || catalog.message || "Partial check completed."),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/ssh/setup", async (req, res) => {
  try {
    const body = req.body || {};
    const host = String(body.host || "").trim();
    const sshUser = String(body.username || "").trim();
    const password = String(body.password || "");
    const port = Number.parseInt(String(body.port || "22"), 10) || 22;

    if (!host || !sshUser || !password) {
      return res.status(400).json({
        ok: false,
        error: "Host, username, and password are required to generate and install the CloudTAK SSH key.",
      });
    }

    const handshake = await ssh.onboardWithPassword({
      host,
      port,
      username: sshUser,
      password,
      keyType: body.keyType,
    });
    const test = await ssh.testConnection();
    if (!test.ok) {
      return res.status(400).json({
        ok: false,
        error: test.message || "SSH key was installed, but the connection test failed.",
        handshakeMessage: handshake.message,
        keyStatus: handshake.keyStatus,
        loginOk: false,
      });
    }

    const detected = await marketplace.detectAndPersist({ overwritePath: true });
    if (detected && detected.ok && detected.path) {
      marketplace.enqueueJobOnce("scan", username(req));
    }

    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_SSH_SETUP",
      targetType: "settings",
      targetId: host,
      details: {
        host,
        port: String(port),
        username: sshUser,
        path: detected && detected.path,
        summary: "Generated CloudTAK SSH key, installed it on the host, and tested the connection.",
      },
    });

    res.json({
      ok: true,
      testPassed: true,
      message: handshake.message + (test.privilegeOk === false ? " " + test.message : ""),
      privilege: test.privilege,
      privilegeOk: test.privilegeOk,
      host: test.host,
      username: test.username,
      uname: test.uname,
      path: (detected && detected.path) || test.path || "",
      composeService: (detected && detected.composeService) || test.composeService || "",
      composeFile: (detected && detected.composeFile) || test.composeFile || "",
      detectOk: !!(detected && detected.ok),
      detectMessage: detected && !detected.ok ? detected.message : undefined,
      keyStatus: handshake.keyStatus,
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/ssh/test", async (req, res) => {
  try {
    const result = await ssh.testConnection();
    if (result.ok) {
      const detected = await marketplace.persistDetectedPath(result, { overwritePath: true });
      if (detected && detected.path) {
        result.path = detected.path;
        if (detected.composeService) result.composeService = detected.composeService;
      }
      marketplace.enqueueJobOnce("scan", username(req));
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/ssh/detect", async (req, res) => {
  try {
    const result = await marketplace.detectAndPersist({ overwritePath: true });
    if (result.ok && result.path) {
      marketplace.enqueueJobOnce("scan", username(req));
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/ssh/key", upload.single("key"), (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ ok: false, error: "No key file uploaded" });
    }
    const dest = ssh.DEFAULT_CLOUDTAK_KEY;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, req.file.buffer, { mode: 0o600 });
    const current = settingsSvc.getSettings() || {};
    settingsSvc.saveSettings({
      ...current,
      CLOUDTAK_SSH_PRIVATE_KEY_PATH: path.relative(process.cwd(), dest).replace(/\\/g, "/"),
    });
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_SSH_KEY",
      targetType: "settings",
      targetId: "cloudtak-ssh",
      details: { summary: "Uploaded CloudTAK marketplace SSH private key." },
    });
    res.json({ ok: true, path: "data/ssh/cloudtak_ssh_ed25519" });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// CloudTAK API connection (admin API token). The token is stored encrypted and never returned.
let apiTestCache = { at: 0, key: "", result: null };
router.get("/api-connection", async (req, res) => {
  // infra-TAK: import the URL/token from the host once when none is saved. The token is never returned.
  const { imported } = cloudtakApi.isConfigured()
    ? { imported: false }
    : await marketplace.importInfratakApiConnection().catch(() => ({ imported: false }));
  const configured = cloudtakApi.isConfigured();
  let test = null;
  if (configured && req.query.test) {
    const key = cloudtakApi.baseUrl();
    if (apiTestCache.key !== key || Date.now() - apiTestCache.at > 60000) {
      apiTestCache = { at: Date.now(), key, result: await cloudtakApi.testConnection() };
    }
    test = apiTestCache.result;
  }
  res.json({
    ok: true,
    url: cloudtakApi.baseUrl(),
    configured,
    imported: !!imported,
    test,
    userSync: settingsSvc.getSettings().CLOUDTAK_USER_SYNC !== false,
  });
});

router.post("/api-connection", express.json(), async (req, res) => {
  try {
    const body = req.body || {};
    const current = settingsSvc.getSettings() || {};
    const next = { ...current };
    if (typeof body.url === "string") {
      const url = trimChar(body.url.trim(), "/", { start: false });
      if (url && !/^https?:\/\/[^\s]+$/i.test(url)) {
        return res.status(400).json({ ok: false, error: "CloudTAK URL must start with http:// or https://" });
      }
      next.CLOUDTAK_API_URL = url;
    }
    if (typeof body.userSync === "boolean") next.CLOUDTAK_USER_SYNC = body.userSync;
    settingsSvc.saveSettings(next);
    if (typeof body.token === "string") cloudtakApi.saveToken(body.token);
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_API_CONNECTION",
      targetType: "settings",
      targetId: "cloudtak-api",
      details: { summary: "Updated CloudTAK API connection.", tokenChanged: typeof body.token === "string" },
    });
    const test = cloudtakApi.isConfigured() ? await cloudtakApi.testConnection() : null;
    apiTestCache = { at: 0, key: "", result: null };
    res.json({ ok: true, configured: cloudtakApi.isConfigured(), test });
  } catch (err) {
    const status = err instanceof cloudtakApi.CloudtakApiError && err.status ? err.status : 500;
    res.status(status).json({ ok: false, error: err?.message || String(err) });
  }
});

router.post("/api-connection/test", async (req, res) => {
  res.json(await cloudtakApi.testConnection());
});

router.post("/notify/test", async (req, res) => {
  try {
    const result = await marketplace.sendTestEmail();
    res.json({ ok: !!result.sent, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

function requestOriginUrl(req, bodyOrigin) {
  const fromBody = String(bodyOrigin || "").trim();
  if (/^https?:\/\//i.test(fromBody)) return fromBody;
  const origin = String(req.get("origin") || "").trim();
  if (/^https?:\/\//i.test(origin)) return `${trimChar(origin, "/", { start: false })}/cloudtak-marketplace`;
  const referer = String(req.get("referer") || "").trim();
  if (/^https?:\/\//i.test(referer)) return referer;
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").trim();
  if (!host) return "";
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim() || "https";
  return `${proto}://${host}/cloudtak-marketplace`;
}

router.post("/submit-plugin", async (req, res) => {
  try {
    const body = req.body || {};
    const originUrl = requestOriginUrl(req, body.originUrl || body.origin || body.pageUrl);
    const result = await marketplace.submitPluginRequest({
      requestorName: body.requestorName || body.name,
      repoUrl: body.repoUrl || body.repo || body.githubUrl,
      comments: body.comments || body.additionalComments,
      originUrl,
    });
    if (!result.ok) {
      const status = result.emailConfigured === false ? 503 : 400;
      return res.status(status).json({
        ok: false,
        error: result.error || "Unable to submit plugin request.",
        emailConfigured: marketplace.isEmailConfigured(),
      });
    }
    auditSvc.auditFromRequest(req, {
      action: "CLOUDTAK_MARKETPLACE_SUBMIT_PLUGIN",
      targetType: "marketplace",
      targetId: "submit-plugin",
      details: {
        summary: "Submitted a CloudTAK marketplace plugin request by email.",
        requestorName: String(body.requestorName || body.name || "").trim(),
        repoUrl: String(body.repoUrl || body.repo || body.githubUrl || "").trim(),
        originUrl,
        submittedBy: username(req),
      },
    });
    res.json({
      ok: true,
      sent: true,
      emailConfigured: true,
      message: "Thank you for your submission! We will review the repository.",
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err?.message || String(err),
      emailConfigured: marketplace.isEmailConfigured(),
    });
  }
});

router.get("/scan-cache", (req, res) => {
  try {
    res.json({ ok: true, scan: store.readScanCache() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

module.exports = router;
