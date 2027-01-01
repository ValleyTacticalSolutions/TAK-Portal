"use strict";
// Sample data for the UI preview harness. Shapes follow each page's
// res.render(...) call and the JSON its scripts fetch. Fake people only.

const PATHS = {
  "/": "dashboard",
  "/dashboard": "dashboard",
  "/users": "users",
  "/groups": "groups",
  "/templates": "templates",
  "/agencies": "agencies",
  "/data-package": "data-package",
  "/data-sync": "data-sync",
  "/email": "email",
  "/integrations": "integrations",
  "/mou": "mou_list",
  "/mou-sign": "mou_sign",
  "/mou-countersign": "mou_countersign",
  "/settings": "settings",
  "/audit-log": "audit-log",
  "/access-control": "access-control",
  "/plugin-manager": "plugin-manager",
  "/plugins": "plugins",
  "/channel-patch": "channel-patch",
  "/locate": "locate",
  "/mutual-aid": "mutual-aid",
  "/setup-my-device": "setup-my-device",
  "/request-access": "request-access",
  "/pending-user-requests": "pending-user-requests",
  "/getting-started": "getting-started",
  "/cloudtak-marketplace": "cloudtak-marketplace",
  "/lookup": "lookup",
  "/map": "map",
};

const TITLES = {
  dashboard: "Dashboard",
  users: "Users",
  groups: "Groups / Channels",
  templates: "Templates",
  agencies: "Agencies",
  settings: "Server Settings",
};

function pathForView(view) {
  for (const [p, v] of Object.entries(PATHS)) if (v === view && p !== "/dashboard") return p;
  return "/" + view;
}
function viewForPath(p) {
  const clean = String(p || "/").replace(/\/+$/, "") || "/";
  return PATHS[clean] || null;
}
function titleForView(view) {
  return TITLES[view] || view.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

let EXAMPLE_SETTINGS = {};
try {
  EXAMPLE_SETTINGS = require("../../../settings.example.json");
} catch (_) {}

function settings({ theme }) {
  return {
    ...EXAMPLE_SETTINGS,
    SERVER_NAME: "TAK",
    DEFAULT_THEME_MODE: theme === "light" ? "light" : "dark",
    BETA_MODE: "true",
    MOU_ENABLED: "true",
    LIVE_MAP_ENABLED: "true",
    CLOUDTAK_MARKETPLACE_ENABLED: "true",
    CLOUDTAK_URL: "https://cloudtak.example.org",
    PORTAL_AUTH_ENABLED: "false",
  };
}

const AGENCIES = [
  { name: "Valley Fire Department", suffix: "vfd", color: "#d9480f", type: "Fire" },
  { name: "County Sheriff's Office", suffix: "cso", color: "#1c7ed6", type: "Law Enforcement" },
  { name: "Regional EMS", suffix: "rems", color: "#2b8a3e", type: "EMS" },
  { name: "Emergency Management", suffix: "oem", color: "#7048e8", type: "Emergency Management" },
  { name: "Search and Rescue", suffix: "sar", color: "#e67700", type: "SAR" },
];

const FIRST = ["Alex", "Jordan", "Sam", "Riley", "Casey", "Morgan", "Taylor", "Drew", "Jamie", "Quinn", "Avery", "Reese"];
const LAST = ["Hale", "Ortiz", "Nguyen", "Brooks", "Patel", "Reyes", "Foster", "Kim", "Lopez", "Grant", "Shaw", "Price"];
const USERS = Array.from({ length: 36 }, (_, i) => {
  const a = AGENCIES[i % AGENCIES.length];
  const first = FIRST[i % FIRST.length];
  const last = LAST[(i * 5) % LAST.length];
  return {
    pk: 1000 + i,
    id: String(1000 + i),
    username: `${first[0].toLowerCase()}${last.toLowerCase()}.${a.suffix}`,
    name: `${first} ${last}`,
    email: `${first.toLowerCase()}.${last.toLowerCase()}@example.org`,
    is_active: i % 9 !== 0,
    agency: a.name,
    agencySuffix: a.suffix,
    callsign: `${a.suffix.toUpperCase()}-${100 + i}`,
    groups: [`${a.suffix.toUpperCase()} Ops`, "County Common"],
    last_login: new Date(Date.now() - i * 3.6e6 * 7).toISOString(),
    attributes: {},
  };
});

const GROUPS = [
  ...AGENCIES.map((a, i) => ({ pk: `g${i}`, id: `g${i}`, name: `${a.suffix.toUpperCase()} Ops`, memberCount: 7 + i * 3, agency: a.name })),
  { pk: "gc", id: "gc", name: "County Common", memberCount: 36 },
  { pk: "gi", id: "gi", name: "Incident Command", memberCount: 12 },
];

// Agencies page rows: every column filled, mixed lengths, one disabled.
const AGENCY_ROWS = [
  ["Valley Fire Department", "VFD", "vfd", "Hamilton", "HML", "TN", "Fire", "Red"],
  ["County Sheriff's Office", "CSO", "cso", "Hamilton", "HML", "TN", "Law Enforcement", "Dark Blue"],
  ["Regional EMS", "REMS", "rems", "Marion", "MAR", "TN", "EMS", "White"],
  ["Forbidden Forest Game & Wildlife", "FFGWD", "ffgwd", "", "", "FL", "Game Warden / NPS / Forestry", "Dark Green"],
  ["Emergency Management", "OEM", "oem", "Hamilton", "HML", "TN", "Emergency Management", "Purple"],
  ["Search and Rescue", "SAR", "sar", "Bradley", "BRA", "TN", "SAR", "Orange"],
  ["Hogsmeade Police Department", "HPD", "hpd", "Hogwarts", "HOGW", "FL", "Law Enforcement", "Dark Blue"],
  ["Gryffindor Fire Department", "GFD", "gfd", "Hogwarts", "HOGW", "FL", "Fire", "Red"],
].map(([name, groupPrefix, suffix, county, countyAbbrev, state, type, color], i) => ({
  id: `a${i}`, _id: `a${i}`, name, groupPrefix, suffix, county, countyAbbrev, state, type, color,
  isActive: i !== 5, active: i !== 5, userCount: 4 + i * 3,
}));

const TEMPLATES = AGENCIES.map((a, i) => ({ id: `t${i}`, name: `${a.suffix.toUpperCase()} Responder`, agencySuffix: a.suffix, groups: [`${a.suffix.toUpperCase()} Ops`] }));

const TEMPLATE_ROWS = AGENCY_ROWS.slice(0, 6).flatMap((a, i) => [
  { _index: i * 2, name: `${a.groupPrefix} Responder`, agencySuffix: a.suffix, role: "Team Member", groups: [`${a.groupPrefix} Ops`, "County Common"], isDefault: true },
  { _index: i * 2 + 1, name: `${a.groupPrefix} Command Staff`, agencySuffix: a.suffix, role: "Team Lead", groups: [`${a.groupPrefix} Ops`, `${a.groupPrefix} Command`, "Incident Command", "County Common"] },
]);

let MARKETPLACE = [];
try {
  const cat = require("../../../catalog/cloudtak-plugins.json");
  MARKETPLACE = (cat.plugins || cat).slice(0, 9).map((x, i) => ({
    ...x,
    versionLabel: "v1." + (i + 2) + ".0",
    installed: i % 3 === 0,
    installedVersion: i % 3 === 0 ? "v1." + (i + 1) + ".0" : "",
    updateAvailable: i === 3,
    remoteVersion: "v1." + (i + 2) + ".0",
    isNew: i === 1,
  }));
} catch (_) { /* catalog missing: page shows its empty state */ }

const PAGES = {
  mou_sign: {
    stream: { mouId: "m1", title: "Regional Mutual Aid Agreement" },
    version: { version: "3", customSignerFields: [{ id: "title", label: "Signer Title", required: true }] },
    html: '<h1>Mutual Aid Agreement</h1><p>This sample agreement sets out how participating agencies share TAK Server access during incidents and planned events.</p><h2>1. Purpose</h2><p>Each agency agrees to provide situational awareness data to partner agencies through shared channels.</p><h2>2. Term</h2><p>This agreement stays in effect until either party withdraws in writing.</p>',
    contentType: "text/html",
    fileUrl: "", downloadUrl: "#",
    signedEvidenceHtml: "", signedEvidenceSignature: null,
    signedEvidenceViewUrl: "", signedEvidenceDownloadUrl: "",
    fileName: "mutual-aid.html",
    scopeLabel: "Region",
    agencyChoices: [{ suffix: "vfd", name: "Valley Fire Department" }],
    signingAgency: { suffix: "vfd", name: "Valley Fire Department" },
    error: "", success: "",
  },
  mou_countersign: {
    stream: { mouId: "m1", title: "Regional Mutual Aid Agreement" },
    version: "3",
    agencyId: "vfd",
    agencyName: "Valley Fire Department",
    html: '<h1>Mutual Aid Agreement</h1><p>This sample agreement sets out how participating agencies share TAK Server access during incidents and planned events.</p><h2>1. Purpose</h2><p>Each agency agrees to provide situational awareness data to partner agencies through shared channels.</p><h2>2. Term</h2><p>This agreement stays in effect until either party withdraws in writing.</p>',
    signature: { name: "Alex Hale", title: "Fire Chief", signedAt: "2026-12-01T15:00:00Z", method: "typed", typedName: "Alex Hale" },
    customSignerFields: [],
    downloadUrl: "#",
    error: "", success: "",
  },
  dashboard: {
    stats: { totalUsers: USERS.length, totalGroups: GROUPS.length, totalTemplates: TEMPLATES.length, totalAgencies: AGENCIES.length },
    mutualAid: { activeIncidents: 1, activeEvents: 2, incidentUsers: 14, eventUsers: 22 },
    charts: {
      usersByTemplate: Object.fromEntries(TEMPLATES.map((t, i) => [t.name, 4 + i * 2])),
      usersByAgency: Object.fromEntries(AGENCIES.map((a, i) => [a.name, 5 + i * 2])),
      unknownAgency: 1,
      usersByType: { Fire: 9, "Law Enforcement": 8, EMS: 7, "Emergency Management": 6, SAR: 6 },
      unknownType: 0,
    },
    agencyColors: Object.fromEntries(AGENCIES.map((a) => [a.name, a.color])),
    typeColors: Object.fromEntries(AGENCIES.map((a) => [a.type, a.color])),
    bookmarks: [],
    takMetrics: null,
    takStatView: null,
    pendingMouDocumentsCount: 1,
    activeChannelPatchesCount: 2,
    isAgencyDashboard: false,
    isMultiAgencyDashboard: false,
    agencyDisplayName: "",
    templateChartColor: "",
    agreementSummary: null,
  },
  users: { dataPackageAvailable: true, viewerAgencySuffix: "" },
  "setup-my-device": {
    clientVisibility: ["tak_aware", "tak_tracker", "itak", "tak_lite_ios", "atak", "tak_beacon", "tak_lite_android", "live_map", "cloudtak", "data_package"],
    takHost: "tak.example.org",
    enrollQrBootstrap: null,
    sshConfigured: true,
    customClients: [],
    atakApk: null,
    agreementSummary: null,
  },
  settings: {
    keys: Object.keys(EXAMPLE_SETTINGS).sort(),
    emailTemplates: [],
    mapBasemapOptions: [],
    defaultAgencyTypes: ["Fire", "Law Enforcement", "EMS"],
    configurableAgencyTypes: ["Fire", "Law Enforcement", "EMS", "Emergency Management", "SAR"],
    clientAgencies: AGENCIES.map((a) => ({ suffix: a.suffix, name: a.name, groupPrefix: a.suffix.toUpperCase(), isActive: true })),
    cloudtakMarketplaceHostStatus: {},
    atakApk: null,
    portalDb: { host: "127.0.0.1", port: "47193", user: "takportal", database: "takportal", password: "" },
  },
};

function page(view) {
  if (view === "map") {
    // Real asset URLs (map bundle, MapLibre, map.css) so the live map loads.
    const assets = require("../../../services/mapPageAssets.service").getRenderLocals();
    return { ...assets, mapStorageUserKey: "preview", defaultMapSource: "" };
  }
  return PAGES[view] || {};
}

// Long on purpose: one big mass assign plus a few one-offs.
const reviewUsers = (prefix, n, extra, missing) =>
  Array.from({ length: n }, (_, i) => ({
    id: prefix + i, signature: prefix + i, username: `${prefix}${100 + i}`, name: `${["Ann", "Bo", "Cy", "Di", "Eli"][i % 5]} ${["Lee", "Diaz", "Park", "Fox", "Hale", "Ortiz", "Reed"][i % 7]}`,
    suggested: "Manual Group Selection", extra, missing,
  }));
const TEMPLATE_REVIEW = {
  emailsOn: true,
  channels: {
    ...Object.fromEntries(["Wildland Operations", "Command", "Hazmat", "Training"].map((name) => [`tak_CFD - ${name}`, { name, agency: "City Fire Department" }])),
    "tak_PD - Dispatch": { name: "Dispatch", agency: "City Police Department" },
    "tak_State - Mutual Response Coordination Channel": { name: "State - Mutual Response Coordination Channel", agency: "" },
  },
  count: 133, sections: [
    { kind: "drift", agency: "cfd", agencyName: "City Fire Department", agencyColor: "#e53935", template: "Engine Crew", templateNames: ["Engine Crew", "Patrol", "Chief"], total: 120,
      users: [
        ...reviewUsers("cfd", 96, ["tak_CFD - Wildland Operations"], []),
        ...reviewUsers("cfa", 14, [], ["tak_CFD - Command"]),
        ...reviewUsers("cfb", 1, ["tak_CFD - Hazmat", "tak_State - Mutual Response Coordination Channel"], ["tak_CFD - Command"]),
        ...reviewUsers("cfc", 1, ["tak_CFD - Training", "tak_PD - Dispatch"], []),
      ] },
    { kind: "drift", agency: "pd", agencyName: "City Police Department", agencyColor: "#0d47a1", template: "Patrol", templateNames: ["Engine Crew", "Patrol", "Chief"], total: 40, users: reviewUsers("pd", 19, [], ["tak_PD - Dispatch"]) },
    // Light color: the banner and its icon must stay readable.
    { kind: "unknown", agency: "ems", agencyName: "Regional EMS", agencyColor: "#ffffff", template: "Old Medic", templateNames: ["Medic"], common: { groups: ["tak_CFD - Command", "tak_PD - Dispatch"], count: 2 }, total: 2, users: reviewUsers("ems", 2, [], []) },
  ],
};

function api(req) {
  const p = req.path;
  if (p === "/api/system/health") return { ok: true, postgres: { ok: true }, worker: { ok: true } };
  if (p === "/api/users" || p.startsWith("/api/users/search")) return { users: USERS, results: USERS, items: USERS, total: USERS.length, page: 1, pageSize: 50 };
  if (p === "/api/users/template-review/new-template") return { success: true, updated: req.body.items.length, skipped: 0, failed: [] };
  if (p === "/api/users/template-review/apply") return { success: true, updated: req.body.items.length, skipped: 0, failed: [] };
  if (p === "/api/users/template-review") return req.query.summary ? { count: TEMPLATE_REVIEW.count } : TEMPLATE_REVIEW;
  if (p === "/api/users/meta") return { total: USERS.length, agencies: AGENCIES, templates: TEMPLATES };
  if (p === "/api/groups" || p.startsWith("/api/groups/search")) return { groups: GROUPS, results: GROUPS, items: GROUPS, total: GROUPS.length };
  if (p === "/api/agencies/with-counts") return AGENCY_ROWS;
  if (p === "/api/templates/suggestions") {
    const people = (n) => Array.from({ length: n }, (_, i) => ({ id: "user" + (100 + i), username: "user" + (100 + i), name: ["Ann Lee", "Bo Diaz", "Cy Park", "Di Fox"][i % 4] }));
    const found = [{ key: "a", dismissed: false, agencyName: "City Fire Department", agencyColor: "#e53935", channels: ["Command", "Dispatch (City Police Department)", "Hazmat", "Wildland Operations"], users: people(12), templateNames: ["Engine Crew"] }];
    found.push({ key: "c", dismissed: false, agencyName: "Regional EMS", agencyColor: "#ffffff", channels: ["Medical"], users: people(9), templateNames: [] });
    found.push({ key: "b", dismissed: true, agencyName: "City Police Department", agencyColor: "#0d47a1", channels: ["Dispatch", "Patrol"], users: people(7), templateNames: [] });
    return { suggestions: found };
  }
  if (p === "/api/templates/suggestions/create") return { success: true, updated: req.body.userIds.length, skipped: 0, failed: [] };
  if (p === "/api/templates/suggestions/dismiss") return { success: true };
  if (p === "/api/templates/current-template-counts") return { counts: Object.fromEntries(TEMPLATE_ROWS.map((t, i) => [t.name, 3 + i * 2])) };
  if (p === "/api/templates") return TEMPLATE_ROWS;
  if (p === "/api/cloudtak-marketplace/plugins") return { ok: true, plugins: MARKETPLACE };
  if (p === "/api/cloudtak-marketplace/status") return { ok: true, busy: false, jobs: [], apiConnection: { ok: true } };
  if (p === "/api/cloudtak-marketplace/jobs") return { ok: true, jobs: [] };
  if (p === "/api/agencies") return { agencies: AGENCIES, items: AGENCIES };
  if (p === "/api/templates") return { templates: TEMPLATES, items: TEMPLATES };
  if (p === "/api/regions") return { regions: [] };
  if (p === "/api/integrations") return { integrations: [] };
  if (p === "/api/tak/metrics") return { ok: true, connected: 18, cpu: 22, memory: 41 };
  if (p === "/api/tak/subscriptions") return { subscriptions: [] };
  if (p === "/api/mutual-aid") return [
    { id: "ma1", type: "INCIDENT", title: "Test", groupId: "g1", groupName: "MA - Test", groupMode: "new", groupWasCreated: true, username: "ma-test", createdAt: "2026-12-30T10:00:00Z", createdBy: { role: "global_admin", username: "jdavis" }, isGroupMaster: true, canEdit: true, certStatusKnown: true, certStatus: "inactive", certStatusLabel: "Inactive", dataSyncName: "MA - Test", dataSyncCreated: true },
    { id: "ma2", type: "SUB-INCIDENT", title: "Engine 12", groupId: "g1", groupName: "MA - Test", groupMode: "existing", username: "ma-test-engine-12", createdAt: "2026-12-30T11:00:00Z", groupMasterId: "ma1", canEdit: true },
    { id: "ma3", type: "EVENT", title: "County Fair Search and Rescue Operations", groupId: "g2", groupName: "MA - County Fair Search and Rescue Operations", groupMode: "new", groupWasCreated: true, username: "ma-countyfair", createdAt: "2026-12-29T10:00:00Z", createdBy: { role: "global_admin", username: "jdavis" }, isGroupMaster: true, canEdit: true, certStatusKnown: true, activeUserCount: 3, certStatus: "active", certStatusLabel: "Active (3)", expireEnabled: true, expireAt: "2027-01-05T18:00:00Z" },
  ];
  if (p === "/api/mutual-aid/data-sync/options") return { available: true, missions: ["County Ops", "HOG Search Area", "MA - County Fair"] };
  if (p === "/dashboard/mutual-aid-banners") return { activeIncidents: 1, activeEvents: 2, incidentUsers: 14, eventUsers: 22 };
  return undefined;
}

module.exports = { settings, page, api, pathForView, viewForPath, titleForView };
