// Light pages in GeckoView: a covered context page skips the requests nobody sees, as WebView's
// setBlockNetworkImage does for images. The host makes a covered context light and lifts it before
// a reveal; the shell tells the page's bridge (bridge.js), which tells this script, so the tab is
// the sender's. The applet's own page is never light. Requests of the document itself always load.

// The resource types (webRequest's `type`) a light page does not load. Drop a type from this list
// to let light pages load it again.
const BLOCKED_TYPES = ["image", "imageset", "media", "font"];

// Telemetry hosts a light page does not reach, whatever the request's type: the host itself and
// its subdomains. To fix at review from the `page.net` data of the baseline. Never a host that
// serves a website's own API or GraphQL, such as x.com/i/api or api.x.com.
const TELEMETRY_HOSTS = [];

// The light tabs, by tab id.
const light = new Set();
// Requests blocked in each tab since its last report, by tab id: `{ type: count }`.
const blocked = new Map();

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "light" || !sender.tab) return undefined;
  const tab = sender.tab.id;
  if (message.on) light.add(tab);
  else light.delete(tab);
  // The answer is what the tab blocked since the last report, for the shell's debug log.
  const counts = blocked.get(tab) || {};
  blocked.delete(tab);
  return Promise.resolve(counts);
});

if (browser.tabs && browser.tabs.onRemoved) {
  browser.tabs.onRemoved.addListener(tab => {
    light.delete(tab);
    blocked.delete(tab);
  });
}

browser.webRequest.onBeforeRequest.addListener(
  details => {
    if (!light.has(details.tabId)) return {};
    const kind = BLOCKED_TYPES.includes(details.type) ? details.type : telemetry(details.url) ? "telemetry" : null;
    if (!kind || details.type === "main_frame") return {};
    const counts = blocked.get(details.tabId) || {};
    counts[kind] = (counts[kind] || 0) + 1;
    blocked.set(details.tabId, counts);
    return { cancel: true };
  },
  { urls: ["http://*/*", "https://*/*"] },
  ["blocking"],
);

function telemetry(target) {
  if (TELEMETRY_HOSTS.length === 0) return false;
  let host;
  try { host = new URL(target).hostname; } catch (error) { return false; }
  return TELEMETRY_HOSTS.some(name => host === name || host.endsWith("." + name));
}
