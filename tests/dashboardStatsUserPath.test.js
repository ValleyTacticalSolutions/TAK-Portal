const assert = require("assert");

// #249: Dashboard user counts must use the same AUTHENTIK_USER_PATH filter as the Users list.
(async () => {
  process.env.AUTHENTIK_USER_PATH = "users/tak";
  const db = require("../services/db");
  const calls = [];
  db.query = async (sql, params) => {
    calls.push({ sql: String(sql), params });
    return { rows: [{ n: 0 }] };
  };
  const sync = require("../services/directorySync.service");
  await sync.writeDashboardStats();

  const userQueries = calls.filter((c) => /FROM users/.test(c.sql) && !/integration/i.test(c.sql) && /pending_delete/.test(c.sql));
  assert.ok(userQueries.length >= 3, "expects total, by-agency and by-type user queries");
  for (const c of userQueries.slice(0, 3)) {
    assert.ok(/path = \$\d+/.test(c.sql.replace(/u\.path/g, "path")), `missing path filter: ${c.sql}`);
    assert.ok(c.params.includes("users/tak"), "path param must be passed");
  }
  console.log("dashboardStatsUserPath ok");
})().catch((e) => { console.error(e); process.exit(1); });
