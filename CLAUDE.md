# Claude in Safari — working notes

Read README.md first for what this is and how the pieces connect.

## Rules that will bite you

- **pnpm, not npm** (bridge/). No Docker/colima. No paid services.
- **The manifest stays MV2.** MV3 service workers never load in Safari/STP and MV3
  event pages die after ~30s (slice 1 findings in
  `~/developer/_project-knowledge/plans/claude-in-safari.md`). Don't "modernize" it.
- **stdout belongs to MCP.** In `bridge/server.js`, every log line goes to stderr
  (use the `log` helper). One stray `console.log` corrupts the stdio transport.
- **No top-level bindings in `content.js`.** `tabs.executeScript` re-runs the file in
  the same isolated world; a top-level `const` throws a redeclaration SyntaxError on
  the second run. Everything lives inside the `window.__cis` version guard — bump
  `CIS_VERSION` when handlers change so already-open pages replace theirs, and bump the
  literal in the guard line above it to match (it cannot reference the const).
- **`CIS_TOKEN` is defined once**, in `extension/token.js`, which is gitignored: the repo
  is public and the token is the only thing keeping other local processes off the bridge.
  `sh scripts/make-token.sh` creates it (`--rotate` replaces it; `pnpm test` and
  `build-notarized.sh` call it). The bridge regex-parses `^const CIS_TOKEN = "(\w{32})"` from
  that file. Never paste the value into a tracked file, a doc or a commit message.
- **After touching `extension/`**, rebuild the app and reload the extension in Safari
  — the running extension is a copy inside the built `.appex`, not the source files.

## Build / run

```sh
sh scripts/make-token.sh   # once per checkout; the built extension carries this token
xcodebuild -project "Claude in Safari/Claude in Safari.xcodeproj" \
  -scheme "Claude in Safari" -configuration Debug \
  -derivedDataPath DerivedData build
cd bridge && pnpm spike   # connectivity check, no MCP
cd bridge && pnpm test    # protocol tests against a fake extension (~90s); uses CIS_PORT, not 18765
```

Shipping: `zsh scripts/build-notarized.sh`, then `zsh scripts/install-app.sh` (never a bare
`ditto`: it leaves two registered copies and every tab appears twice). Quit and reopen Safari
and STP afterwards. After a token change, reinstall the app BEFORE `/mcp reconnect`.
After a reinstall Safari also withdraws the extension's website access: page tools fail with
"This extension does not have access to this tab" until Settings > Extensions > Claude in Safari
> Edit Websites > Other Websites is set to Allow again (do it in STP too).
The Debug build above needs Apple Development signing (ad-hoc does not work) and is not installed.

## Adding or changing a tool

Register it with a `title` and `annotations: READ` or `ACT` (see `bridge/server.js`), and run
any text that can be long through `windowed()`. Runtime checks: `.claude/skills/verify/SKILL.md`.

## Testing changes end to end

Register the bridge locally (`claude mcp add claude-in-safari -- node "$PWD/bridge/server.js"`)
and drive it from a fresh Claude Code session. `ping` proves the socket;
`tabs_context` proves a live extension context; `read_page` on example.com proves
content-script injection.
