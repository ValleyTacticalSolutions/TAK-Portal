"use strict";

// Edit User modal: nothing saves until Apply Changes (the password panel keeps its own buttons).
// - no autosave (groups, managed agencies) and no "Update User Details" button;
// - Apply Changes is disabled until something differs from the saved state, and sends only
//   what differs;
// - closing with pending changes asks to discard or keep editing.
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

// ---- markup / wiring ----
assert.doesNotMatch(src, /saveUserDetailsBtn|Update User Details/, "no Update User Details button");
assert.doesNotMatch(src, /scheduleGroupSave|pumpGroupSave|cancelGroupAutosave|saveEditManagedAgenciesAuto/, "no autosave left");
assert.match(src, /id="editUnsavedOverlay"[\s\S]*id="editUnsavedKeepBtn"[\s\S]*id="editUnsavedDiscardBtn"/);
assert.match(src, /\.templateBarApplyBtn:disabled\{/, "Apply has a greyed-out style");
assert.match(src, /closeBtn\.onclick = requestCloseEditModal;/);
assert.match(src, /if \(e\.target === modalOverlay\) requestCloseEditModal\(\);/);
assert.match(src, /applyChangesBtn\.addEventListener\("click", applyEditChanges\)/);
{
  // Edit-modal group checkboxes, Select All and Clear All: local change + Apply state only.
  const handlers = src.match(
    /pickedGroupIds\.(?:add|delete)\(id\);[\s\S]*?\n {4}\}\);|selectAllBtn\) selectAllBtn\.addEventListener[\s\S]*?\n\}\);|clearAllBtn\) clearAllBtn\.addEventListener[\s\S]*?\n\}\);/g
  );
  assert.ok(handlers && handlers.length >= 3, "found the group handlers");
  for (const h of handlers) {
    assert.match(h, /refreshApplyChangesState\(\)/);
    assert.doesNotMatch(h, /fetch\(/, "a group click does not save");
  }
}

function input(value) {
  return { value, checkValidity: () => true };
}

function sandbox(overrides) {
  const ctx = {
    console,
    Set,
    Array,
    Object,
    String,
    Promise,
    selectedUser: { pk: 1, groups: ["10", "11"] },
    firstNameInput: input("Ada"),
    lastNameInput: input("Lovelace"),
    emailInput: input("user@example.com"),
    phoneInput: input(""),
    radioCallsignInput: input(""),
    templateApplySelect: input("tpl-a"),
    roleSelect: input("Team Member"),
    permissionsSelect: input("user"),
    applyChangesBtn: { disabled: false },
    editManagedSuffixes: new Set(),
    editManagedHomeSuffix: "ffgwd",
    pickedGroupIds: new Set(["10", "11"]),
    getHomeSuffixForUser: () => "ffgwd",
    managedSuffixesKey: (s) => (s || []).slice().sort().join("|"),
    ManagedAgenciesPicker: { mergeWithHome: (l, h) => [h, ...l.filter((x) => x !== h)] },
    editUnsavedOverlay: { style: { display: "none" } },
    editUnsavedKeepBtn: { focus() {} },
    closed: 0,
    closeModal() {
      ctx.closed += 1;
    },
    msgs: [],
    actionMsg: {},
    setMsgEl: (_el, text, ok) => ctx.msgs.push({ text, ok }),
    editBaseline: null,
    editBaselineWaiting: new Set(),
    editApplyInflight: false,
    EDIT_DETAIL_KEYS: ["first", "last", "email", "phone"],
    ...overrides,
  };
  vm.createContext(ctx);
  vm.runInContext(
    [
      "readEditForm",
      "setEditBaseline",
      "markEditBaselinePart",
      "changedEditKeys",
      "editHasPendingChanges",
      "refreshApplyChangesState",
      "showEditUnsavedPrompt",
      "hideEditUnsavedPrompt",
      "isEditUnsavedPromptOpen",
      "requestCloseEditModal",
      "applyEditChanges",
    ]
      .map(fnSource)
      .join("\n"),
    ctx
  );
  return ctx;
}

(async () => {
  // Apply stays disabled while parts are still loading, then until something changes.
  {
    const ctx = sandbox({ editBaselineWaiting: new Set(["template", "permissions"]) });
    ctx.setEditBaseline();
    ctx.refreshApplyChangesState();
    assert.strictEqual(ctx.applyChangesBtn.disabled, true, "disabled while loading");
    ctx.markEditBaselinePart("template", ["template", "role"], 1);
    ctx.markEditBaselinePart("permissions", ["permissions", "managed"], 1);
    assert.strictEqual(ctx.editBaselineWaiting.size, 0);
    assert.strictEqual(ctx.applyChangesBtn.disabled, true, "disabled with nothing changed");

    ctx.emailInput.value = "new@example.com";
    ctx.refreshApplyChangesState();
    assert.strictEqual(ctx.applyChangesBtn.disabled, false, "enabled once a field changed");
    assert.deepStrictEqual(ctx.changedEditKeys(), ["email"]);

    // Closing with a pending change asks instead of closing.
    ctx.requestCloseEditModal();
    assert.strictEqual(ctx.closed, 0);
    assert.strictEqual(ctx.isEditUnsavedPromptOpen(), true);
    ctx.hideEditUnsavedPrompt();

    // Undo the change: nothing pending, closes straight away.
    ctx.emailInput.value = "user@example.com";
    ctx.refreshApplyChangesState();
    assert.strictEqual(ctx.applyChangesBtn.disabled, true);
    ctx.requestCloseEditModal();
    assert.strictEqual(ctx.closed, 1);

    // Group picks count as a change too.
    ctx.pickedGroupIds.add("12");
    assert.deepStrictEqual(ctx.changedEditKeys(), ["groups"]);
    // Managed agencies only count for Multi-Agency Admin.
    ctx.pickedGroupIds.delete("12");
    ctx.editManagedSuffixes = new Set(["gfd"]);
    assert.deepStrictEqual(ctx.changedEditKeys(), []);
    ctx.permissionsSelect.value = "multi_agency_admin";
    assert.deepStrictEqual(ctx.changedEditKeys().sort(), ["managed", "permissions"]);
  }

  // Apply Changes sends only what changed.
  function applySandbox() {
    const calls = [];
    const ok = (name, extra) => async () => {
      calls.push(name);
      return { ok: true, ...(extra || {}) };
    };
    const ctx = sandbox({
      applyUserDetailsSelection: ok("details"),
      applyTemplateSelection: ok("template"),
      applyGroupsSelection: ok("groups"),
      applyPermissionsSelection: ok("permissions"),
      applyRoleSelection: ok("role"),
      applyRadioCallsignSelection: ok("radio"),
    });
    ctx.setEditBaseline();
    return { ctx, calls };
  }
  {
    const { ctx, calls } = applySandbox();
    ctx.emailInput.value = "new@example.com";
    ctx.pickedGroupIds.add("12");
    ctx.templateApplySelect.value = "manual";
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["details", "groups"]);
    assert.deepStrictEqual(ctx.changedEditKeys(), [], "everything applied is now the saved state");
    assert.strictEqual(ctx.applyChangesBtn.disabled, true);
    assert.match(ctx.msgs.pop().text, /Changes applied/);
  }
  {
    // A template replaces groups, so manual picks are not sent separately.
    const { ctx, calls } = applySandbox();
    ctx.templateApplySelect.value = "tpl-b";
    ctx.pickedGroupIds.add("12");
    ctx.roleSelect.value = "Team Lead";
    ctx.radioCallsignInput.value = "Alpha 1";
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["template", "role", "radio"]);
  }
  {
    // Nothing changed: no requests.
    const { ctx, calls } = applySandbox();
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, []);
  }
  {
    // A failed step stops the rest and keeps the change pending.
    const { ctx, calls } = applySandbox();
    ctx.applyUserDetailsSelection = async () => {
      calls.push("details");
      return { ok: false };
    };
    ctx.emailInput.value = "new@example.com";
    ctx.roleSelect.value = "Team Lead";
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["details"]);
    assert.deepStrictEqual(ctx.changedEditKeys().sort(), ["email", "role"]);
    assert.strictEqual(ctx.applyChangesBtn.disabled, false, "can retry");
  }

  console.log("usersEditApplyChanges tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
