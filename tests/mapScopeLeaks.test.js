// Live Map endpoints use the portal's admin TAK cert, so each one must limit a
// non-admin to their own channels / packages. These cover the leaks that were open:
// package routes unscoped, /cot-raw unscoped, selected/locked bypassing scope,
// /state liveShapes unscoped, debug routes open, and assertDataPackageAllowed
// passing any hash.
const assert = require("assert");
const path = require("path");

const root = path.join(__dirname, "..");
const svc = (name) => path.join(root, "services", name);

(async () => {
  // ---- assertDataPackageAllowed: the hash itself must be one the user may see ----
  const dataPackagesSvc = require(svc("dataPackages.service"));
  const dataSyncAccess = require(svc("dataSyncAccess.service"));
  const packageGeo = require(svc("packageGeo.service"));
  const realList = dataPackagesSvc.listDataPackages;
  const pkgRow = (hash, filename) => ({
    hash,
    filename,
    name: filename,
    keywords: ["DP"],
    portalKind: "data_package",
    groups: ["tak_Alpha"],
  });
  dataPackagesSvc.listDataPackages = async () => ({
    items: [pkgRow("aaa111", "alpha-plan.zip")],
  });
  const admin = { username: "root", isGlobalAdmin: true, groups: [] };
  // Global admin = unscoped list, so any listed hash passes and unlisted ones don't.
  await dataSyncAccess.assertDataPackageAllowed(admin, "AAA111");
  await assert.rejects(
    () => dataSyncAccess.assertDataPackageAllowed(admin, "zzz999"),
    (e) => e.code === "FORBIDDEN",
    "a hash the user cannot see is refused (was: first visible row granted it)"
  );
  await assert.rejects(
    () => dataSyncAccess.assertDataPackageAllowed(admin, "zzz999", { fileName: "alpha-plan.zip" }),
    (e) => e.code === "FORBIDDEN",
    "a visible package's name cannot unlock a different hash"
  );
  dataPackagesSvc.listDataPackages = realList;

  // listMapPackages lists only the rows it is given.
  const listed = await packageGeo.listMapPackages({ items: [] });
  assert.deepStrictEqual(listed, [], "map package list uses the caller's filtered rows");

  // ---- markerVisible: selected/locked never bypass access scope ----
  const mapRender = require(svc("mapRender.service"));
  const bravo = { uid: "b1", callsign: "B", groups: ["tak_Bravo"], lat: 1, lon: 1 };
  const scope = new Set(["alpha"]);
  assert.strictEqual(
    mapRender.markerVisible(bravo, { scopeChannelKeys: scope, selectedUid: "b1" }),
    false,
    "selected uid outside the viewer's channels stays hidden"
  );
  assert.strictEqual(
    mapRender.markerVisible(bravo, { scopeChannelKeys: scope, lockedUid: "b1" }),
    false,
    "locked uid outside the viewer's channels stays hidden"
  );
  const alpha = { uid: "a1", callsign: "Alpha 1", groups: ["tak_Alpha"], lat: 1, lon: 1 };
  assert.strictEqual(
    mapRender.markerVisible(alpha, {
      scopeChannelKeys: scope,
      enabledChannelKeys: new Set(),
      selectedUid: "a1",
    }),
    true,
    "selected in-scope marker still shows with its channel toggled off"
  );

  // ---- map.routes wiring, with TAK-facing services stubbed ----
  const mapMeta = require(svc("mapMeta.service"));
  mapMeta.resolveAllowedChannelKeysForUser = (_u, _g, scoped) =>
    scoped ? new Set(["alpha"]) : null;

  const markers = [alpha, bravo, { uid: "b2", callsign: "Alpha Bravo", groups: ["tak_Bravo"] }];
  const shapes = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { uid: "s1", channelKeys: "alpha" } },
      { type: "Feature", properties: { uid: "s2", channelKeys: "bravo" } },
    ],
  };
  const stub = (name, exports) => {
    const file = require.resolve(svc(name));
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
  };
  stub("cotStream.service", {
    ensureBridgeStarted() {},
    refreshAllMarkerIcons() {},
    getMarkerList: () => markers,
    getMarkerByUid: (uid) => markers.find((m) => m.uid === uid) || null,
    findMarkersByCallsign: (cs) => markers.filter((m) => m.callsign === cs),
    getMarkerRawCot: (uid) => ({ uid, xml: "<event/>" }),
    getMarkerRevision: () => 1,
    getStateSnapshot: () => ({ ok: true, markerCount: markers.length, liveShapes: shapes }),
  });
  stub("mapIcon.service", { ensureIconsets: () => Promise.resolve(), getStatus: () => ({}) });
  stub("geocode.service", {
    geocodeSearch: () => Promise.resolve({ results: [{}] }),
  });
  const pkgCalls = [];
  stub("packageGeo.service", {
    listMapPackages: async (opts) => (opts.items || []).map((p) => ({ hash: p.hash })),
    getPackageGeoJson: async (h) => (pkgCalls.push(h), { type: "FeatureCollection", features: [] }),
    getPackageCotRaw: async (h) => (pkgCalls.push(h), "<event/>"),
    getPackageRasterPng: async (h) => (pkgCalls.push(h), { buffer: Buffer.alloc(1) }),
  });
  // The map scopes packages by the viewer's channels ("alpha" above), not by the
  // Data Packages page's agency scope. "agencyonly" is in the member's agency but
  // not one of their channels; the agency-scoped helpers would let it through.
  const mapPkg = (hash, groups) => ({ ...pkgRow(hash, hash + ".zip"), groups });
  dataPackagesSvc.listDataPackages = async () => ({
    items: [
      mapPkg("good", ["tak_Alpha"]),
      mapPkg("goodread", ["tak_Alpha_READ"]),
      mapPkg("secret", ["tak_Bravo"]),
      mapPkg("agencyonly", ["tak_Charlie"]),
      mapPkg("nogroups", []),
    ],
  });
  dataSyncAccess.listDataPackagesForUser = async () => ({
    items: [{ hash: "good" }, { hash: "agencyonly" }],
  });
  dataSyncAccess.assertDataPackageAllowed = async () => {};
  const realDownload = dataPackagesSvc.downloadDataPackageStream;
  dataPackagesSvc.downloadDataPackageStream = async (h) => {
    pkgCalls.push(h);
    return { status: 500, data: { on: (ev, fn) => ev === "end" && setImmediate(fn) }, headers: {} };
  };

  const router = require(path.join(root, "routes", "map.routes.js"));

  async function call(method, routePath, user, { params = {}, query = {} } = {}) {
    const layer = router.stack.find(
      (l) => l.route && l.route.path === routePath && l.route.methods[method]
    );
    assert.ok(layer, "route exists: " + method + " " + routePath);
    const req = { authentikUser: user, params, query, headers: {}, get: () => "" };
    const res = {
      statusCode: 200,
      body: undefined,
      headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k] = v; },
      type() { return this; },
      json(b) { this.body = b; return this; },
      send(b) { this.body = b; return this; },
      end() { return this; },
    };
    for (const h of layer.route.stack.map((s) => s.handle)) {
      let nextCalled = false;
      await h(req, res, () => { nextCalled = true; });
      if (!nextCalled) break;
    }
    return res;
  }

  const member = { username: "deputy", isGlobalAdmin: false, groups: ["tak_Alpha"] };

  // /cot-raw
  assert.strictEqual((await call("get", "/cot-raw", member, { query: { uid: "a1" } })).statusCode, 200);
  assert.strictEqual(
    (await call("get", "/cot-raw", member, { query: { uid: "b1" } })).statusCode,
    404,
    "/cot-raw refuses an out-of-scope uid like a missing one"
  );
  const byCs = await call("get", "/cot-raw", member, { query: { callsign: "alpha" } });
  assert.strictEqual(byCs.statusCode, 200, "callsign search only matches in-scope markers");
  assert.strictEqual(JSON.parse(byCs.body).uid, "a1");
  assert.strictEqual((await call("get", "/cot-raw", admin, { query: { uid: "b1" } })).statusCode, 200);

  // /state
  const st = await call("get", "/state", member);
  assert.deepStrictEqual(
    st.body.liveShapes.features.map((f) => f.properties.uid),
    ["s1"],
    "/state liveShapes are scoped"
  );
  assert.strictEqual(st.body.markerCount, 1, "/state markerCount counts only visible markers");
  const stAdmin = await call("get", "/state", admin);
  assert.strictEqual(stAdmin.body.liveShapes.features.length, 2);

  // /packages*
  const list = await call("get", "/packages", member);
  assert.deepStrictEqual(
    list.body.packages.map((p) => p.hash),
    ["good", "goodread"],
    "package list is scoped to the member's channels, not their agency"
  );
  const adminList = await call("get", "/packages", admin);
  assert.deepStrictEqual(
    adminList.body.packages.map((p) => p.hash),
    ["good", "goodread", "secret", "agencyonly", "nogroups"],
    "global admin sees every data package"
  );
  const realScope = mapMeta.resolveAllowedChannelKeysForUser;
  mapMeta.resolveAllowedChannelKeysForUser = (_u, _g, scoped) => (scoped ? new Set() : null);
  const noChannels = await call("get", "/packages", { username: "x", isGlobalAdmin: false, groups: [] });
  assert.deepStrictEqual(noChannels.body.packages, [], "a member with no channels sees no packages");
  mapMeta.resolveAllowedChannelKeysForUser = realScope;
  for (const [routePath, params] of [
    ["/packages/:hash/geojson", { hash: "agencyonly" }],
    ["/packages/:hash/geojson", { hash: "secret" }],
    ["/packages/:hash/cot-raw", { hash: "secret" }],
    ["/packages/:hash/raster/:entryHash", { hash: "secret", entryHash: "e1" }],
    ["/packages/:hash/download", { hash: "secret" }],
  ]) {
    pkgCalls.length = 0;
    const r = await call("get", routePath, member, { params, query: { uid: "u1" } });
    assert.strictEqual(r.statusCode, 403, routePath + " refuses a package outside the user's groups");
    assert.deepStrictEqual(pkgCalls, [], routePath + " never fetches the refused package");
  }
  const okGeo = await call("get", "/packages/:hash/geojson", member, { params: { hash: "good" } });
  assert.strictEqual(okGeo.statusCode, 200, "allowed package still loads");
  const adminGeo = await call("get", "/packages/:hash/geojson", admin, { params: { hash: "secret" } });
  assert.strictEqual(adminGeo.statusCode, 200, "global admin is unscoped");

  // /missions*: Data Sync missions follow the viewer's channels, not their agency.
  // "agencyMission" is on an agency channel the member isn't in (was visible before).
  const dataSyncSvc = require(svc("dataSync.service"));
  const realListMissions = dataSyncSvc.listMissions;
  const realGetMission = dataSyncSvc.getMission;
  const missions = [
    { name: "alphaMission", groups: ["tak_Alpha"] },
    { name: "sharedMission", groups: ["tak_Alpha", "tak_Bravo"] },
    { name: "bravoMission", groups: ["tak_Bravo"] },
    { name: "agencyMission", groups: ["tak_Charlie"] },
    { name: "noGroups", groups: [] },
    { name: "oldAlpha", groups: ["tak_Alpha"], keywords: ["ARCHIVED_MISSION"] },
    { name: "oldAlpha2", groups: ["tak_Alpha"], keywords: "foo, archived_mission" },
  ];
  dataSyncSvc.listMissions = async () => ({ data: missions });
  dataSyncSvc.getMission = async (n) => ({ data: [missions.find((m) => m.name === n)] });
  dataSyncAccess.getAllowedCanonicalKeySet = async () => new Set(["alpha", "charlie"]);
  const mList = await call("get", "/missions", member);
  assert.deepStrictEqual(
    mList.body.missions.map((m) => m.name),
    ["alphaMission", "sharedMission"],
    "mission list is scoped to the member's channels (any group) and hides archived missions"
  );
  const adminMissions = await call("get", "/missions", admin);
  assert.deepStrictEqual(
    adminMissions.body.missions.map((m) => m.name),
    ["alphaMission", "sharedMission", "bravoMission", "agencyMission"],
    "global admin sees every active mission that has groups"
  );
  for (const name of ["agencyMission", "bravoMission"]) {
    const r = await call("get", "/missions/:missionName", member, { params: { missionName: name } });
    assert.strictEqual(r.statusCode, 403, name + " is refused outside the member's channels");
  }
  const okMission = await call("get", "/missions/:missionName", member, {
    params: { missionName: "sharedMission" },
  });
  assert.strictEqual(okMission.statusCode, 200, "a mission on one of the member's channels opens");
  dataSyncSvc.listMissions = realListMissions;
  dataSyncSvc.getMission = realGetMission;

  // /debug/*
  assert.strictEqual((await call("get", "/debug/render-stats", member)).statusCode, 403);
  assert.strictEqual((await call("get", "/debug/icon", member, { query: { uid: "b1" } })).statusCode, 403);
  assert.strictEqual((await call("get", "/debug/render-stats", admin)).statusCode, 200);

  dataPackagesSvc.downloadDataPackageStream = realDownload;
  console.log("mapScopeLeaks ok");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
