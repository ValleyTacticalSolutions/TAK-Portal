# CloudTAK Plugin Marketplace: how installs work

This guide explains how the Marketplace decides how to install, update and remove a plugin. It also covers what to put in `catalog/cloudtak-plugins.json` when you add or change one. The rules for agents are in `AGENTS.md` (CloudTAK Marketplace). This file explains why.

## The three install paths

Each catalog plugin takes exactly one path. The path depends only on its catalog entry (`installPath()` in `services/cloudtakBundle.service.js`):

| Catalog entry | Path | What happens |
|---|---|---|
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
4. **Migration:** when `installed.json` shows an older SSH install, or the host scan shows the plugin on disk, remove those old files over SSH. This only runs after a successful publish, so a failed publish never removes anything. If SSH is unavailable the job still succeeds, and the log names the old folder to remove from the CloudTAK checkout by hand (then rebuild CloudTAK). A rebuild happens only when this step ran.
5. Record `installMethod: "api"`, `bundleName` and `bundleVersion`.

**Uninstall**: delete the plugin from CloudTAK by bundle name. If the `installed.json` row is missing, the catalog `bundle.name` is used. No SSH, unless the host scan still shows old files and no row exists.

**Update Available**: the version in CloudTAK's plugin list (`GET /api/plugin`) is compared with the newest release that has the named asset. Git SHAs are not used. The card also offers an update when the plugin is missing from CloudTAK (it was removed outside the Portal) or still recorded as an SSH install (migration). When `package.json` in the repo is newer than any release bundle, the card says the bundle is still pending and does not offer the update yet.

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

**Uninstall**: delete the bundle from CloudTAK, then run the normal SSH uninstall and rebuild.

**Update Available**: the commit SHA changed (as for legacy), or the release bundle is newer than the recorded `bundleVersion`.

### legacy path

The SSH install is unchanged. Clone the repo on the CloudTAK host, copy web and routes into the checkout, align and patch CloudTAK so it builds, then rebuild the image. Update Available compares the installed commit SHA with the repo's. Don't add features here. Plugins leave this path by declaring a `bundle`.

## `installed.json` rows

| Field | Meaning |
|---|---|
| `installMethod` | `"api"`, `"hybrid"`, or missing for a plain SSH install. |
| `bundleName`, `bundleVersion` | What was last published to CloudTAK. |
| `hostSha` | Hybrid only: host-half fingerprint from the last SSH install. |
| `sha` | Installed commit (SSH and hybrid; empty for api). |
| `routeFiles` | Route files the SSH install copied, so uninstall can remove them. |
| `name` | Catalog name at install time, used on the card if the plugin is later removed from the catalog. |
| `dest`, `repo`, `ref`, `installedAt` | As installed. |

When every installed row is `"api"` and the API is set up, the Marketplace skips the SSH host scan (`canSkipHostScan()`).

## When a job finishes

A batch's successful jobs stay **running** until the post-batch rescan (`scanHost()`) and update check (`refreshShaCache()`) are done. Only then are they marked complete. The page polls every 2 seconds while anything is running, so its last poll already shows the new state (no stale Update button). It also reloads the cards once more about 1.5 seconds after the last job ends. That's not a page reload, so the job log stays on screen.

Jobs run in the worker process and the page is served by the web process. The web process caches its card snapshot for up to 20 seconds, but rebuilds it as soon as the stored scan, update cache or `installed.json` changes (`uiStateKey()`).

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

## Marketplace helper

`host-helpers/marketplace-helper` is a root-run script with fixed commands, granted to the SSH account through sudoers. Bump `HELPER_VERSION` whenever it changes. It cannot replace itself (there is no `self-install` since v8). On infra-TAK the installed helper is infra-TAK's pinned copy and the Portal leaves it alone. On standalone hosts the SSH handshake installs it, or a stored sudo password copies a newer staged version.

## Adding a plugin: checklist

1. Decide the path. UI only means **api**. UI plus server routes, a sidecar or compose means **hybrid**. No runtime bundle means **legacy**.
2. For api or hybrid, make sure the plugin's releases attach `<name>-<version>.tar.gz` and its `manifest.json` `name` is `<name>`.
3. Add the entry with `id`, `name`, `description`, `repo`, `web.dest`, `detect`, and `bundle` (`name` and `asset`) plus any host fields. Put outbound browser origins in `proxy.origins`, not `csp`, for api plugins.
4. Bump `cloudtak-marketplace-version` in `package.json` and add a changelog line.
5. Add the plugin and its path to the `expectedPaths` table in `tests/cloudtakMarketplace.minVersion.test.js`. The test fails until you do, and again whenever a catalog edit moves a plugin to another path.
6. Install it on a test copy and open it in CloudTAK before calling it ready.
