# Live map, geofences, channel patch, locators' CoT

The map is the most performance-sensitive area. Pipeline: **TAK Server CoT → `cotStream` (server memory) → `mapMeta` enrichment → `mapRender` GeoJSON/diffs → SSE → browser Web Worker store → MapLibre**.

## Server side

- `services/cotStream.service.js` keeps one TLS connection to TAK Server as the portal's webadmin identity (reconnect backoff 2–30 s). It parses CoT into `markers` (a `Map` by UID), sweeps stale markers every 5 s (`cotStale.util.js`), batches SSE output (`SSE_BATCH_MS` 400) to `subscribers`, and keeps a **bounded** raw-CoT cache (`MAP_COT_RAW_CACHE_MAX`, 500) served lazily by `GET /api/map/cot-raw`. Do not store raw XML on the hot marker object. Other services hook in through `cotProcessedListeners` (geofence, channel patch).
- `mapMeta.service.js` resolves which **channels/groups** a marker belongs to: portal group catalog + TAK subscription index (by callsign/username/uid, refreshed every 30 s from `takMetrics.getSubscriptionsAll`), connection-UID → publish groups (flow tags), data-feed filter groups, federation token groups. Unresolvable markers go to the internal `__unassigned__` channel (hidden from the channel list).
- `mapRender.service.js` builds GeoJSON and applies **visibility filtering per viewer** (agency scope via `dataSyncAccess`/group rules; `GEOJSON_CACHE_MS` optional cache). Viewport endpoint: `POST /api/map/geojson/viewport`.
- Icons: `mapIcon.service.js` + `mapIcon.resolve.js` resolve CoT type/usericon to bundled CloudTAK iconsets (`assets/map-icons/`, attribution in `ATTRIBUTION.md`) plus custom iconsets (`customIconsets.service.js`, `data/map-icon-supplement`). `mapIconRender` rasterizes (jimp via `jimpCompat.js`); military symbols via `mapMilSym.*`. Audit with `npm run audit:icons`; vendor with `npm run vendor:icons`.
- Mission attachments in the Contents list are links that open `/api/map/missions/:name/attachment/:hash` in a new tab (`missionAttachment.service.js`): only hashes the mission lists are served; pdf/images/text/audio/video open inline, everything else (html, svg, unknown) downloads; nosniff + sandbox CSP on all but PDF.
- Missions/packages overlays: `missionGeo`, `missionKml`, `missionRaster`, `missionContents.util`, `missionCotConvert.mjs`, `packageGeo.service.js`; routes `/api/map/missions*` and `/api/map/packages*`. Only images with location data (entry corners/bounds or GeoTIFF georef) become map overlays; `resolveRasterPlacement` never falls back to the mission bbox. Non-placed images come back as `meta.attachments` and the mission Contents menu lists them without a map toggle (#203).
- Geocode search: `geocode.service.js` and self-hosted `openaddresses.service.js` (SQLite FTS5 via `node:sqlite`; needs an OpenAddresses token; the zip is deleted after import).
- Route guards: `requireMapAccess`, `requireLiveMapEnabled` (`LIVE_MAP_ENABLED`, default true); geofence admin endpoints are global-admin only.

`GET /api/map/stream` is the SSE endpoint; `/state`, `/markers`, `/geojson` are the polling/resync endpoints.

## Client side

- Edit `client/map/legacy/*.js` (`map.js` is the app; `map-missions.js`, `map-packages.js`, `map-geofences.js` overlays) and `client/map/*.ts` (`main.ts` entry, `featureBuild.ts`, `labelDeclutter.ts`, `styleGate.ts`, `uidHash.ts`, `engine/` (`CotStoreClient`, `applyDiff`, `layers`), `worker/cotStore.worker.ts`).
- `scripts/generate-map-app.mjs` transforms legacy → `client/map/ported/` (strips IIFEs, wires the hot path to `CotStoreClient`); `build-map.mjs` bundles to `public/dist/`. **Never edit `ported/` or `dist/`.** `scripts/ensure-map-built.mjs` runs before `npm start`.
- The worker owns the marker store and computes `GeoJsonDiff`s; the main thread only applies diffs. Keep per-marker work out of the main thread.
- Basemaps: `config/mapBasemaps.js`. Page assets/versioning: `mapPageAssets.service.js` (cache-busting).

## Geofences (`geofence.engine.js`, `.store.js`, `.geometry.js`)

Evaluator polls every 2.5 s using cotStream positions + subscription cache (8 s). Per fence: enter/exit → TAK group control (channel add/remove) and **enter-only** Data Sync invites. `OFFLINE_GRACE_MS` (45 s) keeps "inside" state across brief CoT/subscription drops so one-time enter actions don't refire. Actions are serialized per client UID (`clientQueues`). Fences/membership are in `geofences` / `geofence_memberships`; membership writes are debounced (~500 ms) dirty-key upserts. Runs in **web** (needs the live stream), not the worker.

## Channel patch (`channelPatch.engine.js`, `.store.js`, `channelPatchAccess`, `channelPatchDataSync`)

Rebroadcasts CoT across selected channels (bidirectional mesh, or unidirectional sources → destinations; `resolveFlowEnds`). Patched CoT is written on the webadmin stream. Design constraint: **one stable clone per source UID** (`…callsign.takportal.<srcUid>`) whose event lists every destination group; never reuse the EUD's UID and never mint a UID per destination (TAK/ATAK would show duplicates or treat webadmin as a second client instance). Endpoint/flow-tags are stripped from the copy; own echoes (`__takportal_patch`, `__takportal_bridge` tags) are ignored. Max 32 destinations per event; runtime state flushed every 5 s. Patch rows: `channel_patches`.

**Duplicates for people in both channels:** destinations the sender already publishes to are skipped (`dropSenderOwnDestinations`), since the original already reaches them. A viewer in both the source and destination channel still gets the original plus the clone (different UIDs = two contacts). `CHANNEL_PATCH_DELIVERY` defaults to `clients` (set `group` for the old always-group addressing). It picks the addressing per (sender channels → destination channels) pair via `deliveryPlan`, cached until the next subscription refresh (not per CoT): if no live client is in both sides, plain group addressing is used; if some are, the clone is addressed by callsign (`marti dest callsign`) only to destination-only clients, and nothing is sent when there are none (clients from `mapMeta.listSubscriptionClients`). If the callsign list would exceed `CHANNEL_PATCH_MAX_CALLSIGNS` (default 200) it falls back to group addressing, accepting the duplicate, so message size stays bounded on big servers.

**Hot-path cost:** `getRouteTable()` precomputes sourceKey → destinations for every enabled patch and is rebuilt only when `channelPatch.store.routingEpoch()` changes (bumped by `save()` and `invalidateCache()`, not by runtime-only `touchRuntime`). The per-CoT path is a Map lookup (about 1000× cheaper than scanning 100 patches). Do not call `store.listEnabled()` per CoT. Confirmed on production TAK Server 5.8 (viewer in Main + Narcotics sees one contact); never reuse the real UID (webadmin would look like a second instance of that client).

## Locator CoT (`locatorCot.service.js`)

Publishes live locator positions as EUD-style SA on the same TLS stream, optionally dropping into missions. See [mou-mutual-aid-locate.md](mou-mutual-aid-locate.md).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Map empty, no errors | `LIVE_MAP_ENABLED` false, TAK bypassed/unconfigured, or TLS stream down | check `[cotStream]` logs, `/api/map/state` |
| Markers in wrong/Unassigned channel | subscription index stale or flow tag unresolved | `mapMeta` refresh (30 s); check federation groups |
| Duplicate contacts after channel patch | UID reuse regression | keep one clone per source UID |
| Same person twice, viewer in source + destination channel | clone UID differs from the original | make sure `CHANNEL_PATCH_DELIVERY` isn't `group`; allow up to ~30 s (client list refresh); channels with more than `CHANNEL_PATCH_MAX_CALLSIGNS` destination-only clients fall back to group addressing |
| Geofence fires repeatedly | membership grace too short / store flush lost | `OFFLINE_GRACE_MS`, `geofence.store` |
| Map JS change has no effect | forgot `npm run build:map` or edited `ported/` | rebuild; edit `legacy/` |
| Memory growth | raw CoT cache unbounded or per-marker raw XML | `MAP_COT_RAW_CACHE_MAX` |

## Where the code lives

`services/cotStream.service.js`, `mapMeta`, `mapRender`, `mapIcon*`, `mapMilSym.*`, `geofence.*`, `channelPatch.*`, `routes/map.routes.js`, `routes/channel-patch.routes.js`, `client/map/**`, `scripts/generate-map-app.mjs`, `scripts/build-map.mjs`, tests `map*.test.js`, `cotStream*.test.js`, `geofence*.test.js`, `channelPatch.*.test.js`, `mapPerfSoak.test.js`.
