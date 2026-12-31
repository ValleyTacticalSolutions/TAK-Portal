// Clear Alert button on the dashboard's Connected User modal.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const tak = require("../services/tak.service");
const metrics = require("../services/takMetrics.service");

const cotStream = require("../services/cotStream.service");

const alice = { clientUid: "ANDROID-1", username: "alice", callsign: "A1" };
const bob = { clientUid: "ANDROID-12", username: "bob", callsign: "A1" };
let active = [];
let sticky = false;
const removed = [];
const sent = [];
let connected = true;
let removeFails = false;
cotStream.ensureBridgeStarted = () => {};
cotStream.isBridgeConnected = () => connected;
cotStream.writeCot = async (cots) => {
  if (!sticky) assert.strictEqual(removed.length, 0, "devices are told before the alert is removed");
  sent.push(...cots);
  return true;
};

tak.isTakConfigured = () => true;
tak.isTakBypassed = () => false;
tak.buildTakAxios = () => ({
  async get(url) {
    if (url === "/api/repeater/list") return { data: { data: active.slice() } };
    const m = url.match(/^\/api\/repeater\/remove\/(.+)$/);
    assert.ok(m, `unexpected TAK call ${url}`);
    const uid = decodeURIComponent(m[1]);
    removed.push(uid);
    if (removeFails) {
      active = [];
      throw new Error("already gone");
    }
    if (!sticky) active = active.filter((a) => a.uid !== uid);
    return { data: { data: true } };
  },
});
metrics.getSubscriptionsAll = async () => ({ configured: true, data: [{ ...alice }, { ...bob }] });

const svc = require("../services/takGroupControl.service");
const admin = { isGlobalAdmin: true };

(async () => {
  const m = svc.isAlertFromClient;
  assert.ok(m({ uid: "ANDROID-1-9-1-1" }, "ANDROID-1"));
  assert.ok(m({ uid: "x", xml: `<event><detail><link type="a-f-G" uid='ANDROID-1'/></detail></event>` }, "ANDROID-1"));
  assert.ok(!m({ uid: "ANDROID-12-9-1-1" }, "ANDROID-1"), "a uid that only shares a prefix is another device");
  assert.ok(!m({ uid: "x", xml: `<link uid="ANDROID-12"/>`, callsign: "A1" }, "ANDROID-1"), "never match by callsign");
  assert.ok(!m({ uid: "x" }, ""));

  assert.deepStrictEqual((await svc.getClientAlerts("ANDROID-1", admin)).alerts, []);

  active = [
    {
      uid: "ANDROID-1-9-1-1",
      repeatType: "911",
      callsign: "A1",
      xml: `<event uid="ANDROID-1-9-1-1"><point lat="1.5" lon="-2.5" hae="" ce="5" le="5"/></event>`,
    },
    { uid: "ring/1", repeatType: "RingTheBell", xml: `<link uid="ANDROID-1"/>` },
    { uid: "ANDROID-12-9-1-1", repeatType: "911", callsign: "A1" },
  ];
  const listed = (await svc.getClientAlerts("ANDROID-1", admin)).alerts;
  assert.deepStrictEqual(listed.map((a) => a.type), ["911", "RingTheBell"]);

  assert.ok(!("xml" in listed[0]), "raw CoT stays on the server");

  // Stream down: devices can't be told, so nothing is removed and the button stays.
  connected = false;
  await assert.rejects(svc.clearClientAlerts("ANDROID-1", admin), (e) => e.status === 503);
  assert.deepStrictEqual(removed, []);
  connected = true;

  const out = await svc.clearClientAlerts("ANDROID-1", admin);
  const { CoTParser } = await import("@tak-ps/node-cot");
  assert.strictEqual(sent.length, 2, "one cancel per alert");
  const xml = CoTParser.to_xml(sent[0]);
  assert.match(xml, /<event [^>]*uid="ANDROID-1-9-1-1" type="b-a-o-can"/);
  assert.match(xml, /<emergency cancel="true">A1<\/emergency>/);
  assert.match(xml, /<point lat="1.5" lon="-2.5"/);
  assert.match(xml, /<link uid="ANDROID-1"/);
  assert.doesNotMatch(xml, /<marti/);
  assert.deepStrictEqual(removed, ["ANDROID-1-9-1-1", "ring/1"]);
  assert.strictEqual(out.cleared.length, 2);
  assert.deepStrictEqual(out.remaining, []);
  assert.deepStrictEqual(active.map((a) => a.uid), ["ANDROID-12-9-1-1"], "other user's alert is untouched");

  // The cancel itself may already have removed it; a failed remove is fine once it's gone.
  removed.length = 0;
  active = [{ uid: "ANDROID-1-9-1-1", repeatType: "911" }];
  removeFails = true;
  const gone = await svc.clearClientAlerts("ANDROID-1", admin);
  assert.strictEqual(gone.cleared.length, 1);
  active = [{ uid: "ANDROID-12-9-1-1", repeatType: "911" }];
  removeFails = false;
  removed.length = 0;
  sticky = true;
  const stuck = await svc.clearClientAlerts("ANDROID-12", admin);
  assert.strictEqual(stuck.cleared.length, 0);
  assert.strictEqual(stuck.remaining.length, 1, "an alert TAK still lists is not reported as cleared");

  // An agency admin can't see or clear another agency's user.
  removed.length = 0;
  const agencyAdmin = { isAgencyAdmin: true, allowedAgencySuffixes: ["zzz"] };
  await assert.rejects(svc.getClientAlerts("ANDROID-12", agencyAdmin));
  await assert.rejects(svc.clearClientAlerts("ANDROID-12", agencyAdmin));
  assert.deepStrictEqual(removed, []);

  // Only plain ids may reach the Marti remove path (CodeQL js/request-forgery).
  assert.ok(svc.SAFE_ALERT_UID.test("ANDROID-12-9-1-1"));
  for (const bad of ["", "a@evil.com", "a?b", "a#b", "a b"]) assert.ok(!svc.SAFE_ALERT_UID.test(bad), bad);

  const view = fs.readFileSync(path.join(__dirname, "../views/dashboard.ejs"), "utf8");
  assert.match(view, /id="clientAlertSection"[^>]*style="display:none;"/, "hidden until an alert is found");
  assert.match(view, /clientAlertSectionEl\.style\.display = list\.length \? "flex" : "none"/);
  assert.match(view, /class="btn danger" id="clientAlertClearBtn"/);
  console.log("clientAlerts.test.js OK");
})().catch((e) => { console.error(e); process.exit(1); });
