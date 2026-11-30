"use strict";

// #178: the Marketplace host shell must not probe `$CTAK_PRIV -n true`. Narrow
// sudoers refuse /usr/bin/true (mail_badpass noise + false negative). Try the real
// command with -n instead and only fall back on the privilege tool's refusal text.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const src = fs.readFileSync(path.join(__dirname, "../services/cloudtakMarketplace.service.js"), "utf8").replace(/\r\n/g, "\n"); // Windows autocrlf checkouts

// 1. No code line probes `-n true` (comments excluded).
const probes = src.split("\n").filter((l) => /"\$CTAK_PRIV"\s+-n\s+(-u\s+\S+\s+)?true\b/.test(l) && !/^\s*#/.test(l));
assert.deepStrictEqual(
  probes.filter((l) => !/-u "\$owner"/.test(l)),
  [],
  "no `$CTAK_PRIV -n true` probes may remain",
);

// 2. Behavior of the generated elevate_run with a fake privilege tool.
const m = src.match(/\n\s*"elevate_run\(\) \{",\n([\s\S]*?)\n\s*"\}",\n/);
assert.ok(m, "elevate_run block found");
const body = new Function(`return [${m[1]}];`)();
const pm = src.match(/\n\s*"ctak_pass_priv\(\) \{",\n([\s\S]*?)\n\s*"\}",\n/);
assert.ok(pm, "runtime ctak_pass_priv block found");
const passBody = new Function(`return [${pm[1]}];`)();
const fn = ["exec 9>&2", "ctak_pass_priv() {", ...passBody, "}", "elevate_run() {", ...body, "}"].join("\n");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak178-"));
const log = path.join(dir, "calls.log");
const priv = path.join(dir, "fakepriv");
// Narrow grants: refuses everything except `bash -lc` payloads that say GRANTED; -S reads stdin.
fs.writeFileSync(
  priv,
  `#!/bin/bash
echo "$*" >> "${log}"
if [ "$1" = "-n" ] && [ "$2" = "true" ]; then echo "sudo: a password is required" >&2; exit 1; fi
if [ "$1" = "-n" ]; then
  case "$4" in
    *GRANTED*) eval "$4"; exit $? ;;
    *FAILS*) echo "real failure" >&2; exit 3 ;;
    *) echo "sudo: a password is required" >&2; exit 1 ;;
  esac
fi
if [ "$1" = "-S" ]; then read -r _; shift 3; [ "$1" = "true" ] && exit 0; eval "$3"; exit $?; fi
`,
  { mode: 0o755 },
);

function run(cmd, pass) {
  const script = `${fn}\nCTAK_PRIV='${priv}'\nCTAK_SUDO_PASS='${pass}'\nelevate_run ${JSON.stringify(cmd)}\necho "rc=$?"`;
  fs.writeFileSync(log, "");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return { out: r.stdout + r.stderr, calls: fs.readFileSync(log, "utf8") };
}

const granted = run("echo GRANTED-ran", "");
assert.match(granted.out, /GRANTED-ran/);
assert.match(granted.out, /rc=0/);
assert.ok(!/^-n true$/m.test(granted.calls), "granted command must not be preceded by a true probe");

// A genuine command failure is returned as-is, not retried with the password.
const failing = run("echo FAILS", "pw");
assert.match(failing.out, /rc=3/);
assert.ok(!/^-S/m.test(failing.calls), "real failure must not trigger the password path");

// Refusal text falls through to the stored password.
const refused = run("echo other", "pw");
assert.match(refused.out, /stored password/);
assert.ok(/^-S/m.test(refused.calls));
assert.ok(!/^-n true$/m.test(refused.calls));

fs.rmSync(dir, { recursive: true, force: true });

// 3. Follow-up: no `-S ... true` password probes either (narrow grants refuse them too).
const passProbes = src.split("\n").filter((l) => /"\$CTAK_PRIV"\s+-S\s+-p\s+\S+\s+true\b/.test(l) && !/^\s*#/.test(l));
assert.deepStrictEqual(passProbes, [], "no `$CTAK_PRIV -S -p '' true` probes may remain");

// 4. Helper refresh: never `-n cp` over the helper (narrow grants only allow running it,
// so each refused cp mailed root, 7x per update-all). Skip identical files, try once per
// run. No self-install verb (it let the SSH user replace the root-run helper): infra-TAK
// keeps its pinned helper; elsewhere only a stored password copies it.
const helperFile = path.join(__dirname, "../host-helpers/marketplace-helper");
const helperSource = fs.readFileSync(helperFile, "utf8");
const rf = src.match(/\nmarketplace_refresh_helper\(\) \{\n[\s\S]*?\n\}\n/);
assert.ok(rf, "marketplace_refresh_helper found");
const refreshFn = new Function(`return \`${rf[0]}\`;`)();
assert.doesNotMatch(refreshFn, /-n cp\b/, "refresh must not try a passwordless cp");
assert.doesNotMatch(refreshFn, /self-install/, "refresh never uses a self-install verb");
assert.doesNotMatch(src, /self-install "\$CTAK_MARKETPLACE_HELPER_SRC"/, "no caller runs self-install");
const installFn = src.match(/\ninstall_marketplace_helper\(\) \{\n[\s\S]*?\n\}\n/)[0];
assert.doesNotMatch(installFn, /"\$CTAK_PRIV" -n (cp|chmod)\b/);

const rdir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak178r-"));
fs.writeFileSync(path.join(rdir, "fakepriv"), `#!/bin/bash
echo "$*" >> calls.log
echo "sudo: a password is required" >&2; exit 1
`, { mode: 0o755 });

// infratak: 0/1 stub for marketplace_is_infratak. Runs refresh twice to prove once-per-run.
function refresh({ installed, staged, infratak = true, pass = "" }) {
  fs.writeFileSync(path.join(rdir, "helper"), installed, { mode: 0o755 });
  fs.writeFileSync(path.join(rdir, "staged.src"), staged, { mode: 0o644 });
  fs.writeFileSync(path.join(rdir, "calls.log"), "");
  const script = [
    refreshFn,
    `marketplace_is_infratak() { return ${infratak ? 0 : 1}; }`,
    // Stored-password stub: logs, then runs the command unprivileged.
    'ctak_pass_priv() { echo "pass $*" >> calls.log; "$@"; }',
    `CTAK_PRIV="$PWD/fakepriv"; CTAK_SUDO_PASS='${pass}'`,
    'CTAK_MARKETPLACE_HELPER="$PWD/helper"; CTAK_MARKETPLACE_HELPER_SRC="$PWD/staged.src"',
    "marketplace_refresh_helper; marketplace_refresh_helper; echo rc=$?",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { cwd: rdir, encoding: "utf8" });
  return {
    out: r.stdout + r.stderr,
    calls: fs.readFileSync(path.join(rdir, "calls.log"), "utf8").trim().split("\n").filter(Boolean),
    helper: fs.readFileSync(path.join(rdir, "helper"), "utf8"),
  };
}

// Same file: no privileged call at all.
const same = refresh({ installed: helperSource, staged: helperSource });
assert.deepStrictEqual(same.calls, [], "identical helper must not be refreshed");

// Different helper on infra-TAK: left alone (infra-TAK's pin), no privileged call.
const older = helperSource.replace(/^HELPER_VERSION=\d+$/m, "HELPER_VERSION=1");
const infra = refresh({ installed: older, staged: helperSource });
assert.deepStrictEqual(infra.calls, [], infra.out);
assert.match(infra.out, /infra-TAK manages it/);
assert.match(infra.out, /rc=0/);
assert.strictEqual(infra.helper, older);
// Even with a stored password, infra-TAK's helper is not overwritten.
const infraPass = refresh({ installed: older, staged: helperSource, pass: "pw" });
assert.deepStrictEqual(infraPass.calls, [], infraPass.out);
assert.strictEqual(infraPass.helper, older);

// Portal-managed host without a stored password: points at the SSH handshake.
const oldPortal = refresh({ installed: older, staged: helperSource, infratak: false });
assert.deepStrictEqual(oldPortal.calls, []);
assert.match(oldPortal.out, /re-run the TAK Portal SSH handshake/);
assert.strictEqual(oldPortal.helper, older);

// Portal-managed host with a stored password: copied once through ctak_pass_priv.
const withPw = refresh({ installed: older, staged: helperSource, infratak: false, pass: "pw" });
assert.match(withPw.calls[0] || "", /^pass cp .*\/staged\.src .*\/helper$/, withPw.out);
assert.strictEqual(withPw.calls.filter((c) => /^pass cp /.test(c)).length, 1, "once per run");
assert.match(withPw.out, /refreshed marketplace helper from staged source \(stored password\)/);
assert.strictEqual(withPw.helper, helperSource);

// 5. The helper has no self-install verb any more.
assert.doesNotMatch(helperSource, /self[-_]install/);
fs.writeFileSync(path.join(rdir, "helper"), helperSource, { mode: 0o755 });
fs.writeFileSync(path.join(rdir, "staged.src"), "#!/bin/bash\necho pwned\n", { mode: 0o644 });
const gone = spawnSync("bash", ["-c", 'bash ./helper self-install "$PWD/staged.src"'], { cwd: rdir, encoding: "utf8" });
assert.notStrictEqual(gone.status, 0);
assert.match(gone.stdout + gone.stderr, /unknown verb: self-install/);
assert.strictEqual(fs.readFileSync(path.join(rdir, "helper"), "utf8"), helperSource, "helper not replaced");

fs.rmSync(rdir, { recursive: true, force: true });

// 6. A rejected stored password is tried once per run, not on every elevate: each
// "incorrect password attempt" mails root. Reported once even when the caller hides output.
const wm = src.match(/\nCTAK_SUDO_PASS_REJECTED=0\n[\s\S]*?\nctak_pass_priv\(\) \{\n[\s\S]*?\n\}\n/);
assert.ok(wm, "install prelude ctak_pass_priv found");
const wrapFn = new Function(`return \`${wm[0]}\`;`)();
assert.doesNotMatch(
  src.replace(wm[0], "").replace(pm[0], ""),
  /\|\s*"\$CTAK_PRIV" -S\b/,
  "every stored-password use must go through ctak_pass_priv",
);
const pdir = fs.mkdtempSync(path.join(os.tmpdir(), "ctak178p-"));
fs.writeFileSync(path.join(pdir, "fakepriv"), `#!/bin/bash
echo "$*" >> calls.log
read -r pw
shift 3
if [ "$pw" != "right" ]; then printf 'Sorry, try again.\\nsudo: no password was provided\\nsudo: 1 incorrect password attempt\\n' >&2; exit 1; fi
exec "$@"
`, { mode: 0o755 });
function withPass(pass, calls) {
  fs.writeFileSync(path.join(pdir, "calls.log"), "");
  const script = ["set -euo pipefail", 'CTAK_PRIV="$PWD/fakepriv"', `CTAK_SUDO_PASS='${pass}'`, wrapFn, calls].join("\n");
  const r = spawnSync("bash", ["-c", script], { cwd: pdir, encoding: "utf8" });
  return { stdout: r.stdout, stderr: r.stderr, calls: fs.readFileSync(path.join(pdir, "calls.log"), "utf8").trim().split("\n").filter(Boolean) };
}
const wrong = withPass("nope", [
  "ctak_pass_priv bash -c 'echo hi' >/dev/null 2>&1 || echo first=$?",
  "ctak_pass_priv bash -c 'echo hi' || echo second=$?",
  "ctak_pass_priv docker info || echo third=$?",
].join("\n"));
assert.strictEqual(wrong.calls.length, 1, "wrong password must be tried once per run");
assert.match(wrong.stdout, /first=1[\s\S]*second=1[\s\S]*third=1/);
assert.strictEqual((wrong.stderr.match(/stored .* password was rejected/g) || []).length, 1, wrong.stderr);

// After a rejection, elevate_via_priv must not claim it is using the stored password.
const evp = new Function(`return \`${src.match(/\nelevate_via_priv\(\) \{\n[\s\S]*?\n\}\n/)[0]}\`;`)();
const evpRun = withPass("nope", [evp, "elevate_via_priv 'echo a' || true", "elevate_via_priv 'echo b' || echo rc=$?"].join("\n"));
assert.strictEqual((evpRun.stdout.match(/stored password/g) || []).length, 1, evpRun.stdout);
assert.match(evpRun.stdout, /rc=1/);
assert.strictEqual(evpRun.calls.length, 1);

const right = withPass("right", [
  "ctak_pass_priv bash -c 'echo out; echo err >&2; exit 4' || echo rc=$?",
  "ctak_pass_priv bash -c 'echo again'",
].join("\n"));
assert.strictEqual(right.calls.length, 2);
assert.match(right.stdout, /out\nrc=4\nagain/, "stdout, exit code pass through; a real failure is not a rejection");
assert.match(right.stderr, /^err$/m, "command stderr is passed through");
assert.doesNotMatch(right.stderr, /rejected/);
fs.rmSync(pdir, { recursive: true, force: true });
console.log("cloudtakMarketplace.issue178 tests passed");
