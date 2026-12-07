"use strict";
// #259: Uninstall said Complete and dropped the row while CloudTAK's API answered 502,
// so the bundle stayed published. A failed delete must fail the job and change nothing,
// after retrying while CloudTAK restarts.
const assert = require("assert");
const api = require("../services/cloudtakApi.service");
const store = require("../services/cloudtakMarketplace.store");
const marketplace = require("../services/cloudtakMarketplace.service");

const plugin = {
  id: "demo",
  name: "Demo",
  web: { dest: "demo" },
  bundle: { asset: "demo-{version}.tar.gz", name: "demo" },
};
const job = { id: "job-259", kind: "uninstall", pluginId: "demo" };
const row = () => ({ sha: "abc1234567", dest: "demo", installedAt: "2026-01-01", installMethod: "api", bundleName: "demo" });
const badGateway = () =>
  new api.CloudtakApiError("<html>\n<head><title>502 Bad Gateway</title></head>\n<body>x</body>\n</html>", 502, "server");

(async () => {
  const saved = {
    isConfigured: api.isConfigured,
    findPluginByName: api.findPluginByName,
    deletePlugin: api.deletePlugin,
    readInstalled: store.readInstalled,
    writeInstalled: store.writeInstalled,
    delays: marketplace.API_RESTART_RETRY_MS.delays,
  };
  let installed = { plugins: { demo: row() } };
  let published = [{ id: "id-demo", name: "demo" }];
  let findCalls = 0;
  let failFind = 0;
  let findError = badGateway;
  api.isConfigured = () => true;
  api.findPluginByName = async (name) => {
    findCalls += 1;
    if (failFind === Infinity || findCalls <= failFind) throw findError();
    return published.find((p) => p.name === name) || null;
  };
  api.deletePlugin = async (id) => {
    published = published.filter((p) => p.id !== id);
  };
  store.readInstalled = () => JSON.parse(JSON.stringify(installed));
  store.writeInstalled = (doc) => {
    installed = JSON.parse(JSON.stringify(doc));
  };
  marketplace.API_RESTART_RETRY_MS.delays = [1, 1, 1];
  try {
    // CloudTAK answers 502 the whole time: the job fails, the row stays, the bundle stays.
    failFind = Infinity;
    let err;
    try {
      await marketplace.performUninstall(job, "demo", plugin);
    } catch (e) {
      err = e;
    }
    assert.ok(err, "uninstall fails when the bundle could not be deleted");
    assert.match(err.message, /^Could not remove Demo from CloudTAK \(.*502 Bad Gateway.*\)\. Nothing was changed\.$/);
    assert.ok(!err.message.includes("\n"), "single line");
    assert.strictEqual(findCalls, 4, "one try plus three retries");
    assert.ok(installed.plugins.demo, "installed row kept, so the plugin stays in the list");
    assert.strictEqual(published.length, 1, "bundle still published");

    // A plugin no longer in the catalog (found by its row) behaves the same.
    findCalls = 0;
    await assert.rejects(() => marketplace.performUninstall(job, "demo", null), /Nothing was changed/);
    assert.ok(installed.plugins.demo, "row kept");

    // A real token rejection is not retried and still fails the job.
    findCalls = 0;
    findError = () => new api.CloudtakApiError("CloudTAK rejected the API token: invalid token", 401, "auth");
    await assert.rejects(() => marketplace.performUninstall(job, "demo", plugin), /Could not remove Demo from CloudTAK \(.*invalid token.*\)\. Nothing was changed\./);
    assert.strictEqual(findCalls, 1, "bad token fails at once");
    assert.ok(installed.plugins.demo, "row kept");

    // CloudTAK comes back after two 502s: the bundle is deleted and the row is dropped.
    findCalls = 0;
    failFind = 2;
    findError = badGateway;
    const un = await marketplace.performUninstall(job, "demo", plugin);
    assert.strictEqual(un.via, "api");
    assert.strictEqual(findCalls, 3, "retried until CloudTAK answered");
    assert.strictEqual(published.length, 0, "bundle deleted");
    assert.strictEqual(installed.plugins.demo, undefined, "row removed");
    console.log("ok");
  } finally {
    api.isConfigured = saved.isConfigured;
    api.findPluginByName = saved.findPluginByName;
    api.deletePlugin = saved.deletePlugin;
    store.readInstalled = saved.readInstalled;
    store.writeInstalled = saved.writeInstalled;
    marketplace.API_RESTART_RETRY_MS.delays = saved.delays;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
