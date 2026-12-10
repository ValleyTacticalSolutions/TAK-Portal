"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const helperSrc = fs.readFileSync(path.join(__dirname, "..", "host-helpers", "marketplace-helper"), "utf8");
assert.match(helperSrc, /^CLOUDTAK_API_FILE=\/etc\/infratak\/cloudtak-api\.json$/m);
assert.match(helperSrc, /^CLOUDTAK_API_OWNER_UID=0$/m);
assert.match(helperSrc, /^CLOUDTAK_API_CHAIN_TOP=\/$/m);
assert.match(helperSrc, /cloudtak-api\) cmd_cloudtak_api/);
assert.match(helperSrc, /^HELPER_VERSION=11$/m);

// cmd_cloudtak_api uses GNU `stat -c` and /proc/$$/fd, which exist only on Linux
// (its only real host). macOS (BSD stat, no /proc) and Windows can't run it.
if (process.platform !== "linux" || typeof process.getuid !== "function") {
  console.log("marketplaceHelper.cloudtakApi runtime tests skipped (needs Linux)");
  process.exit(0);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctapi-"));
const dir = path.join(root, "infratak");
fs.mkdirSync(dir, { mode: 0o755 });
fs.chmodSync(root, 0o755);
fs.chmodSync(dir, 0o755);
const file = path.join(dir, "cloudtak-api.json");
const body = '{"url":"https://ct.example","token":"SECRET-TOKEN","version":"1"}\n';

// Test copy: same code, with the fixed path/owner/chain top pointed at the temp tree and this user.
function makeHelper(uid) {
  const out = helperSrc
    .replace(/^CLOUDTAK_API_FILE=.*$/m, `CLOUDTAK_API_FILE=${file}`)
    .replace(/^CLOUDTAK_API_OWNER_UID=.*$/m, `CLOUDTAK_API_OWNER_UID=${uid}`)
    .replace(/^CLOUDTAK_API_CHAIN_TOP=.*$/m, `CLOUDTAK_API_CHAIN_TOP=${root}`);
  const p = path.join(root, `helper-${uid}.sh`);
  fs.writeFileSync(p, out, { mode: 0o755 });
  return p;
}
const helper = makeHelper(process.getuid());
const wrongOwner = makeHelper(process.getuid() + 1);
const run = (h, args = []) => spawnSync("bash", [h, "cloudtak-api", ...args], { encoding: "utf8" });

function reset() {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, body, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  fs.chmodSync(dir, 0o755);
}

function refused(r, re, name) {
  assert.notStrictEqual(r.status, 0, name);
  assert.strictEqual(r.stdout, "", name + ": prints nothing on stdout");
  assert.ok(!/SECRET-TOKEN/.test(r.stderr), name + ": never leaks the token");
  assert.strictEqual(r.stderr.trim().split("\n").length, 1, name + ": one stderr line");
  assert.match(r.stderr, re, name);
}

reset();
let r = run(helper);
assert.strictEqual(r.status, 0, r.stderr);
assert.strictEqual(r.stdout, body);

r = run(helper, ["extra", "--args"]);
assert.strictEqual(r.status, 0, "extra args are ignored");
assert.strictEqual(r.stdout, body);

fs.chmodSync(file, 0o400);
assert.strictEqual(run(helper).status, 0, "0400 is tighter than 0600");

fs.chmodSync(file, 0o640);
refused(run(helper), /mode/, "group-readable");
fs.chmodSync(file, 0o604);
refused(run(helper), /mode/, "world-readable");

reset();
refused(run(wrongOwner), /not owned by root|directory chain/, "wrong owner");

fs.rmSync(file);
refused(run(helper), /not found/, "missing file");

// Symlink at the file path
fs.writeFileSync(path.join(root, "real.json"), body, { mode: 0o600 });
fs.symlinkSync(path.join(root, "real.json"), file);
refused(run(helper), /link/, "symlinked file");
fs.rmSync(file);

// Not a regular file
fs.mkdirSync(file);
refused(run(helper), /regular file/, "directory at path");
fs.rmdirSync(file);

// Writable directory in the chain
reset();
fs.chmodSync(dir, 0o775);
refused(run(helper), /directory chain/, "group-writable directory");
fs.chmodSync(dir, 0o755);

// Symlinked directory in the chain
fs.renameSync(dir, path.join(root, "infratak-real"));
fs.symlinkSync(path.join(root, "infratak-real"), dir);
refused(run(helper), /directory chain/, "symlinked directory");
fs.rmSync(dir);
fs.renameSync(path.join(root, "infratak-real"), dir);

fs.rmSync(root, { recursive: true, force: true });
console.log("marketplaceHelper.cloudtakApi tests passed");
