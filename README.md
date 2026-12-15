# schematic

A private web app for Claude Code on your own Mac, for the desktop and the phone. It has projects, each with a map of
its architecture and several separate chats. Replies stream in, each edit shows as a diff, and permission requests are
answered with a tap. Slash commands such as `/clear` work, and the app shows your usage and subscription limits.

This app supersedes schematic, the architecture mapper it grew from. That tool's engine lives on in `schematic/` and
draws each project's map here; its own server and UI are gone.

Every chat is an ordinary interactive `claude`, running in its own tmux session on your own subscription. There is no
API key and no Agent SDK. A small Claude Code plugin (`plugin/`, named `hub-link`) connects each chat to the hub.

```
browser (desktop, or phone over Tailscale)
   │  HTTPS: tailscale serve, tailnet only
   ▼
hub  127.0.0.1:4400        Node 24, no framework: REST + server-sent events, serves web/
   ▲  Unix socket ~/.schematic/run/link.sock (0600)
   │
tmux -L schematic         one session per chat: claude --plugin-dir plugin/ --session-id … (in the project folder)
   └─ hub-link plugin      streams turns, tool calls, diffs, permission requests and usage to the hub

hub ─ Unix socket ~/.schematic/run/schematic.sock (0600)
   └─ schematic engine     Python (schematic/): the sheets of every project's map, from its last scan

hub ─ 127.0.0.1:4410…4419  a port of its own for each chat's running app (its .claude/launch.json), framed by the app
   └─ dev servers          run in the chat's worktree, stopped with the chat
```

- **Messages and slash commands** are typed into the chat's terminal, so Claude gets them exactly as if you had typed
  them.
- **Quiet by default.** A turn shows your message, one line that says what Claude did ("3 commands · 2 files edited"),
  and its answer. Click the line to see those steps. **Verbose mode** (the list button, the chat's menu or Ctrl+O)
  shows every step of the chat, its earlier turns included. Each chat keeps its own setting, the same on every device,
  and every step stays stored either way.
- **Permission requests** appear in the app and in the terminal at once. Whichever you answer first wins. With no answer
  from the app before the timeout, the terminal's question stays open.
- **Claude's questions** (AskUserQuestion) are a form in the chat: pick an option for each question, several where it
  asks for several, or type your own answer; Decline answers none. On the Mac, digits pick an option and Enter sends.
  The terminal asks at the same time, and an answer given there shows in the chat.
- **Permission modes**: Shift+Tab in the message box steps through them as it does in the terminal (manual, accept
  edits, plan, auto…), and the line under the box shows the mode the way the terminal's footer does. Click it, or tap
  it on the phone, for the next mode. A chat keeps its mode when it is stopped and resumed.
- **The Console** shows a chat's live terminal and has the keys its dialogs need, such as the folder trust question.
  `tmux -L schematic attach -t ci-<chat id>` opens the same terminal on the Mac.
- **Screenshots** show in the chat. Whatever image a tool brought back (a screenshot from a browser or the screen, an
  image file Claude read) stays in sight under its step, even in a quiet chat, sized to fit; a click shows it full size
  (arrow keys go through several, Escape closes). Each chat's Claude knows this: asked for a screenshot, it reads the
  file so that you see it. The hub keeps the pictures in its database.
- **The workbench**: the middle of the window holds one surface of a project, what you work on: a chat, the map, its
  GitHub, the files or its app. Beside it is the dock, with what you work with. Beside a chat that is its changes, its console
  and the files; beside the others it is the **chat at hand**: the project's chat you last opened, which goes along from one
  surface to the next (pick another in the dock, or start one there). `]` shows or hides the dock, and `A` puts what is
  selected on the surface into the chat's box. On the phone, the surface and each part of the dock are tabs.
- **Claude points, and sees what you point at**, on each surface. It shows you parts of the map (`map_show`), the
  lines of a file it means (`files_show`), issues on GitHub (`github_show`) and elements of the app (`app_show`): a
  surface that is open shows them at once, and a card in the chat shows them again. It asks what you have in sight
  with `map_view`, `files_view`, `github_view` and `app_view`. It never changes which surface is open.
- **GitHub**: a project whose git remote is on GitHub has its planning as a surface, with the chat at hand beside it:
  its milestones (how far each is, when due, what it holds), the board of its GitHub Project (a column for each
  Status) and its issues and pull requests, to filter. Select one to have Claude see it; Enter shows it in full in the
  dock, `A` asks about it. Drag a card to another column (or Shift+←/→) to change its Status, and set the milestone or
  close and reopen in the dock: each change shows at once and goes to GitHub as you. Claude changes GitHub with `gh` in the chat, as any command, and the surface reads GitHub
  again when the turn ends. The hub reads it with your `gh`; people show as initials, and nothing loads from GitHub.
- **Files**: browse a project's code (read only), with the chat at hand beside it, or in a chat's dock. ⌘P goes to a
  file by name (`:12` for a line), ⇧⌘F searches the files, and each file Claude read or changed opens there from the
  chat. `A` asks the chat about the open file, at the line marked. Claude sees the file you have open and the lines in
  sight, and marks the lines it shows you.
- **The app**: the project's own app, running, with the chat at hand beside it. The hub runs what the project's
  `.claude/launch.json` names (the file Claude Code's desktop app reads) in that chat's worktree, so Claude's changes
  show as it makes them: each server on a free port (`PORT`, and `PORT_<NAME>` for the others), dependencies installed
  first where a worktree has none. Alt+click selects an element: Claude sees it with the Angular components it is in
  and their source files, which open in the files or on the map, and `A` asks about it. Claude opens pages, outlines
  elements and offers CSS options to try on the page before it builds one. Console errors, failed requests and the
  servers' output are in the Log, and Claude reads them too. On the phone, Select makes the next tap select.
- **Notifications**: turn them on per device (Settings on the phone's home page, the sidebar's foot on the Mac). When
  Claude finishes a turn, each device gets the chat's title and the start of the answer, and a tap opens the chat. None
  comes for a chat you are using right then: a window in front, showing it, with a key, click, touch or scroll in the
  last two minutes. A Mac left alone with the chat open lets the phone hear. A turn you interrupted, a subagent's, or
  one with more messages queued sends nothing. On the iPhone they need iOS 16.4 or later and the app added to the
  Home Screen.
- **Speech**: the mic in the message box (hold or tap Ctrl+M on the Mac) turns what you say into text, in Dutch, and
  puts it where the cursor was, to check before you send it. Whisper does this on the Mac itself (whisper.cpp with
  Metal, large-v3-turbo), so the recording goes over your tailnet to the Mac and no further, and is never kept. It is
  told the project's name and common code words, so that those come out as written. The mic shows once the Mac has
  whisper.cpp and its models: see [Speech](#speech) under Install. **Voice mode** (a chat's menu, per device) makes it
  a conversation: what you say is sent as soon as you stop, Claude is told it was spoken (the plugin adds that to the
  prompt, which reaches Claude unchanged), and its answers are read aloud by the device's own Dutch voice, without
  code and tables. A permission request or a question is announced. Pick the voice in Settings.
- **Each chat has its own worktree.** A new chat in a git project works in its own worktree
  (`.claude/worktrees/<chat id>`, where `claude --worktree` puts them) on its own branch, made from the remote's
  default branch as fetched just then. Chats then work side by side without touching each other's files or the
  project's own folder, and each one's work goes in as a pull request. The branch takes the chat's name from its first
  message (`chat/fix-the-toolbar`) and shows under the chat's title. The worktree shares the project's local Claude
  settings and copies what `.worktreeinclude` names (an `.env`, say); dependencies are installed in it as needed. The
  chat's Files panel reads the worktree. Archiving a chat puts its worktree away if nothing would be lost, and its
  branch too when all of it is merged; opening the chat again brings the worktree back.
- **Stopped chats** resume with `claude --resume`. Chats left idle for an hour are stopped to save memory, and your next
  message starts them again.
- **Menus**: right-click a chat or a project in the sidebar, or a part of the map (Shift+F10 or the menu key from the
  keyboard). A chat's ⋯ button has the same menu.
- **Help**: the app explains itself on its Help page (the sidebar, or Help on the phone's home page), keys included.
  `?` opens it at the keys from anywhere.

## Maps

Each project has a map: its architecture as drawn by the map engine (`schematic/`, see its README). The engine reads
the code with the project's own tools (mypy, the TypeScript and Angular compilers, rust-analyzer) and draws every folder
as a sheet at the four C4 levels, with the HTTP routes, the call paths and the flows its tests take.

- **The map is a surface of the project**, as its chats and files are: its sheets stand in the sidebar under the
  project's Map, and the chat at hand, a part's details and the flows are in the dock beside the drawing. The whole app is drawn in
  Paper and Blueprint (the theme switch), set in Mona Sans.
- **You talk about the map with Claude.** In the chat beside the map, Claude shows you what it talks about with
  `map_show`: the map opens the sheet that holds it, lights those parts and the calls between them, zooms to them on a
  large sheet, and shows what Claude says of them. With `map_view` Claude sees what you have in sight there and what
  you selected. Each show stays in the conversation as a card that shows it again, with its chat beside the map; a
  chat's Map button opens the map with the chat beside it.
- **Scans** run from the app, one per project at a time, and their output streams in. A scan writes only to
  `~/.cache/schematic/`, never into the project. With no packages set, schematic finds them itself; otherwise the
  project's packages are passed as `--package` (`web`, `api=server/src`, …).
- **Out of date**: the app tells when code files changed after the last scan.
- **In the chats**, Claude has schematic's read-only queries as tools (`schematic_routes`, `schematic_trace`,
  `schematic_chip`, `schematic_flows`, `schematic_flow`), allowed without asking.
- **Ask about this** (A, or a part's right-click menu) puts what is selected on the map, a part, a wire, a flow or the
  sheet, into the box of the chat beside the map, or a new one, by the names those tools know. Your question follows.

The hub starts one `schematic engine` when a map is first opened, and asks it for every project's sheets on a Unix
socket in its private run folder. The engine stops with the hub.

## Install

Requirements: macOS, Node 24.15 or later, tmux (`brew install tmux`), uv for schematic's Python
(`brew install uv`) and Claude Code signed in with your subscription.

```sh
ops/install.sh
```

The script builds the web app, writes `~/.schematic/config.json` if it isn't there yet, and installs the hub as a
launchd agent (`com.schematic.hub`). The agent starts at login and restarts the hub if it stops. Open
<http://127.0.0.1:4400> on the Mac.

### On your phone

1. Connect the Mac to your tailnet with `tailscale up`. In the Tailscale admin console, turn on MagicDNS and HTTPS
   certificates.
2. Run `ops/tailscale-serve.sh`. It serves the hub at `https://<mac>.<tailnet>.ts.net` to your own devices only, and
   prints your login.
3. Add that login to `allowedLogins` in `~/.schematic/config.json`, then restart the hub:
   `launchctl kickstart -k gui/$(id -u)/com.schematic.hub`.
4. Open the address on your phone and add it to the Home Screen.
5. Open the app from the Home Screen and set Notifications to On. A first notification arrives at once.

### Speech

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

So that it is always reachable, the Mac should never sleep (`sudo pmset -a sleep 0`), should start again after a power
cut (`sudo pmset -a autorestart 1`), and should log in automatically: the hub runs in your login session, where claude
finds your subscription in the Keychain.

## Settings

All settings live in `~/.schematic/config.json`. Everything is optional:

| Key | Default | |
| --- | --- | --- |
| `port` | `4400` | on 127.0.0.1 only |
| `roots` | `["~/dev/projects"]` | each git repository one level below a root is a project |
| `pinned` | `[]` | more project folders |
| `allowedLogins` | `[]` | Tailscale logins allowed in through Serve; when empty, the hub works only on the Mac itself |
| `idleStopMinutes` | `60` | stops idle chats; `0` never stops them |
| `permissionTimeoutSeconds` | `540` | how long a permission request waits for the app |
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

New chat opens a chat at once, with nothing to fill in: its first message names it. The chat's header shows the model
and effort it runs on. `/model opus` or `/effort high` (or `default`) changes them for that chat alone: the hub restarts
its claude with `--model` and `--effort`, and the conversation goes on. The app never types Claude Code's own `/model`
or `/effort` into a chat, because they would save the value as your default for every new session.

## Privacy and security

- The hub listens on 127.0.0.1 only. Through `tailscale serve`, only your tailnet can reach it, and every request must
  carry a login listed in `allowedLogins`. Funnel requests, other proxies and unexpected Host headers are refused.
- Every request that changes something needs the `X-CI` header and a same-origin `Origin`. A web page you open
  elsewhere therefore can't send prompts to your chats.
- The plugin connects through a Unix socket that only your user can open. Each chat has its own secret, which never
  appears on a command line.
- Claude's markdown is sanitized: raw HTML shows as text, and images show as links, so a page never loads a remote URL
  by itself.
- Files open read only and only inside the project: the hub refuses a path that leaves it, by `..` or through a link.
- Speech is turned into text on the Mac. A recording travels over the tailnet to the hub, which hands it to whisper.cpp
  on a private socket. It is never written to disk or kept, and the microphone is let go as soon as you stop.
- A project's app never runs under the hub's address: each is shown on a port of its own, an origin of its own, so
  nothing in it (or in the packages it loads) can call the hub's API, which the hub refuses from any other origin. Its
  ports check your login as the hub does and let only the hub's own pages frame them.
- There is no telemetry and nothing loads from third parties. Data stays in `~/.schematic` (`hub.db` is SQLite).
- GitHub is read by the hub, with `gh` as you are logged in, and only for a project with a GitHub remote. The app shows
  no pictures from GitHub (people are their initials), descriptions and comments go through the same sanitized
  markdown, and Open on GitHub is a plain link.
- Notifications are the one thing that leaves the tailnet: the hub posts them to the push service of the device's
  browser (Apple's for the iPhone), which is the only way to wake a phone. Each is encrypted for that device alone
  (RFC 8291) and signed with the hub's own key (VAPID, kept in `hub.db`), so the push service carries the chat's title
  and the start of the answer without being able to read them. It does see when they are sent. The hub posts only to
  Apple's, Google's, Mozilla's and Microsoft's push services.

## Development

```sh
cd hub && npm install && npm test && npx tsc -p .    # the hub (node:test)
cd plugin && claude plugin validate . && claude plugin test .
cd web && npm install && npx ng test --watch=false && npx ng build
cd schematic && uv sync && uv run ruff check src tests && uv run mypy && uv run pytest   # the map engine
CI_DATA_DIR=/tmp/ci-dev CI_PORT=4455 node hub/src/main.ts   # a second hub with its own data
```

schematic can run itself on its own App surface: `.claude/launch.json` starts the web app's dev server and a hub of
its own (`hub/src/dev.ts`, its data in `.dev/hub/`), so a chat working on schematic shows its changes as it makes them.

`docs/protocol.md` describes the messages between the plugin, the hub and the web app.
