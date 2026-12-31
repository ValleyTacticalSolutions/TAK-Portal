const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const router = require("express").Router();
const mutualAid = require("../services/mutualAid.service");
const emailSvc = require("../services/email.service");
const auditSvc = require("../services/auditLog.service");
const auditDetails = require("../services/auditDetails.service");
const { toErrorPayload } = require("../services/apiErrorPayload.service");
const permsSvc = require("../services/permissions.service");
const maDataSync = require("../services/mutualAidDataSync.service");

/** Data Sync on mutual aid needs the Data Sync page permission too. */
function canUseDataSync(req) {
  const eff = req.effectivePermissionSet;
  return !!eff && permsSvc.can(eff, "page.data_sync");
}

const MA_LOGO_DIR = path.join(__dirname, "..", "data", "mutual-aid-logos");

const uploadMaLogo = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      try {
        if (!fs.existsSync(MA_LOGO_DIR)) {
          fs.mkdirSync(MA_LOGO_DIR, { recursive: true });
        }
        cb(null, MA_LOGO_DIR);
      } catch (err) {
        cb(err);
      }
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".png";
      const safeExt = [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)
        ? ext
        : ".png";
      cb(null, `upload-${Date.now()}-${crypto.randomBytes(8).toString("hex")}${safeExt}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /^image\/(png|jpe?g|webp|gif)$/i.test(String(file.mimetype || ""));
    cb(null, ok);
  },
});

const uploadPacketPdf = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok =
      file.mimetype === "application/pdf" ||
      String(file.originalname || "").toLowerCase().endsWith(".pdf");
    cb(null, ok);
  },
});

function statusForError(err, fallback = 400) {
  const s = Number(err?.status);
  if (s === 403 || s === 404 || s === 409) return s;
  return fallback;
}

function fixedErrorText(status) {
  return status === 404 ? "Not found." : status === 403 ? "Forbidden." : "Unable to download the QR code.";
}

router.get("/", async (req, res) => {
  try {
    const out = await mutualAid.listForUserWithCertStatus(req.authentikUser || null);
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: toErrorPayload(err) });
  }
});

// Create/Edit form: is the Data Sync dropdown shown, and which missions can "Use Existing" pick.
router.get("/data-sync/options", async (req, res) => {
  if (!canUseDataSync(req) || !maDataSync.isDataSyncAvailable()) {
    return res.json({ available: false, missions: [] });
  }
  try {
    const missions = await maDataSync.listMissionsForUser(req.authentikUser || null);
    return res.json({ available: true, missions });
  } catch (err) {
    console.warn("[MUTUAL AID] data sync list failed:", err?.message || err);
    return res.json({ available: true, missions: [], error: "Unable to load data syncs." });
  }
});

router.post("/", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const createdBy = mutualAid.buildCreatedByFromAuthUser(authUser);
    const out = await mutualAid.create({
      type: req.body?.type,
      title: req.body?.title,
      expireEnabled: req.body?.expireEnabled,
      expireAt: req.body?.expireAt,
      groupMode: req.body?.groupMode,
      existingGroupId: req.body?.existingGroupId,
      dataSyncMode: req.body?.dataSyncMode,
      existingDataSync: req.body?.existingDataSync,
      canUseDataSync: canUseDataSync(req),
      createdBy,
      authUser,
    });

    auditSvc.logEvent({
      actor: authUser,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "CREATE_MUTUAL_AID",
      targetType: "mutual_aid",
      targetId: String(out?.title || out?.id || ""),
      details: {
        summary: auditDetails.buildMutualAidSummary("CREATE_MUTUAL_AID", out),
        type: out?.type,
        title: out?.title,
        expireEnabled: !!out?.expireEnabled,
        expireAt: out?.expireAt || null,
        groupMode: out?.groupMode,
        existingGroupId: out?.existingGroupId,
        groupName: out?.groupName,
        username: out?.username,
        dataSyncName: out?.dataSyncName || null,
        dataSyncCreated: out?.dataSyncCreated === true,
        createdByRole: out?.createdBy?.role || null,
      },
    });

    res.json({ success: true, item: out });
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.post("/:id/additional-user", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    mutualAid.assertCanManage(authUser, req.params.id);
    const items = await mutualAid.createLinkedUsers({
      parentId: req.params.id,
      count: req.body?.count,
      autoName: req.body?.autoName,
      title: req.body?.title,
      expireEnabled: req.body?.expireEnabled,
      expireAt: req.body?.expireAt,
      authUser,
    });
    const out = items[0] || null;
    const usernames = items.map((it) => it?.username).filter(Boolean);

    auditSvc.logEvent({
      actor: authUser,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "CREATE_MUTUAL_AID_LINKED_USER",
      targetType: "mutual_aid",
      targetId: String(out?.title || out?.id || ""),
      details: {
        summary:
          items.length > 1
            ? `Created ${items.length} additional one time users (${usernames.join(", ")}).`
            : auditDetails.buildMutualAidSummary("CREATE_MUTUAL_AID_LINKED_USER", out),
        parentId: String(req.params.id),
        count: items.length,
        type: out?.type,
        title: out?.title,
        titles: items.map((it) => it?.title).filter(Boolean),
        groupId: out?.groupId,
        groupName: out?.groupName,
        groupMasterId: out?.groupMasterId,
        username: out?.username,
        usernames,
        createdByRole: out?.createdBy?.role || null,
      },
    });

    res.json({ success: true, items, item: out });
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.patch("/:id", uploadMaLogo.single("logo"), async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    mutualAid.assertCanEdit(authUser, req.params.id);
    const before =
      mutualAid.list().find((x) => String(x?.id) === String(req.params.id)) || null;
    const removeLogo =
      req.body?.removeLogo === true ||
      req.body?.removeLogo === "true" ||
      req.body?.removeLogo === "1";
    const out = await mutualAid.update({
      id: req.params.id,
      type: req.body?.type,
      title: req.body?.title,
      expireEnabled: req.body?.expireEnabled,
      expireAt: req.body?.expireAt,
      logoFile: req.file || null,
      removeLogo,
      dataSyncMode: req.body?.dataSyncMode,
      existingDataSync: req.body?.existingDataSync,
      canUseDataSync: canUseDataSync(req),
      authUser,
    });

    auditSvc.logEvent({
      actor: authUser,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "UPDATE_MUTUAL_AID",
      targetType: "mutual_aid",
      targetId: String(out?.title || req.params.id),
      details: {
        summary: auditDetails.buildMutualAidSummary("UPDATE_MUTUAL_AID", out),
        title: out?.title,
        type: out?.type,
        groupName: out?.groupName,
        username: out?.username,
        before: before
          ? {
              type: before.type,
              title: before.title,
              expireEnabled: before.expireEnabled,
              expireAt: before.expireAt,
              groupName: before.groupName,
              dataSyncName: before.dataSyncName || null,
            }
          : null,
        after: out
          ? {
              type: out.type,
              title: out.title,
              expireEnabled: out.expireEnabled,
              expireAt: out.expireAt,
              groupName: out.groupName,
              dataSyncName: out.dataSyncName || null,
            }
          : null,
      },
    });

    res.json({ success: true, item: out });
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    mutualAid.assertCanEdit(authUser, req.params.id);
    const before =
      mutualAid.list().find((x) => String(x?.id) === String(req.params.id)) || null;
    const out = await mutualAid.remove({ id: req.params.id });

    auditSvc.logEvent({
      actor: authUser,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "DELETE_MUTUAL_AID",
      targetType: "mutual_aid",
      targetId: String(before?.title || req.params.id),
      details: {
        summary: auditDetails.buildMutualAidSummary("DELETE_MUTUAL_AID", before),
        type: before?.type,
        title: before?.title,
        groupName: before?.groupName,
        username: before?.username,
        dataSyncName: before?.dataSyncName || null,
        dataSyncResult: out?.dataSyncResult || "none",
      },
    });

    res.json(out);
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.get("/:id/admin-access", (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const out = mutualAid.getAdminAccess(authUser, req.params.id);
    res.json(out);
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.put("/:id/admin-access", (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const item = mutualAid.assertCanDelegate(authUser, req.params.id);
    const raw = req.body?.agencySuffixes;
    const out = mutualAid.setAdminAccess(authUser, req.params.id, raw);

    const agencies = require("../services/agencies.service").load() || [];
    const selectedNames = (out.delegatedAgencySuffixes || []).map((sfx) => {
      const ag = agencies.find(
        (a) => String(a?.suffix || "").trim().toLowerCase() === String(sfx)
      );
      return String(ag?.name || sfx);
    });

    auditSvc.logEvent({
      actor: authUser,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "UPDATE_MUTUAL_AID_ADMIN_ACCESS",
      targetType: "mutual_aid",
      targetId: String(item?.title || req.params.id),
      details: {
        title: item?.title,
        type: item?.type,
        groupName: item?.groupName,
        delegatedAgencySuffixes: out.delegatedAgencySuffixes,
        selectedAgencyNames: selectedNames,
        updatedIds: out.updatedIds,
        summary: `Updated which agencies can manage mutual aid "${item?.title || req.params.id}" (${(out.delegatedAgencySuffixes || []).length} delegated).`,
      },
    });

    res.json(out);
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.get("/:id/qr", async (req, res) => {
  try {
    mutualAid.assertCanManage(req.authentikUser || null, req.params.id);
    const out = await mutualAid.getQr({ id: req.params.id });
    res.json(out);
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

router.get("/:id/qr/download", async (req, res) => {
  try {
    mutualAid.assertCanManage(req.authentikUser || null, req.params.id);
    const out = await mutualAid.getQrDownload({ id: req.params.id });
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Disposition", `attachment; filename="${out.filename}"`);
    res.send(out.pngBuffer);
  } catch (err) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type("text/plain");
    res.status(statusForError(err)).send(fixedErrorText(statusForError(err)));
  }
});


router.post("/:id/packet/email", (req, res, next) => {
  uploadPacketPdf.single("pdf")(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          error:
            "Deployment packet is too large to email (max 25 MB). Try downloading it instead.",
        });
      }
      return res.status(400).json({ error: toErrorPayload(err) });
    }
    next();
  });
}, async (req, res) => {
  try {
    const id = req.params.id;
    mutualAid.assertCanManage(req.authentikUser || null, id);
    const toRaw = req.body?.to || req.body?.emails || "";
    const pdfBase64 = req.body?.pdfBase64 || "";
    const filename = req.body?.filename || req.file?.originalname || "deployment-packet.pdf";

    if (!toRaw || !String(toRaw).trim()) {
      return res.status(400).json({ error: "Missing recipient email(s)" });
    }

    let pdfBuffer = req.file?.buffer || null;
    if (!pdfBuffer && pdfBase64 && String(pdfBase64).trim()) {
      pdfBuffer = Buffer.from(String(pdfBase64), "base64");
    }
    if (!pdfBuffer || !pdfBuffer.length) {
      return res.status(400).json({ error: "Missing PDF payload" });
    }

    const emailCfg = emailSvc.getSmtpConfig();
    if (!emailSvc.isEmailEnabled() || !emailCfg.host || !emailCfg.from) {
      return res.status(400).json({
        error: "Email is disabled or SMTP is not configured.",
      });
    }

    // Find the mutual aid item for context
    const items = mutualAid.list();
    const item = items.find((x) => String(x.id) === String(id));

    const subject = item
      ? `TAK Deployment Packet — ${item.type} — ${item.title}`
      : "TAK Deployment Packet";

    const text =
      (item
        ? `Deployment packet for ${item.type} — ${item.title}
Group / Channel: ${item.groupName}
Username: ${item.username}

Attached: ${filename}
`
        : `Deployment packet attached: ${filename}
`) +
      `
Sent from TAK Portal.
`;

    const out = await emailSvc.sendMail({
      to: String(toRaw),
      subject,
      text,
      attachments: [
        {
          filename,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    if (!out.sent) {
      if (out.skipped) {
        return res.status(400).json({ error: "Email is disabled (EMAIL_ENABLED=false)" });
      }
      return res.status(500).json({ error: out.error || "Email send failed" });
    }

    auditSvc.logEvent({
      actor: req.authentikUser || null,
      request: { method: req.method, path: req.originalUrl || req.path, ip: req.ip },
      action: "EMAIL_MUTUAL_AID_PACKET",
      targetType: "mutual_aid",
      targetId: String(id),
      details: {
        to: String(toRaw),
        filename: String(filename),
        mutualAidType: item?.type,
        mutualAidTitle: item?.title,
        groupName: item?.groupName,
        username: item?.username,
        summary: item
          ? `Emailed mutual aid packet for ${item.type} — ${item.title}.`
          : "Emailed mutual aid deployment packet.",
      },
    });

    res.json({ success: true });
  } catch (err) {
    res.status(statusForError(err)).json({ error: toErrorPayload(err) });
  }
});

module.exports = router;
