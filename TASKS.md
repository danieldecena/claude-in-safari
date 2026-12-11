## Tasks
- [ ] Record the Workday batch-fill call count on the next Workday application (deferred 2026-10-13, no job in queue)

## Completed
### 2026-12-11 — cleared from Active
- [x] Fix iCloud Mail tab refusing scripts — root cause was restored-but-never-shown tabs having no main frame; `inPage` now wakes them
- [x] Keep the `debug_tab` probe in background.js (not an MCP tool; it found the unloaded-tab bug)
- [x] Safari speed T1: bench page tools, record baseline
- [x] Safari speed T2: parallel subframes + ad-frame skip
- [x] Safari speed T3: shadow DOM, 8s budget (checkVisibility measured, not kept)
- [x] Safari speed T4: async javascript (parked promise + poll); live-checked in Safari 27.2 2026-10-13
- [x] Safari speed T5: batch tool in the bridge -- b240952
- [x] Safari speed T6: recipes + skill upload copies (docs written, skills uploaded 2026-10-13)
- [x] Redraw the blurry toolbar icon (scripts/make-toolbar-icons.py); confirmed in Safari 2026-10-13
- [x] Toolbar popup dashboard (sessions, uptime, recent commands, versions); screenshot check pending
- [x] [you] Reinstall the app, then restart the bridge (new token)
- [x] Confirm the built appex bundles token-js (Xcode wiring) — 1830c7e
- [x] Check a real connection survives the 20s ping heartbeat -- see log
- [x] Window page text by the text field, not the JSON -- see log
- [x] Fix review findings 4-8 (tab race, timeout, Enter, set, caps) -- 2b67c50
- [x] Daniel: reopen the popup right after a command to explain Recent -- see log
- [x] Daniel: run /mcp reconnect claude-in-safari to load the page-text change
- [x] Live-check plain-text get_page_text paging after the reconnect -- see log
- [x] Review the extension code (background, content, popup) -- a2f7439
- [x] Write 10 read-only evaluation questions for the tools -- ac75ddf
- [x] Daniel: allow Claude in Safari on all websites (Safari and STP)
- [x] Live-check content.js v13: forged labels, hidden pin/password, one click -- seen 2026-12-11
- [x] Daniel: open the toolbar popup and send a screenshot -- seen 2026-12-11

- [x] Act inside iframes: computer, find, javascript
- [x] Fail fast on unknown javascript frameId — bff9b2c
- [x] Mask password field values in read_page and find
- [x] Slice 1: extension stays reachable in background
- [x] Slice 2: tabs_context and navigate from Claude Code
- [x] Slice 3: get_page_text, read_page, find
- [x] Slice 4: computer click, type, key, scroll
- [x] Slice 5: screenshot a tab
- [x] Slice 6: javascript_tool and console capture
- [x] Slice 7: token, docs, Browser Lanes entry
- [x] Reliability pass and console fix
- [x] tab, read_network and computer set tools
- [x] Claude icon for the extension and app

<!-- resume-footer -->
---
Plan approved 2026-09-29 12:17.

Sessions start in "plan" (permissions.defaultMode in
~/.claude/settings.json). Bypass is reachable in the Shift+Tab cycle only
when launched via `cb` (--allow-dangerously-skip-permissions); `yolo`
(--dangerously-skip-permissions) starts in bypass outright.

Only if Claude Code actually closed:

    claude --resume de6f14e0-3947-4c06-9f8b-254079c16e12

(`-c` resumes the most recent session; bare `--resume` opens a searchable picker.)
<!-- /resume-footer -->
