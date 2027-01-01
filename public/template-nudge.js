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

  /** The suggestion text. Only edits to the template's groups reset its users, hence "may". */
  function message(n) {
    const remove = n.action === "remove";
    const verb = remove ? (n.users === 1 ? "no longer has" : "no longer have") : n.users === 1 ? "now has" : "now have";
    return (
      `${users(n.users)} on the "${n.template}" template (${n.agencyName}) ${verb} "${label(n.group)}", ` +
      `but the template ${remove ? "still includes it" : "doesn't include it"}. ` +
      `They may ${remove ? "get it back" : "lose it"} the next time the template's groups / channels are edited. ` +
      `${remove ? "Remove it from" : "Add it to"} the template too?`
    );
  }

  /** Renders the nudges a mass assign / unassign returned into `box`. */
  function render(box, nudges, onDone) {
    if (!box) return;
    box.replaceChildren(
      ...(nudges || []).map((n) =>
        row(
          n,
          message(n),
          onDone
        )
      )
    );
  }

  global.TemplateNudge = { render, message, updateTemplate, label, users };
})(window);
