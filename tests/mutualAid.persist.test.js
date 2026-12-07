"use strict";

// #255: the worker crash-looped on start with
// duplicate key value violates unique constraint "mutual_aid_pkey".
// Overlapping delete-all + insert saves collided, and the rejection was
// unhandled because mutualAid.store.save fires and forgets.

const assert = require("assert");
const db = require("../services/db");
const pgCache = require("../services/pgCache");
const store = require("../services/mutualAid.store");

const origConfigured = db.isConfigured;
const origTx = db.withTransaction;

function keyConflict(id) {
  const err = new Error('duplicate key value violates unique constraint "mutual_aid_pkey"');
  err.code = "23505";
  err.detail = `Key (id)=(${id}) already exists.`;
  return err;
}

function item(id, title) {
  return {
    id,
    type: "INCIDENT",
    title,
    groupId: "g1",
    groupName: "MA Test",
    username: `ma_${title}`,
    createdAt: "2026-12-06T20:00:00.000Z",
    updatedAt: "2026-12-06T20:00:00.000Z",
  };
}

async function main() {
  let unhandled = null;
  process.on("unhandledRejection", (err) => {
    unhandled = err;
  });

  // Rows another open transaction has inserted but not committed. Postgres
  // makes a second insert of the same key wait, then fail, once it commits.
  const uncommitted = new Map();
  let inTx = 0;
  let maxInTx = 0;
  let lockQueries = 0;
  const committed = [];

  db.isConfigured = () => true;
  db.withTransaction = async (fn) => {
    const txId = Symbol("tx");
    inTx += 1;
    maxInTx = Math.max(maxInTx, inTx);
    const mine = new Set();
    const client = {
      query: async (sql, params) => {
        const text = String(sql);
        if (text.includes("pg_advisory_xact_lock")) {
          lockQueries += 1;
          return { rows: [] };
        }
        if (text.includes("INSERT INTO mutual_aid")) {
          const id = params[0];
          const upsert = /ON CONFLICT \(id\) DO UPDATE/.test(text);
          if (mine.has(id) && !upsert) throw keyConflict(id);
          const other = uncommitted.get(id);
          if (other && other !== txId && !upsert) throw keyConflict(id);
          mine.add(id);
          uncommitted.set(id, txId);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return { rows: [] };
      },
    };
    try {
      const result = await fn(client);
      committed.push(Array.from(mine));
      return result;
    } finally {
      for (const id of mine) if (uncommitted.get(id) === txId) uncommitted.delete(id);
      inTx -= 1;
    }
  };

  // Several quick saves, the way the worker saves on start.
  store.save([item("6a9d863f-0401-45e5-bfb1-45526684855a", "one")]);
  store.save([
    item("6a9d863f-0401-45e5-bfb1-45526684855a", "one"),
    item("b2", "two"),
  ]);
  const last = pgCache.replaceMutualAid([
    item("6a9d863f-0401-45e5-bfb1-45526684855a", "one"),
    item("b2", "two"),
    item("b2", "two-later"),
  ]);

  await last;
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.strictEqual(unhandled, null, `a failed mutual-aid save must not reject unhandled: ${unhandled && unhandled.message}`);
  assert.strictEqual(maxInTx, 1, "overlapping mutual-aid saves must not run together");
  assert.ok(lockQueries >= 3, "each save takes the mutual-aid advisory lock");
  assert.strictEqual(committed.length, 3, "every save commits");
  assert.deepStrictEqual(
    committed[2].sort(),
    ["6a9d863f-0401-45e5-bfb1-45526684855a", "b2"],
    "a repeated id in one save is written once"
  );
  assert.strictEqual(pgCache.caches.mutualAid.length, 3, "the in-memory list is left as given");

  // A database error is logged, never thrown at the fire-and-forget caller.
  db.withTransaction = async () => {
    throw keyConflict("x");
  };
  const origErr = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  try {
    store.save([item("x", "x")]);
    await pgCache.replaceMutualAid([item("x", "x")]);
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    console.error = origErr;
  }
  assert.strictEqual(unhandled, null, "a rejected save is caught");
  assert.ok(logged.some((l) => l.includes("[pg-cache] mutual-aid persist failed")), "the failure is logged");

  console.log("mutualAid.persist.test.js OK");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    db.isConfigured = origConfigured;
    db.withTransaction = origTx;
  });
