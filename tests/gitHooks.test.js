"use strict";

// The pre-push hook must be stored as executable (100755). Git silently skips a
// non-executable hook ("hook was ignored because it's not set as executable"), so
// pushes from macOS/Linux would go out without `npm run verify`.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const hook = path.join(root, ".githooks", "pre-push");

assert.ok(fs.existsSync(hook), ".githooks/pre-push exists");
const hookSrc = fs.readFileSync(hook, "utf8");
assert.match(hookSrc, /npm run (--silent )?verify/, "pre-push runs npm run verify");
// macOS GUI git clients (VS Code Source Control) don't load nvm from the shell profile.
assert.match(hookSrc, /\.nvm\/versions\/node\/v\*\/bin/, "pre-push finds Node installed by nvm");
assert.match(hookSrc, /\/opt\/homebrew\/bin/, "pre-push finds Node installed by Homebrew");

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert.match(pkg.scripts.prepare || "", /core\.hooksPath \.githooks/, "npm ci points git at .githooks");

const r = spawnSync("git", ["ls-files", "-s", ".githooks/pre-push"], { cwd: root, encoding: "utf8" });
if (r.status !== 0 || !r.stdout.trim()) {
  console.log("gitHooks mode check skipped (not a git checkout)");
} else {
  assert.strictEqual(r.stdout.split(/\s+/)[0], "100755", "pre-push is executable in git (git update-index --chmod=+x)");
}

console.log("gitHooks tests passed");
