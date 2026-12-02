"use strict";

// The marketplace helper runs as root on a checkout the portal user owns. A link planted
// anywhere in that checkout must never send rm / tar / chown outside it, and git must never
// run as root inside a repo someone else owns.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

if (process.platform === "win32") {
  console.log("marketplaceHelper.paths tests skipped (symlinks need POSIX)");
  process.exit(0);
}

const helper = path.join(__dirname, "..", "host-helpers", "marketplace-helper");
const helperSrc = fs.readFileSync(helper, "utf8");
const run = (...args) => spawnSync("bash", [helper, ...args], { encoding: "utf8" });
const user = spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim();
const group = spawnSync("id", ["-gn"], { encoding: "utf8" }).stdout.trim();

function makeTree() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mh-paths-")));
  const ct = path.join(tmp, "CloudTAK");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(path.join(ct, "api"), { recursive: true });
  fs.writeFileSync(path.join(ct, "api", "package.json"), "{}");
  fs.mkdirSync(path.join(outside, "victim"), { recursive: true });
  fs.writeFileSync(path.join(outside, "victim", "keep.txt"), "x");
  fs.mkdirSync(path.join(ct, "app"), { recursive: true });
  return { tmp, ct, outside };
}

// rm-plugin: a linked plugins folder is refused, nothing outside is deleted.
{
  const { tmp, ct, outside } = makeTree();
  fs.symlinkSync(outside, path.join(ct, "app", "plugins"));
  const r = run("rm-plugin", ct, "victim");
  assert.notStrictEqual(r.status, 0, "linked plugins folder is refused");
  assert.match(r.stderr, /refusing .*app\/plugins\/victim: a folder on its path is a link/);
  assert.ok(fs.existsSync(path.join(outside, "victim", "keep.txt")), "target outside the checkout survives");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// rm-plugin: a linked parent higher up (app -> outside) is refused too.
{
  const { tmp, ct, outside } = makeTree();
  fs.rmSync(path.join(ct, "app"), { recursive: true });
  fs.mkdirSync(path.join(outside, "plugins", "victim"), { recursive: true });
  fs.symlinkSync(outside, path.join(ct, "app"));
  const r = run("rm-plugin", ct, "victim");
  assert.notStrictEqual(r.status, 0);
  assert.ok(fs.existsSync(path.join(outside, "plugins", "victim")), "linked app/ never followed");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// rm-plugin: a plugin that is itself a link loses the link only; real plugins are removed.
{
  const { tmp, ct, outside } = makeTree();
  fs.mkdirSync(path.join(ct, "app", "plugins", "real", "sub"), { recursive: true });
  fs.symlinkSync(path.join(outside, "victim"), path.join(ct, "app", "plugins", "linked"));
  let r = run("rm-plugin", ct, "linked");
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(ct, "app", "plugins", "linked")), "link removed");
  assert.ok(fs.existsSync(path.join(outside, "victim", "keep.txt")), "link target untouched");
  r = run("rm-plugin", ct, "real");
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed .*app\/plugins\/real/);
  assert.ok(!fs.existsSync(path.join(ct, "app", "plugins", "real")));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// install-plugin: copies staging into app/plugins/<dest>; refuses a linked plugins folder.
{
  const { tmp, ct, outside } = makeTree();
  const staging = path.join(tmp, "home", ".cache", "cloudtak-marketplace", "myplug");
  fs.mkdirSync(path.join(staging, "src"), { recursive: true });
  fs.mkdirSync(path.join(staging, ".git"));
  fs.writeFileSync(path.join(staging, "src", "index.ts"), "export default {};\n");
  fs.writeFileSync(path.join(staging, ".ctak-runtime-plugin.sh"), "#\n");
  let r = run("install-plugin", ct, "myplug", "myplug", staging);
  assert.strictEqual(r.status, 0, r.stderr);
  const dest = path.join(ct, "app", "plugins", "myplug");
  assert.strictEqual(fs.readFileSync(path.join(dest, "src", "index.ts"), "utf8"), "export default {};\n");
  assert.ok(!fs.existsSync(path.join(dest, ".git")) && !fs.existsSync(path.join(dest, ".ctak-runtime-plugin.sh")));

  fs.rmSync(path.join(ct, "app", "plugins"), { recursive: true });
  fs.symlinkSync(outside, path.join(ct, "app", "plugins"));
  r = run("install-plugin", ct, "myplug", "victim", staging);
  assert.notStrictEqual(r.status, 0, "linked plugins folder is refused");
  assert.ok(fs.existsSync(path.join(outside, "victim", "keep.txt")), "nothing outside replaced");
  assert.ok(!fs.existsSync(path.join(outside, "victim", "src")), "nothing written outside");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// reclaim: never creates or touches folders through a link.
{
  const { tmp, ct, outside } = makeTree();
  fs.rmSync(path.join(ct, "app"), { recursive: true });
  fs.symlinkSync(outside, path.join(ct, "app"));
  fs.mkdirSync(path.join(ct, "api", "web"), { recursive: true });
  const r = run("reclaim", ct, user, group);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(outside, "plugins")), "no folder created through a linked app/");
  assert.ok(fs.statSync(path.join(ct, "api", "web", "plugins")).isDirectory(), "real missing folder still created");
  assert.ok(fs.statSync(path.join(ct, "cloudtak-marketplace-plugins")).isDirectory(), "top-level folder (parent is the checkout) created");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Source rules: git only through run_as_owner_of, chown never follows a compose-file link.
{
  const gitLines = helperSrc.split("\n").filter((l) => /\bgit -C\b/.test(l) && !/^\s*#/.test(l));
  assert.ok(gitLines.length > 0);
  for (const l of gitLines) assert.match(l, /run_as_owner_of /, `git runs as the repo owner: ${l.trim()}`);
  assert.match(helperSrc, /setpriv --reuid="\$\{ids%%:\*\}" --regid="\$\{ids#\*:\}" --clear-groups/);
  assert.match(helperSrc, /chown -h -- "\$user:\$group" \.\/docker-compose\.plugin-\*\.yml/);
  assert.ok(!/cp -a "\$staging"/.test(helperSrc), "staging is never copied by path as root");
}

console.log("marketplaceHelper.paths tests passed");
