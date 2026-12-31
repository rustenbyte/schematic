# Installing schematic

schematic is made for the Mac and also runs on [Windows](#on-windows), for the desktop. It is a personal tool: this works,
and it is not polished for others yet. Read [what it trusts](../SECURITY.md#what-it-trusts) first.

## On the Mac

You need:

- macOS on Apple silicon, with [Homebrew](https://brew.sh) in its usual place;
- Node 24.15 or later, tmux and uv: `brew install node tmux uv`. uv fetches the Python the engine needs;
- [Claude Code](https://code.claude.com/docs), installed with its own installer (`~/.local/bin/claude`) and signed in with
  your subscription;
- for the GitHub view and accepting work, `gh` (`brew install gh`), signed in with `gh auth login`.

```sh
git clone https://github.com/rustenbyte/schematic.git
cd schematic
ops/install.sh
```

The script builds the web app, writes `~/.schematic/config.json` if it isn't there yet, and installs the hub as a
launchd agent (`com.schematic.hub`). The agent starts at login and restarts the hub if it stops. Open
<http://127.0.0.1:4400>. The clone is what runs, so leave it where it is.

Your projects are the git repositories one level below `~/dev/projects`. Keep them elsewhere? Set `roots` in the
[settings](#settings) and restart the hub:

```sh
launchctl kickstart -k gui/$(id -u)/com.schematic.hub
```

**If workflows do not start**, the hub probably looks for a program in the wrong place: the script finds tmux and claude
anywhere on your PATH, and the hub does not. Set `tmuxBin`, `claudeBin` and `ghBin` to what `which` says. The hub's log is
`~/.schematic/hub.log`.

### Updating

```sh
git pull && ops/install.sh
```

Your settings and chats stay. The database is brought up to date as the hub starts, and going back to an older version
is not tested: copy `~/.schematic/hub.db` first if you may want to.

### Removing it

```sh
launchctl bootout gui/$(id -u)/com.schematic.hub
rm ~/Library/LaunchAgents/com.schematic.hub.plist
tmux -L schematic kill-server          # ends every chat that still runs
```

What is left is `~/.schematic` (every chat, the settings, the speech models), `~/.cache/schematic` (the scans), the
clone, and in each project the worktrees under `.claude/worktrees`, which may hold work not pushed yet. If you served it to
your phone, `tailscale serve reset` ends that, with anything else you serve that way.

## On Windows

The app also runs on Windows 10 (1809 or later) and 11, without administrator rights. It needs Node 24.15 or later
(the zip from nodejs.org unpacks into any folder), git, uv and Claude Code, signed in.

```powershell
ops\install.ps1                      # -Node <node.exe> and -Claude <claude.exe> name them where they are not on the PATH
```

The Node it found runs the hub, and comes first on the PATH of what the hub starts: the apps, the web app's build
and the workflows, also where an older Node is on your PATH.

The script sets up the map engine, builds the web app, writes `%USERPROFILE%\.schematic\config.json` if it isn't
there yet, and puts a shortcut in your Startup folder that starts the hub at each sign-in and again if it stops.
So accepted work on schematic goes live here as on the Mac: the hub restarts itself. `ops\hub.ps1 restart` (and
`start`, `stop`, `status`) is what `launchctl kickstart` is on the Mac. Open
<http://127.0.0.1:4400>.

What is different there:

- **No tmux.** Each workflow's claude runs in a pseudoconsole (ConPTY) of its own, kept by a small host
  (`hub/src/conpty_host.py`, run by the engine's Python) that outlives the hub as a tmux session does. The Console
  shows it; there is no terminal of your own to attach to it.
- **No Unix sockets.** The plugin reaches the hub on a port of 127.0.0.1 (`linkPort`), and the hub reaches the engine
  and each terminal on a free one. Each request carries a secret: see [SECURITY.md](../SECURITY.md).
- **Projects on a network share.** Git refuses a worktree there until its folder is a `safe.directory` in your git
  settings, and each workflow has a worktree of its own: add a pattern for the project's `.claude/worktrees/*`, or set
  `worktrees` to `false`.
- **Under an organization's Claude plan** (Team, Enterprise), Claude Code passes by the hooks of a plugin of your own
  that answer for you or tell Claude something. Permission requests, Claude's questions and its plans then wait in
  the terminal: the chat says so, and you answer them in the Console. What Claude hears at the start of a workflow
  (its worktree, how to show an image) the hub says itself there.
- **Not there yet:** speech and voice mode, and the phone (`ops/tailscale-serve.sh`).

## On your phone

1. Connect the Mac to your tailnet with `tailscale up`. In the Tailscale admin console, turn on MagicDNS and HTTPS
   certificates.
2. Run `ops/tailscale-serve.sh`. It serves the hub at `https://<mac>.<tailnet>.ts.net` to your own devices only, and
   prints your login.
3. Add that login to `allowedLogins` in `~/.schematic/config.json`, then restart the hub:
   `launchctl kickstart -k gui/$(id -u)/com.schematic.hub`.
4. Open the address on your phone and add it to the Home Screen.
5. Open the app from the Home Screen and set Notifications to On under Settings. A first notification arrives at once.

## Always reachable

To use it from your phone at any time, the Mac should never sleep (`sudo pmset -a sleep 0`), should start again after a power
cut (`sudo pmset -a autorestart 1`), and should log in automatically: the hub runs in your login session, where claude
finds your subscription in the Keychain. FileVault turns automatic login off. With it on, which is safer, you unlock the
Mac yourself after each restart.

## Speech

Dictation needs whisper.cpp and two models on the Mac, about 1.6 GB in all. The hub never downloads anything itself.

```sh
brew install whisper.cpp
mkdir -p ~/.schematic/models && cd ~/.schematic/models
curl -fLO https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin
curl -fLO https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin
```

The second is Silero's voice detection: it skips silence, where Whisper otherwise makes up lines such as subtitle
credits. The hub starts whisper.cpp on a socket in `~/.schematic/run` when a recording begins, and stops it after ten
minutes unused. A short recording takes well under a second.

## Settings

All settings live in `~/.schematic/config.json`. Everything is optional:

| Key | Default | |
| --- | --- | --- |
| `port` | `4400` | on 127.0.0.1 only |
| `roots` | `["~/dev/projects"]` | each git repository one level below a root is a project; New project makes them here |
| `pinned` | `[]` | more project folders |
| `allowedLogins` | `[]` | Tailscale logins allowed in through Serve; when empty, the hub works only on the Mac itself |
| `idleStopMinutes` | `60` | stops idle chats; `0` never stops them |
| `permissionHoldSeconds` | `540` | how long the plugin's one request for a permission is held before it asks again; under the 600 a plugin's request may last. The permission itself waits until it is answered |
| `claudeBin`, `tmuxBin` | `~/.local/bin/claude`, `/opt/homebrew/bin/tmux` | |
| `schematicBin` | `schematic/.venv/bin/schematic` of this repository | `""` turns maps and schematic's tools off |
| `ghBin` | `/opt/homebrew/bin/gh` | the GitHub CLI, logged in (`gh auth login`), that reads each project's GitHub; `""` turns GitHub off |
| `pushSubject` | `mailto:schematic@example.com` | the contact in each notification's VAPID signature, which push services ask for; a plain `mailto:` or `https:` URL |
| `worktrees` | `true` | each new chat in a git project works in a worktree of its own; `false` runs new chats in the project folder |
| `whisperServer` | `/opt/homebrew/bin/whisper-server` | whisper.cpp's server, for speech; `""` turns speech off |
| `whisperModel`, `whisperVadModel` | `~/.schematic/models/ggml-large-v3-turbo.bin`, `…/ggml-silero-v5.1.2.bin` | the Whisper model, and the voice detection (`""` goes without) |
| `speechLanguage` | `nl` | the language you speak, as Whisper names it; `auto` detects it each time |
| `speechPrompt` | code words such as tmux, branch, pull request | words Whisper should expect; the project's name is added |
| `speechIdleMinutes` | `10` | stops whisper.cpp when unused, to give its memory back; `0` keeps it |
| `appPorts` | `[4410, …, 4419]` | the ports a chat's running app is shown on, one each, on 127.0.0.1; `ops/tailscale-serve.sh` serves them on the tailnet |
| `overlayFile` | `web/src/overlay/overlay.ts` of this repository | the script added to the app's pages, to point at its elements |
| `linkPort` | `4399` | Windows only: the port the plugin reaches the hub on, on 127.0.0.1 |
| `pythonBin` | the Python of `schematic/.venv` of this repository | Windows only: the Python that runs each workflow's terminal; any Python 3.11 or later |
| `claudeConfigDir` | `""` | Windows only: Claude Code's own folder, where it is not `~/.claude`. It stands over `CLAUDE_CONFIG_DIR`, which a managed desktop may drop at each sign-in; claude then says it is not logged in |

On Windows, `claudeBin` is `~/.local/bin/claude.exe` or the `claude.exe` on your PATH, `ghBin` the `gh.exe` on your
PATH (none: GitHub is off), `schematicBin` is `schematic/.venv/Scripts/schematic.exe`, and `tmuxBin` and
`whisperServer` are not used.
