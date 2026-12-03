"use strict";

// Access Control page saves managed agencies as you tick (it has no Apply button).
// Ticking several agencies fast used to lose ticks: a tick during a save was dropped, and the
// save's answer reset the picker to the older set, un-ticking boxes. A tick during a save must
// survive and be saved next.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs
  .readFileSync(path.join(__dirname, "..", "views", "access-control.ejs"), "utf8")
  .replace(/\r\n/g, "\n");

function fnSource(name) {
  const re = new RegExp(`\\n  ((?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\})\\n`);
  const m = src.match(re);
  assert.ok(m, `access-control.ejs defines ${name}`);
  return m[1];
}

(async () => {
  let picked = ["gfd"];
  let rendered = 0;
  let scheduled = 0;
  const requests = [];
  let release;
  const roleSel = { value: "multi_agency_admin", setAttribute() {} };
  const ctx = {
    console,
    JSON,
    Set,
    Array,
    String,
    encodeURIComponent,
    selectedUserId: "7",
    selectedUserHomeSuffix: "ffgwd",
    selectedManagedSuffixes: new Set(picked),
    currentEditorRole: "agency_admin",
    acManagedSaveInflight: false,
    acManagedSavePending: false,
    acManagedLastSavedKey: "ffgwd",
    acManagedPicker: { getSelectedWithHomeArray: () => ["ffgwd", ...picked] },
    ManagedAgenciesPicker: {
      mergeWithHome: (list, home) => [home, ...list.filter((s) => s !== home)],
      stripHomeFromManaged: (list, home) => list.filter((s) => s !== home),
    },
    managedSuffixesKey: (s) => (s || []).slice().sort().join("|"),
    getSelectedManagedSuffixesArray: () => picked.slice(),
    el: (id) => (id === "acEditorRoleSelect" ? roleSel : {}),
    setMsg: () => {},
    roleToPillClass: () => "",
    roleDisplayLabel: () => "",
    uiRoleFromBackend: (_r, n) => (n > 1 ? "multi_agency_admin" : "agency_admin"),
    updateManagedAgenciesVisibility: () => {},
    normalizeRole: (r) => r,
    renderManagedAgenciesPicker: () => {
      rendered += 1;
    },
    scheduleAcManagedSave: () => {
      scheduled += 1;
    },
    fetch: (url, init) => {
      requests.push(JSON.parse(init.body).managedAgencySuffixes);
      return new Promise((resolve) => {
        release = () =>
          resolve({ ok: true, json: async () => ({ managedAgencySuffixes: requests[requests.length - 1] }) });
      });
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource("getManagedSuffixesForSave") + "\n" + fnSource("saveManagedAgenciesAuto"), ctx);

  const first = ctx.saveManagedAgenciesAuto();
  assert.deepStrictEqual(requests, [["ffgwd", "gfd"]]);

  // Two more ticks while the first save is running.
  picked = ["gfd", "hwsar", "hpems"];
  await ctx.saveManagedAgenciesAuto();
  assert.strictEqual(requests.length, 1, "no overlapping save");
  assert.strictEqual(ctx.acManagedSavePending, true, "the tick is remembered");

  release();
  await first;
  assert.strictEqual(rendered, 0, "the older saved set does not reset the picker");
  assert.deepStrictEqual(picked, ["gfd", "hwsar", "hpems"]);
  assert.strictEqual(scheduled, 1, "the newer selection is saved next");
  assert.strictEqual(ctx.acManagedSaveInflight, false);

  // That next save sends the full current selection, and with nothing changed meanwhile it
  // settles the picker on the saved set.
  const second = ctx.saveManagedAgenciesAuto();
  assert.deepStrictEqual(requests[1], ["ffgwd", "gfd", "hwsar", "hpems"]);
  release();
  await second;
  assert.strictEqual(rendered, 1);
  assert.strictEqual(scheduled, 1, "nothing pending");

  console.log("accessControlManagedAgencies tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
