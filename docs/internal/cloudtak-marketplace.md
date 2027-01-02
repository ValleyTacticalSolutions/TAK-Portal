# CloudTAK Plugin Marketplace: how installs work

This guide explains how the Marketplace decides how to install, update and remove a plugin. It also covers what to put in `catalog/cloudtak-plugins.json` when you add or change one. The rules for agents are in `AGENTS.md` (CloudTAK Marketplace). This file explains why.

## The three install paths

Each catalog plugin takes exactly one path. The path depends only on its catalog entry (`installPath()` in `services/cloudtakBundle.service.js`):

| Catalog entry | Path | What happens |
|---|---|---|
| `wrap-git-pull.sh: PULL_ARGS[@]: unbound variable`, HEAD not moved | Bash 3.2 (macOS) treats an empty array as unset under `set -u`. | Expand it as `${PULL_ARGS[@]+"${PULL_ARGS[@]}"}` (done); Linux bash 4.4+ never hit it. |
| `bundle` set, and no `routes`, `sidecars`, `composeFile` or `composeService` | **api** | The UI bundle is published through the CloudTAK admin API. No SSH. No CloudTAK rebuild. |
| `bundle` set, and at least one of those host fields | **hybrid** | The UI bundle goes through the API. The host half (server routes, sidecars, compose) goes over SSH, only when it changed. |
| No `bundle` | **legacy** | SSH install into the CloudTAK checkout, then one CloudTAK image rebuild. |

`bundle` only counts when it has an `asset`. A `bundle` object without one is dropped when the catalog loads (`normalizeBundle()`), so that plugin is legacy.

### When a plugin developer changes their plugin

| Developer change | What you do | What happens |
|---|---|---|
| Hybrid plugin drops its server half (deletes `server/`, `install.sh`, compose/sidecar files) and cuts a release with the bundle | **Nothing.** | Detected automatically (below). The card offers Update. The update publishes the bundle, removes the old host files once and rebuilds once. |
| Same, and you also remove `routes` from the catalog | Optional cleanup | The downloaded catalog wins even on older Portal versions (see "Catalog merge"). |
| Legacy plugin starts shipping a runtime bundle | Add `bundle` to the catalog | It becomes **api** or **hybrid**. A `bundle` added to the catalog on `main` reaches existing installs without a Portal update. |
| API-only plugin adds server code | Add `routes` (or other host fields) to the catalog | It becomes **hybrid**. This is never detected automatically. |
| New release, same layout | Nothing | Update Available picks it up. |

### Automatic detection: hybrid → API-only

`effectivePlugin()` checks every catalog-hybrid plugin before deciding anything (install, update, rollback, the card's Update Available). `hostHalfGoneAtRelease()` does the check:

1. Find the newest release that has the catalog `bundle.asset`.
2. At that release tag, ask GitHub (`/contents/<path>?ref=<tag>`) for each host input from `hostInputPaths()`: `routes.source`, the install script (`install.sh` by default), `composeFile` and sidecar dirs.
3. If every one returns 404, the plugin is treated as API-only, as if the catalog had no host fields. The job log says "Detected: vX has no server-side files (…), so … now installs over the CloudTAK API only."

Safety rules:

- It only moves a plugin **toward** API-only, and only plugins that are hybrid in the catalog.
- Any path that still exists keeps the plugin hybrid. That includes an `install.sh` kept for other reasons.
- A GitHub error (not 200 or 404) keeps the catalog path and is retried later.
- A tag's answer is cached for the life of the process, so each release costs at most a few GitHub calls.
- If a developer only **renames** their server folder, it looks gone. Update the catalog's `routes.source` to the new name.

## What a runtime bundle is

CloudTAK 14.2 and newer can load plugins at runtime, on the web and in the phone apps. A bundle is a `.tar.gz` that holds exactly `manifest.json` and `index.js`, at most 25 MiB. `manifest.json` has `name`, `version`, `sha256` (of `index.js`) and optionally `api_version`. The plugin repo attaches it to each GitHub release.

The Marketplace checks a bundle before uploading it (`parseBundle()`):

- The archive holds exactly those two files.
- `sha256` matches `index.js`.
- `api_version` is one this portal supports.
- The manifest `name` matches the catalog's `bundle.name`. The check ignores case.

The bundle is the plugin's UI only. CloudTAK has no API for server routes, containers or CSP. Plugins that call outside services from the browser should use CloudTAK's plugin proxy (see `proxy.origins` below).

Enabling a plugin only lists it in CloudTAK. Each user still loads it under **Settings → Plugins → Load**, once on each device. CloudTAK has no "load for everyone". The job log says this after every API publish.

## Catalog fields

Fields every plugin has:

| Field | Meaning |
|---|---|
| `id` | Marketplace id. Also the key in `installed.json`. |
| `name`, `description`, `maintainer`, `added`, `hidden` | Card text and visibility. |
| `repo`, `ref` | GitHub repo and branch or tag (`ref` defaults to `main`). Releases, versions and commit SHAs are read from here. |
| `web.dest` | Folder name under CloudTAK's plugin directories. Required by the catalog loader on every path. On the api path it is only used to find and remove old compiled-in copies. |
| `web.source` | Folder in the repo that holds the web plugin source (SSH install only). |
| `detect`, `detectAliases` | Paths the host scan uses to recognize a compiled-in copy. |

### `bundle`: a runtime bundle

```json
"bundle": {
  "name": "livewx",
  "asset": "livewx-{version}.tar.gz",
  "minVersion": "4.0.0"
}
```

| Field | Required | Meaning |
|---|---|---|
| `asset` | yes | Exact name of the release asset. `{version}` is replaced by the release tag without a leading `v` (tag `v2.0.0` becomes `2.0.0`, tag `0.2.3` stays `0.2.3`). A release without this exact asset is skipped. Nothing else is guessed, so `*-source.tar.gz` archives are never used. |
| `name` | recommended | The bundle's manifest `name`, which is also the plugin's name in CloudTAK. Defaults to `id`. The Marketplace uses it to publish, find, update and delete the plugin in CloudTAK. |
| `minVersion` | no | Ignore releases older than this. Use it when older releases needed host parts that are gone. |

The VTS bundle script (`scripts/bundle.mjs` in the plugin repos) writes `release/<cloudtakBundle.name>-<version>.tar.gz`, where `cloudtakBundle.name` comes from the plugin's `package.json`. That gives `"name": "<name>"` and `"asset": "<name>-{version}.tar.gz"`.

**Finding the release** (`lookupReleaseBundle()`): the GitHub API lists the newest 10 releases, and the newest one at or above `minVersion` that has the exact asset wins. Unauthenticated GitHub API calls are limited to 60 an hour per IP. When the API fails, the Marketplace uses the website instead: `/releases/latest` redirects to the latest tag, and `/releases/download/<tag>/<asset>` redirects when the asset exists. Neither counts against the API limit, but this only sees the latest release. A found bundle is cached 10 minutes. "No matching release" is cached 1 minute, so a new release shows up quickly. Errors are not cached. If GitHub can't be read at all, the job says "Could not check the plugin's releases (…rate limit…)" rather than "no phone bundle".

### Host fields (they make a plugin hybrid or legacy)

| Field | Meaning |
|---|---|
| `routes.source` | Repo folder whose `.ts` files are copied into CloudTAK's `api/stateless/routes/`. |
| `sidecars` | Extra containers (`dir`, `port`, ...) run beside CloudTAK. |
| `composeFile`, `composeService` | A compose overlay and its service name. |
| `installScript` | Plugin-provided install script (defaults to `install.sh` when the repo has one). |
| `csp` | Origins added to CloudTAK's CSP through the host compose overlay. Only applied on SSH installs. API-only plugins should use `proxy.origins` instead. |
| `exclude` | Globs left out of the copy. |
| `oldRouteFiles` | Route file names an older release copied into `api/stateless/routes` that don't match `plugin-<id>.ts` / `plugin-<dest>.ts` (Quick Point Dropper 2.x: `plugin-qpd.ts`). Not a host field, so it doesn't change the path. The scan (`staleHostRoutes()`), Remove and the leftovers plan use it, so a box with no install record still gets the file removed (#357). Safe `.ts` names only (`normalizeOldRouteFiles()`). |

### Other

| Field | Meaning |
|---|---|
| `proxy.origins` | `scheme://host[:port]` origins the plugin calls through CloudTAK's plugin proxy. After a publish the Marketplace turns the proxy on and adds any missing origins (`ensureProxyOrigins()`). It only adds; existing origins are kept. A failure is logged and does not fail the install. |
| `additionalActions` | Required manual steps only (see AGENTS.md). |
| `notes` | Free text on the card. |

### Catalog merge

Each Portal install merges two copies of the catalog (`mergeCatalogPlugin()`): the one shipped with its Portal version, and the one downloaded from `main` (`catalog/cloudtak-plugins.json`, or `CLOUDTAK_MARKETPLACE_CATALOG_URL`). The shipped entry wins field by field, and missing fields come from the download. One exception: when the downloaded entry is API-only (`bundle`, no host fields) and the merged one is not, the host fields are dropped and the downloaded `bundle` is used. That way a move to API-only reaches older Portal versions without a Portal update. The exception only ever removes host fields.

## What each path does

All Marketplace changes run as jobs in one batch (`runChangeBatch()`). Uninstalls run first, then installs and updates. CloudTAK is rebuilt at most once per batch, and only when some job changed host files.

### api path

**Install / Update** (`tryApiInstall()`)

1. Needs a CloudTAK API connection, CloudTAK ≥ 14.2.0, and the plugin's own minimum CloudTAK version if it declares one. Otherwise the job fails with "Nothing was changed". It never falls back to SSH.
2. Find the release asset, download it, check it, upload it (`POST /api/plugin/bundle`) and enable it. If CloudTAK says this version is already uploaded, that counts as success.
3. Apply `proxy.origins`.
4. **Migration:** when `installed.json` shows an older SSH install, or the host scan shows the plugin on disk, remove those old files over SSH. This only runs after a successful publish, so a failed publish never removes anything.
   - An old `plugin-<id>.ts` / `plugin-<dest>.ts` still in `api/stateless/routes` also counts (`staleHostRoutes()`, from the scan's `ROUTE` lines). API-only plugins have no server routes, so that file is left from an older SSH install (LiveWX before v4) and can break the CloudTAK build after a CloudTAK upgrade. The card offers the update for it too.
   - Only a real install counts (`isMarketplaceInstalledRecord()`: `installedAt` or `sha`). A failed attempt leaves an error-only row (`lastError`, no `installedAt`), which must not trigger the migration.
   - CloudTAK is rebuilt only if the uninstall actually removed something (`loc.changed`, see "Uninstall and plugin containers"). If every path is "not present", the log says no rebuild is needed.
   - If SSH is unavailable, the job still succeeds and the log names the old folder to remove from the CloudTAK checkout by hand (then rebuild CloudTAK).
5. Record `installMethod: "api"`, `bundleName` and `bundleVersion`.

**Uninstall**: delete the plugin from CloudTAK by bundle name. If the `installed.json` row is missing, the catalog `bundle.name` is used. No SSH, unless the host scan still shows old files and no row exists. With no API connection, Uninstall of any plugin with a bundle (api or hybrid, except the migration's `keepBundle` cleanup) fails with "Set the API connection … Nothing was changed." and keeps the row (#247). If the delete itself fails (502 or another 5xx, unreachable, a rejected token), the job fails with "Could not remove <name> from CloudTAK (<reason>). Nothing was changed." and keeps the row; a restart-looking error is retried for about 30s first (`retryWhileRestarting()`, #259).

**Update Available**: the version in CloudTAK's plugin list (`GET /api/plugin`) is compared with the newest release that has the named asset. Git SHAs are not used. The card also offers an update when the plugin is missing from CloudTAK (it was removed outside the Portal) or still recorded as an SSH install (migration). When the repo's latest version (see "Card version" below) is newer than any release bundle, the card says the bundle is still pending and does not offer the update yet.

A failed API-only install never runs the SSH rollback, because nothing was written to the host.

### hybrid path

**Update with an unchanged host half** (`tryHybridUiOnlyUpdate()`): only the UI bundle is republished over the API. No SSH install and no rebuild. Every one of these must be true:

- the job is an Update (not Install and not Reinstall);
- the last install recorded `installMethod: "hybrid"` and a `hostSha`;
- the current `hostSha` from GitHub equals the recorded one.

`hostSha` comes from `remoteHostShaForPlugin()`. It is the newest commit touching each host input (`routes.source`, the install script, `composeFile`, sidecar dirs; see `hostInputPaths()`) at the catalog `ref`. If any GitHub lookup fails, the host half counts as changed.

**Everything else** (first install, Reinstall, host half changed, older fully-SSH install, no API connection): the full SSH install, then:

1. publish the bundle over the API when possible;
2. if that worked, remove the compiled-in **web** copy (routes and sidecars stay) and record `installMethod: "hybrid"` with `hostSha`;
3. rebuild CloudTAK once.

If the bundle can't be published, the plugin stays a plain SSH install with its compiled-in web copy. A later Update tries again.

**Uninstall**: delete the bundle from CloudTAK, then run the normal SSH uninstall, and rebuild if it removed anything.

**Update Available**: the commit SHA changed (as for legacy), or the release bundle is newer than the recorded `bundleVersion`.

### legacy path

The SSH install is unchanged. Clone the repo on the CloudTAK host, copy web and routes into the checkout, align and patch CloudTAK so it builds, then rebuild the image. Update Available compares the installed commit SHA with the repo's. Don't add features here. Plugins leave this path by declaring a `bundle`.

### Card version (all paths)

The version on a card (`remoteVersion`, the grey/New pill and "latest vX" in the tooltip) comes from `remoteVersionForPlugin()`: the **higher** of the repo's `package.json` version at the catalog ref (root, then `plugin/`) and the latest GitHub release tag (`latestReleaseVersion()`). Many plugin authors cut releases without bumping `package.json` (crosstak: 0.1.0 vs v0.6.2), or have none (print, cellphone, skydio), so `package.json` alone showed stale or missing versions.

- `latestReleaseVersion()` reads the website's `/releases/latest` redirect (no API quota). A renamed repo first redirects to its new `/releases/latest`; up to 3 hops are followed, github.com only. A redirect to `/releases` means no release. Cached 10 minutes; errors other than 404 are not cached.
- With an installed-commit SHA (`refOverride`) only `package.json` at that commit is read.
- SSH installs: the host scan reads the copy's own `package.json`. When the installed SHA matches the ref's current commit (no update), the Installed pill shows the higher of that and `remoteVersion`, since the install already contains the latest release.
- On the api path the update target is the higher of `remoteVersion` and the release bundle's version.

## Updating CloudTAK with plugins installed (#273)

Plugin installers (`install.sh` or a catalog `installScript`) and align change tracked CloudTAK files, so a plain `git pull` (what `./cloudtak.sh update` runs) stops with "Your local changes … would be overwritten by merge". Cam Depot, for example, changes `api/test/fixtures/get_schema.json`, `.dockerignore` and `app/src/components/CloudTAK/util/FloatingVideo.vue`.

**Records.** All of these live in `<stack>/cloudtak-marketplace-plugins/_host/` (`marketplace_host_dir`, next to the stack's compose file; untracked by CloudTAK's git):

- Install (`installRemoteScript()`) takes a `marketplace_dirty_snapshot` (changed tracked files and their hashes) before the installer runs. After the installer and the lock restore, `marketplace_record_plugin_touches` writes the plugin's records.
- `plugins/<id>.touched` lists the files. A file counts when it is changed now and any of these hold:
  - the plugin's `package.json` lists it in `cloudtakMarketplace.touches`;
  - it is new or different since the snapshot;
  - the plugin's earlier record lists it;
  - the plugin's `*.sh` / `*.patch` / `*.diff` name it. This covers a reinstall over an install made before records existed. `docker-compose*`, `compose.y*`, `.env*` and `cloudtak.sh` are never credited by name alone (`MARKETPLACE_TOUCH_NAME_SKIP`).
- `plugins/<id>.installer` holds the source folder, the installer name and its `--no-build` / `--no-pull` flags.
- No changed files means no record.
- Uninstall (`marketplace_forget_plugin_touches`) puts back, with git as the SSH user, the files only that plugin recorded. A file another plugin (or an outside installer, below) also recorded is left alone. Then it deletes the record.

**Outside installers (infra-TAK, #357).** An installer that isn't the Marketplace records the tracked CloudTAK files it edits in `_host/external/<name>.touched`, one repo-relative path per line (`<name>`: letters, digits, `.`, `_`, `-`). infra-TAK edits `api/stateless/routes/server.ts`, `docker-compose.yml` and `tasks/pmtiles/Dockerfile.compose`. The installer writes the file itself as the SSH user; the Marketplace never writes or deletes it. Records under `plugins/` are only for Marketplace installs.

**`wrap-git-pull.sh`** (`marketplaceWrapGitPullScript()`, rewritten on every align):

1. Builds "ours" = `MARKETPLACE_GIT_RESTORE_PATHS` + every `plugins/*.touched` + every `external/*.touched`.
2. If any changed tracked file is not in "ours", it lists them and exits 2 before changing anything. It never discards an admin's edits. The message names `external/<name>.touched` for outside installers.
3. Saves each outside installer's edits (`git diff --binary HEAD` of its files) to a temp patch and a copy at `external/<name>.patch` ("Keeping <name>'s changes to N CloudTAK file(s)").
4. Restores "ours" to HEAD, runs `git pull`, then prints `MARKETPLACE_PULL_HEAD <before> <after>`.
5. Puts each outside installer's patch back: `git apply`, else `git apply --3way` (then unstaged). If some files conflict, those go back to the new CloudTAK (no conflict markers), the rest keep the edits, the error names the files and the saved patch, and the script exits 1 so no rebuild follows.
6. Re-runs each `*.installer`. Files an installer newly changes are added to its record. A failing installer is reported, the remaining installers still run, and the script exits 1 so no rebuild follows.
7. Restores the lock, runs `align.cjs` and the npm dep hygiene.

Every align prints the update path (`ensure_marketplace_git_pull_wrap`).

TAK Portal does not update CloudTAK itself (the Update CloudTAK button was removed in 2.1.18). The operator runs `_host/wrap-git-pull.sh`, then `./cloudtak.sh update`, on the CloudTAK host as the SSH user, never as root, because it runs git.

## `installed.json` rows

| Field | Meaning |
|---|---|
| `installMethod` | `"api"`, `"hybrid"`, or missing for a plain SSH install. |
| `bundleName`, `bundleVersion` | What was last published to CloudTAK. |
| `hostSha` | Hybrid only: host-half fingerprint from the last SSH install. |
| `sha` | Installed commit (SSH and hybrid; empty for api). |
| `routeFiles` | Route files the SSH install copied, so uninstall can remove them. |
| `composeServices` | The plugin's own compose services (catalog `composeService` and sidecar services), so uninstall can remove their containers even after the plugin leaves the catalog. |
| `name` | Catalog name at install time, used on the card if the plugin is later removed from the catalog. |
| `dest`, `repo`, `ref`, `installedAt` | As installed. |
| `rebuildPending`, `prevSha` | SSH and hybrid installs (#286): the new commit is on the host, but the batch's CloudTAK rebuild hasn't finished, so the running image still has `prevSha`. Written with the row by `performInstall()`; cleared by `clearRebuildPending()` only after `performRebuild()` succeeds (or at once when the install script built the image itself). A restart, cancel or failed rebuild leaves it set: `enrichUpdateShas()` then offers Update, shows the `prevSha` version, and `tryHybridUiOnlyUpdate()` refuses to skip the host half. |
| `lastError` | Set by a failed job. A row with `lastError` and no `installedAt`/`sha` is **error-only**: not an install. It never counts as "installed over SSH" (no migration, no SSH uninstall); uninstall just clears it. |

When every installed row is `"api"` and the API is set up, the Marketplace skips the SSH host scan (`canSkipHostScan()`).

## When a job finishes

An SSH or hybrid install writes its `installed.json` row before the batch's one rebuild, marked `rebuildPending` (see the table above). Never clear that marker before `performRebuild()` succeeds: a restart during the ~20 minute no-cache build (`failInterruptedJobs()` just fails the job) would otherwise leave the new sha recorded with no Update while CloudTAK runs the old code (#286).

A batch's successful jobs stay **running** until the post-batch rescan (`scanHost()`) and update check (`refreshShaCache()`) are done. Only then are they marked complete. The page polls every 2 seconds while anything is running, so its last poll already shows the new state (no stale Update button). It also reloads the cards once more about 1.5 seconds after the last job ends. That's not a page reload, so the job log stays on screen.

Jobs run in the worker process and the page is served by the web process. The web process caches its card snapshot for up to 20 seconds, but rebuilds it as soon as the stored scan, update cache or `installed.json` changes (`uiStateKey()`).

## How a job starts (#293)

- Jobs live in the Marketplace store's `jobs.json`, not in the `portal_jobs` table. An empty `portal_jobs` says nothing about Marketplace jobs.
- Install, Update and Uninstall only **stage** a job (`stageJob()`; the card button reads "Queued"). Nothing runs until **Deploy** (`deployStaged()`), which sets `status: "queued"` and `queuedAt`.
- The worker (`workerTick()`, every second) runs `claimAndRunJobs()`. It claims every queued job at once (sets `claimedAt`), logs `[cloudtak-marketplace] starting N job(s): …`, and then runs them one by one. A claimed job can stay "queued" while it waits its turn in the batch.
- Only one batch runs at a time (`_jobRunning`). While one runs, newly queued jobs wait, and the worker logs `N queued job(s) waiting: the batch started at … is still running` at most once a minute.
- **Never started:** on each status poll the web process runs `failUnstartedJobs()`. A queued job with no `claimedAt` that is more than 5 minutes past its `queuedAt` (`QUEUE_START_TIMEOUT_MS`) fails with "Never started: …". The reason is "worker is not running" when the worker heartbeat is stale, otherwise "still busy with an earlier Marketplace job". The web log gets `job <id> (…) never started: …`. The worker skips a job already marked failed, so a late claim can't run it.
- The card buttons show the server's refusal (for example "dest is required…") instead of "added to queue" (`queuedMsg()` in the view).

## Plugins removed from the catalog

When a plugin's entry is deleted from the catalog:

- **Not installed:** it disappears from the Marketplace.
- **Still installed:** its card stays with a **No Longer Supported** label, the saved name (installed rows record `name`), and only an **Uninstall** button. Install and Update are refused on the server too ("…no longer in the CloudTAK Plugin Marketplace. It can only be uninstalled.").
- "Still installed" means a successful `installed.json` row or a host-scan hit tied to that catalog id. The card goes away once Uninstall has cleared the row and the next scan finds nothing on disk. If any file is left, the card stays.
- Uninstall finds the installed row by the plugin id (or folder), even with no catalog entry. API-only plugins have their CloudTAK bundle deleted by its recorded `bundleName`, with no SSH. SSH-installed plugins get the normal SSH uninstall, using the row's recorded route files.

Plugins that were never in the catalog (found on the host only) still show as "Not in the marketplace catalog" with Uninstall. They are not labelled No Longer Supported.

## Old host files after a move to the API

The Clean Up Existing button was removed from the page. The leftovers API (`GET /leftovers`, `POST /leftovers/clean`, `leftoverPlan()`) is still in the code, but nothing in the UI calls it. A move to the API already removes the old files as part of the Update, so leftovers only remain when SSH was unavailable at that moment. The job log then names what to remove by hand.

## CloudTAK API connection

The API needs a CloudTAK URL and a long-lived token (`etl.…`) from a CloudTAK system admin. The token is stored encrypted (`CLOUDTAK_API_TOKEN`) and is never sent to the browser. It comes from one of two places:

- **Standalone:** an admin pastes it under Settings → CloudTAK Plugin Marketplace → API connection.
- **infra-TAK:** infra-TAK writes `/etc/infratak/cloudtak-api.json` (root-owned, mode 0600). When no token is saved, the Portal runs the marketplace helper's `cloudtak-api` command over SSH and saves the URL and token, exactly like a pasted token (`importInfratakApiConnection()`). This runs at most once every 10 minutes, on the API-connection status check and at the start of each change batch. The output never goes into a job log. If the helper is older than v7, not granted, or refuses the file, settings stay as they were and manual paste still works.

## Uninstall and plugin containers

The SSH uninstall (`performUninstall()` → `uninstallRemoteScript()`) removes the plugin's web folders, copied route files, runtime folder, compose overlay and clone cache. It also runs the plugin's `install.sh --remove` if it has one. If the clone cache (`~/.cache/cloudtak-marketplace/<id>`) is gone, as after a failed install's rollback, it first clones the catalog `repo` at `ref` again ("Fetching plugin source … for its own uninstall"), so a half-installed plugin's copied files are still removed (#293). Only SSH-installed catalog plugins (not api) pass a repo, only `https://` repos are used, and a failed clone is a warning, not a failure. Then:

- **Containers** (`pluginRuntimeCleanupBash()`):
  - With the overlay (`docker-compose.plugin-<id>.yml`) present, its services are stopped and removed, then their images.
  - Separately, `remove_declared_plugin_containers` removes containers of the plugin's declared services (`pluginComposeServices()`: catalog `composeService` and sidecar services, or the row's `composeServices`). It does this even when the overlay is already gone, which is the "Found orphan containers (cloudtak-print)" case.
  - After removing a container it also removes any other container of the stack still built from the plugin image, then the image by name (`.Config.Image`, e.g. `cloudtak-cloudtak-print:latest`) and by ID. Never-started compose-run containers (label `oneoff=True`, status created) left by the preflight are removed too (#217).
  - It matches on Docker Compose labels (`com.docker.compose.project.working_dir` = the CloudTAK folder, `com.docker.compose.service` = the name), so only that stack's containers are touched.
  - CloudTAK's own services (`api`, `events`, `media`, `store`, `postgis`, `tiles`, `db`, `caddy` and their `cloudtak-*` names) are always skipped, as are unsafe names.
  - Reinstall runs the same cleanup with the compose service hint first, so a leftover container can't block the new one ("name already in use").
- **Core files the plugin could not un-patch** (`restore_unreversed_core_files` in `uninstallRemoteScript()`): `install.sh --remove` output is captured. Each file it reports as `could not cleanly reverse <file>` (Replay prints this when a core file changed since its patch, for example after the drift repair below edited it) is put back to `git show HEAD:<file>`. git runs only when the SSH user owns `.git` (never root in someone else's repo); otherwise the log says to restore it by hand. Paths outside the checkout and symlinks are ignored.
- **Rebuild or not** (`uninstallChangedHost()`): the job rebuilds CloudTAK only if the script output shows something left the checkout. That means a `Removed /…`, `Uninstall: clearing …`, `Removing plugin route …`, `Cleaning plugin runtime` or `Found install.sh` line. Only `Uninstall: not present …` lines means nothing changed and there's no rebuild. Empty output counts as changed (safe default).

## Replay drift repair

Replay (legacy path) patches CloudTAK core files: `api/common/hub/index.ts` (`replay?: boolean` in `SubmitCotsRequest`), `api/stateful/routes/cots.ts` (body field and submit field), `api/stateful/lib/hub/local.ts` (`{ replay: req.replay === true }`) and more. Old Portal versions sometimes left those hunks in the wrong place, so a repair runs before every rebuild and in the align script.

- One implementation: `repairReplayDriftArtifacts()` / `wireCotsReplayFlag()` in `cloudtakMarketplace.patch.js`. `cloudtakMarketplace.align.js` keeps an inlined copy (it is staged alone on the host; keep the two identical). The rebuild runner (`hubReplayRepairRunnerBash()`) embeds the patch.js functions' source (`replayHealersSource()`), so it cannot drift.
- **Replay installed** means only Replay v1's recorder file is present (`replayPluginPresent()`: `api/stateful/lib/replay-recorder.ts`; the `app/plugins/replay` folder alone is Replay v2, which changes no core file, so it must not get v1 wiring, #257). Then misplaced hunks are moved and missing wiring is added.
- **Replay gone:** leftover wiring in hub, cots and local is stripped, never added back. Leftover `replay` lines must never be read as "Replay installed": that re-added the hub field after an uninstall and broke the rebuild (TS2339 on cots.ts).

## CloudTAK's own plugin folders

From CloudTAK 14.5, `app/src/plugins/` is CloudTAK's **core plugin** folder: basemaps, channels, chats, connections, contacts, debugger, features, files, history, iconsets, map, missions, overlays, packages, routes, server, settings, videos, plus `index.ts` (`corePlugins`), `index.spec.ts` and `types.ts`. These are not Marketplace plugins. Marketplace plugins install into `app/plugins/` (`PLUGIN_ROOT`).

`ctak_is_core_path <path>` (bash from `cloudtakCorePathBash()`) decides what belongs to CloudTAK:

- **With git** (the checkout has `.git`): the path is core when CloudTAK's git repo tracks it (`git ls-files`). git decides alone, so an untracked folder (an old Marketplace copy in `app/src/plugins`) isn't core and can still be removed.
- **Without git:** anything under `app/src/plugins/` is core when that folder's `index.ts` declares `corePlugins`.

Every place that lists or deletes plugin folders uses it:

- The host scan (`scanRemoteScript()`, `emit_plugin`) skips core paths, so they never show as cards.
- `remove_plugin_tree` and `remove_plugin_dest_all_layouts` keep them ("Uninstall: keeping CloudTAK core path …") and don't count that as a failure. The uninstall and web-copy checks also skip them.
- Install's "remove leftover copies in other plugin roots" loop skips them. A Marketplace plugin whose `dest` matches a core name (for example `routes`) therefore never deletes CloudTAK's folder of that name.
- The leftovers script (`leftoverScript()`) never reports or removes them.
- The helper's `rm-plugin` applies the same rule ("kept … (part of CloudTAK)"), from helper v10.

## SSH and root access on the CloudTAK host

The Marketplace SSHes into one host: either a separate **CloudTAK SSH** connection (Settings → CloudTAK Plugin Marketplace, `CLOUDTAK_SSH_*`, `source: "cloudtak"`) or the TAK Server connection (`CLOUDTAK_MARKETPLACE_USE_TAK_SSH`, `source: "tak"`). Root steps (reclaim folders, rebuild, Caddy) try, in order:

1. **Marketplace helper**: `sudo -n /usr/local/libexec/tak-portal/marketplace-helper <verb>`, granted in `/etc/sudoers.d/tak-portal-mp-helper`.
2. **Stored sudo password for that host** (`marketplaceSudoPassword()`):
   - On a CloudTAK SSH connection, only `CLOUDTAK_SSH_SUDO_PASSWORD` (encrypted, `ssh.cloudtakSudoPassword()`).
   - On the TAK SSH connection, `TAK_SSH_SUDO_PASSWORD`.
   - The TAK password is **never** tried on a CloudTAK host. It belongs to another host and user, and a wrong attempt makes sudo mail root ("1 incorrect password attempt").
   - After one rejection in a run, the password isn't tried again (`ctak_pass_priv`).
3. **Docker**: run the command in a container as root with the folder bind-mounted. Ownership is handed back by **numeric** uid:gid, because host user names don't exist in the container ("chown: unknown user/group").

**CloudTAK SSH setup** ("Save SSH, generate key, and test", `onboardWithPassword()`):

1. Installs the SSH key.
2. With the same password, runs `installCloudtakMarketplaceHelper()` through `sudo -S`. This writes the helper and a sudoers line for that helper only (never `NOPASSWD: ALL`).
3. Saves the password as `CLOUDTAK_SSH_SUDO_PASSWORD`, encrypted, only if sudo accepted it.

If sudo refuses, the setup result says why.

**SSH test** (`testConnection()` → `checkMarketplacePrivilege()`):

- Shows "Root access: …" (logged in as root, Marketplace helper, saved sudo password, or none).
- Warns when installs that need root would fail.
- The probe is `sudo -n -l <helper>`. It only asks whether the grant exists and runs nothing. Never probe with `sudo -n true` or `sudo -S`: narrow grants refuse those and sudo mails root.

**Reclaim** (`reclaim_cloudtak_plugin_paths`, start of every SSH job): makes the plugin folders writable by the SSH user.

- **Never creates checkout folders as root.** A root-owned folder such as `app/src/plugins` blocks the operator's own `./cloudtak.sh update` once CloudTAK ships files there ("cannot create directory at 'app/src/plugins/…': Permission denied").
- Missing folders are created as the SSH user (`reclaim_mkdir_missing_as_user`), only under a parent that already exists, so `api/web` is never fabricated on CloudTAK 14.
- Root is used only to chown/chmod existing paths that aren't owned by the user. It isn't used at all when everything is already owned correctly.
- The helper's `reclaim` follows the same rules (`install -d -o user -g group` for missing folders).

## Marketplace helper

`host-helpers/marketplace-helper` is a root-run script with fixed commands, granted to the SSH account through sudoers. **Bump `HELPER_VERSION` whenever it changes.** infra-TAK pins it by hash, and the tests assert the version (`tests/marketplaceHelper.*.test.js`, `tests/cloudtakMarketplace.checkout.test.js`). It is currently version **13**: v7 added `cloudtak-api`, v8 removed `self-install`, v9 stopped `reclaim` from creating root-owned folders, v10 made `rm-plugin` keep CloudTAK's own files, v12 made `rebuild` download CloudTAK's `data.zip` with retries first (below), and v13 made `rebuild` stop (no docker run, no `REBUILD_OK`) when a `COMPOSE_FILE` entry is bad or no compose file exists.

**CloudTAK rebuild and `data.zip` (#275).** CloudTAK's `Dockerfile` downloads `data.zip` (basemaps and iconsets) with one `wget` and no retry, so one dropped download failed the whole rebuild. Before `docker compose build`, `cloudtak_data_zip_prefetch` downloads the Dockerfile's default `DATA_SOURCE_URL` up to 4 times. It lives in the helper's `docker_pull_retry` block, so the SSH fallback rebuild in `rebuildRemoteScript()` gets it too. It checks the download is a zip, puts it at `api/data.zip` with a marker `api/.data.zip.marketplace`, and builds with `--build-arg USE_LOCAL_ZIP=true`. `cloudtak_data_zip_cleanup` removes both files after the build, pass or fail. It does nothing when the Dockerfile has no `USE_LOCAL_ZIP` switch (older CloudTAK), when a compose file sets `DATA_SOURCE_URL`/`USE_LOCAL_ZIP` itself, or when an `api/data.zip` without the marker is already there (the operator's). If every try fails, the build downloads it itself as before.

It cannot replace itself. On infra-TAK the installed helper is infra-TAK's pinned copy and the Portal leaves it alone. On standalone hosts it's installed by the TAK Server SSH handshake (TAK host) or the CloudTAK SSH setup (CloudTAK host). A stored sudo password for that host can also copy a newer staged version (`marketplace_refresh_helper`).

## Troubleshooting: job log line → cause

| Job log / symptom | Cause | Fix |
|---|---|---|
| Uninstall (or any change) stays "Queued", nothing changes, `portal_jobs` is empty | The card's "Queued" means staged: Deploy was not clicked. Or Deploy was clicked but the worker is down or stuck on an earlier batch (`_jobRunning`). | Click Deploy. Fixed (#293): after 5 minutes the job fails with "Never started: …" and the reason. Worker log: look for `starting N job(s)` or `queued job(s) waiting`; restart TAK Portal if a batch is stuck. |
| CloudTAK's `.env` lost its `COMPOSE_FILE` line after a job (log: `Removed marketplace COMPOSE_FILE pin from .env`), or absolute entries vanished | `pin_csp_compose_file` (in `pluginCspBash()`) dropped entries that failed `[ -f "$STACK/$item" ]`, so absolute paths (infra-TAK) were lost (#335). | Fixed: with no overlay file it acts only when `docker-compose.marketplace.yml` is listed, removes just that entry and keeps every other entry as written. The line is deleted only when nothing else is left. Older Portal: restore the `COMPOSE_FILE` line by hand. |
| `Never started: the TAK Portal worker is …` | No worker claimed the job within 5 minutes (see "How a job starts"). | Restart TAK Portal, then Deploy again. |
| Uninstall Complete but files a plugin's `install.sh` copied (Replay: `api/` files) are still on the host | The clone cache was deleted by an earlier rollback, so `install.sh --remove` never ran. | Fixed (#293): uninstall fetches the plugin source again. Older Portal: run the plugin's `install.sh --remove --no-build` on the host, then rebuild. |
| `sudo: 1 incorrect password attempt`, `stored sudo password was rejected` | Wrong stored password for the host the Marketplace SSHes into. Before this fix, a separate CloudTAK host was sent the TAK Server password. | Run CloudTAK SSH setup again with the CloudTAK password. |
| `FAILED` + `SSH command timed out.`, and the plugin container and image are back after the cleanup | The timeout only dropped the connection, so the remote compose build kept running and recreated them (#224). | Fixed: on timeout the SSH layer interrupts, terminates and kills the remote command before reporting, so the cleanup runs on a quiet host. Older versions: remove the container and image by hand. |
| `failed to solve: process "/bin/sh -c if [ \"$USE_LOCAL_ZIP\" != \"true\" ]; then wget -O data.zip …" did not complete successfully` | CloudTAK's one-shot `data.zip` download dropped during the rebuild (#275). | Fixed (helper v12 and the fallback rebuild): downloaded first with retries ("CloudTAK data.zip download failed; retrying"). If it still fails, the host can't reach GitHub; rerun the batch. |
| `Interrupted by restart.` after `Applying N change… with one CloudTAK rebuild`; older Portal then shows the new version with no Update, but the CloudTAK container still has the old plugin | The row was written with the new sha before the rebuild, and the restart killed the rebuild (#286). | Fixed: the row stays `rebuildPending` until the rebuild succeeds, so the card offers Update; run it to rebuild. Older Portal: Reinstall the plugin. |
| `marketplace helper missing at /usr/local/libexec/tak-portal/marketplace-helper` | Helper never installed on that host. | CloudTAK SSH setup (CloudTAK host) or TAK SSH handshake (TAK host). |
| `chown: unknown user/group <user>:<group>` | Old Docker fallback chowned by name inside the container. | Fixed: numeric uid:gid. |
| `./cloudtak.sh update`: `cannot create directory at 'app/src/plugins/…': Permission denied` | A root-owned folder left by an old reclaim. | On the host: `sudo chown -R <user>:<user> ~/CloudTAK`, then update again. Reclaim no longer creates root-owned folders. |
| `./cloudtak.sh update` (or `wrap-git-pull.sh`) stops at `git pull`: `Your local changes to the following files would be overwritten by merge` after a plugin install | The plugin's installer changed tracked CloudTAK files that the old wrapper didn't restore, and `cloudtak.sh` doesn't use the wrapper (#273). | Run `_host/wrap-git-pull.sh`, then `./cloudtak.sh update`. If the wrapper lists the plugin's files as "local changes the Marketplace didn't make", the plugin was installed before records existed. Reinstall it once, then update. |
| `wrap-git-pull.sh` exits 2 listing `api/stateless/routes/server.ts`, `docker-compose.yml`, `tasks/pmtiles/Dockerfile.compose` on an infra-TAK box | infra-TAK's own edits, with no record (#357). | infra-TAK lists them in `_host/external/infra-tak.touched`; the wrapper then keeps and re-applies them. |
| `ERROR: <name>'s changes to these CloudTAK files don't apply to this CloudTAK version` | An outside installer's saved edits conflict with the new CloudTAK. Those files are at the new version; the edits are in `_host/external/<name>.patch`. | Run that installer (infra-TAK) again, then rebuild. |
| Remove of Quick Point Dropper leaves `api/stateless/routes/plugin-qpd.ts`; CloudTAK 14.21.1+ API won't start (route with no `security`) | Old 2.x SSH install with no install record; the file name matches neither id nor dest, and an API-only Remove skipped SSH (#357). | Fixed: catalog `oldRouteFiles`; the scan finds it, Remove and Update delete it (`apiUninstallSkipsHost()`, `uninstallRouteFiles()`). By hand: delete the file, rebuild. |
| `ERROR: <id> could not re-apply its changes to this CloudTAK version` | After the pull, the plugin's installer refused the new CloudTAK (its patch no longer applies). | Update the plugin to a release that supports this CloudTAK, or uninstall it, then rebuild. |
| Rebuild ran although every line says `Uninstall: not present` | Error-only row read as an SSH install, or uninstall ignored "nothing removed". | Fixed (error-only rows and `uninstallChangedHost()`). |
| Uninstall says Complete with only "Refreshing plugin status...", but the bundle is still listed in CloudTAK | API connection was empty, so the bundle delete was skipped and the row dropped. | Fixed (#247): Uninstall now refuses with "Set the API connection … Nothing was changed." Set the connection, then uninstall. |
| Plugin image (about 2 GB, `cloudtak-cloudtak-<plugin>`) or `*-run-*` Created containers left after uninstall | Removal by image ID failed: other containers or tags still referenced it. | Fixed (#217): leftovers and the image name are removed too. Older Portal: remove the image on the host by hand. |
| `Found orphan containers (cloudtak-print)` | A plugin container outlived its overlay file. | Uninstall now removes declared service containers; if the plugin is already gone, run `docker rm -f <name>` on the host. |
| Card shows an old version (e.g. v0.1.0) although the plugin has newer releases | Before this fix only `package.json` was read, and the author never bumped it. A renamed repo (d4h → `cloudtak-plugin-d4h-personnel`) also needs its catalog `repo` updated. | Fixed: `remoteVersionForPlugin()` also uses the latest release. Update the catalog `repo` when GitHub reports a rename. |
| `No phone bundle exists for the latest version yet` | No release at or above `bundle.minVersion` has the exact asset. | Cut the release; check the asset name. |
| `Could not check the plugin's releases (GitHub API rate limit reached …)` | GitHub API and website both unreachable. | Wait and retry; the API limit is 60 an hour per IP. |
| Cards for basemaps, channels, chats, connections, contacts, debugger, features, files, history, iconsets, `index.spec.ts`, `index.ts`, … | CloudTAK 14.5+ core plugins in `app/src/plugins` read as host plugins. | Fixed: `ctak_is_core_path` (see "CloudTAK's own plugin folders"). The cards go after the next scan. Never uninstall one on an older Portal: it would delete CloudTAK code. |
| After uninstalling Replay the rebuild fails: `cots.ts … TS2339: Property 'replay' does not exist`, or the Replay hub field keeps coming back | Replay's `--remove` could not reverse hub/cots, and the drift repair read the leftovers as Replay still installed and re-wired it. | Fixed: see "Replay drift repair" and "Core files the plugin could not un-patch". Older Portal: on the host, `git checkout HEAD -- api/common/hub/index.ts api/stateful/routes/cots.ts api/stateful/lib/hub/local.ts`, then rebuild. |
| `DETECT_FAIL no CloudTAK checkout…` | Detect found no CloudTAK folder on the host it searched. With `CLOUDTAK_MARKETPLACE_USE_TAK_SSH` true that is the TAK Server, so CloudTAK on a second server is never looked at. | The log now adds a line naming the host and connection (`detectFailHostNote()` in `cloudtakMarketplace.ssh.js`). Set up the CloudTAK SSH connection in Settings. |
| Rebuild fails in `api/stateless/routes/plugin-livewx.ts` (`'token' does not exist in type '{ admin?: boolean }'`) on CloudTAK 14.6+ | Route file left from a pre-v4 LiveWX SSH install. LiveWX v4 is API-only and has no routes. | Fixed: the scan finds it and Update removes it (`staleHostRoutes()`). By hand: delete that file and rebuild. Don't patch it. |
| `elevate: note: on infra-TAK the marketplace helper is installed by infra-TAK …` | infra-TAK has not granted the helper (or pins an older one). | Expected. The fallback is used. |
| `). Nothing was changed.` as the whole job error, API-path install during a CloudTAK restart | CloudTAK's proxy answered with a multi-line page; `summarizeCommandError()` keeps the last line only. | Fixed (#225): `oneLineApiReason()` flattens the reason, and `getServerVersionWhileRestarting()` retries (about 30s: unreachable, 5xx, `No Auth Present`) before failing. A real token rejection is not retried. |
| Uninstall says Complete and the plugin leaves the list, but its bundle is still in CloudTAK's plugin list; log has `Could not remove the phone bundle (… 502 Bad Gateway …)` | CloudTAK's API was restarting (e.g. a Deploy right after a Deploy); the delete error was logged and ignored. | Fixed (#259): the delete is retried while CloudTAK restarts, then the job fails with "Could not remove <name> from CloudTAK (…). Nothing was changed." and the row stays. Uninstall again once CloudTAK is up. |
| Card still shows Update after "Complete" | (Old) jobs completed before the rescan. | Fixed: see "When a job finishes". |

## Where the code lives

| Topic | Functions (file) |
|---|---|
| Card version | `remoteVersionForPlugin()`, `latestReleaseVersion()`, `higherPluginVersion()`, `pluginVersionBubble()`, `enrichUpdateShas()` |
| Path rule, bundle lookup and publish | `installPath()`, `declaresBundle()`, `lookupReleaseBundle()`, `findReleaseBundle()`, `publishPlugin()`, `unpublishPlugin()` (`services/cloudtakBundle.service.js`) |
| Catalog load and merge | `normalizeBundle()`, `normalizeCatalog()`, `mergeCatalogPlugin()`, `loadCatalog()` (`services/cloudtakMarketplace.service.js`) |
| Auto-detect hybrid → api | `effectivePlugin()`, `hostHalfGoneAtRelease()`, `hostInputPaths()`, `remoteHostShaForPlugin()` |
| Replay drift repair | `replayPluginPresent()`, `repairReplayDriftArtifacts()`, `wireCotsReplayFlag()` (`cloudtakMarketplace.patch.js`, inlined copy in `cloudtakMarketplace.align.js`), `replayHealersSource()`, `hubReplayRepairRunnerBash()` |
| Install routing | `staleHostRoutes()`, `performInstall()`, `tryApiInstall()`, `tryHybridUiOnlyUpdate()`, `publishBundleAfterSshInstall()`, `removeCompiledInWeb()` |
| CloudTAK core folders | `cloudtakCorePathBash()` (`ctak_is_core_path`), used by `scanRemoteScript()`, `pluginRemoveBash()`, `removeCompiledInWebScript()`, `leftoverScript()`; helper `cmd_rm_plugin` |
| Uninstall, containers, rebuild decision | `performUninstall()`, `apiUninstallSkipsHost()`, `uninstallRouteFiles()`, `normalizeOldRouteFiles()`, `uninstallRemoteScript()`, `pluginComposeServices()`, `pluginRuntimeCleanupBash()`, `uninstallChangedHost()`, `restore_unreversed_core_files` (bash), `rollbackFailedInstall()` |
| Batch and job completion | `runChangeBatch()`, `performRebuild()` |
| CloudTAK update with plugins | `marketplacePluginRecordBash()` (`marketplace_record_plugin_touches`, `marketplace_forget_plugin_touches`), `marketplaceWrapGitPullScript()`, `MARKETPLACE_GIT_RESTORE_PATHS`; test `tests/cloudtakMarketplace.gitPullWrap.test.js` |
| Cards and updates | `buildUiPlugins()`, `enrichUpdateShas()`, `refreshShaCache()`, `uiSnapshot()`, `uiStateKey()`, `phoneStatus()`, `pluginArchitecture()` |
| Removed plugins | `buildUiPlugins()` (`removed` rows), `assertMarketplaceInstallAllowed()`, `performUninstall()` (row lookup by id/dest) |
| Root access | `pluginPrivilegeBash()`, `marketplaceSudoPassword()`, `reclaim_cloudtak_plugin_paths` (bash in `pluginPrivilegeBash()`), `marketplace_refresh_helper` |
| CloudTAK SSH setup and test | `onboardWithPassword()`, `installCloudtakMarketplaceHelper()`, `cloudtakHelperInstallScript()`, `cloudtakSudoPassword()`, `testConnection()`, `checkMarketplacePrivilege()`, `privilegeProbeScript()` (`services/cloudtakMarketplace.ssh.js`) |
| CloudTAK API and infra-TAK token | `services/cloudtakApi.service.js`, `importInfratakApiConnection()`, `parseInfratakApiConnection()` |
| Helper | `host-helpers/marketplace-helper` (`cmd_reclaim`, `cmd_cloudtak_api`, `cmd_rebuild`, `cloudtak_data_zip_prefetch`, …) |
| Page | `views/cloudtak-marketplace.ejs` (`loadAll()`, `renderCards()`); SSH settings in `views/settings.ejs` (`formatCloudtakSshResult()`) |
| Tests | `tests/cloudtakMarketplace.versions.test.js` (card version, latest release), `tests/cloudtakApi.test.js` (API, bundles, install paths, removed plugins, root access, reclaim), `tests/cloudtakMarketplace.minVersion.test.js` (catalog and paths), `tests/cloudtakMarketplace.test.js` (containers, staging), `tests/cloudtakMarketplace.replayUninstall.test.js` (Replay leftovers, core-file restore, stale routes), `tests/cloudtakMarketplace.issue178.test.js` (helper refresh), `tests/cloudtakMarketplace.issue225.test.js` and `tests/cloudtakMarketplace.issue259.test.js` (API restart retries, failed uninstall delete), `tests/cloudtakMarketplace.issue293.test.js` (jobs that never start, uninstall source re-fetch), `tests/marketplaceHelper.*.test.js` (helper) |

## Adding a plugin: checklist

1. Decide the path. UI only means **api**. UI plus server routes, a sidecar or compose means **hybrid**. No runtime bundle means **legacy**.
2. For api or hybrid, make sure the plugin's releases attach `<name>-<version>.tar.gz` and its `manifest.json` `name` is `<name>`.
3. Add the entry with `id`, `name`, `description`, `repo`, `web.dest`, `detect`, and `bundle` (`name` and `asset`) plus any host fields. Put outbound browser origins in `proxy.origins`, not `csp`, for api plugins.
4. Bump `cloudtak-marketplace-version` in `package.json` and add a changelog line.
5. Add the plugin and its path to the `expectedPaths` table in `tests/cloudtakMarketplace.minVersion.test.js`. The test fails until you do, and again whenever a catalog edit moves a plugin to another path.
6. Install it on a test copy and open it in CloudTAK before calling it ready.
