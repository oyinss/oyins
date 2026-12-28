# Oyins Native

Native Rust/Rune desktop frontend for the existing Oyins server (`apps/server`).
The server, wire contracts (`packages/contracts`), provider adapters and
database stay exactly as they are - this is Option 1: replace only the
frontend, keep upstream updates flowing through the backend.

Oyins (Electron/React) remains the fallback client and is untouched by this
directory. Both clients talk to the same server at the same time.

## Provenance

Based on the unofficial [t3code-rune](https://github.com/LAG-4/t3code-rune)
client (MIT, commit `21e450b`), itself built on
[Rune](https://github.com/anomalyco/rune). Upstream license and third-party
notices are kept in `LICENSE`, `THIRD_PARTY.md` and `licenses/`. Oyins
changes on top of it are limited to the package/binary name (`oyins-native`),
window/heading branding, and `OYINS_URL`/`OYINS_TOKEN` env aliases (the
upstream `T3_URL`/`T3_TOKEN` still work). Crate names `t3-contracts` /
`t3-client` are kept so upstream Rune-client changes can be merged with
minimal conflict.

## What works today

Inherited from the Rune client:

- Direct connection, bearer/ticket auth, reconnect with backoff, resubscribe
- Project sidebar, thread list (pinned first, search, pin/archive), timeline
  with markdown/code, reasoning, commands, file changes, plans, subagents
- Composer send/stop, model picker (provider rail, search, favorites,
  reasoning/speed/permissions), command palette (Ctrl/Cmd+K)
- Approval and option-question cards, full-thread diff panel
- New thread (root checkout) and add-existing-folder projects

Added for Oyins:

- **Terminal panel** (thread header button or palette): real server PTY over
  `terminal.open/attach/write`, rendered by a built-in VT100/xterm emulator
  (`src/terminal.rs` - SGR up to truecolour, scroll regions, alternate
  screen, 2,000-line scrollback, wide characters). Per-thread panels persist
  across thread switches and reconnects. Profile buttons match the Electron
  hover menu: **Default**, **Development** (`ai-dev`, green shield),
  **Personal** (`oyins`, purple user) - these use `term-1-development` /
  `term-1-personal` ids with `executionProfile`, so the saved-account
  restore path works exactly as in the web client. Font is Hack Nerd Font
  (JetBrainsMono Nerd Font Mono fallback). While the panel is open, typing
  goes to the terminal (Ctrl+letter, arrows with modifiers, F-keys, Alt
  prefixes); **Esc** hides the panel, **Ctrl+K** still opens the palette.
  The PTY grid is fixed at 120x30 for now.
- **Files panel** (header button or palette): `projects.listEntries`
  browsing (folders, `..`) and read-only `projects.readFile` viewer.
- **Settings** (gear in the sidebar header, or palette): connection status
  and controls, terminal font/profile reference, about box.

Verified live against an isolated Oyins test server: shell snapshot,
provider catalog, terminal spawn + write + output for the default and
`personal` profiles (`whoami` returns `oyins`), via `t3probe`
(`--terminal-cwd`, `--terminal-write`, `--terminal-profile`).

Full inherited status: `docs/UPSTREAM-PARITY.md` (a surface only counts as
done when verified against a real server, not a fixture).

## Remaining gaps

- Embedded browser / preview pane and its profiles
- Split terminal panes, dynamic terminal resize, mouse input in terminal
- File editing in the Files panel (viewer is read-only)
- Full Settings (appearance incl. terminal font size, providers, keybindings)
- Project favicons, Oyins logo assets (title text only so far), i18n
- Relay/T3 Connect, SSH environments, notifications, updater, deep links

## Build and run

Linux (Arch/Wayland works - exercised on Hyprland):

```sh
cargo run --release -p oyins-native
cargo test --locked -p t3-contracts -p t3-client
```

Or use the launcher script, which builds the release binary if needed and
then runs it:

```sh
./oyins-native
```

First build downloads and compiles Rune/wgpu and can take several minutes.
The normal Linux release binary is tens of MiB, excluding the server.
(Release builds are heavy: keep parallelism low - on a 4G-capped cgroup,
`-j1`/`-j2` avoids the OOM kill that parallel wgpu codegen causes.)

## Connect to a server

Keep an Oyins server running, mint a token for it (sharing/access settings
or the server CLI), then enter the URL and token in the connect screen, or:

```sh
OYINS_URL=http://127.0.0.1:3773 OYINS_TOKEN='<issued token>' cargo run --release -p oyins-native
```

For an isolated test server, use a throwaway data home - never point a test
server at the live user data directory:

```sh
# Terminal 1: isolated test home
t3 serve --base-dir /tmp/oyins-native-demo --port 4377
# Terminal 2: token for that same home
t3 auth session issue --base-dir /tmp/oyins-native-demo --token-only
```

Wire-protocol note: the client sends `orchestrationProtocol=2`, matching
`ORCHESTRATION_PROTOCOL_VERSION` in `packages/contracts`. If that version
(or the shell/thread payloads in `crates/t3-contracts`) drifts on an
upstream merge, the native client must be updated before it is used against
the new server - it is lenient about unknown fields, but renamed/removed
RPC methods (`orchestration.subscribeShell`, `subscribeThread`,
`launchThread`, `message.dispatch`, ...) will fail loudly.

## Updating

1. Update Oyins as usual (`t3update` on the Electron line).
2. Merge new `t3code-rune` commits here (crates first, then `src/`).
3. Re-check `crates/t3-contracts` against `packages/contracts` for protocol
   version / method / payload changes.
4. `cargo test --locked -p t3-contracts -p t3-client`, then a live pass
   against an isolated test server before daily use.
