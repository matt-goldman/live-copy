// Live Copy — background service worker (MV3).
//
// Responsibilities:
//  * Maintain a per-tab selection buffer in chrome.storage.session
//    (survives page navigation, never touches disk, cleared on browser exit).
//  * Apply de-duplication rules so repeated or extended selections do not
//    duplicate content.
//  * Reset the buffer when the user navigates to a different page.
//  * Update the toolbar badge with the number of captured selections.
//  * When "live mode" is on, write the buffer to the clipboard from an
//    offscreen document. Extension pages holding the clipboardWrite
//    permission can write without a user gesture, which is what makes
//    real-time copying possible.
//  * Keep a capped ring buffer of pipeline events (storage.session) so the
//    popup can show recent activity, and run diagnostic checks on demand.

// Pure logic (normalizeUrl, mergeTexts) lives in core.js so it can be
// unit-tested in Node; importScripts loads it into this worker's scope.
importScripts("core.js");

const SETTINGS_KEY = "***";
const LOG_KEY = "***";
const LOG_CAP = 120;

const DEFAULT_SETTINGS = {
  liveMode: false,
  minChars: 3,
  separator: "\n\n",
  debug: false
};

const bufferKey = (tabId) => `buf:${tabId}`;

let settingsCache = null;

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function settings() {
  if (!settingsCache) settingsCache = await getSettings();
  return settingsCache;
}

// --- Logging ---------------------------------------------------------------
//
// Logging is OFF by default. When debug is on, info entries go to both the
// console and a capped ring buffer (shown in the popup's Diagnostics).
// Errors are always recorded regardless of the debug setting, so failures
// stay diagnosable in normal use.

async function log(level, scope, message, data) {
  const entry = { t: Date.now(), level, scope, message };
  if (data !== undefined) entry.data = data;

  let verbose = false;
  try {
    const s = await settings();
    verbose = Boolean(s.debug);
  } catch {
    // If settings are unreadable, stay conservative and don't log.
  }

  const record = level === "error" || verbose;
  if (!record) return;

  try {
    const line = `[Live Copy][${scope}] ${message}`;
    const payload = data !== undefined ? data : "";
    if (level === "error") console.error(line, payload);
    else console.log(line, payload);
  } catch {
    // Never let logging break anything.
  }

  try {
    const cur = await chrome.storage.session.get(LOG_KEY);
    const prev = (cur[LOG_KEY] && cur[LOG_KEY].entries) || [];
    const entries = prev.concat(entry);
    if (entries.length > LOG_CAP) entries.splice(0, entries.length - LOG_CAP);
    await chrome.storage.session.set({ [LOG_KEY]: { entries } });
  } catch {
    // Never let logging break anything.
  }
}

// --- Helpers ---------------------------------------------------------------
// (normalizeUrl and mergeTexts live in core.js, imported via importScripts.)

async function getBuffer(tabId) {
  const key = bufferKey(tabId);
  const data = await chrome.storage.session.get(key);
  return data[key] || null;
}

async function setBuffer(tabId, buf) {
  await chrome.storage.session.set({ [bufferKey(tabId)]: buf });
  await updateBadge(tabId, buf);
}

async function clearBuffer(tabId) {
  try {
    await chrome.storage.session.remove(bufferKey(tabId));
    await chrome.action.setBadgeText({ tabId, text: "" });
  } catch {
    // The tab may already be gone; nothing to clean up.
  }
}

async function updateBadge(tabId, buf) {
  try {
    if (!buf || !buf.text) {
      await chrome.action.setBadgeText({ tabId, text: "" });
      return;
    }
    const text = buf.chunks > 99 ? "99+" : String(buf.chunks);
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#2563eb" });
  } catch {
    // Tab may be gone; the badge is best-effort.
  }
}

async function markBadgeError(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "!" });
  } catch {
    // Best-effort.
  }
}

// Resolve the page URL a selection belongs to. The tab's URL is authoritative
// (works for selections made inside iframes); the message URL is a fallback.
async function pageUrl(tabId, msgUrl) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && tab.url) return normalizeUrl(tab.url);
  } catch {
    // Fall through to the message URL.
  }
  return normalizeUrl(msgUrl);
}

// --- Clipboard writes -------------------------------------------------------
//
// Strategy (mirrors Google's official cookbook.offscreen-clipboard-write):
//  1. Chrome 157+: an extension service worker holding clipboardWrite can call
//     navigator.clipboard.writeText() directly. No document needed.
//  2. Older versions (or if that path throws): route through an offscreen
//     document. Offscreen documents can NEVER be focused, so the async
//     Clipboard API always fails there with "Document is not focused" — the
//     offscreen doc must use document.execCommand('copy') instead (offscreen.js).

function swClipboardAvailable() {
  return (
    typeof navigator !== "undefined" &&
    !!(navigator.clipboard && navigator.clipboard.writeText)
  );
}

async function ensureOffscreen() {
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification: "Write user-selected text to the clipboard in real time."
    });
    await log("info", "bg", "offscreen document created");
  } catch (err) {
    // Duplicate creation is rejected; the wording differs across versions:
    //   "...already exists"   or   "Only a single offscreen document may be created."
    // Either means the document is already present, which is what we want.
    const message = String((err && err.message) || err);
    if (/already exists|single offscreen document/i.test(message)) return;
    await log("error", "bg", "offscreen document creation failed", message);
    throw err;
  }
}

async function writeClipboard(text) {
  // Path 1: direct service-worker clipboard (Chrome 157+).
  if (swClipboardAvailable()) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, via: "service-worker" };
    } catch (err) {
      await log("info", "bg", "direct SW clipboard write failed; falling back to offscreen", String((err && err.message) || err));
    }
  }

  // Path 2: offscreen document + execCommand.
  try {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ type: "clipboard-write", text });
    if (res && res.ok) return { ...res, via: "offscreen" };
    return { ok: false, error: (res && res.error) || "No response from offscreen document." };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// --- Selection handling ----------------------------------------------------

async function handleSelection(msg, sender) {
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) {
    await log("error", "bg", "selection message without tab context");
    return { ok: false, error: "Message did not come from a tab." };
  }

  const s = await settings();
  const text = String(msg.text || "").trim();

  await log("info", "bg", "selection received", {
    tabId,
    frameId: sender.frameId,
    top: sender.frameId === 0,
    chars: text.length,
    msgUrl: msg.url
  });

  if (!text || text.length < s.minChars) {
    await log("info", "bg", `selection ignored (below minChars=${s.minChars})`, {
      chars: text.length
    });
    return { ok: true, ignored: "too-short" };
  }

  const url = await pageUrl(tabId, msg.url);
  const prev = await getBuffer(tabId);

  let buf;
  if (!prev || prev.url !== url) {
    // First selection on this tab, or the user moved to a different page:
    // clear and start over (no appending across URLs).
    buf = { url, text, chunks: 1, updatedAt: Date.now() };
    await log("info", "bg", prev ? "new page detected — buffer reset" : "buffer started", {
      url,
      chars: text.length
    });
  } else {
    const merged = mergeTexts(prev.text, text, s.separator);
    if (merged === null) {
      await log("info", "bg", "selection ignored (duplicate/contained)");
      return { ok: true, ignored: "duplicate", chars: prev.text.length };
    }
    buf = { url, text: merged, chunks: prev.chunks + 1, updatedAt: Date.now() };
    await log("info", "bg", "buffer updated", { chars: buf.text.length, chunks: buf.chunks });
  }

  await setBuffer(tabId, buf);

  if (s.liveMode) {
    const res = await writeClipboard(buf.text);
    if (res.ok) {
      await log("info", "bg", "live clipboard write ok", { chars: buf.text.length });
    } else {
      await log("error", "bg", "live clipboard write failed", res.error);
      await markBadgeError(tabId);
    }
  }

  return { ok: true, chars: buf.text.length, chunks: buf.chunks, live: s.liveMode };
}

// --- Diagnostics -----------------------------------------------------------

async function checkTab(tabId) {
  const report = { checks: [] };
  const add = (name, ok, detail) => report.checks.push({ name, ok, detail });

  try {
    const manifest = chrome.runtime.getManifest();
    add("extension", true, `v${manifest.version} (MV${manifest.manifest_version})`);
  } catch (err) {
    add("extension", false, String(err));
  }

  try {
    const perms = await chrome.permissions.getAll();
    const granted = perms.permissions || [];
    const need = ["storage", "clipboardWrite", "offscreen", "tabs"];
    const missing = need.filter((p) => !granted.includes(p));
    add(
      "permissions",
      missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}` : `granted: ${granted.join(", ")}`
    );
  } catch (err) {
    add("permissions", false, String(err));
  }

  try {
    const probe = "lc-probe";
    await chrome.storage.session.set({ [probe]: { t: Date.now() } });
    const got = await chrome.storage.session.get(probe);
    await chrome.storage.session.remove(probe);
    add("storage.session", Boolean(got && got[probe]), "write/read/remove probe");
  } catch (err) {
    add("storage.session", false, String(err));
  }

  add("chrome.offscreen", Boolean(chrome.offscreen), chrome.offscreen ? "available" : "NOT available");

  try {
    report.settings = await settings();
  } catch {
    // Non-fatal.
  }

  if (tabId == null) {
    add("tab", false, "no tab id supplied");
    return report;
  }

  try {
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url || "";
    const injectable = /^(https?|file|ftp):/.test(url);
    add("tab url", injectable, injectable ? url : `${url || "(unknown)"} — content scripts cannot run here`);
    if (injectable) {
      try {
        const pong = await chrome.tabs.sendMessage(tabId, { type: "lc-ping" });
        add(
          "content script",
          true,
          `alive — responded from ${pong && pong.top ? "top frame" : "a frame"} at ${pong && pong.url}`
        );
      } catch (err) {
        add(
          "content script",
          false,
          `NO RESPONSE (${(err && err.message) || err}). The content script is not injected in this tab. ` +
            "MOST COMMON CAUSE: this page was loaded before the extension was (re)loaded — reload the page " +
            "(or open a new one) and re-run checks. Other causes: enterprise policy, a site permission block, " +
            "or a broken content script (check the page console for [Live Copy][content] errors)."
        );
      }
    }
  } catch (err) {
    add("tab", false, String(err));
  }

  try {
    const data = await chrome.storage.session.get(LOG_KEY);
    report.recent = ((data[LOG_KEY] && data[LOG_KEY].entries) || []).slice(-25);
  } catch {
    // Non-fatal.
  }

  return report;
}

// --- Message routing -------------------------------------------------------

// Privileged operations (clearing a buffer, running diagnostics, test
// clipboard writes) are accepted only from the extension's own pages — never
// from a page's content script. `sender.tab` is present only on messages from
// content scripts; it is undefined for messages from extension pages (popup,
// offscreen). This is defence in depth: the current content script sends none
// of these, but it stops a future change (or a compromised frame) from poking
// at other tabs.
function fromExtensionPage(sender) {
  return !sender || sender.tab == null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return undefined;

  switch (msg.type) {
    case "selection":
      handleSelection(msg, sender)
        .then(sendResponse)
        .catch((err) => {
          log("error", "bg", "failed to handle selection", String(err));
          sendResponse({ ok: false, error: String(err) });
        });
      return true; // Keep the channel open for the async response.

    case "clear-buffer": {
      if (!fromExtensionPage(sender)) {
        sendResponse({ ok: false, error: "Not permitted." });
        return undefined;
      }
      const tabId = msg.tabId;
      if (tabId == null) {
        sendResponse({ ok: false, error: "No tab to clear." });
        return undefined;
      }
      clearBuffer(tabId).then(() => {
        log("info", "bg", "buffer cleared manually", { tabId });
        sendResponse({ ok: true });
      });
      return true;
    }

    case "content-ready": {
      const tabId = sender.tab && sender.tab.id;
      log("info", "bg", "content script ready", {
        tabId,
        frameId: sender.frameId,
        url: msg.url,
        top: msg.top
      });
      sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
      return undefined;
    }

    case "lc-log":
      log(msg.level || "info", msg.scope || "content", String(msg.message || ""), msg.data);
      sendResponse({ ok: true });
      return undefined;

    case "check-tab":
      if (!fromExtensionPage(sender)) {
        sendResponse({ ok: false, error: "Not permitted." });
        return undefined;
      }
      checkTab(msg.tabId)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;

    case "test-clipboard": {
      if (!fromExtensionPage(sender)) {
        sendResponse({ ok: false, error: "Not permitted." });
        return undefined;
      }
      const text = "Live Copy clipboard test — if this text is in your clipboard, the write path works.";
      writeClipboard(text).then((res) => {
        log(res.ok ? "info" : "error", "bg", "clipboard test write", res.ok ? "ok" : res.error);
        sendResponse(res);
      });
      return true;
    }
  }

  return undefined;
});

// --- Navigation: reset the buffer when the user lands on a different page --

// Defensive listener registration: a missing event API must degrade a single
// feature, not kill the whole service worker. (An uncaught throw at top level
// fails the worker registration entirely — that already happened once with a
// non-existent chrome.tabs event.)
function addListenerSafe(name, api, listener) {
  if (api && typeof api.addListener === "function") {
    api.addListener(listener);
  } else {
    console.warn(`[Live Copy][bg] ${name} is not available; related feature disabled.`);
    log("error", "bg", `${name} unavailable — related feature disabled`);
  }
}

async function handleNavigation(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || !tab.url) return;
    const buf = await getBuffer(tabId);
    if (buf && buf.url !== normalizeUrl(tab.url)) {
      await clearBuffer(tabId);
      await log("info", "bg", "navigation to a new page — buffer cleared", {
        url: normalizeUrl(tab.url)
      });
    }
  } catch {
    // Tab may have been closed; onRemoved handles storage cleanup.
  }
}

addListenerSafe("tabs.onUpdated", chrome.tabs.onUpdated, (tabId, changeInfo) => {
  if (changeInfo.url !== undefined) handleNavigation(tabId);
});

// Same-document (SPA) navigations, e.g. pushState/replaceState.
// Note: this event lives on webNavigation, NOT tabs.
addListenerSafe(
  "webNavigation.onHistoryStateUpdated",
  chrome.webNavigation && chrome.webNavigation.onHistoryStateUpdated,
  (details) => handleNavigation(details.tabId)
);

addListenerSafe("tabs.onRemoved", chrome.tabs.onRemoved, (tabId) => {
  chrome.storage.session.remove(bufferKey(tabId)).catch(() => {});
});

// --- Settings changes ------------------------------------------------------

addListenerSafe("storage.onChanged", chrome.storage.onChanged, (changes, areaName) => {
  if (areaName !== chrome.storage.local) return;
  if (changes[SETTINGS_KEY]) settingsCache = null;
  const change = changes[SETTINGS_KEY];
  if (!change) return;
  const prev = { ...DEFAULT_SETTINGS, ...(change.oldValue || {}) };
  const next = { ...DEFAULT_SETTINGS, ...(change.newValue || {}) };
  if (next.liveMode && !prev.liveMode) {
    writeActiveBuffer();
  }
});

async function writeActiveBuffer() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab || tab.id == null) return;
    const buf = await getBuffer(tab.id);
    if (!buf || !buf.text) return;
    const res = await writeClipboard(buf.text);
    if (res.ok) await log("info", "bg", "live mode enabled — buffer pushed to clipboard");
    else await markBadgeError(tab.id);
  } catch (err) {
    await log("error", "bg", "failed to write active buffer on live-mode toggle", String(err));
  }
}

// Note: this runs every time the service worker wakes from sleep.
log("info", "bg", "service worker started", {
  version: chrome.runtime.getManifest().version
});