const assert = require("assert");
const {
  looksLikeGeographicBounds,
  resolveRasterPlacement,
  boundsToImageCoordinates,
} = require("../services/missionRaster.service");

assert.strictEqual(looksLikeGeographicBounds([-85.3, 35.0, -85.1, 35.2]), true);
assert.strictEqual(looksLikeGeographicBounds([680000, 3880000, 690000, 3890000]), false);

(async function runTests() {
  const placement = await resolveRasterPlacement(
    {
      north: 35.2,
      south: 35.0,
      east: -85.1,
      west: -85.3,
    },
    null,
    { missionBbox: [-86, 34, -84, 36], featureBounds: [-87, 33, -83, 37] }
  );
  assert.strictEqual(placement.source, "entry-bounds");
  assert.deepStrictEqual(placement.bounds, [-85.3, 35.0, -85.1, 35.2]);

  const cornerPlacement = await resolveRasterPlacement(
    {
      upperLeft: { lat: 35.2, lon: -85.3 },
      upperRight: { lat: 35.2, lon: -85.1 },
      lowerRight: { lat: 35.0, lon: -85.1 },
      lowerLeft: { lat: 35.0, lon: -85.3 },
    },
    null,
    { missionBbox: [-86, 34, -84, 36] }
  );
  assert.strictEqual(cornerPlacement.source, "entry-corners");
  assert.strictEqual(cornerPlacement.coordinates.length, 4);

  const tiffMagic = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00]);
  const geotiffPlacement = await resolveRasterPlacement(
    { name: "overlay.tif" },
    tiffMagic,
    { missionBbox: [-86, 34, -84, 36], featureBounds: [-87, 33, -83, 37] }
  );
  assert.strictEqual(geotiffPlacement, null, "invalid geotiff should not use mission bbox");

  const pngPlacement = await resolveRasterPlacement(
    { name: "overlay.png" },
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    { missionBbox: [-85.3, 35.0, -85.1, 35.2] }
  );
  assert.strictEqual(pngPlacement, null, "image with no location data must not be placed on the map");

  const jpgPlacement = await resolveRasterPlacement(
    { name: "photo.jpg" },
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    { missionBbox: [-85.3, 35.0, -85.1, 35.2], featureBounds: [-86, 34, -84, 36] }
  );
  assert.strictEqual(jpgPlacement, null);

  // Image with its own corner/bounds metadata is still placed.
  const withBounds = await resolveRasterPlacement(
    { name: "overlay.png", north: 35.2, south: 35.0, east: -85.1, west: -85.3 },
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    {}
  );
  assert.strictEqual(withBounds.source, "entry-bounds");
  assert.deepStrictEqual(withBounds.coordinates, boundsToImageCoordinates([-85.3, 35.0, -85.1, 35.2]));

  // Client and server list non-geo images as attachments.
  const fs = require("fs");
  const path = require("path");
  const client = fs.readFileSync(path.join(__dirname, "../client/map/legacy/map-missions.js"), "utf8");
  assert.ok(client.includes("plainAttachments") && client.includes('kind: "attachment"'));
  const geo = fs.readFileSync(path.join(__dirname, "../services/missionGeo.service.js"), "utf8");
  assert.ok(geo.includes("attachments: plainAttachments"));

  console.log("missionRaster.test.js: all assertions passed");
})().catch(function (err) {
  console.error(err);
  process.exit(1);
});
