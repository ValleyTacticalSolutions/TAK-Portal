/**
 * Users page: Template Review notice and window (global admins).
 * One row per group / channel that differs. Every button names the exact change
 * and who it changes, so nothing has to be explained around it.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const notice = $("templateReviewNotice");
  const overlay = $("templateReviewOverlay");
  if (!notice || !overlay) return;

  const { label, users: userCount, updateTemplate } = window.TemplateNudge;
  const list = $("templateReviewList");
  const msg = $("templateReviewMsg");
  const warning = $("templateReviewWarn");
  const search = $("templateReviewSearch");
  const MANUAL = "Manual Group Selection";
  const BATCH = 50; // MAX_PER_REQUEST in templateReview.service.js

  let review = { count: 0, sections: [], channels: {} };
  let busy = false;
  let changed = false;

  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  }

  function setMsg(text, tone) {
    msg.textContent = text || "";
    msg.className = `msg ${tone || ""}`.trim();
  }

  async function getJson(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Request failed");
    return body;
  }

  function setNotice(count) {
    notice.hidden = !count;
    $("templateReviewNoticeText").textContent =
      count === 1 ? "1 User Doesn't Match Their Template" : `${count} Users Don't Match Their Template`;
  }

  const fullName = (u) => (u.name ? `${u.name} (${u.username})` : u.username);
  const capUsers = (n) => `${n} User${n === 1 ? "" : "s"}`;

  /** Server-made: { name without the agency abbreviation, full agency name }. */
  const channelOf = (group) => review.channels?.[group] || { name: label(group), agency: "" };
  const shortName = (group) => channelOf(group).name;
  /** For sentences: "Wildland" (City Fire Department). */
  const longName = (group) => {
    const { name, agency } = channelOf(group);
    return agency ? `"${name}" (${agency})` : `"${name}"`;
  };

  // Agency and template have an icon; a channel is the plain inset box.
  const SHAPES = {
    agency: ["Agency", "M4 21V4h10v17M14 9h6v12M2 21h20M7.5 8h3M7.5 12h3M7.5 16h3M17 13v.01M17 17v.01"],
    template: ["Template", "M4 4h16v5H4zM4 13h7v7H4zM15 13h5v7h-5z"],
  };

  function shape(kind) {
    const [name, d] = SHAPES[kind];
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const line = document.createElementNS(ns, "path");
    line.setAttribute("d", d);
    svg.append(line);
    const box = el("span", `templateReviewShape is-${kind}`, svg);
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", name);
    box.title = name;
    return box;
  }

  /** "Engine Crew" -> "Engine Crew Template", without doubling a name that already ends in it. */
  const templateTitle = (name) => (/\btemplate$/i.test(name) ? name : `${name} Template`);

  /** Button texts, used on the row and again in the warning. */
  const text = {
    addToTemplate: (group, template) => `Add ${shortName(group)} To ${templateTitle(template)}`,
    removeFromTemplate: (group, template) => `Remove ${shortName(group)} From ${templateTitle(template)}`,
    addToUsers: (group, users) => `Add ${shortName(group)} To ${capUsers(users.length)}`,
    removeFromUsers: (group, users) => `Remove ${shortName(group)} From ${capUsers(users.length)}`,
    newTemplate: (users) => `New Template For ${capUsers(users.length)}`,
    switchUsers: (users) => `Switch ${capUsers(users.length)} To ${switchTarget(users)}`,
  };

  /** Agency banner in the agency's color; the tile's icon goes dark on light colors. */
  function agencyHeading(section) {
    const heading = el("h3", "", shape("agency"), el("span", "", section.agencyName));
    const hex = section.agencyColor;
    if (hex) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      heading.style.setProperty("--agency", hex);
      heading.style.setProperty("--agency-icon", r * 0.299 + g * 0.587 + b * 0.114 > 160 ? "#15181c" : "#fff");
    }
    return heading;
  }

  /** One row per group / channel, biggest first: [{ group, users }]. */
  function rowsOf(section, side) {
    const rows = new Map();
    for (const user of section.users) {
      for (const group of user[side]) {
        if (!rows.has(group)) rows.set(group, []);
        rows.get(group).push(user);
      }
    }
    return [...rows]
      .map(([group, users]) => ({ group, users }))
      .sort((a, b) => b.users.length - a.users.length || a.group.localeCompare(b.group));
  }

  /** Manual, or the other template when everyone's groups already match it. */
  function switchTarget(users) {
    const names = new Set(users.map((u) => u.suggested));
    const [only] = names;
    return names.size === 1 && only !== MANUAL ? only : "Manual";
  }

  const ICONS = { "btn-accent": "+", caution: "⇄", danger: "−", create: "" };

  /** Icon plus caption. The icon is decoration, so screen readers skip it. */
  function captionNodes(caption, tone) {
    const icon = el("span", "templateReviewIcon", ICONS[tone] || shape("template"));
    icon.setAttribute("aria-hidden", "true");
    return [icon, el("span", "", caption)];
  }

  function button(caption, tone, onClick) {
    const btn = el("button", `btn ${tone}`, ...captionNodes(caption, tone));
    btn.type = "button";
    btn.onclick = onClick;
    return btn;
  }

  /** Names in a grid, sorted, one person per cell. */
  function namesNode(users) {
    const sorted = [...users].sort((a, b) =>
      (a.name || a.username).localeCompare(b.name || b.username, undefined, { numeric: true, sensitivity: "base" }) ||
      a.username.localeCompare(b.username, undefined, { numeric: true })
    );
    return el(
      "ul",
      "templateReviewNames",
      ...sorted.map((u) => {
        const item = el("li", "", el("span", "templateReviewPerson", u.name || u.username));
        if (u.name) item.append(el("span", "templateReviewUsername", u.username));
        item.title = fullName(u);
        return item;
      })
    );
  }

  /** `state`: who it is about, e.g. "15 of 120 Users Are Missing A Group / Channel" (of everyone on the template). `agency`: the channel's owner, when it is another agency. */
  function rowNode(title, users, state, showNames, buttons, { agency = "" } = {}) {
    const names = namesNode(users);
    const who = el("button", "templateReviewWho", state);
    who.type = "button";
    who.title = "Show names";
    const show = (on) => {
      names.hidden = !on;
      who.setAttribute("aria-expanded", String(on));
    };
    who.onclick = () => show(names.hidden);
    show(showNames);
    return el(
      "div",
      "templateReviewRow",
      el(
        "div",
        "templateReviewGroup",
        el("strong", "", agency ? `${title} (${agency})` : title),
        who
      ),
      names,
      el("div", "templateReviewButtons", ...buttons)
    );
  }

  const switchButton = (users) =>
    button(text.switchUsers(users), "caution", () => switchUsers(users));

  function render() {
    const q = search.value.trim().toLowerCase();
    const hit = (text) => text.toLowerCase().includes(q);
    const cards = new Map(); // one per agency, templates inside
    let rowCount = 0;
    for (const section of review.sections) {
      const sectionHit = hit(`${section.template} ${section.agencyName}`);
      const userHit = (users) => users.some((u) => hit(fullName(u)));
      const card = el("div", "templateReviewTemplate", el("h4", "", shape("template"), templateTitle(section.template)));
      const addRows = (state, rows, buttonsFor) => {
        rowCount += rows.length;
        const shown = rows.filter((r) => sectionHit || hit(`${label(r.group)} ${channelOf(r.group).agency}`) || userHit(r.users));
        if (!shown.length) return;
        card.append(
          ...shown.map((r) =>
            rowNode(
              shortName(r.group),
              r.users,
              state(r.users.length),
              !!q && !sectionHit && userHit(r.users),
              buttonsFor(r),
              { agency: channelOf(r.group).agency === section.agencyName ? "" : channelOf(r.group).agency }
            )
          )
        );
      };
      if (section.kind === "unknown") {
        addRows((n) => `${capUsers(n)} ${n === 1 ? "Is" : "Are"} On A Deleted Template`, [{ group: section.template, users: section.users }], (r) => [
          ...(section.common.groups.length
            ? [button(text.newTemplate(r.users), "create", () => newTemplate(section, r, "", ""))]
            : []),
          switchButton(r.users),
        ]);
      } else {
        addRows((n) => `${n} of ${capUsers(section.total)} ${n === 1 ? "Has" : "Have"} An Extra Group / Channel`, rowsOf(section, "extra"), (r) => [
          button(text.addToTemplate(r.group, section.template), "btn-accent", () => changeTemplate("add", section, r)),
          button(text.newTemplate(r.users), "create", () => newTemplate(section, r, r.group, "extra")),
          button(text.removeFromUsers(r.group, r.users), "danger", () => changeUsers("remove", section, r)),
          switchButton(r.users),
        ]);
        addRows((n) => `${n} of ${capUsers(section.total)} ${n === 1 ? "Is" : "Are"} Missing A Group / Channel`, rowsOf(section, "missing"), (r) => [
          button(text.addToUsers(r.group, r.users), "btn-accent", () => changeUsers("add", section, r)),
          button(text.newTemplate(r.users), "create", () => newTemplate(section, r, r.group, "missing")),
          button(text.removeFromTemplate(r.group, section.template), "danger", () => changeTemplate("remove", section, r)),
          switchButton(r.users),
        ]);
      }
      if (card.children.length < 2) continue;
      if (!cards.has(section.agency)) {
        cards.set(section.agency, el("section", "templateReviewCard", agencyHeading(section)));
      }
      cards.get(section.agency).append(card);
    }
    search.hidden = !q && rowCount <= 8;
    list.replaceChildren(
      ...(cards.size
        ? cards.values()
        : [el("p", "templateReviewEmpty", q ? "No matches." : "All done. Everyone matches their template.")])
    );
  }

  async function load() {
    review = await getJson("/api/users/template-review");
    setNotice(review.count);
    render();
  }

  /** Runs one fix with everything else disabled, then reloads the list. */
  async function run(work) {
    if (busy) return;
    busy = true;
    for (const b of list.querySelectorAll("button")) b.disabled = true;
    setMsg("Working...", "progress");
    msg.scrollIntoView({ block: "center" });
    let text = "";
    let ok = true;
    try {
      ({ text, ok } = await work());
    } catch (err) {
      text = err?.message || "Request failed";
      ok = false;
    }
    changed = true;
    busy = false;
    try {
      await load();
    } catch (err) {
      text = `${text} ${err.message}`;
      ok = false;
      render();
    }
    setMsg(text, ok ? "ok" : "bad");
  }

  let answer = null;

  /**
   * Warning before every change. facts: [who, what happens to them, changes?].
   * The title names the full change, so `go` can stay short.
   * name: { value, taken } asks for a new template's name; resolves to it.
   */
  function warn({ caption, tone, facts, go, note = "", name = null }) {
    $("templateReviewWarnTitle").textContent = `${caption}?`;
    const icon = $("templateReviewWarnIcon");
    icon.replaceChildren(ICONS[tone] || shape("template"));
    icon.className = `is-${tone}`;
    $("templateReviewWarnFacts").replaceChildren(
      ...facts.map(([who, what, changes]) =>
        el("li", changes ? "" : "is-same", el("strong", "", who), el("span", "", what))
      )
    );
    $("templateReviewWarnNote").textContent = note;
    const btn = $("templateReviewWarnGo");
    btn.textContent = go;
    btn.className = `btn ${tone}`;
    warning.style.display = "flex";
    const input = $("templateReviewWarnName");
    const error = $("templateReviewWarnError");
    $("templateReviewWarnField").hidden = !name;
    const check = () => {
      const value = input.value.trim().toLowerCase();
      const used = !!name && [...name.taken, MANUAL].some((t) => t.toLowerCase() === value);
      error.textContent = used ? "That name is already used." : "";
      btn.disabled = !!name && (!value || used);
    };
    input.value = name?.value || "";
    input.oninput = check;
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !btn.disabled) answer?.(true);
    };
    check();
    (name ? input : $("templateReviewWarnCancel")).focus();
    return new Promise((resolve) => {
      answer = (yes) => {
        answer = null;
        warning.style.display = "none";
        resolve(yes && name ? input.value.trim() : yes);
      };
    });
  }

  /** Whether `n` people whose groups / channels change get the "updated" email. */
  function emailNote(n) {
    if (!n) return "No one will be emailed.";
    if (!review.emailsOn) return `${n === 1 ? "This user" : "These users"} will not be emailed. Group / channel change emails are off in Settings.`;
    return `${userCount(n)} will be emailed that their groups / channels were updated.`;
  }

  function changeUsers(verb, section, { group, users }) {
    const add = verb === "add";
    const template = [templateTitle(section.template), "No change", false];
    return applyToUsers({ action: "reset", group }, users, {
      caption: add ? text.addToUsers(group, users) : text.removeFromUsers(group, users),
      tone: add ? "btn-accent" : "danger",
      facts: [
        [capUsers(users.length), `${add ? "Get" : "Lose"} ${longName(group)} in TAK`, true],
        template,
      ],
      go: add ? "Add" : "Remove",
      note: emailNote(users.length),
    });
  }

  function switchUsers(users) {
    const target = switchTarget(users);
    const other = target === "Manual" ? users.filter((u) => u.suggested !== MANUAL).length : 0;
    const facts = [["Groups / Channels", "No change, they keep what they have", false]];
    if (target !== "Manual") {
      facts.unshift([capUsers(users.length), `Move to the ${target} template and get its future changes`, true]);
    } else {
      if (other) facts.unshift([capUsers(other), "Move to another template they already match", true]);
      if (users.length > other) {
        facts.unshift([capUsers(users.length - other), "Come off the template and stop getting its changes", true]);
      }
    }
    return applyToUsers({ action: "relabel" }, users, {
      caption: text.switchUsers(users),
      tone: "caution",
      facts,
      go: "Switch",
      note: emailNote(0),
    });
  }

  /** r.group null: their template was deleted, so it is built from what they have. */
  async function newTemplate(section, { users }, group, side) {
    if (busy) return;
    const list = (groups) => groups.map(shortName).join(", ");
    const different = group
      ? users.filter((u) => u.extra.length + u.missing.length > 1).length
      : users.length - section.common.count;
    const facts = [
      [
        "New Template",
        group
          ? `Same as ${section.template}, ${side === "extra" ? "plus" : "without"} ${longName(group)}`
          : `What most of them have: ${list(section.common.groups)}`,
        true,
      ],
      [capUsers(users.length), "Move to it and get its future changes", true],
    ];
    if (different) facts.push([capUsers(different), "Have other differences too, so they stay on this list", true]);
    facts.push(["Groups / Channels", "No change, they keep what they have", false]);
    const name = await warn({
      caption: text.newTemplate(users),
      tone: "create",
      facts,
      go: "Create",
      note: emailNote(0),
      name: { value: group ? "" : section.template, taken: section.templateNames },
    });
    if (!name) return;
    return run(async () => {
      const out = await getJson("/api/users/template-review/new-template", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agency: section.agency,
          template: section.template,
          name,
          group,
          items: users.map((u) => ({ id: u.id, signature: u.signature })),
        }),
      });
      const done = resultText(out.updated, out.skipped, out.failed);
      return { text: `Template "${name}" created. ${done}`, ok: !out.failed.length };
    });
  }

  function resultText(updated, skipped, failed) {
    const parts = [`${userCount(updated)} updated.`];
    if (skipped) parts.push(`${userCount(skipped)} skipped because something changed since you opened this list.`);
    if (failed.length) {
      const first = failed.slice(0, 5).map((f) => `${f.username} (${f.error})`).join(", ");
      parts.push(`Failed: ${first}${failed.length > 5 ? ` and ${failed.length - 5} more` : ""}.`);
    }
    return parts.join(" ");
  }

  async function applyToUsers(change, users, warningText) {
    if (busy || !(await warn(warningText))) return;
    return run(async () => {
      let updated = 0;
      let skipped = 0;
      const failed = [];
      let stopped = "";
      try {
        for (let i = 0; i < users.length; i += BATCH) {
          setMsg(`Working... ${i} of ${users.length}`, "progress");
          const out = await getJson("/api/users/template-review/apply", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...change,
              items: users.slice(i, i + BATCH).map((u) => ({ id: u.id, signature: u.signature })),
            }),
          });
          updated += out.updated;
          skipped += out.skipped;
          failed.push(...out.failed);
        }
      } catch (err) {
        stopped = err.message || "Request failed";
      }
      const parts = [resultText(updated, skipped, failed)];
      if (stopped) parts.push(`Stopped: ${stopped}`);
      return { text: parts.join(" "), ok: !stopped && !failed.length };
    });
  }

  async function changeTemplate(action, section, { group, users }) {
    const name = longName(group);
    const add = action === "add";
    // Everyone else on the template is who notices.
    const others = Math.max(0, section.total - users.length);
    const facts = [];
    if (others) facts.push([capUsers(others), `${add ? "Get" : "Lose"} ${name} in TAK`, true]);
    facts.push(["New Users", add ? "Get it when put on this template" : "Will not get it from this template", true]);
    facts.push([capUsers(users.length), add ? "No change, they already have it" : "No change, they already don't have it", false]);
    const caption = add ? text.addToTemplate(group, section.template) : text.removeFromTemplate(group, section.template);
    const confirmed = await (busy
      ? false
      : warn({
          caption,
          tone: add ? "btn-accent" : "danger",
          facts,
          go: add ? "Add" : "Remove",
          note: emailNote(others),
        }));
    if (!confirmed) return;
    return run(async () => {
      await updateTemplate({ action, group, agency: section.agency, template: section.template });
      return {
        text: `${name} ${action === "add" ? "added to" : "removed from"} template "${section.template}".`,
        ok: true,
      };
    });
  }

  async function open() {
    overlay.style.display = "flex";
    changed = false;
    search.value = "";
    search.hidden = true;
    setMsg("");
    list.replaceChildren(el("p", "templateReviewEmpty", "Comparing users with their templates..."));
    $("templateReviewCloseBtn").focus();
    try {
      await load();
    } catch (err) {
      list.replaceChildren();
      setMsg(err.message || "Failed to load", "bad");
    }
  }

  function close() {
    if (busy) return;
    overlay.style.display = "none";
    if (changed && typeof window.loadAllUsers === "function") window.loadAllUsers();
    if (!notice.hidden) notice.focus();
  }

  notice.onclick = open;
  $("templateReviewCloseBtn").onclick = close;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (answer) answer(false);
    else if (overlay.style.display !== "none") close();
  });
  $("templateReviewWarnGo").onclick = () => answer?.(true);
  $("templateReviewWarnCancel").onclick = () => answer?.(false);
  warning.addEventListener("click", (e) => {
    if (e.target === warning) answer?.(false);
  });
  search.oninput = render;

  getJson("/api/users/template-review?summary=1")
    .then((out) => setNotice(Number(out.count) || 0))
    .catch(() => {});
})();
