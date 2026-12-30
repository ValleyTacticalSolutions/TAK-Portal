# Directory sync (Postgres mirror of Authentik, outbox writes)

Users and groups are owned by **Authentik**. The portal keeps a local Postgres mirror (`users`, `groups`, `group_members`) so pages are fast, and pushes changes to Authentik through a write queue (`authentik_outbox`). All of this runs in the **worker** (`services/directorySync.service.js`).

## Write path (portal → Authentik)

1. A service (`users.service.js`, `groups.service.js`, …) writes the local row **and** enqueues an outbox row **in the same transaction** (`authentikOutbox.enqueue(row, client)`; pass the transaction client). The UI sees the change immediately; `sync_status` / `pending_delete` mark rows not yet confirmed.
2. Worker `drainOutbox()` (every 200 ms) claims up to 20 rows (`claimBatch`) and calls `handleOutboxRow`.
3. Success → row deleted. Failure → `markAttempt` with backoff; after **20 attempts** `revertDeadLetter` undoes the local change (`create_user`/`create_group` → remove local row; `delete_*` → restore) and records a directory error shown by `/api/system/directory-sync-status`.
4. When a row that changes a user's TAK groups succeeds, `usernamesWithGroupChange()` names the affected users and `takGroupRefresh.queueRefresh()` queues a TAK Server refresh (see [tak-server-integration.md](tak-server-integration.md)). Covers `set_groups`, `add_members`, `remove_members`, `delete_group` (members are read before the delete) and `patch_group` with `payload.refreshMembers` (name or CN changed). A new kind that changes membership must be added there.

Outbox `kind` values: `create_user`, `set_password`, `patch_user`, `set_groups`, `delete_user`, `create_group`, `patch_group`, `delete_group`, `add_members`, `remove_members`. An unknown kind throws. **Adding a kind = add a branch in `handleOutboxRow` and a revert case if it creates/deletes.**

Rules:

- Handlers must be **idempotent**; a retry may follow a partial success. `create_user` saves `authentik_pk` to the local row immediately after the Authentik create so a retry does not POST again, and treats a 400 "already exists" as "adopt the existing user".
- Secrets in payloads (`password`, `token`, `key`, `secret`, `app_password`) are encrypted at rest (`v1:` prefix) by `encryptPayload`/`decryptPayload`. Never log a decrypted payload.
- `remove_members` ignores 400/404 from Authentik (already gone).
- `set_groups` sends `payload.patch.attributes` (from `setUserGroups`: `current_template`, `agency_color`) in the same Authentik PATCH as `groups`. Before this fix it sent only `groups`, so a template change never reached Authentik and the next inbound snapshot reverted the local template.
- Onboarding email is sent fire-and-forget (`void sendOnboardingEmail`) so SMTP never blocks outbox completion; the pending access-request UI waits on the outbox row (`waitForOutbox`).

## Read path (Authentik → portal)

`inboundSnapshot()` every `AUTHENTIK_INBOUND_SYNC_SECONDS` (30) and once at start:

1. Page through `/core/groups/` and `/core/users/` (`AUTHENTIK_USER_PAGE_SIZE`, default 500, `include_groups: true`).
2. Upsert each group, then delete local groups Authentik no longer has. **Skipped when the group list is empty** so a failed response cannot wipe the directory. Rows with pending outbox work or updated after the snapshot started are protected.
3. Upsert each user. Users/groups that have **pending outbox rows are skipped** (portal change wins until Authentik has it). Membership rewrite is skipped when `groups_hash` is unchanged.
4. User attributes are flattened into columns by `userAttributes.util.js` (`extractUserColumns`, `extractGroupColumns`, `membershipHash`). Add a new attribute column = new migration + both helpers + the INSERT/ON CONFLICT lists in `upsertAuthentikUser` + `directoryRepo` `insertLocalUser` / `updateLocalUser` / `applyUserColumnAttrs` + `USER_COLS` in `backup/import.js`. Latest: `agency_id` (migration 013, lower-cased).
5. Hidden prefixes (`portalHidden.util.js`) are re-stamped so they cannot resurface.

`pauseInboundSnapshot()` / `resumeInboundSnapshot()` (counter) stop **both** drain and snapshot; backup import uses them. Always pair them in `try/finally`.

## Caches in the web process

`users.service.js` keeps short-lived caches (`getAllUsers`, `getAllGroups`); call `invalidateUsersCache()` / `invalidateGroupsCache()` after a mutation that bypasses the normal path. Dashboard stats are written by the worker (`writeDashboardStats`) and read from `dashboard_stats`. Its user counts (total, by agency, by type) must use the same filters as the Users list: `hiddenUserClause` plus `userPathClause` (`AUTHENTIK_USER_PATH`). Missing the path filter made fresh installs count `akadmin`/`webadmin`/LDAP service accounts the Users page hides (#249).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Directory banner "Authentik could not apply create_user for X" | 20 failed attempts, local row was reverted | read `last_error` in the message; fix Authentik token/URL or the payload, recreate |
| Admin cleared a user's callsign/phone but the Users page still shows the old value until the next sync | `updateLocalUser` merges `patch.attributes` into the row, and `applyUserColumnAttrs` re-adds the `radio_callsign` column on read | fixed: pass `replaceAttributes: true` (attributes replaced, `radio_callsign` column set directly). Use it whenever a caller deletes an attribute key |
| Worker heartbeat stale / portal "unavailable" during a big template change; `pg_stat_activity` shows 8 worker connections `idle in transaction` (some on `UPDATE users SET username = COALESCE($18…`, the rest on `BEGIN`) | before #244 `updateLocalUser` and other client-taking `directoryRepo` writes read through the pool inside the transaction, so 8+ concurrent transactions exhausted the worker pool of 8 and deadlocked | fixed: reads use the transaction client; `TEMPLATE_SYNC_CONCURRENCY` default 4. On older versions set `TEMPLATE_SYNC_CONCURRENCY=3` and restart the worker |
| User created in portal but absent in Authentik | worker down or outbox backlog | check `worker_heartbeat`, `stack-down` page, `[outbox]` log lines |
| Edits "snap back" after a few seconds | outbox row failed/was skipped and inbound overwrote it | look for `[outbox] <kind> id=… attempt n` warnings |
| Deleted group reappears | Authentik still has it (delete never applied) | check `delete_group` outbox row |
| Inbound sync does nothing | `_backupPause` > 0 left set by a crashed backup | restart worker |

## Where the code lives

`services/directorySync.service.js` (drain, snapshot, revert), `authentikOutbox.service.js` (queue + encryption), `directoryRepo.service.js` (SQL for users/groups/members), `authentik.js` (axios client), `authentikTokens.service.js` (enrollment/app-password tokens), `userAttributes.util.js`, `portalHidden.util.js`, `hiddenPrefixMigration.service.js`, tests `tests/directoryOutbox.*.test.js`.
