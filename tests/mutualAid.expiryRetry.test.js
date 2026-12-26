"use strict";

// Ops #265: a failed expiry delete dropped the timer, so the expired
// deployment stayed active until restart. It must retry.
const assert = require("assert");
const store = require("../services/mutualAid.store");
const usersSvc = require("../services/users.service");
const svc = require("../services/mutualAid.service");

(async () => {
  const item = {
    id: "ma-exp-1",
    type: "INCIDENT",
    title: "x",
    groupId: "g1",
    username: "ma_x",
    expireEnabled: true,
    expireAt: new Date(Date.now() - 1000).toISOString(),
  };
  store.load = () => [item];
  const origErr = console.error;
  console.error = () => {};
  const origDelete = usersSvc.deleteUser;
  usersSvc.deleteUser = async () => {
    throw new Error("idp down");
  };
  try {
    await svc._handleExpirationFire(item.id);
  } finally {
    console.error = origErr;
    usersSvc.deleteUser = origDelete;
  }
  assert.ok(svc._expirationTimers.has("ma-exp-1"), "retry timer must be set after a failed delete");
  clearTimeout(svc._expirationTimers.get("ma-exp-1"));
  console.log("mutualAid.expiryRetry ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
