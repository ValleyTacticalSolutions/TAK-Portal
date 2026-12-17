"use strict";

// Supported TAK Clients: Off / Selected Agencies / All Agencies (TAK-Portal #231).

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");
const vis = require("../services/clientVisibility.service");

const root = path.join(__dirname, "..");
// Normalize CRLF (Windows checkouts with core.autocrlf) so "\n" anchors below match.
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8").replace(/\r\n/g, "\n");

const user = (agencySuffix) => ({ agencySuffix, isGlobalAdmin: false });
const globalAdmin = (agencySuffix) => ({ agencySuffix: agencySuffix || "", isGlobalAdmin: true });

// --- built-in defaults (unset keys) ---
{
  const s = {};
  assert.strictEqual(vis.clientMode(s, "tak_aware"), "all");
  assert.strictEqual(vis.clientMode(s, "tak_tracker"), "all");
  assert.strictEqual(vis.clientMode(s, "atak"), "all");
  assert.strictEqual(vis.clientMode(s, "live_map"), "all");
  assert.strictEqual(vis.clientMode(s, "itak"), "off");
  assert.strictEqual(vis.clientMode(s, "tak_beacon"), "off");
  assert.strictEqual(vis.clientMode(s, "data_package"), "off");
  assert.strictEqual(vis.clientMode(s, "cloudtak"), "off", "CloudTAK defaults off without a URL");
  assert.strictEqual(vis.clientMode({ CLOUDTAK_URL: "https://ct.example" }, "cloudtak"), "all");
  assert.strictEqual(vis.clientMode(s, "nope"), "off", "unknown client is off");
  assert.strictEqual(vis.clientMode(s, "custom:missing"), "off");
}

// --- "true" / "false" keep meaning All / Off; junk falls back to the default ---
{
  const s = { ALLOWED_CLIENT_ATAK: "false", SHOW_ITAK_LINKS: "true", ALLOWED_CLIENT_TAK_AWARE: "maybe" };
  assert.strictEqual(vis.clientMode(s, "atak"), "off");
  assert.strictEqual(vis.clientMode(s, "itak"), "all");
  assert.strictEqual(vis.clientMode(s, "tak_aware"), "all");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", globalAdmin()), false, "Off hides from global admins too");
  assert.strictEqual(vis.isClientVisibleTo(s, "itak", user("")), true, "All shows to users with no agency");
}

// --- Selected Agencies ---
{
  const s = {
    ALLOWED_CLIENT_ATAK: "selected",
    ALLOWED_CLIENT_TAK_AWARE: "Selected",
    ALLOWED_CLIENT_AGENCIES: JSON.stringify({ atak: ["ABC", "def", "abc"], tak_aware: [] }),
  };
  assert.strictEqual(vis.storedMode(s, "atak"), "selected");
  assert.strictEqual(vis.clientMode(s, "atak"), "selected");
  assert.deepStrictEqual(vis.agencyListFor(s, "atak"), ["abc", "def"], "lower-cased and de-duplicated");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", user("abc")), true, "in the list");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", user("DEF")), true);
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", user("xyz")), false, "out of the list");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", user("")), false, "no agency fails closed");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", null), false, "no viewer fails closed");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", globalAdmin("xyz")), true, "global admin sees Selected outside its list");
  assert.strictEqual(vis.isClientVisibleTo(s, "atak", globalAdmin()), true, "global admin with no agency");
  assert.strictEqual(
    vis.isClientVisibleTo(s, "atak", { agencySuffix: "xyz", isGlobalAdmin: false, isAgencyAdmin: true }),
    false,
    "agency admins follow their home agency"
  );
  // Selected with an empty list behaves as Off, for everyone.
  assert.strictEqual(vis.storedMode(s, "tak_aware"), "selected");
  assert.strictEqual(vis.clientMode(s, "tak_aware"), "off");
  assert.strictEqual(vis.isClientVisibleTo(s, "tak_aware", globalAdmin()), false);
  // Damaged list → empty → Off.
  assert.strictEqual(vis.clientMode({ ALLOWED_CLIENT_ATAK: "selected", ALLOWED_CLIENT_AGENCIES: "{oops" }, "atak"), "off");
}

// --- custom clients in each mode ---
{
  const s = {
    CUSTOM_TAK_CLIENTS: JSON.stringify([
      { id: "call", name: "All", platform: "web", downloadUrl: "https://a.example", enabled: true },
      { id: "coff", name: "Off", platform: "web", downloadUrl: "https://b.example", enabled: false },
      { id: "csel", name: "Sel", platform: "web", downloadUrl: "https://c.example", enabled: "selected" },
    ]),
    ALLOWED_CLIENT_AGENCIES: JSON.stringify({ "custom:csel": ["abc"] }),
  };
  assert.strictEqual(vis.clientMode(s, "custom:call"), "all");
  assert.strictEqual(vis.clientMode(s, "custom:coff"), "off");
  assert.strictEqual(vis.clientMode(s, "custom:csel"), "selected");
  assert.strictEqual(vis.isClientVisibleTo(s, "custom:csel", user("abc")), true);
  assert.strictEqual(vis.isClientVisibleTo(s, "custom:csel", user("xyz")), false);
  const ids = vis.visibleClientsFor(s, user("xyz"));
  assert.ok(ids.includes("custom:call") && !ids.includes("custom:coff") && !ids.includes("custom:csel"));
  assert.ok(ids.includes("atak") && ids.includes("tak_aware") && !ids.includes("itak"), "built-ins use their defaults");
  assert.ok(vis.visibleClientsFor(s, user("abc")).includes("custom:csel"));
  assert.ok(vis.visibleClientsFor(s, globalAdmin()).includes("custom:csel"));
}

// --- saving: unknown clients and deleted agencies are dropped ---
{
  const settings = {
    CUSTOM_TAK_CLIENTS: JSON.stringify([{ id: "keep", name: "K", platform: "pc" }]),
  };
  const out = vis.normalizeAgencyLists(
    JSON.stringify({
      atak: ["abc", "gone", "abc"],
      "custom:keep": ["def"],
      "custom:removed": ["abc"],
      bogus: ["abc"],
      itak: "not-a-list",
    }),
    { settings, knownSuffixes: ["ABC", "def"] }
  );
  assert.deepStrictEqual(out, { atak: ["abc"], "custom:keep": ["def"], itak: [] });
  // An unknown (deleted) agency in a list is ignored by the visibility check too.
  const s2 = { ALLOWED_CLIENT_ATAK: "selected", ALLOWED_CLIENT_AGENCIES: JSON.stringify({ atak: ["gone"] }) };
  assert.strictEqual(vis.isClientVisibleTo(s2, "atak", user("abc")), false);
  assert.deepStrictEqual(vis.parseAgencyLists({ atak: Array.from({ length: 5000 }, (_, i) => "a" + i) }).atak.length, vis.MAX_AGENCIES_PER_CLIENT);
}

// --- agency rename / delete keep the lists in step ---
{
  const raw = JSON.stringify({ atak: ["old", "abc"], tak_aware: ["new", "old"], itak: ["abc"] });
  const renamed = vis.renameAgencyInLists(raw, "OLD", "new");
  assert.strictEqual(renamed.changed, true);
  assert.deepStrictEqual(renamed.lists, { atak: ["new", "abc"], tak_aware: ["new"], itak: ["abc"] });
  assert.strictEqual(vis.renameAgencyInLists(raw, "zzz", "yyy").changed, false);
  const removed = vis.removeAgencyFromLists(raw, "old");
  assert.deepStrictEqual(removed.lists, { atak: ["abc"], tak_aware: ["new"], itak: ["abc"] });
  const delSrc = read("services", "agencyDelete.service.js");
  assert.ok(/agenciesStore\.save\(agencies\);\s*require\("\.\/clientVisibility\.service"\)\.cascadeAgencyDelete\(plan\.agencySuffix\)/.test(delSrc), "agency delete cascades");
  const renSrc = read("services", "agencyUsernameTokenRename.service.js");
  assert.ok(/cascadeAgencyRename\(oldSuffix, newSuffixRaw\)/.test(renSrc), "token rename cascades");
}

// --- cascades write settings ---
{
  const settingsSvc = require("../services/settings.service");
  const origGet = settingsSvc.get;
  const origUpdate = settingsSvc.updateSettings;
  let written = null;
  settingsSvc.get = () => JSON.stringify({ atak: ["old"] });
  settingsSvc.updateSettings = (patch) => { written = patch; };
  try {
    assert.strictEqual(vis.cascadeAgencyRename("old", "new"), true);
    assert.deepStrictEqual(JSON.parse(written.ALLOWED_CLIENT_AGENCIES), { atak: ["new"] });
    written = null;
    assert.strictEqual(vis.cascadeAgencyDelete("old"), true);
    assert.deepStrictEqual(JSON.parse(written.ALLOWED_CLIENT_AGENCIES), { atak: [] });
    written = null;
    assert.strictEqual(vis.cascadeAgencyDelete("nothere"), false);
    assert.strictEqual(written, null, "no write when nothing changed");
  } finally {
    settingsSvc.get = origGet;
    settingsSvc.updateSettings = origUpdate;
  }
}

// --- every reader goes through the helper (unknown values must not fail open) ---
{
  const setupView = read("views", "setup-my-device.ejs");
  assert.ok(!/allowedClientBool\(/.test(setupView), "setup view has no raw allowedClientBool");
  assert.ok(!/c\.enabled\b/.test(setupView), "setup view has no raw custom enabled check");
  for (const appId of ["tak_aware", "tak_tracker", "itak", "tak_lite_ios", "atak", "tak_beacon", "tak_lite_android", "live_map", "cloudtak", "data_package"]) {
    assert.ok(setupView.includes(`clientVisible("${appId}")`), `${appId} card uses clientVisible`);
  }
  assert.ok(setupView.includes('clientVisible("custom:" + c.id)'), "custom cards use clientVisible");
  assert.ok(/visibleClientIds = new Set\(\s*\(typeof clientVisibility !== "undefined"/.test(setupView), "missing list fails closed");

  const customSrc = read("services", "customTakClients.service.js");
  assert.ok(!/c\.enabled &&/.test(customSrc), "custom client service has no truthy enabled checks");
  const routes = read("routes", "setupDevice.routes.js");
  assert.ok(!/c\.enabled/.test(routes), "enroll QR route has no raw enabled check");
  const pkg = read("services", "enrollmentPackage.service.js");
  assert.ok(!/ALLOWED_CLIENT_DATA_PACKAGE[^\n]*=== "true"/.test(pkg), "data package uses the helper");

  const server = read("server.js");
  assert.ok(/clientVisibility,\s*\n\s*takHost/.test(server) || /res\.render\("setup-my-device", \{\s*clientVisibility,/.test(server), "setup page gets the per-user list");
  assert.ok(/app\.get\("\/api\/atak\/download", async[\s\S]{0,700}isClientVisibleTo\([\s\S]{0,80}"atak"/.test(server), "signed-in ATAK download is gated");
  assert.ok(/ALLOWED_CLIENT_AGENCIES[\s\S]{0,900}normalizeAgencyLists/.test(server), "settings save normalizes agency lists");
  assert.ok(/clientAgencies:/.test(server), "settings page gets the agency list");
}

// --- Data Package enabled means not Off ---
{
  const pkg = require("../services/enrollmentPackage.service");
  assert.strictEqual(pkg.isDataPackageEnabled({ ALLOWED_CLIENT_DATA_PACKAGE: "true" }), true);
  assert.strictEqual(pkg.isDataPackageEnabled({ ALLOWED_CLIENT_DATA_PACKAGE: "false" }), false);
  assert.strictEqual(pkg.isDataPackageEnabled({}), false);
  assert.strictEqual(
    pkg.isDataPackageEnabled({ ALLOWED_CLIENT_DATA_PACKAGE: "selected", ALLOWED_CLIENT_AGENCIES: '{"data_package":["abc"]}' }),
    true
  );
}

// --- backup ---
assert.ok(read("services", "backup", "catalog.js").includes('"ALLOWED_CLIENT_AGENCIES"'), "agency lists are backed up");

// --- Settings row: three-option radiogroup ---
{
  const settings = read("views", "settings.ejs");
  // Mode for "true" / "false" / "selected" / unset, using the view's own code.
  const modeStart = settings.indexOf("const rawVal = (!custom && settings");
  const modeEnd = settings.indexOf("const isOn = mode !== \"false\";");
  assert.ok(modeStart > 0 && modeEnd > modeStart, "mode block found");
  const modeCode = settings.slice(modeStart, modeEnd);
  // eslint-disable-next-line no-new-func
  const modeOf = new Function("settings", "key", "custom", "locked", "defaultOn", modeCode + "\nreturn mode;");
  assert.strictEqual(modeOf({ K: "true" }, "K", null, false, "false"), "true");
  assert.strictEqual(modeOf({ K: "false" }, "K", null, false, "true"), "false");
  assert.strictEqual(modeOf({ K: "selected" }, "K", null, false, "true"), "selected");
  assert.strictEqual(modeOf({}, "K", null, false, "true"), "true", "unset uses the default");
  assert.strictEqual(modeOf({}, "K", null, false, "false"), "false");
  assert.strictEqual(modeOf({ K: "true" }, "K", null, true, "true"), "false", "locked rows show Off");
  assert.strictEqual(modeOf({}, "", { enabled: "selected" }, false, undefined), "selected");
  assert.strictEqual(modeOf({}, "", { enabled: false }, false, undefined), "false");
  assert.strictEqual(modeOf({}, "", { enabled: true }, false, undefined), "true");

  const segStart = settings.indexOf('<div\n                  class="segmented settings-client-mode"');
  const segEnd = settings.indexOf("data-client-mode-input\n                />", segStart);
  assert.ok(segStart > 0 && segEnd > segStart, "selector markup found");
  const segTpl = settings.slice(segStart, segEnd) + "data-client-mode-input />";
  for (const [mode, label] of [["false", "Off"], ["selected", "Selected"], ["true", "All"]]) {
    const html = ejs.render(segTpl, { mode, label: "ATAK", locked: false, custom: null, key: "ALLOWED_CLIENT_ATAK" });
    assert.ok(html.includes('role="radiogroup"') && html.includes('aria-label="ATAK Availability"'));
    assert.strictEqual((html.match(/role="radio"/g) || []).length, 3, "three options");
    const checked = html.match(/data-client-mode-value="([^"]+)"\s+aria-checked="true"/g) || [];
    assert.strictEqual(checked.length, 1, "exactly one option checked");
    assert.ok(checked[0].includes(`"${mode}"`), `${label} is checked for ${mode}`);
    assert.ok(html.includes(`>${label}</button>`));
    assert.ok(html.includes('name="settings[ALLOWED_CLIENT_ATAK]"') && html.includes(`value="${mode}"`), "built-in value posts");
  }
  const locked = ejs.render(segTpl, { mode: "false", label: "Data Package", locked: true, custom: null, key: "ALLOWED_CLIENT_DATA_PACKAGE" });
  assert.strictEqual((locked.match(/\bdisabled\b/g) || []).length, 3, "locked rows disable all three");
  const customRow = ejs.render(segTpl, { mode: "selected", label: "Mine", locked: false, custom: { id: "c1" }, key: undefined });
  assert.ok(!/name="settings\[/.test(customRow), "custom rows write into CUSTOM_TAK_CLIENTS, not their own key");

  const row = settings.slice(settings.indexOf("function renderAllowedClientApp"));
  assert.ok(row.includes("data-client-agencies") && row.includes("ma-multiselect-toggle") && row.includes("ma-multiselect-search"), "agency picker under the row");
  assert.ok(row.includes("No agencies selected, so no one sees this client."), "empty Selected hint");
  assert.ok(settings.includes('<script src="/managed-agencies-picker.js"></script>'));
  assert.ok(settings.includes('name="settings[ALLOWED_CLIENT_AGENCIES]"'), "one hidden agencies input");
  assert.ok(/inputName: "",/.test(settings), "picker checkboxes are unnamed inside the settings form");
  assert.ok(/settings-client-mode-change/.test(settings) && /c\.enabled = mode === "selected" \? "selected" : mode !== "false"/.test(settings), "custom rows store the mode");
  assert.ok(/modal\.setClientAgencies\("custom:" \+ id, null\)/.test(settings), "removing a custom client drops its list");
  assert.ok(/e\.target\.closest\("\[data-client-mode\]"\)/.test(settings), "selector clicks don't start a drag");
  assert.ok(/ArrowRight/.test(settings), "arrow keys move between options");
}

// --- picker options used by the settings page ---
{
  const picker = read("public", "managed-agencies-picker.js");
  assert.ok(/inputName \? ' name="'/.test(picker), "unnamed checkboxes supported");
  assert.ok(/opts\.filteredClear && needle/.test(picker), "Clear can apply to the filtered list");
  assert.ok(/opts\.summaryMax/.test(picker), "compact summary");
}

// --- CSS: red / amber / green active states and phone layout ---
{
  const css = read("public", "styles.css");
  assert.ok(/\.is-off-opt\.active\s*\{[^}]*background: #ef4444/.test(css), "Off is red");
  assert.ok(/\.is-selected-opt\.active\s*\{[^}]*background: #f59e0b/.test(css), "Selected is amber");
  assert.ok(/\.is-all-opt\.active\s*\{[^}]*background: #22c55e/.test(css), "All is green");
  assert.ok(
    /@media \(max-width: 640px\)\s*\{[\s\S]{0,200}\.settings-allowed-client-row \.settings-client-mode\s*\{[^}]*width: 100%/.test(css),
    "selector goes full width on phones"
  );
  assert.ok(/\.settings-client-mode \.settings-client-mode-btn\s*\{[^}]*min-height: 44px/.test(css), "44px tap targets on phones");
}

{
  const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");
  const m = css.match(/\.ma-multiselect \.ma-multiselect-toggle\s*\{([^}]*)\}/);
  assert.ok(m, "shared agency dropdown toggle has its own style (Settings, Users, Access Control)");
  assert.ok(/background: var\(--input-bg\)/.test(m[1]) && /color: var\(--text\)/.test(m[1]), "uses theme input colors, not blue");
  assert.ok(/min-height: 4\dpx/.test(m[1]), "comfortable tap height");
  assert.ok(/\.ma-multiselect \.ma-multiselect-toggle::after\s*\{[^}]*border-bottom/.test(css), "CSS chevron");
  assert.ok(/\.settings-client-agencies \.ma-multiselect-wrap\s*\{[^}]*max-width: none/.test(css), "full width in Settings");
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "managed-agencies-picker.js"), "utf8");
  assert.ok(!js.includes("▾"), "arrow comes from CSS, not the label text");
}

// Closing Supported TAK Clients with "Selected" and no agencies flips that client to Off.
{
  const ejsSrc = read("views", "settings.ejs");
  assert.ok(/window\.resetEmptySelectedClients = function/.test(ejsSrc), "reset helper defined");
  assert.ok(/setClientMode\(item, "false"\)/.test(ejsSrc), "empty Selected becomes Off");
  const closeFn = ejsSrc.slice(ejsSrc.indexOf("function closeSettingsModal()"));
  assert.ok(/openId === "allowed-client-devices"[\s\S]{0,120}resetEmptySelectedClients\(\)/.test(closeFn.slice(0, 700)), "close runs the reset before hiding");
}

// Users page Enroll QR format picker (#252): TAK Aware / ATAK first, iTAK and custom clients by agency visibility.
{
  const ids = (s, v) => vis.enrollQrFormatsFor(s, v).map((f) => f.id + ":" + f.label).join(",");
  assert.strictEqual(ids({}, user("abc")), "standard:TAK Aware / ATAK", "defaults: TAK Aware listed before ATAK");
  assert.strictEqual(ids({ ALLOWED_CLIENT_TAK_AWARE: "false" }, user("abc")), "standard:ATAK", "TAK Aware off → ATAK only");
  assert.strictEqual(ids({ ALLOWED_CLIENT_ATAK: "false" }, user("abc")), "standard:TAK Aware", "ATAK off → TAK Aware only");
  assert.strictEqual(ids({ SHOW_ITAK_LINKS: "true" }, user("abc")), "standard:TAK Aware / ATAK,itak:iTAK", "iTAK on for all");
  const sel = { SHOW_ITAK_LINKS: "selected", ALLOWED_CLIENT_AGENCIES: JSON.stringify({ itak: ["abc"] }) };
  assert.strictEqual(ids(sel, user("abc")), "standard:TAK Aware / ATAK,itak:iTAK", "iTAK selected for this agency");
  assert.strictEqual(ids(sel, user("xyz")), "standard:TAK Aware / ATAK", "iTAK selected for another agency");
  assert.strictEqual(ids(sel, user("")), "standard:TAK Aware / ATAK", "no agency fails closed");
  assert.strictEqual(
    ids({ SHOW_ITAK_LINKS: "true", ALLOWED_CLIENT_ATAK: "false", ALLOWED_CLIENT_TAK_AWARE: "false" }, user("abc")),
    "itak:iTAK",
    "only iTAK when neither TAK Aware nor ATAK is offered"
  );

  // Custom clients: join the QR they read, own Open In App link gets its own entry, "none" and Off are left out.
  const custom = (list, extra) => Object.assign({ CUSTOM_TAK_CLIENTS: JSON.stringify(list) }, extra || {});
  const c = (o) => Object.assign({ platform: "android", enrollQr: "standard", enabled: true }, o);
  assert.strictEqual(ids(custom([c({ id: "a1", name: "MyTAK" })]), user("abc")), "standard:TAK Aware / ATAK / MyTAK", "standard custom joins the standard entry");
  assert.strictEqual(
    ids(custom([c({ id: "a1", name: "MyTAK", enrollQr: "itak" })], { SHOW_ITAK_LINKS: "true" }), user("abc")),
    "standard:TAK Aware / ATAK,itak:iTAK / MyTAK",
    "iTAK custom joins the iTAK entry"
  );
  assert.strictEqual(
    ids(custom([c({ id: "a1", name: "MyTAK", enrollQr: "itak" })]), user("abc")),
    "standard:TAK Aware / ATAK,itak:MyTAK",
    "iTAK custom alone makes an iTAK entry"
  );
  assert.strictEqual(
    ids(custom([c({ id: "a1", name: "Linked", urlScheme: "link://go?u={username}" }), c({ id: "a2", name: "Linked2", urlScheme: "link://go?u={username}" })]), user("abc")),
    "standard:TAK Aware / ATAK,scheme:0:Linked / Linked2",
    "same link shares one entry"
  );
  assert.strictEqual(ids(custom([c({ id: "a1", name: "NoQr", enrollQr: "none" })]), user("abc")), "standard:TAK Aware / ATAK", "enrollQr none left out");
  assert.strictEqual(ids(custom([c({ id: "a1", name: "Off", enabled: false })]), user("abc")), "standard:TAK Aware / ATAK", "Off custom left out");
  const selC = custom([c({ id: "a1", name: "Sel", enabled: "selected" })], { ALLOWED_CLIENT_AGENCIES: JSON.stringify({ "custom:a1": ["abc"] }) });
  assert.strictEqual(ids(selC, user("abc")), "standard:TAK Aware / ATAK / Sel", "Selected custom for this agency");
  assert.strictEqual(ids(selC, user("xyz")), "standard:TAK Aware / ATAK", "Selected custom for another agency");
}

// Users enroll-qr route returns the formats for the target user's agency, with an iTAK QR.
(async () => {
  const router = require("../routes/users.routes");
  const usersSvc = require("../services/users.service");
  const accessSvc = require("../services/access.service");
  const qrSvc = require("../services/qr.service");
  const tokensSvc = require("../services/authentikTokens.service");
  const auditSvc = require("../services/auditLog.service");
  const settingsSvc = require("../services/settings.service");
  const saved = {
    getUserById: usersSvc.getUserById,
    getAgencyAccess: accessSvc.getAgencyAccess,
    resolve: accessSvc.resolveAgencySuffixFromUser,
    getTakUrl: qrSvc.getTakUrl,
    getTakHost: qrSvc.getTakHost,
    enrollUrl: qrSvc.buildEnrollUrl,
    display: qrSvc.generateDisplayQrDataUrl,
    appPw: tokensSvc.getOrCreateEnrollmentAppPassword,
    log: auditSvc.logEvent,
    getSettings: settingsSvc.getSettings,
  };
  usersSvc.getUserById = async () => ({ pk: "7", username: "hpotterhog" });
  accessSvc.getAgencyAccess = () => ({ isGlobalAdmin: true, isAgencyAdmin: false });
  let agency = "hog";
  accessSvc.resolveAgencySuffixFromUser = () => agency;
  qrSvc.getTakUrl = () => "https://tak.example:8443";
  qrSvc.getTakHost = () => "tak.example";
  qrSvc.buildEnrollUrl = ({ username, token }) => `tak://enroll?u=${username}&t=${token}`;
  qrSvc.generateDisplayQrDataUrl = async (content) => "qr:" + content;
  tokensSvc.getOrCreateEnrollmentAppPassword = async () => ({ identifier: "id", key: "secret", expiresAt: null });
  auditSvc.logEvent = () => {};
  settingsSvc.getSettings = () => ({
    ALLOWED_CLIENT_TAK_AWARE: "false",
    SHOW_ITAK_LINKS: "selected",
    ALLOWED_CLIENT_AGENCIES: JSON.stringify({ itak: ["hog"] }),
    CUSTOM_TAK_CLIENTS: JSON.stringify([
      { id: "lnk", name: "Linked", platform: "android", enrollQr: "standard", enabled: true, urlScheme: "link://go?h={host}&u={username}&t={token}" },
    ]),
    // ICU video stream for hog only: an extra "ICU Video Stream" entry, like iTAK.
    VIDEO_STREAM_QR: { mode: "selected", selectedAgencies: ["hog"], global: { protocol: "rtsp", address: "video.example.org" }, agencies: {} },
  });
  try {
    const layer = router.stack.find((l) => l.route && l.route.path === "/enroll-qr" && l.route.methods.post);
    assert.ok(layer, "users enroll-qr route");
    const call = async () => {
      const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      await layer.route.stack[0].handle({ authentikUser: { username: "admin" }, body: { userId: "7", username: "hpotterhog" }, method: "POST", path: "/enroll-qr" }, res);
      return res;
    };
    const inside = await call();
    assert.strictEqual(inside.statusCode, 200, JSON.stringify(inside.body));
    assert.deepStrictEqual(inside.body.formats.map((f) => f.id + ":" + f.label), ["standard:ATAK", "itak:iTAK", "scheme:0:Linked", "video-stream:ICU Video Stream"]);
    const vs = inside.body.formats[3];
    assert.strictEqual(vs.enrollUrl, "rtsp://video.example.org:8554", "video stream entry: the stream URL, default port filled in");
    assert.strictEqual(vs.qrCode, "qr:rtsp://video.example.org:8554");
    assert.strictEqual(vs.noExpiry, true, "no token countdown for the stream QR");
    assert.strictEqual(vs.canOpen, false, "stream QR is scan-only");
    assert.strictEqual(vs.hideOpen, true, "Users page hides Open In App for the stream");
    const usersView = fs.readFileSync(path.join(__dirname, "..", "views", "users.ejs"), "utf8");
    assert.match(usersView, /userQrOpenBtn\.style\.display = fmt && fmt\.hideOpen \? "none" : "";/);
    const std = inside.body.formats[0];
    assert.ok(std.enrollUrl && std.qrCode === inside.body.qrCode, "standard keeps the tak:// URL and QR");
    const itak = inside.body.formats[1];
    const payload = JSON.parse(itak.qrCode.slice(3));
    assert.strictEqual(itak.enrollUrl, itak.qrCode.slice(3), "iTAK Copy URL is the iTAK link (its QR payload), not the tak:// link");
    assert.notStrictEqual(itak.enrollUrl, std.enrollUrl);
    assert.strictEqual(itak.canOpen, false, "iTAK has no Open In App link");
    assert.strictEqual(payload.serverCredentials.connectionString, "tak.example:8089:ssl");
    assert.strictEqual(payload.userCredentials.username, "hpotterhog");
    assert.strictEqual(payload.userCredentials.password, "secret", "same enrollment token as the standard QR");

    const linked = inside.body.formats[2];
    assert.strictEqual(linked.enrollUrl, "link://go?h=tak.example&u=hpotterhog&t=secret", "custom client Open In App / Copy URL use its own link");
    assert.strictEqual(linked.qrCode, std.qrCode, "custom client on the standard QR shows the standard QR");

    agency = "mom";
    const outside = await call();
    assert.deepStrictEqual(outside.body.formats.map((f) => f.id), ["standard", "scheme:0"], "no iTAK or video stream for an agency it is not selected for");
  } finally {
    usersSvc.getUserById = saved.getUserById;
    accessSvc.getAgencyAccess = saved.getAgencyAccess;
    accessSvc.resolveAgencySuffixFromUser = saved.resolve;
    qrSvc.getTakUrl = saved.getTakUrl;
    qrSvc.getTakHost = saved.getTakHost;
    qrSvc.buildEnrollUrl = saved.enrollUrl;
    qrSvc.generateDisplayQrDataUrl = saved.display;
    tokensSvc.getOrCreateEnrollmentAppPassword = saved.appPw;
    auditSvc.logEvent = saved.log;
    settingsSvc.getSettings = saved.getSettings;
  }

  // Modal: picker markup, rendered from the API formats; Open In App / Copy URL stay visible for every entry, mobile-friendly.
  const usersView = read("views", "users.ejs");
  assert.ok(/id="userQrFormatPicker" role="radiogroup" aria-label="QR Format" hidden/.test(usersView), "picker starts hidden");
  assert.ok(/userQrFormatPicker\.hidden = formats\.length < 2/.test(usersView), "picker only shows with two formats");
  assert.ok(/data-format="\$\{escapeHtml\(f\.id\)\}">\$\{escapeHtml\(f\.label\)\}/.test(usersView), "labels come from the server, escaped");
  assert.ok(!/userQrOpenBtn\.hidden\s*=\s*(?!false)/.test(usersView) && !/userQrCopyBtn\.hidden\s*=\s*(?!false)/.test(usersView), "Open In App / Copy URL never hide (iTAK and custom entries keep both)");
  assert.ok(!/\.userQrPairActions \.btn\[hidden\]/.test(usersView), "no rule hides the URL buttons");
  assert.ok(/formats: Array\.isArray\(data\.formats\)/.test(usersView), "client reads formats");
  assert.ok(/\.userQrFormatPicker \.segBtn\s*\{[^}]*flex: 1 1 0;[^}]*min-height: 34px/.test(usersView), "equal-width compact picker buttons");
  assert.ok(/\.userQrFormatPicker\s*\{[^}]*gap: 0;[^}]*border: 1px solid var\(--line\);[^}]*overflow: hidden/.test(usersView), "connected toggle like Settings Off / Selected / All");
  assert.ok(/\.userQrFormatPicker \.segBtn\.active\s*\{[^}]*background: var\(--primary\)/.test(usersView), "selected picker button shows color (beats the transparent base rule)");
  assert.ok(/userQrOpenBtn\.disabled = !canOpen/.test(usersView) && /userQrCopyBtn\.disabled = !hasUrl/.test(usersView), "Open In App / Copy URL enabled for the selected entry's link");

  console.log("clientVisibility tests passed");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
