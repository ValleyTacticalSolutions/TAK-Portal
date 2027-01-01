/**
 * Templates page: "Suggest Templates" button and window. Nothing is looked up
 * or shown until it is clicked. Dismissed suggestions wait behind "Show
 * Dismissed"; showing them lasts until the window closes and affects nobody else.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const overlay = $("templateSuggestions");
  const opener = $("suggestTemplatesBtn");
  if (!overlay || !opener) return;
  const showDismissed = $("templateSuggestionsDismissed");
  const hint = $("templateSuggestionsHint");
  const list = $("templateSuggestionsList");
  const msg = $("templateSuggestionsMsg");
  let suggestions = [];
  let busy = false;
  let withDismissed = false;

  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  }

  function button(caption, className, onClick) {
    const btn = el("button", className, caption);
    btn.type = "button";
    btn.onclick = onClick;
    return btn;
  }

  function setMsg(text, tone) {
    msg.textContent = text || "";
    msg.className = `msg ${tone || ""}`.trim();
  }

  async function request(url, body) {
    const res = await fetch(url, body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "Request failed");
    return out;
  }

  function suggestionNode(s) {
    const heading = el("h3", "", s.agencyName);
    if (s.agencyColor) heading.style.setProperty("--agency", s.agencyColor);

    // Everyone starts ticked; unticked people stay on Manual.
    const boxes = s.users.map((u) => {
      const box = el("input");
      box.type = "checkbox";
      box.checked = true;
      box.value = u.id;
      box.onchange = () => update();
      return box;
    });
    const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const toggleAll = button("", "btn", () => {
      const on = picked().length < boxes.length;
      for (const b of boxes) b.checked = on;
      update();
    });
    const names = el(
      "div",
      "templateSuggestionPeople",
      el(
        "ul",
        "templateSuggestionNames",
        ...s.users.map((u, i) => el("li", "", el("label", "", boxes[i], el("span", "", u.name ? `${u.name} (${u.username})` : u.username))))
      ),
      toggleAll
    );
    names.hidden = true;
    const count = s.channels.length;
    const choose = button("Choose Users", "templateSuggestionWho", () => {
      names.hidden = !names.hidden;
      choose.setAttribute("aria-expanded", String(!names.hidden));
    });
    choose.setAttribute("aria-expanded", "false");
    const who = el(
      "div",
      "templateSuggestionCount",
      el("span", "", `${s.users.length} users have the same ${count === 1 ? "group / channel" : `${count} groups / channels`}`),
      choose
    );

    const input = el("input");
    input.placeholder = "Name this template";
    input.maxLength = 100;
    input.setAttribute("aria-label", `Template name for ${s.agencyName}`);
    const create = button("", "btn create", () => act(s, () => createTemplate(s, input.value.trim(), picked())));
    const update = () => {
      const n = picked().length;
      create.textContent = `Create For ${n} User${n === 1 ? "" : "s"}`;
      toggleAll.textContent = n < boxes.length ? "Select All" : "Select None";
      const used = s.templateNames.some((t) => t.toLowerCase() === input.value.trim().toLowerCase());
      input.setCustomValidity(used ? "That name is already used." : "");
      create.disabled = !input.value.trim() || used || !n;
      return used;
    };
    update();
    input.oninput = () => {
      if (update()) input.reportValidity();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !create.disabled) create.click();
    };

    return el(
      "section",
      "templateSuggestion",
      heading,
      el(
        "div",
        "templateSuggestionBody",
        who,
        names,
        el("ul", "templateSuggestionChannels", ...s.channels.map((c) => el("li", "", c))),
        el("div", "templateSuggestionActions", input, create, ...(s.dismissed ? [] : [button("Dismiss", "btn", () => act(s, () => dismiss(s)))]))
      )
    );
  }

  function render() {
    const shown = suggestions.filter((s) => withDismissed || !s.dismissed);
    const hidden = suggestions.length - shown.length;
    list.replaceChildren(
      ...(shown.length
        ? shown.map(suggestionNode)
        : [el("p", "templateReviewEmpty", hidden ? "No new suggestions." : "Good news... YOUR SERVER IS HEALTHY!  We have no suggestions. A suggestion needs at least 3 users on Manual in a single agency with the same groups / channels.")])
    );
    hint.hidden = !shown.length;
    showDismissed.hidden = !hidden;
    showDismissed.textContent = `Show Dismissed (${hidden})`;
  }

  /** One action at a time. */
  async function act(s, work) {
    if (busy) return;
    busy = true;
    const buttons = [...list.querySelectorAll("button, input")].filter((b) => !b.disabled);
    for (const b of buttons) b.disabled = true;
    setMsg("Working...", "progress");
    try {
      const done = await work();
      if (done.remove) suggestions = suggestions.filter((x) => x !== s);
      render();
      setMsg(done.text, done.ok ? "ok" : "bad");
    } catch (err) {
      for (const b of buttons) b.disabled = false;
      setMsg(err.message || "Request failed", "bad");
    } finally {
      busy = false;
    }
  }

  async function createTemplate(s, name, userIds) {
    const out = await request("/api/templates/suggestions/create", { key: s.key, name, userIds });
    for (const x of suggestions) if (x.agencyName === s.agencyName) x.templateNames.push(name);
    if (typeof window.loadTemplates === "function") Promise.resolve(window.loadTemplates()).catch(() => {});
    const failed = out.failed.length ? ` Failed: ${out.failed.slice(0, 5).map((f) => f.username).join(", ")}.` : "";
    const skipped = out.skipped ? ` ${out.skipped} skipped because something changed.` : "";
    return { text: `Template "${name}" created. ${out.updated} user${out.updated === 1 ? "" : "s"} moved to it.${skipped}${failed}`, ok: !failed, remove: true };
  }

  async function dismiss(s) {
    await request("/api/templates/suggestions/dismiss", { key: s.key });
    s.dismissed = true;
    return { text: "Dismissed.", ok: true };
  }

  async function open() {
    overlay.style.display = "flex";
    withDismissed = false;
    suggestions = [];
    hint.hidden = showDismissed.hidden = true;
    setMsg("");
    list.replaceChildren(el("p", "templateReviewEmpty", "Looking for users with the same groups / channels..."));
    $("templateSuggestionsClose").focus();
    try {
      suggestions = (await request("/api/templates/suggestions")).suggestions;
      render();
    } catch (err) {
      list.replaceChildren();
      setMsg(err.message || "Failed to find suggestions", "bad");
    }
  }

  function close() {
    if (busy) return;
    overlay.style.display = "none";
    opener.focus();
  }

  opener.onclick = open;
  showDismissed.onclick = () => {
    withDismissed = true;
    setMsg("");
    render();
  };
  $("templateSuggestionsClose").onclick = close;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.style.display !== "none") close();
  });
})();
