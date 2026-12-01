const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Run the real settings.service.js from a temp tree so data/settings.json is isolated.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-damaged-"));
fs.mkdirSync(path.join(root, "services"));
fs.mkdirSync(path.join(root, "data"));
fs.copyFileSync(
  path.join(__dirname, "../services/settings.service.js"),
  path.join(root, "services/settings.service.js")
);
fs.copyFileSync(
  path.join(__dirname, "../settings.example.json"),
  path.join(root, "settings.example.json")
);

const file = path.join(root, "data/settings.json");
const damaged = '{"MUTUAL_AID_ENCRYPTION_KEY":"abc123","FOO":"unterminated';
fs.writeFileSync(file, damaged);

const origErr = console.error;
const origWarn = console.warn;
console.error = () => {};
console.warn = () => {};
const settings = require(path.join(root, "services/settings.service.js"));
const loaded = settings.getSettings();
console.error = origErr;
console.warn = origWarn;

assert.equal(fs.readFileSync(file, "utf8"), damaged, "damaged settings.json must not be rewritten");
assert.ok(loaded && typeof loaded === "object", "defaults still served in memory");
assert.ok(!fs.readdirSync(path.join(root, "data")).some((f) => f.endsWith(".tmp")));

console.log("settingsDamagedFile ok");
fs.rmSync(root, { recursive: true, force: true });
