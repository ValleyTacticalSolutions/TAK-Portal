/* Settings > Supported TAK Clients > Android > Video Streaming / ICU (#251):
   Off / Selected / All, then global and per-agency streams in their own modal. */
(function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  function setMsg(el, text, ok) {
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("ok", !!ok && !!text);
    el.classList.toggle("bad", !ok && !!text);
  }

  async function api(method, url, body) {
    const opts = {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
    };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || "Request failed (" + res.status + ")");
    }
    return data;
  }

  const section = document.querySelector("[data-video-stream-section]");
  const cfgOverlay = $("videoStreamConfigOverlay");
  const cfgBtn = $("videoStreamSettingsOpenBtn");
  const statusEl = $("videoStreamSettingsStatus");
  if (!section || !cfgOverlay || !cfgBtn) return;
  const modeGroup = section.querySelector("[data-video-stream-mode]");
  const configureRow = section.querySelector("[data-video-stream-configure]");

  function readJson(id, fallback) {
    try {
      const el = $(id);
      const v = JSON.parse((el && el.textContent) || "null");
      return v == null ? fallback : v;
    } catch (_) {
      return fallback;
    }
  }
  let summary = readJson("videoStreamSummaryJson", { mode: "false", globalOn: false, agencies: [] });
  const agencyNames = {};
  (readJson("allowedClientAgencyOptions", []) || []).forEach((a) => {
    if (a && a.suffix) agencyNames[String(a.suffix).toLowerCase()] = a.name || a.suffix;
  });

  const form = $("videoStreamConfigForm");
  const scopeSel = $("videoStreamScope");
  const scopeNote = $("videoStreamScopeNote");
  const enabledEl = $("videoStreamEnabled");
  const protocolEl = $("videoStreamProtocol");
  const addressEl = $("videoStreamAddress");
  const portEl = $("videoStreamPort");
  const userEl = $("videoStreamUsername");
  const passEl = $("videoStreamPassword");
  const clearRow = $("videoStreamClearPasswordRow");
  const clearEl = $("videoStreamClearPassword");
  const useGlobalBtn = $("videoStreamUseGlobalBtn");
  const saveBtn = $("videoStreamSaveBtn");
  const cfgMsg = $("videoStreamConfigMsg");
  const DEFAULT_PORTS = { rtsp: "8554", rtmp: "1935", srt: "8890" };
  let view = { scopes: [], configs: {}, globalConfigured: false };

  // Red/green on-off pill for "Show Video Stream QR" on the chosen scope.
  function setEnabled(on) {
    enabledEl.classList.toggle("is-on", !!on);
    enabledEl.classList.toggle("is-off", !on);
    enabledEl.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function isEnabled() {
    return enabledEl.classList.contains("is-on");
  }
  enabledEl.addEventListener("click", (e) => {
    e.preventDefault();
    setEnabled(!isEnabled());
  });

  // Opens over the Supported TAK Clients modal, which keeps the body scroll lock.
  function openCfg() {
    cfgOverlay.style.display = "flex";
    cfgOverlay.setAttribute("aria-hidden", "false");
  }
  function closeCfg() {
    cfgOverlay.style.display = "none";
    cfgOverlay.setAttribute("aria-hidden", "true");
    cfgBtn.focus();
  }
  function isOpen() {
    return cfgOverlay.style.display !== "none";
  }
  $("videoStreamConfigCloseBtn").addEventListener("click", closeCfg);
  let downOnOverlay = false;
  cfgOverlay.addEventListener("mousedown", (e) => {
    downOnOverlay = e.target === cfgOverlay;
  });
  cfgOverlay.addEventListener("click", (e) => {
    if (e.target === cfgOverlay && downOnOverlay) closeCfg();
    downOnOverlay = false;
  });
  // Escape closes this modal only, not the settings modal under it.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !isOpen()) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      closeCfg();
    },
    true
  );

  function currentMode() {
    return section.getAttribute("data-mode") || "false";
  }

  function isLive(cfg) {
    return !!(cfg && cfg.enabled && cfg.address);
  }

  // One short line under the toggle: which streams users get in this mode.
  function renderStatus() {
    const mode = currentMode();
    const agencies = Array.isArray(summary.agencies) ? summary.agencies : [];
    let text = "";
    let warn = false;
    if (mode === "selected") {
      text = agencies.length ? agencies.map((s) => agencyNames[s] || s).join(", ") : "No Agency Streams Yet";
      warn = !agencies.length;
    } else if (mode === "true") {
      text = summary.globalOn ? "Global Stream Set" : "Global Stream Not Set";
      warn = !summary.globalOn && !agencies.length;
      if (agencies.length) text += " · " + agencies.length + (agencies.length === 1 ? " Agency Override" : " Agency Overrides");
    }
    statusEl.textContent = text;
    statusEl.classList.toggle("is-warning", warn);
  }

  function summaryFromView() {
    const configs = view.configs || {};
    summary = {
      mode: view.mode || currentMode(),
      globalOn: !!view.globalConfigured,
      agencies: Object.keys(configs)
        .filter((k) => k.indexOf("agency:") === 0 && isLive(configs[k]))
        .map((k) => k.slice("agency:".length))
        .sort(),
    };
    renderStatus();
  }

  function paintMode(mode) {
    section.setAttribute("data-mode", mode);
    [].forEach.call(modeGroup.querySelectorAll("[data-video-stream-mode-value]"), (btn) => {
      const on = btn.getAttribute("data-video-stream-mode-value") === mode;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
    });
    configureRow.hidden = mode === "false";
    renderStatus();
  }

  let modeSaving = false;
  async function setMode(mode) {
    const prev = currentMode();
    if (mode === prev || modeSaving) return;
    modeSaving = true;
    paintMode(mode);
    try {
      await api("PUT", "/api/setup-my-device/video-stream/admin/mode", { mode });
    } catch (err) {
      paintMode(prev);
      if (!configureRow.hidden) {
        statusEl.textContent = err.message;
        statusEl.classList.add("is-warning");
      } else {
        window.alert(err.message);
      }
    } finally {
      modeSaving = false;
    }
  }

  modeGroup.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest && e.target.closest("[data-video-stream-mode-value]");
    if (!btn || btn.disabled) return;
    e.preventDefault();
    setMode(btn.getAttribute("data-video-stream-mode-value"));
  });
  // Arrow keys move between Off / Selected / All (radio group), like the client rows.
  modeGroup.addEventListener("keydown", (e) => {
    const btn = e.target && e.target.closest && e.target.closest("[data-video-stream-mode-value]");
    if (!btn) return;
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    const btns = [].slice.call(modeGroup.querySelectorAll("[data-video-stream-mode-value]"));
    const idx = btns.indexOf(btn);
    if (idx < 0) return;
    e.preventDefault();
    const next = btns[(idx + dir + btns.length) % btns.length];
    next.focus();
    next.click();
  });
  renderStatus();

  function fillForm() {
    const scope = scopeSel.value;
    const cfg = view.configs[scope] || null;
    const isAgency = scope.indexOf("agency:") === 0;
    const selectedMode = currentMode() === "selected";
    // A new stream starts switched on: picking Selected / All already said who should see it.
    setEnabled(cfg ? !!cfg.enabled : true);
    protocolEl.value = (cfg && cfg.protocol) || "rtsp";
    addressEl.value = (cfg && cfg.address) || "";
    portEl.value = cfg && cfg.port ? String(cfg.port) : "";
    portEl.placeholder = DEFAULT_PORTS[protocolEl.value] || "";
    userEl.value = (cfg && cfg.username) || "";
    passEl.value = "";
    passEl.placeholder = cfg && cfg.hasPassword ? "Saved" : "";
    clearEl.checked = false;
    clearRow.style.display = cfg && cfg.hasPassword ? "" : "none";
    useGlobalBtn.style.display = isAgency && cfg ? "" : "none";
    useGlobalBtn.textContent = selectedMode ? "Remove Stream" : "Use Global";
    if (selectedMode) {
      scopeNote.textContent = cfg ? "" : "Not Set";
    } else if (isAgency && !cfg) {
      scopeNote.textContent = view.globalConfigured ? "Using Global" : "Not Set";
    } else if (isAgency) {
      scopeNote.textContent = "Overrides Global";
    } else {
      scopeNote.textContent = "";
    }
    setMsg(cfgMsg, "", true);
  }

  async function loadView(keepScope) {
    view = await api("GET", "/api/setup-my-device/video-stream/admin");
    const prev = keepScope || scopeSel.value;
    // Selected: agencies only (the global stream doesn't apply). All: Global first, then agencies.
    const scopes = (view.scopes || []).filter((s) => currentMode() !== "selected" || s.scope !== "global");
    scopeSel.textContent = "";
    scopes.forEach((s) => {
      const o = document.createElement("option");
      o.value = s.scope;
      o.textContent = s.label + (isLive(view.configs[s.scope]) ? " (On)" : "");
      scopeSel.appendChild(o);
    });
    if (prev && scopes.some((s) => s.scope === prev)) scopeSel.value = prev;
    fillForm();
    summaryFromView();
  }

  cfgBtn.addEventListener("click", async () => {
    openCfg();
    setMsg(cfgMsg, "Loading…", true);
    try {
      await loadView();
      if (!scopeSel.options.length) setMsg(cfgMsg, "No agencies to configure.", false);
    } catch (err) {
      setMsg(cfgMsg, err.message, false);
    }
  });

  scopeSel.addEventListener("change", fillForm);
  protocolEl.addEventListener("change", () => {
    portEl.placeholder = DEFAULT_PORTS[protocolEl.value] || "";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const scope = scopeSel.value;
    if (!scope) return;
    saveBtn.disabled = true;
    setMsg(cfgMsg, "Saving…", true);
    try {
      await api("PUT", "/api/setup-my-device/video-stream/admin", {
        scope,
        enabled: isEnabled(),
        protocol: protocolEl.value,
        address: addressEl.value.trim(),
        port: portEl.value.trim(),
        username: userEl.value,
        password: passEl.value,
        clearPassword: clearEl.checked,
      });
      await loadView(scope);
      setMsg(cfgMsg, "Saved.", true);
    } catch (err) {
      setMsg(cfgMsg, err.message, false);
    } finally {
      saveBtn.disabled = false;
    }
  });

  useGlobalBtn.addEventListener("click", async () => {
    const scope = scopeSel.value;
    if (!scope || scope.indexOf("agency:") !== 0) return;
    useGlobalBtn.disabled = true;
    try {
      await api("DELETE", "/api/setup-my-device/video-stream/admin", { scope });
      await loadView(scope);
      setMsg(cfgMsg, currentMode() === "selected" ? "Removed." : "Using Global.", true);
    } catch (err) {
      setMsg(cfgMsg, err.message, false);
    } finally {
      useGlobalBtn.disabled = false;
    }
  });
})();
