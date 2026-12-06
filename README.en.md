# Zen-Dock

[![CI](https://github.com/TimZenCN/Zen-Dock/actions/workflows/ci.yml/badge.svg)](https://github.com/TimZenCN/Zen-Dock/actions/workflows/ci.yml)

**A local service panel.** Supervise long-running services, fire one-shot scripts, and serve static pages — all from one window.

`Node 20+` · `Zero dependencies` · `No build step` · `MIT` · `Windows`

English | [简体中文](README.md)

<img src="docs/images/main.png" width="880" alt="Zen-Dock main window">

## Requirements

- **Core:** Node 20+, zero dependencies
- **Desktop window:** Python 3.10+ and the system WebView2 runtime
- Windows is the primary target. The core runs on Linux/macOS; the desktop shell degrades there.

## Features

- **Zero dependencies, no build step.** No `npm install`, no bundler. `node index.mjs` and you're up.
- **Four item types in one panel.** Long-running services, one-shot scripts, static pages, and Windows direct launch.
- **Logs outlive the hub.** One file per service at `logs/<id>.log`, timestamped and tagged by stream, rotated at 2MB. After a crash and a restart, the output is still there.
- **A real desktop window.** Not a browser wrapper: frameless, self-drawn title bar, tray, global hotkey, launch on login.
- **Ring dock.** Hit `Alt+X` and eight sectors bloom around your cursor — one click to start. True per-pixel alpha, not fake transparency.
- **CLI.** `zd` covers everything, with `--json` output for scripts and AI agents.
- **Live config reload.** Edit `hub.config.json` and it picks up immediately. The page and the CLI touch the same file.

## Getting started

### Windows installer

Run `Zen-Dock-Setup.exe` and open Zen-Dock from the Start menu. Setup runs per user, includes the Node.js and Python runtimes Zen-Dock uses, and runs Microsoft's WebView2 bootstrapper if the runtime is missing.

Configuration, state, logs, and WebView2 data live under `%LOCALAPPDATA%\Zen-Dock`. Upgrading and uninstalling preserve that directory. To migrate from a source checkout, exit the old desktop app, open **Zen-Dock CLI** from the Start menu, and run this before opening the new desktop app:

```powershell
zd import-config "D:\old-checkout\hub.config.json"
```

Import keeps the original file and preserves the locations of relative working directories, scripts, and sites. If the destination already has a configuration, move it to a backup location before retrying. Managed services and scripts still use the runtimes required by their own commands.

Build on Windows x64 with Python 3.13 and Inno Setup 6. Install the dependencies in `packaging/requirements-build.txt` and run `python packaging/build.py` to produce `dist\Zen-Dock-Setup.exe`. Windows CI builds the installer and tests in-place upgrades.

### In the browser

```bash
node index.mjs                 # start and open a browser
node index.mjs --no-open       # don't open
node index.mjs --port 7718     # change the port (hub port is --hub-port)
```

Defaults to `http://127.0.0.1:7717`. On Windows you can also double-click `zen-dock.ps1` (`-Restart` kills whatever holds the port first).

### Desktop window

Double-click `zen-dock-window.bat`. **First run:** execute `shell/setup.bat` once — it creates `.venv` and installs pywebview / pystray / pillow / numpy (needs Python 3.10+).

The window is frameless; the title bar and the three window buttons are drawn by the page:

- Drag the title bar to move, double-click to maximize, 5px edge zones to resize
- What closing does is a setting: quit, or minimize to tray
- `--hidden` starts straight into the tray (**this is what launch-on-login registers**, so nothing pops up at boot); the main window and WebView2 are created on first open.

**The shell is optional.** `index.mjs` stays a zero-dependency Node server — skip pywebview and use the browser. If something is already listening on the port, the window attaches to it, and closing the window **won't** kill that server.

### CLI

```powershell
.\install-cli.ps1          # adds to user PATH, leaves system PATH alone, no admin needed
```

Open a **new terminal** afterwards and `zd` works. `-Status` to check, `-Uninstall` to revert. The old PATH is backed up to `shell/path-backup-<timestamp>.txt`.

## Screens

### Ring dock

Press `Alt+X` and it appears at the cursor. Eight sectors: Home is pinned at 12 o'clock, the rest follow the order set in Settings. Each carries an icon, a name, and a status color — green running, red failed, gray stopped.

<img src="docs/images/ring.png" width="420" alt="Ring dock">

Click empty space or press the hotkey again to dismiss, with a collapse animation. Entrance uses an overshoot curve; exit is its exact mirror (a brief wind-up, then collapse). Hovering a sector crossfades its color over 120ms. Frames are time-driven by the message loop rather than `WM_TIMER` — repeated invocations hold a steady 22 frames / 366ms.

### Settings

Five groups on the left: General / Window / Dock / System / About. **Animation** lives under General: mode (full / reduced / off) and a tempo slider (100–800ms). The tempo is a global baseline — both the ring's bloom duration and the multiplier for every UI transition — with live preview while dragging. If the OS requests reduced motion, "full" automatically degrades to "reduced".

<img src="docs/images/settings.png" width="720" alt="Settings">

<img src="docs/images/motion.png" width="720" alt="Animation settings">

### About

Version, author, license, environment, paths, shortcuts.

<img src="docs/images/about.png" width="720" alt="About">

Metadata comes from `package.json` (`author` / `repository` / `license`) — nothing hard-coded. The update check hits GitHub's `releases/latest` from the server and caches for 10 minutes (unauthenticated API allows 60 requests/hour).

## Item types

| kind | What it is | Key fields |
|---|---|---|
| `service` | Long-running process with a port and health check | `cmd` `args` `cwd` `port` `url` `urlFrom` |
| `script` | One-shot script | `shell` `path` `params` |
| `page` | Static page or directory, served at `/s/<id>/` | `dir` `entry` |
| `launch` | Open Windows files, folders, or app entries | `targets` |

```json
{
  "id": "api",
  "kind": "service",
  "name": "API Server",
  "cmd": "node",
  "args": ["server.js"],
  "cwd": "./services/api",
  "port": 8080,
  "url": "http://127.0.0.1:8080/"
}
```

### When the service announces its own address

Some services print their real URL after starting, and it changes every time (typically a one-time token). Set `urlFrom` and the hub matches it in the output, taking the first capture group as the URL:

```json
{
  "id": "dsh-web",
  "kind": "service",
  "cmd": "node",
  "args": ["D:/tools/node_modules/@deepseek-ai/dsh/lib/bin.js", "web", "--no-open"],
  "port": 3080,
  "urlFrom": "dsh web: (http\\S+)",
  "startTimeoutMs": 30000
}
```

The captured address goes into `runtime.url`; "Open" and `zd open` prefer it. Startup waits for the address to appear (10s default, `urlWaitMs`) so you don't click the moment it turns green and hit a 401.

### Script parameters

`shell` accepts `powershell` / `python` / `bat`. `params` render as inputs in the detail view:

```json
{
  "kind": "script",
  "shell": "powershell",
  "path": "./scripts/deploy.ps1",
  "params": [
    { "name": "port", "flag": "--port", "type": "number", "default": 8080 },
    { "name": "verbose", "flag": "--verbose", "type": "boolean", "default": false }
  ]
}
```

### Direct launch on Windows

Choose **直接启动文件** when adding an item in the panel. Enter one file, folder, or `shell:AppsFolder\AppId` per line. Windows receives the requests in list order and the apps can run concurrently. Relative paths are based on the config directory. This feature calls the system Shell through Windows Script Host.

```powershell
zd add launch my-tools --target 'D:\Tools\MyApp.lnk' --target 'D:\Documents'
zd edit my-tools --target 'D:\Tools\MyApp.exe' --target 'D:\Documents'
zd open my-tools
```

Each edit with `--target` replaces the entire ordered list.

## Configuration

Everything lives in `hub.config.json`. Edit it by hand (hot reload) or use "+ Add" in the page.

The panel and offline CLI share a write lock. If a process was forcibly terminated during a save, verify that no Zen-Dock process is writing the configuration, then remove the leftover empty `hub.config.json.lock` directory and retry.

On first run it's copied from `hub.config.example.json`. **`hub.config.json` is gitignored** — it holds absolute paths and is personal. Paths starting with `./` in the template resolve against the project root, so the example works on any machine.

Dock-related settings:

```json
"dockMode": "ring",
"dockItems": ["api", "web", "build", "deploy", "backup", "notes"]
```

`dockItems: null` means "never configured" and auto-fills the first 7 enabled items; an explicit `[]` means "none". Add `shortName` to an item to control the label inside the ring.

## CLI

```
zd                        list everything
zd status                 hub itself: address, item count, what's running
zd start <id>             start, returns after the port responds
zd stop <id>              stop, kills the whole process tree
zd restart <id>
zd run <id> [--flag val]  run a script, flags mapped from params
zd logs <id> [-f] [-n 50] tail logs, -f follows
zd open <id>              open a page or a direct-launch item
zd add / zd edit / zd rm  create, edit, delete
zd settings [key=value]   read or write settings
zd stop-all               stop everything
zd up                     run the hub in the foreground
zd help [command]
```

`zd add` with no arguments walks an interactive wizard; with arguments it writes directly:

```bash
zd add service api --name "API Server" --cmd node --args "server.js" --port 8080
zd add script deploy --shell powershell --path "run.ps1"
zd add page notes --dir "./sites/notes"
```

**When the hub isn't running**, `list` `show` `add` `edit` `rm` `settings` still work (they read and write the config file); `start` `stop` `run` `logs` `open` fail — process state only exists in the hub's memory, and a CLI that spawns on its own would fight the panel.

Every command supports `--json`:

```bash
zd --json list | jq '.items[] | select(.runtime.status == "running") | .id'
```

Exit codes: `0` ok, `1` error, `2` hub not running. `--no-color` or `NO_COLOR` disables color; redirected output disables it automatically.

## Design notes

**Zero dependencies.** No bundler, no framework, no `node_modules`. The cost is UI written as template strings in a single `lib/panel.js`; the payoff is that a clone runs immediately and won't rot in six months.

**State is decided by the port.** `starting → running` is gated on a **TCP connect**, not "the process started". A green card means "the port actually accepts connections". Services without `port` fall back to liveness checks.

**Stopping means killing.** On Windows, Node's `SIGTERM` is `TerminateProcess`, and `taskkill` without `/F` sends `WM_CLOSE`, which only reaches GUI windows. So stop is always `taskkill /PID x /T /F` — the whole tree, otherwise `npm run dev`'s grandchildren keep the port. Services that need cleanup should handle signals themselves.

**Start deduplication.** Port checks can't see duplicate instances without a port, or ones still booting. So before spawning, the hub scans full command lines (PowerShell + CIM) and **adopts** a matching process instead of spawning another. Matching uses a fingerprint: executable name plus every argument token, order-independent, slashes normalized. Disable per item with `"dedupe": false`.

**Opening the page on a repeated start.** Starting a service that is already running (or adopting it via dedupe) never spawns a second instance; if it has a web page, the hub opens it: the real URL captured from output (`urlFrom`) wins, then the configured `url`, then `http://127.0.0.1:<port>/` when a port is set. If none of those exist it skips and says so in the CLI and the item log. Turn it off with the `autoOpenOnDuplicate` setting (on by default) via `zd settings autoOpenOnDuplicate=false` or the settings pane.

**Adoption.** On restart, the hub checks the command line of a process found by recorded PID or listening port against the service configuration. Newer state records also carry creation or start times to detect reused PIDs. Adopted processes are marked `external: true`, and their creation time is verified again before stopping them. Port readiness checks have a deadline.

**Encoding.** Child output is split on `\n` at the byte level and then decoded, falling back from strict UTF-8 to GBK — so GBK `.bat` files and Chinese output from PowerShell 5.1 both come through intact. Python gets `PYTHONUTF8=1` and `-u` for real-time output.

**No auto-restart on crash.** It's a personal tool. If it crashes, read the log and fix the bug; auto-restart only hides it.

## Security

Binds to `127.0.0.1` only, and validates `Origin` plus `Sec-Fetch-Site`.

That check isn't paranoia: any page you have open can `fetch('http://127.0.0.1:7717/api/items/x/run')`. Without validation, every website has a script-execution backdoor into your machine.

External links go through `/api/open-external`; the frontend can only pass `kind` (`author` / `repo` / `releases` / `license`) and the real URL is assembled server-side from `package.json`. That endpoint cannot open an arbitrary URL.

No token, because it's local-only. For LAN access you'd add your own.

## Known limitations

- **Absolute paths in static pages 404.** The site root is `/s/<id>/`, not the domain root, so `/css/a.css` won't resolve. Injecting `<base>` only fixes relative paths.
- **On-disk logs keep one generation.** `logs/<id>.log` rotates to `.log.1` at 2MB, overwriting the previous one. They answer "where did it just crash", not "what happened last month". The in-memory buffer holds 500 lines for SSE replay and matches the file.
- **No reverse proxy.** Each service keeps its own port; the hub only discovers, starts, stops, and links.
- **The desktop shell is Windows-only in practice.** `taskkill`, `CREATE_NO_WINDOW`, `MessageBoxW` are Windows branches, and it needs the system WebView2 runtime.
- **Long names don't fit in the ring.** Two limits: character count (CJK = 2 units, others = 1, cap 10 units = 5 CJK chars), then pixel width (~85px at 13px bold). Overflow gets an ellipsis; use `shortName` to control it.
- **Silent start creates no main window.** WebView2 is initialized on the first request from the tray, the wake socket, or the ring's home button, which adds ~0.3–0.6s; once created, it also stays resident while hidden in the tray until the app exits.
- **The ring gets clipped near screen edges.** The window centers on the cursor without clamping — clamping would offset the ring from the cursor. Deliberate trade-off.
- **The panel dock has no exit animation on focus loss.** That path destroys the window directly from Python; calling WebView2's `evaluate_js` from a worker thread hits COM threading restrictions. JS-controlled exits (clicking a card, opening logs) do fade out. Restoring the main window from the tray fades in inside the page, not at the Win32 layer.
- **Hotkeys are globally exclusive.** Once registered, no other app receives that combo. Change it in Settings if it collides.
- **The tray icon may be collapsed by Windows.** New icons go into the `^` overflow by default; drag it out to pin it.
- **Ctrl+C for `zd` is only reliable in a real terminal.** Windows has no POSIX signals; `kill -INT` from Git Bash may not arrive. Press it again — the second one force-quits.
- **`--port` is the item's port; the hub port is `--hub-port`.**
- **Scripts that launch via `Start-Process` show as "done", not "running".** The script exits immediately and the real process lives outside the hub — no logs, no stopping it. That's the script's own design.

## Layout

```
index.mjs                    entry point
zen-dock.ps1                 browser launcher (PowerShell)
zen-dock-window.bat          desktop window launcher
zd.cmd / zd                  CLI wrapper
install-cli.ps1              adds project to user PATH (idempotent + backup)
hub.config.example.json      config template (tracked)
hub.config.json              your config (gitignored, auto-created)
bin/zd.mjs                   CLI entry: parsing, dispatch, help
lib/
  server.js                  routing + Origin check + SSE
  config.js                  config validation (atomic writes) + path resolution
  services.js                spawn / health check / kill / adopt / dedupe
  scripts.js                 three shells + argument building
  logs.js                    ring buffer + disk rotation + GBK fallback decoding
  sites.js                   static hosting + <base> injection
  system.js                  browser / explorer / autostart / about info
  panel.js                   admin page + panel dock (inline CSS/JS)
  cli/                       client / format / commands
shell/
  desktop.py                 desktop shell (pywebview + WebView2 + pystray)
  ring.py                    ring dock: layered window + GDI+ painting
  hotkey.py                  global hotkey (RegisterHotKey)
  setup.bat                  creates .venv on first run
sites/<id>/                  static pages
logs/<id>.log                per-service logs (generated at runtime, ignored)
test-scripts/                tests and diagnostics
  run.mjs                    single entry point (what `npm test` runs)
  fixtures/                  smoke fixtures for the three shells
docs/images/                 README screenshots
```

## Development

```bash
npm test            # syntax + logs + fingerprint matching; no hub, no .venv
npm run test:all    # adds isolated end-to-end checks
```

`npm test` is what CI runs. It checks JavaScript syntax, Python syntax when a `.venv` is available, log handling, process fingerprints, and repeated-start URL selection. The full suite uses temporary directories and a random loopback port, so it can run alongside your own hub.

Running one on its own:

```bash
node test-scripts/smoke.mjs          # isolated hub, concurrent writes and three shells (Windows)
node test-scripts/dedupe.mjs         # command-line fingerprint matching, 9 cases
node test-scripts/dedupe-e2e.mjs     # real processes, adoption, concurrent starts and restart
node test-scripts/logs.mjs           # disk write, rotation, clear, and failure recovery

.venv/Scripts/python.exe test-scripts/probe_ring_draw.py         # bitmap alpha
.venv/Scripts/python.exe test-scripts/probe_ring_window.py       # Win32 plumbing
.venv/Scripts/python.exe test-scripts/probe_ring_transparent.py  # screen composition
.venv/Scripts/python.exe test-scripts/probe_ring_fps.py          # frame rate / stability, 3 runs

.venv/Scripts/python.exe test-scripts/snap_panel.py              # UI screenshots
.venv/Scripts/python.exe test-scripts/shot_readme.py             # README images
```

Use `snap_panel.py` to check UI changes without opening and closing the window repeatedly.

## License

[MIT](LICENSE) © 2026 TimZenCN
