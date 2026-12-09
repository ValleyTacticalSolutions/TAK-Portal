/* Settings > Supported TAK Clients > Android > Video Streaming / ICU (#251): global and per-agency streams. */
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

  const cfgOverlay = $("videoStreamConfigOverlay");
  const cfgBtn = $("videoStreamSettingsOpenBtn");
  const statusEl = $("videoStreamSettingsStatus");
  if (!cfgOverlay || !cfgBtn) return;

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

  function updateStatus() {
    if (!statusEl) return;
    const configs = view.configs || {};
    const agencyCount = Object.keys(configs).filter((k) => k.indexOf("agency:") === 0 && configs[k]).length;
    const parts = [view.globalConfigured ? "Global On" : "Global Off"];
    if (agencyCount) parts.push(agencyCount + (agencyCount === 1 ? " Agency" : " Agencies"));
    statusEl.textContent = parts.join(" · ");
  }

  function fillForm() {
    const scope = scopeSel.value;
    const cfg = view.configs[scope] || null;
    const isAgency = scope.indexOf("agency:") === 0;
    enabledEl.checked = cfg ? !!cfg.enabled : false;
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
    if (isAgency && !cfg) {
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
    scopeSel.textContent = "";
    (view.scopes || []).forEach((s) => {
      const o = document.createElement("option");
      o.value = s.scope;
      o.textContent = s.label;
      scopeSel.appendChild(o);
    });
    if (prev && (view.scopes || []).some((s) => s.scope === prev)) scopeSel.value = prev;
    fillForm();
    updateStatus();
  }

  cfgBtn.addEventListener("click", async () => {
    openCfg();
    setMsg(cfgMsg, "Loading…", true);
    try {
      await loadView();
      if (!view.scopes || !view.scopes.length) setMsg(cfgMsg, "No agencies to configure.", false);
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
        enabled: enabledEl.checked,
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
      setMsg(cfgMsg, "Using Global.", true);
    } catch (err) {
      setMsg(cfgMsg, err.message, false);
    } finally {
      useGlobalBtn.disabled = false;
    }
  });
})();
