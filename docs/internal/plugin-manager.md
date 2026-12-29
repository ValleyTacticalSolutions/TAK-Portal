# ATAK Plugin Manager

The `/plugin-manager` page stores ATAK plugin APKs on the portal and publishes them to TAK Server's OTA update directory, so ATAK devices can install and update them. The end-user `/plugins` page (ATAK Plugins) lists the same files for download.

## Data model

- Files live in `data/plugins/`. The catalog is `data/plugin-manifest.json`: `{ takGovLink, plugins: [...] }`.
- **Every write to the manifest goes through `withCatalogLock()`**, including TAK.gov token refreshes (#136: a refresh racing a catalog write lost the rotated refresh token and unlinked TAK.gov).
- A manifest entry is one **build**: one APK for one ATAK version. Key fields: `id` (`plugin-N`, lowest free number, so ids get reused), `filename`, `package_name`, `atakVersion` (e.g. `5.8.0`), `version`, `revision_code`, `source` (`takwerx` | `tak.gov` | `upload`), `favorite` (shown as "Recommended", listed first on `/plugins`), `description`.
- A **plugin** is all builds sharing a `package_name` (or a name when there's no package). The page groups by this key (`groupKeyOf()` in the view and in `pluginVersionPlan.service.js`).
- Builds are compatible within an ATAK **major.minor** (`getAtakCompatibilityKey()`: `5.8.0` → `5.8`). If `atakVersion` is empty, `getAtakVersionValue()` falls back to the `[5.8.0]` tag in TAK.gov version text.

## Replace rules (one build per plugin per ATAK version)

`findReplaceTarget()` decides which entry an incoming build replaces. All add paths use it: `downloadTakGovPlugin()`, `addPluginFromUrl()` (TAKwerx and manual URL) and `addPluginFromFile()` (upload).

- Same `package_name` and same major.minor → replace (this is an update).
- Different major.minor → keep both (5.7 and 5.8 builds sit side by side during a fleet move).
- File name alone only replaces when **neither side has a package** (legacy manual files).
- `pickStoredFilename()` adds `-2`, `-3`, ... when another entry already uses the file name.
- `inheritedPluginSettings()` carries `favorite` and an edited `description` from the replaced build, or from sibling builds when the build is for a new ATAK version.
- Uploads read the APK (`apkMeta.extractApkMetadata()`) for package, version, label and ATAK version (`atakVersionFromPluginApi()` on the `plugin-api` meta-data, e.g. `com.atakmap.app@5.8.0.CIV`). So re-uploading a newer build replaces the old one for that ATAK version. Older entries get `atakVersion` filled at the next OTA sync (`enrichPluginMetadata()`).

## Sources

| Source | Service | Versions | Notes |
|---|---|---|---|
| TAKwerx | `takwerxPlugins.service.js` | from CIV release asset names `ATAK-Plugin-X--5.8.0-civ-release.apk` | Public GitHub, no auth. Only the **latest** release of each repo is read. Discovery, disk cache and rate limits: [plugin-manager-takwerx.md](plugin-manager-takwerx.md). |
| TAK.gov | `plugins.service.js` (`fetchTakGovPlugins()`) | `listTakGovAvailableVersions()` probes `5.0–5.12.0` and `6.0–6.6.0` and keeps the newest 4 **that list at least one plugin** | Needs OAuth device-flow link. HTTP/2 only (TAK.gov returns 421 on HTTP/1.1). Lists cached 1 h, versions 30 min. |
| Upload | `addPluginFromFile()` / `addPluginFromUrl()` | read from the APK | No automatic updates. |

Version dropdowns on the page default to the newest version (`fillVersionSelect()`), and keep a version the operator picked during the visit.

## Updates

- `getUpdateDetails()` → `{ status: {id: bool}, latest: {id: version} }`. `GET /api/plugins/update-status` returns `updateStatus` and `latestVersions`.
- TAK.gov: re-lists the build's own ATAK version and compares with `isNewerVersion()` (leading semver, then `revision_code`).
- TAKwerx: compares the build's `version` with the repo's latest release tag, only if that release still has an asset for the build's ATAK version.
- `updateInstalledPlugin(id)` re-downloads from the build's own source and ATAK version. `updatePluginFromTakGov()` pins `atakVersion` to the version it looked up so the update never replaces a sibling build.
- `downloadTakGovPlugin()` sends the linked TAK.gov bearer token, so it rejects any `apk_url` that isn't https on `tak.gov` or a subdomain (`isTakGovUrl()`) before the token is fetched. `guardedFetch` also drops credentials on a cross-origin redirect. Test: `tests/takGovPluginUrl.test.js`.
- The page's "Update all" calls `POST /api/plugins/:id/update` one build at a time.

## Moving to a new ATAK version (e.g. 5.7 → 5.8)

`services/pluginVersionPlan.service.js`:

- `listSourceVersions()` → union of TAKwerx and TAK.gov (when linked) versions, newest first, plus `latest`. `GET /api/plugins/atak-versions`.
- `buildUpgradePlan({ to, from })` → one item per plugin with a `from` build. `GET /api/plugins/upgrade-plan?to=&from=`. Defaults: `to` = latest source version, `from` = the newest server version below it. Item `status`:
  - `ready`: the source has a `to` build. `remote` is the catalog item with `atakVersion` pinned to the target.
  - `present`: the server already has a `to` build.
  - `unavailable`: not published for `to` (yet).
  - `unlinked`: TAK.gov plugin while TAK.gov isn't linked.
  - `manual`: uploaded by hand (or no package).
  - `error`: the source couldn't be reached.
- The plan is read-only. The page's "Move to another ATAK version" dialog runs it one item at a time through `POST /api/plugins/takwerx/download` / `takgov/download`, then optionally `DELETE /api/plugins/:fromId` ("Remove each plugin's old build"). Per-row progress, and one failure doesn't stop the rest. Keep it client-driven: a single long server request for many large APKs would hit proxy timeouts.
- No "ATAK X plugins are available" banner: it was removed as clutter. The header's "Move to another ATAK version" button is the only entry point to the dialog.
- "Remove all ATAK X builds" (shown when a version chip is selected) deletes that version's builds one by one.

## TAK Server OTA sync

`pluginUpdateSync.service.js`: every catalog change calls `notifyCatalogChanged()` (2.5 s debounce), which rebuilds `product.inf` / `product.infz` with one row per build and pushes over SSH to `/opt/tak/webcontent/update` (`TAK_PLUGIN_UPDATE_REMOTE_DIR` overrides). Builds for several ATAK versions of the same package each get a row. ATAK filters them by the `plugin-api` prerequisite (`tak_prereq`). `POST /api/plugins/sync-now` is the page's "Retry sync".

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| TAK.gov dropdown defaulted to 5.7 when 5.8 existed | Page shipped a hard-coded `5.7.0` option that was kept as the "previous" pick, and version discovery counted versions with an empty plugin list | Fixed: no hard-coded option; `listTakGovAvailableVersions()` keeps only versions with plugins; `fillVersionSelect()` picks `versions[0]` |
| Adding a 5.8 build made the 5.7 build vanish | Old add paths replaced any entry with the same file name (TAK.gov falls back to `plugin.apk` when there's no Content-Disposition) | Fixed: `findReplaceTarget()` + `pickStoredFilename()` |
| A plugin shows under "Unknown version" | Upload whose APK has no `plugin-api` meta-data, or added before uploads were parsed | The next successful OTA sync fills it from the APK; otherwise re-upload |
| Move dialog says "Link TAK.gov to fetch this plugin" | TAK.gov-sourced build while unlinked | Link under Add plugins → TAK.gov, reopen the dialog |
| "TAK.gov session has expired" | Refresh token died (`isTakGovSessionExpiredError()`) | Unlink and link again; the page re-syncs via `resyncTakGovLinkUi()` |
| TAK.gov stuck on "Not linked to TAK.gov" after linking, until restart | `getTakGovAccessToken()` cleared `takGovRefreshInFlight` inside the async body; an early return (no refresh token) ran before the assignment, leaving a stale resolved promise | Fixed: the flag is cleared via `.then()` after the promise is stored. Test: `tests/takGovTokenInFlight.test.js` |

## Where the code lives

| What | Where |
|---|---|
| Page | `views/plugin-manager.ejs` (all client JS inline) |
| API | `routes/plugins.routes.js` (`/api/plugins/*`, `page.plugin_manager` permission) |
| Manifest, TAK.gov link, add/replace/update | `services/plugins.service.js` |
| TAKwerx catalog | `services/takwerxPlugins.service.js` |
| Version plan | `services/pluginVersionPlan.service.js` |
| OTA sync | `services/pluginUpdateSync.service.js`, `services/apkMeta.service.js` |
| End-user list | `views/plugins.ejs` |
| Tests | `tests/pluginManager.versions.test.js`, `tests/takGovLink.manifestRace.test.js` |
