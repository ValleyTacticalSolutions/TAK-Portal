"use strict";
// #293: an Uninstall of a half-installed plugin stayed "Queued" with no error, and the
// plugin's copied files stayed because its clone cache was gone after an earlier rollback.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const store = require("../services/cloudtakMarketplace.store");
const marketplace = require("../services/cloudtakMarketplace.service");

const MIN = 60 * 1000;
const now = Date.parse("2026-12-18T22:20:00Z");
const ago = (ms) => new Date(now - ms).toISOString();

function withMemoryJobs(initial, fn) {
  const saved = { readJobs: store.readJobs, withJobs: store.withJobs, warn: console.warn };
  let jobs = JSON.parse(JSON.stringify(initial));
  const warnings = [];
  store.readJobs = () => ({ jobs: JSON.parse(JSON.stringify(jobs)) });
  store.withJobs = (mutator) => {
    jobs = mutator(JSON.parse(JSON.stringify(jobs))) || jobs;
    return { jobs };
  };
  console.warn = (line) => warnings.push(String(line));
  try {
    fn(() => jobs, warnings);
  } finally {
    store.readJobs = saved.readJobs;
    store.withJobs = saved.withJobs;
    console.warn = saved.warn;
  }
}

// 1. A queued job the worker never picked up fails with the reason after the timeout.
{
  assert.strictEqual(marketplace.QUEUE_START_TIMEOUT_MS, 5 * MIN);
  const initial = [
    { id: "stuck", kind: "uninstall", pluginId: "replay", status: "queued", queuedAt: ago(7 * MIN), log: [] },
    { id: "fresh", kind: "install", pluginId: "a", status: "queued", queuedAt: ago(1 * MIN), log: [] },
    // Waiting its turn inside a batch the worker already claimed: never touched.
    { id: "claimed", kind: "install", pluginId: "b", status: "queued", queuedAt: ago(30 * MIN), claimedAt: ago(30 * MIN), log: [] },
    { id: "staged", kind: "uninstall", pluginId: "c", status: "staged", createdAt: ago(60 * MIN), log: [] },
    // Enqueued directly (scan) with only createdAt.
    { id: "scan", kind: "scan", status: "queued", createdAt: ago(10 * MIN), log: [] },
  ];
  withMemoryJobs(initial, (jobs, warnings) => {
    const n = marketplace.failUnstartedJobs({ workerOk: true, now });
    assert.strictEqual(n, 2);
    const byId = Object.fromEntries(jobs().map((j) => [j.id, j]));
    assert.strictEqual(byId.stuck.status, "failed");
    assert.match(byId.stuck.error, /^Never started: the TAK Portal worker is still busy with an earlier Marketplace job\. Nothing was changed\./);
    assert.strictEqual(byId.stuck.log[byId.stuck.log.length - 1], byId.stuck.error, "reason shows in the job log");
    assert.ok(byId.stuck.finishedAt);
    assert.strictEqual(byId.scan.status, "failed");
    assert.strictEqual(byId.fresh.status, "queued");
    assert.strictEqual(byId.claimed.status, "queued");
    assert.strictEqual(byId.staged.status, "staged");
    assert.ok(warnings.some((w) => /job stuck \(uninstall replay\) never started: worker busy/.test(w)), "logged for the operator");
    assert.strictEqual(marketplace.failUnstartedJobs({ workerOk: true, now }), 0, "already failed jobs stay as they are");
  });

  withMemoryJobs([initial[0]], (jobs) => {
    marketplace.failUnstartedJobs({ workerOk: false, now });
    assert.match(jobs()[0].error, /^Never started: the TAK Portal worker is not running\. Nothing was changed\. Restart TAK Portal, then Deploy again\.$/);
  });
}

// 2. Deploy stamps queuedAt, so the timeout counts from Deploy, not from staging.
withMemoryJobs([{ id: "s", kind: "uninstall", pluginId: "replay", status: "staged", createdAt: ago(60 * MIN), log: [] }], (jobs) => {
  const out = marketplace.deployStaged();
  assert.strictEqual(out.count, 1);
  const j = jobs()[0];
  assert.strictEqual(j.status, "queued");
  assert.ok(Date.now() - Date.parse(j.queuedAt) < MIN, "queuedAt is the Deploy time");
  assert.strictEqual(marketplace.failUnstartedJobs({ workerOk: true }), 0, "just deployed: not stale");
});

// 3. The web status poll runs the check; the worker marks the jobs it claims.
{
  const routes = fs.readFileSync(path.join(__dirname, "..", "routes", "cloudtakMarketplace.routes.js"), "utf8");
  const status = routes.slice(routes.indexOf('router.get("/status"'), routes.indexOf("router.get(\"/status\"") + 800);
  assert.match(status, /marketplace\.failUnstartedJobs\(\{ workerOk: /);
  const svc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  const claim = svc.slice(svc.indexOf("async function claimAndRunJobs"), svc.indexOf("async function claimAndRunJobs") + 1500);
  assert.match(claim, /claimedAt/, "claimed jobs are marked");
  assert.match(claim, /starting \$\{queued\.length\} job\(s\)/, "worker logs what it starts");
  assert.match(svc, /live\.status === "failed"/, "a job failed before it started is not run later");
}

// 4. Uninstall fetches the plugin source again when its clone cache is gone, then runs install.sh --remove.
{
  const script = marketplace.uninstallRemoteScript("/home/takwerx/CloudTAK", "replay", [], "replay", {
    repo: "https://github.com/example/cloudtak-replay-plugin.git",
    ref: "main",
  });
  assert.match(script, /^SRC_REPO='https:\/\/github\.com\/example\/cloudtak-replay-plugin\.git'$/m);
  assert.match(script, /^SRC_REF='main'$/m);
  const fetchAt = script.indexOf('if [ ! -e "$CACHE" ] && [ -n "$SRC_REPO" ]');
  assert.ok(fetchAt > 0, "fetch only when the cache is missing and a repo is known");
  assert.ok(fetchAt < script.indexOf('remove_plugin_copied_routes "$CACHE"'), "before copied routes are removed");
  assert.ok(fetchAt < script.indexOf('if [ -f "$CACHE/install.sh" ]'), "before install.sh --remove");
  assert.match(script, /clone --quiet --depth 1 --single-branch --branch "\$SRC_REF" "\$SRC_REPO" "\$CACHE"/);
  assert.match(script, /WARNING: could not fetch \$SRC_REPO/, "a failed fetch warns and the uninstall goes on");

  const none = marketplace.uninstallRemoteScript("/home/takwerx/CloudTAK", "replay", [], "replay");
  assert.match(none, /^SRC_REPO=''$/m, "no repo: no fetch");
  const bad = marketplace.uninstallRemoteScript("/home/takwerx/CloudTAK", "replay", [], "replay", {
    repo: "https://x/$(id).git",
    ref: "main;rm -rf /",
  });
  assert.match(bad, /^SRC_REPO=''$/m, "unsafe repo is dropped");
  assert.match(bad, /^SRC_REF='main'$/m, "unsafe ref falls back to main");
  // The fetch line alone is not a host change (no rebuild unless install.sh ran).
  assert.strictEqual(
    marketplace.uninstallChangedHost({ stdout: "Fetching plugin source https://x/y.git (main) for its own uninstall\nUninstall: not present /a\n" }),
    false
  );
  const svc = fs.readFileSync(path.join(__dirname, "..", "services", "cloudtakMarketplace.service.js"), "utf8");
  assert.match(svc, /repo: plugin && !apiOnly \? plugin\.repo : ""/, "performUninstall passes the catalog repo");
}

// 5. The page shows the server's refusal instead of "added to queue".
{
  const view = fs.readFileSync(path.join(__dirname, "..", "views", "cloudtak-marketplace.ejs"), "utf8");
  assert.match(view, /function queuedMsg\(okText\)/);
  assert.match(view, /out\.json\.error\) \|\| "Could not add it to the queue\."/);
  assert.match(view, /\.then\(queuedMsg\("Uninstall added to queue\. Click Deploy to run it\."\)\)/);
  assert.doesNotMatch(view, /\.then\(function \(\) \{ setMsg\("Added to queue\."\)/, "install/update check the result too");
}

console.log("cloudtakMarketplace.issue293 ok");
