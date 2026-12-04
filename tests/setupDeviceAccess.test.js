const assert = require("assert");
const fs = require("fs");
const path = require("path");
const router = require("../routes/setupDevice.routes");
const usersSvc = require("../services/users.service");

usersSvc.getUserById = async (id) => {
  if (id === "missing") return null;
  if (id === "error") throw new Error("directory unavailable");
  if (id === "active" || id === "disabled") {
    return {
      username: String(id),
      pk: String(id),
      is_active: id !== "disabled",
      attributes: { role: "Team Member", radio_callsign: "GA1" },
    };
  }
  // Simulate Authentik uid that does not match local id / authentik_pk.
  return null;
};

const serverSrc = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const setupSrc = fs.readFileSync(
  path.join(__dirname, "..", "routes", "setupDevice.routes.js"),
  "utf8"
);
assert.ok(
  /setup-my-device[\s\S]{0,1200}is_active\s*===\s*false/.test(serverSrc) ||
    /is_active\s*===\s*false[\s\S]{0,400}enrollQrBootstrap/.test(serverSrc),
  "setup-my-device page must refuse enroll QR bootstrap for disabled users"
);
assert.ok(
  setupSrc.includes("getLocalUserForAuth"),
  "setup-my-device APIs must resolve the session user from the local Postgres directory"
);
assert.ok(
  setupSrc.includes("buildPreferenceQrForUser"),
  "setup-my-device preference QR must use the same builder as the Users page"
);
const usersRouteSrc = fs.readFileSync(
  path.join(__dirname, "..", "routes", "users.routes.js"),
  "utf8"
);
assert.ok(
  usersRouteSrc.includes("buildPreferenceQrForUser"),
  "Users page preference QR must use the shared Postgres builder"
);
assert.ok(
  !/getUserById\(\s*uid\s*\|\|\s*user\.username\s*\)/.test(setupSrc),
  "preference-data must not look up only by Authentik uid"
);
assert.ok(
  !setupSrc.includes("tokensSvc.getUserIdByUsername"),
  "preference-data must not resolve users via live Authentik"
);
assert.ok(
  serverSrc.includes("getLocalUserForAuth"),
  "setup-my-device enroll bootstrap must use the local Postgres user lookup"
);
const setupViewSrc = fs.readFileSync(
  path.join(__dirname, "..", "views", "setup-my-device.ejs"),
  "utf8"
);
assert.ok(
  setupViewSrc.includes("Account is disabled") || setupViewSrc.includes("clearEnrollCache"),
  "setup-my-device client must clear cached QR when enroll is denied"
);

function getRouteHandler(method, routePath) {
  const layer = (router.stack || []).find(
    (l) =>
      l.route &&
      l.route.path === routePath &&
      l.route.methods &&
      l.route.methods[method]
  );
  assert.ok(layer, `missing ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack[0].handle;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

(async () => {
  assert.strictEqual(typeof router.requireActiveLoggedIn, "function");

  const activeReq = { authentikUser: { uid: "active", username: "active" } };
  const activeRes = response();
  const active = await router.requireActiveLoggedIn(activeReq, activeRes);
  assert.strictEqual(active.username, "active");
  assert.strictEqual(activeRes.statusCode, 200);

  // Authentik uid often does not match local id/authentik_pk; username must still resolve.
  const uidMissReq = {
    authentikUser: { uid: "00000000-0000-4000-8000-000000000099", username: "active" },
  };
  const uidMissRes = response();
  const uidMiss = await router.requireActiveLoggedIn(uidMissReq, uidMissRes);
  assert.strictEqual(uidMiss.username, "active");
  assert.strictEqual(uidMiss.localUser.username, "active");
  assert.strictEqual(uidMissRes.statusCode, 200);

  const localFromUsername = await usersSvc.getLocalUserForAuth({
    uid: "00000000-0000-4000-8000-000000000099",
    username: "active",
  });
  assert.strictEqual(localFromUsername.username, "active");

  const origBuildPrefQr = usersSvc.buildPreferenceQrForUser;
  usersSvc.buildPreferenceQrForUser = async (user) => {
    assert.strictEqual(user.username, "active");
    assert.ok(user.pk != null);
    return {
      username: "active",
      callsign: "GA1",
      teamLabel: "Cyan",
      roleLabel: "Team Member",
      preferenceUrl: "tak://com.atakmap.app/preference?x=1",
      qrCode: "data:image/png;base64,xx",
    };
  };
  try {
    const prefHandler = getRouteHandler("get", "/preference-data");
    const prefReq = {
      authentikUser: {
        uid: "00000000-0000-4000-8000-000000000099",
        username: "active",
      },
    };
    const prefRes = response();
    await prefHandler(prefReq, prefRes);
    assert.strictEqual(prefRes.statusCode, 200);
    assert.strictEqual(prefRes.body.ok, true);
    assert.strictEqual(prefRes.body.callsign, "GA1");
    assert.ok(prefRes.body.qrCode);
  } finally {
    usersSvc.buildPreferenceQrForUser = origBuildPrefQr;
  }

  const disabledReq = { authentikUser: { uid: "disabled", username: "disabled" } };
  const disabledRes = response();
  const disabled = await router.requireActiveLoggedIn(disabledReq, disabledRes);
  assert.strictEqual(disabled, null);
  assert.strictEqual(disabledRes.statusCode, 403);
  assert.deepStrictEqual(disabledRes.body, {
    ok: false,
    error: "Account is disabled",
  });

  const missingReq = { authentikUser: { uid: "missing", username: "missing" } };
  const missingRes = response();
  const missing = await router.requireActiveLoggedIn(missingReq, missingRes);
  assert.strictEqual(missing, null);
  assert.strictEqual(missingRes.statusCode, 403);
  assert.deepStrictEqual(missingRes.body, {
    ok: false,
    error: "Account is disabled",
  });

  const errorReq = { authentikUser: { uid: "error", username: "error" } };
  const errorRes = response();
  await assert.rejects(
    () => router.requireActiveLoggedIn(errorReq, errorRes),
    /directory unavailable/
  );
  assert.strictEqual(errorRes.statusCode, 200);

  // Custom client enroll QR honors Selected Agencies (TAK-Portal #231).
  {
    const qrSvc = require("../services/qr.service");
    const tokensSvc = require("../services/authentikTokens.service");
    const auditSvc = require("../services/auditLog.service");
    const settingsSvc = require("../services/settings.service");
    const accessSvc = require("../services/access.service");
    const saved = {
      getTakUrl: qrSvc.getTakUrl,
      buildEnrollUrl: qrSvc.buildEnrollUrl,
      generateDisplayQrDataUrl: qrSvc.generateDisplayQrDataUrl,
      getTakHost: qrSvc.getTakHost,
      appPw: tokensSvc.getOrCreateEnrollmentAppPassword,
      audit: auditSvc.auditFromRequest,
      getSettings: settingsSvc.getSettings,
      resolve: accessSvc.resolveAgencySuffixFromUser,
    };
    qrSvc.getTakUrl = () => "https://tak.example:8443";
    qrSvc.getTakHost = () => "tak.example";
    qrSvc.buildEnrollUrl = () => "tak://enroll";
    qrSvc.generateDisplayQrDataUrl = async () => "data:image/png;base64,qq";
    tokensSvc.getOrCreateEnrollmentAppPassword = async () => ({ identifier: "id", key: "k", expiresAt: null });
    auditSvc.auditFromRequest = () => {};
    settingsSvc.getSettings = () => ({
      CUSTOM_TAK_CLIENTS: JSON.stringify([
        { id: "csel", name: "Mesh", platform: "android", downloadUrl: "https://m.example/x.apk", enabled: "selected" },
      ]),
      ALLOWED_CLIENT_AGENCIES: JSON.stringify({ "custom:csel": ["abc"] }),
    });
    const agencyOf = { active: "abc" };
    accessSvc.resolveAgencySuffixFromUser = (u) => agencyOf[u && u.username] || "";
    try {
      const enroll = getRouteHandler("post", "/enroll-qr");
      async function call(authentikUser, customClientId) {
        const res = response();
        await enroll({ authentikUser, body: { customClientId } }, res);
        return res;
      }
      agencyOf.active = "xyz";
      const outside = await call({ uid: "active", username: "active" }, "csel");
      assert.strictEqual(outside.statusCode, 403, "user outside the selected agencies is refused");
      assert.strictEqual(outside.body.ok, false);

      agencyOf.active = "abc";
      const inside = await call({ uid: "active", username: "active" }, "csel");
      assert.strictEqual(inside.statusCode, 200, "user inside the selected agencies gets the QR");
      assert.strictEqual(inside.body.ok, true);

      agencyOf.active = "xyz";
      const admin = await call({ uid: "active", username: "active", isGlobalAdmin: true }, "csel");
      assert.strictEqual(admin.statusCode, 200, "global admin sees Selected clients");

      const unknown = await call({ uid: "active", username: "active" }, "nope");
      assert.strictEqual(unknown.statusCode, 403, "unknown custom client fails closed");

      const plain = await call({ uid: "active", username: "active" }, "");
      assert.strictEqual(plain.statusCode, 200, "plain enroll QR is not agency-gated");
    } finally {
      qrSvc.getTakUrl = saved.getTakUrl;
      qrSvc.getTakHost = saved.getTakHost;
      qrSvc.buildEnrollUrl = saved.buildEnrollUrl;
      qrSvc.generateDisplayQrDataUrl = saved.generateDisplayQrDataUrl;
      tokensSvc.getOrCreateEnrollmentAppPassword = saved.appPw;
      auditSvc.auditFromRequest = saved.audit;
      settingsSvc.getSettings = saved.getSettings;
      accessSvc.resolveAgencySuffixFromUser = saved.resolve;
    }
  }

  const setupView = fs.readFileSync(path.join(__dirname, "..", "views", "setup-my-device.ejs"), "utf8");
  assert.ok(!/<strong>\$\{CURRENT_USERNAME\}<\/strong>/.test(setupView), "CURRENT_USERNAME must be escaped before innerHTML");
  assert.ok(setupView.includes("<strong>${escapeHtml(CURRENT_USERNAME)}</strong>"));

  console.log("setupDeviceAccess tests passed");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
