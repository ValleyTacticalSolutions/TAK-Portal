> Historical design handoff, kept for context. The current behavior and rules are in [cloudtak-marketplace.md](cloudtak-marketplace.md).

# CloudTAK Marketplace — API-first installer handoff

Handoff for a coding agent. Implement the Marketplace changes below in **TAK-Portal**. 

**Goal:** a simple install / update / uninstall path that uses CloudTAK’s plugin API whenever a plugin is UI-only, never rebuilds CloudTAK for those plugins, works the same on standalone TAK Portal and infra-TAK, and shrinks the old SSH path as plugins migrate.

**Done means:** `npm run verify` passes, every behavior change has a test under `tests/`, one changelog line under the top `### vX.X.XX - IN PROGRESS` heading, and `cloudtak-marketplace-version` bumped in `package.json`. Commit and push to `main` only when Justin asks.

---

## Decisions already made (do not re-litigate)

1. **API-only plugins never touch the host.** No SSH, no checkout, no image rebuild, no `marketplace-helper` verbs for install/update/uninstall when the catalog says the plugin is API-only.
2. **Hybrid plugins stay hybrid for now.** Catalog entries with `routes` / `sidecars` / `composeFile` keep the SSH path for the host half. Justin is leaving Sidebar Configurator and Terrain Data Downloader as-is. Quick Point Dropper dropped its server half and is now api (catalog `routes` removed).
3. **Air Aware is out of scope.** Do not edit its catalog entry to drop `routes`, do not rewrite its README, do not open PRs on its repo. When Justin migrates it later, Marketplace must already treat a newly API-only catalog entry correctly (no host path, no rebuild).
4. **Drop `self-install` from `marketplace-helper`.** It lets the SSH user replace the root-run helper with any file they own that has the right header. That is a privilege escalation under the narrow sudo grant. Helper updates on infra-TAK stay infra-TAK’s pin; on standalone they stay the SSH handshake / staged install path. Remove the verb, bump `HELPER_VERSION`, update callers that refresh via `self-install`, and keep tests green.
5. **CloudTAK itself is source of truth for API-managed plugins.** Match by bundle `name`. Do not use git SHAs or host scans to decide updates for those plugins.

---

## Upstream facts (CloudTAK ≥ 14.2, verified against v14.5.1)

| Call | Who | What |
|---|---|---|
| `POST /api/plugin/bundle` | admin | multipart `.tar.gz` with exactly `manifest.json` + `index.js` (≤ 25 MiB). Creates or replaces by manifest `name`. Same version → 400 “already uploaded”. |
| `PATCH /api/plugin/:uuid` | admin | `{ enabled }` only. Cannot enable without a bundle. |
| `DELETE /api/plugin/:uuid` | admin | Deletes plugin + S3 objects. |
| `GET /api/plugin` | user/admin | List. Non-admins only see enabled. |
| `GET /api/plugin/:uuid/bundle?sha256=` | user | Download ES module. |
| `PUT /api/config` | admin | Fixed keys only. Marketplace already uses this for `proxy::enabled` / `proxy::whitelist`. |

Auth: long-lived profile token `etl.<jwt>` belonging to a system admin (`POST /api/profile/token`).

**Limits that matter:**
- Bundle is **UI only**. No API for server routes, containers, or CSP env.
- CSP for outbound browser calls → CloudTAK plugin proxy (`POST /api/proxy`, GET/POST, ~1 MB response). Catalog `proxy.origins` is already applied by `cloudtakApi.ensureProxyOrigins`.
- Enabling a plugin only lists it. Each user must **Settings → Plugins → Load** per device. There is no “load for everyone”.
- Plugins are in beta; `api_version` is currently `1`. Portal min version gate (`MIN_BUNDLE_CLOUDTAK = "14.2.0"`, plus per-plugin `minVersion`) is the real guard.
- Compiled-in web plugins still load on the web in 14.5.1; phones run bundles only.

Existing portal clients (extend, do not rewrite from scratch):
- `services/cloudtakApi.service.js`
- `services/cloudtakBundle.service.js`
- Install routing already starts in `tryApiInstall` / `performInstall` / `performUninstall` in `services/cloudtakMarketplace.service.js`

---

## Catalog contract (required)

Every plugin that ships a CloudTAK runtime bundle **must** declare it explicitly. Stop inferring “any `.tar.gz` on the release”.

```json
"bundle": {
  "name": "livewx",
  "asset": "livewx-{version}.tar.gz",
  "minVersion": "4.0.0"
}
```

| Field | Meaning |
|---|---|
| `name` | Manifest `name` / CloudTAK plugin identity. Required for API install, update, uninstall, and “installed?” checks. |
| `asset` | Exact GitHub release asset name. `{version}` is replaced with the release tag with a leading `v` stripped. **Required** when `bundle` is present. |
| `minVersion` | Ignore older releases (already partially used). |

**Path selection (single rule):**

| Catalog | Install path |
|---|---|
| `bundle` set, and **no** `routes` / `sidecars` / `composeFile` / `composeService` | **API only.** Never SSH. Never rebuild. |
| `bundle` set **and** host fields (`routes`, etc.) | **Hybrid.** Publish UI over API; host half only when that half changed (see Hybrid). |
| No `bundle`, has host fields | **Legacy SSH** (unchanged). |
| No `bundle`, no host fields | Not installable as API. Keep SSH if it has web sources today; or refuse with a clear error if you prefer — pick one and test it. Prefer: keep current SSH behavior for unmigrated UI plugins until they declare `bundle`. |

Update `normalizeCatalog()` so `bundle.name` / `bundle.asset` / `bundle.minVersion` are normalized and validated. Reject or ignore a `bundle` object with no `asset` (do not fall back to “first `.tar.gz`”).

Bump catalog entries that already have valid phone bundles so they declare `asset` (and `name` if missing). At least:

| id | asset pattern | notes |
|---|---|---|
| `livewx` | `livewx-{version}.tar.gz` | already has `bundle.minVersion`; add `name` + `asset` |
| `rubber-sheet` | `rubber-sheet-{version}.tar.gz` | add full `bundle` |
| `measure` | `measure-{version}.tar.gz` | add full `bundle` |
| `quick-point-dropper` | `quick-point-dropper-{version}.tar.gz` | api (server half removed) |
| `sidebar-configurator` | `sidebar-configurator-{version}.tar.gz` | hybrid: keep `routes` |
| `terrain-data-downloader` | `terrain-data-downloader-{version}.tar.gz` | hybrid: keep `routes` |
| `air-aware` | `air-aware-{version}.tar.gz` | hybrid for now: **keep `routes`**; Justin migrates later |

**Do not** pick Dispatcher / CrossTAK source tarballs (`*-source.tar.gz`). Those are not CloudTAK bundles. Without an explicit `asset`, `findReleaseBundle` must return `null` (never “first tar.gz”).

---

## Install / update / uninstall logic

### API-only (`bundle` + no host fields)

**Install / update**
1. Require CloudTAK API configured and CloudTAK ≥ `MIN_BUNDLE_CLOUDTAK` (and plugin `bundle.minVersion` / remote min CloudTAK if present).
2. `findReleaseBundle` using **exact** `bundle.asset`.
3. Download → `parseBundle` → assert `manifest.name === catalog.bundle.name`.
4. `uploadBundle` → `setPluginEnabled(id, true)`.
5. If `proxy.origins` set, `ensureProxyOrigins` (non-fatal if it fails; log clearly).
6. Write `installed.json` with `installMethod: "api"`, `bundleName`, `bundleVersion`, dest/repo/ref as today.
7. **`skipRebuild: true` always.** No SSH. No checkout probe.

**Uninstall**
1. `unpublishPlugin(bundleName)` (delete by name).
2. Clear `installed.json` row.
3. No rebuild.

**Updates**
- Compare CloudTAK’s installed version (from `listPlugins` by `bundle.name`) to the latest release that has the named asset and passes `minVersion`.
- No git SHA comparison. No host scan for these rows.
- If `canSkipHostScan()` (every installed row is `installMethod: "api"`), keep skipping the SSH scan.

**Migration from old SSH install → API-only**
Already partly in `tryApiInstall`:
1. Publish + enable first. If publish fails → **stop**. Do not remove host files.
2. Then remove compiled-in web files over SSH (one cleanup) and rebuild **only if** files were actually removed.
3. Record `installMethod: "api"`.
4. Job log must tell the admin: users need **Settings → Plugins → Load** on each device (web/phone). Do not invent auto-load; CloudTAK has no admin “load for everyone”.

If API is configured but SSH is not (or checkout missing), still publish the bundle; leave a clear leftover note for **Clean Up Existing** instead of failing the whole install.

### Hybrid (`bundle` + host fields) — keep working, reduce needless rebuilds

Today `isBundleOnlyLayout` is false whenever `routes` exists, so the whole job falls through to SSH and rebuilds on every UI bump. Change that:

1. **Always** publish/update the UI bundle over the API when CloudTAK supports bundles and `bundle` is declared (same publish steps as API-only).
2. **Host half** (copy routes / run `install.sh` / sidecars / compose / CSP overlay) only when:
   - first install of this plugin, or
   - the host half changed vs what Marketplace last installed (see below), or
   - the admin is migrating off a fully-SSH install and routes are not yet on disk.
3. After a successful host-half install that also published a bundle: remove the compiled-in **web** copy (keep routes/sidecars), then rebuild **once** if the host tree changed.
4. Pure UI version bumps (bundle asset newer, host half unchanged) → API publish only, **`skipRebuild: true`**, no SSH install script.

**Detecting “host half changed” (keep it simple):**
- Prefer: compare a hash of the catalog-relevant host inputs you already stage (e.g. `server/**` + `install.sh` + compose sidecar files from the release/checkout you would have used). Store `hostSha` (or similar) on the `installed.json` row.
- Acceptable MVP: if `installMethod` is already `"api"` **or** `"hybrid"` and the plugin is only getting a newer **bundle version** with the same git ref’s host tree unchanged, skip host work. If you cannot tell cheaply, prefer skipping host work when `bundleVersion` is the only thing that moved and an existing route detect path is still present on the host scan.
- Document the chosen rule in a short comment next to the code and lock it with a test.

Uninstall hybrid: delete the CloudTAK bundle **and** run the existing SSH uninstall for dest/routes/sidecars/compose, then rebuild if the host changed.

Leave QPD / Sidebar / Terrain catalog `routes` in place. Do not strip them.

### Legacy SSH (no `bundle`)

Keep current behavior. Do not expand it. As plugins add `bundle` and drop host fields, they leave this path without Marketplace code churn beyond catalog edits.

### Rebuild batching

In `runChangeBatch`:
- API-only jobs must never set `needsRebuild`.
- Hybrid jobs set `needsRebuild` only when host files/containers changed.
- Legacy uninstall/install of compiled-in plugins still rebuild as today.
- Cleanup leftovers that removed host files still rebuild as today.

---

## Connection: standalone + infra-TAK

### Standalone (already mostly done)
Settings → CloudTAK Plugin Marketplace → API connection: `CLOUDTAK_API_URL` + encrypted `CLOUDTAK_API_TOKEN`. Keep.

### infra-TAK (finish the hand-off)

infra-TAK writes `/etc/infratak/cloudtak-api.json` (`url`, `token`, `version`, root, mode 0600). Helper verb `cloudtak-api` (helper v7) prints that file under strict checks. **Portal does not call it yet.**

Implement:
1. When Marketplace needs the API and settings token is empty (or on marketplace enable / api-connection status), try once over the existing SSH session: run the helper `cloudtak-api` (via the same privilege path used for other helper verbs).
2. On success: parse JSON, save URL + token through `cloudtakApi.saveToken` / settings (same encryption as manual paste). Never return the token to the browser.
3. On failure: fall back to whatever is already in settings; show the existing “API connection not set” banner.
4. Do **not** require a new helper pin from infra-TAK before shipping the portal reader — when the box still has an older pinned helper without `cloudtak-api`, the call fails closed and manual paste still works.

Also remove `self-install` (decision above):
- Delete `cmd_self_install` / the verb from `host-helpers/marketplace-helper`.
- Bump `HELPER_VERSION` (7 → 8).
- Stop calling `self-install` from `marketplace_refresh_helper` in `cloudtakMarketplace.service.js`. On infra-TAK, leave the installed helper alone when bytes differ (log once). On standalone, keep the existing “re-run SSH handshake” / staged passwordful install paths that do not use `self-install`.
- Update `tests/marketplaceHelper.*.test.js` accordingly.
- Changelog: note that helper v8 drops `self-install` so infra-TAK can review/pin without that risk.

Optional later (out of scope unless easy): let infra-TAK `docker exec` write into the portal’s settings/data instead of SSH. Do not block on it.

---

## Cleanup of old paths

Keep **Clean Up Existing** (`leftoverPlan` / leftovers routes). It should list host leftovers for plugins whose catalog (or installed record) is API-only / hybrid-with-web-removed, and remove them in one job + one rebuild when needed.

As plugins become API-only over time:
- No code deletion marathon in this change set beyond what the new path makes dead **and** unsafe (`self-install`).
- Do not rip out `align.js` / patch / lint-guard yet — hybrid and legacy still need them.
- When every catalog plugin is API-only, a follow-up can delete the host install path. Not this ticket.

UI:
- Keep the green “v14 Enabled” / architecture pill for plugins with a declared, valid bundle.
- Do **not** show that pill based on a random release `.tar.gz`.
- For API installs/migrations, surface the “users must Load under Settings → Plugins” note in the job log and, if cheap, on the card after install.

---

## Files to touch (expected)

| Area | Files |
|---|---|
| Catalog | `catalog/cloudtak-plugins.json` |
| Bundle lookup / publish | `services/cloudtakBundle.service.js` |
| API client / token | `services/cloudtakApi.service.js` |
| Install routing, leftovers, helper refresh | `services/cloudtakMarketplace.service.js` |
| Routes for api-connection / leftovers | `routes/cloudtakMarketplace.routes.js` (only if status/auto-import needs it) |
| UI copy | `views/cloudtak-marketplace.ejs` (minimal: migration note / pill accuracy) |
| Helper | `host-helpers/marketplace-helper` |
| Tests | extend existing `tests/cloudtakBundle*.test.js`, `tests/cloudtakApi*.test.js`, `tests/cloudtakMarketplace*.test.js`, `tests/marketplaceHelper*.test.js` — prefer extend over new files |
| Versioning | `package.json` (`cloudtak-marketplace-version`), `CHANGELOG.md` |

Do **not** edit `client/map/ported/` or `public/dist/`. Do **not** edit plugin repositories.

---

## Tests that must exist (fail without the fix)

1. **`findReleaseBundle` requires `bundle.asset`.** With only a source-style asset on a fake release list, returns `null`. With exact `asset` pattern, returns that asset.
2. **API-only install never requests rebuild.** Mock API + catalog plugin with `bundle` and no host fields → `performInstall` / batch marks `skipRebuild` / does not call rebuild script.
3. **Source tarball is never treated as a phone bundle.** Dispatcher-like asset name fails parse or is never selected.
4. **Hybrid UI-only bump skips host install** when host half unchanged / routes already present (mock). Assert no rebuild.
5. **Hybrid first install or host-half change still SSH + rebuild** (mock).
6. **Migration:** publish failure → host files not removed.
7. **Helper:** `self-install` verb gone; `cloudtak-api` still works; version bump assertions updated.
8. **Token import (if implemented):** successful helper stdout saves encrypted token; failure leaves settings unchanged; token never appears in API JSON responses.

Run the focused test file(s) while iterating, then `npm run verify` once at the end.

---

## Acceptance checklist

- [ ] LiveWX / Rubber Sheet / Measure (API-only once catalog declares `bundle` fully): Install, Update, Uninstall with API configured → no SSH, no rebuild.
- [ ] Same plugins: Update Available driven by CloudTAK list + release asset, not git SHA.
- [ ] QPD / Sidebar / Terrain: still installable; UI publishes over API when possible; host routes still installed when needed; a UI-only version bump does not rebuild if host half unchanged.
- [ ] Air Aware catalog left with `routes`; declaring a full `bundle` does not break current hybrid install.
- [ ] Dispatcher / CrossTAK: no false “phone bundle available” / failed publish from `*-source.tar.gz`.
- [ ] Standalone: pasted API token still works.
- [ ] infra-TAK: when helper v7+ is present and granted, portal can import URL/token; when absent, manual paste still works.
- [ ] `self-install` removed; helper version bumped; no caller depends on it.
- [ ] Migration from SSH → API leaves a clear “Load in Settings → Plugins” message.
- [ ] `npm run verify` passed.
- [ ] Changelog line + `cloudtak-marketplace-version` bump.

---

## Out of scope (do not do)

- Migrating Air Aware (or any plugin) off server routes / onto the plugin proxy.
- Changing QPD, Sidebar Configurator, or Terrain Data Downloader plugin code or removing their `routes`.
- Asking CloudTAK upstream for “load for everyone” or plugin KV storage (nice later; not required here).
- Deleting `cloudtakMarketplace.align.js` / patch / full SSH installer.
- infra-TAK repo changes or waiting on their helper hash pin.
- Tagging a release.

---

## Reference map (current code)

```
tryApiInstall          services/cloudtakMarketplace.service.js   ~5727
performInstall         same                                       ~5842
performUninstall       same                                       ~5902
runChangeBatch         same                                       ~6057
publishPlugin          services/cloudtakBundle.service.js         ~164
findReleaseBundle      same                                       ~110
isBundleOnlyLayout     same                                       ~89
leftoverPlan           services/cloudtakMarketplace.service.js   ~6534
cloudtak-api verb     host-helpers/marketplace-helper            ~517
self-install verb      same                                       ~474  (REMOVE)
API connection routes  routes/cloudtakMarketplace.routes.js      ~535
```

CloudTAK upstream (read-only reference): https://github.com/dfpc-coe/CloudTAK  
Relevant files there: `api/stateless/routes/plugin.ts`, `api/stateless/lib/plugin-bundle.ts`, `app/src/plugin-loader.ts`.

infra-TAK (read-only reference): https://github.com/takwerx/infra-TAK  
Helper pin set: `broker/takwerx_broker.py` → `TAKPORTAL_HELPER_SHA256`. Portal issue tracking the helper command: ValleyTacticalSolutions/TAK-Portal#201.
