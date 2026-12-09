/**
 * ICU video stream QR (#251): URL format ICU's StreamUrlParser reads, agency
 * override vs global, password encryption/masking, admin scope checks on the
 * routes, agency rename/delete cascades, and the Setup My Device markup.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const settingsSvc = require("../services/settings.service");
settingsSvc.ensureSettingsInitialized();
const cryptoSecrets = require("../services/cryptoSecrets");
cryptoSecrets.getKeyBuffer({ allowCreate: true });

const pgCache = require("../services/pgCache");
pgCache.caches.agencies = [
  { name: "Hogwarts School", suffix: "hog" },
  { name: "Ministry of Magic", suffix: "mom" },
];

const svc = require("../services/videoStreamQr.service");
const usersSvc = require("../services/users.service");
const auditSvc = require("../services/auditLog.service");
const qrSvc = require("../services/qr.service");
const router = require("../routes/setupDevice.routes");

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    if (process.env.TEST_VERBOSE) console.log("PASS " + name);
  } catch (err) {
    failures++;
    console.error("FAIL " + name + ": " + (err && err.stack ? err.stack : err));
  }
}

// In-memory settings for everything that saves.
let mem = {};
const realGet = settingsSvc.getSettings;
const realSave = settingsSvc.saveSettings;
const realSettingGet = settingsSvc.get;
function useMemorySettings(initial) {
  mem = JSON.parse(JSON.stringify(initial || {}));
  settingsSvc.getSettings = () => mem;
  settingsSvc.get = (name, fallback) => (name in mem ? mem[name] : fallback);
  settingsSvc.saveSettings = (next) => {
    mem = JSON.parse(JSON.stringify(next));
  };
}
function restoreSettings() {
  settingsSvc.getSettings = realGet;
  settingsSvc.saveSettings = realSave;
  settingsSvc.get = realSettingGet;
}

function css0() {
  return fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
}

function entry(over) {
  return { enabled: true, protocol: "rtsp", address: "video.example.org", port: 8554, username: "", passwordEnc: "", ...over };
}

function routeHandler(method, p) {
  const layer = router.stack.find((l) => l.route && l.route.path === p && l.route.methods[method]);
  assert.ok(layer, method + " " + p + " route exists");
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function call(method, p, req) {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
  };
  await routeHandler(method, p)({ method: method.toUpperCase(), path: p, query: {}, body: {}, ...req }, res);
  return res;
}

(async () => {
  await check("RTSP URL carries URL-encoded userinfo, no path or name", () => {
    const url = svc.buildStreamUrl(entry({ username: "stream user", passwordEnc: "x" }), "p@ss:w/rd+1");
    assert.strictEqual(url, "rtsp://stream%20user:p%40ss%3Aw%2Frd%2B1@video.example.org:8554");
    assert.strictEqual(svc.buildStreamUrl(entry({}), ""), "rtsp://video.example.org:8554");
    assert.strictEqual(svc.buildStreamUrl(entry({ port: null }), ""), "rtsp://video.example.org");
  });

  await check("RTMP puts credentials in query params", () => {
    assert.strictEqual(
      svc.buildStreamUrl(entry({ protocol: "rtmp", port: 1935, username: "u&1" }), "p=2"),
      "rtmp://video.example.org:1935?user=u%261&pass=p%3D2"
    );
    assert.strictEqual(svc.buildStreamUrl(entry({ protocol: "rtmp", port: 1935 }), ""), "rtmp://video.example.org:1935");
  });

  await check("SRT puts credentials in the stream id with an empty path", () => {
    assert.strictEqual(
      svc.buildStreamUrl(entry({ protocol: "srt", port: 8890, username: "u:1" }), "p:2"),
      "srt://video.example.org:8890?streamid=publish::u%3A1:p%3A2"
    );
    assert.strictEqual(svc.buildStreamUrl(entry({ protocol: "srt", port: 8890 }), ""), "srt://video.example.org:8890");
  });

  await check("IPv6 address is bracketed", () => {
    assert.strictEqual(svc.buildStreamUrl(entry({ address: "fd00::5" }), ""), "rtsp://[fd00::5]:8554");
  });

  await check("address and port validation", () => {
    assert.throws(() => svc.validateAddress("rtsp://video.example.org"), /no rtsp:\/\//);
    assert.throws(() => svc.validateAddress("video.example.org/live"), /hostname/);
    assert.throws(() => svc.validateAddress("bad_host"), /hostname/);
    assert.throws(() => svc.validateAddress(""), /required/);
    assert.strictEqual(svc.validateAddress("[fd00::5]"), "fd00::5");
    assert.strictEqual(svc.validateAddress("10.0.0.5"), "10.0.0.5");
    assert.throws(() => svc.validatePort("70000"), /Port/);
    assert.throws(() => svc.validatePort("80a"), /Port/);
    assert.strictEqual(svc.validatePort(""), null);
  });

  await check("agency entry overrides global; off agency entry hides it; no agency gets global", () => {
    const s = {
      [svc.SETTINGS_KEY]: {
        mode: "true",
        global: entry({ address: "global.example.org" }),
        agencies: { hog: entry({ address: "hog.example.org" }), mom: entry({ enabled: false }) },
      },
    };
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "mom" }), null);
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "oop" }).address, "global.example.org");
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "" }).address, "global.example.org");
    assert.strictEqual(svc.isAvailableFor({}, { agencySuffix: "hog" }), false);
    const off = { [svc.SETTINGS_KEY]: { mode: "true", global: entry({ enabled: false }) } };
    assert.strictEqual(svc.isAvailableFor(off, { agencySuffix: "" }), false);
  });

  await check("Off / Selected / All: Off hides every stream, Selected ignores global, All falls back to global", () => {
    const store = (mode) => ({
      [svc.SETTINGS_KEY]: {
        mode,
        global: entry({ address: "global.example.org" }),
        agencies: { hog: entry({ address: "hog.example.org" }) },
      },
    });
    for (const sfx of ["hog", "mom", ""]) assert.strictEqual(svc.resolveEntryFor(store("false"), { agencySuffix: sfx }), null);
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "mom" }), null, "Selected: no global fallback");
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "" }), null);
    assert.strictEqual(svc.resolveEntryFor(store("true"), { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("true"), { agencySuffix: "mom" }).address, "global.example.org");
    // Off is the default (Justin, Dec 9): no saved mode means Off, even with streams saved.
    assert.strictEqual(svc.readStore({ [svc.SETTINGS_KEY]: { global: entry({}) } }).mode, "false");
    assert.strictEqual(svc.readStore({ [svc.SETTINGS_KEY]: { agencies: { hog: entry({}) } } }).mode, "false");
    assert.strictEqual(svc.readStore({}).mode, "false");
    assert.strictEqual(svc.summaryOf({}).mode, "false");
    assert.strictEqual(svc.isAvailableFor({ [svc.SETTINGS_KEY]: { global: entry({}) } }, { agencySuffix: "" }), false);
    assert.deepStrictEqual(svc.summaryOf(store("selected")), { mode: "selected", globalOn: true, agencies: ["hog"] });

    useMemorySettings({ [svc.SETTINGS_KEY]: { global: entry({}) } });
    try {
      assert.throws(() => svc.saveMode(settingsSvc, "maybe"), /Off, Selected or All/);
      svc.saveScope(settingsSvc, "agency:hog", { enabled: true, address: "hog.example.org" });
      assert.strictEqual(svc.readStore(mem).mode, "false", "saving a stream doesn't switch it on");
      assert.strictEqual(svc.saveMode(settingsSvc, "false"), "false");
      assert.strictEqual(mem[svc.SETTINGS_KEY].mode, "false");
      assert.ok(mem[svc.SETTINGS_KEY].global && mem[svc.SETTINGS_KEY].agencies.hog, "mode change keeps the streams");
      svc.saveScope(settingsSvc, "agency:mom", { enabled: true, address: "mom.example.org" });
      assert.strictEqual(mem[svc.SETTINGS_KEY].mode, "false", "an explicit mode survives stream saves");
      assert.strictEqual(svc.isAvailableFor(mem, { agencySuffix: "hog" }), false);
    } finally {
      restoreSettings();
    }
  });

  await check("password is stored encrypted, kept on blank save, cleared on request, never masked out", () => {
    useMemorySettings({ [svc.SETTINGS_KEY]: { mode: "true" } });
    try {
      const saved = svc.saveScope(settingsSvc, "global", {
        enabled: true, protocol: "rtsp", address: "video.example.org", port: "8554", username: "su", password: "s3cret",
      });
      assert.strictEqual(saved.hasPassword, true);
      assert.ok(!("password" in saved) && !("passwordEnc" in saved), "masked view has no password");
      const stored = mem[svc.SETTINGS_KEY].global.passwordEnc;
      assert.ok(stored.startsWith("v1:") && !stored.includes("s3cret"), "password encrypted at rest");
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su:s3cret@video.example.org:8554");

      svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "rtsp", address: "video.example.org", port: "8554", username: "su", password: "" });
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su:s3cret@video.example.org:8554", "blank keeps it");

      svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "rtsp", address: "video.example.org", port: "8554", username: "su", clearPassword: true });
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su@video.example.org:8554");

      assert.throws(() => svc.saveScope(settingsSvc, "global", { enabled: true, address: "" }), /required/);
      assert.throws(() => svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "http", address: "a.b" }), /Protocol/);
    } finally {
      restoreSettings();
    }
  });

  await check("scopes: global admin gets global + all agencies, agency admin only theirs, others none", () => {
    const agencies = pgCache.caches.agencies;
    const g = svc.editableScopesFor({ isGlobalAdmin: true }, agencies).map((s) => s.scope);
    assert.deepStrictEqual(g, ["global", "agency:hog", "agency:mom"]);
    const a = svc.editableScopesFor({ isAgencyAdmin: true, allowedAgencySuffixes: ["HOG"] }, agencies).map((s) => s.scope);
    assert.deepStrictEqual(a, ["agency:hog"]);
    assert.deepStrictEqual(svc.editableScopesFor({ username: "x" }, agencies), []);
  });

  await check("admin routes enforce scope; user route returns only the user's stream", async () => {
    const realAudit = auditSvc.auditFromRequest;
    const realLocal = usersSvc.getLocalUserForAuth;
    const realQr = qrSvc.generateDisplayQrDataUrl;
    auditSvc.auditFromRequest = () => {};
    qrSvc.generateDisplayQrDataUrl = async (c) => "qr:" + c;
    useMemorySettings({});
    try {
      const agencyAdmin = { username: "mmcgonagallhog", isAgencyAdmin: true, allowedAgencySuffixes: ["hog"] };
      const standard = { username: "hpotterhog" };

      let r = await call("get", "/video-stream/admin", { authentikUser: standard });
      assert.strictEqual(r.statusCode, 403, "standard users can't read admin config");
      r = await call("put", "/video-stream/admin", { authentikUser: standard, body: { scope: "agency:hog", enabled: true, address: "x.org" } });
      assert.strictEqual(r.statusCode, 403);

      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "global", enabled: true, address: "x.org" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't set global");
      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:mom", enabled: true, address: "x.org" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't set another agency");

      r = await call("put", "/video-stream/admin", {
        authentikUser: agencyAdmin,
        body: { scope: "agency:hog", enabled: true, protocol: "rtsp", address: "hog.example.org", port: "8554", username: "cam", password: "pw" },
      });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.config.hasPassword, true);

      r = await call("get", "/video-stream/admin", { authentikUser: agencyAdmin });
      assert.strictEqual(r.statusCode, 200);
      assert.deepStrictEqual(r.body.scopes.map((s) => s.scope), ["agency:hog"]);
      assert.ok(!JSON.stringify(r.body).includes('"pw"') && !JSON.stringify(r.body).includes("passwordEnc"), "no password in admin view");
      assert.ok(!JSON.stringify(r.body).includes("v1:"), "no ciphertext in admin view");

      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:hog", enabled: true, address: "http://bad" } });
      assert.strictEqual(r.statusCode, 400);

      // Off / Selected / All is global-admin only.
      r = await call("put", "/video-stream/admin/mode", { authentikUser: agencyAdmin, body: { mode: "true" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't change the mode");
      r = await call("put", "/video-stream/admin/mode", { authentikUser: standard, body: { mode: "true" } });
      assert.strictEqual(r.statusCode, 403);
      r = await call("put", "/video-stream/admin/mode", { authentikUser: { username: "dumbledore", isGlobalAdmin: true }, body: { mode: "nope" } });
      assert.strictEqual(r.statusCode, 400);
      r = await call("put", "/video-stream/admin/mode", { authentikUser: { username: "dumbledore", isGlobalAdmin: true }, body: { mode: "selected" } });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.strictEqual(mem[svc.SETTINGS_KEY].mode, "selected");
      r = await call("get", "/video-stream/admin", { authentikUser: agencyAdmin });
      assert.strictEqual(r.body.mode, "selected");

      // User side (portal login on): hog user gets the hog stream; mom user gets nothing (no global).
      mem.PORTAL_AUTH_ENABLED = "true";
      let localUser = { username: "hpotterhog", is_active: true, attributes: { agency: "hog" } };
      usersSvc.getLocalUserForAuth = async () => localUser;
      r = await call("get", "/video-stream", { authentikUser: standard });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.url, "rtsp://cam:pw@hog.example.org:8554");
      assert.strictEqual(r.body.qrCode, "qr:rtsp://cam:pw@hog.example.org:8554");
      assert.strictEqual(r.headers["cache-control"], "no-store");

      localUser = { username: "fudgemom", is_active: true, attributes: { agency: "mom" } };
      r = await call("get", "/video-stream", { authentikUser: { username: "fudgemom" } });
      assert.strictEqual(r.statusCode, 404);

      localUser = { username: "x", is_active: false, attributes: { agency: "hog" } };
      r = await call("get", "/video-stream", { authentikUser: { username: "x" } });
      assert.strictEqual(r.statusCode, 403, "disabled users get nothing");

      r = await call("get", "/video-stream", { authentikUser: null });
      assert.strictEqual(r.statusCode, 401);

      // Portal login off: the bootstrap visitor gets the global stream without a directory account.
      mem.PORTAL_AUTH_ENABLED = "false";
      mem[svc.SETTINGS_KEY].mode = "true";
      usersSvc.getLocalUserForAuth = async () => null;
      r = await call("get", "/video-stream", { authentikUser: { username: "bootstrap", isGlobalAdmin: true } });
      assert.strictEqual(r.statusCode, 404, "no global stream yet");
      mem[svc.SETTINGS_KEY].global = entry({ address: "global.example.org" });
      r = await call("get", "/video-stream", { authentikUser: { username: "bootstrap", isGlobalAdmin: true } });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.url, "rtsp://global.example.org:8554");
      mem[svc.SETTINGS_KEY].global = null;

      // Use Global removes the override; global can't be deleted.
      r = await call("delete", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "global" } });
      assert.strictEqual(r.statusCode, 403);
      r = await call("delete", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:hog" } });
      assert.strictEqual(r.body.removed, true);
      assert.ok(!mem[svc.SETTINGS_KEY].agencies.hog);
    } finally {
      auditSvc.auditFromRequest = realAudit;
      usersSvc.getLocalUserForAuth = realLocal;
      qrSvc.generateDisplayQrDataUrl = realQr;
      restoreSettings();
    }
  });

  await check("agency rename/delete cascades move or drop the agency entry", () => {
    useMemorySettings({ [svc.SETTINGS_KEY]: { global: null, agencies: { hog: entry({}) } } });
    try {
      assert.strictEqual(svc.cascadeAgencyRename("hog", "hgw"), true);
      assert.ok(mem[svc.SETTINGS_KEY].agencies.hgw && !mem[svc.SETTINGS_KEY].agencies.hog);
      assert.strictEqual(svc.cascadeAgencyDelete("hgw"), true);
      assert.deepStrictEqual(mem[svc.SETTINGS_KEY].agencies, {});
    } finally {
      restoreSettings();
    }
    const del = fs.readFileSync(path.join(root, "services", "agencyDelete.service.js"), "utf8");
    const ren = fs.readFileSync(path.join(root, "services", "agencyUsernameTokenRename.service.js"), "utf8");
    assert.ok(del.includes('require("./videoStreamQr.service").cascadeAgencyDelete'));
    assert.ok(ren.includes('require("./videoStreamQr.service").cascadeAgencyRename'));
  });

  await check("Setup My Device shows only the user's Step 5 QR tile; no URL or admin form in the page", () => {
    const view = fs.readFileSync(path.join(root, "views", "setup-my-device.ejs"), "utf8");
    assert.match(view, /Step 5: Video Streaming \(ICU\)/);
    assert.match(view, /if \(videoStreamUi\.available\) \{ %>\s*<section class="iosStep" id="videoStreamStep">/);
    assert.ok(view.includes('id="videoStreamQrBtn"'));
    assert.ok(view.includes('id="videoStreamQrCopyBtn"'), "Copy URL button");
    // Justin, Dec 9: tile reads "Open In App or Scan Video Stream QR" and the modal has Open In App.
    assert.ok(view.includes('<span class="title">Open In App or Scan Video Stream QR</span>'));
    assert.ok(view.includes('<button class="btn success btnOpenInApp" type="button" id="videoStreamQrOpenBtn" disabled>Open In App</button>'));
    assert.ok(view.includes('<script src="/setup-video-stream.js"></script>'));
    // Configuring moved to Settings > Supported TAK Clients (Justin, Dec 9).
    assert.ok(!view.includes("canConfigure"), "no admin flag on Setup My Device");
    assert.ok(!view.includes("videoStreamConfig"), "no config button or modal on Setup My Device");
    const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
    assert.match(server, /videoStream = \{\s*available: videoStreamSvc\.isAvailableFor/);
    assert.ok(!/canConfigure/.test(server));
    const js = fs.readFileSync(path.join(root, "public", "setup-video-stream.js"), "utf8");
    assert.ok(js.includes("/api/setup-my-device/video-stream"), "QR is fetched on click");
    assert.ok(!js.includes("/video-stream/admin"), "user script has no admin calls");
    assert.match(js, /qrOpen\.addEventListener\("click", \(\) => \{\s*if \(!streamUrl\) return;\s*window\.location\.href = streamUrl;/, "Open In App opens the stream link");
    assert.match(js, /qrOpen\.disabled = !streamUrl/);
    const css = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
    assert.match(css, /@media \(max-width: 640px\) \{\s*\.videoStreamQrLayout \{\s*flex-wrap: wrap;/);
  });

  await check("Settings > Supported TAK Clients: Video Streaming / ICU after TAK Beacon in Android, with its own modal", () => {
    const view = fs.readFileSync(path.join(root, "views", "settings.ejs"), "utf8");
    const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
    const android = view.indexOf('<h3 class="settings-allowed-client-platform">Android</h3>');
    const web = view.indexOf('<h3 class="settings-allowed-client-platform">Web Browser</h3>');
    const order = view.indexOf('data-allowed-client-order-input="android"');
    const section = view.indexOf("data-video-stream-section");
    assert.ok(android > 0 && section > order && section < web, "section sits in the Android block, below its client rows");
    assert.ok(view.indexOf('<div class="settings-auto-create-section" data-allowed-client-section-group="web">') > section);
    // Off / Selected / All on the Video Streaming / ICU row, Configure Streams under it only when on (Justin, Dec 9).
    const sectionHtml = view.slice(section, view.indexOf('id="videoStreamSummaryJson"'));
    assert.ok(sectionHtml.includes('<span class="settings-label"><span>Video Streaming / ICU</span></span>'));
    assert.ok(sectionHtml.includes('aria-label="Video Streaming / ICU Availability"'));
    assert.ok(sectionHtml.includes('[["false", "Off", "is-off-opt"], ["selected", "Selected", "is-selected-opt"], ["true", "All", "is-all-opt"]]'));
    assert.ok(sectionHtml.includes('data-video-stream-mode-value="<%= opt[0] %>"'));
    assert.ok(!sectionHtml.includes("data-client-mode-value"), "not wired to the client-row handler");
    const toggleAt = sectionHtml.indexOf("data-video-stream-mode\n");
    const configureAt = sectionHtml.indexOf("data-video-stream-configure");
    assert.ok(toggleAt > 0 && configureAt > toggleAt, "Configure Streams sits under the toggle");
    assert.ok(sectionHtml.includes('data-video-stream-configure<% if (vsMode === "false") { %> hidden<% } %>>'), "hidden while Off");
    assert.ok(sectionHtml.includes('id="videoStreamSettingsOpenBtn">Configure Streams</button>'));
    assert.ok(!view.includes("settings-video-stream-heading"), "old heading + summary row is gone");
    assert.match(server, /videoStreamSummary: \(\(\) => \{\s*try \{\s*return require\("\.\/services\/videoStreamQr\.service"\)\.summaryOf\(settings\);/);
    // Own modal, outside the settings form (no nested forms), stacked above the settings modal.
    const formEnd = view.indexOf("</form>", view.indexOf('<form id="settingsForm"'));
    const overlay = view.indexOf('id="videoStreamConfigOverlay"');
    assert.ok(overlay > formEnd, "modal is outside the settings form");
    assert.ok(view.includes('class="modalOverlay videoStreamSettingsOverlay"'));
    assert.ok(!/class="[^"]*settings-modal-overlay[^"]*" id="videoStreamConfigOverlay"/.test(view));
    assert.ok(view.includes("modalStickyFooter videoStreamConfigFooter"));
    // Show Video Stream QR is a red/green toggle right of Applies To, not a checkbox (Justin, Dec 9).
    const modalHtml = view.slice(overlay, view.indexOf('<script src="/settings-video-stream.js"></script>'));
    assert.ok(!modalHtml.includes('type="checkbox" id="videoStreamEnabled"'), "no Show checkbox");
    assert.match(
      modalHtml,
      /<div class="videoStreamScopeRow">\s*<select id="videoStreamScope"><\/select>\s*<button\s+type="button"\s+class="settings-toggle is-off"\s+id="videoStreamEnabled"[^>]*aria-label="Show Video Stream QR"/,
      "toggle sits right of the Applies To dropdown"
    );
    assert.match(css0(), /\.videoStreamScopeRow \{\s*display: flex;/);
    assert.match(css0(), /\.videoStreamScopeRow select \{\s*flex: 1 1 auto;/);
    assert.ok(view.includes('<script src="/settings-video-stream.js"></script>'));
    const js = fs.readFileSync(path.join(root, "public", "settings-video-stream.js"), "utf8");
    assert.ok(js.includes('$("videoStreamSettingsOpenBtn")'));
    assert.ok(js.includes('"/api/setup-my-device/video-stream/admin"'));
    assert.ok(js.includes("stopImmediatePropagation"), "Escape closes only the stream modal");
    assert.ok(js.includes('"/api/setup-my-device/video-stream/admin/mode"'), "toggle saves the mode");
    assert.ok(!js.includes("enabledEl.checked"), "toggle, not a checkbox");
    assert.match(js, /enabledEl\.classList\.toggle\("is-on", !!on\);/);
    assert.match(js, /enabled: isEnabled\(\),/);
    assert.match(js, /configureRow\.hidden = mode === "false";/, "Configure Streams shows only for Selected / All");
    assert.match(js, /currentMode\(\) !== "selected" \|\| s\.scope !== "global"/, "Selected hides Global in the modal");
    const css = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
    assert.match(css, /\.videoStreamSettingsOverlay \{\s*z-index: 1300;/);
    assert.match(css, /\.settings-modal-overlay \{\s*z-index: 1200;/);
    assert.match(css, /\.videoStreamConfigGrid \{\s*grid-template-columns: 1fr;/);
    assert.match(css, /\.settings-video-stream-configure\[hidden\] \{\s*display: none;/);
    assert.match(css, /\.settings-video-stream-row \.settings-client-mode \{\s*flex: 1 1 100%;/, "toggle goes full width on phones");
    assert.match(css, /\.settings-video-stream-configure \.btn \{\s*flex: 1 1 100%;\s*min-height: 44px;/);
    assert.match(css, /\.videoStreamQrActions \.btn \{[^}]*min-height: 44px;/);
  });

  await check("QR, Open In App and Copy URL all use the one stream URL from the API", () => {
    const js = fs.readFileSync(path.join(root, "public", "setup-video-stream.js"), "utf8");
    assert.match(js, /streamUrl = data\.url \|\| "";\s*qrImg\.src = data\.qrCode \|\| "";/);
    assert.match(js, /window\.location\.href = streamUrl;/);
    assert.match(js, /await copyText\(streamUrl\);/);
    const routes = fs.readFileSync(path.join(root, "routes", "setupDevice.routes.js"), "utf8");
    assert.match(routes, /const qrCode = await qrSvc\.generateDisplayQrDataUrl\(stream\.url\);/);
    assert.match(routes, /return res\.json\(\{ ok: true, \.\.\.stream, qrCode \}\);/);
    // ICU StreamUrlParser formats from the issue: plain URL, no path or name.
    const pw = (protocol) => svc.buildStreamUrl({ protocol, address: "video.example.org", port: 8554, username: "streamuser" }, "s3cret");
    assert.strictEqual(pw("rtsp"), "rtsp://streamuser:s3cret@video.example.org:8554");
    assert.strictEqual(pw("rtmp"), "rtmp://video.example.org:8554?user=streamuser&pass=s3cret");
    assert.strictEqual(pw("srt"), "srt://video.example.org:8554?streamid=publish::streamuser:s3cret");
  });

  if (failures) {
    console.error(failures + " video stream QR check(s) failed");
    process.exit(1);
  }
  console.log("videoStreamQr: all checks passed");
})();
