# MOU / user agreement, Mutual Aid, Locator

Three feature areas that share the same storage pattern (`pgCache` JSON-ish stores in Postgres, files under `data/`) and email/audit plumbing.

## MOU and user agreement

Two related things in `services/mouService.js` (~3.9k lines), `mouStore.js`, `mouScheduler.js`, `mouHtmlSanitizer.js`, `routes/mou.routes.js` (~2.7k lines), views `mou_*.ejs`:

- **MOU streams**: per-agreement documents (HTML or PDF) with versions, per-agency acknowledgements/signatures, views, reminders, archived docs and external sign invites. Tables `mou_streams`, `mou_acks`, `mou_views`, `mou_reminders`, `mou_archived`, `mou_sign_invites`. Files: `data/mou/{versions,signed,signatures}`. `mouStore.js` is the only file/DB access layer.
- **User agreement**: one current agreement (`mou_user_agreement`, `getCurrentUserAgreement`) that every non-global-admin must accept. Enforced by the gate in `server.js` ([auth-and-permissions.md](auth-and-permissions.md)); acceptance cached per session (`userAgreementSession.service.js`). Bumping the agreement version forces re-acceptance.
- **Agency signing modes** (`normalizeAgencySigningMode`): an agency signs in-portal as an assigned admin, or via an **external sign invite**: a single-use token link under `/request-access/mou/<token>` (public, token is the credential, so it lives under the Caddy-bypassed prefix). Invites are revoked when the stream or assignment changes (`revokeActiveSignInvitesForAgency`, `revokeSignInvitesForStream`).
- **Sanitizing**: uploaded/authored HTML goes through `mouHtmlSanitizer.js`; size caps via `getHtmlLimitBytes`/`enforcePdfSize`. Hash of content stored (`computeSha256`) to bind a signature to a version.
- **Scheduler** (`mouScheduler.startScheduler`, worker): sweeps every `DEFAULT_SWEEP_HOURS` (6) and sends reminder/assignment emails (`shouldSendMouEmails`, recipients from agency-admin and global-admin group lookups).
- `isEnabled()` gates the whole feature; most functions call `requireEnabled()`.

Rule: signature/ack records are evidence. Never rewrite or delete them in a migration without keeping the archived copy.

## Mutual Aid

Temporary deployments that create a short-lived user + group so an outside team can join TAK (`services/mutualAid.service.js`, `mutualAid.store.js`, `mutualAid.status.js`, `routes/mutualAid.routes.js`, `views/mutual-aid.ejs`; table `mutual_aid`, cached in `pgCache.caches.mutualAid`).

- A deployment has a type (with "sub" types for linked additional users, `isSubMutualAidType`), a title that becomes the username base (`buildMutualAidUsername`, numbered via `allocateNumberedUsernames`) and group name (`buildGroupName`), a random password, optional logo (`data/mutual-aid-logos`, public static), and an **enrollment QR** (`getOrBuildEnrollmentQr`, cached, regenerated when the group/user changes) that deep-links the TAK enrollment URL (`enrollUrlForCreds`, host from `getTakHost()` / `getTakPortalPublicUrl()`) and can embed the hosted ATAK APK link.
- Groups can be newly created or linked to an existing group (`groupMode`, `groupWasCreated`). **Only groups the workflow created may be deleted with the deployment** (`listCreatedGroupItems`). "Use Existing Group / Channel" may pick another deployment's MA group (`assertCanUseExistingGroup`): an MA channel group needs a deployment on it the admin can manage (`userCanModifyMutualAidGroup`, owner agency or delegated); any other group needs agency group scope (`canUserModifyGroup`). The page lists MA groups from the scoped deployment list, since `/api/groups` hides them. A deployment that reuses an MA group is removed with that group's creator (cascade), and `remove()` unlinks the Data Sync of every cascaded deployment.
- Linked sub-deployments share a group master (`findGroupMasterItem`); `syncLinkedSubDeployments` propagates changes.
- **Expiration**: `initExpirationScheduler()` (worker) sets in-memory timers per item (`scheduleExpiration`, `handleExpirationFire`); timers are best-effort, so on start every item is rescheduled from persisted expiry. Expiry disables/removes the temporary users. A failed expiry delete is retried every 60s (`EXPIRE_RETRY_MS`) until it succeeds.
- **Activity status** (`mutualAid.status.js`) is derived from unrevoked TAK client certificates. A failed cert listing must be reported as unknown, **not** as "no certificates" (`snapshot.ok !== true`).
- Users are created through `users.service` with mutual-aid attributes (`mutual_aid`, `mutual_aid_type`, `mutual_aid_group` columns in `users`).
- **Data Sync link** (`mutualAidDataSync.service.js`): the create form and Edit modal pick None / Create New Data Sync / Use Existing Data Sync. Shown only with the `page.data_sync` permission while TAK is configured (`GET /api/mutual-aid/data-sync/options`, which also lists the missions the admin can read via `dataSyncAccess`). `preflight()` runs before the group/user exist: Create New saves the mission as `"MA - <Title>"` and a name that already exists is refused (409, nothing created); Use Existing needs `assertMissionReadable`. `link()` runs after the user exists: Create New puts the mission with the MA group as its only channel (`MISSION_SUBSCRIBER`, no password); Use Existing adds the MA group as a channel. The record keeps `dataSyncName`, `dataSyncCreated`, `dataSyncGroupName` (in the `extra` JSON column, no migration). A link failure keeps the deployment and returns `dataSyncWarning`.
- **Data Sync unlink** (`unlink()`, on delete, expiry and an Edit switch): only when the deployment owns its group (`deleteSharedGroup` in `remove()`, `canModifyGroup` in `update()`), the MA channel (matched by `dataSyncGroupName` or the current group name, so renames still match) is removed, and the mission is archived (TAK DELETE) when no channel is left. A reused existing group is shared, so its mission is left as is. A TAK error is logged and never blocks the delete or expiry (`dataSyncResult: "failed"`). One-time sub users never carry a link.

## Locator (missing-person share links)

`routes/locate.routes.js` (+ `locate-legacy.routes.js`), public handlers in `server.js` (`handlePublicLocatePing`, `handlePublicLocateClientConfig`, `handlePublicLocateStopSharing`), services `locators.service.js`, `locatorAccess`, `locatorForm`, `locatorCot`, `locatorReport`, `locateConfig`; tables `locators`, `locator_pings`.

- An admin creates a locator with a **slug**; the public page `/locate/:slug` (no login) collects consent/form data and posts location pings to `/api/public/locate/:slug/ping` (CORS via `publicLocateApiCors`). Public pages and these APIs are in the public-bypass list.
- Pings are stored (history capped at `HISTORY_CAP_PER_LOCATOR` = 5000) and published as CoT (`locatorCot`) on the portal TLS stream so the subject appears on TAK maps; optional mission drops.
- `locatorReport.service.js` builds an after-action PDF (pdfkit) with a tile map (OSM/satellite tile fetches via `guardedFetch`, max 12 tiles) and ping history.
- A CloudTAK bridge can reach `/api/locate/user-agreement*` without a portal session (exempt from the agreement gate).
- Sharing is revocable (`stop-sharing`). Treat locator data as sensitive: no logging of coordinates or subject names.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Users stuck on setup-my-device / 423 | unaccepted current user agreement | accept it; check `getCurrentUserAgreement` and `isEnabled` |
| External MOU link says not found | invite revoked/used or token under wrong prefix | `getSignInviteByToken`, `getActiveSignInviteForAgency` |
| Mutual-aid item shows no users active | cert listing failed (unknown) | `mutualAid.status.js` handling |
| Expired deployment still active after IdP/TAK outage | first delete failed (older builds dropped the timer) | `handleExpirationFire` retry |
| Secrets visible in Mutual Aid page source | view got full `settings` | `/mutual-aid` route passes whitelisted `pageSettings` only (`tests/mutualAid.settingsLeak.test.js`) |
| Mutual-aid expiry did not fire | worker restarted and item not rescheduled | `initExpirationScheduler` on start |
| Mutual-aid deployment vanished after another was edited/deleted | `store.save` replaces the whole table; a stale list saved after slow awaits | `update`/`remove`/`promoteActiveStandbys` reload via `saveChangedItems`/`store.load()` right before saving (#266) |
| Save Image button a sliver in the Mutual Aid QR modal | site-wide accent rule `body .btn.success` (flex-grow 0) beat the row's `flex: 1 1 0` | `#qrOverlay ... #qrSaveBtn` override in `public/styles.css` |
| Mutual aid deleted but its Data Sync is still active | the deployment reused an existing group, another channel is still on the mission, or TAK failed (`[MUTUAL AID] data sync cleanup failed`) | by design for the first two; archive it on the Data Sync page for the last |
| Create with Data Sync "Create New Data Sync" says the name already exists | a mission (active) named `MA - <Title>` exists | change the title or pick Use Existing Data Sync |
| Locator page asks for login | route not in public bypass | `isPublicPortalBypass` |

## Where the code lives

MOU: `mouService.js`, `mouStore.js`, `mouScheduler.js`, `mouHtmlSanitizer.js`, `userAgreementSession.service.js`, `routes/mou.routes.js`. Mutual aid: `mutualAid.*`, `mutualAidDataSync.service.js`, `routes/mutualAid.routes.js`. Locator: `locator*.js`, `locators.service.js`, `routes/locate*.routes.js`, `views/locate*.ejs`.
