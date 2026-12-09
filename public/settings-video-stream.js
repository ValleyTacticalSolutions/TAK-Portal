/* Settings > Supported TAK Clients > Android > Video Streaming / ICU (#251):
   Off / Selected (with an agency dropdown) / All, then global and per-agency
   streams in their own modal. A stream is on when its Server Address is filled. */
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
  const agenciesBox = section.querySelector("[data-video-stream-agencies]");
  const agenciesEmpty = section.querySelector("[data-video-stream-agencies-empty]");

  function readJson(id, fallback) {
    try {
      const el = $(id);
      const v = JSON.parse((el && el.textContent) || "null");
      return v == null ? fallback : v;
    } catch (_) {
      return fallback;
    }
  }
  let summary = readJson("videoStreamSummaryJson", { mode: "false", selectedAgencies: [], globalOn: false, agencies: [] });
  let selectedAgencies = Array.isArray(summary.selectedAgencies) ? summary.selectedAgencies.slice() : [];
  const agencyOptions = (readJson("allowedClientAgencyOptions", []) || [])
    .filter((a) => a && a.suffix)
    .map((a) => ({
      suffix: a.suffix,
      groupPrefix: a.groupPrefix,
      name: (a.name || a.suffix) + (a.isActive === false ? " (Inactive)" : ""),
    }));

  const form = $("videoStreamConfigForm");
  const scopeSel = $("videoStreamScope");
  const scopeNote = $("videoStreamScopeNote");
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

  // A stream is on when its Server Address is filled.
  function isLive(cfg) {
    return !!(cfg && cfg.address);
  }

  function hasAnyStream() {
    return !!summary.globalOn || (Array.isArray(summary.agencies) && summary.agencies.length > 0);
  }

  // One short line under the toggle: which streams users get in this mode.
  function renderStatus() {
    const mode = currentMode();
    let agencies = Array.isArray(summary.agencies) ? summary.agencies : [];
    if (mode === "selected") agencies = agencies.filter((s) => selectedAgencies.indexOf(s) >= 0);
    let text = "";
    let warn = false;
    if (mode !== "false") {
      const globalName = mode === "selected" ? "All Agencies" : "Global";
      text = summary.globalOn ? globalName + " Stream Set" : globalName + " Stream Not Set";
      warn = !summary.globalOn && !agencies.length;
      if (agencies.length) text += " · " + agencies.length + (agencies.length === 1 ? " Agency Stream" : " Agency Streams");
    }
    statusEl.textContent = text;
    statusEl.classList.toggle("is-warning", warn);
  }

  // The admin view only lists the scopes this admin may edit; keep streams it can't see.
  function summaryFromView() {
    const configs = view.configs || {};
    const seen = {};
    (view.scopes || []).forEach((s) => {
      if (s.scope.indexOf("agency:") === 0) seen[s.scope.slice("agency:".length)] = true;
    });
    const kept = (Array.isArray(summary.agencies) ? summary.agencies : []).filter((s) => !seen[s]);
    summary = {
      mode: view.mode || currentMode(),
      selectedAgencies: selectedAgencies,
      globalOn: !!view.globalConfigured,
      agencies: kept
        .concat(
          Object.keys(configs)
            .filter((k) => k.indexOf("agency:") === 0 && isLive(configs[k]))
            .map((k) => k.slice("agency:".length))
        )
        .sort(),
    };
    if (view.anyStream === false) summary.agencies = [];
    renderStatus();
  }

  // Selected: the same agency dropdown as the client rows.
  let picker = null;
  function syncAgenciesEmpty() {
    if (agenciesEmpty) agenciesEmpty.hidden = selectedAgencies.length > 0;
  }
  function bindPicker() {
    if (picker || !agenciesBox || !window.ManagedAgenciesPicker) return;
    picker = window.ManagedAgenciesPicker.bind(agenciesBox, {
      inputName: "",
      summaryMax: 5,
      filteredClear: true,
      onChange: (selected) => {
        selectedAgencies = Array.from(selected).sort();
        syncAgenciesEmpty();
        renderStatus();
        saveAgencies();
      },
    });
    picker.setAgencies(agencyOptions);
    picker.setSelected(selectedAgencies, { silent: true });
    syncAgenciesEmpty();
  }

  // One request at a time; the latest picks always win.
  let agenciesSaving = false;
  let agenciesDirty = false;
  async function saveAgencies() {
    if (agenciesSaving) {
      agenciesDirty = true;
      return;
    }
    agenciesSaving = true;
    try {
      do {
        agenciesDirty = false;
        await api("PUT", "/api/setup-my-device/video-stream/admin/mode", {
          mode: currentMode(),
          selectedAgencies: selectedAgencies,
        });
      } while (agenciesDirty);
    } catch (err) {
      statusEl.textContent = err.message;
      statusEl.classList.add("is-warning");
    } finally {
      agenciesSaving = false;
    }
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
    if (agenciesBox) {
      if (mode === "selected") bindPicker();
      agenciesBox.hidden = mode !== "selected";
      if (mode !== "selected" && picker) picker.close();
    }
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
  paintMode(currentMode());

  // Closing Supported TAK Clients with no stream anywhere, or Selected with no
  // agencies picked, turns Video Streaming back to Off (Justin, Dec 9).
  window.resetEmptyVideoStream = function () {
    const mode = currentMode();
    if (mode === "false") return;
    if (!hasAnyStream() || (mode === "selected" && !selectedAgencies.length)) setMode("false");
  };

  function fillForm() {
    const scope = scopeSel.value;
    const cfg = view.configs[scope] || null;
    const isAgency = scope.indexOf("agency:") === 0;
    const selectedMode = currentMode() === "selected";
    const globalName = selectedMode ? "All Agencies" : "Global";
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
    useGlobalBtn.textContent = "Use " + globalName;
    if (isAgency && !cfg) {
      scopeNote.textContent = view.globalConfigured ? "Using " + globalName : "Not Set";
    } else if (isAgency) {
      scopeNote.textContent = "Overrides " + globalName;
    } else {
      scopeNote.textContent = cfg ? "" : "Not Set";
    }
    setMsg(cfgMsg, "", true);
  }

  async function loadView(keepScope) {
    view = await api("GET", "/api/setup-my-device/video-stream/admin");
    const prev = keepScope || scopeSel.value;
    // The server lists All Agencies first, then the agencies (Selected: only the picked ones).
    const scopes = view.scopes || [];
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

  // The server turns Video Streaming Off when the last stream is removed: show Off and close.
  function afterChange(mode) {
    if (mode !== "false" || currentMode() === "false") return false;
    summary = { mode: "false", selectedAgencies: selectedAgencies, globalOn: false, agencies: [] };
    paintMode("false");
    closeCfg();
    return true;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const scope = scopeSel.value;
    if (!scope) return;
    saveBtn.disabled = true;
    setMsg(cfgMsg, "Saving…", true);
    try {
      const saved = await api("PUT", "/api/setup-my-device/video-stream/admin", {
        scope,
        protocol: protocolEl.value,
        address: addressEl.value.trim(),
        port: portEl.value.trim(),
        username: userEl.value,
        password: passEl.value,
        clearPassword: clearEl.checked,
      });
      if (afterChange(saved.mode)) return;
      await loadView(scope);
      setMsg(cfgMsg, saved.config ? "Saved." : "Removed.", true);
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
      const res = await api("DELETE", "/api/setup-my-device/video-stream/admin", { scope });
      if (afterChange(res.mode)) return;
      await loadView(scope);
      setMsg(cfgMsg, currentMode() === "selected" ? "Using All Agencies." : "Using Global.", true);
    } catch (err) {
      setMsg(cfgMsg, err.message, false);
    } finally {
      useGlobalBtn.disabled = false;
    }
  });
})();
