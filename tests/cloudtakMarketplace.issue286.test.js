"use strict";

// Issue 286: an SSH install/update writes the new sha to installed.json before the batch's one
// CloudTAK rebuild. A restart (or failed rebuild) during that rebuild left the new sha recorded,
// so the card showed the new version with no Update while CloudTAK still ran the old code.
// The row is now "rebuild pending" until the rebuild succeeds, and a pending row offers Update.
const assert = require("assert");
const axios = require("axios");
const ssh = require("../services/cloudtakMarketplace.ssh");
const store = require("../services/cloudtakMarketplace.store");
const cloudtakApi = require("../services/cloudtakApi.service");
const m = require("../services/cloudtakMarketplace.service");

const OLD = "7173dbbe00000000000000000000000000000000";
const NEW = "785737c000000000000000000000000000000000";

(async () => {
  const origs = {
    resolved: ssh.resolvedCheckoutPath,
    runCommand: ssh.runCommand,
    runBashScript: ssh.runBashScript,
    readInstalled: store.readInstalled,
    writeInstalled: store.writeInstalled,
    readJobs: store.readJobs,
    withJobs: store.withJobs,
    readScanCache: store.readScanCache,
    writeScanCache: store.writeScanCache,
    apiConfigured: cloudtakApi.isConfigured,
    get: axios.get,
  };
  let installed;
  let jobs;
  let rebuild; // "fail" | "ok"
  let duringRebuild = null;
  try {
    ssh.resolvedCheckoutPath = () => "/opt/CloudTAK";
    ssh.runCommand = async () => ({ ok: true, stdout: "CHECKOUT_OK\n" });
    ssh.runBashScript = async (script) => {
      const s = String(script);
      if (/docker compose[^\n]*build/.test(s) && /no-cache/.test(s) && !/INSTALL_SHA/.test(s)) {
        // The state a restart would leave behind is what is on disk right now.
        duringRebuild = JSON.parse(JSON.stringify(installed.plugins.helloworld || null));
        return rebuild === "ok"
          ? { ok: true, stdout: "", stderr: "" }
          : { ok: false, stdout: "", stderr: "", message: "Interrupted by restart." };
      }
      if (/INSTALL_SHA/.test(s)) {
        return { ok: true, stdout: `Skipped rebuild (--no-build)\nPlugin installed\nINSTALL_SHA ${NEW}\n`, stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    };
    store.readInstalled = () => JSON.parse(JSON.stringify(installed));
    store.writeInstalled = (d) => {
      installed = JSON.parse(JSON.stringify(d));
    };
    store.readJobs = () => ({ jobs: JSON.parse(JSON.stringify(jobs)) });
    store.withJobs = (fn) => {
      jobs = fn(JSON.parse(JSON.stringify(jobs))) || jobs;
      return { jobs };
    };
    store.readScanCache = () => null;
    store.writeScanCache = () => {};
    cloudtakApi.isConfigured = () => false;
    axios.get = async () => {
      throw new Error("offline");
    };

    const runUpdate = async (mode) => {
      rebuild = mode;
      duringRebuild = null;
      installed = {
        plugins: { helloworld: { sha: OLD, dest: "helloworld", installedAt: "2026-01-01T00:00:00.000Z" } },
      };
      jobs = [{ id: "j1", kind: "update", pluginId: "helloworld", status: "queued" }];
      await m.runChangeBatch(JSON.parse(JSON.stringify(jobs)));
    };

    // Rebuild cut off: the row must still say the rebuild never happened.
    await runUpdate("fail");
    assert.ok(duringRebuild, "rebuild ran");
    assert.strictEqual(duringRebuild.sha, NEW);
    assert.strictEqual(duringRebuild.rebuildPending, true, "row is rebuild pending while CloudTAK rebuilds");
    assert.strictEqual(duringRebuild.prevSha, OLD, "previous sha kept");
    assert.strictEqual(installed.plugins.helloworld.rebuildPending, true, "failed rebuild keeps the marker");
    assert.strictEqual(jobs[0].status, "failed");

    // A pending row offers Update even though its sha matches the repo's latest commit.
    axios.get = async (url) => {
      if (/api\.github\.com\/repos\/[^/]+\/[^/]+\/commits\//.test(url)) return { data: { sha: NEW } };
      throw new Error("offline");
    };
    const catalog = m.loadCatalog().plugins.find((p) => p.id === "helloworld");
    assert.ok(catalog, "helloworld is in the catalog");
    const row = () => ({ id: "helloworld", installed: true, installedVersion: "1.1.1", scan: { gitHead: NEW }, catalog });
    let [ui] = await m.enrichUpdateShas([row()], "14.6.0");
    assert.strictEqual(ui.updateAvailable, true, "Update shown after a cut-off rebuild");
    assert.strictEqual(ui.installedSha, OLD);
    assert.notStrictEqual(ui.versionLabel, "v1.1.1", "card does not claim the new version");

    // Rebuild finished: marker cleared, and the same commit shows no Update.
    axios.get = async () => {
      throw new Error("offline");
    };
    await runUpdate("ok");
    assert.strictEqual(duringRebuild.rebuildPending, true);
    assert.strictEqual(installed.plugins.helloworld.sha, NEW);
    assert.ok(!("rebuildPending" in installed.plugins.helloworld), "marker cleared after the rebuild");
    assert.ok(!("prevSha" in installed.plugins.helloworld));
    assert.strictEqual(jobs[0].status, "complete");
    axios.get = async (url) => {
      if (/api\.github\.com\/repos\/[^/]+\/[^/]+\/commits\//.test(url)) return { data: { sha: NEW } };
      throw new Error("offline");
    };
    [ui] = await m.enrichUpdateShas([row()], "14.6.0");
    assert.strictEqual(ui.updateAvailable, false, "no Update once the rebuild finished");
  } finally {
    ssh.resolvedCheckoutPath = origs.resolved;
    ssh.runCommand = origs.runCommand;
    ssh.runBashScript = origs.runBashScript;
    store.readInstalled = origs.readInstalled;
    store.writeInstalled = origs.writeInstalled;
    store.readJobs = origs.readJobs;
    store.withJobs = origs.withJobs;
    store.readScanCache = origs.readScanCache;
    store.writeScanCache = origs.writeScanCache;
    cloudtakApi.isConfigured = origs.apiConfigured;
    axios.get = origs.get;
  }
  console.log("cloudtakMarketplace.issue286 ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
