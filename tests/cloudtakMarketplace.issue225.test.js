"use strict";
// #225: API-path installs during a CloudTAK restart showed "). Nothing was changed."
// (the proxy's multi-line page was cut to its last line) and failed without waiting.
const assert = require("assert");
const api = require("../services/cloudtakApi.service");
const marketplace = require("../services/cloudtakMarketplace.service");

const plugin = {
  id: "demo",
  name: "demo",
  web: { dest: "demo" },
  bundle: { asset: "demo-{version}.tar.gz", name: "demo" },
};
const job = { id: "job-225" };

(async () => {
  const origConfigured = api.isConfigured;
  const origVersion = api.getServerVersion;
  const origDelays = marketplace.API_RESTART_RETRY_MS.delays;
  api.isConfigured = () => true;
  marketplace.API_RESTART_RETRY_MS.delays = [1, 1, 1];
  try {
    // Multi-line proxy page: the job error keeps the reason.
    let calls = 0;
    api.getServerVersion = async () => {
      calls += 1;
      throw new api.CloudtakApiError("<html>\n<head><title>502 Bad Gateway</title></head>\n<body>x</body>\n</html>", 502, "server");
    };
    let err;
    try {
      await marketplace.tryApiInstall(job, plugin);
    } catch (e) {
      err = e;
    }
    assert.ok(err, "install fails after the retries run out");
    assert.strictEqual(calls, 4, "one try plus three retries");
    assert.match(err.message, /^CloudTAK API not available \(.*502 Bad Gateway.*\)\. Nothing was changed\.$/);
    assert.ok(!err.message.includes("\n"), "single line");
    const summary = marketplace.summarizeCommandError(err.message);
    assert.match(summary, /^CloudTAK API not available \(/, "job error keeps its beginning");
    assert.ok(!/^\)/.test(summary));

    // Empty message still gives a reason.
    assert.ok(marketplace.oneLineApiReason(new Error("")).length > 0);
    assert.ok(marketplace.oneLineApiReason(new api.CloudtakApiError("", 0, "unreachable")).includes("unreachable"));

    // A real token rejection is not retried.
    calls = 0;
    api.getServerVersion = async () => {
      calls += 1;
      throw new api.CloudtakApiError("CloudTAK rejected the API token: invalid token", 401, "auth");
    };
    await assert.rejects(() => marketplace.tryApiInstall(job, plugin), /rejected the API token: invalid token/);
    assert.strictEqual(calls, 1, "bad token fails at once");

    // CloudTAK comes back after "No Auth Present": the install carries on past the version check.
    calls = 0;
    api.getServerVersion = async () => {
      calls += 1;
      if (calls < 3) throw new api.CloudtakApiError("CloudTAK rejected the API token: No Auth Present", 401, "auth");
      return "14.0.0";
    };
    await assert.rejects(() => marketplace.tryApiInstall(job, plugin), /needs CloudTAK v14\.2\.0 or newer \(this server runs v14\.0\.0\)/);
    assert.strictEqual(calls, 3, "retried until CloudTAK answered");
    console.log("ok");
  } finally {
    api.isConfigured = origConfigured;
    api.getServerVersion = origVersion;
    marketplace.API_RESTART_RETRY_MS.delays = origDelays;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
