/**
 * Proof: Settings > Branding has a Remove button for the uploaded logo, it does a
 * full form submit (not autosave), and the server clears BRAND_LOGO_URL and
 * deletes the uploaded file.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const view = fs.readFileSync(path.join(root, "views", "settings.ejs"), "utf8");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");

// Button sits beside the file picker, only when a logo is set, with a confirm.
const logoRow = view.match(/<div class="row settings-logo-row">([\s\S]*?)<\/div>/);
assert.ok(logoRow, "logo field uses a wrapping .row");
assert.match(logoRow[1], /name="BRAND_LOGO_UPLOAD"/);
assert.match(logoRow[1], /<% if \(settings\.BRAND_LOGO_URL\) \{ %>[\s\S]*name="_removeBrandLogo"/);
assert.match(logoRow[1], /type="submit"[\s\S]*class="btn danger"[\s\S]*onclick="return confirm\(/);

// Autosave must let it through as a real submit.
assert.match(view, /name === "_removeBrandLogo"/);

// Mobile: picker shrinks, long path wraps.
assert.match(styles, /\.settings-logo-row input\[type="file"\]\s*\{[^}]*min-width:\s*0/);
assert.match(styles, /\.settings-logo-current\s*\{[^}]*overflow-wrap:\s*anywhere/);

// Server: clears the setting, deletes the file, and only touches logo-* files under /branding/.
const removeBlock = server.match(/_removeBrandLogo[\s\S]*?return res\.redirect\("\/settings"\);/);
assert.ok(removeBlock, "server handles _removeBrandLogo");
assert.match(removeBlock[0], /delete next\.BRAND_LOGO_URL/);
assert.match(removeBlock[0], /removeUploadedBrandLogo\(currentSettings\.BRAND_LOGO_URL\)/);
const helper = server.match(/function removeUploadedBrandLogo[\s\S]*?\n\}/);
assert.ok(helper, "removeUploadedBrandLogo helper exists");
assert.match(helper[0], /startsWith\("\/branding\/"\)/);
assert.match(helper[0], /name\.startsWith\("logo"\)/);
assert.match(helper[0], /path\.basename/);

console.log("settingsRemoveLogo: ok");
