const assert = require("assert");
const fs = require("fs");
const path = require("path");

const view = fs.readFileSync(path.join(__dirname, "../views/mutual-aid.ejs"), "utf8");
const server = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");

// The page must never embed the full settings file (it holds API tokens and passwords).
assert.ok(!/JSON\.stringify\(\s*settings\b/.test(view), "mutual-aid.ejs must not serialize full settings");
const m = view.match(/const SETTINGS = <%- (.+?) %>;/);
assert.ok(m, "SETTINGS line present");
assert.ok(m[1].includes("pageSettings"), "SETTINGS built from pageSettings");
assert.ok(m[1].includes("\\\\u003c"), "SETTINGS JSON escapes < so </script> can't break out");

// Route passes a whitelisted object.
const route = server.slice(server.indexOf('app.get("/mutual-aid"'));
const routeBlock = route.slice(0, route.indexOf("}); //require"));
assert.ok(routeBlock.includes("pageSettings"), "route passes pageSettings");
assert.ok(!/AUTHENTIK_TOKEN|SMTP_PASS|SUDO_PASSWORD/.test(routeBlock), "route does not name secrets");

// Behavior of the escape used in the view.
const out = JSON.stringify({ SERVER_NAME: "</script><b>" }).replace(/</g, "\\u003c");
assert.ok(!out.includes("<"));
assert.strictEqual(JSON.parse(out).SERVER_NAME, "</script><b>");
console.log("ok");
