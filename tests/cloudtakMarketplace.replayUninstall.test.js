"use strict";

// Uninstalling Replay must leave CloudTAK buildable:
// - the drift healers must strip Replay's leftover hub/cots/local wiring once Replay's own files
//   are gone, never add it back because of those leftovers (TS2339/TS2353 on the next rebuild);
// - core files Replay's install.sh --remove could not reverse are restored from git;
// - an API-only plugin's old plugin-<id>.ts route left from an SSH install is found and removed.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const align = require("../services/cloudtakMarketplace.align");
const patch = require("../services/cloudtakMarketplace.patch");
const store = require("../services/cloudtakMarketplace.store");
const marketplace = require("../services/cloudtakMarketplace.service");

const HUB = `export type SubmitCotsRequest = {
    type: 'cots';
    cots: CoT[];
    // Tags every emitted feature's properties.replay - set explicitly (see
    // ConnectionPool.cots()) so a stale replay:true from an earlier playback
    // never survives on a CoT UID that's now genuinely live.
    replay?: boolean;
};

export interface HubClient {
    submit(req: SubmitCotsRequest): Promise<void>;
}
`;
const HUB_CLEAN = `export type SubmitCotsRequest = {
    type: 'cots';
    cots: CoT[];
};

export interface HubClient {
    submit(req: SubmitCotsRequest): Promise<void>;
}
`;
const COTS = `        body: Type.Object({
            ifPooled: Type.Optional(Type.Boolean()),
            replay: Type.Optional(Type.Boolean()),
        }),
    }, async (req, res) => {
        await hub.submit({
                ifPooled: req.body.ifPooled,
                replay: req.body.replay,
        });
`;
const COTS_CLEAN = `        body: Type.Object({
            ifPooled: Type.Optional(Type.Boolean()),
        }),
    }, async (req, res) => {
        await hub.submit({
                ifPooled: req.body.ifPooled,
        });
`;
const LOCAL = "            this.config.conns.cots(client.config, req.cots, { replay: req.replay === true }).catch((err) => {\n";
const LOCAL_CLEAN = "            this.config.conns.cots(client.config, req.cots).catch((err) => {\n";
const POOL = "    async cots(\n        conn: ConnectionConfig,\n        cots: CoT[],\n        opts: { replay?: boolean } = {},\n    ) {\n        if (opts.replay) return;\n";

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");

function leftoverTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "replay-uninstall-"));
  write(root, "api/common/hub/index.ts", HUB);
  write(root, "api/stateful/routes/cots.ts", COTS);
  write(root, "api/stateful/lib/hub/local.ts", LOCAL);
  // Pool still patched (its reverse may have worked or not): must not pull Replay back in.
  write(root, "api/stateful/lib/connection-pool.ts", POOL);
  return root;
}

// 1. Replay removed, wiring left behind: every healer copy strips it, and a second pass is a no-op.
for (const [label, mod] of [["align", align], ["patch", patch]]) {
  const root = leftoverTree();
  assert.strictEqual(mod.replayPluginPresent(root), false, `${label}: no Replay files means not installed`);
  const notes = mod.wireCotsReplayFlag(root);
  assert.ok(notes.length >= 3, `${label}: reports what it removed: ${notes.join("; ")}`);
  assert.strictEqual(read(root, "api/common/hub/index.ts"), HUB_CLEAN, `${label}: hub replay field and its comment removed`);
  assert.strictEqual(read(root, "api/stateful/routes/cots.ts"), COTS_CLEAN, `${label}: cots replay lines removed`);
  assert.strictEqual(read(root, "api/stateful/lib/hub/local.ts"), LOCAL_CLEAN, `${label}: local replay argument removed`);
  assert.deepStrictEqual(mod.wireCotsReplayFlag(root), [], `${label}: second pass adds nothing back`);
  assert.strictEqual(read(root, "api/common/hub/index.ts"), HUB_CLEAN);
}

// 2. Replay still installed: the healers keep wiring it (unchanged behavior).
for (const [label, mod] of [["align", align], ["patch", patch]]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "replay-installed-"));
  write(root, "api/stateful/lib/replay-recorder.ts", "export {};\n");
  write(root, "api/common/hub/index.ts", HUB_CLEAN);
  write(root, "api/stateful/routes/cots.ts", COTS_CLEAN);
  write(root, "api/stateful/lib/hub/local.ts", LOCAL_CLEAN);
  write(root, "api/stateful/lib/connection-pool.ts", POOL);
  mod.wireCotsReplayFlag(root);
  assert.match(read(root, "api/common/hub/index.ts"), /replay\?: boolean;\n\};/, `${label}: hub field added while installed`);
  assert.match(read(root, "api/stateful/routes/cots.ts"), /replay: Type\.Optional/, `${label}: cots body field added`);
  assert.match(read(root, "api/stateful/routes/cots.ts"), /replay: req\.body\.replay/, `${label}: cots submit field added`);
  assert.strictEqual(read(root, "api/stateful/lib/hub/local.ts"), LOCAL, `${label}: local wired`);
}

// 2b. Replay v2 (web folder only, no recorder file): not "present", cots.ts is left unchanged (#257).
for (const [label, mod] of [["align", align], ["patch", patch]]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "replay-v2-"));
  write(root, "app/plugins/replay/index.ts", "export {};\n");
  write(root, "api/web/plugins/replay/index.ts", "export {};\n");
  write(root, "api/common/hub/index.ts", HUB_CLEAN);
  write(root, "api/stateful/routes/cots.ts", COTS_CLEAN);
  write(root, "api/stateful/lib/hub/local.ts", LOCAL_CLEAN);
  write(root, "api/stateful/lib/connection-pool.ts", POOL);
  assert.strictEqual(mod.replayPluginPresent(root), false, `${label}: v2 folder is not Replay v1`);
  mod.wireCotsReplayFlag(root);
  assert.strictEqual(read(root, "api/stateful/routes/cots.ts"), COTS_CLEAN, `${label}: v2 leaves cots.ts unchanged`);
  assert.strictEqual(read(root, "api/common/hub/index.ts"), HUB_CLEAN, `${label}: v2 leaves hub unchanged`);
}

// 3. The rebuild runner uses the same healers (no hand-kept copy that can drift).
{
  const runner = marketplace.hubReplayRepairRunnerBash();
  assert.doesNotMatch(runner, /cotsUses/, "old leftover-cots heuristic is gone from the runner");
  const js = runner.slice(
    runner.indexOf("<<'CTAK_REPAIR_HUB_JS'") + "<<'CTAK_REPAIR_HUB_JS'".length,
    runner.indexOf("\nCTAK_REPAIR_HUB_JS")
  ).replace(/^.*\n/, "");
  const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-runner-"));
  const script = path.join(scriptDir, "repair.cjs");
  fs.writeFileSync(script, js);
  const root = leftoverTree();
  const res = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /Repaired api\/common\/hub\/index\.ts \(removed replay field/);
  assert.strictEqual(read(root, "api/common/hub/index.ts"), HUB_CLEAN);
  assert.strictEqual(read(root, "api/stateful/routes/cots.ts"), COTS_CLEAN);
  assert.strictEqual(read(root, "api/stateful/lib/hub/local.ts"), LOCAL_CLEAN);
}

// 4. Uninstall restores core files the plugin's install.sh --remove could not reverse.
{
  const script = marketplace.uninstallRemoteScript("/home/user/CloudTAK", "replay", [], "replay");
  assert.match(script, /\| tee "\$REMOVE_LOG"/, "install.sh --remove output is captured");
  assert.match(script, /restore_unreversed_core_files "\$REMOVE_LOG"/);
  const fn = script.match(/restore_unreversed_core_files\(\) \{[\s\S]*?\n\}\n/);
  assert.ok(fn, "restore function present");
  assert.match(fn[0], /\[ ! -O "\$CT\/\.git" \]/, "git only runs as the checkout owner");

  const git = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (git(os.tmpdir(), "--version").status === 0) {
    const ct = fs.mkdtempSync(path.join(os.tmpdir(), "replay-restore-"));
    write(ct, "api/stateful/routes/cots.ts", COTS_CLEAN);
    write(ct, "api/common/hub/index.ts", HUB_CLEAN);
    assert.strictEqual(git(ct, "init", "-q").status, 0);
    git(ct, "add", ".");
    const commit = git(ct, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    assert.strictEqual(commit.status, 0, commit.stderr);
    write(ct, "api/stateful/routes/cots.ts", COTS);
    write(ct, "api/common/hub/index.ts", HUB);
    const log = path.join(ct, "remove.log");
    fs.writeFileSync(
      log,
      "Reversed patch: api/common/hub/index.ts\n" +
        "WARNING: could not cleanly reverse api/stateful/routes/cots.ts (it has probably\n" +
        "WARNING: could not cleanly reverse ../../etc/passwd (it has probably\n"
    );
    const toBash = (p) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const res = spawnSync("bash", ["-c", `${fn[0]}\nCT="$1"; restore_unreversed_core_files "$2"`, "x", toBash(ct), toBash(log)], {
      encoding: "utf8",
    });
    assert.strictEqual(res.status, 0, res.stderr);
    if (/WARNING: api\/stateful\/routes\/cots\.ts still has/.test(res.stderr)) {
      // Windows Git Bash may not report the checkout as owned by us; the warning path is the safe one.
      console.log("restore skipped: checkout ownership not reported by this shell");
    } else {
      assert.match(res.stdout, /Restored CloudTAK core file api\/stateful\/routes\/cots\.ts/);
      assert.strictEqual(read(ct, "api/stateful/routes/cots.ts"), COTS_CLEAN, "unreversed file restored from git");
    }
    assert.strictEqual(read(ct, "api/common/hub/index.ts"), HUB, "files the plugin reversed itself are left alone");
    assert.doesNotMatch(res.stdout + res.stderr, /passwd/, "paths outside the checkout are ignored");
  }
}

// 5. API-only plugin with an old plugin-<id>.ts route on the host: migration and card pick it up.
{
  const livewx = {
    id: "livewx",
    name: "LiveWX Radar",
    repo: "https://github.com/example/livewx.git",
    web: { dest: "livewx-radar" },
    bundle: { name: "livewx", asset: "livewx-{version}.tar.gz" },
  };
  const orig = store.readScanCache;
  try {
    store.readScanCache = () => ({ plugins: [], routeFiles: ["cots.ts", "plugin-livewx.ts", "plugin-other.ts"] });
    assert.deepStrictEqual(marketplace.staleHostRoutes(livewx), ["plugin-livewx.ts"]);
    assert.strictEqual(marketplace.scanShowsPlugin(livewx), true, "stale route triggers the SSH cleanup");
    assert.deepStrictEqual(
      marketplace.staleHostRoutes({ ...livewx, routes: { source: "server" } }),
      [],
      "hybrid plugins own their routes"
    );
    store.readScanCache = () => ({ plugins: [], routeFiles: ["cots.ts"] });
    assert.strictEqual(marketplace.scanShowsPlugin(livewx), false);
  } finally {
    store.readScanCache = orig;
  }
  assert.match(
    marketplace.uninstallRemoteScript("/home/user/CloudTAK", "livewx-radar", [], "livewx"),
    /remove_plugin_tree "\$CT\/api\/stateless\/routes\/plugin-livewx\.ts"/,
    "the cleanup removes the route file"
  );
}

// 6. Quick Point Dropper 2.0.0 copied server/plugin-qpd.ts, a name that matches neither its id nor
// its dest. With no install record, Remove left it, and CloudTAK 14.21.1+ then refused to start
// the API (route with no security). The catalog names it, so Remove and Update both find it (#357).
{
  const catalog = marketplace.normalizeCatalog(
    JSON.parse(fs.readFileSync(path.join(__dirname, "..", "catalog", "cloudtak-plugins.json"), "utf8"))
  );
  const qpd = catalog.plugins.find((p) => p.id === "quick-point-dropper");
  assert.ok(qpd, "Quick Point Dropper is in the catalog");
  assert.deepStrictEqual(qpd.oldRouteFiles, ["plugin-qpd.ts"]);
  assert.deepStrictEqual(
    marketplace.normalizeCatalog({ plugins: [{ ...qpd, oldRouteFiles: ["../x.ts", "a b.ts", "ok.ts", "ok.ts", "nope.js"] }] }).plugins[0].oldRouteFiles,
    ["ok.ts"],
    "only safe .ts names"
  );
  const orig = store.readScanCache;
  try {
    store.readScanCache = () => ({ plugins: [], routeFiles: ["cots.ts", "plugin-qpd.ts"] });
    assert.deepStrictEqual(marketplace.staleHostRoutes(qpd), ["plugin-qpd.ts"]);
    assert.strictEqual(marketplace.scanShowsPlugin(qpd), true, "Update offers the cleanup");
    // Remove with no row, and with an "api" row left by a later API publish: both go over SSH.
    assert.strictEqual(marketplace.apiUninstallSkipsHost(qpd, null), false, "no record: SSH uninstall runs");
    assert.strictEqual(marketplace.apiUninstallSkipsHost(qpd, { installMethod: "api", installedAt: "x" }), false, "api row + stale route: SSH uninstall runs");
    store.readScanCache = () => ({ plugins: [], routeFiles: ["cots.ts"] });
    assert.strictEqual(marketplace.apiUninstallSkipsHost(qpd, null), true, "nothing on the host: API only");
    assert.strictEqual(marketplace.apiUninstallSkipsHost(qpd, { installMethod: "api", installedAt: "x" }), true);
  } finally {
    store.readScanCache = orig;
  }
  const files = marketplace.uninstallRouteFiles(qpd, "quick-point-dropper", "quick-point-dropper", []);
  assert.ok(files.includes("plugin-qpd.ts"), "Remove deletes the old route with no record");
  assert.match(
    marketplace.uninstallRemoteScript("/home/user/CloudTAK", "quick-point-dropper", files, "quick-point-dropper"),
    /remove_plugin_tree "\$CT\/api\/stateless\/routes\/plugin-qpd\.ts"/
  );
  const src = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  assert.match(src, /if \(apiUninstallSkipsHost\(plugin, before, opts\)\) \{/, "performUninstall uses the check");
  assert.match(src, /const routeGuess = uninstallRouteFiles\(plugin, runtimeId, dest,/, "performUninstall uses the catalog names");
  assert.match(src, /for \(const f of normalizeOldRouteFiles\(plugin\.oldRouteFiles\)\) addRoute\(f\);/, "leftovers plan too");
}

console.log("cloudtakMarketplace.replayUninstall tests passed");
