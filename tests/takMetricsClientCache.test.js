"use strict";
// Proof test (#269): the metrics client must rebuild when the CA, certs or passphrase change.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tm-"));
const ca = path.join(dir, "ca.pem");
process.env.TAK_URL = "https://tak.example.test:8443";
process.env.TAK_CA_PATH = ca; // missing at first use
delete process.env.TAK_API_P12_PATH;
delete process.env.TAK_API_CERT_PATH;
delete process.env.TAK_API_KEY_PATH;

// Settings defaults point at a P12 that doesn't exist here; force the values this test controls.
const settings = require("../services/settings.service");
const overrides = { TAK_CA_PATH: ca, TAK_URL: "https://tak.example.test:8443", TAK_API_P12_PATH: "", TAK_API_CERT_PATH: "", TAK_API_KEY_PATH: "" };
const realGet = settings.get;
settings.get = (k, d) => (k in overrides ? overrides[k] : realGet.call(settings, k, d));

const m = require("../services/takMetrics.service");
m.clearMetricsAxiosCache();

const a = m.getMetricsAxios();
assert.strictEqual(m.getMetricsAxios(), a, "unchanged config reuses the client");

fs.writeFileSync(ca, "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n");
const b = m.getMetricsAxios();
assert.notStrictEqual(b, a, "CA appearing after first use rebuilds the client");

overrides.TAK_API_P12_PASSPHRASE = "newpass";
const c = m.getMetricsAxios();
assert.notStrictEqual(c, b, "passphrase change rebuilds the client");
assert.strictEqual(m.getMetricsAxios(), c);

fs.writeFileSync(ca, "-----BEGIN CERTIFICATE-----\nBBBBBBBB\n-----END CERTIFICATE-----\n");
assert.notStrictEqual(m.getMetricsAxios(), c, "CA replaced rebuilds the client");

fs.rmSync(dir, { recursive: true, force: true });
console.log("takMetricsClientCache ok");
