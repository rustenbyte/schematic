# schematic

A self-hosted web UI for Claude Code (desktop first, also a phone PWA), with each project's architecture map beside its
chats. See docs/guide.md for what it does, docs/architecture.md for how it is built and why, and docs/protocol.md for the
messages. README.md is the front page of the repository, for people who do not know schematic.

What the person reads, and what Claude says to them, names a chat a **workflow** (it has its own worktree, branch and
app) and the map the **schema**. The code keeps its names: `chatId`, `/c/:id`, `maps.ts`, `map/*`, `map_show`.

The app is called schematic: it supersedes the old standalone schematic, whose engine is `schematic/` here. Call it
schematic wherever people or Claude read its name. Its data is in `~/.schematic`, its chats in `tmux -L schematic`, and
launchd runs the hub as `com.schematic.hub`. A few internal abbreviations come from its first name, claude-interface:
the `CI_` variables, the `X-CI` header and the `ci-` tmux sessions.

## Workflow

- The repository is `rustenbyte/schematic` on GitHub, **public** and MIT licensed: the person shows their work with it.
  Everyone can read its issues, pull requests and commits, so never name the person's other projects there or say
  anything about them, nor their machine, accounts or tailnet; "another project" will do. `main` changes only through
  pull requests: work on a branch, push it and open a PR. Never commit or push to `main`, and never merge.
- Each chat the app starts works in its own worktree (`.claude/worktrees/<chat id>`) on its own branch. It starts on
  `origin/main` until Claude chooses the branch the work builds on (`workflow_base`), here `main`: commit there and open
  the PR from there, into that branch. A new worktree has no `node_modules` or `.venv`: install what the checks need
  (`npm ci` in `hub/` and `web/`, `uv sync` in `schematic/`).
- When the work is done and checked, push it, open its PR, show what to look at (`app_show`, `files_show`) and put it
  to the person with `work_ready`. They accept it in the app, which merges it, or send it back with what to change.
- The live hub runs from the main checkout, which stays on `main`. Accepting fast-forwards it and takes schematic live
  with it (`live.ts`): the web app rebuilt where `web/` changed, the hub restarted by launchd (on Windows by
  `ops\hub.ps1 run`) where its code or the engine changed. The card says how far it came; where it failed, fix it there and restart the hub:
  `launchctl kickstart -k gui/$(id -u)/com.schematic.hub` (on Windows `ops\hub.ps1 restart`).

## Ground rules

- **Made for the Mac, and it runs on Windows.** Code the Mac runs changes for Windows only by a switch on the platform
  (`process.platform === 'win32'`, `sys.platform`), and the Mac's side of the switch stays the code as it is. What only
  Windows uses is a file of its own, loaded there only (`await import`). A test that cannot run on Windows as written
  changes on its Windows side only. The checks run on the machine the work is done on, never on GitHub (no Actions): a
  change to what differs between the two says in its pull request which platform it was not checked on.

- **Personal subscription only.** Chats are the unmodified interactive `claude` in tmux, connected through our own
  plugin. Don't use the Agent SDK, an API key, or code from other UIs (no ui-feedback, no CloudCLI).
- **Never type `/model` or `/effort` into a chat**: Claude Code saves them as the default for every session. The hub
  handles both itself: it stores them on the chat and restarts claude with `--model` and `--effort` (and `--resume`).
  It refuses `/login` and `/logout`.
- Prompts are typed into tmux (`paste-buffer`), not sent with `$.prompt.submit`. That way they reach Claude as the
  user's own words (origin `composer`).
- Privacy: no telemetry and no third-party assets. Markdown escapes raw HTML and turns images into links. Notifications
  are the one exception: Web Push through the browser's push service, encrypted for the device (no push library).
- Desktop is first-class: from 1000px wide there is a sidebar, the chat and a side panel. Keyboard first. The phone gets
  stacked pages.
- Quiet emphasis: no coloured side stripes, glow rings or gradient washes on cards, rows or bars; they read as
  generated. A state is said in words with one small coloured mark (an icon, a dot) on a plain card; a selection is a
  quiet fill; keyboard focus is a crisp ring (`0 0 0 1px var(--accent)`), not a soft glow.

## Layout

- `hub/`: Node 24 runs the `.ts` files directly (type stripping, so erasable syntax only: no parameter properties or
  enums). It uses `node:http` and `node:sqlite` with no framework.
  - `chats.ts`: chat lifecycle and the events coming from the plugin.
  - `phase.ts`: where a chat stands (`phase`: answered, done, interrupted, …), which every list says, apart from whether
    its claude runs (`status`). The web app's words and dots for each are `PHASES` in `web/src/app/format.ts`: show a
    workflow's state by `stateOf` there, never by its `status`.
  - `auto-model.ts`: the model and effort of every new workflow (`auto`), chosen from its first message before that is
    typed (`Chats.choose`): the plugin's `JUDGING` says how demanding the work is (of a message that only names an issue,
    by what the issue says; of a chain's step, by its own brief), and `RUNS_ON` what that runs on (change it as new models
    come out). Once only: a change later loses the prompt cache. The person changes it at any time, in the menu under the
    message box (`chat/engine-menu.ts`) or with `/model` and `/effort`.
  - `web.ts`: the REST API and SSE, and the web app's files with their content policy (`contentPolicy`): a page runs
    the hub's own files only, so no inline script or handler in `index.html`, and no `eval`.
  - `link.ts`: the plugin's Unix socket. On Windows, which has none a plugin reaches, a port of 127.0.0.1 (`linkPort`).
  - `tmux.ts`: the chats' terminals (`Terminal`), as tmux sessions. `conpty.ts` and `conpty_host.py`: the same on
    Windows, which has no tmux: each session is a pseudoconsole kept by a host of its own (Python, `ctypes` and the
    standard library only), which outlives the hub and answers it on a port of 127.0.0.1, to a token.
  - `command.ts`: how a program named in the settings is started, and ended with all it started, on each platform.
    `watchdog-windows.cjs`: what runs an app's commands on Windows, where `apps.ts` has its own for the rest.
  - `told.ts`: what the hub tells Claude at a session's start on Windows (`--append-system-prompt`), where a plugin of
    the person may not: an organization's Claude plan passes its hooks by. The words are the plugin's, kept the same by
    a test.
  - `surfaces.ts`: the workbench's surfaces as Claude meets them: what it shows the person on each (`<name>_show`) and
    what they have in sight there (`<name>_view`), by project. A surface registers its own; the hub keeps the sights.
  - `maps.ts`: each project's map: the schematic engine it asks for sheets, the scans it runs, and the map as a
    surface (what Claude shows and proposes on it, what the person has in sight there). A proposal is a plan drawn on
    the map as it is now (`schematic/src/schematic/proposals.py`): what it adds, changes and removes, marked as a
    comparison is. In plan mode the plugin's reminder asks Claude to walk its plan on the map before ExitPlanMode.
  - `auth.ts`: who may ask what: Tailscale identity (`access`), changes from the app only (`fromApp`), no reads for a
    page elsewhere (`ownRead`), a slot's own pages only (`fromSlotPage`), and a page on the hub's own machine
    (`onThisMachine`).
  - `desktop.ts`: a project's file opened in its default app, or a file or folder shown in Finder or Explorer, on the
    hub's machine, for a page there only (`POST /api/projects/:id/open`); what would run opens as text.
  - `files.ts`: a project's files, read only and never outside it: folders, text, Go to file, search; and the files as a
    surface (the lines Claude shows, the file the person has open).
  - `github.ts`: each project's GitHub, read with `gh api graphql` (`ghBin`): milestones, open and recently closed
    issues and pull requests, the Projects they are on, one item in full; read again on a turn's end while in sight. And
    GitHub as a surface (the items Claude lights, what the person has in sight). The person's changes are a short list
    (`GitHubEdit`: a Status, a milestone, open or closed), checked against what was read; keep it short. Claude changes
    GitHub with `gh` in Bash. The repository comes from the git remotes (`githubRepo` in `projects.ts`).
  - `sides.ts`: side chats, a second conversation in the same workflow, any number of them: a chat with a `parent`, in
    its worktree. Branched off a turn (claude's `--fork-session`, then its plugin goes back to that turn's row; one
    whose row was never told is found by its answer and the message after it, `placeOf` and the plugin's `placed`), or a
    detour moved out (the main chat's plugin loads what was before it into a new session; the side chat takes the old
    one and its events), and closed with a conclusion the person changes, which the main chat gets as their message.
    `ChatView.sides` carries them; no list has one of its own. What it says about a side chat to its Claude is
    `SIDE_CHAT`, in the plugin and `told.ts`.
  - `accept.ts`: the gate a chat's finished work passes (`work_ready`): checked to be whole (committed, pushed, an open
    PR at the same commit, into the branch the workflow builds on), kept with its base and head, compared on the map
    (`compareCommits` scans both commits), and accepted (the PR merged at the commit presented, the project folder
    fast-forwarded) or sent back as a message. Conflicts never wait for the person: work that has them is refused, and
    open work that gets them (`look`, after each accept and every minute) goes back to its Claude to resolve.
  - `live.ts`: schematic going live with its own accepted work: what runs compared with the folder the hub runs from,
    the web app built beside the one served and put in its place, the hub restarted for launchd to start again. On
    Windows `ops\hub.ps1 run` starts it again, and says so in the hub's environment (`kept-windows.ts`).
  - `new-project.ts`: a new project, in one of the roots: a repository on GitHub cloned (`gh repo clone`), or one made
    from scratch (a README committed, on GitHub too with `gh repo create` if asked); made in a hidden folder beside
    its place and moved there whole, so the scan never lists one half made.
  - `branches.ts`: a project's branches, its folder's own and its remotes' (fetched on asking), to look at one on the
    project's page, and its folder switched to one (`switchBranch`): never schematic's own (`runsHub`), never under
    changes not committed. A branch looked at is read from git at its commit (`files.ts`, `at=`) and its schema is that
    commit scanned (`scanRevision`): the folder is not touched.
  - `worktrees.ts`: each chat's own git worktree and branch: made from the remote's default branch for a start (as
    fetched before, so the workflow opens at once, and caught up behind it while nothing is sent: `catchUp`), then
    moved in place onto the branch the work builds on, as the chat's Claude chooses it from the request
    (`workflow_base`; the chat's `base`, which its PR goes into), named after the chat, put away when it is archived
    (if nothing would be lost) and made again when it is opened.
  - `chains.ts`: chains of workflows: a milestone's packages, planned already, run onto one branch (a release branch),
    each in a workflow of its own, unattended: a step starts once the steps it comes `after` are accepted, at most
    `atOnce` at the same time. New chain makes one of a milestone's open issues, each after those it says (`packagesOf`:
    `After:` lines, GitHub's blocked by; one that does not say follows the step before it), and starts it (`run`); a
    workflow asked to drafts one of other work (`chain_plan`), which the person starts in the project's Workflows. The
    plugin tells every Claude on GitHub the notation (`PLANNING_PACKAGES`): change the two together. A step's questions
    take the recommended option and its plan is approved (it hears `permission.ask` and answers through `Chats.answer`);
    its work is accepted once its checks pass (as its turn ends where the repository runs none, `runsChecks`; else after
    90 seconds without any), one step at a time and never without what went in beside it (`lacking`: it
    goes back to merge that in and check again); failing checks and conflicts go back to it (the gate's `sendBack`). Its
    issue closes once its work is merged, a stopped chain's too (`GitHub.closeIssue`); the milestone is the person's. A
    step that stops without its work, or a request auto mode leaves, waits for the person, and the rest goes on. Kept in
    the store's key-value table; each look works out where the steps stand, so a restart loses nothing.
  - `markup.ts`: the person's marks on an app, sent (`POST /api/chats/:id/markup`): checked, worded as one message of
    theirs, kept for `app_view` with `mark` to tell one in full, and the picture of a drawing kept in the chat's
    `shots/` folder (its newest 12, gone with the chat; claude may read it by a rule in `--allowedTools`, not `--add-dir`, which asks to trust it at each start).
  - `apps.ts`: each chat's running app: the servers its `.claude/launch.json` names, run in the chat's worktree under a
    watchdog (ports in `PORT` and `PORT_<NAME>`, dependencies installed first), stopped with the chat; and the app as
    a surface (what Claude shows and offers on it, what the person selected there). Launch commands the person has not
    started in the project before (`launchPrint`) start only by their Start, where they are shown: never by the page
    opening or by `app_show`, which does not ask.
    A project has one of its own too (`chatId` null everywhere), which runs several workflows' changes together: it
    installs again and restarts itself where a lockfile or the launch file changed, takes free ports only (`autoPort`
    false too), and stops once nobody uses it.
  - `together.ts`: those changes, combined: each workflow's worktree taken as a commit through a copy of its index (so it
    is only read), merged in order onto the branch with `git merge-tree`, and put in `.claude/worktrees/project-app`,
    where nobody works. One that conflicts stays out and says with which. Never write in a workflow's worktree here.
  - `app-proxy.ts`: the slots a running app is shown on (`appPorts`), each an origin of its own so the app can never
    reach the hub's API: it forwards to the app's server, lets only the hub frame it, refuses what a page elsewhere
    asks (a WebSocket too), adds the overlay to its pages and keeps its failed requests and console errors.
  - `images.ts`: the images tool results held (screenshots), known by their bytes: PNG, JPEG, GIF, WebP only.
  - `attachments.ts`: the files the person attaches to a message (a screenshot pasted, a file dropped or picked): kept
    in the chat's `shots/<chat>/attached` folder, which its claude may read by the same rule as markup's pictures, and
    named in the message, a line each (`Attached: <file>`). Its newest 50, gone with the chat.
  - `usage.ts`: the Usage page's numbers, added up from the store's `turns` (one row a turn, a subagent's marked `agent`).
  - `skills.ts`: the skills the person has and when to use each: the list as running claudes say it (`commands`), a
    project's own by its folder, and a line each (`SKILL_GROUPS`: the moments) that a running session's model writes
    through the plugin (`plainLines`), for new and changed ones only. Descriptions are other people's text: `readLines`
    takes only what was asked about. Also the message box's `/` list.
  - `plugins.ts`: the plugins the person could add and has, by `claude plugin …`: the sources (never the open directory
    built in), what is in one before it is installed (`look`; its `print` is what Install must name), install, update,
    remove. The person's alone, from the app: no tool for Claude, and never `-y`.
  - `popular.ts`: what is popular on GitHub: the repositories with a `marketplace.json` by the stars of the last 30 days,
    from GitHub's searches and its star history (`stargazers/history`; who starred when is no longer given out). It only
    shows them: to have one, the person adds it as a source.
  - `push.ts`: notifications when a turn ends (Web Push: VAPID and aes128gcm with `node:crypto`), and who is using
    which chat.
  - `speech.ts`: speech to text on the Mac: whisper.cpp's server on a socket in the run folder, started when a recording
    begins and stopped when unused. It takes 16 kHz mono WAV only, keeps nothing, and drops what Whisper makes up on
    silence.
- `plugin/`: the `hub-link` mod (`hooks/register.ts`). `$` may be passed only to functions declared at the top level of
  the file, and never in a spread call. Test stand-ins return `{ value }`.
- `schematic/`: the map engine, Python 3.15 with uv (its own README, `pyproject.toml` and strict ruff and mypy).
  `engine.py` serves every project's sheets to the hub on a Unix socket; `probes/` run inside the target project.
  Results go to `~/.cache/schematic/`, never into the project.
- `web/`: an Angular 22 app (zoneless, signals, OnPush, standalone, no NgModules) with Vitest.
  - `chat-model.ts`: turns events into items.
  - `live.ts`: the hub's stream, one EventSource for the whole app, opened again where the browser would not (refused
    while the hub restarts, lost silently while a phone slept). It must stay past the service worker (`ngsw-bypass`):
    Firefox stops an idle one after 30 s, and the stream with it.
  - `chat/composer.ts`: the message box. Files are attached there (paste, the paperclip; a drop on the chat reaches it
    from `pages/chat.ts`), sent to the hub at once and kept for the chat beside its draft; `chat/attached.ts` reads the
    `Attached:` lines back out of a message, and `chat/attached-files.ts` shows them under it.
  - `side-chats.ts`: the side chats in this window: which is open beside each main chat, and `holder`, the chat the keys
    are for where two are in sight (the one touched last): a chat's own keys ask it first. `chat/side-chats.ts`: the
    dock's Side chats (the list, those archived folded away; tabs between those open; one whole), also docked in the
    main chat's place; `chat/conclusion-card.ts` closes one; `chat/context-meter.ts` is how full a chat's context window
    is, the main chat's in the top bar and a side chat's in its head; `chat/side-note.ts` reads a conclusion back out of
    a message, by the hub's words (`tellConclusion`: change the two together, and the plugin's `CONCLUSION`).
  - `chat/work-card.ts`: work to accept: Claude's summary, the PR and its checks, the change on the schema, Claude's
    walk, Accept changes (no key: a stray letter must never merge) and Send back (N).
  - `pages/chains.ts`: the chains in a project's Workflows: a draft to change (title, goal, steps, what each comes
    after) and start or discard, then each step's state in words with one mark and its workflow, with Pause, Resume and
    Stop (asked first). Its head's menu (⋯, right-click) has these too, and archives a chain that does not run: it then
    shows under the page's Archived. `pages/new-chain.ts`: New chain, beside New workflow: a milestone, its open issues
    as the steps (in or out, moved, after which), how many at the same time, and the branch; Start chain.
    `pages/chain-order.ts`: the order's pure logic, and the rail that draws it as a git graph; `pages/chain-steps.ts`:
    that rail and "after …" as the lists show them. Nothing of a chain is anywhere else in the app: its steps are
    workflows as any.
  - `pages/pick-workflows.ts`: Select, over a project's workflows and the phone's Workflows: ticking rows (`Picking`) and
    the bar that archives them together (`POST /api/chats/archive`; what it asks first is in `chat-actions.ts`). `ArchiveDone`, beside Select:
    every one that is done (`isDone` in `format.ts`) at once.
  - `pages/chat.ts`: the chat view.
  - `chat/*`: the chat's parts.
  - `files/*` and `pages/files.ts`: the code browser (tree, viewer, ⌘P, search), also the chat's Files panel.
    `files/desktop.ts`: Open in default app and Show in Finder, offered where `/api/me` names a `fileManager`.
  - `github/*`: the GitHub surface (`github-page.ts`: milestones, the board, issues and PRs; the Item tab in `item.ts`),
    its pure logic in `model.ts`; `links.ts` opens a Markdown link to the project's own GitHub there, not on github.com.
    No avatars or other pictures from GitHub; labels' colours are checked to be colours.
  - `workbench/branches.ts` and `workbench/branch-picker.ts`: the branch a project's page looks at (its top bar's
    branch opens the picker, over the whole app): the project's Schema and Files show it as committed, and the folder
    can be switched to it. Kept for the tab (`sessionStorage`); a workflow's views never follow it.
  - `new-project.ts`: New project, over the whole app (`Workspace.addingProject`): From GitHub (the person's
    repositories, or one typed as `owner/name` or its address) and From scratch.
  - `sidebar.ts` and `workspace.ts`: the desktop shell. `phone-tabs.ts`: the phone's, a tab bar on its sections
    (Workflows, Projects, Usage, Settings: the `pages/` of those names, the first `overview.ts`); a project and a
    workflow open over them with a Back.
  - `home-beneath.ts`: the phone's history, kept two deep (home, and the page over it), so that the swipe from the left
    edge goes home from anywhere. Never call `history.pushState` past it on a phone. WebKit's Back passes over entries
    made without a tap, and Chromium's tests do not show it: try a change here in a `WKWebView` (`goBack()`).
  - `context-menu.ts`: the app's one menu (right-click, the menu key, a ⋯ button); `chat-actions.ts` is a chat's.
  - `pages/skills.ts`, `pages/skills-add.ts` and `pages/skills-popular.ts`: Skills, what the person has and what they
    could add, by moment, and what is popular on GitHub; its pure logic in `pages/skills-model.ts`.
  - `pages/usage.ts`: Usage: the limits, and the turns by day (`usage-chart.ts`), model, project, workflow and hour of the
    week (`usage-week.ts`); its pure logic in `pages/usage-model.ts`. A model family's colour is `[data-family]` in
    `styles.css`: chosen to be told apart by colour-blind eyes, so check a new one.
  - `pages/help.ts`: the in-app help, for the person using the app. Change it with any feature or key it describes:
    its `SHORTCUTS` must list every key the app answers. `docs/guide.md` says the same at length, for people on GitHub:
    change the two together.
  - `workbench/*`: the frame every page in the middle is built on (`frame.ts`): a view in the middle with the dock
    beside it, in one of two scopes. A workflow (`/c/:chatId`, `workflow-page.ts`; a chat is a workflow to the person)
    has its Chat, App, Schema, Files (its worktree) and GitHub; a project (`/p/:projectId`) its Workflows and its own
    App, Schema, Files and GitHub. On a phone the dock is a bottom sheet over the view: a bar of its tabs at rest, raised
    halfway or all the way by a tab or a drag (`sheet.ts`), and its `cover` tells the view how much is hidden. The top bar holds the scope's title and its views (`views.ts`: ⌥1 and on, the view each
    workflow had open last, a dot where Claude showed something unseen); a view's own controls are in its toolbar row
    (`[surfaceBar]`). The workflow's chat is docked beside its other views (`docked-chat.ts`; on a project's, A starts
    a workflow), and `sight.ts` keeps what the person has in sight, for Claude. A new view is another view on the
    frame, not a page with a side panel of its own; Claude's shows on it offer, and never switch.
  - `app-surface/*`: the app surface (`app-page.ts`: the app framed from its slot, the Marks, Element and Log tabs,
    Claude's options and marks), its pure logic in `model.ts`. What comes from the app's page is checked and cut to
    size there. Mark up's state is `marks.ts` (the person's marks, undo, kept for the tab), its tab `marks-list.ts`,
    Properties `properties.ts` (a design tool's words, not CSS's), the picture of a drawing `capture.ts` (the browser
    shares the tab, cropped to the frame). On a project's own app (no `chatId`): `beside.ts` the Workflows tab (the
    strip of chats, All to put them in or leave out), `together.ts` which are in it and whose chat is open,
    `recipients.ts` who each mark is for. A show takes the page only from the workflow whose chat is open. Full screen
    (`Layout.full`, wide screens only) gives the app the window: the frame's `full` hides the bars and lays the dock over
    the view, and `pill.ts` holds the controls there. Nothing opens over the app by itself, the frame never moves in the
    page (it would load anew), and what lies over it goes out of sight for a picture (`Layout.bare`).
  - `../overlay/overlay.ts`: the script the slots add to the app's pages, plain TypeScript with no imports (the hub
    serves it with its types stripped): Alt+click selects an element with its Angular components, Claude's outlines and
    options show there. It talks to the workbench only, by `postMessage`, after its hello, and passes on the workbench's
    ⌥ keys (`CHORD`: none that starts or sends something, as any script in the app's page could post them). `../overlay/markup.ts` is
    Mark up's tools on the page (Select, Note, Text, Pen, Arrow), loaded by the overlay the first time it is wanted and
    lent its helpers, so it imports nothing either; it stays light (no timer at rest, one frame per move, a few nodes).
  - `notify.ts` (this device's push subscription, the Off/On switch) and `presence.ts` (tells the hub which chat
    someone is using). Angular's own service worker shows the notifications; there is no worker code of ours.
  - `speech.ts`: dictation: this device's microphone (MediaRecorder), turned into the 16 kHz WAV the hub's
    `/api/speech` takes, in the browser. The composer's mic and Ctrl+M use it.
  - `voice.ts`: voice mode, per chat and per device: answers read aloud with the device's Dutch voice
    (`speechSynthesis`), and spoken messages sent as `spoken`. The hub remembers which typed prompt was spoken, and the
    plugin's `UserPromptSubmit` asks it (`/link/<chat>/spoken`) to tell Claude.

## Checks

- `cd hub && npm test && npx tsc -p .`
- `cd plugin && claude plugin validate . && claude plugin test .`
- `cd web && npx ng test --watch=false && npx ng build`
- `cd schematic && uv run ruff check src tests && uv run ruff format --check src tests && uv run mypy && uv run pytest`
  (once: `npm ci --prefix tests/angular`)

To try a change against a real claude, run a second hub with its own data:
`CI_DATA_DIR=<scratch> CI_PORT=4455 node hub/src/main.ts`, with a `config.json` there whose `roots` point at a scratch
git project.

schematic's own App surface runs it from a chat's worktree (`.claude/launch.json`): Angular's dev server, which reloads
as you change the web app, with `/api` sent (`web/proxy.conf.mjs`) to a hub of its own (`hub/src/dev.ts`), whose data
is in `.dev/hub/` of the worktree and shows no apps itself. Restart it after a change to the hub.
