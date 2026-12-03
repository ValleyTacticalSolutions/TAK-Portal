"use strict";

// Edit User modal, Permissions → Multi-Agency Admin / Agency Admin.
// 1. Ticking agencies never saves on its own (it raced fast clicks, un-ticked boxes, and was
//    refused for users who were not agency admins yet). Apply Changes sends role + agencies.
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
      "applyPermissionsSelection",
    ]
      .map(fnSource)
      .join("\n"),
    ctx
  );
  return ctx;
}

(async () => {
  // 1. Ticking agencies never saves on its own; Apply Changes sends role and agencies together.
  {
    const init = fnSource("initEditManagedPicker");
    const onChange = init.slice(init.indexOf("onChange"));
    assert.doesNotMatch(onChange, /schedule|save|fetch/i, "picker onChange only updates the selection");
    assert.doesNotMatch(src, /function saveEditManagedAgenciesAuto|function scheduleEditManagedSave/, "no auto-save left");
    assert.doesNotMatch(src, /\/api\/access-control\/managed-agencies\//, "Edit User never calls managed-agencies");

    // Team Member → Multi-Agency Admin, and an existing agency admin changing agencies: one Apply request.
    for (const [pk, isGlobal, url] of [
      [5, true, /\/api\/access-control\/user-role\/5$/],
      [7, false, /\/api\/users\/7\/portal-role$/],
    ]) {
      const ctx = sandbox({
        IS_GLOBAL_ADMIN: isGlobal,
        selectedUser: { pk, groups: [] },
        permissionsSelect: { value: "multi_agency_admin", disabled: false },
      });
      await ctx.applyPermissionsSelection();
      assert.strictEqual(ctx.calls.length, 1);
      assert.match(ctx.calls[0].url, url);
      assert.deepStrictEqual(ctx.calls[0].body, {
        role: "agency_admin",
        managedAgencySuffixes: ["ffgwd", "gfd", "hwsar"],
      });
    }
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
