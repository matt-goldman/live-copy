// Live Copy — content script.
//
// Injected into the top frame AND all iframes (manifest `all_frames: true`),
// so selections made inside embedded frames are captured too. The
// background attributes a selection to a page using the tab's URL, not the
// frame's, so cross-frame selections on one page merge into one buffer.
//
// Verbose logging is controlled by the "debug" setting (popup →
// Diagnostics). Messages are prefixed "[Live Copy][content]" and appear in
// the page's DevTools console; when debug is on they are also relayed to
// the background, which keeps a ring buffer shown in the popup.

(() => {
  const DEBOUNCE_MS = 200;
  const SETTINGS_KEY = "***";
  const DEFAULTS = { debug: false };

  let timer = null;
  let debug = DEFAULTS.debug;
  let sawSelectionEvent = false;

  const isTopFrame = () => {
    try {
      return window === window.top;
    } catch {
      return false;
    }
  };

  const lcLog = (message, data) => {
    if (!debug) return;
    console.log("[Live Copy][content]", message, data === undefined ? "" : data);
    try {
      chrome.runtime.sendMessage(
        { type: "lc-log", level: "info", scope: "content", message, data },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch {
      // Extension context invalidated; ignore.
    }
  };

  const syncDebug = async () => {
    try {
      const data = await chrome.storage.local.get(SETTINGS_KEY);
      const stored = data[SETTINGS_KEY] || {};
      debug = stored.debug !== undefined ? Boolean(stored.debug) : DEFAULTS.debug;
    } catch {
      // Storage unavailable; keep the default.
    }
  };
  syncDebug();
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === chrome.storage.local && changes[SETTINGS_KEY]) syncDebug();
    });
  } catch {
    // Ignore.
  }

  // Ping responder for the popup's "Run checks" diagnostics.
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "lc-ping") {
      sendResponse({
        ok: true,
        url: location.href,
        top: isTopFrame(),
        at: Date.now()
      });
    }
    return undefined;
  });

  const capture = () => {
    timer = null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      lcLog("selectionchange: collapsed, ignored");
      return;
    }
    const text = sel.toString();
    if (!text.trim()) {
      lcLog("selectionchange: whitespace-only, ignored");
      return;
    }
    lcLog("sending selection", {
      chars: text.trim().length,
      url: location.href,
      top: isTopFrame()
    });
    try {
      chrome.runtime.sendMessage({ type: "selection", text, url: location.href }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          // Surface this loudly: it usually means the background worker is
          // not running or the message receiver is missing.
          console.error("[Live Copy][content] sendMessage failed:", err.message);
          return;
        }
        lcLog("background ack", res);
      });
    } catch (err) {
      console.error("[Live Copy][content] exception while sending selection:", err);
    }
  };

  document.addEventListener("selectionchange", () => {
    if (!sawSelectionEvent) {
      sawSelectionEvent = true;
      lcLog("first selectionchange observed");
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(capture, DEBOUNCE_MS);
  });

  // Announce injection so the popup's diagnostics can confirm the pipeline.
  lcLog("content script injected", { url: location.href, top: isTopFrame() });
  try {
    chrome.runtime.sendMessage(
      { type: "content-ready", url: location.href, top: isTopFrame() },
      (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          console.error("[Live Copy][content] content-ready ping failed:", err.message);
          return;
        }
        lcLog("content-ready ack", res);
      }
    );
  } catch (err) {
    console.error("[Live Copy][content]", err);
  }
})();