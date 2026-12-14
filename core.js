// core.js — pure, dependency-free logic shared by the extension and the Node
// test suite. Nothing here touches chrome.* APIs, so it is unit-testable
// outside the browser (see tests/core.test.js).
//
// It is loaded in two ways:
//  * Service worker: background.js calls importScripts("core.js"); the
//    function declarations below become globals in the worker scope. (`module`
//    is undefined in a service worker, so the export guard is skipped.)
//  * Node tests: require("../core.js") picks up module.exports.

// Resolve a URL to a stable "page identity" key. The hash fragment is dropped
// (jump-link clicks should not count as a new page); origin, path and query
// are kept so query-based routing still distinguishes pages.
function normalizeUrl(href) {
  try {
    const u = new URL(href);
    return u.origin + u.pathname + u.search;
  } catch {
    return String(href || "");
  }
}

// De-duplication rules for merging a new selection into the buffer:
//   * identical text        -> ignore (returns null)
//   * new contains old      -> replace (selection grew, e.g. shift-click extend)
//   * old contains new      -> ignore (re-selected something already captured)
//   * otherwise             -> append with the configured separator
function mergeTexts(existing, incoming, separator) {
  if (existing === incoming) return null;
  if (incoming.includes(existing)) return incoming;
  if (existing.includes(incoming)) return null;
  return existing + separator + incoming;
}

// Export for Node (CommonJS). In a service worker `module` is undefined, so
// this block is skipped and the functions above remain globals.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeUrl, mergeTexts };
}