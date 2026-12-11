/*
 * Show/hide eye for every password, token and API key field (site-wide rule).
 *
 * Any <input type="password"> without an eye gets one: the input is wrapped in
 * .passwordWrap and a .passwordToggle button is added. Inputs that already
 * have a hand-wired toggle are left alone. Fields stay hidden by default.
 * Inputs added later (modals, rendered rows) are picked up by a
 * MutationObserver. Opt out with data-no-password-toggle.
 */
(function () {
  "use strict";

  function hasToggle(input) {
    const wrap = input.parentElement;
    return !!(wrap && wrap.querySelector(":scope > .passwordToggle"));
  }

  function setState(btn, shown) {
    btn.setAttribute("aria-pressed", shown ? "true" : "false");
    btn.setAttribute("aria-label", shown ? "Hide password" : "Show password");
    btn.title = shown ? "Hide" : "Show";
  }

  function addToggle(input) {
    if (!input || input.dataset.passwordToggle === "1") return;
    if (input.hasAttribute("data-no-password-toggle") || input.type === "hidden") return;
    input.dataset.passwordToggle = "1";
    if (hasToggle(input)) return;

    let wrap = input.parentElement;
    if (!wrap || !wrap.classList.contains("passwordWrap")) {
      wrap = document.createElement("div");
      wrap.className = "passwordWrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "passwordToggle";
    btn.dataset.autoPasswordToggle = "1";
    btn.textContent = "\u{1F441}";
    setState(btn, false);
    btn.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      setState(btn, show);
    });
    wrap.appendChild(btn);
  }

  function scan(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope.matches && scope.matches('input[type="password"]')) addToggle(scope);
    scope.querySelectorAll('input[type="password"]').forEach(addToggle);
  }

  function start() {
    scan(document);
    if (typeof MutationObserver !== "function") return;
    new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((n) => {
          if (n.nodeType === 1) scan(n);
        });
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  window.addPasswordToggles = scan;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
