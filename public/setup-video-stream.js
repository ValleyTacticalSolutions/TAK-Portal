/* Setup My Device: ICU video stream QR (#251). User QR modal + admin config modal. */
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

  function openOverlay(el) {
    if (!el) return;
    el.style.display = "flex";
    document.body.classList.add("noScroll");
  }

  function closeOverlay(el) {
    if (!el) return;
    el.style.display = "none";
    document.body.classList.remove("noScroll");
  }

  function bindClose(overlay, btn) {
    if (btn) btn.addEventListener("click", () => closeOverlay(overlay));
    if (overlay) {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeOverlay(overlay);
      });
    }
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

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
  }

  // ---------- User: show the stream QR ----------
  const qrOverlay = $("videoStreamQrOverlay");
  const qrBtn = $("videoStreamQrBtn");
  const qrImg = $("videoStreamQrImg");
  const qrCopy = $("videoStreamQrCopyBtn");
  const qrMsg = $("videoStreamQrMsg");
  const qrDetails = $("videoStreamQrDetails");
  let streamUrl = "";

  if (qrOverlay && qrBtn) {
    bindClose(qrOverlay, $("videoStreamQrCloseBtn"));
    qrBtn.addEventListener("click", async () => {
      streamUrl = "";
      qrCopy.disabled = true;
      qrImg.removeAttribute("src");
      qrDetails.textContent = "";
      setMsg(qrMsg, "Loading…", true);
      openOverlay(qrOverlay);
      try {
        const data = await api("GET", "/api/setup-my-device/video-stream");
        streamUrl = data.url || "";
        qrImg.src = data.qrCode || "";
        qrCopy.disabled = !streamUrl;
        const chips = [String(data.protocol || "").toUpperCase(), data.address, data.port ? "Port " + data.port : ""];
        chips.filter(Boolean).forEach((t) => {
          const c = document.createElement("span");
          c.className = "chip";
          c.textContent = t;
          qrDetails.appendChild(c);
        });
        setMsg(qrMsg, "", true);
      } catch (err) {
        setMsg(qrMsg, err.message, false);
      }
    });
    qrCopy.addEventListener("click", async () => {
      if (!streamUrl) return;
      await copyText(streamUrl);
      setMsg(qrMsg, "Copied!", true);
    });
  }

  // ---------- Admin: configure ----------
  const cfgOverlay = $("videoStreamConfigOverlay");
  const cfgBtn = $("videoStreamConfigBtn");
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

  bindClose(cfgOverlay, $("videoStreamConfigCloseBtn"));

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
  }

  cfgBtn.addEventListener("click", async () => {
    openOverlay(cfgOverlay);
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
