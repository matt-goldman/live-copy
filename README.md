# Live Copy

A browser extension that copies text to the clipboard in real time as you
select it — so you never lose a selection to an accidental click.

Targets **Chromium-based browsers first** (Manifest V3); Firefox support is
planned (see [Firefox roadmap](#firefox-roadmap)).

## How it works

```
content.js ──selection──▶ background.js ──▶ chrome.storage.session (per-tab buffer)
                              │                    │
                              │ (live mode on)     │ popup reads buffer
                              ▼                    ▼
                       offscreen document      popup.js (Copy / Clear /
                       (clipboard write)        settings / live toggle)
```

- **`content.js`** — injected into the top frame **and all iframes**
  (`all_frames: true`), so selections inside embedded frames are captured
  too. Listens for `selectionchange` (debounced ~200 ms) and sends the
  selected text to the background worker; the background attributes the
  selection to the page using the *tab's* URL, so cross-frame selections on
  one page merge into a single buffer.
- **`background.js`** — owns a per-tab buffer in `chrome.storage.session`,
  applies the de-duplication rules below, updates the toolbar badge, and in
  live mode asks an offscreen document to write to the clipboard.
- **`offscreen.html/js`** — a tiny Chromium-only document whose only job is
  `navigator.clipboard.writeText()`. Extension pages holding the
  `clipboardWrite` permission can write **without a user gesture**, which is
  what makes real-time copying possible (a content script reacting
  passively to selection events cannot).
- **`popup.html/js/css`** — shows the current tab's buffer, with **Copy**
  (the always-works manual fallback), **Clear**, the live-mode toggle, and
  settings.

### De-duplication rules

The extension never reads the clipboard (that would trigger permission
prompts), so it keeps its own **shadow buffer** and treats it as the source
of truth. When a new selection arrives on the same page:

| Situation | Behaviour |
| --- | --- |
| New text contains the buffer (selection grew, e.g. shift-click extend) | Replace the buffer |
| Buffer contains the new text (re-selected something already captured, e.g. double-clicking the same word) | Ignore |
| Texts are disjoint | Append with the configured separator |
| Different page (URL changed) | Clear the buffer and start over |

Hash-only URL changes (`#anchor`) do **not** count as a new page. Full page
navigations and SPA route changes (`pushState`) clear the buffer via
`tabs.onUpdated` and `webNavigation.onHistoryStateUpdated`; the buffer is
also keyed by tab and cleaned up when the tab closes.

### Settings (popup → Settings)

- **Live clipboard** (default off) — write the buffer to the clipboard as it
  changes. Turning it on immediately pushes the current buffer.
- **Min. selection length** (default 3 chars) — ignore tiny accidental
  selections.
- **Separator** (default blank line) — inserted between appended selections.

## Installing (Chromium, unpacked)

1. Open `chrome://extensions` (or `brave://extensions`, etc.).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Pin the extension and open any page. Select some text — the toolbar badge
   shows the number of captured selections, and the popup shows the buffer.
5. Toggle **Live clipboard** when you're happy with the capture behaviour.

Useful for debugging: the service worker has its own console ("service
worker" link on the extension card in `chrome://extensions`); the offscreen
document can be inspected from the same page.

## Permissions

- `storage` — the per-tab buffer (`session`) and settings (`local`).
- `clipboardWrite` — lets the offscreen/extension context write to the
  clipboard without a user gesture.
- `offscreen` — required to create the clipboard-writing document.
- `tabs` — reliable access to tab URLs so navigation can reset the buffer.
- `webNavigation` — needed for `onHistoryStateUpdated`, which detects
  same-document (SPA) route changes. Note this event lives on
  `webNavigation`, **not** `tabs` (using `tabs.onHistoryStateUpdated` throws
  and fails service-worker registration).

Notes on prompting: with this architecture there is **no runtime clipboard
prompt at all** — writes happen from the extension's own context, which
holds `clipboardWrite`. The only approval is the one-time install warning
shown when the extension is loaded; it persists until the extension is
uninstalled or disabled. (Prompting would only become a concern if we wrote
to the clipboard from *page* context, which we deliberately don't.)

## Debugging & diagnostics

- **Verbose logging** is controlled by the `debug` setting (on by default
  for now; toggle it under the popup's **Diagnostics** section).
- Where logs appear:
  - **Page console** (DevTools): content-script messages prefixed
    `[Live Copy][content]` — injection confirmation, each selection
    captured, and any `sendMessage` failures.
  - **Service worker console** (`chrome://extensions` → "service worker"
    link): background messages prefixed `[Live Copy][bg]` — every selection
    received, merge decision, buffer update, and clipboard write result.
  - **Popup → Diagnostics**: the last ~120 pipeline events, a capped ring
    buffer in `storage.session` that both contexts feed into.
- **Run checks** verifies, for the current tab: granted permissions,
  `storage.session` writability, offscreen API availability, the current
  settings, and — most importantly — whether the content script is actually
  injected (via a ping with a timeout).
- **Test clipboard write** exercises the offscreen write path in isolation
  (it overwrites the clipboard contents with a test string).
- If "Run checks" reports the content script is not responding, likely
  causes are: a restricted page scheme (`chrome://`, the web store), an
  enterprise policy blocking injection, or the extension being disabled for
  the site. Note that page CSPs do **not** block content scripts — they run
  in an isolated world — so a CSP message in the page console about the
  page's own scripts is not our problem; the ping check is definitive.

## Known limitations

- **Selections inside `<input>`/`<textarea>` are not captured** —
  `window.getSelection()` doesn't cover form fields. Selections inside
  `<iframe>`s *are* captured (the content script runs in all frames).
- **External copies aren't detected.** If you copy something elsewhere
  (Ctrl+C in another app), the shadow buffer goes stale and the next append
  may re-include old text. Detecting this would require reading the
  clipboard (prompt + polling), which isn't worth it yet; **Clear** in the
  popup is the escape hatch.
- **Partial overlaps** (neither selection contains the other, but they share
  words) are appended as new material; perfect overlap detection isn't
  possible in general.
- **Offscreen documents are Chromium-only**, so live mode needs a different
  mechanism on Firefox.

## Firefox roadmap

1. Replace the offscreen-document clipboard path. Options: write from the
   content script on `mouseup` (pointerup grants transient activation), or
   keep the buffer-only mode and rely on the popup's Copy button.
2. Guard/branch browser-specific code (e.g. `chrome.offscreen` existence
   checks) or split into per-browser builds.
3. `browser_specific_settings.gecko` is already in the manifest; test with
   `about:debugging` → "Load Temporary Add-on".

## Project layout

```
manifest.json     MV3 manifest (permissions, content script, action, SW)
content.js        Selection watcher (debounced selectionchange)
background.js     Buffer owner: dedupe rules, badge, navigation reset, live writes
offscreen.html    Clipboard-worker document (Chromium)
offscreen.js      Handles clipboard-write messages
popup.html        Popup UI
popup.css         Popup styles
popup.js          Popup logic: render buffer, copy/clear, settings, live toggle
```

## AI Disclosure Statement

Pretty much 100% vibe coded. I created the repo, gave the agent a prompt, and then tested
what it build, and provided feedback and diagnostics to help iterate until it worked. With
that said I fed it much of the design and architecture, and just let it write the code.    

Built entirely offline using Qwen4-35B-A3B-NVFP4 in [Basalt](https://github.com/jesdga95/basalt)
and [OpenCode](https://opencode.ai/).
