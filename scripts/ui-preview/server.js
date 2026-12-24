#!/usr/bin/env node
// Dev-only UI preview harness. Renders the real EJS views with fixture data
// (no Postgres, Authentik or worker) so CSS/markup changes can be reviewed
// live. Not loaded by server.js or worker.js.
//
//   node --watch-path=scripts/ui-preview scripts/ui-preview/server.js
//   -> http://localhost:4100 (page list: /__pages). CSS/EJS edits reload the
//   page; fixture edits restart the server.
//   ?theme=light|dark|dark-blue  ?accent=%23RRGGBB  ?font=<SITE_FONT_FAMILY>

"use strict";

const fs = require("fs");
const path = require("path");
const express = require("express");
const ejs = require("ejs");

const ROOT = path.join(__dirname, "..", "..");
const VIEWS = path.join(ROOT, "views");
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.UI_PREVIEW_PORT || 4100);
const pkg = require(path.join(ROOT, "package.json"));
const fixtures = require("./fixtures");

const app = express();
app.use(express.static(PUBLIC));
app.use("/public/fonts", express.static(path.join(PUBLIC, "fonts")));

// ---- live reload --------------------------------------------------------
const clients = new Set();
app.get("/__reload", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  res.write("retry: 1000\n\n");
  clients.add(res);
  req.on("close", () => clients.delete(res));
});
let reloadTimer = null;
function broadcastReload(file) {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    console.log(`[ui-preview] change: ${file || "?"} -> reload`);
    for (const c of clients) c.write("data: reload\n\n");
  }, 80);
}
for (const dir of [VIEWS, PUBLIC]) {
  try {
    fs.watch(dir, { recursive: true }, (_e, f) => {
      if (f && /(^|\/)dist\//.test(f)) return;
      broadcastReload(f);
    });
  } catch (e) {
    console.warn(`[ui-preview] cannot watch ${dir}: ${e.message}`);
  }
}
const RELOAD_SNIPPET =
  '<script>(function(){var s=new EventSource("/__reload");s.onmessage=function(){location.reload()};})();</script>';

// ---- stub APIs ------------------------------------------------------------
app.use(express.json());
app.all(/^\/(api|dashboard)\/.*/, (req, res) => {
  const hit = fixtures.api(req);
  res.json(hit === undefined ? {} : hit);
});

// ---- locals -------------------------------------------------------------
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function textOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.179 ? "#14171a" : "#ffffff";
}
function baseLocals(req, viewName) {
  const themeRaw = String(req.query.theme || "");
  const theme = ["light", "dark", "dark-blue"].includes(themeRaw) ? themeRaw : "dark";
  const accentRaw = String(req.query.accent || "");
  const accent = /^#[0-9a-fA-F]{6}$/.test(accentRaw) ? accentRaw : "";
  const font = String(req.query.font || "");
  const settings = fixtures.settings({ theme });
  const currentPath = fixtures.pathForView(viewName);
  return {
    APP_VERSION: pkg.version,
    APP_BETA_VERSION: pkg["beta-version"],
    APP_IS_BETA_BUILD: pkg["beta-version"] !== pkg.version,
    APP_LATEST_VERSION: pkg.version,
    APP_UPDATE_AVAILABLE: false,
    settings,
    teamColorLabels: {},
    roleLabels: {},
    passwordPolicy: { minLength: 12, requireUpper: true, requireLower: true, requireNumber: true, requireSymbol: false, rules: [] },
    brandTheme: theme,
    brandLogoUrl: "",
    serverAbbrev: "TAK",
    portalTitle: "TAK Portal",
    primaryButtonColor: accent,
    primaryButtonTextColor: accent ? textOn(accent) : "",
    siteFontFamily: font,
    currentPath,
    pageTitle: fixtures.titleForView(viewName),
    authUser: { username: "jdavis", displayName: "Justin Davis", isGlobalAdmin: true, isAgencyAdmin: true, groups: [] },
    isGlobalAdmin: true,
    isAgencyAdmin: true,
    allowedAgencySuffixes: [],
    agencyPageTitleAbbrev: null,
    perm: () => true,
    effectivePermissionIds: [],
    pendingUserRequestsCount: 3,
  };
}

function listViews() {
  return fs
    .readdirSync(VIEWS)
    .filter((f) => f.endsWith(".ejs") && f !== "layout.ejs")
    .map((f) => f.replace(/\.ejs$/, ""))
    .sort();
}

// ejs copies the data object (and again for each include), so a Proxy cannot
// catch unknown names. Instead: on "x is not defined", add x = undefined and
// render again, so a page still renders when a fixture misses a rare local.
function renderLenient(file, locals) {
  for (let i = 0; i < 60; i++) {
    try {
      return ejs.render(fs.readFileSync(file, "utf8"), locals, { filename: file, root: VIEWS, views: [VIEWS] });
    } catch (err) {
      const m = /(\w+) is not defined/.exec(String(err && err.message));
      if (!m || m[1] in locals) throw err;
      locals[m[1]] = undefined;
    }
  }
  throw new Error("too many missing locals");
}

async function renderView(req, res, viewName) {
  const file = path.join(VIEWS, `${viewName}.ejs`);
  const locals = { ...baseLocals(req, viewName), ...fixtures.page(viewName) };
  try {
    const html = renderLenient(file, locals);
    res.type("html").send(html.replace(/<\/body>/i, RELOAD_SNIPPET + "</body>"));
  } catch (err) {
    res
      .status(500)
      .type("html")
      .send(`<pre style="white-space:pre-wrap;font:13px monospace;padding:16px">${escapeHtml(String(err.stack || err))}</pre>${RELOAD_SNIPPET}`);
  }
}

app.get("/__pages", (req, res) => {
  const q = req.url.includes("?") ? escapeHtml(req.url.slice(req.url.indexOf("?"))) : "";
  const links = listViews()
    .map((v) => `<li><a href="/view/${escapeHtml(v)}${q}">${escapeHtml(v)}</a></li>`)
    .join("");
  res.type("html").send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>UI preview</title>
<style>body{font:14px system-ui;margin:24px;background:#111;color:#eee}a{color:#8ab4ff}ul{columns:3 220px;line-height:1.9}</style>
<h1>TAK Portal UI preview</h1>
<p>Themes: <a href="/__pages?theme=dark">dark</a> · <a href="/__pages?theme=dark-blue">dark-blue</a> · <a href="/__pages?theme=light">light</a></p>
<ul>${links}</ul>${RELOAD_SNIPPET}`);
});

app.get("/view/:name", (req, res) => {
  const name = String(req.params.name || "");
  if (!listViews().includes(name)) return res.status(404).send("Unknown view");
  return renderView(req, res, name);
});

// Real portal paths (sidebar links) map to their view.
app.get(/.*/, (req, res, next) => {
  const view = fixtures.viewForPath(req.path);
  if (!view) return next();
  return renderView(req, res, view);
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`[ui-preview] http://localhost:${PORT}  (all pages: http://localhost:${PORT}/__pages)`);
});
