const assert = require("assert");
const path = require("path");
const fs = require("fs");

// Fake db: one user row; records the UPDATE params so we can apply them.
const row = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "u1",
  attributes: { radio_callsign: "ALPHA", phone: "555", keep: "x" },
  radio_callsign: "ALPHA",
};
let updateSql = "";
const fakeDb = {
  query: async (sql, params) => {
    if (/^\s*SELECT \* FROM users/.test(sql)) return { rows: [row] };
    if (/UPDATE users SET/.test(sql)) {
      updateSql = sql;
      if (params[5] != null) row.attributes = JSON.parse(params[5]);
      // mimic SQL for radio_callsign column
      const replace = params[19];
      row.radio_callsign = replace ? params[12] : params[12] != null ? params[12] : row.radio_callsign;
      return { rows: [row] };
    }
    return { rows: [] };
  },
};
const dbPath = require.resolve("../services/db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const repo = require("../services/directoryRepo.service");

(async () => {
  const attrs = { keep: "x" };
  const u = await repo.updateLocalUser(row.id, { attributes: attrs, replaceAttributes: true });
  assert.ok(/\$20/.test(updateSql));
  assert.strictEqual(u.attributes.radio_callsign, undefined, "callsign must be cleared locally");
  assert.strictEqual(u.attributes.phone, undefined, "phone must be cleared locally");
  assert.strictEqual(u.attributes.keep, "x");
  assert.strictEqual(row.radio_callsign, null, "radio_callsign column must be cleared");

  // Default (merge) behavior is unchanged.
  row.attributes = { phone: "555", keep: "x" };
  const m = await repo.updateLocalUser(row.id, { attributes: { keep: "y" } });
  assert.strictEqual(m.attributes.phone, "555");

  const src = fs.readFileSync(path.join(__dirname, "..", "services", "users.service.js"), "utf8");
  for (const fn of ["updateRadioCallsign", "updatePhone"]) {
    const i = src.indexOf(`async function ${fn}`);
    const body = src.slice(i, src.indexOf("\nasync function", i + 10));
    assert.ok(body.includes("replaceAttributes: true"), `${fn} must replace attributes`);
  }
  console.log("clearCallsignPhoneLocal ok");
})().catch((e) => { console.error(e); process.exit(1); });
