# Plugin Manager: TAKwerx catalog

How the Plugin Manager's TAKwerx tab finds plugins without a GitHub token. (TAK.gov downloads: see the `guardedFetch` note in `architecture.md`.)

## How it works

- `loadCatalogEntries()` lists the folders under `takwerx/atak-plugins/plugins` and the public `takwerx` repos. It matches each folder to a repo with `candidateRepoSlugs()` and reads that repo's latest release for CIV APKs (`ATAK-Plugin-<Folder>-…--<atak>-civ-release.apk`).
- **API budget:** unauthenticated GitHub allows 60 calls an hour per IP, shared with CloudTAK Marketplace and update checks on the same IP. A full cold refresh costs 2 calls plus one per folder (about 23).
- **Disk cache** `data/takwerx-catalog.json` (override: `TAKWERX_CATALOG_CACHE_FILE`) is shared by server and worker and kept across restarts:
  - `catalog` `{ entries, fetchedAt }`: fresh for 1 hour (`CACHE_TTL_MS`). The next process to load it makes no calls.
  - `releases[slug]` `{ pushedAt, checkedAt, release }`: `getLatestRelease()` reuses the release while the repo's `pushed_at` is unchanged, for up to 24 h (`RELEASE_RECHECK_MS`). A steady-state refresh costs 2 calls.
  - `rateLimitedUntil`: set from `x-ratelimit-reset` when GitHub returns 403/429 with a rate-limit message. No GitHub calls are made until then.
- Any failure serves the last good catalog (memory or disk). A rate limit mid-refresh aborts the whole run, because a partial list would hide plugins.
- Package names come from each folder's `app/build.gradle` via raw.githubusercontent.com, which doesn't count against the API limit.

## Troubleshooting

| Symptom / log line | Cause | Fix |
| --- | --- | --- |
| "API rate limit exceeded for <ip>" (old builds) or "GitHub API rate limit reached…" | 60/hour unauthenticated budget used up on that IP (other tools on the network count too) | Wait for the reset shown. The cache prevents repeats. |
| New TAKwerx release not listed | Catalog is cached for 1 h, and the release cache keys on repo `pushed_at` | Wait an hour, or delete `data/takwerx-catalog.json` |

## Where the code lives

`services/takwerxPlugins.service.js`, routes `GET /api/plugins/takwerx/plugins` and `POST /api/plugins/takwerx/download` in `routes/plugins.routes.js`, update checks via `plugins.service.js` `getUpdateStatusForInstalled`. Test: `tests/takwerxPlugins.test.js`.
