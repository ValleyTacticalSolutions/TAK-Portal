# Change Log

All notable changes to this project will be documented in this file.  Minor quality improvements or tweaks may not be listed.

<!-- 🎉 `New Feature` - -->
<!-- ✨ `Enhancement` - -->
<!-- 🐛 `Bug Fix` - Fixes issue with -->
<!-- ⬆️ `Dependency Update` - -->
<!-- 🔌 `Plugin Update` - -->


## Version History

### v2.1.19 - IN PROGRESS
🐛 `Bug Fix` - Marketplace keeps infra-TAK edits and removes old plugin routes (#357)<br>

### v2.1.18 - 01/01/27
🎉 `New Feature` - Suggest Templates finds users who could share a template<br>
✨ `Enhancement` - Template Review replaces the template migration and CSV preview<br>
✨ `Enhancement` - Mass assign suggests updating the template too<br>
✨ `Enhancement` - Theme button moved to the sidebar next to Log Out<br>
✨ `Enhancement` - Marketplace no longer updates CloudTAK itself, only plugins<br>
🐛 `Bug Fix` - Template edits now reach users on servers with many groups<br>
🐛 `Bug Fix` - Quick CSV import no longer keeps polling after it finishes<br>
🔒 `Security` - Data Sync access debug hides other agencies' missions and groups<br>

### v2.1.17 - 12/31/26
🎉 `New Feature` - Mutual aid can create or link a Data Sync<br>
✨ `Enhancement` - Enroll QR sets callsign, team and role in one scan (TAK Aware) (#342)<br>
✨ `Enhancement` - Groups and channels now read "Group / Channel" across the portal<br>
🐛 `Bug Fix` - Fix CodeQL alerts in mutual aid Data Sync<br>
🐛 `Bug Fix` - Preferences QR team color uses current template (#352)<br>
🔒 `Security` - Agency admins can only see live markers of their own agencies<br>
🔒 `Security` - CSV import now respects agency scope for non-admins<br>

### v2.1.16 - 12/30/26
✨ `Enhancement` - Update password requirement text<br>
✨ `Enhancement` - Group changes reach connected TAK users within seconds (#344)<br>
✨ `Enhancement` - Users must always belong to at least one group<br>
✨ `Enhancement` - Edit User lists password requirements below the password boxes<br>
🐛 `Bug Fix` - Fix TAK.gov link staying "Not linked" after early check<br>
🐛 `Bug Fix` - Block renaming a group onto an existing group's name<br>
🐛 `Bug Fix` - Clearing a user's callsign or phone now clears it locally<br>
⬆️ `Dependency Update` - Build(deps): Bump node-forge from 1.4.5 to 1.5.0<br>
⬆️ `Dependency Update` - Bump minimatch to 11.0.31 (CPU DoS fix)<br>
🔒 `Security` - Agency admins can no longer move groups to other agencies<br>
🔒 `Security` - CSV exports neutralise spreadsheet formulas in cells<br>

### v2.1.15 - 12/28/26
✨ `Enhancement` - Cap CSV user import rows (CodeQL 243)<br>
✨ `Enhancement` - Retry mutual aid expiry delete after failure<br>
✨ `Enhancement` - Stop database save errors from crashing the portal<br>
✨ `Enhancement` - Forward only validated hash in sync/content (CodeQL 240)<br>
🐛 `Bug Fix` - Editing or deleting mutual aid no longer erases new deployments (#266)<br>
🐛 `Bug Fix` - Connected clients recover after TAK certificate or CA changes (#269)<br>
🐛 `Bug Fix` - CSV user import handles quoted fields containing commas<br>
🐛 `Bug Fix` - Directory sync recovers after a database error<br>
🐛 `Bug Fix` - Mutual Aid QR Save Image button no longer squished<br>
🐛 `Bug Fix` - Fix bulk add by source group failing with ambiguous column error<br>
🐛 `Bug Fix` - CloudTAK rebuild stops on a bad compose file list<br>
🐛 `Bug Fix` - Marketplace jobs keep CloudTAK's absolute COMPOSE_FILE paths (#335)<br>
🐛 `Bug Fix` - Saving a custom supported TAK client works again (#324)<br>
🐛 `Bug Fix` - External MOU signature pad now draws on phones and tablets<br>
🐛 `Bug Fix` - Agency admins can filter Groups by Agency scope<br>
⬆️ `Dependency Update` - Build(deps): Bump marked from 18.4.0 to 18.4.4<br>
⬆️ `Dependency Update` - Build(deps): Bump maplibre-gl from 6.22.0 to 6.23.1<br>
⬆️ `Dependency Update` - Build(deps): Bump sanitize-html from 2.18.2 to 2.19.0<br>
⬆️ `Dependency Update` - Build(deps): Bump @tak-ps/node-tak from 12.43.0 to 12.48.0<br>
⬆️ `Dependency Update` - Build(deps): Bump geotiff-geokeys-to-proj4 from 2026.11.15 to 2026.12.12<br>
🔒 `Security` - Escape user and group names in Access Control and Email pages<br>
🔒 `Security` - Group delete preview respects agency admin scope<br>
🔒 `Security` - Group members mutual aid list hides unviewable deployments and logins<br>
🔒 `Security` - TAK.gov plugin download only accepts tak.gov URLs<br>
🔒 `Security` - Agency admins can no longer make device links for Global Admins<br>
🔒 `Security` - Mutual Aid page no longer exposes portal secrets<br>

### v2.1.14 - 12/24/26
✨ `Enhancement` - Escape ui-preview page list output (CodeQL XSS)<br>
🐛 `Bug Fix` - Fix CodeQL alerts in ui-preview, CSV parser and test<br>
🐛 `Bug Fix` - Fix bulk add/remove group on templates failing<br>
🔒 `Security` - Agency admins can only change agencies they manage<br>
🔒 `Security` - Fix script injection through user names in audit log<br>
🔒 `Security` - Access Control blocks editing your own permission overrides<br>
🔒 `Security` - Data Sync search, download and upload respect agency groups<br>
🔒 `Security` - Account lookup requires approved email domains<br>

### v2.1.13 - 12/23/26
✨ `Enhancement` - Remove dead code and merge duplicate helpers; add nano-coding skill<br>
✨ `Enhancement` - TAK Lite app setup for iOS and Android (#289)<br>
✨ `Enhancement` - Groups: Clone button creates the missing read, write or both groups<br>
✨ `Enhancement` - Groups: create read, write and both groups at once<br>
⬆️ `Dependency Update` - Bump @tak-ps/node-tak from 12.42.0 to 12.43.0<br>
⬆️ `Dependency Update` - Bump express-rate-limit from 8.7.5 to 8.7.6<br>
⬆️ `Dependency Update` - Bump @tak-ps/node-cot from 14.61.2 to 14.65.1<br>
⬆️ `Dependency Update` - Bump node-forge from 1.4.4 to 1.4.5<br>
⬆️ `Dependency Update` - Bump typescript from 7.0.2 to 7.1.2<br>
⬆️ `Dependency Update` - Bump domutils to 4.1.2 (denial-of-service fixes)<br>

### v2.1.12 - 12/20/26
✨ `Enhancement` - Visual tweaks to Setup My Device page<br>
✨ `Enhancement` - Live Map hides archived data packages and Data Sync<br>
✨ `Enhancement` - Data Sync adds the agency short name to new mission names (#277)<br>
🐛 `Bug Fix` - Live Map shows only data packages and Data Sync for your channels<br>
🐛 `Bug Fix` - Marketplace jobs that never start now show why (#293)<br>
🐛 `Bug Fix` - Marketplace Uninstall cleans up half-installed plugins (#293)<br>

### v2.1.11 - 12/17/26
🔒 `Security` - Update Docker image to Node 26.15.1 (JSON.parse flaw)<br>

### v2.1.10 - 12/15/26
🎉 `New Feature` - Admin-set video stream QR for the ICU ATAK plugin (#251)<br>
✨ `Enhancement` - Data packages: replace the TAK row to change groups or title (#285)<br>
✨ `Enhancement` - Marketplace Update CloudTAK button keeps plugin changes across updates (#273)<br>
✨ `Enhancement` - Blue notice banners now follow your chosen accent color<br>
✨ `Enhancement` - Settings button to remove the uploaded portal logo<br>
✨ `Enhancement` - Email enrollment and preference links to users from Users page (#243)<br>
✨ `Enhancement` - Data Packages and Data Sync show channel counts<br>
🐛 `Bug Fix` - Marketplace CloudTAK rebuild retries the data.zip download (#275)<br>
🐛 `Bug Fix` - Marketplace keeps Update when a restart cuts off the rebuild (#286)<br>
🐛 `Bug Fix` - Data package group and title edits save on TAK Server 5.8 (#285)<br>
⬆️ `Dependency Update` - Bump axios from 1.21.1 to 1.22.0<br>
⬆️ `Dependency Update` - Bump undici from 8.13.1 to 8.14.1<br>
⬆️ `Dependency Update` - Bump @tak-ps/node-tak from 12.38.0 to 12.42.0<br>
⬆️ `Dependency Update` - Bump maplibre-gl from 6.19.0 to 6.22.0<br>
⬆️ `Dependency Update` - Bump nodemailer from 10.6.3 to 10.6.6<br>

### v2.1.9 - 12/11/26
🎉 `New Feature` - Appearance menu: per-device theme and accent, replaces color/font settings<br>
✨ `Enhancement` - Make the pre-push hook run on macOS and skip Linux-only helper test there<br>
✨ `Enhancement` - Refreshed portal design: new layout, type and controls<br>
🐛 `Bug Fix` - Marketplace shows each plugin's latest GitHub release version<br>
🐛 `Bug Fix` - Live Map shows patched users only in their own channels<br>
🔒 `Security` - Update protobufjs to fix three moderate advisories<br>
🔒 `Security` - Live Map and Data Packages limit packages and markers to user's channels<br>
⬆️ `Dependency Update` - protobufjs updated to 8.8.1 for two denial-of-service fixes<br>

### v2.1.8 - 12/9/26
🔒 `Security` - Agency admins can no longer change Global Admins or gain admin rights<br>
🔒 `Security` - Docker image updated to Node.js 26.15.0 security release (#267)<br>

### v2.1.7 - 12/8/26
🎉 `New Feature` - Plugin Manager moves all plugins to a new ATAK version<br>
✨ `Enhancement` - Plugin Manager redesigned: plugins grouped by ATAK build, with Update all<br>
✨ `Enhancement` - Users Enroll QR can switch between TAK Aware / ATAK, iTAK and custom clients (#252)<br>
✨ `Enhancement` - Edit User shows a live preview of a template's channels<br>
🐛 `Bug Fix` - Plugin Manager TAK.gov and TAKwerx lists now default to latest ATAK<br>
🐛 `Bug Fix` - Adding a plugin's new ATAK build no longer deletes other builds<br>
🐛 `Bug Fix` - Worker no longer crash-loops on a duplicate mutual-aid save (#255)<br>
🐛 `Bug Fix` - Replay v2 Marketplace install no longer fails CloudTAK lint on 14.4+ (#257)<br>
🐛 `Bug Fix` - Marketplace uninstall fails instead of leaving the CloudTAK bundle (#259)<br>
🐛 `Bug Fix` - Changing a user's template now saves the template name to Authentik<br>
⬆️ `Dependency Update` - Bump jimp from 1.6.1 to 2.3.0<br>
⬆️ `Dependency Update` - Bump nodemailer from 10.6.1 to 10.6.3<br>
⬆️ `Dependency Update` - Bump sharp from 0.35.5 to 0.35.6<br>
⬆️ `Dependency Update` - Bump marked from 18.3.0 to 18.4.0<br>
⬆️ `Dependency Update` - Bump milsymbol from 3.0.5 to 3.0.6<br>

### v2.1.6 - 12/6/26
🐛 `Bug Fix` - Marketplace Uninstall refuses without the CloudTAK API connection (#247)<br>
🐛 `Bug Fix` - Dashboard user counts now match the Users list (#249)<br>
⬆️ `Dependency Update` - Bump minimatch from 11.0.9 to 11.0.10<br>

### v2.1.5 - 12/5/26
🎉 `New Feature` - Supported TAK Clients can be limited to selected agencies (#231)<br>
✨ `Enhancement` - Agencies get a permanent ID stamped on users and admin groups (#230)<br>
✨ `Enhancement` - Users on a template carry its colour override as agency colour (#230)<br>
✨ `Enhancement` - Quick Point Dropper now installs over the CloudTAK API only<br>
🐛 `Bug Fix` - Agency colour changes now update existing users (#230)<br>
🐛 `Bug Fix` - County edits on State/Federal agencies no longer change other agencies (#235)<br>
🐛 `Bug Fix` - Agency State dropdown now has separate USA and FED values (#237)<br>
🐛 `Bug Fix` - Marketplace "no CloudTAK checkout" error now names the host searched (#238)<br>
🐛 `Bug Fix` - Fixes failed admin group rename dropping agency admins' access (#236)<br>
🐛 `Bug Fix` - Fixes worker freezing when a template change updates many users (#244)<br>

### v2.1.4 - 12/3/26
🐛 `Bug Fix` - Fixes tak.gov plugin downloads failing for linked accounts (#222)<br>
🐛 `Bug Fix` - Fixes TAKwerx plugin list hitting GitHub rate limits<br>
🐛 `Bug Fix` - Timed-out Marketplace installs now stop the host build (#224)<br>
🐛 `Bug Fix` - Fixes Marketplace API installs failing with blank error during CloudTAK restart (#225)<br>

### v2.1.3 - 12/2/26
✨ `Enhancement` - Edit User saves only on Apply Changes, with unsaved-changes warning<br>
🔒 `Security` - Existing group names containing `|` can no longer grant admin<br>
🐛 `Bug Fix` - Fixes an auto-save condition that was breaking the ability to promote users to admins<br>
🐛 `Bug Fix` - Uninstalling Replay no longer leaves CloudTAK unable to rebuild<br>
🐛 `Bug Fix` - Marketplace removes old LiveWX server route breaking CloudTAK 14.6 builds<br>

### v2.1.2 - 12/2/26
🐛 `Bug Fix` - Marketplace uninstall now removes the plugin image and leftover containers (#217)<br>
🐛 `Bug Fix` - Integration cert API signing works with Let's Encrypt certificate on 8446 (#218)<br>
🐛 `Bug Fix` - Marketplace helper (v11) no longer follows links in the CloudTAK folder when removing, installing or reclaiming plugins (#201)<br>

### v2.1.1 - 12/1/26
✨ `Enhancement` - Live Map mission attachments open in a new tab when clicked<br>
🐛 `Bug Fix` - Channel patch no longer shows a person twice to users in both channels<br>
🐛 `Bug Fix` - A damaged settings.json is no longer overwritten with defaults (#213)<br>

### v2.1.0 - 12/1/26
🎉 `New Feature` - CloudTAK Marketplace installs, updates and removes phone-bundle plugins (CloudTAK 14.2+) through the CloudTAK API, with no SSH or rebuild (#190)<br>
🎉 `New Feature` - CloudTAK API connection in Settings → CloudTAK Plugin Marketplace (URL + admin token), with a banner when it is not working (#132)<br>
🎉 `New Feature` - Live Map custom ATAK icon sets: import an iconset ZIP under Settings → Live Map (#143)<br>
✨ `Enhancement` - TAK Server 5.6+ signs and revokes integration certs through TAK's API instead of SSH, falling back to SSH when needed (#195)<br>
✨ `Enhancement` - CloudTAK Marketplace skips updates a plugin's minimum CloudTAK version rules out (#189)<br>
✨ `Enhancement` - Removing a TAK Portal user also erases their CloudTAK profile (#132)<br>
✨ `Enhancement` - Plugins removed from the Marketplace catalog can no longer be installed or updated, only removed<br>
🔌 `Plugin Update` - Air Aware 3.0 installs as a plugin only, with no server route or rebuild<br>
🐛 `Bug Fix` - Live Map only overlays georeferenced images; other mission attachments are listed (#203)<br>
🐛 `Bug Fix` - Marketplace no longer lists CloudTAK 14.5's built-in plugins as installed<br>
🐛 `Bug Fix` - Marketplace jobs no longer break CloudTAK `./cloudtak.sh update` with permission errors<br>
🐛 `Bug Fix` - Marketplace uninstall now removes the plugin's Docker container, such as `cloudtak-print` (#197)<br>
🐛 `Bug Fix` - Marketplace root access on a separate CloudTAK SSH host no longer fails or mails root (#178)<br>
🐛 `Bug Fix` - Marketplace cards no longer show stale Update buttons after a job completes<br>
⬆️ `Dependency Update` - Node.js 26 base image, minimum Node now 26 (#166)<br>

### v2.0.43 - 11/25/26
✨ `Enhancement` - Settings → SMS now has an SMS Consent Notice toggle. When on, you type your own notice and Request Access shows it under the optional Phone Number field with a checkbox the user must tick to agree before submitting a phone number (#142)<br>
✨ `Enhancement` - TAK Server SSH setup and CloudTAK Marketplace SSH setup now have a Key Type choice: RSA 4096 (default), ECDSA P-256, P-384 or P-521, so FIPS-mode hosts that block other key types can be used. Picking a different type replaces the saved key and installs the new one on the host (#60)<br>
✨ `Enhancement` - Settings → Supported TAK Clients lets you add your own TAK client app with a name, platform (iOS, Android, Web or PC), download link (or the address to open for Web), which enrollment QR it reads (Standard / ATAK or iTAK), whether it reads the preference QR, an optional URL scheme for "Open In App" (use `{host}`, `{username}` and `{token}`), and short instructions. Each custom client appears in its platform block with the handle, star, toggle, Edit and Remove like the built-in clients, and shows as a card on Setup My Device with the usual steps, reusing the existing enrollment QR, token lifetime and audit log (#147)<br>
🐛 `Bug Fix` - CloudTAK Marketplace page no longer keeps polling in the background after your login expires. It now stops, shows "Session expired, please reload this page to sign in again.", and also stops after repeated failed requests, so a forgotten tab no longer loads the sign-in server about once a second (#183)<br>
🐛 `Bug Fix` - Backend Change - CloudTAK Marketplace host scan no longer times out on hosts running many CloudTAK containers. It used to run one `docker exec` for each plugin folder in every CloudTAK container (49 calls on a typical host, over the 60-second limit). It now runs one per container and only checks the API service container, falling back to all CloudTAK containers when no API container is found (#165)<br>
🐛 `Bug Fix` - Backend Change - A failed CloudTAK Marketplace install (for example the Print image pull timing out during the rebuild) no longer leaves a half-installed plugin folder behind. The failed job now removes the partial folder, so a folder check cannot report the plugin as installed and it can be installed again cleanly (#181)<br>

### v2.0.42 - 11/24/26
🐛 `Bug Fix` - Backend Change - CloudTAK Marketplace no longer runs a `<priv> -n true` probe before elevating on the host. Hosts with narrow grants refused it, which mailed a refusal notice to root on every run and skipped commands that were actually granted. The real command is now tried directly, and only a refusal moves on to the stored password (#178)<br>
🐛 `Bug Fix` - Backend Change - CloudTAK Marketplace no longer keeps showing an old installed plugin version (e.g. Incident Manager stuck at v0.1.4-ccso) after a reinstall or update. Install now removes older copies of the plugin from every other CloudTAK plugin folder (the host scan listed the first copy it found), the cached version is only reused for the same installed commit, and the host scan keeps the plugin version (#177)<br>

### v2.0.41 - 11/23/26
🔒 `Security` - Group names can no longer contain `;`, `|` or `,` when a group is created or renamed (manual, auto-create, Mutual Aid and agency admin groups). Portal login reads the Authentik groups header by splitting on those characters, so a group named like `tak_x|<admin group>` could be read as membership in the admin group and let an agency admin act as a global admin. Existing groups keep working and can still be edited without renaming them<br>
🐛 `Bug Fix` - CloudTAK Marketplace rebuilds no longer fail with `Cannot find module './safeRegex'` while aligning plugins (the align script is copied alone to the host, so it now carries its own helper)<br>
🐛 `Bug Fix` - CloudTAK Marketplace install/update/uninstall, host scan and Caddy deploy no longer fail with `FAILED CHECKOUT_OK path=...` on hosts whose `~/.bash_logout` returns an error: the scripts now trust their own result line when SSH reports a non-zero exit after they finished<br>
🐛 `Bug Fix` - Backend Change - CloudTAK Marketplace host scan now waits its 5-minute interval after a failed scan instead of retrying every 15-30 seconds, which kept an idle host's CPU busy with SSH logins and docker work (#165)<br>
🔒 `Security` - Backend Change - Security hardening from CodeQL review: all outbound HTTP requests go through a URL guard (http/https only, known hosts only, no link-local/metadata ranges); file paths for uploads, backups, plugins and templates are confined to their data folders; slow regular expressions run in linear time; remote SSH commands share one quoting helper; error responses and HTML output are escaped or fixed-text (MOU, Mutual Aid, Settings, Data Packages, Setup My Device, map video player); mission passwords move from the URL to a header; CDN scripts carry SRI hashes; IDs use crypto randomness<br>
🐛 `Bug Fix` - Backend Change - Docker image hardening: base image pinned by digest, Alpine packages upgraded at build, npm/corepack removed from the runtime image, and Dependabot now watches Docker and GitHub Actions<br>
✨ `Enhancement` - Backend Change - package.json now contains a cloudtak-marketplace-version so that changes to cloudtak marketplace logic and plugins can be tracked more accurately<br>

### v2.0.40 - 11/22/26
🐛 `Bug Fix` - CloudTAK Marketplace no longer lets an out-of-range installed plugin (e.g. Replay past its supported CloudTAK) poison every other Marketplace install/rebuild: those plugins' API files stay out of OXLint, align snapshots/restores the lint tree on failure, API lint is preflighted before a no-cache rebuild (abort naming the file/plugin), batch CSP updates defer `api` recreate until the shared rebuild, and rebuild failures attribute the culprit plugin instead of failing every job with the same text (#146)<br>
🐛 `Bug Fix` - CloudTAK Marketplace no longer re-adds host `pdfjs-dist` after Rubber Sheet's install.sh removes it when PDF.js is vendored under `lib/vendor/pdfjs`; leftover host entries are dropped, and only legacy installs without the vendor still get `pdfjs-dist` seeded (#146)<br>
🐛 `Bug Fix` - Fixes mobile view on CloudTAK Marketplace

### v2.0.39 - 11/21/26
🐛 `Bug Fix` - CloudTAK Marketplace strips leftover `// @ts-nocheck` from plugin API routes during align (so OXLint `ban-ts-comment` no longer blocks every install/update/uninstall after 2.0.38), and uninstall removes every `server/*.ts` route a plugin copied (e.g. `d4h-sync.ts`), not only `plugin-$id.ts` (#144)<br>
🔒 `Security` - Added per-client rate limiting (default 1200 requests/minute, `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` to tune) to all portal routes, resolving CodeQL `js/missing-rate-limiting` (ops #67). `X-Forwarded-For` is only trusted when the peer is loopback/private (or `TRUSTED_PROXIES`)<br>
✨ `Enhancement` - Docker TAK Server support: Settings → Connection & Certificates has a TAK Server type switch (Standard server by default, or Docker server) with a container name and an external enrollment host. In Docker mode, integration certs, CoreConfig edits and TAK Server restart go through the container over SSH, and QR/enrollment links use the external host instead of the internal TAK URL (#61, #27)<br>
✨ `Enhancement` - Agencies page now requires a domain to be entered before enabling auto-approve access requests<br>
✨ `Enhancement` - Email is now clickable in the pending user request table<br>
🐛 `Bug Fix` - Fixes integration delete failing with `unknown user tak` on Docker TAK Server hosts: the stored-password cert repair and plugin update uploads now go through the container in Docker mode, and the error now says to switch TAK Server mode to Docker<br>
🐛 `Bug Fix` - CloudTAK Marketplace only installs into a verified checkout (`api/package.json` + compose): prefers the running compose project's working dir, self-heals a stale saved path (e.g. leftover `/root/CloudTAK` after infra-TAK re-home), never fabricates a tree via reclaim, and reclaim-as-root uses the checkout owner so takwerx-owned trees stay writable<br>
🐛 `Bug Fix` - CloudTAK Marketplace writes a Portal-marked `Dockerfile.dockerignore` when upstream excludes `app/plugins/*` (CloudTAK 13.122.8+), so native `./cloudtak.sh update` / marketplace rebuilds keep installed plugins in the api image; leaves infra-TAK and operator dockerignore files untouched<br>

### v2.0.38 - 11/20/26
✨ `Enhancement` - TAK Beacon added to Supported TAK Clients within Settings / Setup My Device<br>
✨ `Enhancement` - Locate API exposes `GET/POST /api/locate/user-agreement` so CloudTAK Locator can show and accept the portal user agreement over the existing bridge<br>
🔌 `Plugin Update` - Adds Cam Depot (dfndr13) to the CloudTAK Marketplace catalog: public traffic cameras from the TAKWERX Cam Depot catalog on the CloudTAK map<br>
🔌 `Plugin Update` - Adds Terrain Data Downloader to the CloudTAK Marketplace catalog: download US state elevation and OSM snapping layers into CloudTAK (admin only)<br>
🔌 `Plugin Update` - Adds Air Aware to the CloudTAK Marketplace catalog: TFRs, NOTAMs, airspace, UAS layers, METARs, and a UAS flight planner<br>
🐛 `Bug Fix` - CloudTAK Marketplace no longer opts plugin API routes out of CloudTAK 13.124+ OXLint (`@ts-nocheck` / ignorePatterns); plugins must ship clean routes with `Auth.security` where needed (#133)<br>
🐛 `Bug Fix` - Agency Admin assign and agency Save no longer insert a duplicate AgencyAdmin group row that failed Authentik sync on `groups_authentik_pk_key` for about an hour (#141)

### v2.0.37 - 11/18/26
🔌 `Plugin Update` - Adds CrossTAK (takwerx) to the CloudTAK Marketplace catalog: see other agencies' TAK Servers on your CloudTAK map with your own account on each (#135)<br>
🐛 `Bug Fix` - Fixes CloudTAK Marketplace Deploy failing at the API lint step on CloudTAK 13.124.0, where the API lints with OXLint instead of ESLint (#133)<br>
🐛 `Bug Fix` - Fixes issue with groups and users made while the Authentik sync runs vanishing from the portal for about 30 seconds because the sync cleanup deleted them (#137)<br>
🐛 `Bug Fix` - Data Sync upload ignores a non-array `req.files` value instead of indexing into it (CodeQL type-confusion alerts, ops #50)<br>
⬆️ `Dependency Update` - sanitize-html 2.18.1 → 2.18.2 (#126)<br>
⬆️ `Dependency Update` - proj4 2.22.0 → 2.23.0 (#127)<br>
⬆️ `Dependency Update` - maplibre-gl 6.16.0 → 6.18.0 (#128)<br>
⬆️ `Dependency Update` - ejs 3.1.10 → 7.0.2 (#129)<br>
⬆️ `Dependency Update` - undici 7.30.1 → 8.12.4 (#125)

### v2.0.36 - 11/15/26
✨ `Enhancement` - CloudTAK Marketplace shows a version bubble on plugins that publish a version (latest version for available plugins, installed version, or installed → latest when an update exists); plugins without a version show no bubble (#113)<br>
✨ `Enhancement` - Mutual Aid - Enrollment QR modal has a "Show Details" button that shows the host, username, and password in plain text (#121)<br>
🐛 `Bug Fix` - Fixes issue with CloudTAK marketplace installs (Replay, Rubber Sheet) hanging at "Aligning marketplace plugins" on infra-TAK hosts because docker commands waited on the open SSH stdin

### v2.0.35 - 11/12/26
✨ `Enhancement` - Faster `./takportal update` image rebuilds: multi-stage Dockerfile caches the map client build and prod `node_modules` so server/view-only changes skip the ~70s map/prune step; add `.dockerignore` to shrink build context<br>
🐛 `Bug Fix` - Fixes issue with console sessions failing due to a pseudo-terminal

### v2.0.34 - 11/12/26
✨ `Enhancement` - Agencies - Modifying an agency's prefix/suffix is now allowed via the edit modal<br>
✨ `Enhancement` - Data Sync - Allows for multiple groups/channels to be selected for a DS Mission<br>
✨ `Enhancement` - Data Package - Allows for groups/channels to be selected for Data Packages<br>
✨ `Enhancement` - Channel Patching - Data Syncs are now included in the patch when channel patches are active<br>
🐛 `Bug Fix` - CloudTAK Marketplace drifted patch applicator picks one `atlas-database.ts` layout variant (main, then `.v*`) instead of applying every Replay v1.5.0 variant to the same file<br>
🐛 `Bug Fix` - CloudTAK Marketplace install and uninstall continue when the server refuses a pseudo-terminal (#109)<br>
⬆️ `Dependency Update` - Security overrides for glob, minimatch, and brace-expansion; node-forge 1.4.3; nodemailer ^10.4.1 (lockfile 10.5.0); within-range refreshes for @tak-ps/node-cot, @tak-ps/node-tak, axios, dotenv, marked, and sanitize-html (#108)

### v2.0.33 - 11/10/26
✨ `Enhancement` - Improves handling for icon matching<br>
🐛 `Bug Fix` - Directory sync deletes local users and groups removed from Authentik (including previously orphaned rows), and treats Authentik 404 on delete as already gone (#99)<br>
✨ `Enhancement` - New integration data feeds default Authentication Type to Anonymous instead of X.509 (#98)<br>
✨ `Enhancement` - When the user phone setting is on, Request Access and the pending-request approve form show an optional phone field after radio callsign. The label is "Phone Number (optional)". A phone entered on the request is kept through approval and stored as attribute phone. It stays hidden, and is not saved, when the setting is off (#96)<br>
🐛 `Bug Fix` - Fixes issue with CloudTAK Marketplace Docker pulls treat "received unexpected HTTP status" as a transient failure and retry<br>
⬆️ `Dependency Update` - #101 @tmcw/togeojson 7.1.2 → 7.1.3, #102 jimp 0.22.12 → 1.6.1, #103 axios 1.20.0 → 1.21.0, #104 express 5.2.1 → 5.3.0, #105 proj4 2.21.0 → 2.22.0


### v2.0.32 - 11/6/26
🐛 `Bug Fix` - Fixes further issues with channel patching to resolve duplicates

### v2.0.31 - 11/5/26
✨ `Enhancement` - Optional phone number field added to users page - Must be enabled in Settings, Branding & Appearance<br>
✨ `Enhancement` - Channel Patching - Adds support for uni-directional patches<br>
🐛 `Bug Fix` - CloudTAK Marketplace refuses a plugin install when the checkout is outside the range declared in install.sh (Replay on 13.114.2), reports that instead of a permissions error, and does not partially apply a core patch such as atlas-database.ts (#75)<br>
🐛 `Bug Fix` - CloudTAK Marketplace Deploy To Caddy ignores Caddy info/warn lines when `caddy validate` fails only with permission denied on `/var/log/caddy` or `/var/lib/caddy`. Syntax errors and permission errors on other paths still stop the deploy (#76)<br>
🐛 `Bug Fix` - Fixes issue with channel patching failing due to duplicated keys<br>
⬆️ `Dependency Update` - #91 - Bump pg from 8.16.3 to 8.23.1, #90 - Bump milsymbol from 3.0.4 to 3.0.5, #89 - Bump geotiff-geokeys-to-proj4 from 2024.4.13 to 2026.10.9, #88 - Bump esbuild from 0.28.1 to 0.28.2, #87 - Bump dotenv from 17.4.2 to 18.0.9

### v2.0.30 - 1/1/26
✨ `Enhancement` - Restrict allowed special characters for usernames based off TAK Server testing<br>
🐛 `Bug Fix` - Fixes issue with adm users<br>

### v2.0.29 - 10/30/26
🐛 `Bug Fix` - Live Map markers no longer strobe under MapLibre 6: disable symbol fade, stop camera view pushes on every CoT batch, and only rewrite GeoJSON features when geometry/properties actually change<br>
🐛 `Bug Fix` - CloudTAK Marketplace `apply-caddyfile` runs `caddy validate` as the `caddy` user (not root) so Deploy To Caddy cannot read root-only files or create root-owned logs via crafted Caddyfile directives (#81)

### v2.0.28 - 10/30/26
🐛 `Bug Fix` - Fixes issue with live map failing to load

### v2.0.27 - 10/30/26
🐛 `Bug Fix` - Fixes issue with filtered groups appearing in the user edit modal

### v2.0.26 - 10/29/26
🐛 `Bug Fix` - Data Sync create mission no longer reassigns an existing mission (case-insensitive name) into the creator's agency group (#80)<br>
🐛 `Bug Fix` - Directory outbox: create_user persists Authentik pk before follow-up steps, recovers from username/group name conflicts, and skips unsynced local group UUIDs; password/email edits refuse users still syncing (#79)<br>
🐛 `Bug Fix` - CloudTAK Marketplace Deploy To Caddy treats `caddy validate` permission-denied on log/data paths as inconclusive and continues (#76)<br>
🐛 `Bug Fix` - Groups edit now updates type metadata for all agency/county/region/state/global conversions (clears ownership detail + agency-only private flag); multi-agency admins can reassign among managed agencies<br>
⬆️ `Dependency Update` - nodemailer 10.x, sanitize-html 2.18.x, maplibre-gl 6.16.0 (ESM vendor + worker), node-forge 1.4.2, plus overrides for proxy-addr, follow-redirects, fast-uri, brace-expansion, source-map-js (#77)

### v2.0.25 - 10/28/26
✨ `Enhancement` - Mutual Aid delegated agency admins can now access data syncs linked to the mutual aid channel from the Data Sync page and the Live Map<br>
✨ `Enhancement` - Agency edit modal now includes a toggle to hide individual agencies from the request access page<br>
🐛 `Bug Fix` - Fixes issue with Agencies edit modal not allowing multiple email domains to be entered due to auto-save logic conflicts

### v2.0.24 - 10/27/26
(Finally a release not related to CloudTAK plugins... I know!!)
✨ `Enhancement` - Auto Create Group / Channel now supports BOTH/READ/WRITE formats and agency specific groups have the option to hide from agency admins

### v2.0.23 - 10/27/26
✨ `Enhancement` - CloudTAK Marketplace Save .txt appends TAK Portal version and host/SSH/instance details for troubleshooting<br>
🐛 `Bug Fix` - CloudTAK Marketplace: when leftover `cots.ts` still passes `replay` but `SubmitCotsRequest` lacks it, healers add the type field so API image `tsc` no longer fails with TS2353<br>
🐛 `Bug Fix` - CloudTAK Marketplace page was blank after Save .txt diagnostics: EJS escaped the portal version as `&quot;…&quot;`, which broke the page script<br>
🐛 `Bug Fix` - CloudTAK Marketplace Deploy To Caddy on takwerx/infra-TAK no longer fails with `sudo: a password is required` backing up `/etc/caddy/Caddyfile`; uses marketplace-helper `apply-caddyfile`<br>
✨ `Enhancement` - CloudTAK Marketplace shows Redeploy To Caddy when routes are already present (rewrites the Caddyfile entry and reloads)<br>
🐛 `Bug Fix` - CloudTAK Marketplace: when Rubber Sheet is installed, rebuilds (e.g. LiveWX update) no longer fail vite resolve of `pdfjs-dist` — host `app/package.json` is re-seeded before image build

### v2.0.22 - 10/26/26
🐛 `Bug Fix` - CloudTAK Marketplace: Replay drift repair no longer warns `Cannot find module './cloudtakMarketplace.patch'` when align runs from `/tmp` (#73)<br>
🐛 `Bug Fix` - CloudTAK Marketplace: leftover queued/running jobs are marked failed on worker startup after a portal restart, so installs are not locked until Cancel (#74)<br>
⬆️ `Dependency Update` - sharp 0.35.5, multer 2.5.0, undici 7.30.1, axios 1.20.0, @xmldom/xmldom 0.9.12 (#72)

### v2.0.21 - 10/26/26
✨ `Enhancement` - Button added to CloudTAK Marketplace to request URLs to be added for new plugins<br>
🔌 `Plugin Update` - Added Search Containment, Measure, Skydio from clptak (Skydio remains untested)

### v2.0.20 - 10/25/26
🐛 `Bug Fix` - CloudTAK Marketplace: for host/systemd Caddy, publish Print on `127.0.0.1:5010` and Deploy To Caddy uses loopback upstreams (existing `(cloudtak_print)` blocks still not overwritten) (#69)

### v2.0.19 - 10/25/26
✨ `Enhancement` - CloudTAK Marketplace no longer installs a host `NOPASSWD: ALL` sudoers drop-in; uses a fixed-verb `/usr/local/libexec/tak-portal/marketplace-helper`, removes leftover `tak-portal-marketplace` sudoers on update/handshake, and stops mounting `/etc/sudoers.d` into elevate containers (#68)<br>
✨ `Enhancement` - CloudTAK Marketplace: when SSH user is `takwerx` (infra-TAK), auto-deploy `marketplace-helper` before stripping leftover broad sudoers, and prefer `/opt/infratak/.shims` on PATH so docker works without a Portal SSH handshake<br>
🐛 `Bug Fix` - Fixes issue with CloudTAK Plugin Marketplace causing errors with package-lock.json<br>
🐛 `Bug Fix` - CloudTAK Marketplace: hide HelloWorld/uDash while their GitHub repos 404; unhide Replay; rewrite Print `API_INTERNAL_URL`/`TILES_INTERNAL_URL` to stock compose service names; clearer "plugin repository not found" on clone failure (#69)<br>

⬆️ `Dependency Update` - Body-Parser 2.4.0

### v2.0.18 - 10/22/26
✨ `Enhancement` - Adds a TXT file button to CloudTAK Plugin Marketplace to assist with troubleshooting failed installs<br>
✨ `Enhancement` - CloudTAK Plugin Marketplace: Replay temporarily hidden from the catalog UI (install/detect code retained) until upstream patches support current CloudTAK

### v2.0.17 - 10/22/26
✨ `Enhancement` - New Integrations no longer carry the "nodered-" prefix<br>
✨ `Enhancement` - Hidden Prefixes are now automatically migrated to user/group attributes and manual settings cleared after the full background migration (this is a backend change, no visual indications)<br>
✨ `Enhancement` - Users Page - Global admins and Multi-Agency Admins now will have the create user - agency dropdown defaulted to their own agency<br>
🐛 `Bug Fix` - Fixes issue with legacy CloudTAK plugins failing to install/uninstall

### v2.0.16 - 10/22/26
🎉 `New Feature` - CloudTAK Plugin Marketplace now implemented.  Visit Server Settings page to enable the addon and configure an ssh connection.<br>
🐛 `Bug Fix` - Fixes issue with improper dashboard group count

### v2.0.15 - 10/21/26
✨ `Enhancement` - Mutual Aid packet QR code for ATAK now serves the locally uploaded apk rather than Google Play store if one exists<br>
✨ `Enhancement` - Users - Status of a user will now indicate "Web Only" if the user has only logged into web and has never generated a client cert by enrolling a client application<br>
🐛 `Bug Fix` - Fixes issue with admin sided password reset button failing to apply

### v2.0.14 - 10/19/26
🐛 `Bug Fix` - Fixes issue with Integration Data Feed creation failing

### v2.0.13 - 10/19/26
✨ `Enhancement` - Data Sync - Download button for HTML changed to ZIP file<br>
🐛 `Bug Fix` - Fixes issue with mass group assignments failing due to improper IDs

### v2.0.12 - 10/17/26
🐛 `Bug Fix` - Fixes issue with review access email links not allowing for manual group selection<br>
🐛 `Bug Fix` - Fixes issue with global admins receiving user access requests when an agency admin is present<br>
✨ `Enhancement` - Review Access Request emails now have a unique URL sent PER ADMIN that is scoped to that admin's access level


### v2.0.11 - 10/15/26
🐛 `Bug Fix` - Fixes issue with mutual aid created groups not appearing as group options on the Integrations page

### v2.0.10 - 10/13/26
🐛 `Bug Fix` - Fixes issue with plugin sync no longer reporting success when APKs fail to copy

### v2.0.9 - 10/13/26
✨ `Enhancement` - Adds a configurable password policy set in settings<br>
🐛 `Bug Fix` - Fixes issue with certificate timeout issues when revoking user certs<br>
🐛 `Bug Fix` - Fixes issue with non-root SSH users service

### v2.0.8 - 10/9/26
🐛 `Bug Fix` - Fixes issue with Pending User Requests remaining on the list after Create User when Authentik sync takes longer than expected<br>
🐛 `Bug Fix` - Fixes issue with Users modal not showing the list of agencies when setting up a multi-agency admin<br>
✨ `Enhancement` - Mutual Aid Incidents/Events/Standbys are in an "inactive" mode until a user enrolls with the one-time username.  The count of users on the mutual aid is reflected on the dashboard and Mutual Aid page.

### v2.0.7 - 9/25/26
🐛 `Bug Fix` - Fixes issue with Data Sync missions created in TAK Portal not applying group and default role to TAK Server (subscribers could subscribe but not add content via send/lasso)

### v2.0.6 - 9/20/26
✨ `Enhancement` - Connected Users and Connected Integrations card logic updated to be more efficient<br>
✨ `Enhancement` - Total User count updated to reflect both active and disabled users

### v2.0.5 - 9/17/26
🐛 `Bug Fix` - Fixes issue with Groups, Mutual Aid, etc - Pages not honoring removed members.  (In the backend there was a power struggle between postgres and authentik leading to no actions being taken

### v2.0.4 - 9/17/26
🐛 `Bug Fix` - Fixes issue with non-functioning / improper logic for preference QR codes on the setup my device page

### v2.0.3 - 9/16/26
🐛 `Bug Fix` - Fixes issue with a small memory leak caused by TAK Portal.  Fix implemented to reuse and reduce tomcat sessions.<br>
🐛 `Bug Fix` - Fixes issue with the Update Available pill showing when the beta version is ahead of the stable version

### v2.0.2 - 9/16/26
✨ `Enhancement` - Dashboard - Client version added on desktop view<br>
✨ `Enhancement` - Users - Database built for Status column to include the role of the user and flag users that have never signed into Authentik or generated a TAK client cert<br>
✨ `Enhancement` - Access Control - Updated list of permissions to match the new sidebar (will be planning to relocate this page to a modal in the near future)

### v2.0.1 - 9/14/26
✨ `Enhancement` - Mutual Aid - Page reorganized to match the simplicity and structure of the groups page<br>
✨ `Enhancement` - Mutual Aid - Changed wording from "Sub-Event,Incident,Standby" to "Additional One Time Users" and implemented logic to create multiple one time users at once using auto or custom naming<br>
✨ `Enhancement` - Mutual Aid - Events, Incidents, and Standbys can be delegated to agency admins to manage<br>
✨ `Enhancement` - Groups - Agency admin access moved to the Members popup modal

### v2.0.0 - 9/10/26
🎉 `New Feature` - TAK Portal 2.0.0 introduces two additional containers, a postgres container and a worker container.  Both of these paired together greatly improve performance and usability of TAK Portal at scale (easily handling 1,000+ users)<br>
🎉 `New Feature` - Locate functionality has been rebuilt from the ground-up and no longer relies on built in TAK Server for full functionality.  This shift allows admins to have better control of their locators, historical data, and channel/data sync selection<br>
🎉 `New Feature` - Added option to agencies page (per agency) to "auto approve" user requests and assign the agency's defualt template.  This can be restricted to specific domains.<br>
✨ `Enhancement` - Dashboard, Users, Groups, Agencies - Pages reorganized to provide easier access to functions<br>
✨ `Enhancement` - Channel Patching and Locate Persons pages are now accessible and scoped for agency admins<br>
✨ `Enhancement` - Integration cert download now includes the intermediate cert to assist with setting up 3rd party devices such as Skydio UAS platforms<br>
✨ `Enhancement` - Plugin Manger page now includes a plugin library from TAKwerx as well as fixes to keep tak.gov plugin library alive without a need to keep resyncing to an account<br>
✨ `Enhancement` - Page colors have been optimized for a more modern feel


### v1.4.9 - 9/4/26
✨ `Enhancement` - Dashboard - Charts - When more than 8 items are shown, the key is hidden<br>
🐛 `Bug Fix` - Fixes issue with incorrect hover actions/placement on charts<br>
🐛 `Bug Fix` - Fixes issue with improper margins on page one of the mutual aid packet.

### v1.4.8 - 9/2/26
🐛 `Bug Fix` - Fixes issue with .env file getting replaced after 1.4.6 change

### v1.4.7 - 8/31/26
✨ `Enhancement` - Integrations - Now allows for multiple groups to be selected for a single integration cert/data feed

### v1.4.6 - 8/30/26
✨ `Enhancement` - STANDALONE TAK PORTAL INSTANCES ONLY - Update script changed to ensure that users are recieving the latest stable release version unless "BETA MODE" is enabled in settings.  If beta mode is enabled, each update will pull the latest files from main branch for testing purposes.

INFRATAK INSTALLS ARE NOT AFFECTED BY THIS CHANGE.  AN UPDATE TO INFRATAK WILL BE DONE IN THE NEAR FUTURE TO MIMIC THIS BEHAVIOR.

### v1.4.5 - 8/30/26
VERSION BUMP FOR TESTING

### v1.4.4 - 8/30/26
✨ `Enhancement` - Adds support for dzdo commands through a toggle on the connections page in settings (if you don't know what that is... you are blessed and don't change it :)

### v1.4.3 - 8/28/26
⬆️ `Dependency Update` - Node Forge

### v1.4.2 - 8/28/26
✨ `Enhancement` - All pages optimized for better functionality and ease of use on mobile<br>
✨ `Enhancement` - Updated request access one time link that is sent to global admins when a user requests access to a new agency now prompts the admin for the agency creation form

### v1.4.1 - 8/26/26
✨ `Enhancement` - Open Addresses added to Live Map settings to provide enhanced address lookup.  A free api key must be obtained and entered.  You can then download a region of addresses.  (These files can be large, so ensure you have plenty of storage space).  While downloading and importing you do not have to stay on the settings page as long as you do not restart or update the server.<br>
✨ `Enhancement` - Channel Patching moved to "Incident Response" section in the sidebar<br>
🐛 `Bug Fix` - Fixes issue with geofences not deleting properly.  Adds improved error handling to prevent session issues.

### v1.4.0 - 8/26/26
🎉 `New Feature` - TAK Portal Live Map - A built in live map now ships with TAK Portal allowing for an easy to use, view only web interface that can serve anyone wanting an overview of TAK.  Channels, Data Sync Missions, and Data Packages can all be viewed from within live map. (Issues are still being sorted with an occassional bug of an improper icon getting displayed)<br>
🎉 `New Feature` - Live Map Search Functionality - Allows the user to search for callsigns of COTs, addresses (in beta), and coordinates.<br>
🎉 `New Feature` - Live Map Geofence - Geofences can be created within Live Map to automatically toggle channels and/or data sync missions on and off when a user enters or exits a geofence<br>
🎉 `New Feature` - Channel Patching - TAK Portal can now "patch" channels together similar to a dispatch console.  Currently any channel that is added to the patch will both send and receive across those channels with TAK Portal acting as a bridge/relay.  More customization options will be added at a later date.<br>
✨ `Enhancement` - Reorganized sidebar allowing for better ease of use and accessibility of frequently used pages

### v1.3.80 - 8/25/26
✨ `Enhancement` - Agencies - DC added as an option in the states dropdown (more customization to come soon for non-US users)

### v1.3.79 - 8/24/26
✏️ `Documentation` - License type changed to AGPL 

### v1.3.78 - 8/24/26
🐛 `Bug Fix` - Fixes issue with improper site scaling artifacts

### v1.3.77 - 8/23/26
✨ `Enhancement` - Connected Users - Modal now uses a toggle switch rather than a checkbox<br>
✨ `Enhancement` - Settings / Request Access - If a new agency requests access the requestor is not required/shown fields for suffix and agency details, this is off by default but can be enabled in settings<br>
✨ `Enhancement` - Agencies - County code now allows for numerics 

### v1.3.76 - 8/23/26
VERSION BUMP FOR TESTING PURPOSES

### v1.3.75 - 8/20/26
🎉 `New Feature` - Region Management - Regions can now be created via the settings page and can be assigned manually to agencies or assigned to entire states or counties.  This also allows for both automatic and manual group creation for regions.

### v1.3.74 - 8/20/26
✨ `Enhancement` - Plugins - Plugin Manager now syncs added plugins to TAK Server via SSH.  ATAK Clients can download these plugins directly within ATAK after scanning the TAK Portal Preference QR Code or by manually entering their update server details at "https://takserverurl:8443/update"<br>


### v1.3.73 - 8/20/26
✨ `Enhancement` - Settings - Supported TAK Clients now optionally allows you to upload your own hosted APK for ATAK that is downloadable from the "Setup My Device" page

### v1.3.72 - 8/19/26
🐛 `Bug Fix` - Fixes issue with email settings for "Always CC and BCC" fields not saving before a test email is sent<br>
🐛 `Bug Fix` - Fixes issue with the groups updated email template using the old callsign logic and not pulling from custom callsign formatting as defined in settings

### v1.3.71 - 8/13/26
✨ `Enhancement` - Adds the ability to build data packages for enrollment.  Must be enabled in server settings and Supported TAK Clients.  Download buttons on Setup My Device page and on Users page under Enroll QR.

### v1.3.70 - 8/11/26
✨ `Enhancement` - Settings / Setup My Device - Section added in settings to manage supported TAK Clients

### v1.3.69 - 8/11/26
✨ `Enhancement` - Request Access - One time links to review the access requests follow the scope of that user (agency vs global admin) for agency selection<br>
✨ `Enhancement` - Mutual Aid - Allows a single existing group to be reused across multiple mutual aid instances rather than limited to one mutual aid at a time<br>
✨ `Enhancement` - Role migration script now ignores users with the hidden prefixes<br>
🐛 `Bug Fix` - Fixes issue with request access emails not going to all agency admins when there are more than one

### v1.3.68 - 8/9/26
🐛 `Bug Fix` - Fixes issue with auto-save not applying to uploaded files to settings

### v1.3.67 - 8/8/26
🎉 `New Feature` - Settings - Auto Create Groups / Channels<br>
🎉 `New Feature` - Settings - Auto Create Data Sync Missions<br>
✨ `Enhancement` - Agencies - Deleting an agency will now add data sync missions to its delete list<br>
✨ `Enhancement` - Settings - Improved auto-save logic<br>
🐛 `Bug Fix` - Fixes issue with mutual aid deployment packet quality

### v1.3.66 - 8/8/26
⬆️ `Dependency Update` - Updated dependencies

### v1.3.65 - 8/7/26
✨ `Enhancement` - Settings - Page redesigned to aid in navigation and organization

### v1.3.64 - 8/7/26
✨ `Enhancement` - Groups and Mutual Aid - Adds "Agency Type" to the options for assigning/unassigning groups<br>
🐛 `Bug Fix` - Groups - Fixes issue with the "Admin Access" button where it occasionally errors out due to a mis-match of group names.

### v1.3.63 - 8/6/26
✨ `Enhancement` - Setup My Device - Minor wording updates to better onboard new users<br>
✨ `Enhancement` - Templates - Switched from agency abbreviation to agency full name to aid in visibility

### v1.3.62 - 8/5/26
✨ `Enhancement` - Agencies - Abbreviation field relabeled to Agency Abbreviation / Short Name; allows mixed case, spaces, dashes, and underscores (no forced uppercase)<br>
✨ `Enhancement` - Agencies - Duplicate abbreviation/short name and duplicate full agency name are rejected (case-insensitive) on create, edit, CSV import, and rename<br>
✨ `Enhancement` - Agencies / Groups - Agency group ownership and admin visibility now use Authentik attributes instead of first-space name prefix parsing<br>
✨ `Enhancement` - Agencies - CSV import creates the agency Main channel group in addition to the admin group<br>
🐛 `Bug Fix` - Fixes issue with Authentik unique group name collisions when multiple agencies shared the same abbreviation

### v1.3.61 - 8/5/26
🐛 `Bug Fix` - Fixes issue with cluttered logs due to an error parsing HAE<br>
🐛 `Bug Fix` - Fixes issue with slow loading times and display on mini-map

### v1.3.60 - 8/4/26
✨ `Enhancement` - Adds compatibility for WinTAKTracker and AndroidTAKTracker (Work In Progress Applications) to send callsign/team/role information<br>

### v1.3.59 - 8/4/26
🐛 `Bug Fix` - Fixes issue with Data Sync visibility on missions with read-only permissions

### v1.3.58 - 7/31/26
🐛 `Bug Fix` - Fixes issue with overlapping text on mutual aid packets in the role/team sections.

### v1.3.57 - 7/28/26
🐛 `Bug Fix` - Fixes issue with an empty tak cert list returning a connection failure error

### v1.3.56 - 7/27/26
✨ `Enhancement` - Agencies - Option added for state/federal agencies making County and County Code optional<br>
✨ `Enhancement` - Settings - Callsign Format - Added option to show template name as a part of the template<br>
✨ `Enhancement` - Settings - Callsign Format - Added logic for all options to remove leading/trailing dashes if a field is empty/null<br>
✨ `Enhancement` - Mutual Aid - Increased compression on page one to minimize pdf file size<br>
🐛 `Bug Fix` - Fixes issue with MOU Documents wanting a new signature after editing a document and saving as the current version.

### v1.3.55 - 7/27/26
✨ `Enhancement` - Settings - Option added under Branding, Appearance, and Beta to disable the Request Access page.

### v1.3.54 - 7/23/26
✨ `Enhancement` - Mutual Aid - Agency admins now have access to create and manage mutual aid instances.  Mutual Aid created by global admins will be hidden from agency admins and can only be managed by the global admins.<br>
🐛 `Bug Fix` - Fixes issue with mutual aid packet "one-pager" cutting off text for the channel name

### v1.3.53 - 7/21/26
✨ `Enhancement` - Request Access - Selecting "Other / My Agency Isn't Listed" now requires the requester to fill out all fields needed for agency creation<br>
✨ `Enhancement` - Pending Access - When a requester enters new agency details, the global admin will be able to create a new agency from the pending access page<br>
✨ `Enhancement` - Groups and Pending Access - When a new agency is created an agency specific group will automatically be created for that agency with a name of "Main"

### v1.3.52 - 7/15/26
✨ `Enhancement` - Mutual Aid - Minor wording updates<br>
🐛 `Bug Fix` - Fixes issue with incorrect email templates logic with default vs custom.

### v1.3.51 - 7/14/26
🐛 `Bug Fix` - Fixes issue with first page of the deployment packet not allowing callsign formats outside of the default configuration

### v1.3.50 - 7/14/26
✨ `Enhancement` - Mutual Aid - Adds a new "one-pager" as page one of the Mutual Aid document (Design credit to Tom Endress)<br>
✨ `Enhancement` - Mutual Aid - Enhanced for mobile screen size

### v1.3.49 - 7/14/26
✨ `Enhancement` - MOU Documents - Documents are now (optionally) able to be countersigned by global admins<br>
✨ `Enhancement` - MOU Documents - When a document is initially signed the email to the global admin now includes the signed pdf, and when a document is countersigned, the original signer gets an email with the signed pdf.<br>
✨ `Enhancement` - MOU Documents - Document archive behavior has been redefined to prevent issues with an archived document conflicting with a new document for the same agency.<br>

### v1.3.48 - 7/13/26
✨ `Enhancement` - Mutual Aid - Cleans up assign and unassign menus to match the groups page by adding templates as an option to deploy a new mutual aid group to<br>
✨ `Enhancement` - Groups - Global Groups prevent groups from being created that start with "MA -" to prevent inadvertently creating a false mutual aid group.

### v1.3.47 - 7/11/26
🎉 `New Feature` - Introduces a mini-map display for connected users<br>
🐛 `Bug Fix` - Fixes issue with MOU Signing not functioning properly for global admins (would sign the wrong agency document and/or give permission errors)

### v1.3.46 - 7/8/26
✨ `Enhancement` - Dashboard - Connected Users pane now allows sending callsign and data sync missions to TAK Aware devices (Only works for Test Flight version of TAK Aware until release is pushed to the app store).<br>
🐛 `Bug Fix` - Fixes issue with integrations count related to duplicate connections

### v1.3.45 - 7/7/26
🐛 `Bug Fix` - Fixes issue with SSH connection timing out<br>
🐛 `Bug Fix` - Fixes issue with integrations not building and generating certs properly<br>
🐛 `POTENTIAL Bug Fix` - Aims to fix issue with Brevo mishandling the TAK Portal button

### v1.3.44 - 6/29/26
⬆️ `Dependency Update` - Updated axios, dotenv, marked, multer, nodemailer, sanitize-html, undici, node-cot, node-tak

### v1.3.43 - 6/29/26
🎉 `New Feature` - Dashboard - Connected Users pane allows admins to send a message for ATAK Clients to subscribe to a data sync mission<br>
✨ `Enhancement` - Updating user groups should not fail if multiple are selected in rapid sucession

### v1.3.42 - 6/28/26
🎉 `New Feature` - Dashboard - Connected Users pane now allows admins to select a connected user (ATAK Clients only for now) and send a Data Package over the TAK Network to set their callsign, team, and role.

### v1.3.41 - 6/28/26
✨ `Enhancement` - Groups, Templates, Mutual Aid - Updated assign/unassign logic, greatly reducing load times for changes to apply<br>
✨ `Enhancement` - Audit Log - Improved audit logging for group and template edits<br>
🐛 `Bug Fix` - Dashboard - Fixes issue with duplicate entries appearing in the connected users section for agencies using a prefix (abcd1234)

### v1.3.40 - 6/24/26
✨ `Enhancement` - Agencies / System Wide - Agencies can now be configured to use a prefix rather than a forced suffix to identify their users.  This feature is still in testing.  Please notify me if you discover any bugs.

### v1.3.39 - 6/23/26
✨ `Enhancement` - Setup My Device - QR Code onboarding added to iTAK<br>
✨ `Enhancement` - Backend - Add backend code to support a future new feature coming soon<br>
🐛 `Bug Fix` - Mutual Aid - Fixes issue with email deployment packet failing

### v1.3.38 - 6/15/26
✨ `Enhancement` - MOU Documents - Added ability for MOUs to be signed by a specific agency/global admin or provide an external link via email or copy/paste<br>
✨ `Enhancement` - MOU Documents - Added better protection against accidental deletion of signed MOUs

### v1.3.37 - 6/14/26
🎉 `New Feature` - Agencies - Entire agencies can be Disabled/Enabled through the agencies page, allowing global admins to prevent access and revoke certs for an entire agency, while leaving users intact (examples of use include internal investigations, breach of security, etc)<br>
✨ `Enhancement`- Agencies - Agency County Names, County Codes, and States can now be edited.  Changing a county's full name or state also updates the name for all specific groups (State groups are only renamed if no other agency depends on that state).<br>
✨ `Enhancement` - Agencies - Deleting an agency now deletes & revokes all users, deletes agency specific groups, templates, integrations, and state and county groups if other agencies don't rely on it<br>
✨ `Enhancement` - Data Sync - Data Sync now allows for archive and restoration of old Data Sync Missions<br>
✨ `Enhancement` - Groups - Renamed page to "Groups / Channels" to help with naming confusion<br>
🐛 `Bug Fix` - Data Sync - Fixes issue with an incorrect Marti API call to TAK Server, limiting the amount of shown missions

### v1.3.36 - 6/14/26
✨ `Enhancement` - Users - Improved formatting for mobile and adjusted modal titles<br>
✨ `Enhancement` - Users - Split QR into two buttons, allowing for better visibility/scanning<br>
✨ `Enhancement` - Data Sync - Cleaned up wording and layouts page<br>
✨ `Enhancement` - Dashboard - Hid tls connections from connected clients<br>
✨ `Enhancement` - Lookup - Enhanced logging service to capture better details

### v1.3.35 - 6/9/26
🎉 `New Feature` - Introduction of a new access level "Multi-Agency Admin." This is designed for users that may need access to manage multiple agencies, without the need for full, global admin access.

### v1.3.34 - 6/9/26
✨ `Enhancement` - Request access page now checks for existing users and existing access requests before submitting a new one<br>
✨ `Enhancement` - Request access page will automatically remove an agency suffix if one is found on the badge number<br>
✨ `Enhancement` - Added export to CSV button to Agencies and Templates pages for better visibility<br>
🐛 `Bug Fix` - Fixes issue with User CSV Imports failing due to blank email fields

### v1.3.33 - 6/5/26
✨ `Enhancement` - Allow two letter county codes when creating agencies

### v1.3.32 - 6/5/26
✨ `Enhancement` - Added a new option in the callsign configurator for "Radio Callsign / Blank".  This allows a callsign to use a radio callsign if entered, but if not, it falls back to blank text and removes the leading dash if present.<br>
✨ `Enhancement` - Adds the ability for global admins to email members of a mutual aid group through the standard Email Users page.

### v1.3.31 - 6/3/26
🐛 `Bug Fix` - Fixes issue with Integrations failing to download certs<br>
🐛 `Bug Fix` - Fixes issue with Mutual Aid not populating the Assign/Unassign buttons

### v1.3.30 - 6/2/26
✨ `Enhancement` - Custom logos added to mutual aid events to reflect special logs for special events<br>
✨ `Enhancement` - Logo sizing, padding, and scaling cleaned across TAK Portal

### v1.3.29 - 6/2/26
✨ `Enhancement` - Adds mutual aid groups to Data Sync groups dropdown for global admins

### v1.3.28 - 6/2/26
🐛 `Bug Fix` - Fixes issue with role and template migrations attempting to run after assigning users a mutual aid group<br>
✨ `Enhancement` - Allow mutual aid incidents and events to have additional logins/sub-events.  (My use case: Have a "Master" MA group for a big event, and then create sub-incidents and sub-events using the existing mutual aid group to control access for each operational period, agency, etc...  Users needing access throughout the entire event will get the "master" group, but then others needing access only for a day or such can use the "sub" event user that feeds the same group for better access control.)

### v1.3.27 - 5/31/26
✨ `Enhancement` - Data Sync moved out of beta and can now be accessed by global and agency admins (more features to be added soon)<br>
🐛 `Bug Fix` - Fixes issue with tak_ naming showing up in random sections of the UI of the Groups and Mutual Aid page modals/popups

### v1.3.26 - 5/29/26
✨ `Enhancement` - Added a server abbreviation field in branding settings to better customize page titles.  Recommended layout is (XZYTAK)<br>
🐛 `Bug Fix` - Fixes issue with agency admins loading into "Setup My Device" page rather than dashboard upon login

### v1.3.25 - 5/29/26
🐛 `Bug Fix` - Fixes issue with SSH service not functioning properly for non-root users<br>
🐛 `Bug Fix` - Fixes issue with Locate returning a 404 error due to incorrect API permissions

### v1.3.24 - 5/27/26
✨ `Enhancement` - Added the ability to create custom fields on MOU Documents<br>
✨ `Enhancement` - Removed group prefixes from group update emails<br>
✨ `Enhancement` - Changed group update emails from "Previous Groups" and "Current Groups" to "Added Groups" and "Removed Groups" to give more relevant details<br>
✨ `Enhancement` - Added the ability for admins to approve or decline user requests from one-time links sent to their email without the need to fully login<br>
✨ `Enhancement` - Added loading and success notification to Pending User Requests Page when user creation is in progress<br>
✨ `Enhancement` - MOU Auditing is more detailed now<br>
🐛 `Bug Fix` - Fixes issue with Audit Log claiming users were rejected after being approved and created from the pending user requests page<br>
🐛 `Bug Fix` - Fixes issue with global admins not being notified after MOU Document is signed by agency

### v1.3.23 - 5/25/26
🐛 `Bug Fix` - Fixes issue with user agreement prompt not always prompting upon session change

### v1.3.22 - 5/25/26
🎉 `New Feature` - Added a fully functional MOU Documents section where global admins can create, edit, and manage serverwide and agency specific documents.  Agency admins can then e-sign or upload digial copies of the signed documents. If a document is set to be "serverwide" the document will automatically be assigned to new agencies as agency admins are created! Global admins can also set a serverwide user agreement prompt for every login.  (More enhancements and improvements in the next few days!)

### v1.3.21 - 5/23/26
✨ `Enhancement` - Radio Callsign added to Request Access page<br>
✨ `Enhancement` - QR Code for callsign, team, and role preferences added to TAK Aware instructions<br>
✨ `Enhancement` - Users page now displays onboarding qr and pref qr for users in admin views

### v1.3.20 - 5/22/26
✨ `Enhancement` - Updated logging service to include more events<br>
✨ `Enhancement` - Limited log file to 5gb max<br>
✨ `Enhancement` - Added ability for global admins to email agency admins

### v1.3.19 - 5/20/26
✨ `Enhancement` - Dashboard redesigned and all headers are now customized to better fit the needs of agency admins<br>
✨ `Enhancement` - Edits to agencies now trigger a server stats refresh for dashboards

### v1.3.18 - 5/20/26
✨ `Enhancement` - Added the ability to rename agency's full names and abbreviations. (Please be patient with large user count servers).<br>
✨ `Enhancement` - Cleaned up group filtering on the groups page for agency admins

### v1.3.17 - 5/20/26
🐛 `Bug Fix` - Fixes issue with email service caching old credentials till a restart<br>
🐛 `Bug Fix` - Fixes issue with sort order of templates on user edit modal<br>
✨ `Enhancement` - Adds a button to Users and to Groups pages to export csv lists (filtered for agency admins as well)<br>
✨ `Enhancement` - Cleaned up layout and buttons on Agencies page to better reflect the Users page<br>
✨ `Enhancement` - Agencies page better optimized for mobile

### v1.3.16 - 5/17/26
✨ `Enhancement` - Added a dedicated field for radio callsign<br>
✨ `Enhancement` - Cleaned up edit user modal<br>
✨ `Enhancement` - Added button to groups page to allow setting agency admin access for multiple agencies at once<br>
✨ `Enhancement` - Added dedicated mode for groups and templates pages on mobile 

### v1.3.15 - 5/14/26
✨ `Enhancement` - Added buttons to show TAK logs, Restart TAK Service, and Restart TAK Server to the server settings page to give basic commands for non-infraTAK environments.  Buttons will be hidden if SSH is not configured in TAK Portal.

### v1.3.14 - 5/12/26
✨ `Enhancement` - Added email logic and email template to send when a user is re-enabled after being disabled.<br>
✨ `Enhancement` - Popup tooltip added on password field when creating users to detail password requirements

### v1.3.13 - 5/11/26
🐛 `Bug Fix` - Fixes issue with agency admins unable to create users due to hidden agency field

### v1.3.12 - 5/7/26
✨ `Enhancement` - Template dropdown filter added to users page<br>
✨ `Enhancement` - Added bulk actions to data package manager<br>
✨ `Enhancement` - Hid non-relevant dropdowns from agency admins for User, Group, and Template creation<br>
🐛 `Bug Fix` - Fixes issue with JSON error upon template creation

### v1.3.11 - 5/6/26
✨ `Enhancement` - Added an option in settings to disable email updates upon editing user's groups

### v1.3.10 - 5/6/26
🎉 `New Feature` - Editing Templates now also makes group changes to existing users with that same template<br>
✨ `Enhancement` - Groups can now be mass assigned / unassigned from multiple templates at one time

### v1.3.9 - 5/6/26
🐛 `Bug Fix` - Fixes issue with user roles bouncing back to Team Member upon editing<br>
✨ `Enhancement` - Editing a user will now display the name of the template that is applied to users if their current user groups match a template

### v1.3.8 - 5/6/26
✨ `Enhancement` - Move server sided filtering based off suffix to query Authentik API user attributes<br>

### v1.3.7 - 5/6/26
✨ `Enhancement` - Began adding ability to change site wide fonts and primary button color<br>
✨ `Enhancement` - Added ability to edit text on Users, Pending User, and Request Access pages where it was originally hard coded to "Badge Number / Username / Radio Callsign"

### v1.3.6 - 5/5/26
🐛 `Bug Fix` - Fixes issue with standard users being redirected to the dashboard upon login.

### v1.3.5 - 5/4/26
✨ `Enhancement` - All pages re-optimized for mobile <br>
✨ `Enhancement` - Role dropdown added to approve pending user requests<br>
✨ `Enhancement` - User edit page cleaned up with enhancements to template and role changes<br>
✨ `Enhancement` - Site wide zoom updates to better display data on standard screens

### v1.3.4 - 5/1/26
✨ `Enhancement` - Updates all email templates to include proper role display<br>
✨ `Enhancement` - Updates all setup my device instructions to include proper callsign configurations<br>
✨ `Enhancement` - Adds Role (optional column) to User CSV import (if left blank it uses the role defined in the template)

### v1.3.3 - 5/1/26
🎉 `New Feature` - Roles have now been added to users and templates to aid in assisting users with device configuration.  Please update and then navigate to your users page to perform a quick user migration to default roles.

### v1.3.2 - 4/28/26
✨ `Enhancement` - Plugin Manager now allows multiple versions of a plugin to be downloaded for multiple versions of ATAK<br>
🐛 `Bug Fix` - Fixes issue with Plugin Manager link to TAK.gov only allowing a fixed list of ATAK versions.  Updated to always include the 4 most recent versions posted on tak.gov.

### v1.3.1 - 4/28/26
🐛 `Bug Fix` - Fixes issue with long load times on the Access Control page for servers with large amounts of users.

### v1.3.0 - 4/27/26
🎉 `New Feature` - Implementation and addition of a more robust permissions system centered around an Access Control page that is designed to customize permissions of admin users.  More updates to come in the near future to expand this functionality beyond the existing access levels!<br>
🐛 `Bug Fix` - Updates Open TAK Tracker link to fix issue with GoTAK removing their app from GitHub.

### v1.2.79 - 4/27/26
✨ `Enhancement` - Setup My Device page now features a cleaner UI to assist with flows and instructions<br>
✨ `Enhancement` - Instructions with dynamic callsigns and team colors have been added / improved<br>
✨ `Enhancement` - iTAK added as an option for Setup My Device - THIS IS DISABLED BY DEFAULT AND MUST BE ENABLED IN SERVER SETTINGS - TAK SERVER to use.

### v1.2.78 - 4/25/26
✨ `Enhancement` - Updated button order for creating a new user to match best UI practices<br>
🐛 `Bug Fix` - Fixes issue with standard users not being able to download plugins.

### v1.2.77 - 4/23/26
🎉 `New Feature` - Agencies can now be imported by CSV for mass creation

### v1.2.76 - 4/23/26
✨ `Enhancement` - Allow periods to be used in usernames<br>
✨ `Enhancement` - Server Settings option added to set default appearance for pages

### v1.2.75 - 4/22/26
✨ `Enhancement` - Revert recent changes to allow usernames to include dashes and underscores.  Sorry y'all!

### v1.2.74 - 4/18/26
🎉 `New Feature` - Added Data Package Manager for global admins.  A current limitation is that any uploaded DP from TAK Portal will result with all groups/channels having access.

### v1.2.73 - 4/16/26
✨ `Enhancement` - Adds CSV Template and Instructions download link to user creation page<br>
🐛 `Bug Fix` - Fixes issue with Authentik email validation hiding TAK Portal progress when an invalid email format is entered.

### v1.2.72 - 4/15/26
✨ `Enhancement` - Modifies username field on creation and request access pages to only accept usernames with letters and numbers only (No special characters)

### v1.2.71 - 4/15/26
🐛 `Bug Fix` - Fixes issue with logout invalidation flow<br>
🐛 `Bug Fix` - Fixes issue with Bug: req.protocol returns http behind reverse proxy <br>
🐛 `Bug Fix` - Fixes issue with incorrect filtering of agnencies with similar suffixes

### v1.2.70 - 4/13/26
✨ `Enhancement` - Adds a column to display port on the integrations page<br>
🐛 `Bug Fix` - Fixes issue with Data Streaming Feed creation failing due to a TAK Server limitation of 30 characters.

### v1.2.69 - 4/12/26
✨ `Enhancement` - Adds auto-save to server settings page<br>
✨ `Enhancement` - Adds Default Role column to Data Sync page <br>
🎉 `New Feature` - Created Documents page for beta mode users.  More updates to come soon for further devolopment.

### v1.2.68 - 4/8/26
✨ `Enhancement` - Integrations page now includes a way to create Data Feeds on TAK Server (additions compliments of cfd2474)<br>
🐛 `Bug Fix` - Fixes issue with QR code behavior for standard users failing to load the enrollment QR code on the setup my device page (bug reported by dfndr13)


### v1.2.67 - 4/4/26
🐛 `Bug Fix` - Fixes issue with locate failing if user inputs characters such as apostrophes and other special characters.  Handling added to remove and replace characters. (TAK Server limitation)

### v1.2.66 - 4/3/26
✨ `Enhancement` - Added ability to edit agency type for existing agencies and adds an "Edit Agency Attributes" button.

### v1.2.65 - 4/3/26
🎉 `New Feature` - Locate Persons page is out of beta and now available to any global admin and includes options for group/channel only, as well as data sync.  More updates to come soon with a form editor.<br>
✨ `Enhancement` - Agencies page now adds a dropdown for color in the existing agencies table, allowing you to modify the assigned colors to existing agencies.

### v1.2.64 - 4/1/26
✨ `Enhancement` - Rearranged sidebar admministration links to appear alphabetically<br>
🐛 `Bug Fix` - Fixes issue with beta features being shown to non-global admin users in the sidebar

### v1.2.63 - 4/1/26
🎉 `New Feature` - Added new page for Data Sync Mission Management.  This feature is limited to servers with beta mode enabled in settings and global admins only.  More work to be released soon!

### v1.2.62 - 4/1/26
✨ `Enhancement` - Integrations page download certs now downloads the .p12 in the zip bundle.<br>
✨ `Enhancement` - Added User creation in progress status indicator on the user page.<br>
✨ `Enhancement` - Added audit logging functionality to Locate page

### v1.2.61 - 3/28/26
🎉 `New Feature` - Added Locate Persons page (Beta mode must be enabled in settings).  This page will continue to get updates in the next few days, but can be used as a beta feature to send a link to a lost person and their location will report back and be logged in both TAK Portal and TAK Server (channels only right now, data sync to be added later this week).<br>
✨ `Enhancement` - First Name Initial and Last Name Initial added as options in the callsign format settings.<br>
✨ `Enhancement` - Added settings for Twillio and Brevo to use alongside Locate page, however testing has not been completed on this.

### v1.2.60 - 3/23/26
✨ `Enhancement` - When deleting an integration, TAK Portal will now delete the certificate files from TAK Server after revokation.

### v1.2.59 - 3/23/26
🎉 `New Feature` - Integrations page now creates and revokes .pem and .key certificates in TAK Server and allows for easy downloading. (Dependent upon configuring SSH Key in settings)<br>
✨ `Enhancement` - TAK Server Settings now include a place to generate an SSH key to the TAK Server

### v1.2.58 - 3/22/26
✨ `Enhancement` - Added the ability to set a new user as an Agency Admin or Global admin during creation<br>
✨ `Enhancement` - Added the ability to add additional agency types in settings.

### v1.2.57 - 3/21/26
✨ `Enhancement` - Added the ability to lock the request access page to only submit if the user's email domain matches the selected agency. (Configured on the agencies page for global admins)

### v1.2.56 - 3/21/26
✨ `Enhancement` - Many backend  improvements to Groups and Mutual Aid pages to make view members, mass assign, and mass unassign load and perform quicker.<br>
✨ `Enhancement` - Renamed "Private" group label to "Hide From Agency Admins" as this is the only case where a group can't be hidden from the manage access section of agencies.<br>
✨ `Enhancement` - Added a button to export Audit Log CSV file

### v1.2.55 - 3/20/26
🐛 `Bug Fix` - Temporarily removing "Role" column from the users page as that was causing massive load time performance issues.

### v1.2.54 - 3/20/26
✨ `Enhancement` - Adds eyeball/visibility icon to password reset edit modal<br>
🐛 `Bug Fix` - Fixes issue with Agencies not displaying as a dropdown on the users page

### v1.2.53 - 3/19/26
✨ `Enhancement` - Adds filters to groups page<br>
✨ `Enhancement` - Adds filters and search bar to templates page<br>
🐛 `Bug Fix` - Fixes issue with Portal Auth breaking allowed agency suffix logic if portal auth is disabled

### v1.2.52 - 3/19/26
✨ `Enhancement` - Added the ability for global admins to filter the users page by agency.<br>
🐛 `Bug Fix` - Fixes issue with Global Admins seeing user pages with less than 25 users.

### v1.2.51 - 3/18/26
🐛 `Bug Fix` - Attempts to improve load times on the users page by moving more queries to Authentik.

### v1.2.50 - 3/17/26
🐛 `Bug Fix` - Fixes issue with sidebar not allowing for scroll on small / mobile devices

### v1.2.49 - 3/16/26
🎉 `New Feature` - Added a plugin manager and plugin page to support hosting ATAK Plugins from TAK Portal.  The plugin manager can be linked to your tak.gov account to automatically discover and download plugins.<br>
✨ `Enhancement` - Charts on the dashboard now follow color structure of the agencies page.

### v1.2.48 - 3/16/26
🎉 `New Feature` - Adds the ability for Global admins to email all users<br>
🎉 `New Feature` - Adds the ability for Global or Agency admins to email users filtered by agency, groups, or specific users<br>
✨ `Enhancement` - Connected clients are now clickable to list active channels that the user has enabled<br>
✨ `Enhancement` - Sidebar is now in a tabbed structure, allowing for grouping of pages as features grow<br>
✨ `Enhancement` - Beta mode toggle now added in settings to control visibility of pages in progress <br>
✨ `Enhancement` - Light/Dark mode now controlled per user device, rather than server-wide, in the top-right header

### v1.2.47 - 3/13/26
✨ `Enhancement` - Adds USA, FED, and OTHER to state options to support federal partners and other states not listed

### v1.2.46 - 3/13/26
🐛 `Bug Fix` - Fixes issue with incorrect user and integration counts on servers with large user counts.  Added functions to preserve old data until new calculations are performed

### v1.2.45 - 3/13/26
✨ `Enhancement` - Adds a Status pill to the Integrations page to show which integrations are connected to TAK server<br>
✨ `Enhancement` - Makes "Connected Users / Clients" clickable on the dashboard to open a list of connected users<br>
✨ `Enhancement` - Adjusts Connected Users / Clients total count to subtract connected integrations 

### 1.2.44 - 3/12/26
🐛 `Bug Fix` - Fixes Mutual Aid Bug -  when the global admin modifies the type of Mutual Aid on an existing group, the group is no longer renamed or changed.  Also added checks to ensure existing groups can not be modified by mutual aid.

### v1.2.43 - 3/12/26
✨ `Enhancement` - Adds county codes/abbreviations to the agencies page.  All existing agencies should select the update button to input county abbreviations for existing agencies.<br>
✨ `Enhancement` - Adds county codes and agency type abbreviations to the callsign format options.<br>
✨ `Enhancement` - Changes wording on all pages and changes Badge Number to Badge Number / Radio ID / Callsign to accommodate more user vocabulary. 


### v1.2.42 - 3/11/26
🎉 `New Feature` - Adds ATAK Preferences Configuration QR Code to automatically set the user's callsign, team, and role in ATAK.<br>
✨ `Enhancement` - Adds instructions to TAK Aware for manually setting callsign, team, and role.

### v1.2.41 - 3/11/26
🎉 `New Feature` - Adds the ability to customize the callsign format in server settings.<br>
✨ `Enhancement` - Adds Android link for Open TAK Tracker to the Setup My Device page.

### v1.2.40 - 3/11/26
✨ `Enhancement` - Modified to check for updates every 15 min rather than 1 hr.<br>
✨ `Enhancement` - Added an "Open URL" button to the setup my device QR Code to avoid using a second device.<br>
✨ `Enhancement` - Modified audit log to include better optimized dropdown filters

### v1.2.39 - 3/10/26
🐛 `Bug Fix` - Fixes issue with Agency Admins getting blocked from accessing the pending user requests page

### v1.2.38 - 3/10/26
🐛 `Bug Fix` - Fixes email template issue with incorrect coloring in Microsoft email clients

### v1.2.37 - 3/10/26
✨ `Enhancement` - Adds Agency column to the users page<br>
✨ `Enhancement` - Adds more details to show on the audit log<br>
✨ `Enhancement` - Remove "Beta" tag on Audit Log<br>
🐛 `Bug Fix` - Improves loading time on users and groups page

### v1.2.36 - 3/8/26
✨ `Enhancement` - Added an indicator in the sidebar to highlight/bold the current page to assist with easier navigation

### v1.2.35 - 3/8/26
✨ `Enhancement` - Makes Stats cards on the dashboard clickable to their respective pages.

### v1.2.34 - 3/8/26
✨ `Enhancement` - Added an integration total count to the dashboard if integrations exist<br>
✨ `Enhancement` - Cleans up spacing on the dashboard page.

### v1.2.33 - 3/8/26
🎉 `New Feature` - Adds a Manage Access button to the Agencies page, allowing Global Admins to customize what groups, Agency Administrators have access to assign/unassign.<br>
🐛 `Bug Fix` - Adds better rules for Agency Admins to Assign/Unassign groups when using the "Users With Existing Groups" modal.  Agency Admins can't edit users outside of their own agency.


### v1.2.32 - 3/8/26
🎉 `New Feature` - Adds an Integrations page to create and assign the group for integration LDAP users for nodered or other integrations.  A cert will still need to be manually created on the TAK server and uploaded to NodeRed or similar for authentication.  This will likely be implemented in future releases <br>
✨ `Enhancement` - Removes unused QR code page which has been depreciated and unused since early releases.


### v1.2.31 - 3/3/26
✨ `Enhancement` - Adds a "Resend Onboarding" Button to the Users Edit page<br>
🐛 `Bug Fix` - Fixes issue with Users Edit page not giving proper feedback or reloading changes when names, email, etc are updated

### v1.2.30 - 3/3/26
🐛 `Bug Fix` - Fixes issue with Agency Admins not being able to see global groups<br>
🐛 `Bug Fix` - Fixes issue with Agency Admins not being able to assign global groups<br>
🐛 `Bug Fix` - Fixes issue with incorrect order of groups when editing a user<br>
🐛 `Bug Fix` - Fixes issue with hidden prefix groups showing on the templates page<br>
🐛 `Bug Fix` - Fixes issue with hidden prefix groups showing on the groups page

### v1.2.29 - 3/3/26
🐛 `Bug Fix` - Fixes issue with incorrect sort order of users names <br>
🐛 `Bug Fix` - Fixes issue with incorrect total user counts on the users page<br>
✨ `Enhancement` - Makes Role column sortable on the users page

### v1.2.28 - 3/2/26
✨ `Enhancement` - Added eyeball toggle in Server Settings to hide Authentik API Token and Client P12 Password by default

### v1.2.27 - 3/2/26
✨ `Enhancement` - Updated Server Settings to display a "Installed" or "Not Installed" chip beside the TAK Server Client and Certificate upload fields to indicate if a file has been uploaded

### v1.2.26 - 3/1/26
✨ `Enhancement` - Make agency dropdown sort alphabetically on the Templates Page<br>
✨ `Enhancement` - Remove "TWRA" from Agency Type (sorry Tennessee) and replace with "Game Warden" on Agencies Page <br>
🐛 `Bug Fix` - Fixes Templates page, when searching for groups it would clear the previous selections

### v1.2.25 - 3/1/26
🐛 `Bug Fix` - Fixes issue with update notification remaining in sidebar rather than in a modal popup

### v1.2.24 - 3/1/26
🐛 `Bug Fix` - Fixes issue with incorrect user totals on User paging system (removed the count but left "Page 1 of x")
🐛 `Bug Fix` - Fixes issue with hidden groups appearing as UIDs
🐛 `Bug Fix` - Fixes issue with count of groups shown on dashboard including hidden groups

### v1.2.23 - 2/28/26
✨ `Enhancement` - Removes (failed) auto-updater to make way for a special project with AJ. Reverts to previous update instructions.

### v1.2.22 - 2/28/26
🐛 `Bug Fix` - Fixes issue with authentication introduced by 1.2.21.  Agency admins and users had unrestricted access to protected pages.

### v1.2.21 - 2/28/26
🎉 `New Feature` - Added a /lookup page to better cater to agencies who have shared/apparatus accounts.  If enabled on the agencies page by a global admin, users can go to takportal.agency.gov/lookup and enter their email address and requested username.  If their email matches the domain provided by the admin and the requested username exists without an email address listed, that QR code gets emailed to the requesting user.

### v1.2.20 - 2/28/26
🐛 `Bug Fix` - Fixes issue with groups not appearing in TAK Portal due to changes in Authentik API 2025.12 and 2026.2.  It is recommended that all users update Authentik to version 2026.2.

### v1.2.19 - 2/27/26
✨ `Enhancement` - Modifies email verbiage prompting the user with better instructions to set a password

### v1.2.18 - 2/24/26
🐛 `Bug Fix` - Fixes issue with the wrong template being applied to user creations from manual creation and from pending users. Changed from index based to name based.

### v1.2.17 - 2/23/26
✨ `Enhancement` - Changes Pending User Request page to display agency abbreviation, rather than suffix<br>
✨ `Enhancement` - Audit Log now displays time based off local web browser, rather than UTC

### v1.2.16 - 2/22/26
🎉 `New Feature` - Added an Audit Log viewable only by Global Administrators.  This is in ***BETA*** and there are many known issues to be addressed in the near future.

### v1.2.15 - 2/22/26
✨ `Enhancement` - Adds sortable columns to Pending User Requests <br>
✨ `Enhancement` - Changes display of Other / Not Listed agency info on Pending User Requests page and modifies "Approve" button to be a "Review Request" button for "Other"<br>

### v1.2.14 - 2/22/26
✨ `Enhancement` - Modified Pending User Requests page to accept requests inline rather than at the bottom of the page. <br>
🐛 `Bug Fix` - Fixes issue with password field on the pending user requests page not displaying as full width <br>
🐛 `Bug Fix` - Fixes issue with password field on the pending user requests page not validating passwords properly.  Cleaned up logic for the Pending User Requests Page and Users page to behave identically.

### v1.2.13 - 2/22/26
✨ `Enhancement` - Adds an additional dropdown option on the edit user page for converting existing users to global admins. This also in turn hides the global admins from agency admins to protect permission overrides from a lower level.

### v1.2.12 - 2/21/26
🐛 `Bug Fix` - More fixes for updater script

### v1.2.11 - 2/21/26
🐛 `Bug Fix` - Attempts to fix issues with Web UI Updater Failing <br>
✨ `Enhancement` - Request Access page now uses agency abbreviation rather than suffix

### v1.2.10 - 2/21/26
✨ `Enhancement` - Added hCaptcha to the request access page.  A free account can be created at hCaptcha.com and the site/secret keys can be placed in the TAK Portal settings.

### v1.2.9 - 2/21/26
🐛 `Bug Fix` - Fixes issue with updater service not performing all functions for a proper docker update

### v1.2.8 - 2/21/26
✨ `Enhancement` - Modified CSS to improve the UI Updater Functionality

### v1.2.7 - 2/21/26
✨ `Enhancement` - User Request form notifies Agency Admins upon user requests for each agency via email, if no Agency Admin is set or if the agency does not exist, email gets sent to the Global Admin. <br>
🐛 `Bug Fix` - Fixes formatting issues on Request Access page

### v1.2.6 - 2/20/26
🎉 `New Feature` - Version bump to test new auto updater Web UI

### v1.2.5 - 2/20/26
🎉 `New Feature` - Added a "Request Access" page and handling for Global and Agency Admins - Agency Admins can manage their own agency's requests. (More enhancements on this to come soon)<br>
✨ `Enhancement` - Made Dashboard Mutual Aid Banners Clickable for Global Admins <br>

### v1.2.4 - 2/20/26
✨ `Enhancement` - Adds State Wide Group creation for Global Admins with the ability for Agency Admins to assign the group

### v1.2.3 - 2/17/26
✨ `Enhancement` - Adds a state dropdown to agency creation (not currently implemented elsewhere, but here for future planning)

### v1.2.2 - 2/17/26
✨ `Enhancement` - Normalizes usernames to be all lowercase without spaces

### v1.2.1 - 2/17/26
✨ `Enhancement` - Allows for users to be created with a username other than numbers and makes email field optional <br>
🐛 `Bug Fix` - Fixes issue with agency admin groups getting created with a "tak_" prefix

### v1.2.0 - 2/1/26
✨ `Enhancement` - Removes 'Create Users' page and combines it with 'Manage Users' as a single 'Users' page <br>
🐛 `Bug Fix` - Cleans up weird looks with Templates page

### v1.1.51 - 2/1/26
🎉 `New Feature` - Added an 'Email Packet' button to Mutual Aid QR Codes, allowing you to email out the deployment packet to an IC or others without the need to download it first and manually email it.

### v1.1.50 - 1/28/26
✨ `Enhancement` - Group formatting names and CN now adjusted to pass proper attributes such as name and description to TAK <br>
🐛 `Bug Fix` - Fixes issue with changing a group's private settings

### v1.1.49 - 1/26/26
✨ `Enhancement` - Minor Update - Simplified sidebar navigation wording

### v1.1.48 - 1/25/26
✨ `Enhancement` - Removed dash for group naming - groups are now "AGENCY Title" or "County Co Title"

### v1.1.47 - 1/20/26
✨ `Enhancement` - Adds sorting to Groups, Templates, and Mutual Aid. Template creation form order also adjusted to match the order of other pages. <br>
✨ `Enhancement` - Adds "Private" column to Groups <br>
🐛 `Bug Fix` - Fixes issue with incorrect permissions blocking agency admins from editing templates belonging to their agency

### v1.1.46 - 1/20/26
✨ `Enhancement` - Added "Manual Login" button to the Setup My Device page to provide manual cert enrollment instructions for each device type

### v1.1.45 - 1/17/26
✨ `Enhancement` - Updated PDF Layout to include device enrollment instructions

### v1.1.44 - 1/17/26
🐛 `Bug Fix` - Fixes issue with Mutual Aid not setting password properly

### v1.1.43 - 1/17/26
🎉 `New Feature` - Added a "Deployment Packet" in Mutual Aid to provide a PDF document to be used at CP for onboarding arriving assets, not already on the TAK system <br>
🎉 `New Feature` - Added custom settings in Server Settings to define colors and roles for deployment packet

### v1.1.42 - 1/16/26
✨ `Enhancement` - Adds "Role" to manage users columns <br>
✨ `Enhancement` - Allows for reordering / deleting / adding bookmarks<br>
🐛 `Bug Fix` - Fixes issue with using a template and accidentally overwriting a user's agency admin group <br>
🐛 `Bug Fix` - Fixes issue with agency admin groups not appearing properly in the groups list <br>
🐛 `Bug Fix` - Fixes issue with incorrect user counts on Manage Users page for Global Admins

### v1.1.41 - 1/16/26
✨ `Enhancement` - Creating an agency will now auto create a group in authentik for that agency's admins. Existing agencies should be deleted and recreated to get this update. <br>
✨ `Enhancement` - Added ability to assign users to agency admin under the edit user button

### v1.1.40 - 1/15/26
🎉 `New Feature` - Added "Standby" option to Mutual Aid to allow for non-critical, generic user MA instances to be created for operational readiness <br>
🎉 `New Feature` - New Mutual Aid instances can now create a new channel or use an existing one <br>
🐛 `Bug Fix` - Fixes issue with Agency displaying the suffix on templates <br>
🐛 `Bug Fix` - Fixes issue with Agency Templates tab getting hidden from Agency Admins <br>

### v1.1.39 - 1/15/26
✨ `Enhancement` - Updated all email templates to maximize compatibly with various email clients with a primary focus on Outlook and Gmail.

### v1.1.38 - 1/14/26
✨ `Enhancement` - Update to restart script <br>
✨ `Enhancement` - Minor behavior tweaks

### v1.1.37 - 1/13/26
🐛 `Bug Fix` - Fixes issue with SMTP not sending emails when it experiences a TLS cert mismatch.  Email service now ignores TLS errors.

### v1.1.36 - 1/12/26
🐛 `Bug Fix` - Fixes issue with incorrect email conditional formatting <br>
🐛 `Bug Fix` - Fixes issue with incorrect settings format for SMTP `From` Address.  All existing users should remove the quotes around the text in that field <br>
✨ `Enhancement` - Email formatting cleaned up and optimized for readability

### v1.1.35 - 1/12/26
⬆️ `Dependency` - Updated DockerFile to manage certificates for SMTP

### v1.1.34 - 1/12/26
✨ `Enhancement` - Major reduction in loading time for all users performing the "View Members" function on groups

### v1.1.33 - 1/12/26
✨ `Enhancement` - MAJOR reduction in loading time for agency admins navigating to the manage users section.  Load time cut down by 3/4.  Changed logic from looking at username suffixes to looking at authentik user attributes.

### v1.1.32 - 1/12/26
✨ `Enhancement` - Added the ability to make a channel "Private" so that it is hidden from Agency Admins (My use will be sensitive groups and WRITE groups for data feeds from NodeRed)

### v1.1.31 - 1/11/26
✨ `Enhancement` - Added "Color Override" to agency templates so that users created with certain templates would be assigned a special color, different from their agency (ex... SWAT to get a differing color) <br>
✨ `Enhancement` - Adjusted the service for new user emails to reflect the template override color

### v1.1.30 - 1/11/26
✨ `Enhancement` - Added CloudTAK URL to settings and Setup My Device pages <br>
✨ `Enhancement` - Added setting variable to pass TAK Portal Public URL to email templates <br>
✨ `Enhancement` - Updated email templates to default to the TAK Public URL, but fall back to contact TAK Portal Admin if variable isn't set

### v1.1.29 - 1/10/26
🐛 `Bug Fix` - Fixes issue with Agency Templates not appearing in sidebar

### v1.1.28 - 1/10/26
✨ `Enhancement` - Added "Import Configuration" button to the Server Settings

### v1.1.27 - 1/10/26
✨ `Enhancement` - Added caching service for dashboard to speed up page loading times <br>
🐛 `Bug Fix` - Removed CPU and Memory Usage till I can get a more accurate number

### v1.1.26 - 1/10/26
🐛 `Bug Fix` - Fixes issue with not being able to log in on initial install due to authentication being disabled

### v1.1.25 - 1/9/26
✨ `Enhancement` - Updated modal for editing a user

### v1.1.24 - 1/9/26
✨ `Enhancement` - Adds QR button to each user on manage users page <br>
🐛 `Bug Fix` - Fixes issue with Disable/Delete Buttons not working

### v1.1.23 - 1/9/26
🎉 `New Feature` - Added TAK Server Health Stats to Dashboard

### v1.1.22 - 1/9/26
✨ `Enhancement` - Modified Setup My Device Buttons and Behaviors

### v1.1.21 - 1/9/26
🎉 `New Feature` - Added a Scan QR Code Option in the Setup My Device page that creates a short term QR Code login, good for 30 min. <br>
✨ `Enhancement` - Removed the QR Code Generator from sidebar temporarily as it should no longer be needed.

### v1.1.20 - 1/8/26
🎉 `New Feature` - Added a "Setup My Device" page to guide users through the TAK setup process.  This page is not 100% functional and will continue to see updates to bring it to full functionality.

### v1.1.19 - 1/6/26
✨ `Enhancement` - Added argument to navigate to the docker data volume using ./takportal data

### v1.1.18 - 1/6/26
🎉 `New Feature` - Added ability to edit email templates from the Server Settings page

### v1.1.17 - 1/5/26
✨ `Enhancement` - Added Agency Abbreviation, Agency Color, and Badge Number to Email Templates and Email Template Variables <br>
✨ `Enhancement` - Adjusted window width for the sidebar to hide<br>
✨ `Enhancement` - Added Agency Color to the agency table <br>
✏️ `Documentation` - Created email-template-variables.md to track available email variables

### v1.1.16 - 1/5/26
✨ `Enhancement` - Added Agency Color Selection <br>

### v1.1.15 - 1/2/26
🎉 `New Feature` - Added ability to test SMTP configuration <br>
🐛 `Bug Fix` - Removes unneeded Agency Admin Group Setting from Setting Page

### v1.1.14 - 1/1/26
✨ `Enhancement` - All pages now 100% Mobile Friendly <br>
🐛 `Bug Fix` - Fixes issue with Templates not appearing for Creating Users

### v1.1.13 - 1/1/26
✏️ `Documentation` - Addition of Change Log file <br>
🎉 `New Feature` - Adds Update Available pill in sidebar<br>
🐛 `Bug Fix` - Fixes issue with Templates not appearing in Manage Users<br>