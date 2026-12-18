const router = require("express").Router();
const path = require("path");
const cotStream = require("../services/cotStream.service");
const mapMeta = require("../services/mapMeta.service");
const mapIcon = require("../services/mapIcon.service");
const mapRender = require("../services/mapRender.service");
const mapIconRender = require("../services/mapIconRender.service");
const geocode = require("../services/geocode.service");
const dataSyncSvc = require("../services/dataSync.service");
const dataSyncAccess = require("../services/dataSyncAccess.service");
const missionGeo = require("../services/missionGeo.service");
const missionRaster = require("../services/missionRaster.service");
const missionAttachment = require("../services/missionAttachment.service");
const packageGeo = require("../services/packageGeo.service");
const dataPackagesSvc = require("../services/dataPackages.service");
const packageKind = require("../services/packageKind.service");
const geofenceStore = require("../services/geofence.store");
const geofenceEngine = require("../services/geofence.engine");
const { fenceToGeoJsonFeature } = require("../services/geofence.geometry");

mapIcon.ensureIconsets().then(() => {
  cotStream.refreshAllMarkerIcons();
}).catch((err) => {
  console.warn("[map] iconset init failed:", err?.message || err);
});

geocode
  .geocodeSearch("600 Market St, Chattanooga, TN", { limit: 1 })
  .then(function (out) {
    if (out?.lookupFailed || !Array.isArray(out?.results) || !out.results.length) {
      console.warn(
        "[map] geocode self-test failed — address search may be unavailable (check outbound HTTPS or set GEOCODIO_API_KEY)"
      );
    }
  })
  .catch(function (err) {
    console.warn("[map] geocode self-test error:", err?.message || err);
  });

function getMapAccessContext(req) {
  const user = req.authentikUser || {};
  const isGlobalAdmin = !!user.isGlobalAdmin;
  const isAgencyAdmin = !!user.isAgencyAdmin && !isGlobalAdmin;
  return {
    authUser: req.authentikUser || null,
    isGlobalAdmin,
    isAgencyAdmin,
    scopeMemberGroups: !isGlobalAdmin,
    userGroups: Array.isArray(user.groups) ? user.groups : [],
  };
}

/** null = unscoped (global admin); Set = member channel keys (may be empty). */
function resolveMapScopeKeys(ctx) {
  return mapMeta.resolveAllowedChannelKeysForUser(
    ctx.authUser,
    ctx.userGroups,
    ctx.scopeMemberGroups
  );
}

function markerInMapScope(marker, scopeKeys) {
  if (scopeKeys == null) return true;
  return mapRender.markerVisible(marker, { scopeChannelKeys: scopeKeys });
}

function featureInMapScope(feature, scopeKeys) {
  if (scopeKeys == null) return true;
  if (!scopeKeys.size) return false;
  const raw = String(feature?.properties?.channelKeys || "").trim();
  if (!raw) return false;
  const keys = raw.split(",").map((k) => String(k || "").trim().toLowerCase()).filter(Boolean);
  return keys.some((k) => scopeKeys.has(k));
}

/** Debug endpoints expose server-wide marker data: Global Admins only. */
function requireMapGlobalAdmin(req, res, next) {
  if (!req.authentikUser || !req.authentikUser.isGlobalAdmin) {
    return res.status(403).json({ error: "Limited to global admins." });
  }
  return next();
}

/** A package is on a viewer's map only when one of its groups is one of their channels. */
function packageInMapScope(pkg, scopeKeys) {
  if (scopeKeys == null) return true;
  if (!scopeKeys.size) return false;
  return dataSyncAccess.extractPackageGroupNames(pkg).some((g) => {
    const key = mapMeta.channelBaseKey(g);
    return !!key && scopeKeys.has(key);
  });
}

/**
 * Data Sync missions use the same channel keys as markers and packages: shown when
 * one of the mission's groups is one of the viewer's channels. Missions with no
 * groups stay hidden for everyone (as on the Data Sync page).
 */
function missionInMapScope(mission, scopeKeys) {
  const names = dataSyncAccess.extractMissionGroupNames(mission);
  if (!names.length) return false;
  if (scopeKeys == null) return true;
  return names.some((g) => {
    const key = mapMeta.channelBaseKey(g);
    return !!key && scopeKeys.has(key);
  });
}

/** Archived Data Sync missions carry the ARCHIVED_MISSION keyword; the map list hides them. */
function isArchivedMission(mission) {
  const raw = mission?.keywords || mission?.Keywords || [];
  const list = Array.isArray(raw) ? raw : String(raw || "").split(",");
  const want = String(packageKind.ARCHIVED_KEYWORD).toLowerCase();
  return list.some((k) => String(k || "").trim().toLowerCase() === want);
}

async function assertMapMissionReadable(req, missionName) {
  const scopeKeys = resolveMapScopeKeys(getMapAccessContext(req));
  const raw = await dataSyncSvc.getMission(missionName);
  if (!missionInMapScope(dataSyncAccess.unwrapMission(raw), scopeKeys)) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    err.status = 403;
    throw err;
  }
  return raw;
}

/**
 * Data package rows the viewer may see on Live Map. Uses the same channel keys as
 * markers (the user's own channels + managed MA channels), not the Data Packages
 * page's agency scope, so an agency member only sees packages for their channels.
 */
async function listMapPackageRowsForViewer(req) {
  const scopeKeys = resolveMapScopeKeys(getMapAccessContext(req));
  const data = await dataPackagesSvc.listDataPackages({});
  const rows = dataSyncAccess.filterDataPackagesForAccess(data.items || [], null);
  return rows.filter((pkg) => packageInMapScope(pkg, scopeKeys));
}

// Package routes fetch with the portal's admin cert, so every hash must be one in
// the viewer's map package list. Raster tiles hit this often, so a pass is
// remembered briefly per user + groups + hash.
const PACKAGE_ACCESS_TTL_MS = 60 * 1000;
const packageAccessPasses = new Map();

async function assertMapPackageAllowed(req, hash) {
  const user = req.authentikUser || null;
  const groups = Array.isArray(user?.groups) ? user.groups.slice().sort().join("|") : "";
  const key = [user?.username || user?.uid || "", groups, String(hash).toLowerCase()].join("\n");
  const now = Date.now();
  if ((packageAccessPasses.get(key) || 0) > now) return;
  const want = String(hash || "").trim().toLowerCase();
  const rows = want ? await listMapPackageRowsForViewer(req) : [];
  // Exact hash only: never fall back to a name match or another row.
  const ok = rows.some((p) => String(p?.hash || p?.Hash || "").trim().toLowerCase() === want);
  if (!ok) {
    const err = new Error("Forbidden");
    err.code = "FORBIDDEN";
    err.status = 403;
    throw err;
  }
  if (packageAccessPasses.size > 5000) packageAccessPasses.clear();
  packageAccessPasses.set(key, now + PACKAGE_ACCESS_TTL_MS);
}

function filterMarkersForMapScope(markers, scopeKeys) {
  if (scopeKeys == null) return markers;
  return (Array.isArray(markers) ? markers : []).filter((m) => markerInMapScope(m, scopeKeys));
}

function applyForcedScopeToGeoJsonOptions(options, scopeKeys) {
  const next = options && typeof options === "object" ? options : {};
  if (scopeKeys != null) {
    // Never trust client-supplied scopeKeys for non-admins.
    next.scopeChannelKeys = scopeKeys;
  }
  return next;
}

function filterSseJsonForMapScope(obj, scopeKeys) {
  if (scopeKeys == null || !obj || typeof obj !== "object") return obj;
  if (obj.type === "batch") {
    const updates = filterMarkersForMapScope(obj.updates || [], scopeKeys);
    const shapeUpdates = (Array.isArray(obj.shapeUpdates) ? obj.shapeUpdates : []).filter((f) =>
      featureInMapScope(f, scopeKeys)
    );
    const shapeRemoves = Array.isArray(obj.shapeRemoves) ? obj.shapeRemoves : [];
    const removes = Array.isArray(obj.removes) ? obj.removes : [];
    // Drop empty batches that only carried out-of-scope traffic.
    if (
      !updates.length &&
      !removes.length &&
      !shapeUpdates.length &&
      !shapeRemoves.length &&
      !obj.groupsCatalog
    ) {
      return null;
    }
    return Object.assign({}, obj, {
      updates,
      shapeUpdates: shapeUpdates.length ? shapeUpdates : undefined,
      shapeRemoves: shapeRemoves.length ? shapeRemoves : undefined,
    });
  }
  if (obj.type === "update" && obj.marker) {
    return markerInMapScope(obj.marker, scopeKeys) ? obj : null;
  }
  if (obj.type === "shapes" && obj.shapes) {
    const features = (Array.isArray(obj.shapes.features) ? obj.shapes.features : []).filter((f) =>
      featureInMapScope(f, scopeKeys)
    );
    return Object.assign({}, obj, {
      shapes: { type: "FeatureCollection", features },
    });
  }
  if (obj.type === "snapshot" && obj.state && obj.state.liveShapes) {
    const features = (
      Array.isArray(obj.state.liveShapes.features) ? obj.state.liveShapes.features : []
    ).filter((f) => featureInMapScope(f, scopeKeys));
    return Object.assign({}, obj, {
      state: Object.assign({}, obj.state, {
        liveShapes: { type: "FeatureCollection", features },
      }),
    });
  }
  return obj;
}

/** Geofence tools are global-admin only for now. */
function requireGeofenceGlobalAdmin(req, res, next) {
  if (!req.authentikUser || !req.authentikUser.isGlobalAdmin) {
    return res.status(403).json({ error: "Geofences are limited to global admins." });
  }
  return next();
}

async function attachScopedGroupCatalog(snapshot, ctx) {
  const catalog = await mapMeta.getTakGroupCatalog(cotStream.getMarkerList(), {
    scopeMemberGroups: ctx.scopeMemberGroups,
    userGroupNames: ctx.userGroups,
    authUser: ctx.authUser,
  });
  snapshot.groupsCatalog = catalog.groups;
  snapshot.channelScope = catalog.channelScope;
  snapshot.allowedChannelKeys = catalog.allowedChannelKeys;
  return snapshot;
}

router.get("/state", async (req, res) => {
  cotStream.ensureBridgeStarted();
  const ctx = getMapAccessContext(req);
  const snapshot = cotStream.getStateSnapshot();
  const scopeKeys = resolveMapScopeKeys(ctx);
  if (scopeKeys != null) {
    const shapes = snapshot.liveShapes;
    if (shapes && typeof shapes === "object") {
      snapshot.liveShapes = Object.assign({}, shapes, {
        features: (Array.isArray(shapes.features) ? shapes.features : []).filter((f) =>
          featureInMapScope(f, scopeKeys)
        ),
      });
    }
    snapshot.markerCount = filterMarkersForMapScope(cotStream.getMarkerList(), scopeKeys).length;
  }
  snapshot.icons = mapIcon.getStatus();
  try {
    await attachScopedGroupCatalog(snapshot, ctx);
  } catch (err) {
    snapshot.groupsCatalog = [];
    snapshot.channelScope = ctx.scopeMemberGroups ? "member" : "all";
    // Still derive membership keys so a catalog failure does not blank the map.
    const keys = resolveMapScopeKeys(ctx);
    snapshot.allowedChannelKeys = keys == null ? null : Array.from(keys);
    snapshot.groupsError = err?.message || String(err);
  }
  return res.json(snapshot);
});

router.get("/markers", (req, res) => {
  cotStream.ensureBridgeStarted();
  const ctx = getMapAccessContext(req);
  const scopeKeys = resolveMapScopeKeys(ctx);
  res.setHeader("Cache-Control", "no-cache");
  return res.json({
    markers: filterMarkersForMapScope(cotStream.getMarkersSlimList(), scopeKeys),
    revision: cotStream.getMarkerRevision(),
    updatedAt: new Date().toISOString(),
  });
});

router.get("/cot-raw", (req, res) => {
  cotStream.ensureBridgeStarted();
  const uid = String(req.query.uid || "").trim();
  const callsign = String(req.query.callsign || "").trim();
  if (!uid && !callsign) {
    return res.status(400).json({ error: "Pass ?uid= or ?callsign=" });
  }
  // Out-of-scope markers answer exactly like missing ones (404), so a uid or
  // callsign can't be used to probe what is on the server.
  const scopeKeys = resolveMapScopeKeys(getMapAccessContext(req));

  let marker = uid ? cotStream.getMarkerByUid(uid) : null;
  if (marker && !markerInMapScope(marker, scopeKeys)) marker = null;
  if (!marker && callsign) {
    let matches = filterMarkersForMapScope(cotStream.findMarkersByCallsign(callsign), scopeKeys);
    if (!matches.length) {
      const q = callsign.toLowerCase();
      matches = filterMarkersForMapScope(cotStream.getMarkerList(), scopeKeys).filter((m) =>
        String(m?.callsign || "")
          .trim()
          .toLowerCase()
          .includes(q)
      );
    }
    if (matches.length > 1) {
      return res.status(300).json({
        error: "Multiple markers match callsign; pass ?uid=",
        matches: matches.slice(0, 25).map((m) => ({
          uid: m.uid,
          callsign: m.callsign,
          type: m.type,
          groups: m.groups,
          updatedAt: m.updatedAt || null,
        })),
      });
    }
    marker = matches[0] || null;
  }

  if (!marker) {
    return res.status(404).json({ error: "Marker or raw CoT not found" });
  }

  const raw = cotStream.getMarkerRawCot(marker.uid);
  if (raw == null) {
    return res.status(404).json({ error: "Marker or raw CoT not found" });
  }

  res.setHeader("Cache-Control", "no-cache");
  res.type("application/json");
  return res.send(JSON.stringify(raw, null, 2));
});

function buildGeoJsonOptions(req) {
  const options = mapRender.parseGeoJsonQuery(req.query);
  options.selectedUid = options.selectedUid || String(req.query.selected || "").trim();
  options.lockedUid = options.lockedUid || String(req.query.locked || "").trim();
  return options;
}

router.get("/geojson", async (req, res) => {
  cotStream.ensureBridgeStarted();
  const ctx = getMapAccessContext(req);
  const scopeKeys = resolveMapScopeKeys(ctx);
  const options = applyForcedScopeToGeoJsonOptions(buildGeoJsonOptions(req), scopeKeys);
  const currentRevision = String(cotStream.getMarkerRevision());
  // Member-scoped responses must not share a bare revision ETag with the unscoped feed.
  const etag =
    scopeKeys == null
      ? currentRevision
      : currentRevision + ":m:" + Array.from(scopeKeys).sort().join(",");
  const ifNoneMatch = String(req.headers["if-none-match"] || "").trim();

  if (ifNoneMatch && ifNoneMatch === etag) {
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    return res.status(304).end();
  }

  const geojson = cotStream.getMarkersGeoJson(options);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "no-cache");
  return res.json(geojson);
});

router.post("/geojson/viewport", (req, res) => {
  cotStream.ensureBridgeStarted();
  const ctx = getMapAccessContext(req);
  const scopeKeys = resolveMapScopeKeys(ctx);
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const query = {
    channels: body.channels,
    scopeKeys: body.scopeKeys,
    selected: body.selected,
    locked: body.locked,
    zoom: body.zoom,
    bounds: body.bounds,
    declutter: "1",
  };
  const options = mapRender.parseGeoJsonQuery(query);
  if (body.scopeKeys == null && Array.isArray(body.allowedChannelKeys)) {
    options.scopeChannelKeys = new Set(
      body.allowedChannelKeys.map(String).filter(Boolean)
    );
  }
  applyForcedScopeToGeoJsonOptions(options, scopeKeys);
  const geojson = cotStream.getMarkersGeoJson(options);
  res.setHeader("Cache-Control", "no-cache");
  return res.json(geojson);
});

router.get("/icons/rendered", async (req, res) => {
  const mapImageId = String(req.query.mapImageId || req.query.id || "").trim();
  if (!mapImageId) return res.status(400).json({ error: "Missing mapImageId" });

  let cached = await mapIconRender.getRenderedBuffer(mapImageId);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.setHeader("Content-Type", cached.contentType || "image/png");
    return res.send(cached.buffer);
  }

  const apiIconId = String(req.query.apiIconId || "").trim();
  if (!apiIconId) return res.status(404).end();

  const teamColorRaw = String(req.query.teamColor || "").trim();
  const marker = {
    iconId: apiIconId,
    iconSource: String(req.query.iconSource || ""),
    origin: String(req.query.origin || "feed"),
    type: String(req.query.type || ""),
    affiliation: String(req.query.affiliation || "friend"),
    teamColor: teamColorRaw || null,
  };

  const rendered = await mapIconRender.renderIconForMarker(marker);
  if (!rendered.buffer) return res.status(404).end();
  res.setHeader("Cache-Control", "public, max-age=86400, immutable");
  res.setHeader("Content-Type", rendered.contentType || "image/png");
  return res.send(rendered.buffer);
});

router.post("/icons/rendered/batch", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const icons = Array.isArray(body.icons) ? body.icons : [];
  if (!icons.length) {
    return res.status(400).json({ error: "Missing icons array" });
  }

  try {
    const result = await mapIconRender.renderIconBatch(icons);
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    return res.json(result);
  } catch (err) {
    console.warn("[map] icon batch render failed:", err?.message || err);
    return res.status(500).json({ error: "Icon batch render failed" });
  }
});

router.get("/icons", (req, res) => {
  const iconId = String(req.query.id || "").trim();
  if (!iconId) return res.status(400).json({ error: "Missing id" });
  const filePath = mapIcon.getIconFilePath(iconId);
  if (!filePath) return res.status(404).end();
  res.setHeader("Cache-Control", "public, max-age=86400");
  return res.sendFile(path.resolve(filePath));
});

router.get("/groups", async (req, res) => {
  cotStream.ensureBridgeStarted();
  const ctx = getMapAccessContext(req);
  try {
    const catalog = await mapMeta.getTakGroupCatalog(cotStream.getMarkerList(), {
      scopeMemberGroups: ctx.scopeMemberGroups,
      userGroupNames: ctx.userGroups,
      authUser: ctx.authUser,
    });
    return res.json(catalog);
  } catch (err) {
    const keys = resolveMapScopeKeys(ctx);
    return res.status(500).json({
      groups: [],
      channelScope: ctx.scopeMemberGroups ? "member" : "all",
      allowedChannelKeys: keys == null ? null : Array.from(keys),
      error: err?.message || String(err),
      updatedAt: new Date().toISOString(),
    });
  }
});

router.get("/geocode", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) return res.status(400).json({ error: "Missing q" });
  const limit = Math.min(10, Math.max(1, Number.parseInt(req.query.limit, 10) || 5));
  const nearLat = Number.parseFloat(req.query.nearLat);
  const nearLon = Number.parseFloat(req.query.nearLon);
  try {
    const out = await geocode.geocodeSearch(q, {
      limit,
      nearLat: Number.isFinite(nearLat) ? nearLat : undefined,
      nearLon: Number.isFinite(nearLon) ? nearLon : undefined,
    });
    const results = Array.isArray(out?.results) ? out.results : [];
    const lookupFailed = !!out?.lookupFailed;
    if (!results.length) {
      res.setHeader("Cache-Control", "private, max-age=60");
      return res.json({ results: [], lookupFailed });
    }
    res.setHeader(
      "Cache-Control",
      Number.isFinite(nearLat) && Number.isFinite(nearLon)
        ? "private, max-age=30"
        : "private, max-age=300"
    );
    if (limit === 1) {
      return res.json({ ...results[0], lookupFailed: false });
    }
    return res.json({ results, lookupFailed: false });
  } catch (err) {
    console.warn("[map] geocode failed:", err?.message || err);
    res.setHeader("Cache-Control", "private, max-age=30");
    return res.json({ results: [], lookupFailed: true });
  }
});

router.get("/stream", (req, res) => {
  req.socket.setTimeout(0);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const ctx = getMapAccessContext(req);
  const scopeKeys = resolveMapScopeKeys(ctx);

  const ac = new AbortController();
  const onReqClose = () => ac.abort();
  req.on("close", onReqClose);

  const sendLine = (line) => {
    if (ac.signal.aborted) return;
    if (scopeKeys != null) {
      const raw = String(line || "");
      const payloadMatch = raw.match(/^data:\s*(\{[\s\S]*\})\s*$/m);
      if (payloadMatch) {
        try {
          const filtered = filterSseJsonForMapScope(JSON.parse(payloadMatch[1]), scopeKeys);
          if (!filtered) return;
          res.write(`data: ${JSON.stringify(filtered)}\n\n`);
          return;
        } catch (_) {
          // Fall through and send the original line if parse fails.
        }
      }
    }
    try {
      res.write(line);
    } catch (_) {}
  };

  const unsubscribe = cotStream.subscribe(sendLine);

  req.on("close", () => {
    try {
      unsubscribe();
    } catch (_) {}
    try {
      req.off("close", onReqClose);
    } catch (_) {}
    try {
      res.end();
    } catch (_) {}
  });
});

router.get("/debug/render-stats", requireMapGlobalAdmin, (req, res) => {
  cotStream.ensureBridgeStarted();
  res.setHeader("Cache-Control", "no-cache");
  return res.json({
    revision: cotStream.getMarkerRevision(),
    markerCount: cotStream.getMarkerList().length,
    render: mapRender.getRenderStats(),
    icons: mapIconRender.getStats(),
    bridge: typeof cotStream.getBridgeMemoryStats === "function"
      ? cotStream.getBridgeMemoryStats()
      : null,
  });
});

/** Debug icon resolution for a live marker or synthetic inputs. */
router.get("/debug/icon", requireMapGlobalAdmin, async (req, res) => {
  await mapIcon.ensureIconsets();

  const uid = String(req.query.uid || "").trim();
  const type = String(req.query.type || "").trim();
  const affiliation = String(req.query.affiliation || "friend").trim();
  const origin = String(req.query.origin || "").trim();

  let marker = uid ? cotStream.getMarkerByUid(uid) : null;
  const cotType = marker?.type || type;
  if (!cotType) {
    return res.status(400).json({
      error: "Pass ?uid= while marker is live, or ?type=a-f-A-C-H",
    });
  }

  const usericon = marker
    ? {
        iconsetpath: marker.iconsetpath || "",
        group: marker.iconGroup || "",
        name: marker.iconName || "",
      }
    : req.query.iconsetpath
      ? {
          iconsetpath: String(req.query.iconsetpath),
          group: String(req.query.group || ""),
          name: String(req.query.name || ""),
        }
      : null;

  const trace = await mapIcon.explainIconResolutionAsync({
    type: cotType,
    affiliation: marker?.affiliation || affiliation,
    usericon,
    origin: marker?.origin || origin || null,
  });

  const displayMarker = marker || {
    type: cotType,
    affiliation: affiliation || "friend",
    origin: origin || "feed",
    iconId: trace.resolved?.iconId || null,
    iconSource: trace.resolved?.source || null,
  };
  if (trace.resolved && !marker) {
    displayMarker.iconId = trace.resolved.iconId;
    displayMarker.iconSource = trace.resolved.source;
  }

  const usesMapIcon = mapRender.markerUsesMapIcon(displayMarker);
  const color = mapRender.markerDisplayColor(displayMarker);
  const mapImageId =
    usesMapIcon && displayMarker.iconId
      ? mapIconRender.computeMapImageId(displayMarker, displayMarker.iconId, color)
      : "";

  res.setHeader("Cache-Control", "no-cache");
  return res.json({
    marker: marker
      ? {
          uid: marker.uid,
          callsign: marker.callsign,
          type: marker.type,
          origin: marker.origin,
          storedIconId: marker.iconId,
          storedIconSource: marker.iconSource,
        }
      : null,
    trace,
    display: {
      markerUsesMapIcon: usesMapIcon,
      usesMapIcon: usesMapIcon ? 1 : 0,
      mapImageId: mapImageId || null,
      color,
      rules: [
        "EUD origin always renders team dot",
        "feed + resolved icon uses PNG for type2525b",
        "air types use PNG when not EUD",
        "2525D milsym fallback when no PNG match",
      ],
    },
    indexes: {
      iconsets: mapIcon.listIconsets(),
      typeMappingCount: mapIcon.getStatus().typeMappings,
    },
  });
});

function unwrapMissionList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function resolveMissionDisplayName(mission) {
  return String(mission?.name || mission?.missionName || "").trim();
}

/** Channel + mission pickers for geofence action config. */
router.get("/geofences/action-options", requireGeofenceGlobalAdmin, async (req, res) => {
  const ctx = getMapAccessContext(req);
  const authUser = req.authentikUser || null;
  try {
    cotStream.ensureBridgeStarted();
    const catalog = await mapMeta.getTakGroupCatalog(cotStream.getMarkerList(), {
      scopeMemberGroups: ctx.scopeMemberGroups,
      userGroupNames: ctx.userGroups,
      authUser: ctx.authUser,
    });
    const channels = (Array.isArray(catalog.groups) ? catalog.groups : [])
      .map((g) => {
        const name = String(g?.name || g?.groupName || "").trim();
        if (!name) return null;
        return {
          name,
          displayName: String(g?.displayName || g?.label || name).trim() || name,
        };
      })
      .filter(Boolean);

    let missions = [];
    try {
      const allowedKeySet = await dataSyncAccess.getAllowedCanonicalKeySet(authUser);
      const raw = await dataSyncSvc.listMissions({});
      const filtered = dataSyncAccess.filterMissionsPayload(raw, allowedKeySet);
      const list = dataSyncAccess.enrichMissionListAssignmentMeta(unwrapMissionList(filtered));
      missions = list
        .map((mission) => {
          const name = resolveMissionDisplayName(mission);
          const groupName = dataSyncAccess.missionSingleGroupName(mission);
          if (!name || !groupName) return null;
          return {
            name,
            groupName,
            assignedAgencyName: mission.assignedAgencyName || null,
          };
        })
        .filter(Boolean);
    } catch (err) {
      console.warn("[map] geofence mission options failed:", err?.message || err);
    }

    res.setHeader("Cache-Control", "no-cache");
    return res.json({ channels, missions });
  } catch (err) {
    console.warn("[map] geofence action-options failed:", err?.message || err);
    return res.status(500).json({ error: err?.message || "Action options failed" });
  }
});

router.get("/geofences", requireGeofenceGlobalAdmin, (req, res) => {
  try {
    const fences = geofenceStore.listFences();
    const membershipCounts = geofenceStore.getMembershipSummary();
    const features = fences.map(fenceToGeoJsonFeature).filter(Boolean);
    res.setHeader("Cache-Control", "no-cache");
    return res.json({
      fences,
      membershipCounts,
      geojson: { type: "FeatureCollection", features },
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Geofence list failed" });
  }
});

router.patch("/geofences/:id", requireGeofenceGlobalAdmin, (req, res) => {
  try {
    const fence = geofenceStore.updateFence(
      req.params.id,
      req.body || {},
      req.authentikUser || null
    );
    // Immediately re-evaluate so action changes apply to devices already inside.
    void geofenceEngine.tick();
    return res.json({ fence });
  } catch (err) {
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Update geofence failed" });
  }
});

router.post("/geofences", requireGeofenceGlobalAdmin, (req, res) => {
  try {
    const fence = geofenceStore.createFence(req.body || {}, req.authentikUser || null);
    void geofenceEngine.tick();
    return res.status(201).json({ fence });
  } catch (err) {
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Create geofence failed" });
  }
});

router.delete("/geofences/:id", requireGeofenceGlobalAdmin, (req, res) => {
  try {
    geofenceStore.deleteFence(req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Delete geofence failed" });
  }
});

/** Filtered mission list for map overlay picker (read-only). */
router.get("/missions", async (req, res) => {
  try {
    const scopeKeys = resolveMapScopeKeys(getMapAccessContext(req));
    const data = await dataSyncSvc.listMissions(req.query);
    const visible = unwrapMissionList(data).filter(
      (m) => !isArchivedMission(m) && missionInMapScope(m, scopeKeys)
    );
    const list = dataSyncAccess.enrichMissionListAssignmentMeta(visible);
    res.setHeader("Cache-Control", "no-cache");
    return res.json({ missions: list, total: list.length });
  } catch (err) {
    console.warn("[map] missions list failed:", err?.message || err);
    const status = err?.status || err?.response?.status || 500;
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: err?.message || "Mission list failed",
    });
  }
});

/** Mission metadata (read-only). */
router.get("/missions/:missionName", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    const raw = await assertMapMissionReadable(req, missionName);
    const mission = dataSyncAccess.unwrapMission(raw);
    res.setHeader("Cache-Control", "no-cache");
    return res.json({ mission });
  } catch (err) {
    const code = err?.code === "FORBIDDEN" ? 403 : 500;
    return res.status(code).json({ error: err?.message || "Mission fetch failed" });
  }
});

/** Mission CoT geometry as GeoJSON (read-only). */
// Mission passwords come in a header, never the URL (they end up in logs/history).
function missionPasswordFromHeader(req) {
  return String(req.get("x-mission-password") || "").trim();
}

router.get("/missions/:missionName/geojson", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    await assertMapMissionReadable(req, missionName);
    const includeAttachments = String(req.query.attachments || "1") !== "0";
    const refresh = String(req.query.refresh || "") === "1";
    const queryParams = {};
    const missionPassword = missionPasswordFromHeader(req);
    if (missionPassword) queryParams.password = missionPassword;

    if (String(req.query.debug || "") === "decor") {
      const audit = await missionGeo.auditMissionShapeDecor(missionName, {
        queryParams,
      });
      res.setHeader("Cache-Control", "no-cache");
      return res.json(audit);
    }

    let missionMeta = null;
    if (includeAttachments) {
      missionMeta = await dataSyncSvc.getMission(missionName);
    }

    const geojson = await missionGeo.getMissionGeoJson(missionName, {
      queryParams,
      refresh,
      includeAttachments,
      missionMeta,
    });

    if (geojson.meta?.iconManifest?.length) {
      void mapIconRender
        .prewarmIconManifest(geojson.meta.iconManifest)
        .catch(function () {});
    }

    res.setHeader("Cache-Control", "no-cache");
    return res.json(geojson);
  } catch (err) {
    console.warn("[map] mission geojson failed:", err?.message || err);
    const status =
      err?.code === "FORBIDDEN"
        ? 403
        : err?.status >= 400 && err?.status < 600
          ? err.status
          : 500;
    return res.status(status).json({ error: err?.message || "Mission GeoJSON failed" });
  }
});

/** Single mission CoT event XML by uid (read-only). */
router.get("/missions/:missionName/cot-raw", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    await assertMapMissionReadable(req, missionName);
    const uid = String(req.query.uid || "").trim();
    if (!uid) return res.status(400).json({ error: "Missing uid" });
    const queryParams = {};
    const missionPassword = missionPasswordFromHeader(req);
    if (missionPassword) queryParams.password = missionPassword;
    const raw = await missionGeo.getMissionCotRaw(missionName, uid, { queryParams });
    res.setHeader("Cache-Control", "no-cache");
    res.type("application/xml");
    return res.send(raw);
  } catch (err) {
    const status =
      err?.code === "FORBIDDEN"
        ? 403
        : err?.code === "NOT_FOUND"
          ? 404
          : err?.status >= 400 && err?.status < 600
            ? err.status
            : 500;
    return res.status(status).json({ error: err?.message || "Mission CoT raw failed" });
  }
});

/** Mission layer tree for folder show/hide (read-only). */
router.get("/missions/:missionName/layers", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    await assertMapMissionReadable(req, missionName);
    const refresh = String(req.query.refresh || "") === "1";
    const queryParams = {};
    const missionPassword = missionPasswordFromHeader(req);
    if (missionPassword) queryParams.password = missionPassword;

    const layers = await missionGeo.getMissionLayerTree(missionName, {
      queryParams,
      refresh,
    });
    res.setHeader("Cache-Control", "no-cache");
    return res.json(layers);
  } catch (err) {
    const status =
      err?.code === "FORBIDDEN"
        ? 403
        : err?.status >= 400 && err?.status < 600
          ? err.status
          : 500;
    return res.status(status).json({ error: err?.message || "Mission layers failed" });
  }
});

/** Raster attachment as PNG for MapLibre image source (read-only). */
router.get("/missions/:missionName/raster/:hash", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    const hash = String(req.params.hash || "").trim();
    const missionRaw = await assertMapMissionReadable(req, missionName);
    const mission = dataSyncAccess.unwrapMission(missionRaw);
    const rasters = await missionRaster.findRasterContents(mission);
    const hashKey = hash.toLowerCase();
    const hit = rasters.find((r) => missionRaster.contentHash(r).toLowerCase() === hashKey);
    if (!hit) {
      return res.status(404).json({ error: "Raster not found in mission" });
    }
    const boundsRaw = req.query.bounds;
    let bounds = null;
    if (boundsRaw) {
      const parts = String(boundsRaw).split(",").map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        bounds = missionRaster.normalizeBounds(parts);
      }
    }
    const rendered = await missionRaster.renderRasterPng(hash, { bounds });
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("Content-Type", rendered.contentType);
    if (rendered.bounds) {
      res.setHeader("X-Image-Bounds", rendered.bounds.join(","));
    }
    return res.send(rendered.buffer);
  } catch (err) {
    console.warn("[map] mission raster failed:", err?.message || err);
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Raster render failed" });
  }
});

/** Mission attachment file (read-only), opened in a new tab from the Contents list. */
router.get("/missions/:missionName/attachment/:hash", async (req, res) => {
  try {
    const authUser = req.authentikUser || null;
    const missionName = String(req.params.missionName || "").trim();
    const hash = String(req.params.hash || "").trim();
    const missionRaw = await assertMapMissionReadable(req, missionName);
    const mission = dataSyncAccess.unwrapMission(missionRaw);
    const entry = missionAttachment.findAttachmentEntry(mission, hash);
    if (!entry) {
      return res.status(404).json({ error: "Attachment not found in mission" });
    }
    const content = await dataSyncSvc.getSyncContent(hash);
    if (content.status >= 400) {
      return res.status(content.status).json({ error: "Attachment fetch failed" });
    }
    const buffer = Buffer.from(content.data);
    missionAttachment.applyAttachmentHeaders(
      res,
      missionAttachment.describeAttachment(entry, hash),
      buffer.length
    );
    return res.send(buffer);
  } catch (err) {
    console.warn("[map] mission attachment failed:", err?.message || err);
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Attachment failed" });
  }
});

/** Filtered data package list for map overlay picker (read-only). */
router.get("/packages", async (req, res) => {
  try {
    const rows = await listMapPackageRowsForViewer(req);
    const list = await packageGeo.listMapPackages({ items: rows });
    res.setHeader("Cache-Control", "no-cache");
    return res.json({ packages: list, total: list.length });
  } catch (err) {
    console.warn("[map] packages list failed:", err?.message || err);
    const status = err?.status || err?.response?.status || 500;
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: err?.message || "Package list failed",
    });
  }
});

/** Single package CoT event XML by uid (read-only). */
router.get("/packages/:hash/cot-raw", async (req, res) => {
  try {
    const hash = String(req.params.hash || "").trim();
    const uid = String(req.query.uid || "").trim();
    if (!hash) return res.status(400).json({ error: "Missing package hash" });
    if (!uid) return res.status(400).json({ error: "Missing uid" });
    await assertMapPackageAllowed(req, hash);
    const filename = String(req.query.filename || "").trim();
    const raw = await packageGeo.getPackageCotRaw(hash, uid, {
      filename: filename || undefined,
    });
    res.setHeader("Cache-Control", "no-cache");
    res.type("application/xml");
    return res.send(raw);
  } catch (err) {
    console.warn("[map] package cot-raw failed:", err?.message || err);
    const status =
      err?.code === "NOT_FOUND"
        ? 404
        : err?.code === "PACKAGE_TOO_LARGE"
          ? 413
          : err?.status >= 400 && err?.status < 600
            ? err.status
            : 500;
    return res.status(status).json({ error: err?.message || "Package CoT raw failed" });
  }
});

/** Data package ZIP contents as GeoJSON (read-only). */
router.get("/packages/:hash/geojson", async (req, res) => {
  try {
    const hash = String(req.params.hash || "").trim();
    if (!hash) return res.status(400).json({ error: "Missing package hash" });
    await assertMapPackageAllowed(req, hash);
    const refresh = String(req.query.refresh || "") === "1";
    const filename = String(req.query.filename || "").trim();
    const geojson = await packageGeo.getPackageGeoJson(hash, {
      refresh,
      filename: filename || undefined,
    });

    if (geojson.meta?.iconManifest?.length) {
      void mapIconRender
        .prewarmIconManifest(geojson.meta.iconManifest)
        .catch(function () {});
    }

    res.setHeader("Cache-Control", "no-cache");
    return res.json(geojson);
  } catch (err) {
    console.warn("[map] package geojson failed:", err?.message || err);
    const status =
      err?.code === "PACKAGE_TOO_LARGE"
        ? 413
        : err?.status >= 400 && err?.status < 600
          ? err.status
          : 500;
    return res.status(status).json({ error: err?.message || "Package GeoJSON failed" });
  }
});

/** Package ZIP raster entry as PNG for MapLibre image source (read-only). */
router.get("/packages/:hash/raster/:entryHash", async (req, res) => {
  try {
    const hash = String(req.params.hash || "").trim();
    const entryHash = String(req.params.entryHash || "").trim();
    if (!hash || !entryHash) {
      return res.status(400).json({ error: "Missing package or raster hash" });
    }
    await assertMapPackageAllowed(req, hash);
    const boundsRaw = req.query.bounds;
    let bounds = null;
    if (boundsRaw) {
      const parts = String(boundsRaw).split(",").map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        bounds = missionRaster.normalizeBounds(parts);
      }
    }
    const rendered = await packageGeo.getPackageRasterPng(hash, entryHash, { bounds });
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("Content-Type", rendered.contentType || "image/png");
    if (rendered.bounds) {
      res.setHeader("X-Image-Bounds", rendered.bounds.join(","));
    }
    return res.send(rendered.buffer);
  } catch (err) {
    console.warn("[map] package raster failed:", err?.message || err);
    const status =
      err?.code === "NOT_FOUND"
        ? 404
        : err?.status >= 400 && err?.status < 600
          ? err.status
          : 500;
    return res.status(status).json({ error: err?.message || "Package raster failed" });
  }
});

/** Download data package ZIP (read-only). */
router.get("/packages/:hash/download", async (req, res) => {
  try {
    const hash = String(req.params.hash || "").trim();
    if (!hash) return res.status(400).json({ error: "Missing package hash" });
    await assertMapPackageAllowed(req, hash);
    const fileNameHint = String(req.query.fileName || req.query.filename || "").trim();
    const r = await dataPackagesSvc.downloadDataPackageStream(hash);

    if (r.status >= 400) {
      const chunks = [];
      await new Promise((resolve, reject) => {
        r.data.on("data", (c) => chunks.push(c));
        r.data.on("end", resolve);
        r.data.on("error", reject);
      });
      const msg = Buffer.concat(chunks).toString("utf8").slice(0, 2000) || "Download failed";
      return res.status(r.status).json({ error: msg });
    }

    const zipName = dataPackagesSvc.zipDownloadFilename(fileNameHint, hash);
    res.status(r.status);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipName}"`);
    const cl = r.headers["content-length"];
    if (cl) res.setHeader("Content-Length", cl);

    r.data.pipe(res);
  } catch (err) {
    console.warn("[map] package download failed:", err?.message || err);
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err?.message || "Package download failed" });
  }
});

module.exports = router;
