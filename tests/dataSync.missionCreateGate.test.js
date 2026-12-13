"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const routesSrc = fs.readFileSync(
  path.join(__dirname, "..", "routes", "dataSync.routes.js"),
  "utf8"
);

assert.match(routesSrc, /missionExistsStrict/);
assert.match(routesSrc, /MISSION_EXISTS/);
assert.match(routesSrc, /intent === "create" && existedBefore/);
assert.match(
  routesSrc,
  /if \(existedBefore\)[\s\S]*?assertMissionReadable/,
  "PUT must require readable access when the mission already exists"
);

const putFn = routesSrc.slice(
  routesSrc.indexOf('router.put("/missions/:missionName"'),
  routesSrc.indexOf('router.post("/missions/:missionName"')
);
assert.match(putFn, /assertMissionReadable/);
assert.match(putFn, /MISSION_EXISTS/);
assert.doesNotMatch(
  putFn,
  /existedBefore = await missionExists\(/,
  "PUT create gate must use fail-closed missionExistsStrict, not soft missionExists"
);

console.log("dataSync.missionCreateGate.test.js: ok");

// #277: new missions get the agency short name (groupPrefix) in front.
const express = require("express");
const http = require("http");
const agenciesSvc = require("../services/agencies.service");
const dataSyncSvc = require("../services/dataSync.service");
const dataSyncAccess = require("../services/dataSyncAccess.service");
const auditSvc = require("../services/auditLog.service");

const AGENCIES = [
  { suffix: "hog", name: "Hogwarts School", groupPrefix: "HOG" },
  { suffix: "mom", name: "Ministry of Magic", groupPrefix: "MOM" },
];
const build = (name, groups) => dataSyncAccess.buildMissionCreateName(name, groups, AGENCIES).name;

assert.strictEqual(build("Operations", ["HOG - Main"]), "HOG Operations");
assert.strictEqual(build("Operations", ["tak_HOG Command", "HOG - Main"]), "HOG Operations");
assert.strictEqual(build("hog operations", ["HOG - Main"]), "hog operations", "no double prefix");
assert.strictEqual(build("HOG-Ops", ["HOG - Main"]), "HOG-Ops");
assert.strictEqual(build("Hogsmeade Ops", ["HOG - Main"]), "HOG Hogsmeade Ops", "word must match, not letters");
assert.strictEqual(build("Operations", ["HOG - Main", "MOM - Main"]), "Operations", "two agencies: no prefix");
assert.strictEqual(build("Operations", ["County Mutual Aid"]), "Operations", "non-agency channel: no prefix");
assert.strictEqual(
  build("Operations", ["HOG - Main", "County Mutual Aid"]),
  "HOG Operations",
  "mutual aid channel alongside one agency keeps the prefix"
);

// Delegated MA channel only ("MA - <title>"): the creating admin's own agency prefix.
const hogAdmin = { isGlobalAdmin: false, allowedAgencySuffixes: ["hog"] };
const momAdmin = { isGlobalAdmin: false, allowedAgencySuffixes: ["mom"] };
const twoAgencyAdmin = { isGlobalAdmin: false, allowedAgencySuffixes: ["hog", "mom"] };
const buildAs = (name, groups, user) =>
  dataSyncAccess.buildMissionCreateName(name, groups, AGENCIES, user).name;
assert.strictEqual(buildAs("Operations", ["MA - Flood"], hogAdmin), "HOG Operations");
assert.strictEqual(buildAs("Operations", ["tak_MA - Flood"], momAdmin), "MOM Operations");
assert.strictEqual(buildAs("Operations", ["MA - Flood"], { isGlobalAdmin: true }), "Operations");
assert.strictEqual(buildAs("Operations", ["MA - Flood"], twoAgencyAdmin), "Operations");
assert.strictEqual(buildAs("Operations", ["MA - Flood"], null), "Operations");
assert.strictEqual(
  buildAs("Operations", ["HOG - Main", "MA - Flood"], momAdmin),
  "HOG Operations",
  "channel agency wins over the caller's"
);
assert.strictEqual(
  buildAs("Operations", ["HOG - Main", "MOM - Main"], hogAdmin),
  "Operations",
  "two agencies stays unprefixed"
);

(async () => {
  const saved = {
    load: agenciesSvc.load,
    getMission: dataSyncSvc.getMission,
    putMission: dataSyncSvc.putMission,
    keySet: dataSyncAccess.getAllowedCanonicalKeySet,
    audit: auditSvc.auditFromRequest,
  };
  const existing = new Set(["hog operations"]);
  const puts = [];
  agenciesSvc.load = () => AGENCIES;
  dataSyncAccess.getAllowedCanonicalKeySet = async () => null;
  auditSvc.auditFromRequest = () => {};
  dataSyncSvc.getMission = async (name) => {
    if (existing.has(String(name).toLowerCase())) return { name };
    const e = new Error("nf");
    e.response = { status: 404 };
    throw e;
  };
  dataSyncSvc.putMission = async (name, body) => {
    puts.push({ name, body });
    return { data: { name } };
  };
  delete require.cache[require.resolve("../routes/dataSync.routes")];
  const router = require("../routes/dataSync.routes");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers["x-test-user"]) req.authentikUser = JSON.parse(req.headers["x-test-user"]);
    next();
  });
  app.use("/api/data-sync", router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/api/data-sync`;
  const send = (method, url, body) =>
    fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    let r = await send("PUT", "/missions/Search?auditIntent=create", { name: "Search", groups: ["HOG - Main"] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(decodeURIComponent(r.headers.get("x-portal-mission-name")), "HOG Search");
    assert.strictEqual(puts[0].name, "HOG Search");
    assert.strictEqual(puts[0].body.name, "HOG Search");

    // 409 from #80 runs on the final name.
    r = await send("PUT", "/missions/Operations?auditIntent=create", { name: "Operations", groups: ["HOG - Main"] });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(puts.length, 1);

    // Another agency can reuse the same typed name.
    r = await send("PUT", "/missions/Operations?auditIntent=create", { name: "Operations", groups: ["MOM - Main"] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(puts[1].name, "MOM Operations");

    // Edits / restores keep the name as is.
    r = await send("PUT", "/missions/Plain?auditIntent=restore", { name: "Plain", groups: ["HOG - Main"] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(puts[2].name, "Plain");

    r = await send("POST", "/mission-name-preview", { name: "Operations", groups: ["HOG - Main"] });
    assert.deepStrictEqual(await r.json(), { name: "HOG Operations", prefix: "HOG" });

    // Delegated MA channel: create and preview use the caller's agency.
    const asMom = { "Content-Type": "application/json", "X-Test-User": JSON.stringify(momAdmin) };
    r = await fetch(base + "/mission-name-preview", {
      method: "POST",
      headers: asMom,
      body: JSON.stringify({ name: "Flood Ops", groups: ["MA - Flood"] }),
    });
    assert.deepStrictEqual(await r.json(), { name: "MOM Flood Ops", prefix: "MOM" });
    r = await fetch(base + "/missions/Flood%20Ops?auditIntent=create", {
      method: "PUT",
      headers: asMom,
      body: JSON.stringify({ name: "Flood Ops", groups: ["MA - Flood"] }),
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(puts[puts.length - 1].name, "MOM Flood Ops");
  } finally {
    server.close();
    agenciesSvc.load = saved.load;
    dataSyncSvc.getMission = saved.getMission;
    dataSyncSvc.putMission = saved.putMission;
    dataSyncAccess.getAllowedCanonicalKeySet = saved.keySet;
    auditSvc.auditFromRequest = saved.audit;
  }

  // Create form shows the final name and uses the saved name for the password call.
  const view = fs.readFileSync(path.join(__dirname, "..", "views", "data-sync.ejs"), "utf8");
  assert.match(view, /id="createMissionFinalName"/);
  assert.match(view, /"\/mission-name-preview"/);
  assert.match(view, /"Saved As: "/);
  assert.match(view, /X-Portal-Mission-Name/);
  assert.match(view, /encodeURIComponent\(savedName\) \+ "\/password"/);

  console.log("dataSync.missionCreateGate.test.js: prefix ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
