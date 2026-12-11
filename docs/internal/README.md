# Internal technical docs

How TAK Portal works inside: design rules, traps found in production, and where the code lives. These are for maintainers and coding agents, not operators. Operator setup guides stay in `docs/` (for example `docs/caddy.md`, `docs/authentik-*.md`).

**Why these exist:** so a session can learn how an area works by reading one file instead of re-reading thousands of lines of source. Read the matching file first, then open only the code it points to.

**Rules for these files**

- **Research here first.** Before planning a change, read `architecture.md` and the file for each area you will touch. Only then read source, and only the functions the doc names. If the doc is missing something you had to dig for, that is a doc bug: add it.
- **Update in the same change.** If a change alters core logic, a rule, a data flow, a setting, a table, a log message, a function name or a file location a doc mentions, update that doc in the same commit. Also update it after fixing a bug that revealed a non-obvious trap (add a Troubleshooting row).
- A change that adds a new area or a complicated mechanism gets a new file here and a row in the table below.
- Keep each file's "Troubleshooting" table (symptom/log line → cause → fix) and "Where the code lives" index current. They're how a past bug is found again quickly.
- Write what the code does and why, not a copy of it. Keep it short; link to function names, not line numbers (lines drift).
- Use generic placeholders for hosts, users and paths (`host1`, `user`, `/path/to/CloudTAK`), never real ones from a pasted log.

## Which doc for which code

| Doc | Covers | Code it describes |
|---|---|---|
| [architecture.md](architecture.md) | **Start here.** Web vs worker, request pipeline order, public-path bypass, where state lives, outbound guard, build/deploy | `server.js`, `worker.js`, `services/db.js`, `services/env.js`, `docker-compose.yml`, `takportal` |
| [auth-and-permissions.md](auth-and-permissions.md) | Authentik forward-auth headers, roles from group names, permission ids and overrides, agency scoping, user-agreement gate, hidden prefixes | `portalAuth*.middleware.js`, `permissions.*`, `authzRoles`, `access.service.js` |
| [directory-sync.md](directory-sync.md) | Authentik mirror in Postgres, outbox queue (kinds, retries, dead-letter revert), inbound snapshot, pause/resume | `directorySync.service.js`, `authentikOutbox.service.js`, `directoryRepo.service.js` |
| [users-agencies-groups.md](users-agencies-groups.md) | Agencies, usernames, templates, create-user flow, renames, access-request flow, auto-create rules, Supported TAK Clients per agency, ICU video stream QR | `users.service.js`, `agencies.*`, `groups.service.js`, `userRequests.*`, `clientVisibility.service.js`, `videoStreamQr.service.js` |
| [tak-server-integration.md](tak-server-integration.md) | Marti mTLS API, TLS CoT, cert signing/revoke, SSH fallback, Docker mode, Data Sync access, packages | `tak*.service.js`, `dataSync*.js`, `dataPackages.service.js` |
| [live-map.md](live-map.md) | CoT stream → SSE → worker store → MapLibre, channel resolution, icons, geofences, channel patch, map build | `cotStream`, `map*`, `geofence.*`, `channelPatch.*`, `client/map/` |
| [mou-mutual-aid-locate.md](mou-mutual-aid-locate.md) | MOU and user agreement, mutual-aid deployments, locator share links | `mou*.js`, `mutualAid.*`, `locator*.js` |
| [persistence-and-updates.md](persistence-and-updates.md) | Migrations, `pgCache`, one-time JSON import, backup/restore jobs, settings storage, update flow | `db.js`, `pgCache.js`, `jsonImport.*`, `backup/`, `settings.service.js` |
| [cloudtak-marketplace.md](cloudtak-marketplace.md) | CloudTAK Plugin Marketplace: install paths (api / hybrid / legacy), catalog fields, bundles, jobs, uninstall, SSH/root access, helper, troubleshooting | `cloudtakMarketplace.*`, `cloudtakBundle.service.js`, `catalog/`, `host-helpers/` |
| [plugin-manager.md](plugin-manager.md) | ATAK Plugin Manager: manifest and build model, replace rules, TAKwerx/TAK.gov sources, updates, moving to a new ATAK version, OTA sync | `plugins.*`, `takwerxPlugins.service.js`, `pluginVersionPlan.service.js`, `pluginUpdateSync.service.js`, `views/plugin-manager.ejs` |
| [plugin-manager-takwerx.md](plugin-manager-takwerx.md) | Plugin Manager TAKwerx catalog: GitHub discovery, shared disk cache, rate-limit handling | `takwerxPlugins.service.js` |
| [ui-design-system.md](ui-design-system.md) | Shared look: tokens, themes, branding overrides, button roles, fonts, preview harness | `public/styles.css`, `views/partials/header.ejs`, `views/partials/sidebar.ejs`, `public/fonts/`, `scripts/ui-preview/` |
| [marketplace-api-path-handoff.md](marketplace-api-path-handoff.md) | Historical design handoff for the API-first installer. `cloudtak-marketplace.md` wins where they differ. | |

Not yet documented in depth (read source, then add a file here): email/SMS (`email*.js`, `sms.service.js`), audit log, dashboard stats, custom iconsets, OpenAddresses, templates/email variables (`docs/email-template-variables.md` covers variables).

## Accuracy note

These docs were written from a code read, not from running production. Where a doc says what a function does, trust the code if they disagree and fix the doc.
