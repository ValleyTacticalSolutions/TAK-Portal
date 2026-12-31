"use strict";
// Proof test (ops #302): agency-only admins must not read live markers of clients outside their agencies.
const assert = require("assert");
const cotStream = require("../services/cotStream.service");
const takGroupControl = require("../services/takGroupControl.service");

const lookups = [];
cotStream.ensureBridgeStarted = () => {};
cotStream.findMarkersForConnectedClient = (q) => {
  lookups.push(q);
  return [{ uid: "u1", callsign: q.callsign, lat: 1, lon: 2 }];
};
let denied = true;
takGroupControl.resolveSubscriptionForControl = async () => {
  if (denied) {
    const e = new Error("no");
    e.status = 403;
    throw e;
  }
  return { callsign: "MINE", username: "mine", clientUid: "c1" };
};

const router = require("../routes/takMetrics.routes");
const layer = router.stack.find((l) => l.route && l.route.path === "/clients/:clientId/live-marker");
const handler = layer.route.stack[0].handle;

async function call(user, clientId, query) {
  let out;
  const res = { status() { return this; }, json(b) { out = b; return this; } };
  await handler({ authentikUser: user, params: { clientId }, query: query || {} }, res);
  return out;
}

(async () => {
  const agency = { isAgencyAdmin: true, isGlobalAdmin: false };
  let r = await call(agency, "other", { callsign: "VICTIM" });
  assert.strictEqual(r.found, false, "outside agency => not found");
  assert.strictEqual(lookups.length, 0, "no marker lookup for outside client");
  r = await call(agency, "", { callsign: "VICTIM" });
  assert.strictEqual(r.found, false, "free-text lookup refused for agency admin");
  assert.strictEqual(lookups.length, 0);

  denied = false;
  await call(agency, "c1", { callsign: "VICTIM", username: "victim" });
  assert.strictEqual(lookups[0].callsign, "MINE", "uses verified callsign, not query");
  assert.strictEqual(lookups[0].username, "mine");

  await call({ isGlobalAdmin: true }, "x", { callsign: "ANY" });
  assert.strictEqual(lookups[1].callsign, "ANY", "global admin keeps free-text lookup");
  console.log("takLiveMarkerAgency ok");
})().catch((e) => { console.error(e); process.exit(1); });
