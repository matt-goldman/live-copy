// Live Copy — offscreen document.
//
// Performs clipboard writes on behalf of the background service worker.
// Only used on Chromium < 157; newer versions write directly from the
// service worker (see background.js).
//
// Why not navigator.clipboard.writeText()? Offscreen documents can never be
// focused, and the async Clipboard API requires a focused document, so
// writeText() ALWAYS fails here with "Document is not focused". The
// workaround (used by Google's official cookbook.offscreen-clipboard-write
// sample) is document.execCommand('copy') against a selected <textarea>.

const textEl = document.querySelector("#text");

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "clipboard-write") return undefined;

  let ok = false;
  let error = null;
  try {
    textEl.value = msg.text == null ? "" : String(msg.text);
    textEl.select();
    ok = document.execCommand("copy");
    if (!ok) error = "document.execCommand('copy') returned false";
  } catch (err) {
    error = String((err && err.message) || err);
  }

  sendResponse({ ok, error });
  return undefined; // Synchronous response.
});