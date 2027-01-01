/*
 * Appearance menu (per device, no backend).
 *
 * The Theme button in the sidebar footer opens a small menu: Dark / Light theme and a personal
 * accent colour from a preset list. Both are saved in localStorage:
 *   tak-portal-theme   "dark" | "light"
 *   tak-portal-accent  "#rrggbb" (absent = site default)
 * An inline script at the top of <body> (views/partials/header.ejs) applies the
 * saved values before first paint; this file builds the menu and keeps state.
 *
 * Public pages set data-theme-default-only="true": they keep the plain
 * Dark/Light toggle, store nothing, and ignore a saved accent.
 */
(function () {
  var THEME_KEY = "tak-portal-theme";
  var ACCENT_KEY = "tak-portal-accent";
  var DARK = "dark";
  var LIGHT = "light";
  // The site default (blue #1971c2) is the "Site Default" button, so it is
  // not repeated as a swatch.
  var SITE_DEFAULT_HEX = "#1971c2";
  // Eight plain, distinct colours (two rows of four). Coyote is the tan of
  // tactical gear; it reads well on dark and light and is not a status colour.
  var PRESETS = [
    { name: "Blue", hex: "#4263eb" },
    { name: "Green", hex: "#2f9e44" },
    { name: "Yellow", hex: "#fab005" },
    { name: "Orange", hex: "#e8590c" },
    { name: "Red", hex: "#e03131" },
    { name: "Purple", hex: "#7048e8" },
    { name: "Coyote", hex: "#a07c4f" },
    { name: "Grey", hex: "#5c636a" }
  ];
  var forceServerDefault = false;

  function readStore(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) {}
  }

  function getStoredTheme() {
    if (forceServerDefault) return null;
    var v = readStore(THEME_KEY);
    return v === DARK || v === LIGHT ? v : null;
  }

  function currentTheme() {
    return document.body.classList.contains("theme-light") ? LIGHT : DARK;
  }

  // Same rule as primaryButtonTextColor() in server.js.
  function textOn(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
    if (!m) return "";
    var n = parseInt(m[1], 16);
    var ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    var L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    return L > 0.179 ? "#14171a" : "#ffffff";
  }

  function rememberSiteAccent() {
    var b = document.body;
    if (b.dataset.siteBtn !== undefined) return;
    b.dataset.siteBtn = b.style.getPropertyValue("--btn").trim();
    b.dataset.siteBtnText = b.style.getPropertyValue("--btn-text").trim();
  }

  function getStoredAccent() {
    if (forceServerDefault) return null;
    var v = readStore(ACCENT_KEY);
    return /^#[0-9a-f]{6}$/i.test(v || "") ? v.toLowerCase() : null;
  }

  function applyAccent(hex) {
    var b = document.body;
    rememberSiteAccent();
    if (hex) {
      b.style.setProperty("--btn", hex);
      b.style.setProperty("--btn-text", textOn(hex));
    } else {
      if (b.dataset.siteBtn) b.style.setProperty("--btn", b.dataset.siteBtn);
      else b.style.removeProperty("--btn");
      if (b.dataset.siteBtnText) b.style.setProperty("--btn-text", b.dataset.siteBtnText);
      else b.style.removeProperty("--btn-text");
    }
  }

  function applyTheme(theme, persist) {
    if (theme !== DARK && theme !== LIGHT) theme = DARK;
    document.body.classList.remove("theme-dark", "theme-light", "theme-dark-blue");
    document.body.classList.add("theme-" + theme);
    if (persist && !forceServerDefault) writeStore(THEME_KEY, theme);

    var toggle = document.getElementById("themeToggle");
    if (toggle && forceServerDefault) {
      var label = theme === DARK ? "Switch to light mode" : "Switch to dark mode";
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("title", label);
    }
  }

  /* ---------- menu ---------- */

  var menu = null;
  var toggleBtn = null;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      node.setAttribute(k, attrs[k]);
    });
    if (text) node.textContent = text;
    return node;
  }

  function buildMenu() {
    menu = el("div", {
      id: "appearanceMenu",
      class: "appearance-menu",
      role: "dialog",
      "aria-label": "Appearance"
    });
    menu.hidden = true;

    menu.appendChild(el("div", { class: "appearance-menu__label", id: "appearanceThemeLabel" }, "Theme"));
    var seg = el("div", {
      class: "appearance-menu__seg",
      role: "radiogroup",
      "aria-labelledby": "appearanceThemeLabel"
    });
    [[DARK, "Dark"], [LIGHT, "Light"]].forEach(function (t) {
      var b = el("button", { type: "button", role: "radio", "data-theme": t[0] }, t[1]);
      b.addEventListener("click", function () {
        applyTheme(t[0], true);
        syncMenu();
      });
      seg.appendChild(b);
    });
    menu.appendChild(seg);

    menu.appendChild(el("div", { class: "appearance-menu__label", id: "appearanceAccentLabel" }, "Accent color"));
    var sw = el("div", {
      class: "appearance-menu__swatches",
      role: "radiogroup",
      "aria-labelledby": "appearanceAccentLabel"
    });
    PRESETS.forEach(function (p) {
      var b = el("button", {
        type: "button",
        role: "radio",
        class: "appearance-menu__swatch",
        "data-accent": p.hex,
        "aria-label": p.name,
        title: p.name,
        style: "--swatch:" + p.hex
      });
      b.addEventListener("click", function () {
        writeStore(ACCENT_KEY, p.hex);
        applyAccent(p.hex);
        syncMenu();
      });
      sw.appendChild(b);
    });
    menu.appendChild(sw);

    var reset = el("button", {
      type: "button",
      role: "radio",
      class: "appearance-menu__reset",
      "data-accent": ""
    });
    var siteHex = (document.body.dataset.siteBtn || "").toLowerCase() || SITE_DEFAULT_HEX;
    var siteName = siteHex === SITE_DEFAULT_HEX ? "Blue" : "";
    PRESETS.forEach(function (p) {
      if (p.hex === siteHex) siteName = p.name;
    });
    var dot = el("span", { class: "appearance-menu__reset-dot", "aria-hidden": "true" });
    dot.style.setProperty("--swatch", siteHex);
    reset.appendChild(dot);
    reset.appendChild(document.createTextNode(siteName ? "Site Default (" + siteName + ")" : "Site Default"));
    reset.addEventListener("click", function () {
      writeStore(ACCENT_KEY, null);
      applyAccent(null);
      syncMenu();
    });
    menu.appendChild(reset);

    // Inside the sidebar footer, so it opens right above the button and moves
    // with the phone drawer.
    (toggleBtn.closest(".nav-bottom") || document.body).appendChild(menu);
  }

  function syncMenu() {
    if (!menu) return;
    var theme = currentTheme();
    var accent = getStoredAccent() || "";
    menu.querySelectorAll("[data-theme]").forEach(function (b) {
      b.setAttribute("aria-checked", b.getAttribute("data-theme") === theme ? "true" : "false");
    });
    menu.querySelectorAll("[data-accent]").forEach(function (b) {
      b.setAttribute("aria-checked", b.getAttribute("data-accent") === accent ? "true" : "false");
    });
  }

  function openMenu() {
    syncMenu();
    menu.hidden = false;
    toggleBtn.setAttribute("aria-expanded", "true");
    var first = menu.querySelector('[aria-checked="true"]') || menu.querySelector("button");
    if (first) first.focus();
  }

  function closeMenu(returnFocus) {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    toggleBtn.setAttribute("aria-expanded", "false");
    if (returnFocus) toggleBtn.focus();
  }

  function init() {
    forceServerDefault =
      document.body &&
      document.body.dataset &&
      document.body.dataset.themeDefaultOnly === "true";

    applyTheme(getStoredTheme() || currentTheme(), false);
    applyAccent(getStoredAccent());

    toggleBtn = document.getElementById("themeToggle");
    if (!toggleBtn) return;

    if (forceServerDefault) {
      // Public pages: plain toggle, nothing saved.
      toggleBtn.addEventListener("click", function () {
        applyTheme(currentTheme() === DARK ? LIGHT : DARK, false);
      });
      return;
    }

    buildMenu();
    toggleBtn.setAttribute("aria-haspopup", "dialog");
    toggleBtn.setAttribute("aria-controls", "appearanceMenu");
    toggleBtn.setAttribute("aria-expanded", "false");

    toggleBtn.addEventListener("click", function () {
      if (menu.hidden) openMenu();
      else closeMenu(false);
    });
    document.addEventListener("click", function (e) {
      if (menu.hidden) return;
      if (menu.contains(e.target) || toggleBtn.contains(e.target)) return;
      closeMenu(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || menu.hidden) return;
      // Capture phase: Escape closes only this menu, not the phone drawer too.
      e.stopPropagation();
      closeMenu(true);
    }, true);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
