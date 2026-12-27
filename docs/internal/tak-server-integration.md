# TAK Server integration

How the portal talks to TAK Server. Nearly everything here is optional/degradable: if `TAK_URL` is unset or bypassed (`isTakConfigured()` / `isTakBypassed()`), callers must skip, not throw.

## Channels to TAK Server

| Channel | Used for | Code |
|---|---|---|
| Marti REST over **mTLS** (client p12 or cert+key, optional CA) | cert list/revoke, missions (Data Sync), data packages, metrics, active-force group control, version/isAdmin | `tak.service.js` (`buildTakAxios`, `getDefaultMartiAxios`, `getTakTlsAuth`) |
| Streaming CoT over **TLS** (webadmin identity) | live map feed, channel patch rebroadcast, locator CoT, geofence | `cotStream.service.js` ([live-map.md](live-map.md)) |
| Cert enrollment port (default 8446, HTTP basic as the integration user) | signing integration client certs on TAK 5.6+ | `takMartiCerts.service.js` (TLS verified against `TAK_CA_PATH`; if the chain isn't TAK-CA signed, e.g. Let's Encrypt on 8446, it retries once with the system trust store + host name check and logs it) |
| **SSH** to the TAK host | `makeCert.sh`, reading/writing files, `takserver-api.log`, restarts, Docker mode | `takSsh.service.js`, `takMaintenance.service.js` |
| Authentik API | users/groups (not TAK) | [directory-sync.md](directory-sync.md) |

### Settings (settings.json first, then env)

`TAK_URL`, `TAK_API_P12_PATH` + `TAK_API_P12_PASSPHRASE` (or `TAK_API_CERT_PATH` + `TAK_API_KEY_PATH`), `TAK_CA_PATH`, `TAK_DEBUG`, `TAK_USE_MARTI_CERT_APIS` (default true), `TAK_CERT_ENROLL_PORT`, `TAK_API_CERT_SIGN_WAIT_MS`, SSH: `TAK_SSH_HOST/PORT/USER/PRIVILEGE_CMD/SUDO_PASSWORD/PRIVATE_KEY_PATH/PASSPHRASE`, `TAK_SERVER_MODE` (`standard` | `docker`), `TAK_DOCKER_CONTAINER` (default `takserver`). Uploaded certs are saved as `data/certs/tak-client.p12` and `tak-ca.pem` (server.js multer config).

## Rules

- **Marti-first, SSH fallback.** Cert signing/revoke/truststore use the Marti API on TAK ≥ 5.6 (`MIN_API_MAJOR/MINOR`; version cached 5 min). Older servers, `TAK_USE_MARTI_CERT_APIS=false`, or any API failure fall back to SSH. Keep both paths working when changing either.
- **Docker vs standard mode** (`takServerMode.service.js`): in docker mode file/service operations go through `docker exec`/`docker restart` on the SSH host instead of `/opt/tak`.
- **Shell safety.** Anything interpolated into an SSH command goes through `shellQuote.js` (`escapeForSingleQuotes`, `assertShellToken`). Never build a command from user text without it.
- **Sudo.** TAK host uses `TAK_SSH_SUDO_PASSWORD`; the separate CloudTAK host has its own `CLOUDTAK_SSH_SUDO_PASSWORD` (see the marketplace doc). Do not cross them.
- **Group names.** TAK/LDAP uses the CN without a prefix; Authentik stores `tak_<CN>`. Compare via canonical keys (`dataSyncAccess.canonicalGroupKey`, `groupsSvc.stripTakPrefix`).
- **Mission/Data Sync access** (`dataSyncAccess.service.js`): a mission is visible when it has ≥1 channel and **every** channel is in the caller's scope; agency admins are limited to agency groups. Mission create/write is gated (`dataSync.missionWrite`, `dataSync.missionCreateGate` tests).
- **Sync proxies** (`/sync/search`, `/sync/content`, `/sync/upload` in `dataSync.routes.js`): the portal calls TAK with its own identity, so non-global users are checked in `dataSyncAccess.service.js`: search rows are filtered by group (`filterSyncSearchPayloadForUser`, unknown shapes return nothing), content needs a hash from their file-sync packages or from a readable mission passed as `?mission=` (`assertSyncContentAllowed`), upload needs a `groups` field with only allowed groups (`assertSyncUploadAllowed`). Test: `dataSync.syncProxyAccess`.
- **New mission names get the agency short name** (#277, `buildMissionCreateName()` in `dataSyncAccess.service.js`): on `PUT /api/data-sync/missions/:name?auditIntent=create` the server saves `"<groupPrefix> <name>"` when the chosen channels' agency groups (matched by `findAgencyForGroupName`) all belong to one agency; mutual aid / non-agency channels are ignored (a mission on only those, e.g. a delegated MA channel, gets no prefix; the creating admin's own agency is never used), and two or more agencies means no prefix. A typed name that already starts with the prefix (followed by space, `-`, `_`) is kept. The 409 `MISSION_EXISTS` check runs on the final name, which comes back in the `X-Portal-Mission-Name` header (URI-encoded); the page uses it for the password call. `POST /api/data-sync/mission-name-preview` `{name, groups}` → `{name, prefix}` drives the form's "Saved As" line. Restore and edits never rename.
- **Cert revoke** (`tak.service`): revoke every cert whose `creatorDn` equals the username, using the all-certs endpoint, then verify (`verifyRevoked`). A cert catalog cache feeds user-status counts (`loadCachedCertCatalog`).
- **Live group control** (`takGroupControl.service.js`): Marti `activeForce` changes a connected client's groups; only for `ATAK-CIV`, `ITAK`, `TAKAWARE-CIV` clients; preference pushes for ATAK/TAKAware/trackers. Used by geofence and channel control.

## Packages

- `enrollmentPackage.service.js`: WinTAK/ATAK auto-enrollment package (`config.pref` + truststore p12 + MANIFEST). `preferencePackage.service.js`: pref packages and the QR payload. `qr.service.js` renders QR codes. `takMissionPackage.service.js` / `dataPackages.service.js`: mission and data package upload/list/delete via Marti `/Marti/api/files/metadata`. Metadata edits (`updateDataPackageMetadata()`, also used by the group-rename repair job): TAK's `PUT /Marti/api/sync/metadata/{hash}/{field}` only accepts `tool` and `MIMEType` (raw `text/plain` via `putMetadataString()`, never JSON-quoted) plus the `keywords` (JSON array) and `expiration` (query param, sent through `putMetadataString()` so one validated call site covers every metadata PUT) variants. Every other field, including `groups`, `name` and `filename`, gets HTTP 400 on every TAK build. So a groups or title change goes through `replaceDataPackageEntry()`: download the bytes, `DELETE /Marti/api/files/{hash}` (removes every row sharing the content), re-upload the edited row on missionupload with the new `filename` and `Groups`, then re-upload hash twins unchanged and re-apply tool/expiration. It does nothing when name and groups already match, and puts the original row back if the edited upload fails. Callers pass `priorName` (the clicked row's name) so the right twin is edited. missionupload answers 403 for a second row with the same name and content, which is why the delete comes first.
- **Package access.** Every package call uses the portal's admin cert, so the portal does the scoping from each record's `groups`: `dataSyncAccess.listDataPackagesForUser()` for lists, `assertDataPackageAllowed()` before any per-hash read or change (Data Packages page). Live Map scopes packages tighter, by the viewer's own channels (see `live-map.md`). The assert only passes when one of the user's own rows has that exact hash. Never feed it straight to `pickPackageRecord()`: that falls back to a name match or the first row when the hash is missing.
- `atakApk.service.js`, `customTakClients.service.js`, `takBeaconDownload.service.js`, `plugins.service.js` (TAK.gov device-flow link over HTTP/2, plugin storage `data/plugins`): hosted client downloads. Downloads are in the public/unauth allow-list.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Cert list timeouts on a restarting server | cert catalog is heavy | `takMaintenance` waits on `GET /api/version` first; tune `getCertListTimeoutMs` |
| "no client TLS credentials provided" | `TAK_URL` set without p12 or cert+key | set credentials in Settings |
| Integration user has no cert | signing needs LDAP to see the new user | raise `TAK_API_CERT_SIGN_WAIT_MS`, or check SSH fallback config |
| Missions list empty for an agency admin | a mission has a channel outside the admin's agency | by design (`dataSyncAccess`) |
| User could download, edit or delete a package outside their groups | (Old) `assertDataPackageAllowed` used `pickPackageRecord`, which returns another row when the hash doesn't match | Fixed: the hash must match one of the user's allowed rows (`tests/mapScopeLeaks.test.js`) |
| Data package edit of groups/title shows "Save failed"; TAK `takserver-api.log` has `Exception in setMetadata`, ESAPI log shows `input="Group A"` with quotes | (Old) metadata PUTs (`/Marti/api/sync/metadata/{hash}/groups`, `name`, `filename`, `tool`) sent a JSON-quoted body; TAK 5.8 validates the raw body and rejects `"` (HTTP 500) | Fixed (#285): `putMetadataString()` sends the raw string as `text/plain`, retrying the JSON-string form only on a non-auth HTTP error (`tests/dataPackages.uploadGroups.test.js`) |
| Data package edit of groups/title: browser `PUT /api/data-packages/packages/<hash>/metadata` 400 | (Old) the portal PUT `groups`/`name` to `/Marti/api/sync/metadata/{hash}/{field}`; TAK's MetadataApi only allows `tool`/`MIMEType` there and returns 400 for anything else | Fixed (#285): groups/title changes replace the row via `replaceDataPackageEntry()` (`tests/dataPackages.editReplace.test.js`) |
| A data package disappears from the list after its tool is set to `private` | TAK's `/Marti/api/files/metadata` lists only `public` rows | by design; it's still in TAK (Data Sync / File Manager) |
| Connected clients/metrics stay broken after CA or cert change | `takMetrics.service.js` caches its client by key (URL, P12/cert/key/CA path+mtime, passphrases, compared in memory, not hashed (CodeQL flags password hashing)); `getMetricsAxios()` rebuilds on change and the sampler fetches it each tick | none needed; older builds needed a restart |
| Non-admin sees fewer packages on Live Map than on Data Packages | the map lists only packages whose `groups` include one of the user's own channels; Data Packages uses agency scope; rows with no `groups` are Global Admin only | by design; assign the package a channel the user is in |

## Where the code lives

`services/tak.service.js`, `takMartiCerts.service.js`, `takSsh.service.js`, `takServerMode.service.js`, `takMaintenance.service.js`, `takMetrics.service.js`, `takDashboardCache.service.js`, `takGroupControl.service.js`, `takHttpSession.js`, `dataSync.service.js`, `dataSyncAccess.service.js`, `dataPackages.service.js`, `cloudtakApi.service.js`, `cloudtakUserSync.service.js`, `routes/dataSync.routes.js`, `routes/takMetrics.routes.js`, `routes/settingsTakMaintenance.routes.js`, `routes/ssh.routes.js`.
