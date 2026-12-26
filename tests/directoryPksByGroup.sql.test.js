const assert = require("assert");

const calls = [];
const db = require("../services/db");
db.query = async (sql, params) => {
  calls.push({ sql, params });
  return { rows: [{ pk: "abc" }] };
};

const directoryRepo = require("../services/directoryRepo.service");

(async () => {
  const pks = await directoryRepo.listUserPksByGroupIds(["11111111-1111-4111-8111-111111111111"]);
  assert.deepStrictEqual(pks, ["abc"]);
  const sql = calls[0].sql;
  // users and groups both have tak_portal_hidden: it must be qualified or Postgres says "ambiguous"
  assert.ok(/\bu\.tak_portal_hidden\s*=\s*false/.test(sql), "hidden column must use the u alias");
  assert.ok(!/(^|[^.\w])tak_portal_hidden/.test(sql), "no unqualified tak_portal_hidden");
  assert.ok(!/u\.u\./.test(sql), "no doubled alias");
  console.log("directoryPksByGroup.sql.test.js ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
