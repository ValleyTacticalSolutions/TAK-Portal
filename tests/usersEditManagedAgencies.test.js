"use strict";

// Edit User modal, Permissions → Multi-Agency Admin / Agency Admin.
// 1. Ticking agencies for a user who is not an agency admin yet must not call the
//    managed-agencies endpoint (it answers "can only be updated for agency admins");
//    Apply Changes sends the agencies with the role instead.
// 2. Changing a Multi-Agency Admin to Agency Admin must send only the home agency.
//    It used to send the first *additional* agency; the server added the home back and the
//    user stayed a Multi-Agency Admin.
// The functions are taken from views/users.ejs and run with stubs.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "views", "users.ejs"), "utf8").replace(/\r\n/g, "\n");

function fnSource(name) {
  const re = new RegExp(`\\n((?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\})\\n`);
  const m = src.match(re);
  assert.ok(m, `users.ejs defines ${name}`);
  return m[1];
}

function sandbox(overrides) {
  const calls = [];
  const msgs = [];
  const ctx = {
    console,
    JSON,
    Set,
    Array,
    String,
    encodeURIComponent,
    calls,
    msgs,
    actionMsg: {},
    setMsgEl: (_el, text, ok) => msgs.push({ text, ok }),
    isEditingOwnAccount: () => false,
    CAN_ASSIGN_MULTI_AGENCY_ADMIN: true,
    IS_GLOBAL_ADMIN: true,
    editManagedSaveInflight: false,
    editManagedLastSavedKey: "",
    editManagedHomeSuffix: "ffgwd",
    editManagedSuffixes: new Set(["gfd", "hwsar"]),
    editManagedPicker: null,
    getHomeSuffixForUser: () => "ffgwd",
    managedSuffixesKey: (s) => (s || []).slice().sort().join("|"),
    ManagedAgenciesPicker: {
      mergeWithHome: (list, home) => [home, ...list.filter((s) => s !== home)],
      stripHomeFromManaged: (list, home) => list.filter((s) => s !== home),
    },
    cancelGroupAutosave: () => {},
    fetch: async (url, init) => {
      calls.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
      throw new Error("stop after request");
    },
    ...overrides,
  };
  vm.createContext(ctx);
  vm.runInContext(
    [
      "showsEditManagedAgenciesPicker",
      "permissionsBackendRole",
      "getEditManagedSuffixesFromContainer",
      "getEditManagedSuffixesForSave",
      "getEditManagedSuffixesArray",
      "editUserIsSavedAgencyAdmin",
      "saveEditManagedAgenciesAuto",
      "applyPermissionsSelection",
    ]
      .map(fnSource)
      .join("\n"),
    ctx
  );
  return ctx;
}

(async () => {
  // 1a. Team Member with Multi-Agency Admin picked: no managed-agencies request.
  {
    const ctx = sandbox({
      selectedUser: { pk: 5, groups: ["10"] },
      permissionsSelect: { value: "multi_agency_admin", disabled: false },
      roleForUser: () => "User",
      userHasAnyAgencyAdminGroup: () => false,
    });
    await ctx.saveEditManagedAgenciesAuto();
    assert.strictEqual(ctx.calls.length, 0, "no managed-agencies PUT for a non-admin");
    assert.match(ctx.msgs.pop().text, /Apply Changes/);

    // Apply Changes promotes with the agencies in one request.
    await ctx.applyPermissionsSelection();
    assert.strictEqual(ctx.calls.length, 1);
    assert.match(ctx.calls[0].url, /\/api\/access-control\/user-role\/5$/);
    assert.deepStrictEqual(ctx.calls[0].body, {
      role: "agency_admin",
      managedAgencySuffixes: ["ffgwd", "gfd", "hwsar"],
    });
  }

  // 1b. Global admin target: same (managed scope does not apply to them).
  {
    const ctx = sandbox({
      selectedUser: { pk: 6, groups: ["1"] },
      permissionsSelect: { value: "multi_agency_admin", disabled: false },
      roleForUser: () => "Global Admin",
      userHasAnyAgencyAdminGroup: () => true,
    });
    await ctx.saveEditManagedAgenciesAuto();
    assert.strictEqual(ctx.calls.length, 0, "no managed-agencies PUT for a global admin");
  }

  // 1c. Existing agency admin: ticking agencies still saves right away.
  {
    const ctx = sandbox({
      selectedUser: { pk: 7, groups: ["20"] },
      permissionsSelect: { value: "multi_agency_admin", disabled: false },
      roleForUser: () => "Agency Admin",
      userHasAnyAgencyAdminGroup: () => true,
    });
    await ctx.saveEditManagedAgenciesAuto();
    assert.strictEqual(ctx.calls.length, 1);
    assert.match(ctx.calls[0].url, /\/api\/access-control\/managed-agencies\/7$/);
    assert.deepStrictEqual(ctx.calls[0].body, { managedAgencySuffixes: ["ffgwd", "gfd", "hwsar"] });
  }

  // 2. Multi-Agency Admin → Agency Admin sends only the home agency (global and agency-admin actors).
  for (const isGlobal of [true, false]) {
    const ctx = sandbox({
      IS_GLOBAL_ADMIN: isGlobal,
      selectedUser: { pk: 8, groups: ["20", "21", "22"] },
      permissionsSelect: { value: "agency_admin", disabled: false },
      roleForUser: () => "Agency Admin",
      userHasAnyAgencyAdminGroup: () => true,
    });
    await ctx.applyPermissionsSelection();
    assert.strictEqual(ctx.calls.length, 1);
    assert.match(ctx.calls[0].url, isGlobal ? /\/user-role\/8$/ : /\/api\/users\/8\/portal-role$/);
    assert.deepStrictEqual(ctx.calls[0].body, { role: "agency_admin", managedAgencySuffixes: ["ffgwd"] });
  }

  // 3. After a successful Apply the dropdown shows what was saved: one agency (home) is
  //    Agency Admin, home + one more is Multi-Agency Admin. It used to count only the
  //    additional agencies, so home + one showed as Agency Admin.
  for (const [ui, saved, expected] of [
    ["agency_admin", ["ffgwd"], "agency_admin"],
    ["multi_agency_admin", ["ffgwd", "gfd"], "multi_agency_admin"],
  ]) {
    let shown = "";
    const permissionsSelect = { value: ui, disabled: false };
    const ctx = sandbox({
      window: { __lastUsers: [] },
      allUsers: [],
      selectedUser: { pk: 9, groups: [] },
      permissionsSelect,
      editManagedSuffixes: new Set(saved.slice(1)),
      roleForUser: () => "Agency Admin",
      userHasAnyAgencyAdminGroup: () => true,
      statusLabelAfterPermissionChange: () => "",
      renderGroupChips: () => {},
      renderGroupsBox: () => {},
      updateEditManagedAgenciesVisibility: () => {
        shown = permissionsSelect.value;
        throw new Error("stop after dropdown update");
      },
      fetch: async (url) => ({
        ok: true,
        json: async () =>
          /\/role\/|portal-role/.test(url) ? { ok: true, managedAgencySuffixes: saved } : { pk: 9, groups: [] },
      }),
    });
    vm.runInContext(fnSource("permissionsUiFromManagedCount"), ctx);
    await ctx.applyPermissionsSelection();
    assert.strictEqual(shown, expected, `saved ${saved.join("+")} shows ${expected}`);
  }

  console.log("usersEditManagedAgencies tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
