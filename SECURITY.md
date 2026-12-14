# Security Policy

## Summary

Live Copy is a fully local browser extension. It makes **no network
requests**, stores captured text only in memory (`chrome.storage.session`,
cleared on browser exit), never reads the clipboard, and communicates with no
server or third party. See the **Privacy & security** section of the README
for the full data-handling model.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report them privately via GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/repository-security-policies/privately-reporting-a-security-vulnerability)
for this repository, or contact me directly.

Please include:

- A description of the issue and its impact.
- Steps to reproduce, and ideally a proof of concept.
- The browser and version you tested on.

## Scope

**In scope:**

- Vulnerabilities that could expose a user's selected/captured text.
- Ways a malicious page could abuse the extension (e.g. via message passing
  or a programmatically manipulated selection).
- Privilege/permission problems, injection, or clipboard-related exploits.

**Out of scope:**

- Issues in third-party sites the extension happens to visit.
- Theoretical concerns without a demonstrated exploit.

## Threat-model notes

- Web pages **cannot** message the extension (`externally_connectable` is not
  set); only the extension's own content script talks to the background
  worker.
- Privileged background operations (clear buffer, run diagnostics, test
  clipboard write) are restricted to the extension's own pages
  (popup/offscreen), never to page content scripts.
- A page can programmatically change the selection, which — with live mode
  enabled — could place attacker-chosen **plain text** on the clipboard. This
  cannot execute code, read the clipboard, or exfiltrate data, and is
  considered low severity.
- Captured text is held only in memory for the current tab and is never
  written to disk or transmitted.
