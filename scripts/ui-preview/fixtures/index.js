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

const TEMPLATES = AGENCIES.map((a, i) => ({ id: `t${i}`, name: `${a.suffix.toUpperCase()} Responder`, agencySuffix: a.suffix, groups: [`${a.suffix.toUpperCase()} Ops`] }));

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
  return PAGES[view] || {};
}

function api(req) {
  const p = req.path;
  if (p === "/api/system/health") return { ok: true, postgres: { ok: true }, worker: { ok: true } };
  if (p === "/api/users" || p.startsWith("/api/users/search")) return { users: USERS, results: USERS, items: USERS, total: USERS.length, page: 1, pageSize: 50 };
  if (p === "/api/users/meta") return { total: USERS.length, agencies: AGENCIES, templates: TEMPLATES };
  if (p === "/api/groups" || p.startsWith("/api/groups/search")) return { groups: GROUPS, results: GROUPS, items: GROUPS, total: GROUPS.length };
  if (p === "/api/agencies") return { agencies: AGENCIES, items: AGENCIES };
  if (p === "/api/templates") return { templates: TEMPLATES, items: TEMPLATES };
  if (p === "/api/regions") return { regions: [] };
  if (p === "/api/integrations") return { integrations: [] };
  if (p === "/api/tak/metrics") return { ok: true, connected: 18, cpu: 22, memory: 41 };
  if (p === "/api/tak/subscriptions") return { subscriptions: [] };
  if (p === "/dashboard/mutual-aid-banners") return { activeIncidents: 1, activeEvents: 2, incidentUsers: 14, eventUsers: 22 };
  return undefined;
}

module.exports = { settings, page, api, pathForView, viewForPath, titleForView };
