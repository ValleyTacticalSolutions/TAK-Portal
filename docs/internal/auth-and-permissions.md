# Auth, roles and permissions

## Identity

The portal does not log users in. It sits behind Caddy + Authentik `forward_auth` and trusts these headers (`services/portalAuth.middleware.js`):

- `X-Authentik-Username` (required), `X-Authentik-Uid` (or `-User-Id`, `-Userid`, `-User-Pk`), `X-Authentik-Groups` (split on `;`, `,` or `|`, lower-cased for matching).

**Group names with a separator.** The header is one joined string, so a group named `x|authentik Admins` would split into `authentik Admins`. New names with `;`, `|` or `,` are refused (`groups.service.js`), but older ones can exist. `authGroupsHeader.service.js` (`resolveRequestGroups()`) checks, cached for 60 s, whether any directory group name has one (`directoryRepo.hasGroupNamesWithSeparators()`). If none does, the header split is used as before. If one does, the user's exact group names come from the local directory (`users.service getLocalUserForAuth()`, cached for 30 s per user). A user missing from the directory then gets **no groups** (so no admin rights) and a one-time `[portal-auth] … groups header is not trusted` warning. If the check itself fails before it has ever answered, the header is treated as unsafe.

Missing username → 401, except public paths. `PORTAL_AUTH_ENABLED=false` (default in code) turns auth **off**: every visitor becomes user `bootstrap` with global-admin rights and all permissions. Remember this when a test or local run "works" with no headers.

`/logout` always passes through so blocked users can sign out.

## Roles (derived from Authentik group names, not stored)

| Role | How it is computed |
|---|---|
| `global_admin` | user is in any group listed in `PORTAL_AUTH_REQUIRED_GROUP` (comma list) |
| `agency_admin` | `accessSvc.getAllowedAgencySuffixesForGroups(groups)` returns ≥1 suffix. Expected group per agency: `authentik-<AGENCY_ABBREV>-AgencyAdmin`; legacy `adminGroups` / `allowedAdminGroupIds` on the agency still honored |
| `standard` | everything else |
| bridge member | in `PORTAL_BRIDGE_MEMBER_GROUPS` (CloudTAK bridge injecting groups). Gets `PORTAL_BRIDGE_MEMBER_PERMISSIONS` (default `page.locate`), no admin rights |

`services/authzRoles.service.js` mirrors the same logic for code that has group *names* but no request (keep the two in sync). `portalAuthEnrich.middleware.js` runs after auth for non-global admins and refreshes agency-admin scope from Authentik (`accessSvc.enrichAuthUserFromAuthentik`) so multi-agency admins see all their agencies without re-login. It is best-effort: failure falls back to header scope.

`req.authentikUser` fields used everywhere: `username`, `uid`, `groups`, `isGlobalAdmin`, `isAgencyAdmin`, `allowedAgencySuffixes`, `isBridgeMember`.

### Assigning Agency / Multi-Agency Admin (UI)

Roles are written as Authentik group memberships (`accessSvc.syncPortalRoleGroups()`). Endpoints: `POST /api/access-control/user-role/:id` (global admins) and `POST /api/users/:id/portal-role` (agency admins) set the role **with** `managedAgencySuffixes`. `PUT /api/access-control/managed-agencies/:id` only changes the scope of a user who is **already** an agency admin (400 "Managed agencies can only be updated for agency admins" otherwise). The server always adds the user's home agency to the list.

- Users → Edit User (`views/users.ejs`): ticking agencies never saves. **Apply Changes** (`applyPermissionsSelection()`) sends the role and agencies in one request, for new and existing agency admins alike. Don't add per-click saving back: it raced fast clicks (a save's answer reset the picker and un-ticked boxes) and was refused for users who were not agency admins yet. The whole modal saves only on Apply: see users-agencies-groups.md, "Edit User modal".
- Agency Admin means the home agency only: Apply sends `[home]`. The picker's set holds the *additional* agencies (home stripped), so never send its first entry as the single agency. For the same reason, count the home agency in too when choosing what the dropdown shows (`permissionsUiFromManagedCount()`: more than one agency in total is Multi-Agency Admin).
- Access Control page (`views/access-control.ejs`) has no Apply button, so `saveManagedAgenciesAuto()` saves after each pause in ticking (promoting through `user-role` when the user is not an agency admin yet). A tick during a save sets `acManagedSavePending` and is saved next; the answer only resets the picker when nothing was ticked meanwhile.

## Permissions

`services/permissions.registry.js` defines permission ids (`page.dashboard`, `page.users`, `page.groups`, `page.templates`, `page.agencies`, `page.data_package`, `page.data_sync`, `page.email`, `page.integrations`, `page.mou`, `page.settings`, `page.channel_patch`, `page.locate`, `page.mutual_aid`, `page.audit_log`, `page.plugin_manager`, `page.cloudtak_marketplace`, `page.access_control`, …), per-role default sets, and `getRequiredPermissionsForRequest(path, method)`.

Effective set (`permissions.service.js getEffectivePermissionSet`):

1. auth disabled → all ids
2. role default set
3. + bridge-member ids
4. + per-user `allow` overrides
5. − per-user `deny` overrides (deny wins; saving removes any id present in both from allow)

Overrides live in Postgres `permission_overrides`, read via `pgCache.caches.permissionOverrides` keyed by lower-cased username. Edit them only through `saveOverridesForUser`. `PUT /api/access-control/overrides/:username` refuses your own username (403 "You cannot change your own permissions."), and for a non-global admin only accepts a directory user in their agencies (`isUserInAllowedAgencies`; 404 if not found). `page.access_control` can itself be granted by override, so the page permission alone must never allow self-grants.

Route use: `requirePermission("page.x")` in `server.js` returns 403 JSON for `/api/*` and renders `access-denied` otherwise. In views use `perm('page.x')` (set in `res.locals`).

Setup My Device client cards are also agency-scoped (Off / Selected Agencies / All Agencies), with the signed-in download/enroll endpoints enforcing it: see users-agencies-groups.md, "Supported TAK Clients per agency".

The ICU video stream admin API (`/api/setup-my-device/video-stream/admin`) sits under the no-permission Setup My Device prefix, so it checks the role itself: global admins only (`requireStreamAdmin()`, `videoStreamQr.editableScopesFor()`). Its UI is in Settings (page.settings), but the API does not rely on that: see users-agencies-groups.md, "Video Stream QR for ICU".

**Agency scoping is separate from permissions.** Having `page.users` does not mean access to every agency's users: agency admins are limited by `allowedAgencySuffixes` inside route/service code (`accessSvc`). When adding an endpoint that reads or mutates users, groups or agencies, enforce both the page permission and the agency scope.

### Acting on another user (scoped admins)

`services/userManageScope.service.js` holds the rules. Global Admins skip them all.

- **Which users.** Every `/api/users/:userId` mutation (reset-password, resend-onboarding, email, name, role, radio-callsign, phone, active, delete, all four group routes) starts with `requireManageableUser()` → `checkCanManageUser()`. The device-link routes (`/enroll-qr`, `/preference-qr`, `/email-links`, `/data-package`) take `userId` in the body and call `checkCanManageUser()` directly: they mint or send an enrollment token, so they follow the same rule. The target must be in the caller's agencies (`isUserInAllowedAgencies`), must not be a Global Admin, and must not be an admin of any agency outside the caller's (so an Agency Admin can't take over a Multi-Agency Admin's account and inherit their other agencies). No signed-in user → 401. `portal-role` keeps its own checks: it already keeps out-of-scope managed agencies (`mergeAssignableManagedAgencySuffixes`).
- **Which groups.** `checkGroupChange()` compares the user's groups before and after and checks only the groups that change. So the Edit User full-list save works: it keeps groups the admin can't see (`buildManualGroupIdsForSave()`). A changed group must pass `canUserModifyGroup` and must not be an admin-role group (`isAdminRoleGroupName()`: the name makes `computePortalRolesFromGroupNames` return Global or Agency Admin). Roles change only through `portal-role` / Access Control. With `preserveMutualAidGroups`, leaving out mutual-aid groups is not a removal because the service puts them back.
- **Same rules elsewhere:** `POST /api/users` manual groups (`checkAssignableGroupIds`); group-side `mass-assign`, `mass-unassign` (and `/start`) and `DELETE /api/groups/:id` (`checkCanChangeGroupMembers`); template create/edit/bulk-add refuse admin-role group names a scoped admin adds (`checkTemplateGroupNames`), because saving a template rewrites the groups of every user on it. Scoped admins can't create, edit or delete agency-less templates (`canEditTemplateAgency()`).
- **Access-request review links** (tokenized, public): manual groups must be among the groups the link's meta offers (`loadGroupsForReviewAccess`) and never admin-role groups; `createUser` gets `allowedAgencySuffixesForAssign` from the link scope, so an Agency Admin created there can't manage agencies outside it.

When adding a route that changes a user or a membership, call these helpers. Don't write a fresh agency check.

## Public / unauthenticated surface

Two lists must agree: `PUBLIC_PATHS` + `isPublicPortalBypass()` in `server.js` and the path checks in `portalAuth.middleware.js`. They cover request-access, tokenized access-request review and MOU external signing (`/request-access/...` so Caddy's public bypass matches), locator share pages (`/locate/:slug`, `/api/public/locate/*`), `/public/atak.apk`, `/api/system/health`, `/api/qr/download`, plugin/ATAK/Beacon downloads.

## User agreement (MOU) gate

After auth, non-global-admins who have not accepted the current user agreement are blocked (423 for API, redirect to `/dashboard` or `/setup-my-device`) except exempt paths. Acceptance is per session (`userAgreementSession.service.js`). Details in [mou-mutual-aid-locate.md](mou-mutual-aid-locate.md).

## Hidden / locked accounts

`USERS_ACTIONS_HIDDEN_PREFIXES` / `GROUPS_ACTIONS_HIDDEN_PREFIXES` (settings): usernames/groups with those prefixes get no action buttons in the UI **and** mutating API calls are rejected (`users.service.js`, `groups.service.js`). `portalHidden.util.js` and the worker's hidden-prefix migration mark them in directory attributes. `activeUserGate.service.js` blocks inactive users.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| 401 "Authentication required…" | no `X-Authentik-Username` (proxy not forwarding) | check Caddy forward_auth header copy list |
| Everyone is admin | `PORTAL_AUTH_ENABLED` false | set it true |
| Admin sees "access denied" on one page | per-user deny override or role default lacks the id | Access Control page / `describeEffectiveForUser` |
| Agency admin sees too few agencies | admin group name not `authentik-<ABBREV>-AgencyAdmin` or enrich failed | check group names; enrich errors are swallowed |
| Admin suddenly treated as standard user; log shows `[portal-auth] <user>: a group name contains …` | Some group name has a semicolon, pipe or comma, so groups come from the directory, and this user isn't in it | Rename the group(s) with those characters; or make sure the directory sync has the user |
| Edit User: "Managed agencies can only be updated for agency admins." when picking Multi-Agency Admin, or fast clicks un-tick an agency | (Old) ticking agencies auto-saved before Apply Changes, and each save's answer reset the picker | Fixed: Edit User saves on Apply only; Access Control keeps ticks made during a save |
| User set to Agency Admin ends up (or shows) as Multi-Agency Admin | (Old) Apply sent an agency left ticked in the picker, and the server added the home agency back; the dropdown after Apply also counted agencies without the home | Fixed: Agency Admin sends the home agency only; the dropdown counts the home agency. If a single-agency admin still shows as Multi, two agencies probably share a group prefix (legacy `authentik-<ABBR>-AgencyAdmin` group matches both) |
| Access Control: 403 "You cannot change your own permissions." / "You do not have access to that user." saving overrides | Actor is the target, or a non-global admin targeting a user outside their agencies | Expected (ops #249). Another admin, or a Global Admin, makes the change |
| Agency admin gets 403 "This admin manages agencies outside yours…" editing a colleague | Target is a Multi-Agency Admin with an agency the caller doesn't manage (`checkCanManageUser`) | Expected. A Global Admin, or an admin who manages all of the target's agencies, makes the change |
| 403 "Only a Global Admin can add or remove admin groups…" on a group save | A scoped admin's save changed an admin-role group (before, any agency admin could add themselves to the Global Admin group this way) | Change roles with Permissions (`portal-role`). If a normal save trips it, the UI dropped a hidden admin group from the list it sent |
| New public page demands login | not in both public lists | add to `isPublicPortalBypass` and `portalAuth` |

## Where the code lives

`services/portalAuth.middleware.js`, `authGroupsHeader.service.js`, `portalAuthEnrich.middleware.js`, `authzRoles.service.js`, `access.service.js`, `permissions.service.js`, `permissions.registry.js`, `activeUserGate.service.js`, `routes/accessControl.routes.js`, `views/access-control.ejs`, `userManageScope.service.js` (who may change which user / group membership).
