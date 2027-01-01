/**
 * Proof: the shared design system ("Airport Wayfinding") keeps the contracts other
 * code relies on: legacy token names, operator branding overrides, self-hosted
 * fonts reachable through the public bypass, and no glass/gradient decoration.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const styles = fs.readFileSync(path.join(root, "public", "styles.css"), "utf8");
const header = fs.readFileSync(path.join(root, "views", "partials", "header.ejs"), "utf8");
const requestAccess = fs.readFileSync(path.join(root, "views", "request-access.ejs"), "utf8");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const settingsView = fs.readFileSync(path.join(root, "views", "settings.ejs"), "utf8");

// 1. Legacy token names stay defined (map.css and page <style> blocks use them).
const legacyTokens = [
  "--bg", "--panel", "--card", "--raised", "--text", "--muted", "--line",
  "--btn", "--primary", "--accent", "--warning", "--caution", "--danger", "--success",
  "--ok-text", "--bad-text", "--pending-text", "--sidebar-link-hover", "--sidebar-link-active",
  "--hover", "--hover-strong", "--overlay", "--shadow", "--shadow-lg", "--elevate",
  "--elevate-lg", "--btn-shadow", "--input-bg", "--theme-toggle-bg", "--glass-border", "--glass-fill",
];
for (const token of legacyTokens) {
  assert.match(styles, new RegExp(`${token}\\s*:`), `styles.css must still define ${token}`);
}

// 2. All three themes keep a token block.
assert.match(styles, /body\.theme-dark\b/, "dark theme selector present");
assert.match(styles, /body\.theme-dark-blue\b/, "dark-blue theme selector present");
assert.match(styles, /body\.theme-light\s*\{[^}]*--bg:/, "light theme defines its own surfaces");

// 3. Branding: primary buttons use --btn (blue, or the personal accent). The old
// Settings font / button-colour fields are gone and saved values are ignored.
assert.doesNotMatch(header, /primaryButtonColor|siteFontFamily/, "header no longer applies the old operator colour/font");
assert.doesNotMatch(requestAccess, /primaryButtonColor|siteFontFamily/, "request access no longer applies the old operator colour/font");
assert.doesNotMatch(server, /PRIMARY_BUTTON_COLOR \|\||SITE_FONT_FAMILY \|\|/, "server ignores saved colour/font settings");
assert.doesNotMatch(settingsView, /primaryButtonColorInput|siteFontFamilySelect/, "Settings has no font or button colour fields");
assert.match(styles, /\.btn\.success\s*\{[^}]*background:\s*var\(--btn\)/, "primary buttons use the accent colour");
assert.match(styles, /\.btn\.success\s*\{[^}]*color:\s*var\(--btn-text\)/, "primary button text uses the contrast colour");
// Tokens that reference --btn must resolve on <body>, where the personal accent is set.
assert.match(styles, /\nbody\s*\{[^}]*--primary:\s*var\(--btn\)/, "--primary resolves on body");

// 4. Fonts are self-hosted and served under /public/* (in the Caddy public bypass).
for (const file of [
  "atkinson-hyperlegible-next-latin.woff2",
  "atkinson-hyperlegible-next-latin-ext.woff2",
  "atkinson-hyperlegible-mono-latin.woff2",
  "atkinson-hyperlegible-mono-latin-ext.woff2",
]) {
  assert.ok(fs.existsSync(path.join(root, "public", "fonts", file)), `public/fonts/${file} exists`);
  assert.ok(styles.includes(`url("/public/fonts/${file}")`), `styles.css loads /public/fonts/${file}`);
}
assert.match(server, /app\.use\("\/public\/fonts", express\.static/, "server serves /public/fonts");
assert.doesNotMatch(styles, /fonts\.googleapis|fonts\.gstatic/, "no CDN fonts");

// 5. No glass or gradient decoration in the shared stylesheet.
assert.doesNotMatch(styles, /backdrop-filter/, "no backdrop blur");
assert.doesNotMatch(styles, /(linear|radial)-gradient\(/, "no gradient fills");

// 6. Users table: the QR pair carries a drawn QR mark in accent text; Enroll QR adds
// an accent tint (first choice) but never the solid accent, which stays reserved
// for the page's primary action.
assert.match(styles, /\.userActionsRow \.btn\.userEnrollQrBtn\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--btn\) 16%/, "Enroll QR is an accent tint");
assert.doesNotMatch(styles, /\.userActionsRow \.btn\.userEnrollQrBtn\s*\{[^}]*background:\s*var\(--btn\)\s*;/, "Enroll QR is not solid accent");
assert.match(styles, /body \.cardActionsRow \.btn\.qrPacketBtn,\s*body \.userActionsRow \.btn\.userEnrollQrBtn \{\s*color: var\(--accent\);/, "Mutual Aid QR / Packet matches Enroll QR");
assert.match(styles, /body \.cardActionsRow \.btn\.qrPacketBtn:hover:not\(:disabled\),\s*body \.userActionsRow \.btn\.userEnrollQrBtn:hover/, "and matches it on hover");
assert.match(styles, /\.btn\.userPrefQrBtn::before \{[^}]*--icon-qr/, "QR buttons show a drawn QR mark");
// Row buttons use a solid quiet fill so they read the same on cards and phone list rows.
assert.match(styles, /--btn-quiet:/, "--btn-quiet token defined");
// Text accent derives from --btn so operator colours and personal presets carry through.
assert.match(styles, /--accent: color-mix\(in srgb, var\(--btn\)/, "accent derives from --btn");
// Default accent is blue with white text.
assert.match(styles, /--btn:\s*#1971c2;/, "default accent is blue");

// 7. Row actions are one family; the password eye is a drawn icon that follows aria-label.
assert.match(styles, /body td \.btn,\s*body \.cardActionsRow \.btn,\s*body \.userActionsRow \.btn \{[^}]*border: 1px solid transparent/, "row buttons share one borderless style");
assert.match(styles, /body \.passwordToggle \{[^}]*font-size: 0/, "emoji eye glyph hidden");
assert.match(styles, /\.passwordToggle\[aria-label="Hide password"\]::before/, "slashed eye follows aria-label");
const dashboard = fs.readFileSync(path.join(root, "views", "dashboard.ejs"), "utf8");
assert.match(dashboard, /type: "doughnut"/, "dashboard uses donut charts");
assert.match(dashboard, /borderColor: themeColor\("--card"/, "chart borders follow the theme");
assert.doesNotMatch(dashboard, /\.maBannerIncident\{ background/, "dashboard no longer paints solid banners");

// 8. Finish review: status legend dot on the Users table, no row tint, drawn icons (no glyph arrows).
assert.match(styles, /\.usersListTable \.userStatusCell::before \{[^}]*background: var\(--success\)/, "status cell carries a legend dot");
assert.match(styles, /tr\.row-disabled \.userStatusCell::before \{[^}]*var\(--danger\)/, "disabled users get a red dot");
assert.match(styles, /body tr\.row-disabled,\s*body \.agenciesTable tr\.row-disabled \{[^}]*background: transparent/, "disabled rows are not tinted");
assert.doesNotMatch(styles, /content: "\\2192"/, "no glyph arrows");
assert.match(styles, /\.sidebarToggle::before \{[^}]*--icon-menu/, "menu button uses a drawn icon");
assert.match(styles, /\.sidebarToggle::after \{[^}]*content: "Menu"/, "menu label restored in CSS");

// 9. Appearance menu: theme + personal accent presets in localStorage, applied before paint.
const themeJs = fs.readFileSync(path.join(root, "public", "theme-toggle.js"), "utf8");
const presets = themeJs.match(/\{ name: "[^"]+", hex: "#[0-9a-f]{6}" \}/g) || [];
assert.strictEqual(presets.length, 8, `8 accent presets (found ${presets.length})`);
assert.ok(!presets.some((p) => p.includes('"#1971c2"')), "site default blue is the Site Default button, not a swatch");
assert.match(themeJs, /"Site Default \(" \+ siteName \+ "\)"/, "Site Default button names the colour");
const sidebarView = fs.readFileSync(path.join(root, "views", "partials", "sidebar.ejs"), "utf8");
const mapCss = fs.readFileSync(path.join(root, "public", "map.css"), "utf8");
assert.doesNotMatch(header, /themeToggle|class="theme-toggle/, "no floating appearance button over portal pages");
assert.match(sidebarView, /class="nav-bottom-row">\s*<a href="\/logout"[\s\S]*?id="themeToggle" class="appearance-btn"[\s\S]*?<\/div>/, "Theme button sits next to Log Out");
assert.match(themeJs, /closest\("\.nav-bottom"\)/, "menu opens inside the sidebar footer");
for (const role of ["Global Admin", "Multi-Agency Admin", "Agency Admin"]) {
  assert.ok(sidebarView.includes(`<br>${role}`), `${role} sits on its own line under the name`);
}
assert.match(styles, /\.appearance-menu \{[^}]*position: absolute;[^}]*bottom: calc\(100%/, "menu opens upward from the footer");
assert.doesNotMatch(mapCss, /theme-toggle|appearance-btn/, "map page does not hide the Theme button");
assert.match(themeJs, /tak-portal-accent/, "accent saved per device");
assert.match(themeJs, /themeDefaultOnly/, "public pages keep the plain toggle");
assert.match(header, /localStorage\.getItem\("tak-portal-accent"\)/, "header applies saved accent before paint");
assert.match(styles, /\.appearance-menu \{/, "appearance menu styled");
assert.match(styles, /\.appearance-menu__swatch\[aria-checked="true"\]/, "selected swatch is marked");

// 10. Phones get their own density (no desktop zoom there); inputs stay 16px for iOS.
assert.match(styles, /PHONE DENSITY[\s\S]*@media \(max-width: 640px\)[\s\S]*font-size: 16px/, "phone density block keeps 16px inputs");

// 11. Phone pass: shared record cards, paired form fields, modals that scroll inside themselves.
assert.match(styles, /body \.listCardTable:not\(\.usersListTable\) tbody tr:not\(\.emptyStateRow\) \{[^}]*border-radius/, "shared phone record card");
assert.match(styles, /\.listCardTable:not\(\.usersListTable, \.ac-user-table/, "pages with named-area cards keep their grid");
assert.match(styles, /body \.createForm \.agencyCreateRow,[\s\S]*?grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/, "create forms pair short fields on phones");
assert.match(styles, /body \.modalOverlay > \.modal \{[^}]*max-height: calc\(100dvh - 16px\)/, "phone modals scroll inside themselves");
// Compact phone cards: inline field labels, one action row, Users card in four lines.
assert.match(styles, /body \.listCardTable\.listCardTable tbody td\[data-label\]::before \{[^}]*display: inline/, "phone card labels sit inline");
assert.match(styles, /body \.listCardTable \.cardActionsRow \{[^}]*flex-wrap: nowrap/, "phone card actions share one row");
assert.match(styles, /"title agency"\s*"name template"\s*"email email"\s*"actions actions"/, "compact Users phone card");
// Users create form flows its inner rows through the form grid (no gap after Radio Callsign).
assert.match(styles, /#createForm\.createForm\.grid2 > \.createFinalRow \{\s*display: contents/, "Users form rows flow through the grid");
// The main accent action always sits on the right.
assert.match(styles, /body \.btn\.success:not\(td \.btn\)[^{]*\{[^}]*margin-left: auto !important/, "primary action is right-aligned");
// Users rows: centred cells, whole row opens Edit, phone strip uses icons.
const usersView = fs.readFileSync(path.join(root, "views", "users.ejs"), "utf8");
assert.match(styles, /body \.usersListTable tbody td,\s*body \.listCardTable tbody td \{\s*vertical-align: middle/, "Users cells centre on the button line");
assert.match(usersView, /t\.closest\("button, a, input, select, textarea, label"\)[\s\S]{0,300}\.userEditBtn/, "clicking a Users row opens Edit");
assert.match(usersView, /class="btn userEditBtn" type="button" aria-label="Edit"/, "Edit button keeps an accessible name");
assert.match(styles, /body \.userActionsRow \.btn\.userEditBtn::before \{[^}]*var\(--icon-pencil\)/, "Edit shows a pencil next to its label");
assert.doesNotMatch(styles, /userBtnQrWord \{\s*display: none/, "QR buttons keep the QR word on phones");
assert.doesNotMatch(styles, /userEditBtn \.userBtnText \{[^}]*clip-path/, "Edit keeps its visible label on phones");
// Field details: one look for dropdowns, search, pickers, checkboxes; the map is left alone.
assert.match(styles, /body:not\(\.map-page\) select:not\(\[multiple\]\):not\(\[size\]\) \{[^}]*appearance: none[^}]*background-image/, "dropdowns draw their own chevron");
assert.match(styles, /body:not\(\.map-page\) input\[type="search"\],[\s\S]{0,400}padding-left: 36px !important/, "search boxes carry a magnifier");
assert.match(styles, /input\[type="file"\]::file-selector-button \{[^}]*background: var\(--btn-quiet\)/, "file picker button is a quiet button");
assert.match(styles, /input\[type="checkbox"\]:not\(\.settings-toggle\):not\(\[class\*="toggle"\]\),\s*body:not\(\.map-page\) input\[type="radio"\] \{[^}]*appearance: none/, "checkboxes and radios are drawn");
assert.match(styles, /details > summary::-webkit-details-marker \{\s*display: none/, "collapsible sections use a drawn chevron");
assert.match(styles, /body \.alert\.error \{[^}]*var\(--danger\)/, "notices use the status legend");
assert.match(styles, /body \.cert-status\.missing \{[^}]*var\(--bad-text\)/, "certificate pills use theme colours");
assert.match(styles, /body #maListMsg\.msg\.ok,/, "list counts are muted, not green");
for (const view of ["email.ejs", "audit-log.ejs"]) {
  const src = fs.readFileSync(path.join(root, "views", view), "utf8");
  assert.ok(!src.includes("\u25BE"), `${view}: dropdown arrow comes from CSS, not the label text`);
}
assert.match(styles, /body \.filter-multiselect \.filter-toggle,\s*body \.email-dropdown-toggle \{[^}]*background-color: var\(--input-bg\)/, "filter dropdowns read as fields");

// Mid widths: desktop scale starts with the sidebar (991px) so there is no oversized band;
// wide tables scroll in their card; the Users list switches to aligned two-line rows by its own width.
assert.match(styles, /@media \(min-width: 991px\) \{\s*html \{\s*zoom: 0\.8;/, "desktop zoom starts at the sidebar breakpoint");
assert.doesNotMatch(styles, /@media \(min-width: 1024px\) \{\s*html \{\s*zoom/, "no separate 1024px zoom step");
assert.match(mapCss, /@media \(min-width: 991px\) \{\s*\/\* Keep the same html zoom/, "map shell height fix follows the same breakpoint");
assert.match(styles, /body \.listCardTableWrap \{\s*max-width: 100%;\s*overflow-x: auto;/, "wide tables scroll inside their card");
assert.match(styles, /container: userslist \/ inline-size/, "Users list is a size container");
assert.match(styles, /@container userslist \(max-width: 1240px\)[\s\S]*?grid-template-columns: subgrid/, "two-line Users rows share one column grid");
assert.match(styles, /"title agency email actions"\s*"name template status actions"/, "two-line Users row layout");
assert.match(dashboard, /@media \(max-width: 1100px\)\{\s*\.gridTakStats:not\(\.connected-clients-row-expanded\)\{ grid-template-columns: 1fr 1fr/, "dashboard TAK stats stay two-up at mid widths");
assert.doesNotMatch(styles, /@media \(max-width: 1100px\) \{\s*\.grid3,/, "shared grids keep four columns until 990px");

// Disabled users keep every button in its normal slot: invisible QR slots, one toggle width,
// fixed phone columns; the QR click handler only answers real buttons.
assert.match(usersView, /<span class="btn success userEnrollQrBtn userQrSlot" aria-hidden="true">/, "disabled rows render an empty Enroll QR slot");
assert.match(usersView, /closest\("button\.userEnrollQrBtn"\)/, "QR handler ignores the empty slots");
assert.match(usersView, /\$\{toggleBtnClass\} userToggleBtn/, "Enable/Disable share a class");
assert.match(styles, /body \.userActionsRow \.userQrSlot \{\s*visibility: hidden;/, "QR slots hold space but are invisible");
assert.match(styles, /body \.userActionsRow \.btn\.userToggleBtn \{\s*min-width: 5\.9em/, "Enable and Disable share one width");
assert.match(styles, /grid-template-columns: 47fr 77fr 68fr 52fr 46fr/, "phone action slots are fixed per row");

// Agencies: two-line rows at mid widths (container query), headers follow; one toggle width.
assert.match(styles, /container: agencieslist \/ inline-size/, "agencies list is a size container");
assert.match(styles, /@container agencieslist \(max-width: 1500px\)/, "agencies go two-line at mid widths");
assert.match(styles, /"name abbr county type actions"\s*"ident state cabbr color actions"/, "agencies two-line areas without region");
assert.match(styles, /body \.agenciesTable \.agency-active-toggle-btn \{\s*min-width: 5\.9em/, "agency Enable/Disable share a width");
assert.match(styles, /body \.usersListTable tbody td,\s*body \.listCardTable tbody td \{\s*vertical-align: middle/, "all list rows center their text");
assert.match(styles, /body #templateListMsg\.msg\.ok/, "template count is muted, not green");
assert.match(styles, /body \.templatesTable \.cardActionsRow,\s*body \.groupsListTable \.cardActionsRow \{\s*flex-wrap: nowrap/, "template and group actions stay on one line");

// Setup My Device: icon rows, Recommended badge, tiles never pushed right, selected device type.
const setupView = fs.readFileSync(path.join(root, "views", "setup-my-device.ejs"), "utf8");
const customCard = fs.readFileSync(path.join(root, "views", "partials", "custom_client_card.ejs"), "utf8");
assert.ok(!setupView.includes("(Recommended)") && !customCard.includes("(Recommended)"), "Recommended is a badge, not title text");
assert.match(setupView, /<span class="tileBadge">Recommended<\/span>/, "setup page uses the Recommended badge");
assert.match(setupView, /function markDeviceTile\(selected\)/, "chosen device type is marked");
assert.match(styles, /:not\(\.userActionsRow \.btn\):not\(\.tile\) \{/, "tiles are exempt from the right-aligned primary rule");
assert.match(styles, /body \.btn\.tile \{\s*--tile-icon: var\(--icon-chevron-right\);\s*display: grid;/, "tiles are icon rows");
assert.match(styles, /body \.btn\.tile\.deviceTile\.is-selected \{/, "selected device tile style");
// Device type tiles: title only, bigger, centered on the icon; Apple and Android logos (Justin, Dec 18).
const deviceGrid = setupView.slice(setupView.indexOf('id="deviceSelectCard"'), setupView.indexOf('id="iosFlow"'));
assert.ok(deviceGrid.includes('id="selectIOS"') && deviceGrid.includes('id="selectWeb"'));
assert.ok(!deviceGrid.includes('class="desc"'), "device tiles have no sub text");
assert.match(styles, /body \.btn\.tile\.deviceTile \{\s*grid-template-columns: auto minmax\(0, 1fr\);\s*grid-template-areas: "icon title";/, "one row: icon + title");
assert.match(styles, /body \.btn\.tile\.deviceTile > \.title \{\s*align-self: center;\s*font-size: 18px;/, "bigger title, centered on the icon");
assert.match(styles, /body \.btn\.tile\.deviceTile-ios \{ --tile-icon: var\(--icon-apple\); \}/, "Apple logo");
assert.match(styles, /body \.btn\.tile\.deviceTile-android \{ --tile-icon: var\(--icon-android\); \}/, "Android logo");
assert.match(styles, /body \.btn\.tile\.deviceTile-web \{ --tile-icon: var\(--icon-globe\); \}/, "web keeps the globe");
assert.match(styles, /--icon-apple: url\("data:image\/svg\+xml,/);
assert.match(styles, /--icon-android: url\("data:image\/svg\+xml,/);
assert.match(styles, /@container setupapp \(max-width: 620px\)/, "steps stack in narrow app cards");
assert.match(setupView, /<span class="iosStepNum">Step 2:<\/span> Enroll your device/, "step numbers kept for screen readers");
assert.match(styles, /counter-increment: setupstep;/, "steps are numbered circles");
assert.match(styles, /body \.iosStep:has\(> \.grid2\) > \.iosStepHeading::after \{\s*content: "Choose one";/, "two-option steps say Choose one");
assert.match(styles, /body \.iosStep > \.grid2::after \{\s*content: "or";/, "an 'or' sits between the two options");

// Marketplace: segmented filters, quiet card meta, actions right, status-token banners.
const marketView = fs.readFileSync(path.join(root, "views", "cloudtak-marketplace.ejs"), "utf8");
assert.match(marketView, /<div class="mp-filter-group" role="group" aria-label="Show plugins">/, "filters are one segmented control");
assert.match(marketView, /by\.textContent = "By " \+ p\.maintainer;/, "maintainer reads 'By X'");
assert.match(marketView, /\.plugin-cards \.plugin-card-footer \{[^}]*justify-content: flex-end;[^}]*border-top: 1px solid var\(--line\);/, "card footer: hairline, actions right");
assert.match(marketView, /\.mp-banner \{[^}]*border-radius: var\(--radius-lg\);/, "banners are boxed");
assert.ok(!/#c80|#c0392b/.test(marketView), "marketplace uses status tokens, not hard-coded colors");

// Section items are indented under their section label.
assert.match(styles, /\.nav-section-links a \{\s*padding-left: 22px;/, "sidebar section items are indented");

// Live map chrome follows the portal look: text-safe accent, 34px top bar, flat panels, status banner.
assert.ok(!/^\s+color: var\(--map-accent\);/m.test(mapCss), "map accent text uses the text-safe --accent");
assert.match(mapCss, /Portal design alignment/, "map.css has the alignment block");
assert.match(mapCss, /\.map-hud \.map-basemap-picker \{\s*height: 34px;/, "top-bar controls are 34px");
const align = mapCss.slice(mapCss.indexOf("Portal design alignment"));
assert.match(align, /backdrop-filter: none;/, "map panels are flat");
assert.match(align, /\.map-offline-banner \{[^}]*var\(--bad-text\)/, "disconnected banner uses status tokens");

// Sidebar items carry the page's semibold weight, not default body weight.
assert.match(styles, /\.sidebar a \{[^}]*font-weight: 600/, "sidebar items are semibold");

// 12. You-are-here plate and reduced motion.
assert.match(styles, /\.sidebar a\.active\s*\{[^}]*background:\s*var\(--btn\)/, "active nav uses the signage plate");
assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/, "reduced-motion block present");
assert.doesNotMatch(styles, /\.sidebar a\.active::after/, "the open page has no trailing arrow in the sidebar");

// 13. Accent where it matters: bookmarks, ATAK plugin downloads and each screen's main action.
const dashboardView = fs.readFileSync(path.join(root, "views", "dashboard.ejs"), "utf8");
assert.match(dashboardView, /class="btn btn-accent" href="<%= bm\.url %>"/, "bookmarks carry .btn-accent");
assert.match(styles, /body \.btn\.btn-accent,[^{]*\{[^}]*background: var\(--btn\);[^}]*color: var\(--btn-text\);/, ".btn-accent uses the accent fill");
const pluginsView = fs.readFileSync(path.join(root, "views", "plugins.ejs"), "utf8");
assert.match(pluginsView, /class="btn btn-accent" download>Download</, "ATAK plugin downloads are accent");
const mainActions = {
  "mutual-aid.ejs": /class="btn success" id="maCreateBtn"/,
  "cloudtak-marketplace.ejs": /class="btn success" id="mpSubmitPluginSend"/,
  "lookup.ejs": /class="btn success" id="submitLookupBtn"/,
  "plugin-manager.ejs": /class="btn success" type="button" id="uploadPluginBtn"[\s\S]*class="btn success" type="button" id="downloadPluginBtn"/,
  "settings.ejs": /class="btn success" id="cloudtakApiSaveBtn"[\s\S]*class="btn success" id="cloudtakMarketplaceSetupBtn"[\s\S]*class="btn success" id="backupExportStartBtn"/,
};
for (const [view, re] of Object.entries(mainActions)) {
  const src = fs.readFileSync(path.join(root, "views", view), "utf8");
  assert.match(src, re, `${view}: main action uses the accent`);
}

// Dashboard stat cards carry an icon chip; Disk Usage follows the status legend.
const statLabels = dashboardView.match(/<div class="statLabel">[\s\S]*?<\/div>/g) || [];
assert.strictEqual(statLabels.length, 8, "eight dashboard stat cards");
for (const lab of statLabels) {
  assert.match(lab, /<span class="statIcon" aria-hidden="true"><svg /, `stat card has an icon chip: ${lab.slice(-60)}`);
}
assert.match(dashboardView, /\.statIcon\{[^}]*var\(--accent\)/, "stat chips use the accent tint");
assert.match(dashboardView, /#takDiskCard\[data-tone="warn"\] \.statIcon\{[^}]*var\(--pending-text\)/, "disk warn chip is amber");
assert.match(dashboardView, /#takDiskCard\[data-tone="bad"\] \.statIcon\{[^}]*var\(--bad-text\)/, "disk bad chip is red");
assert.ok((dashboardView.match(/if \(window\.syncDiskTone\) window\.syncDiskTone\(\);/g) || []).length >= 2, "live disk updates refresh the tone");
{
  const src = dashboardView.match(/window\.syncDiskTone = function \(\) \{[\s\S]*?\n    \};/);
  assert.ok(src, "syncDiskTone defined");
  const attrs = {};
  const card = { setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } };
  const el = { textContent: "" };
  const window = {};
  const document = { getElementById: (id) => (id === "takDiskCard" ? card : id === "takDisk" ? el : null) };
  new Function("window", "document", src[0])(window, document);
  const toneFor = (text) => { el.textContent = text; window.syncDiskTone(); return attrs["data-tone"] || ""; };
  assert.strictEqual(toneFor("42"), "", "42% is normal");
  assert.strictEqual(toneFor("80%"), "warn", "80% is amber");
  assert.strictEqual(toneFor("89.9"), "warn", "89.9% is amber");
  assert.strictEqual(toneFor("90"), "bad", "90% is red");
  assert.strictEqual(toneFor("--"), "", "unknown has no tone");
}

// Portal Database no longer shows the 1.4.9 data migration panel; the marketplace tile has no (BETA).
assert.doesNotMatch(settingsView, /legacyImport|1\.4\.9 data migration/, "data migration panel removed from Settings");
assert.doesNotMatch(styles, /legacy-import/, "data migration styles removed");
assert.match(settingsView, /settings-hub-card-title">CloudTAK Plugin Marketplace</, "marketplace tile has no BETA label");

// 14. Every Edit button has the pencil and every Members button the members mark.
assert.match(styles, /--icon-members:\s*url\(/, "members icon token defined");
assert.match(styles, /body \.btn\.btn-edit::before,\s*body \.btn\.btn-members::before \{[^}]*var\(--icon-pencil\)/, "Edit buttons show the pencil");
assert.match(styles, /body \.btn\.btn-members::before \{[^}]*var\(--icon-members\)/, "Members buttons show the members mark");
const editViews = {
  "agencies.ejs": /class="btn btn-edit" type="button"\s*onclick="openEditAgency/,
  "groups.ejs": /class="btn btn-edit" type="button"\s*onclick="editGroupName/,
  "templates.ejs": /class="btn btn-edit" type="button" onclick="editTemplate/,
  "mutual-aid.ejs": /class="btn btn-edit" type="button" data-act="edit"/,
  "data-package.ejs": /bEdit\.className = "btn btn-edit";/,
  "data-sync.ejs": /bEdit\.className = "btn btn-edit";/,
  "channel-patch.ejs": /class="btn btn-edit cp-editBtn"/,
  "locate.ejs": /addBtn\(wrap, "Edit", function \(\) \{ beginEdit\(loc\); \}, "btn-edit"\)/,
  "mou_list.ejs": /class="btn btn-edit" type="button" data-overlay-target/,
  "settings.ejs": /class="btn btn-edit" data-custom-client-edit/,
  "integrations.ejs": /class=\\"btn btn-edit\\" type=\\"button\\" data-action=\\"edit\\"/,
  "access-control.ejs": /class=\\"btn success btn-edit ac-edit-btn\\"/,
};
for (const [view, re] of Object.entries(editViews)) {
  const src = fs.readFileSync(path.join(root, "views", view), "utf8");
  assert.match(src, re, `${view}: Edit button carries .btn-edit`);
}
for (const view of ["groups.ejs", "mutual-aid.ejs"]) {
  const src = fs.readFileSync(path.join(root, "views", view), "utf8");
  assert.match(src, /class="btn btn-access btn-members"/, `${view}: Members button carries .btn-members`);
}

// 15. Settings hub is an icon grid: every tile has an icon chip and a description.
const hubTiles = settingsView.match(/<(?:div|a)\b[^>]*class="settings-hub-card"[^>]*>[\s\S]*?<\/(?:div|a)>/g) || [];
assert.ok(hubTiles.length >= 27, "settings hub tiles found");
for (const tile of hubTiles) {
  assert.match(tile, /class="settings-hub-card-icon" aria-hidden="true"><svg /, "hub tile has an icon chip");
  assert.match(tile, /class="settings-hub-card-desc">[^<]+</, "hub tile has a description");
}
assert.match(styles, /\.settings-hub-grid \{[^}]*repeat\(auto-fill, minmax\(min\(100%, 250px\), 1fr\)\)/, "hub tiles fill the row on desktop");
assert.match(styles, /\.main\.settings-page > \.settings-hub \{[^}]*max-width: 1240px/, "hub uses the desktop width");
assert.match(settingsView, /\[sectionTitle, cardDesc, sectionHelp/, "hub search matches tile descriptions");

// 16. Blue notice banners follow the accent; amber/red ones keep fixed status colours.
assert.match(styles, /body \.userReqBanner \{\s*--tone: var\(--accent\);/, "user request notice follows the accent");
assert.match(marketView, /\.mp-banner\.wait \{[^}]*var\(--accent\)[^}]*var\(--accent\)/, "Marketplace wait banner follows the accent");
assert.doesNotMatch(marketView, /\.mp-banner\.wait \{[^}]*--info-text/, "Marketplace wait banner is not fixed blue");
assert.match(styles, /body \.maBannerIncident \{\s*--tone: var\(--danger\);/, "incident banner stays red");
assert.match(marketView, /\.mp-banner\.warn \{[^}]*var\(--warning\)/, "warn banner stays amber");

// 8. Every password / token / API key field is hidden by default with an eye toggle (site-wide rule).
const pwScript = fs.readFileSync(path.join(root, "public", "password-toggle.js"), "utf8");
assert.match(header, /<script src="\/password-toggle\.js" defer><\/script>/, "header loads the shared eye toggle");
assert.match(pwScript, /querySelectorAll\('input\[type="password"\]'\)\.forEach\(addToggle\)/, "every password input gets an eye");
assert.match(pwScript, /MutationObserver/, "inputs added later get one too");
assert.match(pwScript, /if \(hasToggle\(input\)\) return;/, "hand-wired toggles are not doubled");
assert.match(pwScript, /input\.type = show \? "text" : "password"/, "toggle flips visibility");
assert.match(styles, /\.passwordToggle\[aria-pressed="true"\]::before/, "slashed eye follows aria-pressed");
assert.match(settingsView, /const SECRET_KEYS = new Set\(\["SMTP_PASS", "HCAPTCHA_SECRET_KEY"\]\)/, "secret settings render hidden");
assert.match(settingsView, /type="<%= SECRET_KEYS\.has\(key\) \? 'password' : 'text' %>"/);
assert.doesNotMatch(settingsView, /"Hide value"/, "settings toggles use the label the slashed-eye CSS follows");
// Pages without the shared header must wire their own eye for each password input.
for (const f of fs.readdirSync(path.join(root, "views")).filter((n) => n.endsWith(".ejs"))) {
  const src = fs.readFileSync(path.join(root, "views", f), "utf8");
  if (!/type="password"/.test(src) || /include\(["']partials\/header["']/.test(src)) continue;
  const inputs = (src.match(/type="password"/g) || []).length;
  const toggles = (src.match(/class="passwordToggle"/g) || []).length;
  assert.ok(toggles >= inputs, `${f}: every password input needs an eye toggle`);
}
// Secret-looking settings keys must not render as plain text fields.
for (const m of settingsView.matchAll(/renderField\("([A-Z0-9_]+)"/g)) {
  if (/(PASS|SECRET|TOKEN|API_KEY)$/.test(m[1]) && !/^PASSWORD_POLICY_/.test(m[1])) {
    const secretKeys = settingsView.match(/SECRET_KEYS = new Set\(\[([^\]]*)\]\)/)[1];
    assert.ok(secretKeys.includes('"' + m[1] + '"'), m[1] + " must be in SECRET_KEYS");
  }
}

// 9. Every block in styles.css is closed. A lost "}" (the #254 merge dropped two) swallows every
// rule after it into a phone-only @media, e.g. the Appearance menu lost position: fixed on desktop.
{
  const bare = styles.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  let depth = 0;
  let maxDepth = 0;
  for (const ch of bare) {
    if (ch === "{") maxDepth = Math.max(maxDepth, ++depth);
    else if (ch === "}") depth--;
    assert.ok(depth >= 0, "styles.css has an extra }");
  }
  assert.strictEqual(depth, 0, "styles.css has an unclosed { block");
  assert.ok(maxDepth <= 3, "styles.css nests deeper than @media > rule (lost } swallowing later rules)");
}
assert.match(styles, /\.settings-video-stream-configure \.btn \{\s*min-height: 44px;\s*\}\s*\}/, "video stream phone block is closed");

console.log("uiDesignSystem: ok");
