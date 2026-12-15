/**
 * Proof: data package upload must pass Marti `Groups` query params so TAK does
 * not assign every group from the uploading certificate.
 */
const assert = require("assert");
const dataPackagesSvc = require("../services/dataPackages.service");

const {
  buildMissionUploadParams,
  normalizeGroupsList,
  groupsMetadataValue,
  metadataStringPutConfig,
  parseExpirationMillis,
  pickPackageRecord,
  packageNamesEqual,
  planContentAddressedDelete,
} = dataPackagesSvc;

assert.deepStrictEqual(normalizeGroupsList([" FL Interop ", "", "DAVIS Main"]), [
  "FL Interop",
  "DAVIS Main",
]);
assert.deepStrictEqual(normalizeGroupsList('["FL Interop","DAVIS Main"]'), [
  "FL Interop",
  "DAVIS Main",
]);
assert.strictEqual(groupsMetadataValue(["FL Interop", "DAVIS Main"]), "FL Interop,DAVIS Main");

const params = buildMissionUploadParams({
  hash: "abc123",
  filename: "TDOT Cameras - Chattanooga",
  creatorUid: "admin",
  groups: ["FL Interop", "DAVIS Main"],
  keywords: ["missionpackage", "alpha"],
  mimetype: "application/zip",
});

assert.ok(params instanceof URLSearchParams, "missionupload params should be URLSearchParams");
assert.strictEqual(params.get("hash"), "abc123");
assert.strictEqual(params.get("filename"), "TDOT Cameras - Chattanooga");
assert.strictEqual(params.get("creatorUid"), "admin");
assert.strictEqual(params.get("mimetype"), "application/zip");

const keywords = params.getAll("keyword");
assert.deepStrictEqual(keywords, ["missionpackage", "alpha"]);

const groups = params.getAll("Groups");
assert.deepStrictEqual(
  groups,
  ["FL Interop", "DAVIS Main"],
  "Groups must be repeated query params (capital G)"
);
assert.strictEqual(params.getAll("groups").length, 0, "must not use lowercase groups");

const qs = params.toString();
assert.ok(
  qs.includes("Groups=FL+Interop") || qs.includes("Groups=FL%20Interop"),
  "query string must include Groups=FL Interop"
);
assert.ok(qs.includes("Groups=DAVIS+Main") || qs.includes("Groups=DAVIS%20Main"));

// Without selected groups, still add missionpackage keyword and omit Groups.
const bare = buildMissionUploadParams({
  hash: "deadbeef",
  filename: "pack.zip",
  creatorUid: "",
});
assert.strictEqual(bare.get("creatorUid"), "tak-portal");
assert.deepStrictEqual(bare.getAll("keyword"), ["missionpackage"]);
assert.strictEqual(bare.getAll("Groups").length, 0);

// #285: TAK 5.8 ESAPI-validates the raw body and rejects a JSON-quoted value.
const putCfg = metadataStringPutConfig();
assert.match(putCfg.headers["Content-Type"], /^text\/plain/);
for (const v of ["FL Interop", "FL Interop,DAVIS Main", "Some Package Title"]) {
  assert.strictEqual(putCfg.transformRequest[0](v), v, "string metadata body must be sent raw, unquoted");
}

async function putMetadataStringChecks() {
  const { putMetadataString, updateDataPackageMetadata } = dataPackagesSvc;
  const httpErr = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
  const fakeClient = (failPlainWith, failJson) => {
    const calls = [];
    return {
      calls,
      async put(url, body, cfg) {
        const wire = cfg.transformRequest[0](body);
        const type = cfg.headers["Content-Type"];
        calls.push({ url, wire, type });
        if (/^text\/plain/.test(type) && failPlainWith) throw httpErr(failPlainWith);
        if (/json/.test(type) && failJson) throw httpErr(500);
        return { status: 200 };
      },
    };
  };

  const ok = fakeClient();
  await putMetadataString(ok, "abcdef12", "tool", "private");
  assert.strictEqual(ok.calls.length, 1);
  assert.strictEqual(ok.calls[0].url, "/Marti/api/sync/metadata/abcdef12/tool");
  assert.strictEqual(ok.calls[0].wire, "private", "tool goes out without quotes");

  const old = fakeClient(415);
  await putMetadataString(old, "abcdef12", "tool", "private");
  assert.strictEqual(old.calls.length, 2, "falls back to JSON form when TAK refuses plain text");
  assert.strictEqual(old.calls[1].wire, '"private"');

  const auth = fakeClient(403);
  await assert.rejects(putMetadataString(auth, "abcdef12", "tool", "private"), /HTTP 403/);
  assert.strictEqual(auth.calls.length, 1, "no retry on auth errors");

  const both = fakeClient(500, true);
  await assert.rejects(putMetadataString(both, "abcdef12", "tool", "private"), /HTTP 500/, "first error is thrown");
  await assert.rejects(putMetadataString(ok, "../x", "tool", "private"), /Invalid data package hash/);
  // TAK's metadata PUT answers 400 for groups/name: never send them there (#285).
  for (const field of ["groups", "name", "filename"]) {
    await assert.rejects(putMetadataString(ok, "abcdef12", field, "x"), /Invalid metadata field/);
  }
  assert.strictEqual(typeof updateDataPackageMetadata, "function");
}

const uploadSrc = require("fs").readFileSync(
  require("path").join(__dirname, "../services/dataPackages.service.js"),
  "utf8"
);
assert.ok(
  uploadSrc.includes("buildMissionUploadParams"),
  "uploadDataPackage must build missionupload params via helper"
);
assert.ok(
  uploadSrc.includes('params.append("Groups", group)'),
  "upload must append case-sensitive Groups params"
);

const routeSrc = require("fs").readFileSync(
  require("path").join(__dirname, "../routes/dataPackages.routes.js"),
  "utf8"
);
assert.ok(
  /uploadDataPackage\([\s\S]*groups/.test(routeSrc),
  "upload route must pass selected groups into uploadDataPackage"
);
assert.ok(
  !/metaPatch\.groups\s*=/.test(routeSrc),
  "upload route must not rely on post-upload groups metadata PATCH"
);

assert.strictEqual(parseExpirationMillis(""), null);
assert.strictEqual(parseExpirationMillis("none"), null);
assert.strictEqual(parseExpirationMillis("2027-09-10T19:08:00"), Date.parse("2027-09-10T19:08:00"));
assert.strictEqual(parseExpirationMillis(1700000000), 1700000000000);
assert.throws(() => parseExpirationMillis("not-a-date"), /invalid/i);

assert.ok(
  /expiration/.test(routeSrc) && /parseExpirationMillis/.test(routeSrc),
  "upload route must accept optional expiration"
);

const twinHash = "2a4590d7141026b5b3cde9dffd097f27c40fe4d2247b7844c35371679d40a661";
const twinRows = [
  {
    hash: twinHash,
    filename: "TDOT Cameras - Test",
    groups: "Hogwarts Co CAD_READ,MA - Test MA",
  },
  {
    hash: twinHash,
    filename: "TDOT Cameras - Chattanooga",
    groups: "Davis Main",
  },
];
assert.ok(packageNamesEqual("TDOT Cameras - Test", "TDOT Cameras - Test.zip"));
assert.strictEqual(
  pickPackageRecord(twinRows, { hash: twinHash, name: "TDOT Cameras - Chattanooga" }).filename,
  "TDOT Cameras - Chattanooga"
);
assert.strictEqual(
  pickPackageRecord(twinRows, { hash: twinHash, name: "TDOT Cameras - Test" }).groups,
  "Hogwarts Co CAD_READ,MA - Test MA"
);
assert.strictEqual(
  pickPackageRecord(twinRows, { hash: twinHash, name: "Missing Name" }),
  null,
  "named lookup must not fall back to a hash twin"
);
assert.strictEqual(
  pickPackageRecord(twinRows, { hash: twinHash }).filename,
  "TDOT Cameras - Test",
  "hash-only lookup may use first row"
);

const simplePlan = planContentAddressedDelete(twinRows, {
  hash: twinHash,
  name: "",
});
assert.strictEqual(simplePlan.mode, "simple");
assert.strictEqual(simplePlan.keep.length, 0);

const twinPlan = planContentAddressedDelete(twinRows, {
  hash: twinHash,
  name: "TDOT Cameras - Test",
});
assert.strictEqual(twinPlan.mode, "restore_siblings");
assert.strictEqual(twinPlan.keep.length, 1);
assert.strictEqual(twinPlan.keep[0].filename, "TDOT Cameras - Chattanooga");

const missingPlan = planContentAddressedDelete(twinRows, {
  hash: twinHash,
  name: "Does Not Exist",
});
assert.strictEqual(missingPlan.mode, "missing");

assert.ok(
  /deleteDataPackage\(hash,\s*\{\s*fileName/.test(routeSrc) ||
    /deleteDataPackage\(\s*hash,\s*\{\s*fileName/.test(routeSrc),
  "delete route must pass fileName so hash twins are preserved"
);

putMetadataStringChecks().then(
  () => console.log("dataPackages.uploadGroups.test.js: ok"),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
