"use strict";

/**
 * Proof: Docker image build keeps map/prod-deps cacheable when only
 * non-map app sources change (the ~70s update bottleneck).
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
// Normalize CRLF so the line-anchored checks pass on Windows checkouts (core.autocrlf=true).
const readLf = (p) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const dockerfile = readLf(path.join(root, "Dockerfile"));
const dockerignore = readLf(path.join(root, ".dockerignore"));

assert.match(dockerfile, /AS map-build/);
assert.match(dockerfile, /AS prod-deps/);
assert.match(dockerfile, /npm run build:map/);
assert.match(dockerfile, /npm ci --omit=dev/);

// Map inputs must be copied before build:map, and full tree only in the final stage.
const mapBuildIdx = dockerfile.indexOf("AS map-build");
const buildMapIdx = dockerfile.indexOf("npm run build:map");
const prodDepsIdx = dockerfile.indexOf("AS prod-deps");
const finalCopyIdx = dockerfile.lastIndexOf("COPY . .");
assert.ok(mapBuildIdx >= 0 && buildMapIdx > mapBuildIdx, "build:map runs in map-build stage");
assert.ok(prodDepsIdx > buildMapIdx, "prod-deps stage follows map build");
assert.ok(finalCopyIdx > prodDepsIdx, "full COPY . . is only after cached stages");

// Map stage should not COPY the whole tree (that was the old cache-buster).
const mapStage = dockerfile.slice(mapBuildIdx, prodDepsIdx);
assert.doesNotMatch(mapStage, /COPY \. \./);
assert.match(mapStage, /COPY client\/map/);
assert.match(mapStage, /generate-map-app\.mjs/);
assert.match(mapStage, /build-map\.mjs/);

assert.match(dockerignore, /^node_modules$/m);
assert.match(dockerignore, /^\.git$/m);
assert.match(dockerignore, /^tests$/m);
assert.match(dockerignore, /public\/dist/);
assert.match(dockerignore, /client\/map\/ported/);

console.log("dockerBuildCache.test.js: ok");

// Security hardening (wave 6): pinned base, patched packages, no npm in the runtime image.
{
  const froms = dockerfile.split("\n").filter((l) => l.startsWith("FROM "));
  assert.strictEqual(froms.length, 3);
  for (const l of froms) assert.match(l, /^FROM node:26-alpine@sha256:[0-9a-f]{64}( AS \S+)?$/, `pinned by digest: ${l}`);
  // Node 26.15.1 (JSON.parse V8 use-after-free fix) multi-arch index, amd64 + arm64. Older digests must not return (#267).
  for (const l of froms) assert.ok(l.includes("@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33"), `Node 26.15.1 index: ${l}`);
  assert.ok(!dockerfile.includes("86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e"), "vulnerable Node 26.15.0 digest removed");
  assert.ok(!dockerfile.includes("6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5"), "old Node 26.13.1 digest removed");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.strictEqual(pkg.engines.node, ">=26");
  const finalStage = dockerfile.slice(dockerfile.lastIndexOf("FROM "));
  assert.match(finalStage, /apk upgrade --no-cache/);
  assert.match(finalStage, /rm -rf [^\n]*node_modules\/npm/);
  assert.match(finalStage, /node_modules\/corepack/);
  const dependabot = fs.readFileSync(path.join(root, ".github", "dependabot.yml"), "utf8");
  assert.match(dependabot, /package-ecosystem: docker/);
  assert.match(dependabot, /package-ecosystem: github-actions/);
}
