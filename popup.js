// Live Copy — popup.
//
// Shows the current tab's captured buffer, offers a manual Copy (the
// always-works fallback) and Clear, toggles live mode, and edits settings.

const SETTINGS_KEY = "settings";

const DEFAULT_SETTINGS = {
  liveMode: false,
  minChars: 3,
  separator: "\n\n",
  debug: false
};

const SEPARATORS = {
  paragraph: "\n\n",
  newline: "\n",
  space: " "
};
const SEPARATOR_KEYS = Object.fromEntries(
  Object.entries(SEPARATORS).map(([key, value]) => [value, key])
);

const els = {
  live: document.getElementById("live"),
  meta: document.getElementById("meta"),
  text: document.getElementById("text"),
  copy: document.getElementById("copy"),
  clear: document.getElementById("clear"),
  status: document.getElementById("status"),
  minChars: document.getElementById("minChars"),
  separator: document.getElementById("separator"),
  debug: document.getElementById("debug"),
  runChecks: document.getElementById("runChecks"),
  testClipboard: document.getElementById("testClipboard"),
  checkResults: document.getElementById("checkResults"),
  recentLog: document.getElementById("recentLog")
};

let currentTabId = null;
let statusTimer = null;

const bufferKey = (tabId) => `buf:${tabId}`;

function setStatus(message) {
  els.status.textContent = message || "";
  if (statusTimer) clearTimeout(statusTimer);
  if (message) {
    statusTimer = setTimeout(() => {
      els.status.textContent = "";
    }, 4000);
  }
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url || "";
  }
}

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function render() {
  if (currentTabId == null) {
    els.meta.textContent = "No active tab.";
    els.text.textContent = "";
    els.copy.disabled = true;
    els.clear.disabled = true;
    return;
  }

  const key = bufferKey(currentTabId);
  const data = await chrome.storage.session.get(key);
  const buf = data[key];
  const hasText = Boolean(buf && buf.text);

  els.text.textContent = hasText ? buf.text : "";
  els.meta.textContent = hasText
    ? `${buf.text.length.toLocaleString()} char${buf.text.length === 1 ? "" : "s"}` +
      ` · ${buf.chunks} selection${buf.chunks === 1 ? "" : "s"} · ${shortUrl(buf.url)}`
    : "";
  els.copy.disabled = !hasText;
  els.clear.disabled = !hasText;
}

async function renderSettings() {
  const settings = await getSettings();
  els.live.checked = settings.liveMode;
  els.minChars.value = settings.minChars;
  els.separator.value = SEPARATOR_KEYS[settings.separator] || "paragraph";
  els.debug.checked = settings.debug;
}

async function saveSettings(patch) {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const next = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}), ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
}

els.copy.addEventListener("click", async () => {
  const text = els.text.textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    setStatus("Copied to clipboard.");
  } catch (err) {
    setStatus("Copy failed: " + String((err && err.message) || err));
  }
});

els.clear.addEventListener("click", async () => {
  if (currentTabId == null) return;
  const res = await sendToBackground({ type: "clear-buffer", tabId: currentTabId });
  if (res && res.ok) {
    setStatus("Buffer cleared.");
    await render();
  } else {
    setStatus("Could not clear the buffer: " + ((res && res.error) || "no response"));
  }
});

els.live.addEventListener("change", async () => {
  await saveSettings({ liveMode: els.live.checked });
  setStatus(
    els.live.checked
      ? "Live clipboard on — the buffer is copied as it changes."
      : "Live clipboard off — use Copy to grab the buffer."
  );
});

els.minChars.addEventListener("change", () => {
  const value = Number.parseInt(els.minChars.value, 10);
  const clamped = Number.isFinite(value)
    ? Math.min(Math.max(value, 1), 1000)
    : DEFAULT_SETTINGS.minChars;
  els.minChars.value = clamped;
  saveSettings({ minChars: clamped });
});

els.separator.addEventListener("change", () => {
  saveSettings({ separator: SEPARATORS[els.separator.value] || "\n\n" });
});

// --- Diagnostics -----------------------------------------------------------

function renderChecks(report) {
  els.checkResults.textContent = "";
  for (const c of report.checks || []) {
    const li = document.createElement("li");
    li.className = c.ok ? "ok" : "fail";
    li.textContent = `${c.ok ? "✅" : "❌"} ${c.name}: ${c.detail}`;
    els.checkResults.append(li);
  }
  renderRecent(report.recent || []);
}

function renderRecent(entries) {
  els.recentLog.textContent = entries
    .map((e) => {
      const time = new Date(e.t).toLocaleTimeString();
      const data =
        e.data !== undefined
          ? " " + (typeof e.data === "string" ? e.data : JSON.stringify(e.data))
          : "";
      return `${time} [${e.scope}] ${e.message}${data}`;
    })
    .join("\n");
}

async function sendToBackground(message) {
  // A rejection here usually means the service worker crashed on startup —
  // surface it rather than swallowing it.
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

els.runChecks.addEventListener("click", async () => {
  if (currentTabId == null) {
    setStatus("No active tab to check.");
    return;
  }
  setStatus("Running checks…");
  const res = await sendToBackground({ type: "check-tab", tabId: currentTabId });
  if (res && res.checks) {
    renderChecks(res);
    const failed = res.checks.filter((c) => !c.ok).length;
    setStatus(failed ? `${failed} check(s) failed — see details.` : "All checks passed.");
  } else {
    setStatus("Checks failed: " + ((res && res.error) || "no response from background"));
  }
});

els.testClipboard.addEventListener("click", async () => {
  setStatus("Testing clipboard write…");
  const res = await sendToBackground({ type: "test-clipboard" });
  if (res && res.ok) {
    setStatus("Clipboard write OK — the clipboard now holds the test string.");
  } else {
    setStatus("Clipboard write failed: " + ((res && res.error) || "no response from background"));
  }
});

els.debug.addEventListener("change", async () => {
  await saveSettings({ debug: els.debug.checked });
  setStatus(
    els.debug.checked
      ? "Verbose logging on — see page console and the log below."
      : "Verbose logging off."
  );
});

// Re-render live while the popup is open.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== chrome.storage.session) return;
  if (currentTabId != null && changes[bufferKey(currentTabId)]) {
    render();
  }
});

(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  currentTabId = tab && tab.id != null ? tab.id : null;
  await Promise.all([render(), renderSettings()]);
})();