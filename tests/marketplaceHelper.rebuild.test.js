"use strict";

// cmd_rebuild must stop when COMPOSE_FILE has a missing/rejected entry. Before the fix the
// failure happened inside a process substitution (exit status ignored), so docker ran with
// only the files listed before the bad one and the job still printed REBUILD_OK.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

if (process.platform === "win32") {
  console.log("marketplaceHelper.rebuild tests skipped (POSIX only)");
  process.exit(0);
}

const helper = path.join(__dirname, "..", "host-helpers", "marketplace-helper");

function setup(dotenv) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mh-rebuild-")));
  const ct = path.join(tmp, "CloudTAK");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(path.join(ct, "api"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(ct, "api", "package.json"), "{}");
  fs.writeFileSync(path.join(ct, "a.yml"), "services: {}\n");
  if (dotenv !== null) fs.writeFileSync(path.join(ct, ".env"), dotenv);
  const log = path.join(tmp, "docker.log");
  fs.writeFileSync(path.join(bin, "docker"), `#!/bin/bash\necho "$@" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return { tmp, ct, bin, log };
}
const rebuild = (t) =>
  spawnSync("bash", [helper, "rebuild", t.ct], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${t.bin}:${process.env.PATH}` },
  });

// A bad later entry stops the rebuild: no docker call, no REBUILD_OK.
{
  const t = setup("COMPOSE_FILE=a.yml:missing.yml\n");
  const r = rebuild(t);
  assert.notStrictEqual(r.status, 0, "bad COMPOSE_FILE entry fails the rebuild");
  assert.doesNotMatch(r.stdout, /REBUILD_OK/);
  assert.match(r.stderr, /COMPOSE_FILE entry missing: missing\.yml|invalid COMPOSE_FILE entry/);
  assert.ok(!fs.existsSync(t.log), "docker was never run with a partial file list");
  fs.rmSync(t.tmp, { recursive: true, force: true });
}

// No compose file at all also fails instead of using compose's default lookup.
{
  const t = setup(null);
  const r = rebuild(t);
  assert.notStrictEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /REBUILD_OK/);
  assert.ok(!fs.existsSync(t.log));
  fs.rmSync(t.tmp, { recursive: true, force: true });
}

// A good list still rebuilds with every file.
{
  const t = setup("COMPOSE_FILE=a.yml\n");
  const r = rebuild(t);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /REBUILD_OK/);
  assert.match(fs.readFileSync(t.log, "utf8"), /-f a\.yml build/);
  fs.rmSync(t.tmp, { recursive: true, force: true });
}
console.log("marketplaceHelper.rebuild tests passed");
