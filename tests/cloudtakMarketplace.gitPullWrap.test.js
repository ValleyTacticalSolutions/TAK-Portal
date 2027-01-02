"use strict";

/**
 * Proof tests (#273): a CloudTAK update must not stop at `git pull` after a Marketplace
 * plugin installer changed tracked CloudTAK files (Cam Depot: get_schema.json,
 * .dockerignore, FloatingVideo.vue).
 * - the install records the files the installer changed;
 * - wrap-git-pull.sh restores them, pulls, re-runs the installer, and stops (changing
 *   nothing) on edits the Marketplace didn't make;
 * - uninstall puts back files only that plugin changed;
 * - TAK Portal itself never updates CloudTAK: no button, job kind or service function.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const marketplace = require("../services/cloudtakMarketplace.service");

function resolveBash() {
  const candidates = ["bash", "C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"];
  for (const bin of candidates) {
    const probe = spawnSync(bin, ["-c", "echo ok"], { encoding: "utf8" });
    if (probe.status === 0 && /ok/.test(probe.stdout || "")) return bin;
  }
  throw new Error("bash is required for cloudtakMarketplace.gitPullWrap tests");
}
const bash = resolveBash();

function toBashPath(p) {
  if (process.platform !== "win32") return p;
  return p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, "/");
}

function writeFile(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};

function runBash(args, opts = {}) {
  return spawnSync(bash, args, { encoding: "utf8", env: { ...process.env, ...GIT_ENV }, cwd: opts.cwd });
}

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, "-c", "safe.directory=*", ...args], { encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return String(r.stdout || "").trim();
}

const VUE = "<template>\n  <div class=\"floating-video\"></div>\n</template>\n";
const SCHEMA = "{\n  \"routes\": [\n    \"/api/core\"\n  ]\n}\n";

// A Cam Depot-style installer: idempotent edits to three tracked CloudTAK files.
// It also names docker-compose.yml, which must never be credited to it by name alone.
const INSTALL_SH = `#!/usr/bin/env bash
# Usage: install.sh [--no-build] /path/to/CloudTAK   (never touches docker-compose.yml)
set -e
for a in "$@"; do CT="$a"; done
grep -qxF '!app/plugins/cam-depot' "$CT/.dockerignore" || printf '%s\\n' '!app/plugins/cam-depot' >> "$CT/.dockerignore"
f="$CT/api/test/fixtures/get_schema.json"
if ! grep -q cam-depot "$f"; then
  awk '{ print } /"routes": \\[/ { print "    \\"/api/cam-depot\\"," }' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
fi
v="$CT/app/src/components/CloudTAK/util/FloatingVideo.vue"
grep -q cam-depot-stills "$v" || printf '%s\\n' '<!-- cam-depot-stills -->' >> "$v"
mkdir -p "$CT/app/plugins/cam-depot"
echo "export default {}" > "$CT/app/plugins/cam-depot/index.ts"
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-wrap-pull-"));
const up = path.join(root, "up");
const ct = path.join(root, "ct");
const plugin = path.join(root, "plugin");
const B = (p) => toBashPath(p);
const read = (rel) => fs.readFileSync(path.join(ct, rel), "utf8");

try {
  // Upstream CloudTAK and the operator's clone of it.
  writeFile(path.join(up, "docker-compose.yml"), "services: {}\n");
  writeFile(path.join(up, "tasks/pmtiles/Dockerfile.compose"), "FROM node:22\nRUN echo pmtiles\n");
  writeFile(path.join(up, "README.md"), "CloudTAK\n");
  writeFile(path.join(up, ".dockerignore"), "node_modules\n");
  writeFile(path.join(up, "app/package.json"), "{\"name\":\"app\",\"version\":\"14.7.0\"}\n");
  writeFile(path.join(up, "app/tsconfig.json"), "{\"compilerOptions\":{}}\n");
  writeFile(path.join(up, "api/package.json"), "{\"name\":\"api\",\"version\":\"14.7.0\"}\n");
  writeFile(path.join(up, "api/test/fixtures/get_schema.json"), SCHEMA);
  writeFile(path.join(up, "app/src/components/CloudTAK/util/FloatingVideo.vue"), VUE);
  writeFile(path.join(up, ".gitignore"), "app/plugins/\ncloudtak-marketplace-plugins/\n");
  git(up, "init", "-q", "-b", "main");
  git(up, "add", "-A");
  git(up, "commit", "-qm", "14.7.0");
  const clone = spawnSync("git", ["clone", "-q", up, ct], { encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  assert.strictEqual(clone.status, 0, clone.stderr);

  writeFile(path.join(plugin, "install.sh"), INSTALL_SH);

  // --- Install: run the installer the way the Marketplace does, then record what it changed.
  const recordSh = path.join(root, "record.sh");
  writeFile(
    recordSh,
    `set -euo pipefail
${marketplace.marketplacePluginRecordBash()}
CT="$1"; REPO="$2"; MODE="\${3:-install}"
BEFORE=$(mktemp)
marketplace_dirty_snapshot "$CT" > "$BEFORE"
if [ "$MODE" = install ]; then ( cd "$REPO" && bash ./install.sh --no-build "$CT" ); fi
if [ "$MODE" = forget ]; then marketplace_forget_plugin_touches "$CT" cam-depot; exit 0; fi
marketplace_record_plugin_touches "$CT" cam-depot "$REPO" install.sh " --no-build" "$BEFORE"
rm -f "$BEFORE"
`
  );
  let r = runBash([B(recordSh), B(ct), B(plugin)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Recorded 3 CloudTAK file\(s\) cam-depot changed/);
  const recDir = path.join(ct, "cloudtak-marketplace-plugins", "_host", "plugins");
  const touched = () => fs.readFileSync(path.join(recDir, "cam-depot.touched"), "utf8").trim().split("\n").sort();
  assert.deepStrictEqual(touched(), [
    ".dockerignore",
    "api/test/fixtures/get_schema.json",
    "app/src/components/CloudTAK/util/FloatingVideo.vue",
  ]);
  const installer = fs.readFileSync(path.join(recDir, "cam-depot.installer"), "utf8").split("\n");
  assert.strictEqual(installer[0], B(plugin));
  assert.strictEqual(installer[1], "install.sh");
  assert.strictEqual(installer[2].trim(), "--no-build");

  // The align step changes tsconfig (already on the fixed restore list).
  writeFile(path.join(ct, "app/tsconfig.json"), "{\"compilerOptions\":{\"skipLibCheck\":true}}\n");

  // --- Upstream moves on and changes two of the same files (CloudTAK 14.14).
  writeFile(path.join(up, "api/test/fixtures/get_schema.json"), SCHEMA.replace("\"/api/core\"", "\"/api/core\",\n    \"/api/new-core\""));
  writeFile(path.join(up, "app/tsconfig.json"), "{\"compilerOptions\":{\"strict\":true}}\n");
  writeFile(path.join(up, "app/src/components/CloudTAK/util/FloatingVideo.vue"), "<!-- 14.14 -->\n" + VUE);
  git(up, "commit", "-qam", "14.14.0");
  const upHead = git(up, "rev-parse", "HEAD");

  // A plain git pull (what ./cloudtak.sh update runs) stops on the plugin's edits.
  const plain = spawnSync("git", ["-C", ct, "pull", "-q"], { encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  assert.notStrictEqual(plain.status, 0, "plain git pull should refuse to overwrite local changes");

  // --- The wrapper: restore, pull, re-run the installer.
  const hostDir = path.join(ct, "cloudtak-marketplace-plugins", "_host");
  const wrap = path.join(hostDir, "wrap-git-pull.sh");
  writeFile(wrap, marketplace.marketplaceWrapGitPullScript() + "\n");

  // Edits the Marketplace didn't make: stop before changing anything.
  writeFile(path.join(ct, "README.md"), "CloudTAK (my notes)\n");
  const headBefore = git(ct, "rev-parse", "HEAD");
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stderr, /local changes the Marketplace didn't make/);
  assert.match(r.stderr, /^ {2}README\.md$/m);
  assert.doesNotMatch(r.stderr, /get_schema\.json/, "recorded plugin files are not foreign");
  assert.strictEqual(read("README.md"), "CloudTAK (my notes)\n", "admin edit kept");
  assert.match(read("api/test/fixtures/get_schema.json"), /cam-depot/, "nothing restored on refusal");
  assert.strictEqual(git(ct, "rev-parse", "HEAD"), headBefore, "nothing pulled on refusal");
  git(ct, "checkout", "--", "README.md");

  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.strictEqual(git(ct, "rev-parse", "HEAD"), upHead, "pulled to upstream");
  assert.match(r.stdout, new RegExp(`^MARKETPLACE_PULL_HEAD ${headBefore} ${upHead}$`, "m"));
  assert.match(r.stdout, /Re-applying cam-depot's CloudTAK changes: bash install\.sh --no-build/);
  const schema = read("api/test/fixtures/get_schema.json");
  assert.match(schema, /\/api\/new-core/, "upstream schema change kept");
  assert.match(schema, /\/api\/cam-depot/, "plugin schema change re-applied");
  assert.match(read(".dockerignore"), /^!app\/plugins\/cam-depot$/m, ".dockerignore re-applied");
  const vue = read("app/src/components/CloudTAK/util/FloatingVideo.vue");
  assert.match(vue, /14\.14/, "upstream vue change kept");
  assert.match(vue, /cam-depot-stills/, "plugin vue patch re-applied");
  assert.strictEqual(read("app/tsconfig.json"), "{\"compilerOptions\":{\"strict\":true}}\n", "align file restored before pull");

  // Nothing new upstream: still succeeds and reports no change.
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`^MARKETPLACE_PULL_HEAD ${upHead} ${upHead}$`, "m"));

  // An installer that no longer applies: pulled, but the wrapper fails so no rebuild follows.
  const goodInstall = INSTALL_SH;
  writeFile(path.join(plugin, "install.sh"), "#!/usr/bin/env bash\necho 'error: patch does not apply' >&2\nexit 1\n");
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr, /cam-depot could not re-apply its changes/);
  assert.match(r.stderr, /need attention before a rebuild: cam-depot/);
  writeFile(path.join(plugin, "install.sh"), goodInstall);
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);

  // --- An outside installer (infra-TAK) edits CloudTAK files the Marketplace didn't (#357).
  const extDir = path.join(hostDir, "external");
  const compose = () => read("docker-compose.yml");
  const pmtiles = () => read("tasks/pmtiles/Dockerfile.compose");
  writeFile(path.join(ct, "docker-compose.yml"), "services: {}\n# infratak\n");
  writeFile(path.join(ct, "tasks/pmtiles/Dockerfile.compose"), "FROM node:22\nRUN echo pmtiles-infratak\n");
  // Without a record: stops, changes nothing, and says where an outside installer records them.
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stderr, /^ {2}docker-compose\.yml$/m);
  assert.match(r.stderr, /external\/<name>\.touched/);
  // With a record (no trailing newline): kept, pulled over, and put back.
  writeFile(path.join(extDir, "infra-tak.touched"), "docker-compose.yml\ntasks/pmtiles/Dockerfile.compose");
  writeFile(path.join(up, "docker-compose.yml"), "# 14.15\nservices: {}\n");
  git(up, "commit", "-qam", "14.15.0");
  const up15 = git(up, "rev-parse", "HEAD");
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.strictEqual(git(ct, "rev-parse", "HEAD"), up15, "pulled");
  assert.match(r.stdout, /Keeping infra-tak's changes to 2 CloudTAK file\(s\)/);
  assert.match(r.stdout, /Re-applied infra-tak's CloudTAK changes/);
  assert.strictEqual(compose(), "# 14.15\nservices: {}\n# infratak\n", "upstream and infra-TAK edits both kept");
  assert.match(pmtiles(), /pmtiles-infratak/);
  assert.match(read(".dockerignore"), /cam-depot/, "plugin installers still re-run");
  assert.match(fs.readFileSync(path.join(extDir, "infra-tak.patch"), "utf8"), /pmtiles-infratak/, "a copy of the edits is saved");
  assert.strictEqual(git(ct, "diff", "--cached", "--name-only"), "", "nothing left staged");
  // Upstream changes the same line: pulled, files left at the new CloudTAK, no conflict
  // markers, and the wrapper fails so no rebuild follows.
  writeFile(path.join(up, "tasks/pmtiles/Dockerfile.compose"), "FROM node:22\nRUN echo pmtiles-v2\n");
  git(up, "commit", "-qam", "14.16.0");
  r = runBash([B(wrap), B(ct)]);
  assert.strictEqual(r.status, 1, r.stderr + r.stdout);
  assert.strictEqual(git(ct, "rev-parse", "HEAD"), git(up, "rev-parse", "HEAD"));
  assert.match(r.stderr, /infra-tak's changes to these CloudTAK files don't apply to this CloudTAK version: tasks\/pmtiles\/Dockerfile\.compose\./);
  assert.strictEqual(compose(), "# 14.15\nservices: {}\n# infratak\n", "the file that still merges keeps infra-TAK's edit");
  assert.match(r.stderr, /need attention before a rebuild: infra-tak/);
  assert.strictEqual(pmtiles(), "FROM node:22\nRUN echo pmtiles-v2\n");
  assert.strictEqual(git(ct, "status", "--porcelain", "--", "tasks"), "", "no conflicts left behind");
  assert.strictEqual(git(ct, "diff", "--cached", "--name-only"), "", "nothing left staged");
  git(ct, "checkout", "--", "docker-compose.yml");
  assert.match(fs.readFileSync(path.join(extDir, "infra-tak.patch"), "utf8"), /pmtiles-infratak/, "saved copy kept");
  fs.rmSync(extDir, { recursive: true, force: true });

  // --- Uninstall: files only cam-depot changed go back; a file another plugin also
  // recorded is left for that plugin; the record is removed.
  writeFile(path.join(recDir, "other.touched"), ".dockerignore\n");
  r = runBash([B(recordSh), B(ct), B(plugin), "forget"]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.doesNotMatch(read("api/test/fixtures/get_schema.json"), /cam-depot/);
  assert.doesNotMatch(read("app/src/components/CloudTAK/util/FloatingVideo.vue"), /cam-depot-stills/);
  assert.match(read(".dockerignore"), /cam-depot/, "shared file left for the other plugin");
  assert.ok(!fs.existsSync(path.join(recDir, "cam-depot.touched")));
  assert.ok(!fs.existsSync(path.join(recDir, "cam-depot.installer")));
  fs.unlinkSync(path.join(recDir, "other.touched"));
  git(ct, "checkout", "--", ".dockerignore");

  // --- Reinstall over an install made before records existed: the files are already
  // changed, so they are credited because the plugin's installer names them. The admin's
  // own docker-compose.yml edit is never credited, even though install.sh names it.
  r = runBash(["-c", `cd ${JSON.stringify(B(plugin))} && bash ./install.sh ${JSON.stringify(B(ct))}`]);
  assert.strictEqual(r.status, 0, r.stderr);
  writeFile(path.join(ct, "docker-compose.yml"), "services: {} # local\n");
  r = runBash([B(recordSh), B(ct), B(plugin)]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.deepStrictEqual(touched(), [
    ".dockerignore",
    "api/test/fixtures/get_schema.json",
    "app/src/components/CloudTAK/util/FloatingVideo.vue",
  ]);
  // A file an outside installer also recorded is left alone on uninstall.
  writeFile(path.join(hostDir, "external", "infra-tak.touched"), "api/test/fixtures/get_schema.json\n");
  r = runBash([B(recordSh), B(ct), B(plugin), "forget"]);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.match(read("api/test/fixtures/get_schema.json"), /cam-depot/, "shared with infra-TAK: kept");
  assert.doesNotMatch(read("app/src/components/CloudTAK/util/FloatingVideo.vue"), /cam-depot-stills/);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

// --- Wiring: install records, uninstall forgets, every align prints the update path.
const camDepot = {
  id: "cam-depot",
  name: "Cam Depot",
  repo: "https://github.com/dfndr13/cloudtak-plugin-cam-depot.git",
  ref: "main",
  web: { source: "plugin", dest: "cam-depot" },
  routes: { source: "server" },
};
const installScript = marketplace.installRemoteScript("/home/u/CloudTAK", camDepot);
const snapAt = installScript.indexOf('marketplace_dirty_snapshot "$CT" > "$TOUCH_BEFORE"');
const runAt = installScript.indexOf('Found install.sh; running');
const recordAt = installScript.indexOf('marketplace_record_plugin_touches "$CT" "$ID" "$REPO_DIR" "$TOUCH_SCRIPT"');
assert.ok(snapAt > 0 && runAt > snapAt && recordAt > runAt, "install snapshots, runs install.sh, then records");
assert.ok(
  recordAt > installScript.indexOf('restore_marketplace_package_lock "$CT"\nif [ -n "$TOUCH_SCRIPT" ]'),
  "record after the lock restore so package-lock.json is not credited to the plugin"
);
assert.match(installScript, /To update CloudTAK, run \$host_dir\/wrap-git-pull\.sh before \.\/cloudtak\.sh update/);

const uninstallScript = marketplace.uninstallRemoteScript("/home/u/CloudTAK", "cam-depot", [], "cam-depot");
assert.ok(
  uninstallScript.indexOf('marketplace_forget_plugin_touches "$CT" "$ID"') > 0 &&
    uninstallScript.indexOf('marketplace_forget_plugin_touches "$CT" "$ID"') < uninstallScript.indexOf("echo UNINSTALL_OK"),
  "uninstall forgets the plugin's record before UNINSTALL_OK"
);

// --- The portal has no way to update CloudTAK itself.
for (const rel of ["routes/cloudtakMarketplace.routes.js", "views/cloudtak-marketplace.ejs", "services/cloudtakMarketplace.service.js"]) {
  const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
  assert.doesNotMatch(src, /cloudtak-update|mpUpdateCloudtak|queueCloudtakUpdate|Update CloudTAK on the Marketplace page/, `${rel} must not update CloudTAK`);
}

console.log("cloudtakMarketplace.gitPullWrap tests passed");
