"use strict";

// #342: the enroll link carries callsign, team and role so TAK Aware users scan once.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const takMode = require("../services/takServerMode.service");
takMode.getEnrollHost = () => "tak.example";
const qrSvc = require("../services/qr.service");
const usersSvc = require("../services/users.service");

// Without preferences the link is unchanged.
assert.strictEqual(
  qrSvc.buildEnrollUrl({ username: "hpotterhog", token: "p@ss" }),
  "tak://com.atakmap.app/enroll?host=tak.example&username=hpotterhog&token=p%40ss"
);

const url = qrSvc.buildEnrollUrl({
  username: "hpotterhog",
  token: "secret",
  preferences: { callsign: "HOG-12 Potter", teamLabel: "Dark Blue", roleLabel: "Team Lead" },
});
const params = new URLSearchParams(url.split("?")[1]);
assert.strictEqual(params.get("host"), "tak.example");
assert.strictEqual(params.get("username"), "hpotterhog");
assert.strictEqual(params.get("token"), "secret");
// Plain form
assert.strictEqual(params.get("locationCallsign"), "HOG-12 Potter");
assert.strictEqual(params.get("locationTeam"), "Dark Blue");
assert.strictEqual(params.get("atakRoleType"), "Team Lead");
// Preference-link form
assert.strictEqual(params.get("key1"), "locationCallsign");
assert.strictEqual(params.get("type1"), "string");
assert.strictEqual(params.get("value1"), "HOG-12 Potter");
assert.strictEqual(params.get("key2"), "locationTeam");
assert.strictEqual(params.get("value2"), "Dark Blue");
assert.strictEqual(params.get("key3"), "atakRoleType");
assert.strictEqual(params.get("value3"), "Team Lead");

// Empty values are left out and numbering stays contiguous.
const partial = new URLSearchParams(
  qrSvc
    .buildEnrollUrl({ username: "u", token: "t", preferences: { callsign: "", teamLabel: "", roleLabel: "Medic" } })
    .split("?")[1]
);
assert.strictEqual(partial.get("locationCallsign"), null);
assert.strictEqual(partial.get("key1"), "atakRoleType");
assert.strictEqual(partial.get("value1"), "Medic");
assert.strictEqual(partial.get("key2"), null);

// Show Details still reads host/username/token from the longer link.
const { parseEnrollUrl } = require("../public/enrollDetails");
assert.deepStrictEqual(parseEnrollUrl(url), { host: "tak.example", username: "hpotterhog", password: "secret" });

// A known user's link gets their preference data (role defaults to Team Member).
const userUrl = usersSvc.buildEnrollUrlForUser(
  { pk: 1, username: "hpotterhog", attributes: { role: "Team Lead" } },
  "secret"
);
const up = new URLSearchParams(userUrl.split("?")[1]);
assert.strictEqual(up.get("username"), "hpotterhog");
assert.strictEqual(up.get("atakRoleType"), "Team Lead");
assert.ok(up.get("locationCallsign"), "callsign included");

// Setup My Device, the Users page Enroll QR and the emailed links all use it.
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
assert.ok(read("routes/setupDevice.routes.js").includes("buildEnrollUrlForUser"), "Setup My Device enroll QR");
assert.ok(read("routes/users.routes.js").includes("buildEnrollUrlForUser(targetUser, key)"), "Users page enroll QR");
assert.ok(read("services/deviceLinksEmail.service.js").includes("buildEnrollUrlForUser(targetUser, key)"), "emailed enroll link");

console.log("enrollUrlPreferences.test.js: ok");
