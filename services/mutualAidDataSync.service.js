/**
 * Data Sync (TAK mission) link for a mutual aid deployment.
 *
 * - "new": create mission "MA - <Title>" with the MA group as its only channel.
 * - "existing": add the MA group as a channel to a mission the admin can read.
 * - Unlink (delete, expiry, edit switch): only when the MA created its own group,
 *   remove that channel and archive the mission (TAK DELETE) if no channel is left.
 *   A reused group is shared, so the mission is left alone.
 *
 * Call dataSyncSvc / dataSyncAccess through the module objects (tests stub them).
 */

const dataSyncSvc = require("./dataSync.service");
const dataSyncAccess = require("./dataSyncAccess.service");
const channelPatchDataSync = require("./channelPatchDataSync.service");
const takSvc = require("./tak.service");
const { getBool } = require("./env");

const MODES = new Set(["none", "new", "existing"]);
const MA_DEFAULT_ROLE = { type: "MISSION_SUBSCRIBER" };

function isDataSyncAvailable() {
  return !getBool("TAK_BYPASS_ENABLED", false) && takSvc.isTakConfigured();
}

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** @returns {{ mode: "none"|"new"|"existing", name: string }} */
function normalizeChoice(mode, existingName) {
  const m = String(mode || "none").trim().toLowerCase();
  const out = { mode: MODES.has(m) ? m : "none", name: "" };
  if (out.mode === "existing") {
    out.name = String(existingName || "").trim();
    if (!out.name) throw httpError("Select an existing data sync.", 400);
  }
  return out;
}

function newMissionName(title) {
  return `MA - ${String(title || "").trim()}`;
}

function keyOf(name) {
  return channelPatchDataSync.matchKey(name);
}

async function getMissionOrNull(name) {
  try {
    return dataSyncAccess.unwrapMission(await dataSyncSvc.getMission(name));
  } catch (err) {
    if (err?.response?.status === 404) return null;
    throw err;
  }
}

/**
 * Check before anything is created, so a bad choice leaves no group or user behind.
 * @returns {Promise<{ mode, name }>} the choice with the final mission name
 */
async function preflight({ mode, existingName, title, authUser, canUseDataSync }) {
  const choice = normalizeChoice(mode, existingName);
  if (choice.mode === "none") return choice;
  if (!canUseDataSync) throw httpError("You do not have permission to use Data Sync.", 403);
  if (!isDataSyncAvailable()) throw httpError("Data Sync is not available (TAK is not configured).", 400);

  if (choice.mode === "new") {
    choice.name = newMissionName(title);
    if (await getMissionOrNull(choice.name)) {
      throw httpError(
        `A data sync named "${choice.name}" already exists. Change the title or choose Use Existing.`,
        409
      );
    }
    return choice;
  }

  try {
    await dataSyncAccess.assertMissionReadable(authUser, choice.name);
  } catch (err) {
    if (err?.response?.status === 404) throw httpError("That data sync was not found.", 404);
    if (err?.code === "FORBIDDEN") throw httpError("You do not have access to that data sync.", 403);
    throw err;
  }
  return choice;
}

/**
 * Create or attach the mission for an MA item. Returns the fields to store on the item.
 */
async function link(choice, item) {
  if (!choice || choice.mode === "none") return null;
  const cn = channelPatchDataSync.toTakCn(item.groupName);
  if (!cn) throw new Error("Mutual aid group / channel name is missing.");

  if (choice.mode === "new") {
    await dataSyncSvc.putMission(choice.name, {
      name: choice.name,
      tool: "public",
      description: `Mutual aid: ${item.title || ""}`.trim(),
      defaultRole: MA_DEFAULT_ROLE,
      groups: [cn],
    });
    return { dataSyncName: choice.name, dataSyncCreated: true, dataSyncGroupName: cn };
  }

  const mission = await getMissionOrNull(choice.name);
  if (!mission) throw httpError("That data sync was not found.", 404);
  const current = dataSyncAccess.extractMissionGroupNames(mission);
  if (!current.some((g) => keyOf(g) === keyOf(cn))) {
    const body = channelPatchDataSync.ensureLockedGroupsInMissionBody(
      choice.name,
      channelPatchDataSync.buildMissionWriteBody(mission, [...current, cn])
    );
    await dataSyncSvc.changeMission(choice.name, body);
  }
  return { dataSyncName: choice.name, dataSyncCreated: false, dataSyncGroupName: cn };
}

/**
 * Remove the MA channel from its mission and archive the mission when no channel is left.
 * `ownsGroup` false (reused group) leaves the mission untouched.
 * @returns {Promise<"none"|"kept"|"removed"|"archived"|"gone">}
 */
async function unlink(item, { ownsGroup }) {
  const name = String(item?.dataSyncName || "").trim();
  if (!name) return "none";
  if (!ownsGroup) return "kept";
  if (!isDataSyncAvailable()) throw new Error("Data Sync is not available (TAK is not configured).");

  const mission = await getMissionOrNull(name);
  if (!mission) return "gone";
  const drop = new Set(
    [item.dataSyncGroupName, item.groupName].map(keyOf).filter(Boolean)
  );
  const current = dataSyncAccess.extractMissionGroupNames(mission);
  const remaining = current.filter((g) => !drop.has(keyOf(g)));

  if (!remaining.length) {
    await dataSyncSvc.deleteMission(name);
    dataSyncAccess.detachMissionFromGeofences(name);
    return "archived";
  }
  if (remaining.length === current.length) return "kept";
  const body = channelPatchDataSync.ensureLockedGroupsInMissionBody(
    name,
    channelPatchDataSync.buildMissionWriteBody(mission, remaining)
  );
  await dataSyncSvc.changeMission(name, body);
  return "removed";
}

/** Is the edit's choice the same link the item already has? */
function isSameChoice(choice, item) {
  const current = String(item?.dataSyncName || "").trim();
  if (choice.mode === "none") return !current;
  if (choice.mode === "new") return !!current && item.dataSyncCreated === true;
  return !!current && keyOf(current) === keyOf(choice.name);
}

/** Missions the admin can pick for "Use Existing". */
async function listMissionsForUser(authUser) {
  const allowed = await dataSyncAccess.getAllowedCanonicalKeySet(authUser);
  const filtered = dataSyncAccess.filterMissionsPayload(await dataSyncSvc.listMissions({}), allowed);
  const list = Array.isArray(filtered?.data) ? filtered.data : Array.isArray(filtered) ? filtered : [];
  const names = list.map((m) => String(m?.name || "").trim()).filter(Boolean);
  return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
}

module.exports = {
  isDataSyncAvailable,
  normalizeChoice,
  newMissionName,
  preflight,
  link,
  unlink,
  isSameChoice,
  listMissionsForUser,
};
