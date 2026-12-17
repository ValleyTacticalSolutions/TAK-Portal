// TAK Lite (#289): built-in iOS and Android client, Off by default, store download cards on Setup My Device.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const ROOT = path.join(__dirname, "..");
const VIEWS = path.join(ROOT, "views");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const vis = require("../services/clientVisibility.service");

const IOS_HREF = "https://apps.apple.com/us/app/taklite/id6765927883";
const ANDROID_HREF = "https://play.google.com/store/apps/details?id=com.taklite.client";

// --- visibility: own keys, Off by default, All/Selected work like every other client ---
assert.strictEqual(vis.BUILTIN_CLIENTS.tak_lite_ios.key, "ALLOWED_CLIENT_TAK_LITE_IOS");
assert.strictEqual(vis.BUILTIN_CLIENTS.tak_lite_android.key, "ALLOWED_CLIENT_TAK_LITE_ANDROID");
assert.strictEqual(vis.clientMode({}, "tak_lite_ios"), "off", "TAK Lite iOS is Off by default");
assert.strictEqual(vis.clientMode({}, "tak_lite_android"), "off", "TAK Lite Android is Off by default");
assert.strictEqual(vis.clientMode({ ALLOWED_CLIENT_TAK_LITE_IOS: "true" }, "tak_lite_ios"), "all");
assert.ok(
  vis.isClientVisibleTo(
    { ALLOWED_CLIENT_TAK_LITE_ANDROID: "selected", ALLOWED_CLIENT_AGENCIES: JSON.stringify({ tak_lite_android: ["hog"] }) },
    "tak_lite_android",
    { agencySuffix: "hog" }
  ),
  "Selected Agencies works for TAK Lite"
);

// --- settings page saves both keys and lists TAK Lite under iOS and Android ---
const settingsSrc = read("views", "settings.ejs");
for (const key of ["ALLOWED_CLIENT_TAK_LITE_IOS", "ALLOWED_CLIENT_TAK_LITE_ANDROID"]) {
  assert.strictEqual(settingsSrc.split(`\n        "${key}",\n`).length - 1, 2, `${key} in BOOL_KEYS and the saved-keys list`);
  assert.ok(read("services", "backup", "catalog.js").includes(`"${key}"`), `${key} is backed up`);
}
assert.ok(/tak_lite_ios:\s*\{\s*key:\s*"ALLOWED_CLIENT_TAK_LITE_IOS",\s*label:\s*"TAK Lite",\s*defaultOn:\s*"false"/.test(settingsSrc));
assert.ok(/tak_lite_android:\s*\{\s*key:\s*"ALLOWED_CLIENT_TAK_LITE_ANDROID",\s*label:\s*"TAK Lite",\s*defaultOn:\s*"false"/.test(settingsSrc));
assert.ok(/ALLOWED_CLIENT_ORDER_IOS", \[[^\]]*"tak_lite_ios"\]/.test(settingsSrc), "iOS default order has TAK Lite");
assert.ok(/ALLOWED_CLIENT_ORDER_ANDROID", \[[^\]]*"tak_lite_android"\]/.test(settingsSrc), "Android default order has TAK Lite");

// --- Setup My Device renders the cards only when visible ---
function renderSetup(locals) {
  const file = path.join(VIEWS, "setup-my-device.ejs");
  const all = { settings: {}, customClients: [], sshConfigured: false, atakApk: null, ...locals };
  for (let i = 0; i < 200; i++) {
    try {
      return ejs.render(fs.readFileSync(file, "utf8"), all, { filename: file, root: VIEWS, views: [VIEWS] });
    } catch (err) {
      const m = /(\w+) is not defined/.exec(String(err && err.message));
      if (!m || m[1] in all) throw err;
      all[m[1]] = undefined;
    }
  }
  throw new Error("too many missing locals");
}

const on = renderSetup({ clientVisibility: ["tak_lite_ios", "tak_lite_android"] });
assert.ok(on.includes(`href="${IOS_HREF}"`), "iOS card links to the App Store");
assert.ok(on.includes(`href="${ANDROID_HREF}"`), "Android card links to Google Play");
assert.ok(on.includes("iOS - TAK Lite") && on.includes("Android - TAK Lite"), "both download tiles render");
assert.ok(on.includes("Use TAK Lite on iOS devices."), "iOS tile names TAK Lite when it is the only iOS client");
assert.ok(on.includes("Use TAK Lite on Android devices."), "Android tile names TAK Lite when it is the only Android client");
assert.ok(!on.includes("No supported TAK clients"), "TAK Lite alone still shows the platforms");

const mixed = renderSetup({ clientVisibility: ["atak", "tak_beacon", "tak_lite_android"] });
assert.ok(mixed.includes("Use ATAK, TAK Beacon or TAK Lite on Android devices."));

const off = renderSetup({ clientVisibility: ["tak_aware", "atak"] });
assert.ok(!off.includes(IOS_HREF) && !off.includes(ANDROID_HREF), "hidden when Off");
assert.ok(off.includes("Use ATAK on Android devices."), "existing Android wording unchanged");

const rec = renderSetup({
  clientVisibility: ["tak_lite_android"],
  settings: { ALLOWED_CLIENT_RECOMMENDED_ANDROID: "tak_lite_android" },
});
assert.ok(/Android - TAK Lite <span class="tileBadge">Recommended<\/span>/.test(rec), "Recommended star applies");

console.log("takLiteClient tests passed");
