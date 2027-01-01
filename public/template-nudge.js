/**
 * "Update the template instead" suggestions, shared by Groups / Channels (after a
 * mass assign / unassign) and Template Review. See templateReview.service.js.
 */
(function (global) {
  "use strict";

  const label = (group) => String(group || "").replace(/^tak_/i, "");
  const users = (n) => `${n} user${n === 1 ? "" : "s"}`;

  function confirmUpdate({ action, group, template, total }) {
    const remove = action === "remove";
    return confirm(
      `${remove ? "Remove" : "Add"} "${label(group)}" ${remove ? "from" : "to"} template "${template}"?\n\n` +
        `Everyone on this template (${users(total)}) ${remove ? "loses" : "gets"} this group / channel.`
    );
  }

  /** Adds or removes one group on one template, for everyone on it. Throws when it didn't change. */
  async function updateTemplate({ action, group, agency, template }) {
    // Template indexes shift when one is deleted, so look it up right before use.
    const listRes = await fetch("/api/templates");
    const list = await listRes.json();
    if (!listRes.ok) throw new Error(list.error || "Failed to load templates");
    const hit = list.find(
      (t) => String(t.name || "").trim() === template && String(t.agencySuffix || "").trim().toLowerCase() === agency
    );
    if (!hit) throw new Error("That template no longer exists.");
    const res = await fetch("/api/templates/bulk-group-update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, groupName: group, templateIndices: [hit._index] }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || "Template update failed");
    if (!out.updated) {
      throw new Error(
        action === "remove"
          ? "Template not changed. A template needs at least one group / channel."
          : "Template not changed. It may already have this group / channel."
      );
    }
  }

  /** One suggestion row: text + button. onDone runs after the template was updated. */
  function row(nudge, text, onDone) {
    const el = document.createElement("div");
    el.className = "templateNudge";
    const p = document.createElement("span");
    p.className = "templateNudgeText";
    p.textContent = text;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = nudge.action === "remove" ? "Remove From Template" : "Add To Template";
    btn.onclick = async () => {
      if (!confirmUpdate(nudge)) return;
      btn.disabled = true;
      try {
        await updateTemplate(nudge);
        p.textContent = `Template "${nudge.template}" updated.`;
        btn.remove();
        if (onDone) await onDone();
        return;
      } catch (err) {
        p.textContent = err?.message || "Template update failed";
      }
      btn.disabled = false;
    };
    el.append(p, btn);
    return el;
  }

  /** Renders the nudges a mass assign / unassign returned into `box`. */
  function render(box, nudges, onDone) {
    if (!box) return;
    box.replaceChildren(
      ...(nudges || []).map((n) =>
        row(
          n,
          n.action === "remove"
            ? `${users(n.users)} on template "${n.template}" (${n.agencyName}) no longer have this, but the template does. They get it back when the template is edited. Remove it from the template too?`
            : `${users(n.users)} on template "${n.template}" (${n.agencyName}) now have this, but the template doesn't. They lose it when the template is edited. Add it to the template too?`,
          onDone
        )
      )
    );
  }

  global.TemplateNudge = { render, updateTemplate, label, users };
})(window);
