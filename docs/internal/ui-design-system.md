# UI design system ("Airport Wayfinding")

How the portal's shared look works: tokens, components and the rules that keep it consistent. The live map (`public/map.css`, `client/map/`) keeps its own stylesheet; its chrome is aligned to these tokens by the "Portal design alignment" block at the end of `map.css` (see **Live map chrome** below).

## Direction

Airport wayfinding for an admin console: you always know where you are and what the one main action is. Flat charcoal surfaces, hairline borders, small radii, a hyperlegible font readable on a phone in sunlight. The direction contract lives in `.impeccable/surfaces/public-styles-css.md`; product facts in `PRODUCT.md`.

**Visual only.** The design system restyles existing classes. It never requires a markup, ID, `data-*`, route or copy change, and page scripts keep working untouched.

## Rules

- **Signage accent (`--btn`, default blue `#1971c2`, white text) marks "you are here"** (active sidebar link, segmented control selection) **and the primary action** (`.btn.success`). Operators override it with Settings → Branding → Primary Button Color. (Changed from signage yellow to blue at Justin's request; a per-user accent is planned later.)
- **One exception:** on the Users table the enrollment pair keeps colour, quietly: both show a drawn QR mark in accent text; Enroll QR (`.userEnrollQrBtn`) adds an accent tint and hairline, Pref QR (`.userPrefQrBtn`) stays on the row fill. The Mutual Aid row button "QR / Packet" (`.qrPacketBtn`) shares the Enroll QR colours. No solid accent in rows.
- **Status legend, one meaning per colour everywhere:** green active/on, amber pending/warning, red disabled/revoked/destructive, blue info, grey inactive/off. State colour sits in text, dots, borders and chips. Rows and panels are never tinted.
- **Flat:** no glass (`backdrop-filter`), no gradients, no shadows on cards. Only floating layers (modals, popovers) cast a shadow (`--elevate-lg`).
- **Hierarchy by size and weight**, not boxes. Radii: `--radius-sm` 3px chips, `--radius` 4px controls, `--radius-lg` 6px cards and modals.
- **"Group / Channel" wording:** the two words mean the same thing, so visible text says "Group / Channel" or "Groups / Channels" (lowercase mid-sentence). Exceptions: admin (role) groups, "Channel Patch(ing)", "Users & Groups", group type names ("Agency-Specific Group"), CSV headers, and the Live Map "Channels" tab (no room in the 320px panel). One-way patch sides are "Side A" / "Side B". Never reword stored values or API keys. Test: `tests/groupChannelWording.test.js`.

## Tokens (`public/styles.css`, top)

| Group | Tokens |
|---|---|
| Surfaces | `--bg`, `--panel` (sidebar, inset boxes), `--card`, `--raised` (modals), `--input-bg`, `--line` (hairline), `--line-strong` (control borders) |
| Text | `--text`, `--muted` (≥4.5:1 on cards in both themes) |
| Accent | `--btn`, `--btn-text`, `--primary` (= `--btn`), `--accent` (text-safe accent, derived: `--btn` mixed with white on dark, black on light), `--focus-ring` (derived the same way), `--btn-quiet` (solid quiet fill for row buttons and selected menu items) |
| Status | `--success`, `--warning`/`--caution`, `--danger`, `--ok-text`, `--pending-text`, `--bad-text`, `--info-text` |
| Scale | `--radius-*`, `--font-ui`, `--font-mono`, `--ease-out`, `--dur-fast`, `--dur` |

Every legacy token name (`--glass-border`, `--elevate`, `--btn-shadow`, …) stays defined because `map.css` and page `<style>` blocks use them; `tests/uiDesignSystem.test.js` asserts the list.

**Themes:** `:root, body.theme-dark, body.theme-dark-blue` share the dark values; `body.theme-light` overrides. `theme-toggle.js` switches the body class per device (see **Appearance menu**).

**Trap: tokens that reference other tokens resolve on `<body>`.** The appearance menu puts the personal `--btn` / `--btn-text` inline on `<body>`. A token defined on `:root` as `var(--btn)` computes at the root and never sees the override, so `--primary`, `--sidebar-link-active*`, `--font-ui`, `--glass-border` and `--theme-toggle-bg` are (re)defined in a plain `body { }` block.

## Branding (accent and font)

- The accent is per device: blue `#1971c2` by default, or a preset from the appearance menu. The font is the house font (`--site-font` still exists in the CSS but nothing sets it).
- The old Settings → Branding fields **Site-wide Font Family** and **Primary Button Color** were removed. Saved `SITE_FONT_FAMILY` / `PRIMARY_BUTTON_COLOR` values are ignored (the server no longer reads them; the keys stay in the Settings page's known-keys list so they don't show as unknown fields).

## Buttons (roles from existing classes)

| Class | Role | Look |
|---|---|---|
| `.btn` | secondary | card surface, `--line-strong` border |
| `.btn.success` | primary (Create, Save, Send) | `--btn` fill, `--btn-text` |
| `.btn.btn-accent` | accent fill **without** the primary right-align (dashboard bookmarks, ATAK plugin Download on `/plugins`) | `--btn` fill, `--btn-text` |
| `.btn.danger` | destructive | red outline and text, solid red on hover |
| `.btn.warning`, `.btn.caution` | reversible risk (Disable, Skip) | amber outline and text |
| `.btn.qr`, `.btn-access` | legacy one-off colours | secondary |

**Row actions are one family** (`td`, `.cardActionsRow`, `.userActionsRow`): same size, borderless, quiet neutral fill; meaning shows in text colour (red `.danger`, amber `.warning`/`.caution`). The fill is the solid `--btn-quiet` token (not a translucent overlay), so buttons look the same on cards and on the darker phone list rows. Only the Users enrollment pair and Mutual Aid "QR / Packet" carry the accent (see the exception above). Page `<style>` blocks that recolour buttons are overridden with `body …` selectors (same pattern as `body .pagination .btn`); leftover one-off colours (`.qrEmail`, `.btn-grey` → secondary; `.maAddUser`, `.mouSignMethodButton.is-active` → primary) are mapped there too.

## Other shared components

- **Edit and Members buttons:** every Edit button on the site (Users keeps `.userEditBtn`; everywhere else add `.btn-edit`) shows the pencil, and every Members button (`.btn-members`) a two-person mark, both drawn by `::before` masks. Buttons built in page scripts set the class there (`bEdit.className`, Locate `addBtn(..., "btn-edit")`). Phone card strips shrink the mark to 11px; under 380px a five-button strip (Mutual Aid) drops the marks so labels fit. New Edit/Members buttons must carry the class (`tests/uiDesignSystem.test.js` lists the views). The Groups Clone button uses `.btn-clone` (`--icon-clone`).
- **Settings hub:** an organized icon grid. Each `.settings-hub-card` holds `.settings-hub-card-icon` (inline SVG on the Setup My Device chip look: accent 14% tint) and `.settings-hub-card-main` (title + one-line `.settings-hub-card-desc` taken from that dialog's help text). The grid is `repeat(auto-fill, minmax(250px, 1fr))` in a 1240px column (about four across on desktop); the search box stays 560px. Hub search also matches descriptions. Add an icon and description when adding a tile.

- **Sidebar:** items are 600 weight with a slightly softer resting colour (full text colour on hover) so they match the page's semibold labels. Section toggles are uppercase muted labels with a drawn chevron (the `▾` glyph in markup is hidden with `font-size: 0`). The active link is the signage plate alone (no trailing arrow).
- **Password eye** (`.passwordToggle`): a drawn SVG mask icon replaces the emoji, which scripts still set as text and CSS hides with `font-size: 0`. The slashed eye follows `aria-label="Hide password"` or `aria-pressed="true"`.
- **Every secret field gets the eye (rule).** `public/password-toggle.js` (loaded by `partials/header.ejs`) wraps each `input[type="password"]` without a toggle in `.passwordWrap` and adds a `.passwordToggle`, also for inputs added later (MutationObserver). Inputs that already have a hand-wired toggle beside them are skipped; `data-no-password-toggle` opts out. Settings `renderField()` renders keys in `SECRET_KEYS` (`SMTP_PASS`, `HCAPTCHA_SECRET_KEY`) as password inputs; add any new secret key there (`tests/uiDesignSystem.test.js` fails on a `*PASS`/`*SECRET*`/`*TOKEN`/`*API_KEY` key missing from it). Public pages without the header (request access review) wire their own toggle.
- **Page headers with top-right actions** (`.mouPageHeader`) get right padding at ≥991px so they clear the fixed theme toggle.
- **Dashboard:** bookmarks are accent buttons (`.btn-accent`, see Buttons). Each stat card label carries an icon chip (`.statIcon`, inline SVG, same accent tint as the Settings hub; CSS in the page `<style>`). Disk Usage follows the status legend: `window.syncDiskTone()` (defined right after the TAK stats row, called after every live disk update) sets `data-tone="warn"` at 80%+ and `"bad"` at 90%+ on `#takDiskCard`, turning the chip and value amber or red. Stat cards 2-up on phones, donut charts whose border, legend text and font come from the theme tokens (`themeColor()` in `views/dashboard.ejs`). Agency and type slices keep each agency's own team colour (data, matches the map).
- **Page radii:** page `<style>` blocks use `var(--radius)` / `var(--radius-lg)`; pills (`999px`) and circles stay round.
- **Users status legend:** the Status cell gets a dot (green active, red disabled, grey no logins / web only); the phone badge is a bordered chip. Disabled rows are muted text only, never tinted. The list count line (`#msg.ok`) is muted on Users, since a count is not a success.
- **Icons are drawn, not glyphs:** `--icon-arrow`, `--icon-menu`, `--icon-eye`, `--icon-eye-off`, `--icon-pencil`, `--icon-members` (SVG masks on `body`, painted with `currentColor`). The Menu button hides its `☰ Menu` text (`font-size: 0`) and restores "Menu" in `::after`; its accessible name is still the markup text.
- **Status notices** (`.userReqBanner`, `.maBanner`, `.maBannerIncident`, `.channelPatchBanner`, `.mouPendingBanner`): neutral card, tone-coloured dot and border; linked ones get a `→`. Blue (info) notices (`.userReqBanner`, Marketplace `.mp-banner.wait`) use `--accent`, so they follow the personal accent; amber, red and yellow notices keep their fixed status colours. Defined in `styles.css` with `body` selectors so they beat older page-local copies.
- **Settings toggles** (`.settings-toggle`): on = `--success`, off = neutral `--line-strong` (off is a setting, not an alarm).
- **MOU tables:** signed/pending rows colour the Status cell text, not the row.

## Appearance menu (per device)

The **Theme** button in the sidebar footer next to Log Out (`#themeToggle`, `.appearance-btn` in `views/partials/sidebar.ejs`; on phones it is in the Menu drawer, and the map page has it too; public pages have no sidebar and keep the floating sun/moon `.theme-toggle`) opens a small menu built by `public/theme-toggle.js`: Dark / Light and a personal accent from 8 presets (Blue, Green, Yellow, Orange, Red, Purple, Coyote, Grey; Coyote is tactical tan), plus a **Site Default (Blue)** button with its swatch. The site default is not repeated as a swatch. Nothing goes to the server.

- **Storage:** `localStorage` `tak-portal-theme` (`dark`/`light`) and `tak-portal-accent` (`#rrggbb`, absent = site default).
- **No flash:** an inline script at the top of `<body>` in `views/partials/header.ejs` applies both before first paint (the `data-site-btn` dataset it keeps is empty now that no operator colour exists, so Site Default falls back to blue).
- **How the colour reaches everything:** the preset is written inline as `--btn` and `--btn-text` (dark text on light colours, WCAG luminance, `textOn()`). `--accent` and `--focus-ring` are `color-mix()` of `--btn`, so text accents follow too.
- **Public pages** (`data-theme-default-only="true"`: request access, lookup, access review) keep the plain Dark/Light toggle, store nothing and ignore a saved accent.
- A per-user (server-side) preference is a possible later step; this is per browser.

## Phone density

Desktop renders at `zoom: 0.8`; phones get no zoom, so a `PHONE DENSITY` block (`@media (max-width: 640px)`, near the end of `styles.css`) scales type, controls, cards and row buttons down to about the desktop's rendered size. Inputs stay at 16px so iOS Safari does not zoom on focus. Users phone cards put email on its own row and wrap actions as a compact strip (Edit / Enroll QR / Pref QR, then Disable / Delete).

## Users table rows

- Cells are `vertical-align: middle` so text lines up with the action buttons.
- Clicking anywhere on a row that has an Edit button opens Edit (delegated `click` on `#tbody` in `views/users.ejs`; clicks on buttons, links, fields or a text selection are ignored). The row shows a pointer and a faint hover tint.

## Mid widths (991px to full desktop)

- **Zoom and media queries:** `zoom` doesn't change media queries, so above 991px a window of width W has W / 0.8 of layout room. A page breakpoint such as `max-width: 1100px` fires while there is still ~1375px of room, so grids collapse needlessly. Put desktop-range breakpoints at 990px (or use a container query), not 1000-1200px. The shared `.grid3/.grid4`, Data Package's create row and the dashboard grids were moved for this reason.
- **Wide tables:** at ≥991px `.listCardTableWrap` scrolls sideways inside its card, so the page never does, and header labels never wrap. Agencies (ten columns) and Data Sync still scroll a little at 991-1050px.
- **Users list:** `.listCardTableWrap:has(> .usersListTable)` is a size container (`userslist`). Under 1240px of list width (at ≥991px) the table becomes one CSS grid with subgrid rows, two lines per user (username / name, agency / template, email / status, actions spanning both), header included, so sorting still works and columns line up. Above 1240px it is the normal table; at ≤990px the page's card layout takes over.

## Agencies, Templates, Groups tables

- Agencies (`.agenciesTable`) uses the same container-query pattern as Users: below 1500px of list width (desktop only) each agency is two lines, `name abbr county type [region] actions` over `ident state cabbr color [region] actions`. Header cells are placed by their `data-sort` value, so the optional Region column (`.hide-region-column`) just drops a track. Enable/Disable share a width (`.agency-active-toggle-btn`).
- Every `.listCardTable` row is vertically centered. Templates and Groups keep their action buttons on one line at desktop widths; Templates tightens cell padding between 991px and 1150px.

## Setup My Device

- `.btn.tile` is an icon row: chip (`::before`), glyph (`::after`, picked by `--tile-icon`), title, description, and a muted chevron background. Glyphs come from what the tile does: download links, external links, `/plugins`, QR buttons (`scanQrBtn*`, `preferenceScanQrBtn*`, `data-custom-enroll/pref`), manual buttons (`manualLoginBtn*`, `preferenceManualBtn*`), and the four `.deviceTile-*` platforms. Device type tiles (`.deviceTile`) are title only (no description), 18px, centered on a bigger chip; Apple and Android use brand logos (`--icon-apple`, `--icon-android`), Web the globe, PC the monitor.
- "Recommended" is a `.tileBadge` span, never title text. The recommended download is an accent outline (`.btn.tile.success`), not a filled block. Tiles are exempt from the right-aligned primary rule.
- The chosen device type gets `.is-selected` / `aria-pressed` from `markDeviceTile()` in the page script.
- Steps are numbered circles on a rail: `.iosStepNum` wraps "Step N:" in the markup (kept for screen readers, visually hidden) and a CSS counter (`setupstep`, incremented on `.iosStep`) draws the number. A rail joins each numbered step to the next.
- A step with two options (`.iosStep > .grid2`) is a choice, not two tasks: its heading gets a "Choose one" chip, the recommended tile (the one with `.tileBadge`) carries the accent while the other stays quiet, and the grid's own `::after` draws an "or" between them: a small "or" circle between side-by-side tiles, or centered between them when they stack.
- App cards are containers (`setupapp`); the two options stack below 620px of card width.
- App cards sit in `.iosSetupGrid`; `setupGridClass()` in the view picks one, two or three columns from the visible card count, the same on iOS, Android and Web. Never cap a platform at two columns: a third card wraps under the long first card (ATAK) and looks missing (#289, TAK Lite on Android). One column at ≤990px.

## CloudTAK Marketplace

- Page CSS lives in the view's `<style>`. Filters are one segmented control (`.mp-filter-group`); the search label is visually hidden.
- Cards: name, then "By maintainer · Repository" (accent link with an external glyph), description, notes, then a hairline footer with the extra-config status chip on the left and actions on the right. Install is a tinted accent button; Update / Reinstall are solid; Uninstall keeps the danger style. Installed cards get a faint green border.
- `.mp-banner` is a boxed notice using the status tokens (`wait` accent, `warn` warning, `error` danger).

## Live map chrome

The last block of `public/map.css` ("Portal design alignment") puts the map's top bar, panels and controls on the portal look without touching map rendering: portal font, `--radius-lg` corners, 34px top-bar controls (a taller basemap select used to push the bar down over the panel tabs), flat `--card` panels without blur, neutral hovers, and the disconnected banner on the status tokens. Accent **text** in `map.css` uses `--accent` (text-safe); fills and borders keep `--map-accent` (`--btn`). At ≥991px panels and the banner start at `top: 66px` (55px bar + 10px gap).

## Sidebar sections

Links inside a collapsible section (`.nav-section-links a`) are indented (22px) under the section label.

## Field details (all pages)

The FIELD DETAILS section of `public/styles.css` gives every control one look so no page keeps a browser default or a one-off. Selectors are `body:not(.map-page)` (or `body`) so they out-rank page-local rules; **the live map (`body.map-page`) is excluded** (its controls are styled in `map.css`).

- **Dropdowns** (`select` without `multiple`/`size`): `appearance: none` with a drawn grey chevron (data-URI background). Page rules that set `background:` shorthand at higher specificity would drop it.
- **Search boxes**: `input[type=search]` and text inputs whose placeholder starts with "Search" or "Filter" get a magnifier and `padding-left: 36px !important` (the phone input padding would otherwise cover it).
- **Filter dropdown buttons** (`.filter-multiselect .filter-toggle`, `.email-dropdown-toggle`): field surface + the same chevron. Labels no longer include a `▾`; don't add one back in JS.
- **Checkboxes / radios**: drawn (16px, accent fill + `--btn-text` check when checked, indeterminate dash). Pill toggles (`.settings-toggle`, any class containing `toggle`) are excluded.
- **File pickers**: `::file-selector-button` is a quiet button. **Date pickers**: muted calendar mark. **Audit Log date range** (`.audit-date-control`) gets the field box; on phones it is one row (narrower cells, still 16px text).
- **Text**: list counts (`#listMsg`, `#agenciesListMsg`, `#maListMsg`) are muted, not green; empty-state rows are muted; `.alert` / `.alert.error` / `.alert.success` are notices with a full status-tinted border and background (no side bar); `.cert-status` pills, Data Package / Data Sync `.bad` boxes and `--error` use the status legend; `hr` is a hairline; `<details>` summaries use a drawn chevron that turns when open.

## Primary action placement

The page's main accent action (`.btn.success` outside table rows and card action strips) is always right-aligned via `margin-left:auto` + `width:fit-content` (`display:flex` so it works in block, flex and grid parents). Page rules that stretched it full width on phones are overridden on purpose.

**Which buttons get the accent (audited 2.1.9):** the one action that completes the screen or dialog: Create / Save / Submit / Send / Upload, the Plugin Manager upload and URL download, the Mutual Aid create, the public Lookup, the CloudTAK API and SSH save-and-test, and Start export. Not: Next / pagination, Export CSV, Copy, Add Field / Add Row, Cancel, Test-only buttons, and Start import (it replaces data). Row buttons stay quiet except the Users enrollment pair.

## Phone layouts (all pages and modals)

Inside `@media (max-width: 640px)` in the PHONE DENSITY block:

- **Record cards** (`.listCardTable`): one shared compact card look for every list: field labels inline before the value, 2px cell padding, and all actions on one row (`nowrap`, 12px text). The Users card is four lines (username + status, agency right; name, template right; email; actions). Its action strip keeps every icon and full label (pencil + Edit, QR + Enroll QR / Pref QR) at 11.5px, sized to each label so all five fit one row from 360px up; at 320px the strip wraps instead of clipping. Edit's pencil (`.userEditBtn::before`) shows on desktop too. Disabled users keep every button in its normal slot: `views/users.ejs` renders invisible `.userQrSlot` spans where the QR pair would be, `.userToggleBtn` gives Enable and Disable one width, and from 341px the phone strip is a grid with fixed proportional columns (`47fr 77fr 68fr 52fr 46fr`). The QR click handler matches `button.userEnrollQrBtn` / `button.userPrefQrBtn` only, so the slots are inert. About six records fit on a phone screen. Lists without their own named-area grid get name first, fields two per row, long values (email, description, groups, channels, target) on a full row, actions as a wrapping strip. Lists with their own `grid-template-areas` (`.usersListTable`, `.ac-user-table`, `.audit-log-table`, `.connected-clients-table`, `.data-packages-table`, `.data-sync-table-*`) keep their grid and only get the card look. Add a new named-area list to that `:not()` list, or the shared grid will fight its areas (cells overlap).
- **Create forms**: rows of labels (`.agencyCreateRow`, `.createEmailPwdRow`, `.templateTopRow`, `.createMaFields`, `.loc-create-row`, `.data-sync-create-top`, `.createForm.grid2/3`, `.createForm > .row` with 2+ labels) pair two per row; labels bottom-align their control; text areas, checkbox labels and non-label children span the row. Edit Agency / Edit Template editors get the same pairing via their ids. Exception: the Mutual Aid create form (`views/mutual-aid.ejs`) flexes its `.createMaFields` rows so whichever fields are visible fill the row (its dropdowns show and hide fields); two per row at 990px and below, and `.createMaField--wide` fields (title, picked group/data sync, date/time) take a full row on phones. Its phone record cards also opt out of the shared one-row action strip (five buttons overflowed it): a two-column grid of 44px buttons with "Create Additional One Time User(s)" on its own row. Its Status cell is a legend chip (`.maStatusChip`, dot + border; green active, grey inactive, dash when unknown); rows are never tinted.
- **Users create form**: `.createEmailPwdRow` and `.createFinalRow` are `display: contents` on phones, so Template sits beside Radio Callsign. Groups: Channel Behavior spans the row when Hide From Agency Admins is hidden.
- **Toolbars**: Channel Patch search + Select All / Clear All share a row; group filter buttons never wrap their text; pagination stays on one line.
- **Settings hub**: two compact icon tiles per row (chip on top, title, description clamped to two lines).
- **Modals**: 8px from the edges, scroll inside themselves (sticky header and action bar stay visible). Full-screen editors (Edit Group, Members, Edit Agency, Edit Template, Mutual Aid) keep their own full-screen `#id` rules. The Users edit dialog deliberately scrolls its overlay instead (see its comments in `views/users.ejs`).

## Fonts

Atkinson Hyperlegible Next (UI) and Mono, variable WOFF2 in `public/fonts/` (OFL). Served at **`/public/fonts/`** by a dedicated `express.static` mount in `server.js`, because the documented Caddy public bypass (`docs/caddy.md`) allows `/public/*` but not `/fonts/*`; anonymous public pages (request access, locator) would otherwise fall back to system fonts. Never load fonts from a CDN.

## Desktop scale

`html { zoom: 0.8 }` at ≥991px (the same breakpoint as the sidebar; it used to be 1024px, which left a 991-1023px band with the sidebar at full size squeezing every page) still applies site-wide (the map depends on it; see `map.css`). Type sizes are chosen for that scale: body 16px, h1 30px, labels 14px.

## Preview harness

`node --watch-path=scripts/ui-preview scripts/ui-preview/server.js` renders every view with fixture data at http://localhost:4100 (`/__pages` lists them; `?theme=light|dark|dark-blue`, `?accent=%23RRGGBB`). No Postgres, Authentik or worker. It answers `/api/system/health` with `ok: true` (otherwise `stack-health-banner.js` shows the "Unavailable" lock) and stubs the main `/api/*` lists. Missing locals render as `undefined` (retry loop in `renderLenient()`).

## Where the code lives

| Concern | File |
|---|---|
| Tokens, base, shell, components | `public/styles.css` (top sections) |
| Body class, early appearance script, theme toggle markup | `views/partials/header.ejs` |
| Sidebar markup | `views/partials/sidebar.ejs` |
| Appearance menu | `public/theme-toggle.js`, button in `views/partials/sidebar.ejs`, early script in `views/partials/header.ejs` |
| Fonts | `public/fonts/` |
| Guard test | `tests/uiDesignSystem.test.js` |
| Preview harness | `scripts/ui-preview/` |

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Operator colour ignored in light theme | A token like `--primary: var(--btn)` defined only on `:root` | Define it in the `body { }` block |
| Public pages show system font | `/fonts/*` blocked by Caddy forward auth | Load fonts from `/public/fonts/` |
| A page's buttons keep old colours | Page `<style>` block redefines `.btn-*` after `styles.css` | Add a `body .btn.<class>` override in `styles.css` |
| Accent preset ignored on one page | That page renders its own `<body>` without `header.ejs` (public pages do this on purpose) | Expected for public pages; portal pages must use `header.ejs` |
| Preview harness ignores `?theme=` | A saved `tak-portal-theme` in localStorage wins | Clear it, or pick the theme in the menu |
| Preview harness shows "TAK Portal Is Unavailable" | Health stub missing `ok: true` | `fixtures.api()` must answer `/api/system/health` |
