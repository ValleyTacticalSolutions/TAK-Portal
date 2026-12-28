// #335: the CSP pin step must keep every COMPOSE_FILE entry it did not write (absolute paths included).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const marketplace = require("../services/cloudtakMarketplace.service");

const catalog = marketplace.normalizeCatalog(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "catalog", "cloudtak-plugins.json"), "utf8")));
const script = marketplace.installRemoteScript("/root/CloudTAK", catalog.plugins.find((p) => p.id === "livewx"));
const start = script.indexOf("  pin_csp_compose_file() {");
assert.ok(start > 0, "pin function present");
const end = script.indexOf("\n  }\n", start);
const fn = script.slice(start, end + 4);

function run(envBody, withOverlay) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t335-"));
  const posix = (p) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  const stack = posix(tmp);
  fs.writeFileSync(path.join(tmp, ".env"), envBody.split("{S}").join(stack));
  const override = `${stack}/docker-compose.marketplace.yml`;
  if (withOverlay) fs.writeFileSync(path.join(tmp, "docker-compose.marketplace.yml"), "services: {}\n");
  // Script goes in on stdin and values through the environment, never into the command line.
  const r = spawnSync("bash", ["-s"], { input: `CF=docker-compose.yml\n${fn}\npin_csp_compose_file\n`, cwd: tmp, encoding: "utf8", env: { ...process.env, STACK: stack, OVERRIDE: override } });
  const env = fs.readFileSync(path.join(tmp, ".env"), "utf8");
  fs.rmSync(tmp, { recursive: true, force: true });
  return { r, env, stack };
}

// Absolute entries, no marketplace entry, no overlay: nothing changes.
const abs = "A=1\nCOMPOSE_FILE={S}/docker-compose.yml:{S}/docker-compose.override.yml\nB=2\n";
let o = run(abs, false);
assert.strictEqual(o.env, abs.split("{S}").join(o.stack), "line untouched");

// Marketplace entry removed, absolute entries kept as they were.
o = run("COMPOSE_FILE={S}/docker-compose.yml:{S}/docker-compose.custom.yml:docker-compose.marketplace.yml\n", false);
assert.match(o.env, new RegExp(`^COMPOSE_FILE=${o.stack}/docker-compose.yml:${o.stack}/docker-compose.custom.yml$`, "m"));

// Only our entry: the line goes away.
o = run("X=1\nCOMPOSE_FILE=docker-compose.yml:docker-compose.marketplace.yml\n", false);
assert.ok(!/COMPOSE_FILE/.test(o.env) || /COMPOSE_FILE=docker-compose.yml$/m.test(o.env));
o = run("X=1\nCOMPOSE_FILE=docker-compose.marketplace.yml\n", false);
assert.ok(!/COMPOSE_FILE=/.test(o.env), "line removed when only the overlay was listed");
assert.match(o.env, /X=1/);
console.log("cloudtakMarketplace.issue335 ok");
