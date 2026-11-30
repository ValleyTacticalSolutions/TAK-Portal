# Users, agencies, groups, templates, access requests

The domain core. Read before touching `users.service.js` (~4.9k lines), `agencies.routes.js`, `groups.service.js` or `userRequests.service.js`.

## Concepts

- **Agency** (`agencies` table, `agencies.service.js`, cached in `pgCache.caches.agencies`): `name`, `type`, `county`, `state`, `suffix` (identity key, lower-case), `groupPrefix`, `usernameTokenPlacement` (prefix/suffix token in usernames), `allowedAdminGroupIds`, `isActive`, lookup domains (`lookupDomain`, comma list), request-access flags (`auto_approve_requests`, `hide_from_request_access`). Inactive agencies reject new users (`assertAgencyActiveBySuffix`).
- **Username** = normalized badge + agency token: `accessSvc.buildUsernameWithAgencyToken(badge, agency)`. Badge is trimmed, lower-cased, whitespace (incl. NBSP) removed. Must satisfy TAK Server rules (`validateTakUsername`: ≥4 chars, `[A-Za-z0-9._-]`) or the account gets no groups/channels.
- **Agency of a user** is resolved from Authentik attributes first, then inferred from the username tail (`resolveAgencySuffixFromUser`, `inferAgencySuffixFromUsername`; diagnostics via `PORTAL_USER_ACCESS_LOG_FALLBACK` / `_SHADOW_COMPARE`).
- **Template** (`agency_templates`, `templates.service.js`, `getTemplatesForAgency(suffix)`): named list of group names + ATAK role. "Manual Group Selection" is the pseudo-template for hand-picked groups.
- **Region / county locks** (`regions`, `region_county_locks`): group regions used by auto-create rules.
- **Auto-create** (`autoCreateGroups.service.js`, `autoCreateDataSync.service.js`): per county/state/region ledgers (in `pgCache`) that create shared groups / Data Sync missions when an agency is added.
- **Integration users** (`createIntegrationUser`, `findIntegrationUsers`): service accounts that get a TAK client cert (signed via Marti on TAK 5.6+, else SSH `makeCert.sh`; see [tak-server-integration.md](tak-server-integration.md)).
- **Mutual-aid users**: temporary users + group created by a deployment ([mou-mutual-aid-locate.md](mou-mutual-aid-locate.md)).

## Create-user flow (`users.service.js createUser`)

validate badge → validate password (`passwordPolicy.service`) → resolve agency, check active → build + validate username → existence check (skippable for CSV/approval paths) → name is `Last, First` → resolve groups (template groups or manual) → add admin groups for `agency_admin`/`global_admin` (`managedAgencySuffixes`, limited by the acting admin's allowed suffixes) → `createDirectoryUser` writes the local row + outbox `create_user` (+ `set_groups`) in one transaction → audit log → optional email (`emailUserCreated`, templates in `email_templates/`). The Authentik side happens later in the worker ([directory-sync.md](directory-sync.md)).

Variants share the validators: `importUsersFromCsvBuffer` (CSV; sample files `sample-users.csv`, `csv-instructions-readme.txt`), `createIntegrationUser`, access-request approval, mutual-aid creation. If you change a validator, check all of them.

Destructive paths: `deleteUser` (also revokes TAK certs via `tak.service` and mirrors removal to CloudTAK via `cloudtakUserSync.service` when a CloudTAK token is set and `CLOUDTAK_USER_SYNC` is not off; **disable** deliberately does not touch CloudTAK), `resetPassword`, `setUserGroups`.

## Renames

Agency/group/county/state-code renames cascade and are separate services: `agencyAbbrevRename`, `agencyNameRename`, `agencyUsernameTokenRename`, `countyNameRename`, `stateCodeRename`, `groupRenamePropagate` (+ `groupRenameAlias.store`, keeps old names resolvable), `agencyDelete`. They rewrite usernames/groups through the outbox. Touching naming rules means checking these.

## Access requests (`userRequests.service.js`, `routes/userRequests.routes.js`, views `request-access*.ejs`)

Public flow, no login:

1. `/request-access` form → `POST /api/user-requests` (public submit). `validateCreate` normalizes badge/agency/email; rejects existing username (`USER_ALREADY_EXISTS`) and duplicate pending request (`ACCESS_REQUEST_PENDING`). Optional new-agency request fields.
2. Request saved in `user_requests` (`pgCache`). A random **review token** per recipient is generated (`genReviewToken`, `buildReviewLinksForRequest`) and emailed to agency admins (group-based recipients: `resolveAccessRequestRecipients`) and global admins.
3. Reviewers open `/request-access/<token>` (public, token is the credential) to approve / reject / create-agency. Approval calls `createUser` with `creationMethod` set and waits on the outbox row.
4. Agencies with `auto_approve_requests` skip review (`shouldAutoApproveRequest` → `tryAutoApprove`).

The `/request-access/...` URL prefix is deliberate: Caddy's public bypass matches it. Do not move these routes.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Username is invalid. Username requirements…" | token + badge shorter than 4 or bad charset | validators in `access.service.js` |
| Created user has no groups in TAK | username failed TAK rules, or template group names don't exist in Authentik | check template groups and `resolveSyncedAuthentikGroupPks` |
| Request approval hangs | outbox row for `create_user` stuck | [directory-sync.md](directory-sync.md) |
| Agency admin can't edit a user | user's agency inferred wrong | `resolveAgencySuffixFromUser`, enable shadow compare |
| Deleted user still in CloudTAK | no token or `CLOUDTAK_USER_SYNC` off | `cloudtakUserSync.service.js` logs |

## Where the code lives

`services/users.service.js`, `groups.service.js`, `agencies.service.js`, `access.service.js`, `templates.service.js`, `regions.service.js`, `agencyTypes.service.js`, `userRequests.service.js` (+ `.store.js`), `autoCreate*.service.js`, `routes/users.routes.js`, `agencies.routes.js`, `groups.routes.js`, `templates.routes.js`, `regions.routes.js`, `userRequests.routes.js`, `passwordPolicy.service.js`, `preferencePackage.service.js` (ATAK pref/QR), tests `users.*`, `agency*`, `userRequests*`.
