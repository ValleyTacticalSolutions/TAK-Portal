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
  return { protocol: "rtsp", address: "video.example.org", port: 8554, username: "", passwordEnc: "", ...over };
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
    // Blank port: the protocol's default port is written into the URL.
    assert.strictEqual(svc.buildStreamUrl(entry({ port: null }), ""), "rtsp://video.example.org:8554");
    assert.strictEqual(svc.buildStreamUrl(entry({ protocol: "rtmp", port: null }), ""), "rtmp://video.example.org:1935");
    assert.strictEqual(svc.buildStreamUrl(entry({ protocol: "srt", port: null }), ""), "srt://video.example.org:8890");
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

  await check("a filled address is on: agency stream overrides global, blank agency address falls back", () => {
    const s = {
      [svc.SETTINGS_KEY]: {
        mode: "true",
        global: entry({ address: "global.example.org" }),
        // Old saves carried enabled:false; there is no on/off switch any more (Justin, Dec 9).
        agencies: { hog: entry({ address: "hog.example.org", enabled: false }), mom: entry({ address: "" }) },
      },
    };
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "mom" }).address, "global.example.org");
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "oop" }).address, "global.example.org");
    assert.strictEqual(svc.resolveEntryFor(s, { agencySuffix: "" }).address, "global.example.org");
    assert.ok(!("enabled" in svc.readStore(s).agencies.hog), "no enabled flag is kept");
    assert.strictEqual(svc.isAvailableFor({}, { agencySuffix: "hog" }), false);
    const empty = { [svc.SETTINGS_KEY]: { mode: "true", global: entry({ address: "" }) } };
    assert.strictEqual(svc.isAvailableFor(empty, { agencySuffix: "" }), false);
  });

  await check("Off / Selected / All: Off hides every stream, Selected only the picked agencies, All everyone", () => {
    const store = (mode) => ({
      [svc.SETTINGS_KEY]: {
        mode,
        selectedAgencies: ["HOG", "oop"],
        global: entry({ address: "global.example.org" }),
        agencies: { hog: entry({ address: "hog.example.org" }), mom: entry({ address: "mom.example.org" }) },
      },
    });
    for (const sfx of ["hog", "mom", ""]) assert.strictEqual(svc.resolveEntryFor(store("false"), { agencySuffix: sfx }), null);
    // Selected (Justin, Dec 9): picked agencies get their own stream, else the All Agencies one.
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "oop" }).address, "global.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "mom" }), null, "not picked: nothing, even with its own stream");
    assert.strictEqual(svc.resolveEntryFor(store("selected"), { agencySuffix: "" }), null);
    assert.strictEqual(svc.resolveEntryFor(store("true"), { agencySuffix: "hog" }).address, "hog.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("true"), { agencySuffix: "mom" }).address, "mom.example.org");
    assert.strictEqual(svc.resolveEntryFor(store("true"), { agencySuffix: "oop" }).address, "global.example.org");
    // Off is the default (Justin, Dec 9): no saved mode means Off, even with streams saved.
    assert.strictEqual(svc.readStore({ [svc.SETTINGS_KEY]: { global: entry({}) } }).mode, "false");
    assert.strictEqual(svc.readStore({ [svc.SETTINGS_KEY]: { agencies: { hog: entry({}) } } }).mode, "false");
    assert.strictEqual(svc.readStore({}).mode, "false");
    assert.strictEqual(svc.summaryOf({}).mode, "false");
    assert.strictEqual(svc.isAvailableFor({ [svc.SETTINGS_KEY]: { global: entry({}) } }, { agencySuffix: "" }), false);
    assert.deepStrictEqual(svc.summaryOf(store("selected")), {
      mode: "selected",
      selectedAgencies: ["hog", "oop"],
      globalOn: true,
      agencies: ["hog", "mom"],
    });
    // No stream anywhere: the Settings row shows Off whatever mode was picked.
    assert.strictEqual(svc.summaryOf({ [svc.SETTINGS_KEY]: { mode: "true" } }).mode, "false");

    useMemorySettings({ [svc.SETTINGS_KEY]: { global: entry({}) } });
    try {
      assert.throws(() => svc.saveMode(settingsSvc, "maybe"), /Off, Selected or All/);
      let r = svc.saveScope(settingsSvc, "agency:hog", { address: "hog.example.org" });
      assert.strictEqual(r.mode, "false");
      assert.strictEqual(svc.readStore(mem).mode, "false", "saving a stream doesn't switch it on");
      assert.deepStrictEqual(svc.saveMode(settingsSvc, "selected", ["mom", " HOG ", "hog"]), {
        mode: "selected",
        selectedAgencies: ["hog", "mom"],
      });
      assert.deepStrictEqual(svc.saveMode(settingsSvc, "true"), { mode: "true", selectedAgencies: ["hog", "mom"] }, "list kept when not sent");
      assert.ok(mem[svc.SETTINGS_KEY].global && mem[svc.SETTINGS_KEY].agencies.hog, "mode change keeps the streams");

      // A blank address removes that scope's stream; the last one gone resets to Off (Justin, Dec 9).
      r = svc.saveScope(settingsSvc, "agency:hog", { address: "" });
      assert.deepStrictEqual(r, { config: null, mode: "true" });
      assert.ok(!mem[svc.SETTINGS_KEY].agencies.hog);
      r = svc.saveScope(settingsSvc, "global", { address: "  " });
      assert.deepStrictEqual(r, { config: null, mode: "false" }, "no stream left: Off");
      assert.strictEqual(mem[svc.SETTINGS_KEY].global, null);

      svc.saveMode(settingsSvc, "true");
      svc.saveScope(settingsSvc, "agency:mom", { address: "mom.example.org" });
      assert.strictEqual(svc.removeAgencyOverride(settingsSvc, "agency:mom").mode, "false", "Use Global on the last stream: Off");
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
      assert.strictEqual(saved.config.hasPassword, true);
      assert.ok(!("password" in saved.config) && !("passwordEnc" in saved.config), "masked view has no password");
      const stored = mem[svc.SETTINGS_KEY].global.passwordEnc;
      assert.ok(stored.startsWith("v1:") && !stored.includes("s3cret"), "password encrypted at rest");
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su:s3cret@video.example.org:8554");

      svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "rtsp", address: "video.example.org", port: "8554", username: "su", password: "" });
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su:s3cret@video.example.org:8554", "blank keeps it");

      svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "rtsp", address: "video.example.org", port: "8554", username: "su", clearPassword: true });
      assert.strictEqual(svc.resolveStreamFor(mem, { agencySuffix: "" }).url, "rtsp://su@video.example.org:8554");

      assert.throws(() => svc.saveScope(settingsSvc, "global", { enabled: true, protocol: "http", address: "a.b" }), /Protocol/);
    } finally {
      restoreSettings();
    }
  });

  await check("scopes: global admin gets global + all agencies; agency admins and others none", () => {
    const agencies = pgCache.caches.agencies;
    const g = svc.editableScopesFor({ isGlobalAdmin: true }, agencies).map((s) => s.scope);
    assert.deepStrictEqual(g, ["global", "agency:hog", "agency:mom"]);
    // Global admins only (Justin, Dec 11).
    assert.deepStrictEqual(svc.editableScopesFor({ isAgencyAdmin: true, allowedAgencySuffixes: ["HOG"] }, agencies), []);
    assert.deepStrictEqual(svc.editableScopesFor({ username: "x" }, agencies), []);
    // Selected: Applies To is "All Agencies" plus only the picked agencies (Justin, Dec 9).
    const picked = svc.readStore({ [svc.SETTINGS_KEY]: { mode: "selected", selectedAgencies: ["mom"] } });
    assert.deepStrictEqual(svc.editableScopesFor({ isGlobalAdmin: true }, agencies, picked), [
      { scope: "global", label: "All Agencies" },
      { scope: "agency:mom", label: "Ministry of Magic" },
    ]);
    assert.deepStrictEqual(svc.editableScopesFor({ isAgencyAdmin: true, allowedAgencySuffixes: ["hog"] }, agencies, picked), []);
    assert.strictEqual(svc.editableScopesFor({ isGlobalAdmin: true }, agencies, svc.readStore({}))[0].label, "All Agencies (Global)");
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

      // Only global admins change stream information (Justin, Dec 11), even for their own agency.
      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "global", enabled: true, address: "x.org" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't set global");
      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:mom", enabled: true, address: "x.org" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't set another agency");
      r = await call("put", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:hog", address: "x.org" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't set their own agency");
      r = await call("get", "/video-stream/admin", { authentikUser: agencyAdmin });
      assert.strictEqual(r.statusCode, 403, "agency admin can't read stream config");

      const globalAdmin = { username: "dumbledore", isGlobalAdmin: true };
      r = await call("put", "/video-stream/admin", {
        authentikUser: globalAdmin,
        body: { scope: "agency:hog", enabled: true, protocol: "rtsp", address: "hog.example.org", port: "8554", username: "cam", password: "pw" },
      });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.config.hasPassword, true);

      r = await call("get", "/video-stream/admin", { authentikUser: globalAdmin });
      assert.strictEqual(r.statusCode, 200);
      assert.deepStrictEqual(r.body.scopes.map((s) => s.scope), ["global", "agency:hog", "agency:mom"]);
      assert.ok(!JSON.stringify(r.body).includes('"pw"') && !JSON.stringify(r.body).includes("passwordEnc"), "no password in admin view");
      assert.ok(!JSON.stringify(r.body).includes("v1:"), "no ciphertext in admin view");

      r = await call("put", "/video-stream/admin", { authentikUser: globalAdmin, body: { scope: "agency:hog", enabled: true, address: "http://bad" } });
      assert.strictEqual(r.statusCode, 400);

      // Off / Selected / All is global-admin only.
      r = await call("put", "/video-stream/admin/mode", { authentikUser: agencyAdmin, body: { mode: "true" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't change the mode");
      r = await call("put", "/video-stream/admin/mode", { authentikUser: standard, body: { mode: "true" } });
      assert.strictEqual(r.statusCode, 403);
      r = await call("put", "/video-stream/admin/mode", { authentikUser: { username: "dumbledore", isGlobalAdmin: true }, body: { mode: "nope" } });
      assert.strictEqual(r.statusCode, 400);
      r = await call("put", "/video-stream/admin/mode", {
        authentikUser: { username: "dumbledore", isGlobalAdmin: true },
        body: { mode: "selected", selectedAgencies: ["hog"] },
      });
      assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
      assert.deepStrictEqual(r.body.selectedAgencies, ["hog"]);
      assert.strictEqual(mem[svc.SETTINGS_KEY].mode, "selected");
      r = await call("get", "/video-stream/admin", { authentikUser: { username: "dumbledore", isGlobalAdmin: true } });
      assert.deepStrictEqual(r.body.scopes.map((s) => s.scope), ["global", "agency:hog"], "Selected: All Agencies + picked only");
      r = await call("put", "/video-stream/admin", {
        authentikUser: { username: "dumbledore", isGlobalAdmin: true },
        body: { scope: "agency:mom", address: "mom.example.org" },
      });
      assert.strictEqual(r.statusCode, 403, "Selected: an agency that isn't picked isn't offered");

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
      r = await call("delete", "/video-stream/admin", { authentikUser: globalAdmin, body: { scope: "global" } });
      assert.strictEqual(r.statusCode, 403);
      r = await call("delete", "/video-stream/admin", { authentikUser: agencyAdmin, body: { scope: "agency:hog" } });
      assert.strictEqual(r.statusCode, 403, "agency admin can't remove their agency's stream");
      r = await call("delete", "/video-stream/admin", { authentikUser: globalAdmin, body: { scope: "agency:hog" } });
      assert.strictEqual(r.body.removed, true);
      assert.ok(!mem[svc.SETTINGS_KEY].agencies.hog);
      assert.strictEqual(r.body.mode, "false", "last stream removed: Off");
      assert.strictEqual(mem[svc.SETTINGS_KEY].mode, "false");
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
    assert.match(view, /<h3 class="iosStepHeading"><span class="iosStepNum">Step 5:<\/span> Video Streaming \(ICU\) <span class="iosStepOptionalBadge">Optional<\/span><\/h3>/, "Step 5 gets the numbered circle like Steps 1-4");
    assert.match(view, /if \(videoStreamUi\.available\) \{ %>\s*<section class="iosStep iosStepOptional videoStreamStep" id="videoStreamStep">/);
    assert.ok(view.includes('id="videoStreamQrBtn" data-video-stream-qr'));
    // Justin, Dec 18: obviously optional (pill + skip note), and TAK Aware gets it as Step 4.
    assert.strictEqual((view.match(/<span class="iosStepOptionalBadge">Optional<\/span><\/h3>\s*<p class="iosStepOptionalNote">Only if you stream video\./g) || []).length, 2, "both video steps say Optional with a skip note");
    const aware = view.slice(view.indexOf('<h2 class="iosAppGroupTitle">TAK Aware</h2>'), view.indexOf('<h2 class="iosAppGroupTitle">TAK Tracker</h2>'));
    assert.match(aware, /if \(videoStreamUi\.available\) \{ %>\s*<section class="iosStep iosStepOptional videoStreamStep" id="videoStreamStepTakAware">\s*<h3 class="iosStepHeading"><span class="iosStepNum">Step 4:<\/span> Video Streaming /);
    assert.ok(aware.includes('id="videoStreamQrBtnTakAware" data-video-stream-qr'));
    const optCss = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
    assert.match(optCss, /body \.iosStepOptionalBadge \{[^}]*text-transform: uppercase;/);
    assert.match(optCss, /body \.iosStepOptional > \.iosStepHeading::before \{[^}]*border: 1\.5px dashed/, "dashed circle");
    assert.match(optCss, /body \.iosStep:has\(\+ \.iosStepOptional\)::after \{[^}]*border-left: 1px dashed/, "dashed rail into the optional step");
    assert.match(optCss, /body \.iosStepOptional > \.btn\.tile \{\s*border-style: dashed;/);
    assert.match(optCss, /\.videoStreamStep > \.btn \{\s*min-width: 0;\s*width: 100%;/);
    assert.ok(view.includes('id="videoStreamQrCopyBtn"'), "Copy URL button");
    // Justin, Dec 18: no Open In App for the video stream; the tile reads "Scan Video Stream QR".
    assert.ok(view.includes('<span class="title">Scan Video Stream QR</span>'));
    assert.ok(!view.includes("videoStreamQrOpenBtn"), "no Open In App in the video stream modal");
    assert.ok(view.includes('<script src="/setup-video-stream.js"></script>'));
    // Setup My Device (Justin, Dec 11): Open In App takes 2/3 of the button row, Copy URL 1/3,
    // in every QR modal. The ids beat the site-wide accent rule (flex-grow 0, fit-content).
    const qrCss = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
    const openRule = qrCss.match(/#setupQrOverlay \.btn\.btnOpenInApp,\s*#preferenceQrOverlay \.btn\.btnOpenInApp,\s*#userEnrollQrOverlay \.btn\.btnOpenInApp,\s*#userPrefQrOverlay \.btn\.btnOpenInApp \{([^}]*)\}/);
    assert.ok(openRule, "one Open In App rule for the Setup My Device and Users page QR modals");
    assert.match(openRule[1], /flex: 2 1 0 !important;/, "Open In App gets 2 shares");
    assert.match(openRule[1], /width: auto !important;/, "not fit-content");
    const copyRule = qrCss.match(/#setupQrOverlay \.btn\.btnOpenInApp \+ \.btn,\s*#preferenceQrOverlay \.btn\.btnOpenInApp \+ \.btn,\s*#userEnrollQrOverlay \.btn\.btnOpenInApp \+ \.btn,\s*#userPrefQrOverlay \.btn\.btnOpenInApp \+ \.btn \{([^}]*)\}/);
    assert.ok(copyRule, "Copy URL rule");
    assert.match(copyRule[1], /flex: 1 1 0 !important;/, "Copy URL gets 1 share");
    assert.match(qrCss, /#preferenceQrOverlay \.row:has\(> \.btnOpenInApp\) \{\s*flex-wrap: nowrap;/, "preference pair stays on one row");
    // Mutual Aid QR (Justin, Dec 27): Save Image was squished to a sliver by the accent rule.
    const maSave = qrCss.match(/#qrOverlay \.userQrPairActions \.btn#qrSaveBtn \{([^}]*)\}/);
    assert.ok(maSave, "Mutual Aid Save Image rule");
    assert.match(maSave[1], /flex: 1 1 0 !important;/, "Save Image grows like Copy URL / Show Details");
    assert.match(maSave[1], /width: auto !important;/, "not fit-content");
    const ma = fs.readFileSync(path.join(root, "views", "mutual-aid.ejs"), "utf8");
    assert.match(ma, /<div class="row userQrPairActions">\s*<button class="btn success" type="button" id="qrSaveBtn"/, "Save Image sits in the Mutual Aid QR button row");
    const sm = fs.readFileSync(path.join(root, "views", "setup-my-device.ejs"), "utf8");
    assert.strictEqual((sm.match(/class="btn success btnOpenInApp"/g) || []).length, 2, "both Open In App buttons use the accent and the shared class");
    const uv = fs.readFileSync(path.join(root, "views", "users.ejs"), "utf8");
    assert.match(uv, /id="userQrOpenBtn" disabled>Open In App<\/button>\s*<button class="btn" type="button" id="userQrCopyBtn"/, "Users enroll: Copy URL right after Open In App (gets the 1/3)");
    assert.match(uv, /id="userPrefQrOpenBtn" disabled>Open In App<\/button>\s*<button class="btn" type="button" id="userPrefQrCopyBtn"/, "Users preferences: Copy URL right after Open In App");
    // Configuring moved to Settings > Supported TAK Clients (Justin, Dec 9).
    assert.ok(!view.includes("canConfigure"), "no admin flag on Setup My Device");
    assert.ok(!view.includes("videoStreamConfig"), "no config button or modal on Setup My Device");
    const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
    assert.match(server, /videoStream = \{\s*available: videoStreamSvc\.isAvailableFor/);
    assert.ok(!/canConfigure/.test(server));
    const js = fs.readFileSync(path.join(root, "public", "setup-video-stream.js"), "utf8");
    assert.ok(js.includes("/api/setup-my-device/video-stream"), "QR is fetched on click");
    assert.match(js, /document\.querySelectorAll\("\[data-video-stream-qr\]"\)/, "every app's tile opens the modal");
    assert.match(js, /qrBtns\.forEach\(\(btn\) => btn\.addEventListener\("click"/);
    assert.ok(!js.includes("/video-stream/admin"), "user script has no admin calls");
    assert.ok(!js.includes("qrOpen") && !js.includes("window.location.href"), "no Open In App handler");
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
    // Off / Selected / All on the Video Streaming / ICU row; Configure Streams inline with the label like Upload APK, only when on (Justin, Dec 9).
    const sectionHtml = view.slice(section, view.indexOf('id="videoStreamSummaryJson"'));
    assert.match(sectionHtml, /<span class="settings-label">\s*<span>Video Streaming \/ ICU<\/span>\s*<span class="settings-video-stream-configure" data-video-stream-configure/, "Configure Streams sits inline in the row label");
    assert.ok(sectionHtml.includes('aria-label="Video Streaming / ICU Availability"'));
    assert.ok(sectionHtml.includes('[["false", "Off", "is-off-opt"], ["selected", "Selected", "is-selected-opt"], ["true", "All", "is-all-opt"]]'));
    assert.ok(sectionHtml.includes('data-video-stream-mode-value="<%= opt[0] %>"'));
    assert.ok(!sectionHtml.includes("data-client-mode-value"), "not wired to the client-row handler");
    const toggleAt = sectionHtml.search(/data-video-stream-mode\r?\n/); // CRLF on Windows checkouts
    const configureAt = sectionHtml.indexOf("data-video-stream-configure");
    assert.ok(toggleAt > 0 && configureAt > 0 && configureAt < toggleAt, "Configure Streams is on the row, before the toggle");
    assert.ok(configureAt < sectionHtml.indexOf('data-video-stream-mode'), "not on its own line under the toggle");
    assert.ok(sectionHtml.includes('data-video-stream-configure<% if (vsMode === "false") { %> hidden<% } %>>'), "hidden while Off");
    assert.ok(sectionHtml.includes('<button type="button" class="btn settings-atak-apk-btn" id="videoStreamSettingsOpenBtn">Configure Streams</button>'), "same button style as Upload APK");
    assert.ok(!view.includes("settings-video-stream-heading"), "old heading + summary row is gone");
    assert.match(server, /videoStreamSummary: \(\(\) => \{\s*try \{\s*return require\("\.\/services\/videoStreamQr\.service"\)\.summaryOf\(settings\);/);
    // Own modal, outside the settings form (no nested forms), stacked above the settings modal.
    const formEnd = view.indexOf("</form>", view.indexOf('<form id="settingsForm"'));
    const overlay = view.indexOf('id="videoStreamConfigOverlay"');
    assert.ok(overlay > formEnd, "modal is outside the settings form");
    assert.ok(view.includes('class="modalOverlay videoStreamSettingsOverlay"'));
    assert.ok(!/class="[^"]*settings-modal-overlay[^"]*" id="videoStreamConfigOverlay"/.test(view));
    assert.ok(view.includes("modalStickyFooter videoStreamConfigFooter"));
    // No Show toggle at all: a filled Server Address is on (Justin, Dec 9).
    const modalHtml = view.slice(overlay, view.indexOf('<script src="/settings-video-stream.js"></script>'));
    assert.ok(!modalHtml.includes("videoStreamEnabled"), "no Show toggle or checkbox");
    assert.ok(!modalHtml.includes("Show Video Stream QR"));
    assert.match(modalHtml, /<label for="videoStreamScope">Applies To<\/label>\s*<select id="videoStreamScope"><\/select>/);
    assert.ok(!css0().includes("videoStreamScopeRow"));
    // Selected shows the same agency dropdown as the client rows (Justin, Dec 9).
    const agenciesAt = sectionHtml.indexOf("data-video-stream-agencies");
    assert.ok(agenciesAt > toggleAt, "agency dropdown sits under the toggle");
    assert.ok(sectionHtml.includes('class="settings-client-agencies" data-video-stream-agencies<% if (vsMode !== "selected") { %> hidden<% } %>>'));
    assert.ok(sectionHtml.includes('<div class="ma-multiselect filter-multiselect">'));
    assert.ok(view.indexOf('<script src="/managed-agencies-picker.js"></script>') < view.indexOf('<script src="/settings-video-stream.js"></script>'));
    assert.match(css0(), /\.settings-video-stream-section \.settings-client-agencies \{\s*margin-left: 0;/);
    // Closing Supported TAK Clients with no stream (or Selected with no agencies) resets to Off.
    assert.match(view, /if \(openId === "allowed-client-devices" && typeof window\.resetEmptyVideoStream === "function"\) \{\s*window\.resetEmptyVideoStream\(\);/);
    assert.ok(view.includes('<script src="/settings-video-stream.js"></script>'));
    const js = fs.readFileSync(path.join(root, "public", "settings-video-stream.js"), "utf8");
    assert.ok(js.includes('$("videoStreamSettingsOpenBtn")'));
    assert.ok(js.includes('"/api/setup-my-device/video-stream/admin"'));
    assert.ok(js.includes("stopImmediatePropagation"), "Escape closes only the stream modal");
    assert.ok(js.includes('"/api/setup-my-device/video-stream/admin/mode"'), "toggle saves the mode");
    assert.ok(!js.includes("enabledEl") && !js.includes("enabled:"), "no Show toggle sent");
    assert.match(js, /configureRow\.hidden = mode === "false";/, "Configure Streams shows only for Selected / All");
    assert.match(js, /agenciesBox\.hidden = mode !== "selected";/, "agency dropdown only for Selected");
    assert.match(js, /window\.ManagedAgenciesPicker\.bind\(agenciesBox,/);
    assert.match(js, /selectedAgencies: selectedAgencies,\s*\}\);/, "picks save through the mode API");
    assert.match(js, /if \(!hasAnyStream\(\) \|\| \(mode === "selected" && !selectedAgencies\.length\)\) setMode\("false"\);/);
    assert.match(js, /function afterChange\(mode\) \{\s*if \(mode !== "false" \|\| currentMode\(\) === "false"\) return false;/);
    const css = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
    assert.match(css, /\.videoStreamSettingsOverlay \{\s*z-index: 1300;/);
    assert.match(css, /\.settings-modal-overlay \{\s*z-index: 1200;/);
    assert.match(css, /\.videoStreamConfigGrid \{\s*grid-template-columns: 1fr;/);
    assert.match(css, /\.settings-video-stream-configure\[hidden\] \{\s*display: none;/);
    assert.match(css, /\.settings-video-stream-row \.settings-client-mode \{\s*flex: 1 1 100%;/, "toggle goes full width on phones");
    assert.match(css, /\.settings-video-stream-configure \{\s*display: inline-flex;/, "inline like the APK actions");
    assert.match(css, /\.settings-video-stream-configure \.btn \{\s*min-height: 44px;/);
    assert.match(css, /\.videoStreamQrActions \.btn \{[^}]*min-height: 44px;/);
  });

  await check("QR and Copy URL both use the one stream URL from the API", () => {
    const js = fs.readFileSync(path.join(root, "public", "setup-video-stream.js"), "utf8");
    assert.match(js, /streamUrl = data\.url \|\| "";\s*qrImg\.src = data\.qrCode \|\| "";/);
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
