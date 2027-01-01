# Architecture overview

Start here. Describes the processes, the request pipeline, where state lives, and the build/deploy shape. Area details are in the sibling files listed in [README.md](README.md).

## Processes

| Process | Entry | Role |
|---|---|---|
| web | `server.js` (`PROCESS_ROLE=web`) | Express + EJS. All HTTP routes, SSE map stream, TLS CoT stream to TAK Server. |
| worker | `worker.js` (`PROCESS_ROLE=worker`) | Timers only, no HTTP. Writes a heartbeat; drains the Authentik outbox; syncs the directory; runs schedulers; runs backup and marketplace jobs. |
| postgres | compose service | Source of truth for portal data. Host port is localhost-only. |

Both app processes share the `tak_portal_data` volume (`data/`), including `data/settings.json`. `services/db.js` sizes the pool by role (web 10, worker 8) and sets a 15 s `statement_timeout` for web only.

**One transaction, one connection (#244).** Inside `db.withTransaction(async (c) => …)` every query must go through `c`. `directoryRepo` functions that take a client (`updateLocalUser`, `updateLocalGroup`, `add/removeLocalMembers`, `setUserMemberships`, `deleteLocal*`) pass it on to their reads (`getUserById`, `getUsersByIds`, `getGroupById`, `getGroupsByPks`, `attachGroups` all take an optional client). A pool read inside a transaction needs a second connection while holding the first; with as many concurrent transactions as pool connections, they all wait on each other forever (`idle in transaction`, worker heartbeat stale). Keep bulk concurrency (`TEMPLATE_SYNC_CONCURRENCY`, default 4) below the worker pool.

Because web and worker are separate processes, **in-memory state is not shared**. Anything the worker computes for the web UI goes through Postgres (`tak_dashboard_stats`, `app_update_meta`, `worker_heartbeat`, `portal_jobs`, `authentik_outbox`, `directory_sync`).

### Worker loops (`worker.js`, `every(ms, fn)`)

| Interval | Job |
|---|---|
| 15 s | heartbeat (`worker_heartbeat`); on failure reconnects, else `process.exit(1)` so Docker restarts it |
| 200 ms | `directorySync.drainOutbox()` |
| `AUTHENTIK_INBOUND_SYNC_SECONDS` (30) | `directorySync.inboundSnapshot()` |
| 30 s | hidden-prefix migration (`runOnce`, re-entrant) |
| 5 min | `templateReview.autoFill()`: blank roles and template names ([users-agencies-groups.md](users-agencies-groups.md), Template Review) |
| 60 s | agency-id backfill (`agencyIdentityBackfill.runOnce`, re-entrant until `AGENCY_ID_BACKFILL=1`) |
| 5 min | iconset auto-import |
| 15 s | TAK dashboard stats → `tak_dashboard_stats` |
| 60 s | stored user login status refresh |
| 5 min | prune expired enrollment tokens cache |
| 15 min | GitHub latest release → `app_update_meta` |
| 1 s | `backup.runOnce()` (claims a `portal_jobs` row) |
| 1 s / 30 s | marketplace `workerTick()` / `workerBackground()` |
| timers | mutual-aid expiration scheduler, MOU reminder scheduler |

Startup order: settings init → Postgres connect → `waitForSchema` → heartbeat → **wait for JSON import to finish** → `pgCache.hydrate()` → loops. Do not start worker features that read cached data before hydrate.

## Web request pipeline (order matters, `server.js`)

1. `express.json` (25 MB), urlencoded, static `public/`, **rate limiter** (`services/rateLimit`), branding/mutual-aid-logo static.
2. `/api/system/health`, `/migration`, `/stack-down` and migration endpoints (always reachable).
3. `migrationGate` → 503 while the one-time JSON→Postgres import runs. `stackHealthGate` → renders `stack-down` when Postgres or the worker heartbeat is bad.
4. Settings middleware: loads `settings.json` into `res.locals` (theme, brand, `serverAbbrev`, `portalTitle`, `pageTitle`).
5. `isPublicPortalBypass()` allow-list (request-access, locator share pages, tokenized MOU signing, `/public/atak.apk`, health). Everything else goes through `portalAuth` then `portalAuthEnrich`. **Any new public path must be added here and to the Caddy public-bypass docs** (`docs/caddy.md`).
6. User-agreement (MOU) gate: non-global-admins with an unaccepted current agreement get 423 (API) or a redirect, except exempt paths.
7. Routes. Page and API access use `requirePermission("page.<id>")` (see [auth-and-permissions.md](auth-and-permissions.md)). Other guards: `requireBetaMode`, `requireGlobalAdminRole`, `requireMapAccess`, `requireLiveMapEnabled`, `requireCloudtakMarketplaceEnabled`.

A new page needs: route file or `app.get` in `server.js`, a view in `views/`, a permission id in `services/permissions.registry.js`, and (if it has a nav entry) the sidebar partial.

## Where state lives

| State | Location | Notes |
|---|---|---|
| Portal data (agencies, templates, regions, locks, user requests, mutual aid, permission overrides, auto-create rules, channel patches, locators, geofences, MOU stores) | Postgres tables, read through `services/pgCache.js` | `pgCache.caches.*` is an in-memory mirror hydrated at start; `replace*()` writes through to Postgres. Services read the cache synchronously. |
| Users and groups | Authentik is authoritative; mirrored in Postgres `users`/`groups`/`group_members` | See [directory-sync.md](directory-sync.md). |
| Settings / secrets | `data/settings.json` via `services/settings.service.js`, read with `services/env.js` | `env.getString/getBool/getInt` check settings.json **first**, then `process.env`. |
| Encrypted secrets | `services/cryptoSecrets.js`, key `MUTUAL_AID_ENCRYPTION_KEY` in settings.json; ciphertext prefix `v1:` | Read from disk each time because web and worker cache settings separately. |
| Audit log | `audit_events` via `auditLog.service.js` | |
| Uploads, certs, branding, MOU files, plugins | `data/` subfolders | `data/certs/tak-client.p12`, `data/certs/tak-ca.pem`, `data/branding/`, `data/plugins/`, `data/mou/` |

`data/*.json` files from older versions are imported once at startup by `jsonImport.service.js` ([persistence-and-updates.md](persistence-and-updates.md)).

## Outbound calls

All server-side HTTP goes through `guardedAxios` in `services/outboundUrl.js` (SSRF guard: http/https only, allow-list of configured hosts and shipped public services, no link-local/metadata ranges). Use it for any new outbound call; do not call bare `axios`/`fetch`. `guardedFetch` follows redirects by hand, re-checking each hop, and drops `Authorization`/`Cookie` headers on a cross-origin hop (tak.gov presigned S3 redirects reject a request that also carries a Bearer token).

## Frontend

- Server-rendered EJS (`views/`, `views/partials/`), one stylesheet `public/styles.css`, page scripts in `public/`. Tokens, themes, branding overrides and component rules: [ui-design-system.md](ui-design-system.md).
- The live map is a separate TypeScript/JS bundle: edit `client/map/legacy/*.js` and `client/map/*.ts`; `npm run build:map` runs `generate-map-app.mjs` (legacy → `client/map/ported/`) then `build-map.mjs` (→ `public/dist/`). Both outputs are generated and gitignored. See [live-map.md](live-map.md).

## Build, deploy, update

- `docker-compose.yml`: `postgres`, `tak-portal` (web), `tak-portal-worker`. Web command runs `scripts/ensure-map-built.mjs` first.
- `takportal` (bash CLI): `setup|start|stop|restart|update|logs|status|remove|data|db`. `update` checks out the latest GitHub Release tag, or `main` when `BETA_MODE` is on in settings, rebuilds and prunes. It preserves `.env`.
- Versions: `package.json` `version` = last stable; `beta-version` = in-progress. The worker compares the latest GitHub release against `version` (`appVersion.service.js`).
- CI (`.github/workflows/ci.yml`) and the pre-push hook run `npm run verify`. The hook (`.githooks/pre-push`) must stay mode `100755` in git (`tests/gitHooks.test.js`); otherwise git prints "hook was ignored because it's not set as executable" and pushes skip verify. When `npm` isn't on PATH (GUI git clients, nvm on macOS), it looks in the usual Windows, nvm and Homebrew folders.
- The `cloudtak-api` helper verb uses GNU `stat -c` and `/proc`, so `tests/marketplaceHelper.cloudtakApi.test.js` runs its bash cases on Linux only (CI) and skips them on macOS and Windows.

## Where the code lives

| Concern | File |
|---|---|
| Pipeline, public bypass, page routes | `server.js` |
| Background loops | `worker.js` |
| DB pool, migrations, `withTransaction` | `services/db.js`, `db/migrations/` |
| In-memory cache over Postgres | `services/pgCache.js` |
| Settings and env | `services/settings.service.js`, `services/env.js` |
| Outbound guard | `services/outboundUrl.js` |
| Shared pure helpers (`safeStr`, `escapeHtml`, `parseCsvLine`, `stripTakPrefix`, ...). Dependency-free; reuse these instead of adding a copy. `cloudtakMarketplace.align.js` and `.patch.js` are sent to hosts as standalone scripts, so they keep their own copies. | `services/common.util.js` |
| Health | `services/stackHealth.service.js`, `stackHealthGate.middleware.js`, `migrationGate.middleware.js` |
