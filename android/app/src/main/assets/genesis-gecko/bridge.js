// The Genesis bridge for a website document in GeckoView. It runs in the content-script world of
// every top-level http(s) document, at document start, and connects a native port to the shell.
// The shell answers with `start` only on the context's declared origins; only then does the page
// agent (`page.js`) run, here, with `window.__genesisBridge` as WebView gives it. Website scripts
// never see the bridge or the agent, which live in this world.
(() => {
  if (window.top !== window) return;
  const port = browser.runtime.connectNative("genesis");
  const listeners = [];
  let started = false;
  const net = connectNet();

  // The agent patches History.prototype in this world. Website calls go through the page world's
  // prototype, so its pushState and replaceState forward to this world's, where the agent sees them.
  // This must happen now, before website scripts take references to the originals.
  const page = window.wrappedJSObject;
  for (const name of ["pushState", "replaceState"]) {
    page.History.prototype[name] = exportFunction(function (...args) { return history[name](...args); }, page);
  }

  port.onMessage.addListener(message => {
    switch (message.type) {
      case "start":
        if (started) return;
        started = true;
        window.__genesisBridge = {
          postMessage(text) { port.postMessage({ type: "message", data: String(text) }); },
          addEventListener(type, listener) { if (type === "message") listeners.push(listener); },
        };
        window.__genesisNet = net.api;
        // page.js is the applet's built agent; the shell sends it only for the declared origins.
        try {
          (0, eval)(message.code);
        } finally {
          // The agent taps while it starts; without a tap, the responses kept for it are let go.
          net.settle();
        }
        return;
      case "message":
        for (const listener of [...listeners]) listener({ data: message.data });
        return;
      case "followLink":
        {
          const link = followLink(message.url);
          port.postMessage({ type: "followed", id: message.id, found: link > 0, taken: link === 2 });
        }
        return;
      case "route":
        route(message.url, message.replace, message.waitMs).then(result =>
          port.postMessage({ type: "routed", id: message.id, pushed: result.pushed, answered: result.answered }));
        return;
    }
  });

  // The history step of the shell's route ladder: pushes (or replaces) the entry, tells the site with
  // a popstate event, and answers whether the site changed the page: a node added or removed under
  // <html> within waitMs, with the document still on the target's origin. This world's history
  // reaches the session's, and the event crosses to the page's listeners; its state is null, so
  // nothing is cloned across worlds. `pushed` says the entry changed, so a fallback load replaces it.
  function route(target, replace, waitMs) {
    let url;
    try { url = new URL(target); } catch (error) { return Promise.resolve({ pushed: false, answered: false }); }
    if (url.origin !== location.origin) return Promise.resolve({ pushed: false, answered: false });
    if (url.href === location.href) return Promise.resolve({ pushed: false, answered: true });
    return new Promise(resolve => {
      let changed = false;
      let pushed = false;
      let done = false;
      let timer = 0;
      const observer = new MutationObserver(records => {
        if (changed || !records.some(r => r.addedNodes.length || r.removedNodes.length)) return;
        changed = true;
        requestAnimationFrame(finish);
      });
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        observer.disconnect();
        resolve({ pushed, answered: changed && location.origin === url.origin });
      }
      try {
        observer.observe(document.documentElement, { childList: true, subtree: true });
        history[replace ? "replaceState" : "pushState"](null, "", url.href);
        pushed = true;
        window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      } catch (error) {
        finish();
        return;
      }
      timer = setTimeout(finish, waitMs);
    });
  }

  // The same step as the shell's FOLLOW_LINK script for WebView: offers a navigation to the page as
  // a click on its own link to the URL. 2 when the page's script took the click, 1 when the page
  // has the link but did not take it, 0 when it has no such link.
  function followLink(target) {
    try {
      const url = new URL(target);
      if (url.origin !== location.origin) return 0;
      const fits = a => a.href === url.href && (!a.target || a.target === "_self") && !a.hasAttribute("download");
      // The links written as the URL's path or the whole URL first, then every link: a site's
      // own links usually take one of those forms, and the full scan costs a long page much more.
      let link;
      if (window.CSS && CSS.escape) {
        const local = url.pathname + url.search + url.hash;
        const exact = 'a[href="' + CSS.escape(local) + '"], a[href="' + CSS.escape(url.href) + '"]';
        link = Array.prototype.find.call(document.querySelectorAll(exact), fits);
      }
      if (!link) link = Array.prototype.find.call(document.querySelectorAll("a[href]"), fits);
      if (!link) return 0;
      let taken = false;
      let reached = false;
      const last = event => {
        reached = true;
        taken = event.defaultPrevented;
        if (!taken) event.preventDefault();
      };
      window.addEventListener("click", last);
      try {
        link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, button: 0 }));
      } finally {
        window.removeEventListener("click", last);
      }
      return !reached || taken ? 2 : 1;
    } catch (error) {
      return 0;
    }
  }

  // The network tap (background.js): the agent's taps, by URL substring, get a copy of each
  // matching fetch/XHR response of this document as { url, method, status, body }. The port opens
  // now, at document start, so the background keeps this document's responses until the agent taps.
  function connectNet() {
    const taps = new Set();
    let netPort = null;
    try {
      netPort = browser.runtime.connect({ name: "net" });
    } catch (error) {
      console.error("Genesis net: no port to the background", error);
    }
    const post = message => {
      try { if (netPort) netPort.postMessage(message); } catch (error) { /* The background is gone. */ }
    };
    const sendTaps = () => {
      const patterns = new Set();
      for (const tap of taps) for (const pattern of tap.patterns) patterns.add(pattern);
      post({ type: "tap", patterns: [...patterns] });
    };
    if (netPort) {
      netPort.onMessage.addListener(message => {
        if (!message || message.type !== "response") return;
        const response = { url: message.url, method: message.method, status: message.status, body: message.body };
        for (const tap of [...taps]) {
          if (!tap.patterns.some(pattern => response.url.includes(pattern))) continue;
          try { tap.handler(response); } catch (error) { console.error("Genesis net: a tap handler failed", error); }
        }
      });
    }
    const api = {
      tap(patterns, handler) {
        const tap = { patterns: [...patterns].map(String).filter(Boolean), handler };
        taps.add(tap);
        sendTaps();
        return () => {
          if (taps.delete(tap)) sendTaps();
        };
      },
      block(types) {
        post({ type: "block", types: [...types].map(String) });
      },
    };
    return { api, settle: () => post({ type: "settle" }) };
  }

  // A tapped link that opens a new window goes to the shell instead, which decides where it opens,
  // as WebView's hit test does. Only the user's own click, after the website's handlers let it go.
  window.addEventListener("click", event => {
    if (event.defaultPrevented || !event.isTrusted || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
    if (!link || link.hasAttribute("download") || typeof link.href !== "string") return;
    const base = document.querySelector("base[target]");
    const target = (link.getAttribute("target") ?? (base ? base.getAttribute("target") : "") ?? "").toLowerCase();
    if (!opensWindow(target)) return;
    let url;
    try { url = new URL(link.href); } catch (error) { return; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    event.preventDefault();
    port.postMessage({ type: "windowLink", url: url.href });
  });

  // A target names a new window unless it is this window, its parent or top, or one of its frames.
  function opensWindow(target) {
    if (!target || target === "_self" || target === "_parent" || target === "_top") return false;
    if (target === "_blank") return true;
    for (let i = 0; i < window.frames.length; i++) {
      try { if (window.frames[i].name === target) return false; } catch (error) { /* Another origin's frame. */ }
    }
    return true;
  }

  port.postMessage({ type: "hello" });
})();
