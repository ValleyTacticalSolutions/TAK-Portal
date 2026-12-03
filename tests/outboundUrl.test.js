/**
 * Proof: outbound URL guard refuses metadata/link-local and unconfigured hosts; configured hosts still work.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const settings = require("../services/settings.service");
const g = require("../services/outboundUrl");

const origGet = settings.get;
const conf = { TAK_URL: "https://tak.example.mil:8443", AUTHENTIK_URL: "https://auth.example.mil" };
settings.get = (k, fb) => (k in conf ? conf[k] : fb);

(async () => {
  // refused
  for (const bad of [
    "http://169.254.169.254/latest/meta-data/",
    "http://[fe80::1]/",
    "http://[fd00::1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://evil.example.com/",
    "file:///etc/passwd",
    "ftp://tak.example.mil/",
    "not a url",
  ]) {
    assert.throws(() => g.assertOutboundUrl(bad), (e) => e.code === "OUTBOUND_URL_BLOCKED", `must refuse ${bad}`);
  }
  assert.throws(() => g.assertOutboundUrl("http://169.254.169.254/", { builtin: false }), /not a configured host|blocked/);

  // configured + built-in hosts work
  g.assertOutboundUrl("https://tak.example.mil:8443/Marti/api/missions");
  g.assertOutboundUrl("https://auth.example.mil/api/v3/core/users/");
  g.assertOutboundUrl("https://api.github.com/repos/x/y");
  g.assertOutboundUrl("https://evil.example.com/", { allowHosts: ["evil.example.com"] });

  // a link-local host the admin explicitly configured is allowed
  conf.TAK_URL = "https://169.254.10.10:8443";
  g.assertOutboundUrl("https://169.254.10.10:8443/Marti");
  conf.TAK_URL = "https://tak.example.mil:8443";
  assert.throws(() => g.assertOutboundUrl("https://169.254.10.10:8443/Marti"));

  // resolved check refuses direct metadata IP
  await assert.rejects(g.assertOutboundUrlResolved("http://169.254.169.254/"), /not a configured host|blocked/);

  // fetch guard refuses before any network call, and re-checks redirects
  let called = 0;
  const fakeFetch = async (u) => {
    called++;
    return { status: 302, headers: { get: () => "http://169.254.169.254/latest" } };
  };
  await assert.rejects(g.guardedFetch("http://169.254.169.254/", {}, { fetchImpl: fakeFetch }), /blocked|configured/);
  assert.strictEqual(called, 0, "no request may be made to a refused URL");
  await assert.rejects(g.guardedFetch("https://api.github.com/x", {}, { fetchImpl: fakeFetch }), /blocked|configured/);
  assert.strictEqual(called, 1, "redirect to metadata must be refused");

  // axios guard
  const axios = require("axios");
  const client = g.guardAxios(axios.create({ adapter: async (c) => ({ status: 200, data: "ok", headers: {}, config: c }) }), { builtin: false });
  assert.strictEqual((await client.get("https://tak.example.mil:8443/x")).data, "ok");
  await assert.rejects(client.get("http://169.254.169.254/latest"), /blocked|configured/);
  await assert.rejects(client.get("https://api.github.com/x"), /not a configured host/);

  // guardedAxios drop-in refuses before calling axios
  const calls = [];
  const fakeAxios = { get: async (u) => { calls.push(u); return { data: 1 }; }, post: async (u) => { calls.push(u); return { data: 1 }; } };
  await assert.rejects(g.guardedAxios(fakeAxios).get("http://169.254.169.254/latest"), /blocked|configured/);
  await assert.rejects(g.guardedAxios(fakeAxios).post("http://evil.example.com/", "x"), /configured/);
  assert.strictEqual(calls.length, 0);
  await g.guardedAxios(fakeAxios).get("https://api.github.com/x");
  assert.strictEqual(calls.length, 1);

  // redirect hops may land on an unlisted CDN/S3 host, but never on a blocked range
  {
    const seen = [];
    const impl = async (u) => {
      seen.push(u);
      if (seen.length === 1) return { status: 302, headers: new Map([["location", "https://cdn-bucket.s3.amazonaws.com/p.apk"]]) };
      return { status: 200, headers: new Map() };
    };
    const r = await g.guardedFetch("https://tak.gov/p.apk", {}, { fetchImpl: impl });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(seen[1], "https://cdn-bucket.s3.amazonaws.com/p.apk");
    let n = 0;
    const bad = async () => (++n === 1 ? { status: 302, headers: new Map([["location", "http://169.254.169.254/x"]]) } : { status: 200, headers: new Map() });
    await assert.rejects(g.guardedFetch("https://tak.gov/p.apk", {}, { fetchImpl: bad }), /blocked/);
    await assert.rejects(g.guardedFetch("https://cdn-bucket.s3.amazonaws.com/p.apk", {}, { fetchImpl: impl }), /not a configured host/);
  }

  // credentials are not re-sent to a different origin (S3 presigned redirect rejects Authorization), kept on same origin (#222)
  {
    const seenHeaders = [];
    const impl = async (u, i) => {
      seenHeaders.push(i.headers);
      if (seenHeaders.length === 1) return { status: 302, headers: new Map([["location", "/same"]]) };
      if (seenHeaders.length === 2) return { status: 302, headers: new Map([["location", "https://cdn-bucket.s3.amazonaws.com/p.apk?X-Amz-Signature=1"]]) };
      return { status: 200, headers: new Map() };
    };
    await g.guardedFetch("https://tak.gov/p.apk", { headers: { "User-Agent": "x", Authorization: "Bearer t" } }, { fetchImpl: impl });
    assert.strictEqual(seenHeaders[0].Authorization, "Bearer t");
    assert.strictEqual(seenHeaders[1].Authorization, "Bearer t");
    assert.strictEqual(seenHeaders[2].Authorization, undefined);
    assert.strictEqual(seenHeaders[2]["User-Agent"], "x");
  }

  // redirect hops: https only, no private/loopback/link-local, DNS-resolved names checked too
  for (const bad of ["http://cdn.example.com/x", "https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.0.5/x", "https://localhost/x", "https://169.254.169.254/x"]) {
    assert.throws(() => g.assertRedirectHop(bad), /https|blocked/, bad);
  }
  g.assertRedirectHop("https://cdn-bucket.s3.amazonaws.com/p.apk");
  {
    const dnsMod = require("dns");
    const origLookup = dnsMod.promises.lookup;
    dnsMod.promises.lookup = async () => [{ address: "169.254.169.254", family: 4 }];
    let n = 0;
    const viaDns = async () => (++n === 1 ? { status: 302, headers: new Map([["location", "https://rebind.example.net/x"]]) } : { status: 200, headers: new Map() });
    await assert.rejects(g.guardedFetch("https://tak.gov/p.apk", {}, { fetchImpl: viaDns }), /blocked/);
    dnsMod.promises.lookup = origLookup;
  }
  assert.strictEqual(typeof g.guardedLookup, "function");

  // every outbound caller is routed through the guard
  const root = path.join(__dirname, "..");
  for (const f of [
    "services/takwerxPlugins.service.js", "services/geocode.service.js", "services/locatorReport.service.js",
    "services/takBeaconDownload.service.js", "services/openaddresses.service.js", "services/plugins.service.js",
    "services/sms.service.js", "services/cloudtakMarketplace.service.js", "services/tak.service.js",
    "services/takMetrics.service.js", "services/authentik.js", "worker.js", "server.js",
  ]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.match(src, /outboundUrl/, `${f} must use the outbound URL guard`);
    assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, ""), /[^.\w](?<!guarded)fetch\(|\baxios\.(get|post|put|delete|request)\(/, `${f} has an unguarded fetch/axios call`);
  }
  settings.get = origGet;
  console.log("outboundUrl.test.js ok");
})().catch((e) => { console.error(e); process.exit(1); });
