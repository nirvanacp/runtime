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

  // The network tap: the agent's taps, by URL substring, get a copy of each matching fetch/XHR
  // response of this document as { url, method, status, body }. The copy is taken in the page world:
  // the page's own XMLHttpRequest and fetch are wrapped now, at document start, before website
  // scripts hold references to them. Each wrapper calls the original unchanged and, once the page's
  // response arrived, reads a copy of its text (a clone, for fetch). Nothing is issued, replayed or
  // changed. The background's filterResponseData tap cannot be used: a site's service worker (X's)
  // answers its API requests, and Gecko cannot filter those. The background only blocks types.
  // Until the agent's first tap (or its settle, or EARLY_MS), copied responses are kept for it.
  function connectNet() {
    const BODY_MAX = 4 * 1024 * 1024;
    const EARLY_MS = 10000;
    const EARLY_MAX = 8 * 1024 * 1024;
    const taps = new Set();
    let early = { until: Date.now() + EARLY_MS, entries: [], bytes: 0 };
    let netPort = null;
    try {
      netPort = browser.runtime.connect({ name: "net" });
    } catch (error) {
      console.error("Genesis net: no port to the background", error);
    }
    const post = message => {
      try { if (netPort) netPort.postMessage(message); } catch (error) { /* The background is gone. */ }
    };
    // The background keeps no responses for this document: the copies are taken here.
    post({ type: "settle" });

    const pathOf = url => { try { return new URL(url).pathname; } catch { return "?"; } };
    const earlyActive = () => {
      if (early && Date.now() > early.until) endEarly("timeout");
      return early !== null;
    };
    const matches = url => {
      for (const tap of taps) if (tap.patterns.some(pattern => url.includes(pattern))) return true;
      return false;
    };
    const wanted = url => typeof url === "string" && (earlyActive() || matches(url));
    const dispatch = response => {
      for (const tap of [...taps]) {
        if (!tap.patterns.some(pattern => response.url.includes(pattern))) continue;
        try { tap.handler(response); } catch (error) { console.error("Genesis net: a tap handler failed", error); }
      }
    };
    function endEarly(why) {
      const kept = early;
      if (!kept) return;
      early = null;
      let replayed = 0;
      for (const response of kept.entries) {
        if (matches(response.url)) { replayed++; dispatch(response); }
      }
      console.log(`Genesis net: early window ended (${why}): ${kept.entries.length} kept, ${replayed} replayed`);
    }
    const deliver = (url, method, status, body, sentAt) => {
      if (typeof body !== "string" || body.length > BODY_MAX) return;
      const response = { url, method, status, body };
      if (earlyActive()) {
        if (early.bytes + body.length > EARLY_MAX) return;
        early.bytes += body.length;
        early.entries.push(response);
        return;
      }
      console.log(`Genesis net: delivered ${method} ${pathOf(url)} ${status} ${body.length}B, sent ${Date.now() - sentAt}ms ago`);
      dispatch(response);
    };
    wrapPage(wanted, deliver);

    const api = {
      tap(patterns, handler) {
        const tap = { patterns: [...patterns].map(String).filter(Boolean), handler };
        taps.add(tap);
        endEarly("tap");
        return () => { taps.delete(tap); };
      },
      block(types) {
        post({ type: "block", types: [...types].map(String) });
      },
    };
    return { api, settle: () => endEarly("settle") };
  }

  // Wraps the page world's XMLHttpRequest and fetch; `wanted(url)` says whether to copy a response,
  // `deliver(url, method, status, text)` takes the copy. A failure here never reaches the page.
  // The originals are called with this world's Reflect.apply: the page's own apply cannot read an
  // argument array made here.
  function wrapPage(wanted, deliver) {
    const page = window.wrappedJSObject;
    const absolute = url => { try { return new URL(String(url), location.href).href; } catch { return ""; } };
    try {
      const proto = page.XMLHttpRequest.prototype;
      const open = proto.open;
      const send = proto.send;
      const opened = new WeakMap();
      proto.open = exportFunction(function (method, url, ...rest) {
        try { opened.set(this, { method: String(method).toUpperCase(), url: absolute(url) }); } catch { /* Not copied. */ }
        return Reflect.apply(open, this, [method, url, ...rest]);
      }, page);
      proto.send = exportFunction(function (...args) {
        try {
          const request = opened.get(this);
          if (request && wanted(request.url)) {
            const xhr = this;
            const sentAt = Date.now();
            xhr.addEventListener("load", () => {
              try {
                const url = xhr.responseURL || request.url;
                if (!wanted(url)) return;
                const type = xhr.responseType;
                let text = null;
                if (type === "" || type === "text") text = xhr.responseText;
                else if (type === "json") text = page.JSON.stringify(xhr.wrappedJSObject.response);
                deliver(url, request.method, xhr.status, text, sentAt);
              } catch (error) { console.error("Genesis net: an XHR copy failed", error); }
            });
          }
        } catch { /* Not copied. */ }
        return Reflect.apply(send, this, args);
      }, page);
    } catch (error) {
      console.error("Genesis net: XMLHttpRequest not wrapped", error);
    }
    try {
      const fetch = page.fetch;
      page.fetch = exportFunction(function (input, init) {
        const sentAt = Date.now();
        const result = Reflect.apply(fetch, page, [...arguments]);
        try {
          let url = "";
          let method = "GET";
          if (typeof input === "string") url = absolute(input);
          else if (input && typeof input.url === "string") { url = input.url; method = String(input.method || "GET"); }
          else url = absolute(input);
          if (init && init.method) method = String(init.method);
          method = method.toUpperCase();
          if (wanted(url)) {
            result.then(response => {
              try {
                const finalUrl = response.url || url;
                if (!wanted(finalUrl)) return;
                const status = response.status;
                response.clone().text().then(
                  text => deliver(finalUrl, method, status, String(text), sentAt),
                  () => { /* The body did not arrive; the page sees the same. */ });
              } catch (error) { console.error("Genesis net: a fetch copy failed", error); }
            }, () => { /* The request failed; the page sees the same. */ });
          }
        } catch (error) { console.error("Genesis net: a fetch copy failed", error); }
        return result;
      }, page);
    } catch (error) {
      console.error("Genesis net: fetch not wrapped", error);
    }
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
