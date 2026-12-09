// The network tap of the Genesis bridge. A page agent asks, through its document's content script
// (bridge.js), for a passive copy of the website's own fetch and XMLHttpRequest responses whose URL
// contains one of its patterns (plain substrings), and may cancel the page's images, media and
// fonts. Each tapped response streams through `filterResponseData` unchanged: every chunk is
// written on as it arrives, and a decoded copy goes to the content script when the response ends.
// Nothing here issues, changes or holds back a request, except the cancels the page asked for.
//
// Timing: a document's taps register only once the shell has started its agent, which takes a
// native round trip after document start. So from the tab's main-frame request until the agent's
// first tap (or its `settle`, sent when the agent started without one, or EARLY_MS), the tab's
// fetch/XHR responses are kept, and the first tap replays the ones that match it.
//
// Logs (logcat tag GeckoConsole in a debuggable build) carry the URL path, status and size, never
// response content or the query string.
"use strict";

/** The largest response body copied; a larger one is passed on untouched and not delivered. */
const BODY_MAX = 4 * 1024 * 1024;
/** How long a new document's responses are kept for its first tap, and how much of them. */
const EARLY_MS = 10000;
const EARLY_MAX = 8 * 1024 * 1024;
/** The webRequest resource types each blockable type cancels. */
const BLOCK_TYPES = { image: ["image", "imageset"], media: ["media"], font: ["font"] };
/** Only fetch and XMLHttpRequest responses are tapped (Firefox reports both as `xmlhttprequest`). */
const TAP_TYPE = "xmlhttprequest";

/** By tab id: { port, patterns: string[], blocked: Set<type>, early: { until, entries, bytes } | null }. */
const tabs = new Map();
/** Responses being copied, by request id: { tabId, url, method, status }. */
const captures = new Map();

function tabOf(tabId) {
  let tab = tabs.get(tabId);
  if (!tab) {
    tab = { port: null, patterns: [], blocked: new Set(), early: null };
    tabs.set(tabId, tab);
  }
  return tab;
}

function pathOf(url) {
  try { return new URL(url).pathname; } catch (error) { return "?"; }
}

function log(message) {
  console.log("Genesis net: " + message);
}

const matches = (patterns, url) => patterns.some(pattern => url.includes(pattern));

function startEarly(tab) {
  tab.early = { until: Date.now() + EARLY_MS, entries: [], bytes: 0 };
}

/** Ends the tab's early window: its kept responses that match the taps now go to the port. */
function endEarly(tabId, tab, why) {
  const early = tab.early;
  if (!early) return;
  tab.early = null;
  let replayed = 0;
  for (const response of early.entries) {
    if (send(tab, response)) replayed++;
  }
  log(`tab ${tabId} early window ended (${why}): ${early.entries.length} kept, ${replayed} replayed`);
}

function earlyActive(tabId, tab) {
  if (tab.early && Date.now() > tab.early.until) endEarly(tabId, tab, "timeout");
  return tab.early !== null;
}

/** Sends a response to the tab's content script when one of its taps wants it. */
function send(tab, response) {
  if (!tab.port || !matches(tab.patterns, response.url)) return false;
  try {
    tab.port.postMessage({ type: "response", url: response.url, method: response.method, status: response.status, body: response.body });
    return true;
  } catch (error) {
    return false;
  }
}

function deliver(tabId, response) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  const line = `${response.method} ${pathOf(response.url)} ${response.status} ${response.bytes}B tab ${tabId}`;
  if (earlyActive(tabId, tab)) {
    if (tab.early.bytes + response.bytes > EARLY_MAX) { log(`dropped early ${line}: early window full`); return; }
    tab.early.bytes += response.bytes;
    tab.early.entries.push(response);
    log(`kept ${line}`);
    return;
  }
  if (send(tab, response)) log(`delivered ${line}`);
}

/** Copies the response of `details` while passing every chunk on unchanged. */
function capture(details) {
  const { requestId, tabId } = details;
  let filter;
  try {
    filter = browser.webRequest.filterResponseData(requestId);
  } catch (error) {
    log(`no filter for ${pathOf(details.url)}: ${error}`);
    return;
  }
  captures.set(requestId, { tabId, url: details.url, method: details.method, status: 0 });
  const decoder = new TextDecoder("utf-8");
  const parts = [];
  let bytes = 0;
  let copying = true;
  filter.ondata = event => {
    filter.write(event.data);
    if (!copying) return;
    try {
      bytes += event.data.byteLength;
      if (bytes > BODY_MAX) {
        // Too large to deliver: the rest of the response goes straight to the page.
        copying = false;
        parts.length = 0;
        captures.delete(requestId);
        log(`not copied ${details.method} ${pathOf(details.url)}: over ${BODY_MAX}B`);
        filter.disconnect();
        return;
      }
      parts.push(decoder.decode(event.data, { stream: true }));
    } catch (error) {
      copying = false;
      parts.length = 0;
    }
  };
  filter.onstop = () => {
    try { filter.close(); } catch (error) { /* Already closed. */ }
    const entry = captures.get(requestId);
    captures.delete(requestId);
    if (!copying || !entry) return;
    try {
      parts.push(decoder.decode());
      deliver(tabId, { url: entry.url, method: entry.method, status: entry.status, body: parts.join(""), bytes });
    } catch (error) {
      log(`could not deliver ${pathOf(details.url)}: ${error}`);
    }
  };
  filter.onerror = () => {
    captures.delete(requestId);
    log(`filter error for ${details.method} ${pathOf(details.url)}: ${filter.error}`);
  };
}

browser.webRequest.onBeforeRequest.addListener(details => {
  try {
    const { tabId, type } = details;
    if (tabId < 0) return {};
    if (type === "main_frame") {
      // A new document is on its way: its responses are kept until its agent taps.
      startEarly(tabOf(tabId));
      return {};
    }
    const tab = tabs.get(tabId);
    if (!tab) return {};
    for (const blocked of tab.blocked) {
      if (BLOCK_TYPES[blocked].includes(type)) return { cancel: true };
    }
    if (type !== TAP_TYPE) return {};
    if (earlyActive(tabId, tab) || (tab.port && matches(tab.patterns, details.url))) capture(details);
  } catch (error) {
    log(`onBeforeRequest failed: ${error}`);
  }
  return {};
}, { urls: ["<all_urls>"] }, ["blocking"]);

browser.webRequest.onHeadersReceived.addListener(details => {
  const entry = captures.get(details.requestId);
  if (entry) entry.status = details.statusCode;
}, { urls: ["<all_urls>"], types: [TAP_TYPE] });

browser.webRequest.onErrorOccurred.addListener(details => {
  captures.delete(details.requestId);
}, { urls: ["<all_urls>"], types: [TAP_TYPE] });

browser.tabs.onRemoved.addListener(tabId => { tabs.delete(tabId); });

// One port per top-level document, from bridge.js at document start.
browser.runtime.onConnect.addListener(port => {
  const tabId = port.sender && port.sender.tab ? port.sender.tab.id : undefined;
  if (tabId === undefined || tabId < 0) {
    log("a bridge connected without a tab; its taps get nothing");
    return;
  }
  const tab = tabOf(tabId);
  // The new document replaces the last one's taps and blocks.
  tab.port = port;
  tab.patterns = [];
  tab.blocked = new Set();
  if (!tab.early) startEarly(tab);
  port.onMessage.addListener(message => {
    if (tab.port !== port || !message) return;
    switch (message.type) {
      case "tap":
        tab.patterns = Array.isArray(message.patterns) ? message.patterns.filter(p => typeof p === "string" && p !== "") : [];
        log(`tab ${tabId} taps ${tab.patterns.length} patterns`);
        if (tab.patterns.length) endEarly(tabId, tab, "tap");
        return;
      case "settle":
        endEarly(tabId, tab, "settle");
        return;
      case "block":
        tab.blocked = new Set((Array.isArray(message.types) ? message.types : []).filter(type => type in BLOCK_TYPES));
        log(`tab ${tabId} blocks [${[...tab.blocked].join(", ")}]`);
        return;
    }
  });
  port.onDisconnect.addListener(() => {
    if (tab.port !== port) return;
    tab.port = null;
    tab.patterns = [];
    tab.blocked = new Set();
  });
});
