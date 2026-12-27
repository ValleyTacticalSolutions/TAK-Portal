const assert = require("assert");
const svc = require("../services/plugins.service");

(async () => {
  assert.ok(svc.isTakGovUrl("https://tak.gov/eud_api/x.apk"));
  assert.ok(svc.isTakGovUrl("https://sub.tak.gov/a"));
  for (const bad of ["http://tak.gov/a", "https://evil.example/a", "https://tak.gov.evil.example/a", "https://eviltak.gov/a", "https://tak.gov@evil.example/a", "nope"]) {
    assert.ok(!svc.isTakGovUrl(bad), bad);
  }
  // Rejected before any token lookup or network call.
  const r = await svc.downloadTakGovPlugin({ apk_url: "https://evil.example/a.apk" });
  assert.strictEqual(r.success, false);
  assert.match(r.error, /tak\.gov/);
  console.log("takGovPluginUrl ok");
})().catch((e) => { console.error(e); process.exit(1); });
