"use strict";

// #243: Users page can email a user their enrollment and preferences links
// (single user from the QR modals, or every user in the current search).

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

const settingsSvc = require("../services/settings.service");
const savedSettingsGet = settingsSvc.get;
let settingsValues = {};
settingsSvc.get = (name, fallback) =>
  Object.prototype.hasOwnProperty.call(settingsValues, name) ? settingsValues[name] : savedSettingsGet(name, fallback);

(async () => {
  try {
    // ---- Token lifetime setting: default 60, clamped 5..1440 ----
    const svc = require("../services/deviceLinksEmail.service");
    settingsValues = {};
    assert.strictEqual(svc.getEmailLinkTtlMinutes(), 60, "default emailed link lifetime");
    settingsValues = { EMAIL_LINK_TTL_MINUTES: "120" };
    assert.strictEqual(svc.getEmailLinkTtlMinutes(), 120);
    settingsValues = { EMAIL_LINK_TTL_MINUTES: "1" };
    assert.strictEqual(svc.getEmailLinkTtlMinutes(), 5, "clamped to 5 minutes");
    settingsValues = { EMAIL_LINK_TTL_MINUTES: "99999" };
    assert.strictEqual(svc.getEmailLinkTtlMinutes(), 1440, "clamped to a day");
    settingsValues = { EMAIL_LINK_TTL_MINUTES: "abc" };
    assert.strictEqual(svc.getEmailLinkTtlMinutes(), 60);
    const exp = svc.formatExpiry("2026-12-13T15:00:00.000Z", Date.parse("2026-12-13T14:00:00.000Z"));
    assert.ok(/^in 60 minutes \(Dec 13, 2026, \d{1,2}:\d{2} [AP]M .+\)$/.test(exp), "readable expiry: " + exp);

    // ---- fresh: true mints a new token (no cache read, no reuse of an existing one) ----
    {
      const tokensSvc = require("../services/authentikTokens.service");
      const api = require("../services/authentik");
      const db = require("../services/db");
      const directoryRepo = require("../services/directoryRepo.service");
      const saved = { get: api.get, post: api.post, query: db.query, getUserById: directoryRepo.getUserById };
      const calls = [];
      let posted = null;
      api.get = async (url) => {
        calls.push("GET " + url);
        if (url.startsWith("/core/tokens/") && url.endsWith("/view_key/")) return { data: { key: "freshkey" } };
        return { data: { results: [{ identifier: "tak-portal-enroll-old", user: 42, description: "TAK Portal Enrollment", expires: new Date(Date.now() + 10 * 60000).toISOString() }] } };
      };
      api.post = async (url, body) => { posted = body; return { data: { identifier: body.identifier } }; };
      db.query = async (sql) => { calls.push(String(sql).trim().split(/\s+/)[0]); return { rows: [] }; };
      directoryRepo.getUserById = async () => ({ authentik_pk: 42 });
      try {
        const before = Date.now();
        const out = await tokensSvc.getOrCreateEnrollmentAppPassword({ username: "hpotterhog", userId: "u1", ttlMinutes: 60, fresh: true });
        assert.ok(posted, "a new app password is created");
        assert.strictEqual(out.key, "freshkey");
        assert.ok(!calls.includes("SELECT"), "fresh skips the cached token");
        assert.ok(!calls.some((c) => c.startsWith("GET /core/tokens/?") || c === "GET /core/tokens/"), "fresh does not reuse an existing token");
        const exp = new Date(out.expiresAt).getTime();
        assert.ok(exp - before >= 59 * 60000, "full lifetime from the setting");

        // Without fresh the existing 10-minute token is reused (old behaviour kept).
        posted = null;
        calls.length = 0;
        const reused = await tokensSvc.getOrCreateEnrollmentAppPassword({ username: "hpotterhog", userId: "u1" });
        assert.strictEqual(posted, null, "non-fresh call reuses the existing token");
        assert.ok(calls.includes("SELECT"));
        assert.ok(reused.identifier === "tak-portal-enroll-old");
      } finally {
        api.get = saved.get;
        api.post = saved.post;
        db.query = saved.query;
        directoryRepo.getUserById = saved.getUserById;
      }
    }

    // ---- sendMail skipCopies leaves out Always CC / Always BCC ----
    {
      const nodemailer = require("nodemailer");
      const emailSvc = require("../services/email.service");
      const savedCreate = nodemailer.createTransport;
      const sentMails = [];
      nodemailer.createTransport = () => ({ sendMail: async (m) => { sentMails.push(m); return {}; }, close() {} });
      settingsValues = {
        EMAIL_ENABLED: "true",
        EMAIL_PROVIDER: "smtp",
        SMTP_HOST: "smtp.test.invalid",
        SMTP_FROM: "portal@test.invalid",
        EMAIL_ALWAYS_CC: "cc@test.invalid",
        EMAIL_SEND_COPY_TO: "bcc@test.invalid",
      };
      try {
        await emailSvc.sendMail({ to: "a@test.invalid", subject: "s", text: "t" });
        await emailSvc.sendMail({ to: "a@test.invalid", subject: "s", text: "t", skipCopies: true });
        assert.strictEqual(sentMails[0].cc, "cc@test.invalid", "normal mail keeps Always CC");
        assert.strictEqual(sentMails[0].bcc, "bcc@test.invalid");
        assert.strictEqual(sentMails[1].cc, undefined, "token mail has no Always CC");
        assert.strictEqual(sentMails[1].bcc, undefined, "token mail has no Always BCC");
      } finally {
        nodemailer.createTransport = savedCreate;
        settingsValues = {};
      }
    }

    // ---- POST /api/users/email-links ----
    {
      const router = require("../routes/users.routes");
      const usersSvc = require("../services/users.service");
      const accessSvc = require("../services/access.service");
      const qrSvc = require("../services/qr.service");
      const tokensSvc = require("../services/authentikTokens.service");
      const auditSvc = require("../services/auditLog.service");
      const emailSvc = require("../services/email.service");
      const saved = {
        getUserById: usersSvc.getUserById,
        vars: usersSvc.buildUserAccountWelcomeEmailVars,
        prefQr: usersSvc.buildPreferenceQrForUser,
        getAgencyAccess: accessSvc.getAgencyAccess,
        inAllowed: accessSvc.isUserInAllowedAgencies,
        resolve: accessSvc.resolveAgencySuffixFromUser,
        getTakUrl: qrSvc.getTakUrl,
        getTakHost: qrSvc.getTakHost,
        enrollUrl: qrSvc.buildEnrollUrl,
        png: qrSvc.generateDownloadPng,
        appPw: tokensSvc.getOrCreateEnrollmentAppPassword,
        log: auditSvc.logEvent,
        enabled: emailSvc.isEmailEnabled,
        send: emailSvc.sendMail,
        getSettings: settingsSvc.getSettings,
      };
      let target = { pk: "7", username: "hpotterhog", email: "harry@hogwarts.test", is_active: true };
      let access = { isGlobalAdmin: true, isAgencyAdmin: false };
      let emailOn = true;
      let sendResult = { sent: true };
      const tokenCalls = [];
      const mails = [];
      const audits = [];
      usersSvc.getUserById = async () => target;
      usersSvc.buildUserAccountWelcomeEmailVars = async (u) =>
        u.email ? { to: u.email, vars: { firstName: "Harry", lastName: "Potter", username: u.username } } : null;
      usersSvc.buildPreferenceQrForUser = async () => ({ preferenceUrl: "tak://com.atakmap.app/preference?x=1", callsign: "HP" });
      accessSvc.getAgencyAccess = () => access;
      accessSvc.isUserInAllowedAgencies = () => false;
      accessSvc.resolveAgencySuffixFromUser = () => "hog";
      qrSvc.getTakUrl = () => "https://tak.example:8443";
      qrSvc.getTakHost = () => "tak.example";
      qrSvc.buildEnrollUrl = ({ username, token }) => `tak://com.atakmap.app/enroll?host=tak.example&username=${username}&token=${token}`;
      qrSvc.generateDownloadPng = async (content) => Buffer.from("png:" + content);
      tokensSvc.getOrCreateEnrollmentAppPassword = async (p) => {
        tokenCalls.push(p);
        return { identifier: "tok-id", key: "secret", expiresAt: "2026-12-13T15:00:00.000Z" };
      };
      auditSvc.logEvent = (e) => audits.push(e);
      emailSvc.isEmailEnabled = () => emailOn;
      emailSvc.sendMail = async (m) => { mails.push(m); return sendResult; };
      settingsSvc.getSettings = () => ({
        ALLOWED_CLIENT_TAK_AWARE: "false",
        SHOW_ITAK_LINKS: "true",
      });
      settingsValues = { EMAIL_LINK_TTL_MINUTES: "90" };

      const layer = router.stack.find((l) => l.route && l.route.path === "/email-links" && l.route.methods.post);
      assert.ok(layer, "users email-links route");
      const call = async (body) => {
        const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
        await layer.route.stack[0].handle({ authentikUser: { username: "admin" }, body, method: "POST", path: "/email-links" }, res);
        return res;
      };
      try {
        // Both links
        let r = await call({ userId: "7", enroll: true, pref: true });
        assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body.email, "harry@hogwarts.test");
        assert.strictEqual(r.body.token, undefined, "token never returned");
        assert.strictEqual(tokenCalls.length, 1);
        assert.strictEqual(tokenCalls[0].fresh, true, "emailed link uses a fresh token");
        assert.strictEqual(tokenCalls[0].ttlMinutes, 90, "lifetime from Emailed Link Lifetime");
        let m = mails[0];
        assert.strictEqual(m.to, "harry@hogwarts.test", "sent to the user's email on file");
        assert.strictEqual(m.skipCopies, true, "no Always CC/BCC on token mail");
        assert.strictEqual(m.subject, "Your TAK Device Setup Links");
        assert.ok(m.html.includes('href="tak://com.atakmap.app/enroll?host=tak.example&amp;username=hpotterhog&amp;token=secret"'), "ATAK enroll link in the email");
        assert.ok(m.html.includes("Enrollment: ATAK"), "labelled by client");
        assert.ok(m.html.includes("Enrollment: iTAK"), "iTAK entry for agencies that may use it");
        assert.ok(m.html.includes('href="tak://com.atakmap.app/preference?x=1"'), "preferences link in the email");
        assert.ok((m.html.match(/>Open In App<\/a>/g) || []).length >= 2 && m.html.includes("color:#2e6da4"), "Open In App buttons for enroll and preferences links");
        assert.ok(/The enrollment link expires in \d+ minutes? \(Dec 13, 2026, /.test(m.html), "expiry time shown in the email, readable");
        assert.ok(!m.html.includes("2026-12-13T"), "not a raw ISO timestamp");
        assert.ok(m.text.includes("tak://com.atakmap.app/enroll?host=tak.example&username=hpotterhog&token=secret"), "text part has the link");
        assert.strictEqual(m.attachments.length, 3, "one inline QR per distinct link (ATAK, iTAK, preferences)");
        for (const a of m.attachments) assert.ok(a.cid && m.html.includes(`cid:${a.cid}`), "QR shown inline");
        const itakQr = m.attachments.map((a) => a.content.toString()).find((c) => c.startsWith("png:{"));
        assert.ok(itakQr && JSON.parse(itakQr.slice(4)).userCredentials.password === "secret", "iTAK QR carries the same token");
        assert.ok(!m.html.includes('href="{'), "iTAK payload is never a link");
        const a = audits[0];
        assert.strictEqual(a.action, "EMAIL_DEVICE_LINKS");
        assert.strictEqual(a.targetId, "7");
        assert.strictEqual(a.details.email, "harry@hogwarts.test");
        assert.strictEqual(a.details.tokenIdentifier, "tok-id");
        assert.strictEqual(a.details.expiresAt, "2026-12-13T15:00:00.000Z");
        assert.ok(!JSON.stringify(a).includes("secret"), "audit never stores the token");

        // Preferences only: no token minted
        r = await call({ userId: "7", enroll: false, pref: true });
        assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
        assert.strictEqual(tokenCalls.length, 1, "no enrollment token for a preferences-only email");
        assert.strictEqual(mails[1].subject, "Your TAK Device Preferences Link");
        assert.strictEqual(mails[1].attachments.length, 1);
        assert.strictEqual(audits[1].details.enroll, false);

        // Enrollment only
        r = await call({ userId: "7", enroll: true, pref: false });
        assert.strictEqual(r.statusCode, 200);
        assert.strictEqual(mails[2].subject, "Your TAK Enrollment Link");
        assert.ok(!mails[2].html.includes("preference?x=1"));

        // Nothing picked
        r = await call({ userId: "7", enroll: false, pref: false });
        assert.strictEqual(r.statusCode, 400);

        // No email on file
        target = { pk: "7", username: "hpotterhog", email: "", is_active: true };
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 400);
        assert.match(r.body.error, /no email on file/i);

        // Disabled user
        target = { pk: "7", username: "hpotterhog", email: "harry@hogwarts.test", is_active: false };
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 400);
        target.is_active = true;

        // Email turned off
        emailOn = false;
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 400);
        assert.match(r.body.error, /email is turned off/i);
        emailOn = true;

        // Send failure is reported, no audit entry
        const auditsBefore = audits.length;
        sendResult = { sent: false, error: "SMTP down" };
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 500);
        assert.match(r.body.error, /SMTP down/);
        assert.strictEqual(audits.length, auditsBefore);
        sendResult = { sent: true };

        // Agency admin outside their agencies
        access = { isGlobalAdmin: false, isAgencyAdmin: true };
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 403);

        // Not an admin
        access = { isGlobalAdmin: false, isAgencyAdmin: false };
        r = await call({ userId: "7" });
        assert.strictEqual(r.statusCode, 403);
      } finally {
        usersSvc.getUserById = saved.getUserById;
        usersSvc.buildUserAccountWelcomeEmailVars = saved.vars;
        usersSvc.buildPreferenceQrForUser = saved.prefQr;
        accessSvc.getAgencyAccess = saved.getAgencyAccess;
        accessSvc.isUserInAllowedAgencies = saved.inAllowed;
        accessSvc.resolveAgencySuffixFromUser = saved.resolve;
        qrSvc.getTakUrl = saved.getTakUrl;
        qrSvc.getTakHost = saved.getTakHost;
        qrSvc.buildEnrollUrl = saved.enrollUrl;
        qrSvc.generateDownloadPng = saved.png;
        tokensSvc.getOrCreateEnrollmentAppPassword = saved.appPw;
        auditSvc.logEvent = saved.log;
        emailSvc.isEmailEnabled = saved.enabled;
        emailSvc.sendMail = saved.send;
        settingsSvc.getSettings = saved.getSettings;
        settingsValues = {};
      }
    }

    // ---- Users page UI ----
    {
      const view = read("views", "users.ejs");
      assert.ok(/id="userQrEmailBtn"[^>]*>Email To User</.test(view), "Enroll QR modal: Email To User button");
      assert.ok(/id="userPrefQrEmailBtn"[^>]*>Email To User</.test(view), "Preferences QR modal: Email To User button");
      assert.ok(/id="bulkEmailLinksBtn">Email Device Links</.test(view), "bulk Email Device Links button");
      assert.ok(view.includes('id="bulkEmailLinksOverlay"') && view.includes("Enrollment Link") && view.includes("Preferences Link"));
      assert.ok(/<% if \(typeof emailEnabled !== "undefined" && emailEnabled\) \{ %>\s*<button type="button" class="btn" id="bulkEmailLinksBtn"/.test(view), "hidden when email is off");
      assert.ok(view.includes('data-email="${email}"'), "row buttons carry the email so the modal knows if it can send");
      assert.ok(view.includes('fetch("/api/users/email-links"'), "modal and bulk post to the email route");
      assert.ok(/function currentUserSearchParams\(\)/.test(view) && /const params = currentUserSearchParams\(\);\s*params\.set\("pageSize", "100"\)/.test(view),
        "bulk send uses the same filters as the table");
      assert.ok(/\.userQrPairActions \.btn\.userQrEmailBtn \{\s*flex: 1 1 100%;/.test(view.replace(/\.userQrPairActions \.btn#userQrDataPackageBtn,\s*/, "")), "Email button takes its own full row");
      assert.ok(/@media \(max-width: 640px\) \{\s*\.bulkEmailLinksActions \.btn \{\s*flex: 1 1 100%;/.test(view), "Send is full width on phones");
      assert.ok(/\.bulkEmailLinksErrors \{[^}]*overflow-wrap: anywhere;/.test(view), "long error lines wrap");
      assert.ok(read("server.js").includes("emailEnabled: emailSvc.isEmailEnabled(),"), "users page gets emailEnabled");

      const settingsView = read("views", "settings.ejs");
      assert.ok(settingsView.includes('renderField("EMAIL_LINK_TTL_MINUTES","Emailed Link Lifetime (Minutes)"'), "Settings → Email field");
      assert.ok(read("services", "backup", "catalog.js").includes('"EMAIL_LINK_TTL_MINUTES"'), "setting is backed up");
      assert.ok(settingsView.includes('"device_links.html": "Device Setup Links"'), "template editable in Settings");
      const tpl = read("email_templates", "device_links.html");
      assert.ok(tpl.includes("{{{linksBlock}}}") && tpl.includes("{{{expiresBlock}}}") && tpl.includes("{{username}}"));
    }

    console.log("deviceLinksEmail tests passed");
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    settingsSvc.get = savedSettingsGet;
  }
})();
