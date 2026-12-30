"use strict";

/** Proof: renameGroup refuses a name that another group already has (like createGroup). */
const assert = require("assert");
const groups = require("../services/groups.service");
const directoryRepo = require("../services/directoryRepo.service");

(async () => {
  const origGet = directoryRepo.getGroupById;
  const A = { id: "a", uuid: "a", name: "tak_A", attributes: {} };
  const B = { id: "b", uuid: "b", name: "tak_B", attributes: {} };
  directoryRepo.getGroupById = async (x) => (x === "a" ? A : x === "tak_B" ? B : null);
  try {
    await assert.rejects(() => groups.renameGroup("a", "tak_B"), /already exists/);
    await assert.rejects(() => groups.renameGroup("a", "B"), /already exists/);
  } finally {
    directoryRepo.getGroupById = origGet;
  }
  console.log("groupRenameClash tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
