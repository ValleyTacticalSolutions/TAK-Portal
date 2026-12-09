# Users, agencies, groups, templates, access requests

The domain core. Read before touching `users.service.js` (~4.9k lines), `agencies.routes.js`, `groups.service.js` or `userRequests.service.js`.

## Concepts

- **Agency** (`agencies` table, `agencies.service.js`, cached in `pgCache.caches.agencies`): `id` (permanent UUID, see below), `name`, `type`, `county`, `state`, `suffix` (identity key, lower-case), `groupPrefix`, `usernameTokenPlacement` (prefix/suffix token in usernames), `allowedAdminGroupIds`, `isActive`, lookup domains (`lookupDomain`, comma list), request-access flags (`auto_approve_requests`, `hide_from_request_access`). Inactive agencies reject new users (`assertAgencyActiveBySuffix`).
- **Username** = normalized badge + agency token: `accessSvc.buildUsernameWithAgencyToken(badge, agency)`. Badge is trimmed, lower-cased, whitespace (incl. NBSP) removed. Must satisfy TAK Server rules (`validateTakUsername`: ≥4 chars, `[A-Za-z0-9._-]`) or the account gets no groups/channels.
- **Agency of a user** is resolved from Authentik attributes first, then inferred from the username tail (`resolveAgencySuffixFromUser`, `inferAgencySuffixFromUsername`; diagnostics via `PORTAL_USER_ACCESS_LOG_FALLBACK` / `_SHADOW_COMPARE`).
- **Template** (`agency_templates`, `templates.service.js`, `getTemplatesForAgency(suffix)`): named list of group names + ATAK role. "Manual Group Selection" is the pseudo-template for hand-picked groups.
- **Region / county locks** (`regions`, `region_county_locks`): group regions used by auto-create rules.
- **Auto-create** (`autoCreateGroups.service.js`, `autoCreateDataSync.service.js`): per county/state/region ledgers (in `pgCache`) that create shared groups / Data Sync missions when an agency is added.
- **Integration users** (`createIntegrationUser`, `findIntegrationUsers`): service accounts that get a TAK client cert (signed via Marti on TAK 5.6+, else SSH `makeCert.sh`; see [tak-server-integration.md](tak-server-integration.md)).
- **Mutual-aid users**: temporary users + group created by a deployment ([mou-mutual-aid-locate.md](mou-mutual-aid-locate.md)).

## Permanent agency id and stable attributes (#230)

`suffix`, `name` and `groupPrefix` can all be renamed, so each agency also has a permanent `id` (UUID, `agencies.id`, migration 013). `suffix` stays the primary key.

- **Assigned in JS, never by `load()`:** `pgCache.ensureAgencyId()` on create (`createAgencyFromPayload`, CSV import, both before `ensureAgencyAdminGroupExists` so the group is stamped) and defensively in `pgCache.replaceAgencies()` for any agency saved without one (also dedupes a copied id). Trap: see [persistence-and-updates.md](persistence-and-updates.md) (the table is rewritten on every save).
- **Kept across edits:** renames spread the old object; `PUT /:index` rebuilds via `normalizeAgency()` and copies `existing.id` back. The id never comes from a request body.
- **API:** `GET /api/agencies` returns `id` = UUID. `/with-counts` and `/api/groups/:id/admin-access` overwrite `id` with the array **index** (the Agencies page uses `_id ?? id` as the index). Don't rely on `id` from those two.

Stable attributes a downstream Authentik reader can rely on:

| Where | Attribute | Notes |
|---|---|---|
| user | `agency_id` | permanent agency id; column `users.agency_id` |
| user | `agency` | current suffix (changes on token rename) |
| user | `agency_name`, `agency_abbreviation`, `agency_color` | kept in step by the renames and the colour route |
| admin group | `agency_id`, `agency_suffix` | stamped on create, rename, ensure and by the backfill |

`agency_id` is written by `createUser` (CSV and access-request approval go through it), `createIntegrationUser` (agency scope), the token rename (`applyExistingUserRenames`, `updateUsersAgencySuffixColumn`) and the backfill job. Name/abbreviation renames use `jsonb_set` on one key, so they keep it.

**Agency admin group lookup** (`agencyAdminGroup.service.js findAgencyAdminGroup`): by `attributes.agency_id` first (`directoryRepo.getAgencyAdminGroupByAgencyId`), then by the computed names (`getAllAgencyAdminGroupNames`), skipping a name match stamped for another agency. `ensureAgencyAdminGroupExists`: computed name exists → stamp if needed (`stampAgencyAdminGroup`, merged attributes) → else a group carrying this `agency_id` under another name is **renamed back in place** → else create with the stamp. The abbreviation, name, county-abbrev and token renames all go through `findAgencyAdminGroup` and merge the stamp into their attributes. `isAgencyOwnedGroup` / `findAgencyForGroup` prefer `agency_id` when present.

**County abbreviation change** (`PUT /api/agencies/:index/county-abbrev`, applies to every agency in the same county/state): per agency, the found admin group is renamed to `authentik-<NEW>-<GP>-AgencyAdmin`. If the rename throws, the handler re-reads the group (`adminGroupNowNamed`): `patchGroupNameAndCn` writes the local row before waiting on Authentik, so a throw after that is a queued rename and counts as done. Otherwise that agency keeps its old `countyAbbrev` and is listed in `failedEnsures` (shown as an error on the Agencies page); no new group is created, because an empty group under the new name would capture permission lookup and drop its admins (#236). A new group is only created when the agency had no admin group at all.

**Colour** (`PATCH /:index/color` → `agencyColorPropagate.service.js`): saves the agency, then in one transaction sets `users.agency_color` + `attributes.agency_color` for users whose `agency` = suffix and colour differs (`updateUsersAgencyColorColumn`) and enqueues `patch_user` with the full attributes. Runs inline like the name rename. Users without `authentik_pk` (pending create) are only updated locally.

**Template colour override** (#230): a user's `agency_color` is the `colorOverride` of their `current_template` while that template has one, else the agency colour (Manual Group Selection = agency colour). One rule, `effectiveAgencyColor` / `templateColorOverrides(suffix)` in `agencyColorPropagate.service.js`. Applied at: create user, `setUserGroups` with `currentTemplate`, `persistUserCurrentTemplate` (reconcile), the agency colour route and the backfill (both pass overrides to SQL: `updateUsersAgencyColorColumn(..., overrides)`), and `templates.routes.js` PUT/DELETE (`syncAgencyColorsForTemplateChange` re-runs the sync after a template save or delete). Callsign/email code already used `created_template`; this changes the stored attribute only.

**Backfill** (`agencyIdentityBackfill.service.js`, worker, every 60 s until done, flag `AGENCY_ID_BACKFILL=1` in settings): reads agencies from Postgres (not the worker cache), stamps each admin group, and for users whose `agency` column equals the suffix sets `agency_id` and refreshes `agency_name` / `agency_abbreviation` / `agency_color` when they differ (200 users per tick, skips users with pending outbox rows, merged attributes). No username inference. Done when a tick changes nothing and no agency user has a pending outbox row.

## Create-user flow (`users.service.js createUser`)

validate badge → validate password (`passwordPolicy.service`) → resolve agency, check active → build + validate username → existence check (skippable for CSV/approval paths) → name is `Last, First` → resolve groups (template groups or manual) → add admin groups for `agency_admin`/`global_admin` (`managedAgencySuffixes`, limited by the acting admin's allowed suffixes) → `createDirectoryUser` writes the local row + outbox `create_user` (+ `set_groups`) in one transaction → audit log → optional email (`emailUserCreated`, templates in `email_templates/`). The Authentik side happens later in the worker ([directory-sync.md](directory-sync.md)).

Variants share the validators: `importUsersFromCsvBuffer` (CSV; sample files `sample-users.csv`, `csv-instructions-readme.txt`), `createIntegrationUser`, access-request approval, mutual-aid creation. If you change a validator, check all of them.

Destructive paths: `deleteUser` (also revokes TAK certs via `tak.service` and mirrors removal to CloudTAK via `cloudtakUserSync.service` when a CloudTAK token is set and `CLOUDTAK_USER_SYNC` is not off; **disable** deliberately does not touch CloudTAK), `resetPassword`, `setUserGroups`.

## Edit User modal (`views/users.ejs`): save only on Apply Changes

Nothing in the modal saves on its own except the password panel (Reset Password, Resend Onboarding Email). There is no per-click group or managed-agency save and no Update User Details button. Don't add autosave back: it raced fast clicks (a save's answer reset the checkboxes) and saved half-finished edits.

- **Saved state.** `editBaseline` is taken from the form after the modal paints (`setEditBaseline()`). Template/role and the global-admin check load later, so `editBaselineWaiting` holds `template` and `permissions` until `markEditBaselinePart()` records them. While anything is waiting, nothing counts as changed.
- **Pending changes.** `readEditForm()` reads name, email, phone, radio callsign, template, role, permissions, managed agencies (only counted for Multi-Agency Admin) and group picks. `changedEditKeys()` compares them with `editBaseline`. `refreshApplyChangesState()` disables Apply Changes when nothing differs or a save is running. Every input/select/checkbox handler calls it.
- **Apply Changes** (`applyEditChanges()`) sends only what differs, in order: details (`applyUserDetailsSelection()`: name, email, phone, each only if changed) → template (a non-manual template replaces the agency groups, so manual picks are skipped) or manual groups (`applyGroupsSelection()`) → permissions/managed agencies (`applyPermissionsSelection()`) → role → radio callsign. Each successful step updates its part of `editBaseline`. A failed step stops the rest, and its change stays pending for a retry.
- **Group picks** only update the local preview (`syncPickedGroupsToUi()`, which switches Template to manual). Returning to the saved picks restores the saved template, so undoing a click leaves nothing pending.
- **Template preview.** Picking a template in the dropdown (`previewTemplateSelection()`) shows its channels in the chips and checkboxes. `templateGroupIdsFor()` matches its group names, and `mergeTemplateApplyGroupIds(lastConfirmedGroupIds, …)` keeps hidden and mutual-aid groups. Local only. Picking a group afterwards switches to Manual (above). Going back to the saved template shows the saved groups again. Manual Group Selection keeps the current picks. `applyTemplateSelection()` starts from `lastConfirmedGroupIds`, not `selectedUser.groups` (that holds the preview).
- **Template name.** A template save sends `currentTemplate` with the groups (`POST /api/users/:id/groups` → `setUserGroups`, which writes `current_template` locally and in the `set_groups` outbox patch). A switch to Manual with unchanged groups still saves (`applyGroupsSelection()` with `currentTemplate: "Manual Group Selection"`). After a save, `setSelectedUserTemplateName()` updates the user so the table's Template column and the next open show it.
- **Closing** (Close, backdrop, Escape) goes through `requestCloseEditModal()`. With pending changes it shows `#editUnsavedOverlay` (Keep Editing / Discard Changes) instead. Escape on that prompt means keep editing.

## Renames

Agency/group/county/state-code renames cascade and are separate services (all keep the agency `id`; admin group lookup goes through `findAgencyAdminGroup`): `agencyAbbrevRename`, `agencyNameRename`, `agencyUsernameTokenRename`, `countyNameRename`, `stateCodeRename`, `groupRenamePropagate` (+ `groupRenameAlias.store`, keeps old names resolvable), `agencyDelete`. They rewrite usernames/groups through the outbox. Touching naming rules means checking these.

**County scope (#235, `agencyCountyScope.service.js countyPeerIndexes`):** a county name (`PUT /:index/county-name` → `renameCountyName`) or county abbreviation (`PUT /:index/county-abbrev`) edit on a local agency applies to every **local** agency with the same state + county (one name and one abbreviation per county; county TAK groups follow the name). A **State/Federal** agency is in no county bucket: its edits change only itself (no county group rename), and local edits skip it. A blank county is never a bucket key. The Agencies page mirrors this in `updateAgencyCountyNameLocal` / `updateAgencyCountyAbbrevLocal` and the confirm text ("this agency only"). An agency in an independent city still shares its county's values unless it is entered under its own county name.

## Access requests (`userRequests.service.js`, `routes/userRequests.routes.js`, views `request-access*.ejs`)

Public flow, no login:

1. `/request-access` form → `POST /api/user-requests` (public submit). `validateCreate` normalizes badge/agency/email; rejects existing username (`USER_ALREADY_EXISTS`) and duplicate pending request (`ACCESS_REQUEST_PENDING`). Optional new-agency request fields.
2. Request saved in `user_requests` (`pgCache`). A random **review token** per recipient is generated (`genReviewToken`, `buildReviewLinksForRequest`) and emailed to agency admins (group-based recipients: `resolveAccessRequestRecipients`) and global admins.
3. Reviewers open `/request-access/<token>` (public, token is the credential) to approve / reject / create-agency. Approval calls `createUser` with `creationMethod` set and waits on the outbox row.
4. Agencies with `auto_approve_requests` skip review (`shouldAutoApproveRequest` → `tryAutoApprove`).

The `/request-access/...` URL prefix is deliberate: Caddy's public bypass matches it. Do not move these routes.

## Supported TAK Clients per agency (Off / Selected Agencies / All Agencies)

Settings → Supported TAK Clients gives every client row (built-in and custom) a three-way selector. It controls which cards a user sees on Setup My Device. It does **not** gate Live Map or CloudTAK access themselves (map permissions are separate).

- **Stored values.** Built-in keys (`ALLOWED_CLIENT_*`, `SHOW_ITAK_LINKS`): `"true"` = All, `"false"` = Off, `"selected"` = Selected. Unset keeps the per-client default. Custom clients: `enabled` is `true`, `false` or `"selected"` in `CUSTOM_TAK_CLIENTS` (`normalizeClient()` keeps `"selected"`).
- **Agency lists.** One setting, `ALLOWED_CLIENT_AGENCIES`: JSON object, appId (`atak`, `custom:c1a2b3`) → agency **suffixes**. Lists survive switching to Off/All. The settings POST runs `normalizeAgencyLists()` (drops removed custom clients and suffixes that are not an agency; skipped when the agency cache is empty). Token rename (`renameAgencyUsernameToken`) and `deleteAgency` call `cascadeAgencyRename` / `cascadeAgencyDelete`. In backups. When agencies get a permanent ID column, switch the lists to IDs.
- **One helper, `services/clientVisibility.service.js`.** `clientMode()` (Selected with an empty list → Off), `isClientVisibleTo(settings, appId, { agencySuffix, isGlobalAdmin })`, `visibleClientsFor()`, `viewerFor(authUser, localUser)` (home agency via `resolveAgencySuffixFromUser`). Every reader goes through it: an old-style `=== "true"` or truthy `enabled` check would show a `"selected"` client to everyone (fail open). `tests/clientVisibility.test.js` greps for raw checks.
- **Who sees what.** All → everyone. Off → no one, global admins included. Selected → global admins, plus users whose home agency is listed. Agency and multi-agency admins follow their home agency. No agency (integration accounts) → fail closed.
- **Enforced server-side** on the signed-in endpoints: custom client enroll QR (`POST /api/setup-my-device/enroll-qr` with `customClientId`, 403), Data Package (`GET /api/setup-my-device/data-package`, 403), ATAK APK (`GET /api/atak/download`, 403). **Not** on public paths (`/api/custom-clients/file/:id` serves any client that is not Off, `/public/atak.apk`, the TAK Beacon redirect): no user there, and mutual-aid packets use them.
- **Setup My Device** gets `clientVisibility` (array of appIds) from `app.get("/setup-my-device")`; a missing list shows nothing. Extra conditions stay in the view (Live Map needs `LIVE_MAP_ENABLED`, CloudTAK a URL, Data Package privileged SSH). A hidden recommended client shows no star.
- **Users page Enroll QR picker (#252).** `POST /api/users/enroll-qr` returns `formats` from `enrollQrFormatsFor(settings, viewer)` for the **target** user's home agency (never as a global admin). One entry per distinct QR/link, labelled with every visible client that uses it, joined by " / ": `standard` (the `tak://` enroll URL: "TAK Aware / ATAK" plus custom clients on the standard QR), `itak` (JSON payload from `buildItakEnrollPayload`, same token, one shared QR: iTAK plus custom clients on the iTAK QR) and `scheme:N` (a custom client with its own `urlScheme`; Open In App / Copy URL use `buildOpenInAppUrl`). Custom clients with enrollQr `none` are left out; an entry with no visible client is omitted. The modal shows a `#userQrFormatPicker` connected toggle (styled like Settings Off / Selected / All) only with two or more entries, and keeps Open In App and Copy URL visible for every entry, each using that entry's own `enrollUrl`. iTAK's `enrollUrl` is its own link (the JSON payload its QR holds) with `canOpen: false`: Copy URL copies it, and Open In App shows disabled because iTAK registers no open-in-app URL scheme (it enrolls only by scanning; Setup My Device disables Open for iTAK the same way).
- **Settings UI.** `renderAllowedClientApp()` draws `.settings-client-mode` (`role="radiogroup"`, `data-client-mode`, hidden `data-client-mode-input`). Selected shows `[data-client-agencies]` with `ManagedAgenciesPicker` (`inputName: ""` so checkboxes don't post, `filteredClear`, `summaryMax`). Picks update `#allowedClientAgenciesJson` and the normal debounced autosave. Custom rows get the mode through the `settings-client-mode-change` event.
- **Close resets empty Selected.** `closeSettingsModal()` calls `window.resetEmptySelectedClients()` for the `allowed-client-devices` modal: any client left on Selected with no agencies flips to Off (and autosaves).
- **Dropdown look.** The agency checkbox dropdown (`.ma-multiselect`, shared by Settings, Users and Access Control) is styled once in `public/styles.css`: input colors from theme variables, CSS chevron (`.ma-multiselect-toggle::after`, not a text arrow), full-width menu, divider above Select All / Clear. Do not restyle it per page.

## Video Stream QR for ICU (#251)

Setup My Device → ATAK card → **Step 5: Video Streaming (ICU)**. Users scan a QR with the ICU ATAK plugin to fill in its stream server. Admins configure it in **Settings → Supported TAK Clients → Android → Video Streaming / ICU → Configure Streams** (its own modal, `#videoStreamConfigOverlay`, stacked over the settings modal).

- **Stored** in settings.json `VIDEO_STREAM_QR`: `{ global, agencies: { <suffix>: entry } }`, entry `{ enabled, protocol (rtsp|rtmp|srt), address, port, username, passwordEnc }`. The password is encrypted with `cryptoSecrets` (`v1:`); the admin API only ever returns `hasPassword`. A blank password on save keeps the saved one; `clearPassword` removes it.
- **Resolution** (`resolveEntryFor()`): the user's home agency entry if one exists (even when off: an agency can opt out of the global stream), else `global`. Off or no address → nothing shown. Home agency comes from `clientVisibility.viewerFor()`.
- **QR content** (`buildStreamUrl()`) is only the plain URL ICU's `StreamUrlParser` reads, never a path or name (one shared QR sets up many phones; each keeps its own unique path): `rtsp://user:pass@host:port`, `rtmp://host:port?user=..&pass=..`, `srt://host:port?streamid=publish::user:pass`. Credentials are `encodeURIComponent`-encoded; IPv6 hosts get brackets. Underscores in hostnames are refused (Java `URI.getHost()` returns null for them).
- **Endpoints** (`routes/setupDevice.routes.js`, no page permission, role checked in the handler): `GET /api/setup-my-device/video-stream` (active signed-in user, `no-store`, returns URL + QR; audited `SELF_SERVICE_VIDEO_STREAM_QR`), and `GET|PUT|DELETE /api/setup-my-device/video-stream/admin`. Scopes come from `editableScopesFor()`: global admins get `global` and every `agency:<suffix>`; agency admins only their `allowedAgencySuffixes`; anyone else 403. DELETE ("Use Global") removes an agency override and never applies to `global`.
- **Pages**: `app.get("/setup-my-device")` passes `videoStream { available }` only; the URL (with password) is fetched on click by `public/setup-video-stream.js`, never rendered into the HTML. There is no admin control on Setup My Device. The admin modal lives in `views/settings.ejs` **outside** `#settingsForm` (no nested forms; it saves through the admin API, not the settings POST) and is driven by `public/settings-video-stream.js`. Its overlay is `z-index: 1300` (settings modals are 1200) and a capture-phase Escape handler closes only it. The Android block shows a "Global On/Off · N Agencies" summary from `VIDEO_STREAM_QR`; the section sits after the Android hidden inputs, so client drag-reorder never moves rows below it.
- Agency rename/delete cascade through `videoStreamQr.cascadeAgencyRename/Delete` (next to the client-visibility cascades).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Username is invalid. Username requirements…" | token + badge shorter than 4 or bad charset | validators in `access.service.js` |
| Created user has no groups in TAK | username failed TAK rules, or template group names don't exist in Authentik | check template groups and `resolveSyncedAuthentikGroupPks` |
| Request approval hangs | outbox row for `create_user` stuck | [directory-sync.md](directory-sync.md) |
| Agency admin can't edit a user | user's agency inferred wrong | `resolveAgencySuffixFromUser`, enable shadow compare |
| Client card missing on Setup My Device for a user | Client is Selected Agencies and the user's home agency is not listed, the list is empty (behaves as Off), or the user has no agency | Settings → Supported TAK Clients: add the agency. Global admins see every Selected client, so an admin seeing it proves nothing for a user |
| Users page Enroll QR has no iTAK (or custom client) option for a user | iTAK / the custom client is Off or enrollQr none, or Selected without the user's home agency (the picker follows the target user's agency, not the admin's) | Settings → Supported TAK Clients: set iTAK to All or add the agency |
| Client hidden from everyone after picking Selected | Selected with no agencies checked behaves as Off | Check at least one agency |
| Video stream QR tile missing for a user while others see it | Their home agency has its own entry that is off or empty (an agency entry always wins over global), or the user has no agency and global is off | Settings → Supported TAK Clients → Video Streaming / ICU → Configure Streams → pick the agency → Use Global, or fill it in |
| ICU says the scanned QR has no host | Address saved with characters `java.net.URI` rejects | Addresses are validated as hostname/IP now; re-save the entry |
| Deleted user still in CloudTAK | no token or `CLOUDTAK_USER_SYNC` off | `cloudtakUserSync.service.js` logs |
| Setting County Abbreviation (or county name) on one State/Federal agency changed all of them | before #235 the set matched by (county, state) only, and State/Federal agencies with a blank county shared the key `""|FED` | `countyPeerIndexes`: State/Federal or blank county edits only that agency |
| Second `authentik-…-AgencyAdmin` group after the admin group was renamed in Authentik | before #230 lookup was by name only | groups stamped with `agency_id` are now found by id and renamed back; an unstamped one is stamped by the `[agency-id-backfill]` job or the next agency Save |
| Agencies page: "<Agency> (county abbrev not changed): …" | renaming that agency's admin group failed; its old abbreviation was kept so admins keep access | fix the error (Authentik reachability, group missing) and change the county abbreviation again; the other agencies in the county already moved |
| User's `agency_color` stale after an agency colour change | before #230 the colour route never touched users | colour route now updates users; existing drift is fixed by the backfill job (`[agency-id-backfill] updated N users`) |
| Template changed in Edit User: channels changed, but the Template column and Authentik `current_template` kept the old name, and the current-template migration banner flagged the user | the worker's `set_groups` handler sent only `groups` and dropped the attribute patch, so the next inbound snapshot reverted the local row | fixed in `handleOutboxRow` (`set_groups` sends `attributes`). For users changed before the fix, re-apply the template or run the migration |
| Backfill never logs `complete` | users of an agency keep pending outbox rows | check `[outbox]` warnings; it finishes once the outbox drains |

## Where the code lives

`services/users.service.js`, `groups.service.js`, `agencies.service.js`, `agencyAdminGroup.service.js`, `agencyColorPropagate.service.js`, `agencyIdentityBackfill.service.js`, `agencyCountyScope.service.js` (county edit scope), `countyNameRename.service.js`, `access.service.js`, `templates.service.js`, `regions.service.js`, `agencyTypes.service.js`, `userRequests.service.js` (+ `.store.js`), `autoCreate*.service.js`, `routes/users.routes.js`, `agencies.routes.js`, `groups.routes.js`, `templates.routes.js`, `regions.routes.js`, `userRequests.routes.js`, `passwordPolicy.service.js`, `preferencePackage.service.js` (ATAK pref/QR), `clientVisibility.service.js` (Supported TAK Clients per agency), `videoStreamQr.service.js` + `public/setup-video-stream.js` (user QR) + `public/settings-video-stream.js` (admin modal in Settings) (ICU video stream QR), tests `users.*`, `agency*` (`agencyIdentity.test.js` for the id/stamp/colour/backfill), `userRequests*`.

Note: the agency State dropdown has separate `USA` and `FED` stored values (#237); before that both options posted `FED`. Existing agencies keep their stored value. The state lists live in `routes/agencies.routes.js`, `views/agencies.ejs`, `services/stateCodeRename.service.js` and `services/userRequests.service.js`.
