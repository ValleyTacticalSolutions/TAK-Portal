"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const marketplace = require("../services/cloudtakMarketplace.service");
const ssh = require("../services/cloudtakMarketplace.ssh");

const RATE = "Docker Hub is limiting pulls from this address, try again later.";
assert.strictEqual(marketplace.DOCKER_HUB_RATE_LIMIT_MESSAGE, RATE);
assert.ok(ssh.SSH_PTY_COLS >= 512, "pty must be wide enough to keep the HTTP status");

const head =
  'failed to copy: httpReadSeeker: failed open: failed to do request: Get "https://registry-1.docker.io/v2/postgis/postgis/blobs/sha256/';
const long503 = `${head}${"a".repeat(360)}": 503 Service Unavailable`;
assert.ok(long503.length > 400, "fixture must be past the old 400-char skip");
assert.ok(long503.indexOf("503") > 220, "status must sit past the old 220-char clip");

const summary503 = marketplace.summarizeCommandError(`ERROR: process failed\n${long503}`);
assert.strictEqual(summary503, long503);
assert.ok(!summary503.endsWith("..."));

const long429 = `${head}${"b".repeat(240)}": 429 Too Many Requests`;
assert.ok(long429.indexOf("429") > 220);
assert.strictEqual(marketplace.summarizeCommandError(long429), RATE);
const logged429 = marketplace.pullFailureLogLines(long429);
assert.ok(logged429.some((line) => line.includes("429 Too Many Requests") && line.length > 220));

const wrapped = [
  "failed to copy: unexpected status from HEAD request to https://registry-1.docker.io/v2/postgis/postgis/manifests/16-3.4",
  "503 Service Unavailable",
].join("\n");
assert.strictEqual(marketplace.classifyDockerPullFailure(wrapped), "transient");
const wrappedSummary = marketplace.summarizeCommandError(wrapped);
assert.match(wrappedSummary, /registry-1\.docker\.io/);
assert.match(wrappedSummary, /503 Service Unavailable/);

assert.strictEqual(
  marketplace.classifyDockerPullFailure(
    'failed to copy: Get "https://registry-1.docker.io/v2/blobs/sha256:abc429def": unexpected EOF'
  ),
  "transient"
);
assert.strictEqual(
  marketplace.classifyDockerPullFailure(
    "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable"
  ),
  "transient"
);
assert.strictEqual(
  marketplace.classifyDockerPullFailure(
    "npm ERR! 503 Service Unavailable - GET https://registry.npmjs.org/@scope/pkg/-/pkg-1.0.0.tgz"
  ),
  "other"
);
assert.strictEqual(
  marketplace.classifyDockerPullFailure(
    "unexpected status from HEAD request to https://registry-1.docker.io/v2/postgis/postgis/manifests/16-3.4: 404 Not Found"
  ),
  "other"
);
assert.strictEqual(
  marketplace.summarizeCommandError("service \"cloudtak-print\" depends on undefined service \"cloudtak-store\": invalid compose project"),
  "service \"cloudtak-print\" depends on undefined service \"cloudtak-store\": invalid compose project"
);

const rebuild = marketplace.rebuildRemoteScript("/root/CloudTAK", "api");
assert.match(rebuild, /docker_compose_with_pull_retry docker compose --progress=plain/);
assert.match(rebuild, /stdbuf -oL -eL tee/);
assert.match(rebuild, /Docker Hub is limiting pulls from this address, try again later\./);

const install = marketplace.installRemoteScript("/root/CloudTAK", {
  id: "search-containment",
  repo: "https://github.com/clptak/cloudtak-plugin-search-containment.git",
  ref: "main",
  web: { dest: "search-containment", source: "." },
});
assert.match(install, /docker_compose_with_pull_retry docker compose --progress=plain/);

const helper = fs.readFileSync(path.join(__dirname, "..", "host-helpers", "marketplace-helper"), "utf8");
const rebuildFn = helper.slice(helper.indexOf("cmd_rebuild()"), helper.indexOf("cmd_write_caddy_route"));
assert.match(rebuildFn, /docker_compose_with_pull_retry docker compose --progress=plain "\$\{args\[@\]\}" build --no-cache/);
assert.match(rebuildFn, /docker_compose_with_pull_retry docker compose --progress=plain "\$\{args\[@\]\}" up -d --force-recreate/);
assert.doesNotMatch(rebuildFn, /\| stdbuf -oL -eL cat/);

function runRetry(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-pull-retry-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const attempts = path.join(dir, "attempts");
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/bash
n=0
if [ -f ${JSON.stringify(attempts)} ]; then n=$(cat ${JSON.stringify(attempts)}); fi
n=$((n + 1))
printf '%s\\n' "$n" > ${JSON.stringify(attempts)}
mode=${JSON.stringify(mode)}
if [ "$mode" = ratelimit ]; then
  echo '${head.replace(/'/g, "'\\''")}${"c".repeat(80)}": 429 Too Many Requests'
  exit 1
fi
if [ "$mode" = eof ]; then
  if [ "$n" -lt 3 ]; then
    echo 'failed to copy: httpReadSeeker: failed open: unexpected EOF'
    exit 1
  fi
  echo pulled
  exit 0
fi
if [ "$mode" = always502 ]; then
  echo 'failed to copy: unexpected status from HEAD request to https://registry-1.docker.io/v2/postgis/postgis/manifests/16-3.4: 502 Bad Gateway'
  exit 1
fi
if [ "$mode" = daemon503 ]; then
  if [ "$n" -lt 3 ]; then
    echo 'Error response from daemon: received unexpected HTTP status: 503 Service Unavailable'
    exit 1
  fi
  echo pulled
  exit 0
fi
if [ "$mode" = npm503 ]; then
  echo 'npm ERR! 503 Service Unavailable - GET https://registry.npmjs.org/@scope/pkg/-/pkg-1.0.0.tgz'
  exit 1
fi
echo 'service "postgis" depends on undefined service "missing": invalid compose project'
exit 1
`,
    { mode: 0o755 }
  );
  const blockStart = helper.indexOf("# BEGIN docker_pull_retry");
  const blockEnd = helper.indexOf("# END docker_pull_retry");
  assert.ok(blockStart >= 0 && blockEnd > blockStart);
  const script = path.join(dir, "run.sh");
  fs.writeFileSync(
    script,
    [
      "#!/bin/bash",
      "set -euo pipefail",
      helper.slice(blockStart, blockEnd + "# END docker_pull_retry".length),
      "export DOCKER_PULL_RETRY_SLEEP=0",
      `export PATH=${JSON.stringify(bin)}:$PATH`,
      "if docker_compose_with_pull_retry docker compose pull postgis; then",
      "  printf '%s\\n' OK",
      "else",
      "  printf '%s\\n' FAIL",
      "fi",
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  const result = spawnSync("bash", [script], { encoding: "utf8" });
  const count = Number(fs.readFileSync(attempts, "utf8").trim());
  fs.rmSync(dir, { recursive: true, force: true });
  return {
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    count,
  };
}

const limited = runRetry("ratelimit");
assert.strictEqual(limited.status, 0, limited.stderr);
assert.match(limited.stdout, /FAIL/);
assert.match(limited.stderr, new RegExp(RATE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
assert.strictEqual(limited.count, 1, "a 429 must not be retried");

const dropped = runRetry("eof");
assert.strictEqual(dropped.status, 0, dropped.stderr);
assert.match(dropped.stdout, /OK/);
assert.match(dropped.stdout, /pulled/);
assert.match(dropped.stderr, /retrying \(attempt 1 of 3\)/);
assert.match(dropped.stderr, /retrying \(attempt 2 of 3\)/);
assert.strictEqual(dropped.count, 3, "a dropped layer is retried twice");

const gateway = runRetry("always502");
assert.strictEqual(gateway.status, 0, gateway.stderr);
assert.match(gateway.stdout, /FAIL/);
assert.match(gateway.stdout, /502 Bad Gateway/);
assert.doesNotMatch(gateway.stderr, /limiting pulls/);
assert.strictEqual(gateway.count, 3, "a Hub 5xx is retried twice");

const daemon503 = runRetry("daemon503");
assert.strictEqual(daemon503.status, 0, daemon503.stderr);
assert.match(daemon503.stdout, /OK/);
assert.match(daemon503.stdout, /pulled/);
assert.match(daemon503.stderr, /retrying \(attempt 1 of 3\)/);
assert.match(daemon503.stderr, /retrying \(attempt 2 of 3\)/);
assert.strictEqual(daemon503.count, 3, "daemon HTTP 503 wording is retried twice");

const npm503 = runRetry("npm503");
assert.strictEqual(npm503.status, 0, npm503.stderr);
assert.match(npm503.stdout, /FAIL/);
assert.match(npm503.stdout, /registry\.npmjs\.org/);
assert.doesNotMatch(npm503.stderr, /retrying/);
assert.strictEqual(npm503.count, 1, "an npm registry 503 is not a Docker pull retry");

const compose = runRetry("other");
assert.strictEqual(compose.status, 0, compose.stderr);
assert.match(compose.stdout, /FAIL/);
assert.match(compose.stdout, /invalid compose project/);
assert.doesNotMatch(compose.stderr, /limiting pulls/);
assert.strictEqual(compose.count, 1, "a compose error is not a pull retry");

// ---- #275: CloudTAK's data.zip is fetched with retries before the build ----
// Paths reach bash as /c/... on Windows (Git Bash).
function toBashPath(p) {
  if (process.platform !== "win32") return p;
  return p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, "/");
}

const CT_DOCKERFILE = [
  "FROM node:22-alpine AS data",
  "ARG DATA_SOURCE_URL=https://example.invalid/CloudTAK-Data/v1.3.0.zip",
  "ARG USE_LOCAL_ZIP=false",
  "WORKDIR /tmp/data",
  "COPY api/data.zip* ./",
  'RUN if [ "$USE_LOCAL_ZIP" != "true" ]; then wget -O data.zip "$DATA_SOURCE_URL"; fi && unzip -q data.zip',
  "",
].join("\n");

// curlMode: "flaky" (fails twice, then a zip), "down" (always fails), "html" (200 but not a zip).
function runDataZipRebuild({ curlMode = "flaky", dockerfile = CT_DOCKERFILE, overlay = "", operatorZip = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak-data-zip-"));
  const bin = path.join(dir, "bin");
  const ct = path.join(dir, "CloudTAK");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(ct, "api"), { recursive: true });
  fs.writeFileSync(path.join(ct, "api", "package.json"), "{}\n");
  fs.writeFileSync(path.join(ct, "Dockerfile"), dockerfile);
  fs.writeFileSync(path.join(ct, "docker-compose.yml"), "services:\n  api:\n    build: .\n");
  if (overlay) {
    fs.writeFileSync(path.join(ct, "docker-compose.marketplace.yml"), overlay);
  }
  if (operatorZip) fs.writeFileSync(path.join(ct, "api", "data.zip"), "PKoperator");
  const curlCount = path.join(dir, "curl-count");
  const buildLog = path.join(dir, "build-log");
  fs.writeFileSync(
    path.join(bin, "curl"),
    `#!/bin/bash
n=0
if [ -f "${toBashPath(curlCount)}" ]; then n=$(cat "${toBashPath(curlCount)}"); fi
n=$((n + 1))
printf '%s\\n' "$n" > "${toBashPath(curlCount)}"
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift; fi
  shift
done
case "${curlMode}" in
  flaky) if [ "$n" -lt 3 ]; then echo "curl: (56) Recv failure: Connection reset by peer" >&2; exit 56; fi
         printf 'PKzipdata' > "$out" ;;
  html) printf '<html>rate limited</html>' > "$out" ;;
  *) echo "curl: (6) Could not resolve host" >&2; exit 6 ;;
esac
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/bash
case " $* " in
  *" build "*)
    {
      echo "ARGS: $*"
      if [ -f api/data.zip ]; then echo "ZIP: $(cat api/data.zip)"; else echo "ZIP: none"; fi
    } >> "${toBashPath(buildLog)}"
    ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  const result = spawnSync("bash", [path.join(__dirname, "..", "host-helpers", "marketplace-helper"), "rebuild", toBashPath(ct), "api"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CTAK_DATA_ZIP_RETRY_SLEEP: "0" },
  });
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
  const out = {
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    curls: Number(read(curlCount).trim() || 0),
    build: read(buildLog),
    leftZip: fs.existsSync(path.join(ct, "api", "data.zip")) ? read(path.join(ct, "api", "data.zip")) : null,
    leftMark: fs.existsSync(path.join(ct, "api", ".data.zip.marketplace")),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

{
  // A dropped download is retried, the build uses the local zip, and the zip is removed after.
  const flaky = runDataZipRebuild({ curlMode: "flaky" });
  assert.strictEqual(flaky.status, 0, flaky.stderr);
  assert.match(flaky.stdout, /REBUILD_OK/);
  assert.strictEqual(flaky.curls, 3, "a dropped data.zip download is retried");
  assert.match(flaky.stderr, /data\.zip download failed; retrying \(attempt 1 of 4\)/);
  assert.match(flaky.build, /build --no-cache --build-arg USE_LOCAL_ZIP=true api/);
  assert.match(flaky.build, /ZIP: PKzipdata/, "the zip is in the build context during the build");
  assert.strictEqual(flaky.leftZip, null, "the downloaded data.zip is removed after the build");
  assert.strictEqual(flaky.leftMark, false);

  // Still down after every try: the build runs as before and downloads it itself.
  const down = runDataZipRebuild({ curlMode: "down" });
  assert.strictEqual(down.status, 0, down.stderr);
  assert.strictEqual(down.curls, 4);
  assert.match(down.stderr, /failed 4 times; the build will try it once more/);
  assert.doesNotMatch(down.build, /USE_LOCAL_ZIP/);
  assert.match(down.build, /ZIP: none/);

  // An error page is not a zip.
  const html = runDataZipRebuild({ curlMode: "html" });
  assert.strictEqual(html.curls, 4);
  assert.doesNotMatch(html.build, /USE_LOCAL_ZIP/);
  assert.strictEqual(html.leftZip, null);

  // The operator's own api/data.zip is never downloaded over or removed.
  const operator = runDataZipRebuild({ operatorZip: true });
  assert.strictEqual(operator.status, 0, operator.stderr);
  assert.strictEqual(operator.curls, 0);
  assert.doesNotMatch(operator.build, /USE_LOCAL_ZIP/);
  assert.strictEqual(operator.leftZip, "PKoperator");

  // An overlay that sets the data build args itself is left alone.
  const overlay = runDataZipRebuild({
    overlay: "services:\n  api:\n    build:\n      args:\n        USE_LOCAL_ZIP: 'true'\n",
  });
  assert.strictEqual(overlay.curls, 0);
  assert.doesNotMatch(overlay.build, /--build-arg USE_LOCAL_ZIP/);

  // An older CloudTAK without the USE_LOCAL_ZIP switch builds as before.
  const older = runDataZipRebuild({ dockerfile: "FROM node:22-alpine\nRUN wget -O data.zip https://example.invalid/x.zip\n" });
  assert.strictEqual(older.status, 0, older.stderr);
  assert.strictEqual(older.curls, 0);
  assert.match(older.build, /build --no-cache api/);
}

// The SSH fallback rebuild (no helper) uses the same prefetch and cleanup.
assert.match(rebuild, /cloudtak_data_zip_prefetch "\$CT" "\$\{COMPOSE_ARGS\[@\]\}"/);
assert.match(rebuild, /build --no-cache \$\{CTAK_DATA_ZIP_ARGS\[@\]\+"\$\{CTAK_DATA_ZIP_ARGS\[@\]\}"\} "\$SVC"/);
assert.ok(
  rebuild.lastIndexOf('cloudtak_data_zip_cleanup "$CT"') > rebuild.indexOf("build --no-cache ${CTAK_DATA_ZIP_ARGS"),
  "fallback removes the zip after the build"
);
const fallbackSyntax = spawnSync("bash", ["-n"], { input: rebuild, encoding: "utf8" });
assert.strictEqual(fallbackSyntax.status, 0, fallbackSyntax.stderr);

console.log("dockerPullRetry tests passed");
