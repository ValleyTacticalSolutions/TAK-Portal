/* Setup My Device: ICU video stream QR (#251). Admins configure it in Settings > Supported TAK Clients. */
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
  const qrOpen = $("videoStreamQrOpenBtn");
  const qrMsg = $("videoStreamQrMsg");
  const qrDetails = $("videoStreamQrDetails");
  let streamUrl = "";

  if (qrOverlay && qrBtn) {
    bindClose(qrOverlay, $("videoStreamQrCloseBtn"));
    qrBtn.addEventListener("click", async () => {
      streamUrl = "";
      qrCopy.disabled = true;
      if (qrOpen) qrOpen.disabled = true;
      qrImg.removeAttribute("src");
      qrDetails.textContent = "";
      setMsg(qrMsg, "Loading…", true);
      openOverlay(qrOverlay);
      try {
        const data = await api("GET", "/api/setup-my-device/video-stream");
        streamUrl = data.url || "";
        qrImg.src = data.qrCode || "";
        qrCopy.disabled = !streamUrl;
        if (qrOpen) qrOpen.disabled = !streamUrl;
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
    // Open In App: hand the stream link to the phone, which opens it in the app registered for it.
    if (qrOpen) {
      qrOpen.addEventListener("click", () => {
        if (!streamUrl) return;
        window.location.href = streamUrl;
      });
    }
    qrCopy.addEventListener("click", async () => {
      if (!streamUrl) return;
      await copyText(streamUrl);
      setMsg(qrMsg, "Copied!", true);
    });
  }
})();
