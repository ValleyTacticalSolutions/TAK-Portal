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

// ---- email + password panel markup ----
{
  const ejs = require("ejs");
  const { getViewModel } = require("../services/passwordPolicy.service");
  assert.match(src, /id="emailInput" type="email" placeholder="Optional"/);
  const panel = src.match(/<div class="panel editTopPanel editPasswordPanel">[\s\S]*?id="resetPwBtn"/)[0];
  const html = ejs.render(panel, {
    pp: getViewModel({ PASSWORD_POLICY_MIN_LENGTH: "14", PASSWORD_POLICY_REQUIRE_SYMBOL: "false" }),
  });
  assert.deepStrictEqual(
    [...html.matchAll(/placeholder="([^"]*)"/g)].map((m) => m[1]),
    ["New Password", "Confirm New Password"]
  );
  assert.deepStrictEqual(
    [...html.matchAll(/<li data-requirement="([^"]*)">([^<]*)<\/li>/g)].map((m) => [m[1], m[2]]),
    [["length", "14 Characters"], ["lowercase", "1 Lowercase Letter"], ["uppercase", "1 Uppercase Letter"], ["number", "1 Number"]],
    "bullets follow the configured policy"
  );
  assert.match(html, /class="btn success editPasswordResetBtn" id="resetPwBtn"/, "same color as Apply Changes");
  assert.match(src, /id="resetPwBtn" type="button" disabled>/, "Reset Password starts disabled");
  assert.match(src, /\.editPasswordResetBtn:disabled,/, "Reset Password has a greyed-out style");
  assert.strictEqual(src.match(/pw1\.value = ""; pw2\.value = "";\n  refreshResetPwState\(\);/g).length, 2, "clearing the boxes disables it again");
  for (const box of ["pw1", "pw2"]) assert.ok(src.includes(`${box}.addEventListener("input", refreshResetPwState)`));
  const met = new Set();
  const bullets = ["length", "lowercase", "uppercase", "number", "symbol"].map((key) => ({
    dataset: { requirement: key },
    classList: { toggle: (cls, on) => (assert.strictEqual(cls, "isMet"), on ? met.add(key) : met.delete(key)) },
  }));
  const ctx = {
    pw1: { value: "" }, pw2: { value: "" }, resetPwBtn: {},
    document: { querySelectorAll: () => bullets },
    PASSWORD_POLICY: getViewModel({ PASSWORD_POLICY_MIN_LENGTH: "6", PASSWORD_POLICY_NUMBER_COUNT: "2" }).client,
  };
  vm.createContext(ctx);
  for (const fn of ["passwordPolicyCount", "passwordRequirementMet", "isValidPassword", "refreshResetPwState"]) {
    vm.runInContext(fnSource(fn), ctx);
  }
  assert.match(src, /\.editPasswordRequirements li\.isMet\{\s*list-style-type: "\\2713\\00a0";\s*color: var\(--ok-text\);/, "met bullets are green checks");
  for (const [pwd, expected] of [
    ["", []],
    ["a", ["lowercase"]],
    ["aB1", ["lowercase", "uppercase"]],
    ["aB12", ["lowercase", "uppercase", "number"]],
    ["aB12!x", ["length", "lowercase", "uppercase", "number", "symbol"]],
    ["", []],
  ]) {
    ctx.pw1.value = pwd;
    ctx.refreshResetPwState();
    assert.deepStrictEqual([...met].sort(), [...expected].sort(), `checks for "${pwd}"`);
    assert.strictEqual(ctx.isValidPassword(pwd), !pwd || expected.length === 5, `valid: "${pwd}"`);
  }
  for (const [a, b, disabled] of [["", "", true], ["abc", "", true], ["abc", "abd", true], ["abc", "abc", false]]) {
    ctx.pw1.value = a;
    ctx.pw2.value = b;
    ctx.refreshResetPwState();
    assert.strictEqual(ctx.resetPwBtn.disabled, disabled, `"${a}" / "${b}"`);
  }
  assert.ok(html.indexOf('id="pw2"') < html.indexOf("<ul>"), "requirements sit under both boxes");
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
    visibleGroupIds: new Set(["10", "11", "12"]),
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
      "editHasGroupSelected",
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
    // Clear All is fine while editing, but Apply needs a group. Hidden groups don't count,
    // and nothing is saved, not even the other fields.
    const { ctx, calls } = applySandbox();
    ctx.pickedGroupIds = new Set(["99"]);
    ctx.templateApplySelect.value = "manual";
    ctx.emailInput.value = "new@example.com";
    ctx.refreshApplyChangesState();
    assert.strictEqual(ctx.applyChangesBtn.disabled, false);
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, []);
    assert.match(ctx.msgs.pop().text, /at least one group/);

    ctx.pickedGroupIds.add("12");
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["details", "groups"]);
  }
  {
    // Clear All, then a different template: the template brings the groups.
    const { ctx, calls } = applySandbox();
    ctx.pickedGroupIds = new Set();
    ctx.templateApplySelect.value = "tpl-b";
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["template"]);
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

  {
    // Switching to Manual Group Selection with the same groups still saves the template name.
    const { ctx, calls } = applySandbox();
    ctx.templateApplySelect.value = "manual";
    await ctx.applyEditChanges();
    assert.deepStrictEqual(calls, ["groups"]);
    assert.deepStrictEqual(ctx.changedEditKeys(), []);
  }

  // Template dropdown: live preview of the template's channels; nothing saves.
  function previewSandbox() {
    const ctx = sandbox({
      selectedUser: { pk: 1, groups: ["10", "11", "99"] },
      pickedGroupIds: new Set(["10", "11", "99"]),
      lastConfirmedGroupIds: ["10", "11", "99"],
      // 99 is a hidden group: kept, never in the picker.
      visibleGroupIds: new Set(["10", "11", "12", "13"]),
      mutualAidGroupIds: new Set(),
      groupIndex: new Map([["10", "Alpha"], ["11", "Bravo"], ["12", "Charlie"], ["13", "Delta"]]),
      agencyTemplatesCache: [
        { key: "manual", name: "Manual Group Selection", groups: [] },
        { key: "tpl-a", name: "A", groups: ["Alpha", "Bravo"] },
        { key: "tpl-b", name: "B", groups: ["Charlie", "delta"] },
      ],
      searchPortalGroups: async () => {},
      roleForUser: () => "Team Member",
      renderGroupChips() {},
      renderGroupsBox() {},
      fetchCalls: 0,
      fetch: async () => {
        ctx.fetchCalls += 1;
        return {};
      },
    });
    vm.runInContext(
      [
        "templateGroupIdsFor",
        "showPreviewGroups",
        "previewTemplateSelection",
        "mergeTemplateApplyGroupIds",
        "buildManualGroupIdsForSave",
        "paintLocalGroupSelection",
        "syncPickedGroupsToUi",
      ]
        .map(fnSource)
        .join("\n"),
      ctx
    );
    ctx.setEditBaseline();
    return ctx;
  }
  {
    const ctx = previewSandbox();
    ctx.templateApplySelect.value = "tpl-b";
    await ctx.previewTemplateSelection();
    assert.deepStrictEqual(
      Array.from(ctx.pickedGroupIds).sort(),
      ["12", "13", "99"],
      "preview shows the template's channels and keeps hidden groups"
    );
    assert.deepStrictEqual(ctx.selectedUser.groups.slice().sort(), ["12", "13", "99"]);
    assert.deepStrictEqual(ctx.changedEditKeys().sort(), ["groups", "template"]);
    assert.strictEqual(ctx.fetchCalls, 0, "preview does not save");

    // Picking another channel after the preview moves to Manual Group Selection.
    ctx.pickedGroupIds.add("10");
    ctx.syncPickedGroupsToUi();
    assert.strictEqual(ctx.templateApplySelect.value, "manual");

    // Back to the saved template: saved channels again, nothing pending.
    ctx.templateApplySelect.value = "tpl-a";
    await ctx.previewTemplateSelection();
    assert.deepStrictEqual(Array.from(ctx.pickedGroupIds).sort(), ["10", "11", "99"]);
    assert.deepStrictEqual(ctx.changedEditKeys(), []);
  }
  {
    // Manual keeps the current picks.
    const ctx = previewSandbox();
    ctx.templateApplySelect.value = "manual";
    await ctx.previewTemplateSelection();
    assert.deepStrictEqual(Array.from(ctx.pickedGroupIds).sort(), ["10", "11", "99"]);
    assert.deepStrictEqual(ctx.changedEditKeys(), ["template"]);
  }

  // Saving a template records its name on the user, so the table and the next open show it.
  {
    const applyTpl = fnSource("applyTemplateSelection");
    assert.match(applyTpl, /setSelectedUserTemplateName\(/);
    assert.match(applyTpl, /current_template: selectedUser\.current_template/);
    assert.match(applyTpl, /mergeTemplateApplyGroupIds\(lastConfirmedGroupIds/, "template save starts from the saved groups, not the preview");
    assert.match(fnSource("applyGroupsSelection"), /setSelectedUserTemplateName\("Manual Group Selection"\)/);
    assert.match(src, /templateApplySelect\.addEventListener\("change", \(\) => \{[\s\S]{0,400}previewTemplateSelection\(\);/);
  }

  console.log("usersEditApplyChanges tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
