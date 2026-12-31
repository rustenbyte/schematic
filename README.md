# schematic

A private web app for Claude Code on your own Mac, for the desktop and the phone. It has projects, each with a schema
of its architecture (a map of it, drawn) and several separate workflows: a chat with Claude in a worktree and branch of
its own, with its own running app. Replies stream in, each edit shows as a diff, and permission requests are
answered with a tap. Slash commands such as `/clear` work, and the app shows your subscription limits
and your usage by day, model, project, workflow and hour.

It is made for the Mac, which this page describes. It also runs on [Windows](#on-windows), for the desktop.

This app supersedes schematic, the architecture mapper it grew from. That tool's engine lives on in `schematic/` and
draws each project's schema here; its own server and UI are gone.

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
- **Skills, and when to use which**: Skills (in the sidebar, or the phone's Settings) sorts every skill Claude Code has
  by the moment you are in, before you build, while you build, checking, shipping, with a plain line each on when to
  use it, an example, and Try it, which opens a workflow with it in the box. It keeps itself: the list comes from your
  own workflows and Haiku writes the lines, through your subscription, for what is new or changed. **You could add**
  shows plugins from Anthropic's list and from repositories you add (`owner/name`): what is in one, and what of it runs
  on the Mac, shows before Install does. **Popular** finds more: the repositories with plugins that got the most stars
  on GitHub in the last 30 days, each a click away from being a source. `/` in the message box lists the same lines.
- **Permission requests** appear in the app and in the terminal at once. Whichever you answer first wins. They wait
  for you as long as it takes: until you answer, Claude stops or the turn ends.
- **Claude's questions** (AskUserQuestion) are a form in the chat: pick an option for each question, several where it
  asks for several, or type your own answer; Decline answers none. On the Mac, digits pick an option and Enter sends.
  The terminal asks at the same time, and an answer given there shows in the chat. Each option comes with what speaks
  for it (+) and against it (−): every chat's Claude is told to weigh its options that way, and to recommend one only
  on its merits, never for being the least work.
- **Permission modes**: Shift+Tab in the message box steps through them as it does in the terminal (manual, accept
  edits, plan, auto…), and the line under the box shows the mode the way the terminal's footer does. Click it, or tap
  it on the phone, for the next mode. A chat keeps its mode when it is stopped and resumed.
- **The Console** shows a chat's live terminal and has the keys its dialogs need, such as the folder trust question.
  `tmux -L schematic attach -t ci-<chat id>` opens the same terminal on the Mac.
- **Screenshots** show in the chat. Whatever image a tool brought back (a screenshot from a browser or the screen, an
  image file Claude read) stays in sight under its step, even in a quiet chat, sized to fit; a click shows it full size
  (arrow keys go through several, Escape closes). Each chat's Claude knows this: asked for a screenshot, it reads the
  file so that you see it. The hub keeps the pictures in its database.
- **Files to Claude**: paste a screenshot into the message box, drop files on the chat, or pick them with the paperclip
  (on a phone: a photo or the camera). Each goes to the hub at once; the message names where it is, and Claude reads it
  without asking. Pictures show under your message.
- **Workflows and their views**: the sidebar lists each project's workflows, nothing else. A workflow's top bar holds
  its views, **Chat · App · Schema · Files · GitHub** (⌥1–⌥5), and every view is the workflow's own: its app, its
  worktree's files, what its Claude shows. Beside the chat the dock holds its side chats, changes and console; beside its other
  views, its chat. A project's page has **Workflows · App · Schema · Files · GitHub**, its own, where asking about something
  starts a workflow. `]` shows or hides the dock, `[` the sidebar, and `A` puts what is selected into the chat's box.
  On the phone, the views and the dock's tabs are a row under the top bar.
- **Side chats**: a conversation takes a turn, and you want to come back from it. Right-click a message or an answer and
  **branch off** there (or on the line that ends a turn, or ⌥B from now): a side chat opens beside the main one, a
  second conversation that starts with all that Claude knew at that point, while the main chat keeps its own. **Close
  side chat** has Claude draft what came of it; you change that, and it goes back to the main chat as your message, with
  the files the side chat edited. **Archive** puts one you do not need any more away without; those archived are folded
  away under the list, to be read or restored. **Move this and what follows to a side chat**, on the message a detour
  began with, does it afterwards: all of it leaves the main chat, whose Claude goes on as if it was never said, and is
  the side chat's, whole. A workflow has as many open at once as you like, each with a claude of its own, all in the
  workflow's one worktree, and one that needs you marks its workflow. Beside the other views, tabs choose which chat is
  docked. A side chat has none of its own, puts no work to you to accept, and cannot go back to before a `/clear` or a
  summary of the conversation.
- **New projects**: New project (on the Overview's projects, the phone's Projects, or the + beside Projects in the
  sidebar) clones one of your repositories from GitHub, or makes one from scratch. **From GitHub** lists the
  repositories you can reach, pushed to last first, to find by name; type `owner/name` or paste its address for any
  other, and one you have here already opens instead. **From scratch** makes a git repository with a README and its
  first commit, on your own first branch (`init.defaultBranch`, else `main`), and with **On GitHub too** a private
  repository of yours, pushed to, so that its workflows have pull requests to put their work to you with. Either goes
  in a folder of its own named after it, in the first of `roots` (or the one you pick where there are more), and opens
  once it is whole: it is made in a hidden folder beside it first, so a clone half done never shows as a project and
  one that fails leaves nothing.
- **A project's branches**: the branch under a project's name is the one its folder has checked out; click it to look
  at another (the folder's own or a remote's, fetched as the list opens). Its Schema and Files then show that branch as
  committed, read from git and scanned for it once, without touching the folder. While another branch is shown, the
  folder can be switched to it: not with changes not committed, nor for schematic's own folder, which the hub runs from.
- **On the phone**, a tab bar holds what the Mac's sidebar does: **Workflows** (what needs you, every workflow, and New
  workflow), **Projects**, **Usage** and **Settings** (theme, notifications, voice, the hub's connection, Skills and the help).
  A project and a workflow open over them, with a Back.
- **Claude points, and sees what you point at**, on each view. It shows you parts of the schema (`map_show`), the
  lines of a file it means (`files_show`), issues on GitHub (`github_show`) and elements of the app (`app_show`): the
  workflow's view shows them at once if it is open, a dot marks it if not, and a card in the chat opens it. It asks
  what you have in sight with `map_view`, `files_view`, `github_view` and `app_view`. It never switches the view.
- **GitHub**: a project whose git remote is on GitHub has its planning as a view, with the workflow's chat beside it:
  its milestones (how far each is, when due, what it holds), the board of its GitHub Project (a column for each
  Status) and its issues and pull requests, to filter. Select one to have Claude see it; Enter shows it in full in the
  dock, `A` asks about it. Drag a card to another column (or Shift+←/→) to change its Status, and set the milestone or
  close and reopen in the dock: each change shows at once and goes to GitHub as you. Claude changes GitHub with `gh` in the chat, as any command, and the view reads GitHub
  again when the turn ends. The hub reads it with your `gh`; people show as initials, and nothing loads from GitHub.
- **Files**: browse a workflow's worktree (read only), as Claude changed it, with its chat beside it; a project's Files
  are its own folder. ⌘P goes to a file by name (`:12` for a line), ⇧⌘F searches the files, and each file Claude read
  or changed opens there from the chat. `A` asks the chat about the open file, at the line marked. Claude sees the file you have open and the lines in
  sight, and marks the lines it shows you. On the computer the hub runs on, a file also opens in its default app (a
  script opens as text, never run) and a file or folder shows in Finder or Explorer: beside the open file, in a row's
  menu, and for the whole folder.
- **Several workflows in one app**: a project's own App view runs the changes of the workflows you put in it together,
  committed or not, with their chats beside it (`J` and `K` go through them). Each mark goes to the workflow you choose,
  or starts a new one, and one Send gives each its own. Two that change the same lines cannot both be in it: the later
  one is left out, says with which it conflicts, and can be shown instead. The branch in its toolbar puts it on any
  other of the remote's. It runs in a worktree of its own and on free ports only, so no workflow's files or app are
  touched.
- **The app**: the project's own app, running from the workflow's worktree, with its chat beside it. The hub runs what
  the project's `.claude/launch.json` names (the file Claude Code's desktop app reads) in that worktree, so Claude's changes
  show as it makes them: each server on a free port (`PORT`, and `PORT_<NAME>` for the others), dependencies installed
  first where a worktree has none. Alt+click selects an element: Claude sees it with the Angular components it is in
  and their source files, which open in the files or on the schema, and `A` asks about it. Claude opens pages, outlines
  elements and offers CSS options to try on the page before it builds one. Console errors, failed requests and the
  servers' output are in the Log, and Claude reads them too. On the phone, Select makes the next tap select.
- **Notifications**: turn them on per device (the phone's Settings tab, the sidebar's foot on the Mac). When
  Claude finishes a turn, each device gets the workflow's title and the start of the answer, and a tap opens it. None
  comes for a workflow you are using right then, at any of its views: a window in front, showing it, with a key, click, touch or scroll in the
  last two minutes. A Mac left alone with the chat open lets the phone hear. A turn you interrupted, a subagent's, or
  one with more messages queued sends nothing. On the iPhone they need iOS 16.4 or later and the app added to the
  Home Screen.
- **Speech**: the mic in the message box (hold or tap Ctrl+M on the Mac) turns what you say into text, in Dutch, and
  puts it where the cursor was, to check before you send it. Whisper does this on the Mac itself (whisper.cpp with
  Metal, large-v3-turbo), so the recording goes over your tailnet to the Mac and no further, and is never kept. It is
  told the project's name and common code words, so that those come out as written. The mic shows once the Mac has
  whisper.cpp and its models: see [Speech](#speech) under Install. **Voice mode** (a workflow's menu, per device) makes it
  a conversation: what you say is sent as soon as you stop, Claude is told it was spoken (the plugin adds that to the
  prompt, which reaches Claude unchanged), and its answers are read aloud by the device's own Dutch voice, without
  code and tables. A permission request or a question is announced. Pick the voice in Settings.
- **Each workflow has its own worktree.** A new workflow in a git project works in its own worktree
  (`.claude/worktrees/<chat id>`, where `claude --worktree` puts them) on its own branch. Workflows then work side by
  side without touching each other's files or the project's own folder, and each one's work goes in as a pull request.
  **What a workflow builds on is chosen for its work.** The worktree starts on the remote's default branch, and before
  changing anything Claude chooses the branch the work belongs on, from what you ask and how the project is worked on:
  its release branches, the branch the project folder is on, where recent pull requests went, the open milestones. It
  asks you only when that is not clear. The worktree then moves onto that branch as fetched just then (`workflow_base`),
  the chat says which and why, and the pull request goes into it. The branch takes the workflow's name
  (`chat/fix-the-toolbar`) and shows under its title, with the branch it builds on (`→ release/2.0`). The worktree shares the project's local Claude
  settings and copies what `.worktreeinclude` names (an `.env`, say); dependencies are installed in it as needed. The
  workflow's Files view reads the worktree. Archiving a workflow puts its worktree away if nothing would be lost, and its
  branch too when all of it is merged; opening the workflow again brings the worktree back. **Select**, over a
  project's workflows (and the phone's), archives several at once, and **Archive done** beside it every one whose work is
  accepted. Claude Code asks whether
  to trust each new worktree: the hub answers Yes, as the worktree is the project's own, and says so in the chat.
- **Work to accept.** When a workflow's work is done, Claude pushes it, opens its pull request and puts it to you
  (`work_ready`): a card of its own in the chat, and "Work to accept" in the sidebar and in a notification. The card
  holds Claude's summary, the commits and files, the pull request's checks, the change on the schema (the default
  branch and the work's branch scanned and compared) and what Claude showed you while finishing, the app included.
  **Accept changes** merges the pull request at the commit you were shown and brings the project's folder up to date;
  **Send back** (N) tells Claude what to change, as your own message. Claude never merges. Conflicts resolve themselves:
  work that conflicts with the branch it goes into is not put to you, and where that branch moves on while a card waits,
  schematic has Claude merge it in, resolve the conflicts and present the work again. Work on schematic itself
  goes live as it is accepted: the hub rebuilds its web app where that changed and restarts where its own code did,
  and the card says when schematic runs it. **Reload newest** (under Version) does the same for whatever is in the
  hub's folder, then reloads the app.
- **Chains of workflows.** A milestone's packages, planned already, run without you, each in a workflow of its own so
  each starts with a clean context. A package starts once those it builds on are merged, and packages that do not need
  each other run at the same time: with B and C after A, and D after both, B and C run side by side. **New chain** in the
  project's Workflows lists a milestone's open issues on GitHub, questions left out, with what each comes after drawn
  beside them: take steps in or out, change what one comes after, choose how many run at the same time and the branch
  (the one named after the milestone, a release branch), and start it. A workflow asked to draft a chain of other work
  does so with `chain_plan`: change that draft under Chains and start it, or discard it.

  An issue says what it comes after on a line of its own:

  | In the issue | Means |
  | --- | --- |
  | `After: m4-b1, m4-k1` (or `#12`; `Depends on:`, `Blocked by:` and `Requires:` read the same) | It starts once both are merged. What a sentence there says it goes *before* does not count. |
  | `After: nothing` | It starts at once. |
  | `After: every other package` | It comes last. |
  | GitHub's own "blocked by" | As a line naming that issue. |
  | None of these | It runs after the step before it in the list, as nobody said it can run beside others. |

  Each step's workflow starts on the chain's branch with what it builds on merged in, told its brief, what the steps
  before it did and which run beside it, in auto mode: a question takes the option Claude recommends, a plan is approved.
  Its work is accepted once its pull request's checks pass (at once where the repository runs none; within two minutes
  where it does and none start), and the package's issue closes as it is merged. The
  milestone stays open until you close it, once the branch is released. The chain merges one step at a time: a step whose branch lacks
  what went in beside it merges that in and checks the two together first, so packages that each pass alone do not
  break the branch together. Failing checks and conflicts go back to the step. A step that ends its turn to wait on what
  it runs in the background (a long gate) is woken by it, and the chain waits. A request auto mode leaves, or a step that
  stops without its work, waits for you and notifies you, while the steps that do not need it go on; it goes on by itself
  once you answer in its workflow, or accept its work there yourself.

  A chain's ⋯ (or a right-click) archives it once it does not run: a draft, or one that is done or stopped. It is kept
  under Archived, to be restored from there, and its workflows stay as they are. A draft can be discarded for good.
- **Stopped workflows** resume with `claude --resume`. Workflows left idle for an hour are stopped to save memory (their
  apps with them), and your next message starts them again.
- **Menus**: right-click a workflow or a project in the sidebar, or a part of the schema (Shift+F10 or the menu key from
  the keyboard). The ⋯ button on a workflow's chat has the same menu; a project's menu opens its views.
- **Help**: the app explains itself on its Help page (the sidebar, or the phone's Settings tab), keys included.
  `?` opens it at the keys from anywhere.

## The schema

Each project has a schema: its architecture as drawn by the map engine (`schematic/`, see its README). The engine reads
the code with the project's own tools (mypy, the TypeScript and Angular compilers, rust-analyzer) and draws every folder
as a sheet at the four C4 levels, with the HTTP routes, the call paths and the flows its tests take.

- **The schema is a view**, of each workflow and of the project, as the files are: the workflow's chat, the sheets, a
  part's details and the flows are in the dock beside the drawing. The whole app is drawn in
  Paper and Blueprint (the theme switch), set in Mona Sans.
- **You talk about the schema with Claude.** In the chat beside the schema, Claude shows you what it talks about with
  `map_show`: the schema opens the sheet that holds it, lights those parts and the calls between them, zooms to them on a
  large sheet, and shows what Claude says of them. With `map_view` Claude sees what you have in sight there and what
  you selected. Each show stays in the conversation as a card that opens the workflow's schema at it again. While
  planning, Claude walks its plan there: what it adds, changes and removes, in green, amber and red.
- **Scans** run from the app, one per project at a time, and their output streams in. A scan writes only to
  `~/.cache/schematic/`, never into the project. With no packages set, schematic finds them itself; otherwise the
  project's packages are passed as `--package` (`web`, `api=server/src`, …).
- **Out of date**: the app tells when code files changed after the last scan.
- **Comparing two states** of the code (two scanned commits, or one and the working tree) draws what was added, changed
  and removed. A part changed when any of its code did: git tells which lines changed, and whatever holds each one is
  changed: its method, its component, its container, and every box drawn round them (the sheet's boundary, a group of
  roles, files or services), a neighbour's box on another sheet too.
- **In every workflow**, Claude has schematic's read-only queries as tools (`schematic_routes`, `schematic_trace`,
  `schematic_chip`, `schematic_flows`, `schematic_flow`), allowed without asking.
- **Ask about this** (A, or a part's right-click menu) puts what is selected on the schema, a part, a wire, a flow or
  the sheet, into the box of the workflow's chat (on the project's schema, a new workflow's), by the names those tools know. Your question follows.

The hub starts one `schematic engine` when a schema is first opened, and asks it for every project's sheets on a Unix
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

### On Windows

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
  and each terminal on a free one. Each request carries a secret: see [Privacy and security](#privacy-and-security).
- **Projects on a network share.** Git refuses a worktree there until its folder is a `safe.directory` in your git
  settings, and each workflow has a worktree of its own: add a pattern for the project's `.claude/worktrees/*`, or set
  `worktrees` to `false`.
- **Under an organization's Claude plan** (Team, Enterprise), Claude Code passes by the hooks of a plugin of your own
  that answer for you or tell Claude something. Permission requests, Claude's questions and its plans then wait in
  the terminal: the chat says so, and you answer them in the Console. What Claude hears at the start of a workflow
  (its worktree, how to show an image) the hub says itself there.
- **Not there yet:** speech and voice mode, and the phone (`ops/tailscale-serve.sh`).

### On your phone

1. Connect the Mac to your tailnet with `tailscale up`. In the Tailscale admin console, turn on MagicDNS and HTTPS
   certificates.
2. Run `ops/tailscale-serve.sh`. It serves the hub at `https://<mac>.<tailnet>.ts.net` to your own devices only, and
   prints your login.
3. Add that login to `allowedLogins` in `~/.schematic/config.json`, then restart the hub:
   `launchctl kickstart -k gui/$(id -u)/com.schematic.hub`.
4. Open the address on your phone and add it to the Home Screen.
5. Open the app from the Home Screen and set Notifications to On under Settings. A first notification arrives at once.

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

New workflow opens one at once, with nothing to fill in: its first message names it. Left with nothing sent and an
empty box, it goes again, with its claude, worktree and branch. Its first line stands for a moment, until the chat's
own claude has said the message in a few words (Haiku, through your subscription, as Claude Code names its sessions);
those words become the workflow's name and its branch's. The chat shows the model
and effort it runs on, under the message box: a click there opens a menu to change them, and so do `/model opus` or
`/effort high` (or `default`), for that chat alone. The hub restarts its claude with `--model` and `--effort`, and the conversation goes on. The app never types Claude Code's own `/model`
or `/effort` into a chat, because they would save the value as your default for every new session.

Every new workflow has its model and effort chosen from its first message: the line under the box says "Model: auto"
until then. Sonnet, through your subscription, says how demanding the work is, which takes a second or two, and the chat
says what was chosen and why. Small, exact work (a text, a colour, a name) runs on Sonnet at medium effort, ordinary work
on Opus at medium, hard work on Opus at high and the hardest at xhigh. A message that only names an issue (`Do #12`) is
judged by what the issue says, and a chain's step by its own issue or brief. Your defaults are for a message that does
not say what the work is, and for a workflow that begins with a slash command. It is chosen once, as a change later costs
the conversation its prompt cache. What you pick yourself goes first at any time, and until the first message `auto`
leaves it to that again. Fable is never chosen for you, as it can cost usage credits.

## Privacy and security

- The hub listens on 127.0.0.1 only. Through `tailscale serve`, only your tailnet can reach it, and every request must
  carry a login listed in `allowedLogins`. Funnel requests, other proxies and unexpected Host headers are refused.
- Every request that changes something needs the `X-CI` header and a same-origin `Origin`. A web page you open
  elsewhere therefore can't send prompts to your chats. It can't make the hub read anything either: a read asked by
  a page elsewhere is refused.
- The plugin connects through a Unix socket that only your user can open. Each chat has its own secret, which never
  appears on a command line.
- On Windows, which has no such socket, the plugin, the engine and each workflow's terminal are reached on ports of
  127.0.0.1. Another program on the machine can open such a port, so each request must carry a secret: the chat's own
  for the plugin's link, and a token made at each start for the engine and for a terminal, which the hub hands over
  in the environment or on the standard input, never on a command line. A request that names a web page as its origin,
  or another host, is refused: a page you open cannot use them.
- Claude's markdown is sanitized: raw HTML shows as text, and images show as links, so a page never loads a remote URL
  by itself.
- The app's pages run the hub's own files and nothing else (a content security policy): script written into a page
  would not run, even if the sanitizing ever failed. On this origin such script could send prompts.
- Files open read only and only inside the project: the hub refuses a path that leaves it, by `..` or through a link.
  Opening one in its default app, or showing it in Finder or Explorer, is done for a page on the hub's own computer
  only (straight to 127.0.0.1, or through Tailscale Serve from one of its own addresses), and never runs a file:
  one that would run (a script, an executable) opens as text.
- Speech is turned into text on the Mac. A recording travels over the tailnet to the hub, which hands it to whisper.cpp
  on a private socket. It is never written to disk or kept, and the microphone is let go as soon as you stop.
- A project's app never runs under the hub's address: each is shown on a port of its own, an origin of its own, so
  nothing in it (or in the packages it loads) can call the hub's API, which the hub refuses from any other origin. Its
  ports check your login as the hub does, let only the hub's own pages frame them, and refuse what a page on another
  site asks of them, a WebSocket included.
- The commands a project's `.claude/launch.json` names run on the Mac as you, and the file is in the worktree, where
  Claude writes. Commands you have not started in the project before are shown to you first and wait for your Start.
  Nothing else starts them: not opening the App, and not Claude's `app_show`, which never asks.
- A plugin runs on the Mac as you: its hooks, servers and scripts. Only you install, update or remove one, or add a
  source, in the app; Claude has no tool for it. What is in it shows first, and one that changed since is not
  installed. What cannot be looked into (not on GitHub) is not installed here either. A source you add is as good as
  whoever keeps it. The sources' lists are fetched from GitHub by Claude Code, at most once a day and only while you
  look at You could add.
- There is no telemetry and nothing loads from third parties. Data stays in `~/.schematic` (`hub.db` is SQLite).
- GitHub is read by the hub, with `gh` as you are logged in, and only for a project with a GitHub remote. New project
  asks it for your repositories, clones with `gh repo clone` and makes a private repository with `gh repo create`, the
  repository named as `owner/name` only (no other address or option reaches git), into a folder of a root. The app shows
  no pictures from GitHub (people are their initials), descriptions and comments go through the same sanitized
  markdown, and Open on GitHub is a plain link.
- Notifications are the one thing that leaves the tailnet: the hub posts them to the push service of the device's
  browser (Apple's for the iPhone), which is the only way to wake a phone. Each is encrypted for that device alone
  (RFC 8291) and signed with the hub's own key (VAPID, kept in `hub.db`), so the push service carries the chat's title
  and the start of the answer without being able to read them. It does see when they are sent. The hub posts only to
  Apple's, Google's, Mozilla's and Microsoft's push services.

### What it trusts

The checks above keep out the internet, other people on your tailnet and the websites you visit. These are inside
them, and schematic does not guard against them:

- **Every program on the Mac.** The hub asks for no login on 127.0.0.1, so a program running as you, or as another
  account of the Mac, can use the API as the app does: answer a permission request, send a prompt, accept work. It can
  also give the hub any Tailscale login. Use schematic on a Mac that is yours alone.
- **Every device logged in to your tailnet as an allowed login.** An unlocked phone is a shell on the Mac: there is no
  second step. In Tailscale's admin console, turn on device approval, and let only your own devices reach the Mac on
  443 and 4410–4419 with an ACL.
- **A project's repository, in each worktree of it.** Claude Code asks whether to trust a folder before it works there,
  as its settings and hooks can run commands. In a workflow's own worktree the hub answers Yes for you: it made the
  worktree from the project you chose. The question for the project's own folder stays yours.
- **The code in a worktree, once its app runs.** A permission prompt guards a tool call of Claude's. The app Claude
  wrote is your code by then: it runs with your rights, reads your files and can reach the hub.
- **The disk.** `hub.db` holds every chat in plain text, with whatever a tool printed, and the notifications' key.
  Turn on FileVault.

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
