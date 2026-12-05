// #244: directoryRepo functions called with a transaction client must do
// their reads on that client. Before the fix, updateLocalUser read the user
// (getUserById) and its groups (attachGroups) through the pool while holding
// the transaction's connection, so 8+ concurrent transactions on the worker's
// pool of 8 waited on each other forever ("idle in transaction"), and the
// heartbeat stopped.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const USER_ID = "08078bff-cca2-4b47-b4aa-fd87229168ef";
const GROUP_ID = "18078bff-cca2-4b47-b4aa-fd87229168ef";

function fakeResult(sql) {
  const s = String(sql);
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(s)) return { rows: [] };
  if (/FROM group_members gm/i.test(s)) return { rows: [] };
  if (/FROM groups|UPDATE groups/i.test(s)) {
    return { rows: [{ id: GROUP_ID, authentik_pk: "7", name: "G", attributes: {} }] };
  }
  if (/FROM users|UPDATE users/i.test(s)) {
    return { rows: [{ id: USER_ID, authentik_pk: "42", username: "u1", attributes: {} }] };
  }
  return { rows: [] };
}

// Minimal pg Pool stand-in: `max` connections, FIFO wait for a free one
// (like pg, with no connection timeout), every query takes a turn of the
// event loop so concurrent transactions interleave.
class FakePool {
  constructor(opts) {
    this.max = opts.max;
    this.inUse = 0;
    this.waiters = [];
    this.poolQueries = 0;
  }
  on() {}
  async connect() {
    if (this.inUse >= this.max) {
      await new Promise((resolve) => this.waiters.push(resolve));
    } else {
      this.inUse += 1;
    }
    const pool = this;
    return {
      on() {},
      removeListener() {},
      async query(sql) {
        await new Promise((r) => setImmediate(r));
        return fakeResult(sql);
      },
      release() {
        const next = pool.waiters.shift();
        if (next) next();
        else pool.inUse -= 1;
      },
    };
  }
  async query(sql) {
    this.poolQueries += 1;
    const c = await this.connect();
    try {
      return await c.query(sql);
    } finally {
      c.release();
    }
  }
  async end() {}
}

let lastPool = null;
require.cache[require.resolve("pg")] = {
  id: require.resolve("pg"),
  filename: require.resolve("pg"),
  loaded: true,
  exports: {
    Pool: class extends FakePool {
      constructor(opts) {
        super(opts);
        lastPool = this;
      }
    },
  },
};

process.env.PROCESS_ROLE = "worker";
process.env.DATABASE_URL = "postgres://test/test";
const db = require("../services/db");
const directoryRepo = require("../services/directoryRepo.service");

// A client stand-in that records its queries; the pool must not be touched.
function recordingClient() {
  const sql = [];
  return {
    sql,
    async query(text) {
      sql.push(String(text));
      return fakeResult(text);
    },
  };
}

async function noPoolReads(label, fn) {
  const pool = db.getPool();
  const before = pool.poolQueries;
  const c = recordingClient();
  await fn(c);
  assert.strictEqual(
    pool.poolQueries - before,
    0,
    `${label}: read through the pool instead of the transaction client`
  );
  assert.ok(c.sql.length > 0, `${label}: used the client`);
}

async function withTimeout(promise, ms, msg) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(msg)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(t);
  }
}

(async () => {
  // Every client-taking write keeps its reads on the client.
  await noPoolReads("updateLocalUser", (c) =>
    directoryRepo.updateLocalUser(USER_ID, { attributes: { current_template: "T" } }, c)
  );
  await noPoolReads("deleteLocalUser", (c) => directoryRepo.deleteLocalUser(USER_ID, c));
  await noPoolReads("updateLocalGroup", (c) =>
    directoryRepo.updateLocalGroup(GROUP_ID, { name: "G2" }, c)
  );
  await noPoolReads("deleteLocalGroup", (c) => directoryRepo.deleteLocalGroup(GROUP_ID, c));
  await noPoolReads("addLocalMembers", (c) =>
    directoryRepo.addLocalMembers(GROUP_ID, [USER_ID], c)
  );
  await noPoolReads("removeLocalMembers", (c) =>
    directoryRepo.removeLocalMembers(GROUP_ID, [USER_ID], c)
  );
  await noPoolReads("setUserMemberships", (c) =>
    directoryRepo.setUserMemberships(USER_ID, [GROUP_ID], c)
  );

  // The reported freeze: more concurrent updateLocalUser transactions than
  // the worker pool has connections. All must finish.
  const pool = db.getPool();
  assert.strictEqual(pool, lastPool);
  assert.strictEqual(pool.max, 8, "worker pool size");
  const N = 10;
  const jobs = [];
  for (let i = 0; i < N; i++) {
    jobs.push(
      db.withTransaction((c) =>
        directoryRepo.updateLocalUser(USER_ID, { attributes: { current_template: `T${i}` } }, c)
      )
    );
  }
  await withTimeout(
    Promise.all(jobs),
    3000,
    `${N} concurrent transactions on a pool of 8 froze (pool exhausted by reads outside the transaction)`
  );
  assert.strictEqual(pool.inUse, 0, "all connections released");

  // Template sync default stays below the worker pool.
  const usersSrc = fs.readFileSync(
    path.join(__dirname, "..", "services", "users.service.js"),
    "utf8"
  );
  const m = usersSrc.match(/function getTemplateSyncConcurrency\(\) \{\s*const defaultLimit = (\d+);/);
  assert.ok(m, "getTemplateSyncConcurrency default found");
  assert.ok(Number(m[1]) < 8, "default TEMPLATE_SYNC_CONCURRENCY must be below the worker pool of 8");

  console.log("dbTransactionPoolReads.test.js: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
