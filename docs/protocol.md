# Protocol

The three parts and how they talk:

- **plugin**: `hub-link`, running inside each chat's `claude`.
- **hub**: `hub/`.
- **web app**: `web/`.

## Plugin ↔ hub

Everything goes over HTTP on the Unix socket `~/.schematic/run/link.sock`. The plugin uses `$.http.fetch` with
`socketPath`. On Windows, which has no such socket, the link is `http://127.0.0.1:<linkPort>` (`CI_SOCKET` is that
address), and the hub refuses a request there that names an `Origin` or another host. Every request carries the header `x-ci-secret: <the chat's secret>`, and the hub answers 403 to a wrong
secret.

### `POST /link/:chat/events`

The body is one event or a list of events, in order. The plugin posts:

| type | when | fields |
| --- | --- | --- |
| `hello` | at session start, and on `sync` | `sessionId`, `state`, `goesBack` (`true`: it answers `branch`; an older plugin, still running, says nothing of it), `mode`? (the permission mode), `model`?, `effort`? (as the last request had them) |
| `mode` | the permission mode changed (Shift+Tab, plan mode ending, …) | `mode` (`default`, `acceptEdits`, `plan`, …) |
| `model` | a main-loop request names another model or effort than the last | `model` (a full id), `effort`? (absent where the model takes none) |
| `state` | `session.state` | `status` (`busy`, `waiting` or `idle`), `waitingFor`? |
| `prompt` | `prompt.submit` | `text`, `origin` (`{kind:'composer'}` for typed text; `{kind:'task-notification'}` is Claude Code telling Claude a background task ended, kept but not shown, never the chat's name or last text) |
| `turn.start` | a turn begins | `turnId`, `agentId`? |
| `delta` | streamed text, at most every 120 ms | `turnId`, `step`, `index`, `text`. Not stored |
| `text`, `thinking` | a block ends | `turnId`, `step`, `index`, `text`, `agentId`? |
| `tool` | before a tool runs | `id`, `tool`, `input`, `agentId`? |
| `tool.result` | after it runs | `id`, `tool`, `ok`, `text`, `filePath`?, `kind`? (`create`, `edit` or `overwrite`), `patch`? (structured hunks, up to 800 lines), `content`? (a new file), `truncated`?, `images`? (below), `answers`? (AskUserQuestion: what was answered, one per question, `null` for none), `show`? (what a `_show` tool showed, `map_show`, `files_show`, `github_show` or `app_show`, as the stream's `show` has it) |
| `turn.end` | `turn.complete` | `turnId`, `reason` (`answer`, `aborted`, …), `durationMs`, `answer`, `usage`, `waits`? (a main-loop turn's: what it left running that wakes the session again, as its `classic.Stop` heard just before: background work as `<type>: <description>`, `shell: Run the gate` say, and timers as `wakeup: <cron>` or `cron: <cron>`; ten at most, absent when nothing), `row`? (a main-loop turn's: the handle of the transcript's last row, which a side chat branches off at) |
| `usage` | after each turn, and on request | `usage: {startedAt, context, rateLimits, cost}` |
| `commands` | on request | `list: [{name, description, source, plugin?}]`; `source` is `builtin`, `plugin`, `mcp` or `user` (personal, claude.ai's and the project's alike: the hub tells those apart on disk) |
| `skills` | on `skills` | `ask` (as the hub sent it), `text`: what the model answered, `{lines: [{n, group, when, example}]}` as JSON, or `null` when it gave nothing. The hub checks it (below) |
| `session.end` | `session.end` | `reason` (`clear` means `/clear`; the session goes on with a new id) |
| `session` | after `/clear` | `sessionId`, the new id |
| `compacted` | after `session.compact` replaced the conversation by a summary | none |
| `answered` | on `branch`, `conclude` and `judge` | `ask` (the message's), and `sessionId` (the session it is in now) or `text` (the draft), or `error`: why not; for `judge`, `work`? |
| `title` | on `title` | `for`? (as the hub sent it: the chat it names, where that is another), `provisional` (as the hub sent it), `title` (a few words, or `null` when the model gave none) |

The hub stores what the web app needs. Every chat event has a `seq` that increases across all chats. Besides the
plugin's events, the hub stores:

- `notice{text, level}`: such as started, resumed, stopped or exited;
- `cleared` after `/clear`, `compacted` after a summary: no side chat branches off before the last of them;
- `side{side, turn, how: 'branched'|'moved', turns?}`, in a main chat: the side chat `side` branched off at the
  `turn.end` with the `seq` `turn`, or took the `turns` turns that followed it;
- `permission.ask` (with `toolUseId` where the plugin named the call), `permission.answer` (`allow`, `always`,
  `answers` for Claude's questions, and `message` with a refusal that says why), `permission.closed` (answered in the
  terminal; with `reason: 'ended'` when nobody answered it because Claude stopped or the turn ended, and
  `reason: 'restart'` when the hub before a restart left it open). Chats from before requests waited may also hold
  `permission.expired`: nobody answered in the app in time, and the terminal had it;
- the gate's, about a work Claude put to the person (below): `work.ready{workId, toolUseId?, title, summary, branch,
  into, base, head, pull: {number, url, title}, commits: [{sha, subject}], files: [{path, from?, status, added,
  removed}], more: {commits, files}}`, `work.map{workId, base, head, top, focus, sheets}` or `work.map{workId, error}`,
  `work.accepted{workId, merged, deleted, checkout}` (`checkout` is `{updated: true, head}` or `{updated: false,
  reason}`), `work.failed{workId, error}` (accepting it failed; it stays open), `work.returned{workId, note, conflicts?}`
  (`conflicts`, a list of files, where the hub sent it back itself: it conflicts with the branch it goes into) and
  `work.superseded{workId, by}`. A work of schematic itself, accepted into the folder the hub runs from, then records
  how far schematic came with it, each step replacing the last: `work.live{workId, state: 'building'}`,
  `{state: 'restarting', built}`, `{state: 'live', built, head}`, `{state: 'manual', built, reason}` (a hub launchd
  does not keep running is not restarted) or `{state: 'failed', error}`.

The mode a `hello` or `mode` reports becomes the chat's `permissionMode`, so that a resume (after an idle stop, say)
starts claude in it again. The model and effort a `hello` or `model` reports are only shown (the chat's `reported`);
what the chat is launched with is its own `model` and `effort`, set by `/model` and `/effort` (below).

The first main-loop `turn.start` marks the chat `launched`: from then on a start resumes the session. Until then claude
keeps no transcript, and `--resume` would fail, so each start creates the session again.

The hub ignores what a stopped chat's claude posts on its way out.

### `POST /link/:chat/images`

The images a tool result holds: a Read of an image file, an MCP tool's screenshot (as the API takes it, or as the
server sent it), Bash output that is an image. Before it posts the `tool.result`, the plugin sends each one, at most 8
of a result and 4 MiB each: the body is the image's bytes, with its type as `content-type`. The hub tells what they
are from the bytes themselves and takes PNG, JPEG, GIF and WebP only (400 for the rest, SVG included). It keeps each
in `images`, named by its SHA-256 so the same picture is kept once, and answers `{id, type, width, height}` (the size
from the header, 0 where it says none). The `tool.result` then names them: `images: [{id, type, width, height}]`. An
image the hub did not take is left out.

At each session start (`classic.SessionStart`: a start, a resume, `/clear`, a compaction) the plugin adds a note for
Claude: the app shows the images tool results hold, so to show the person a screenshot, Claude reads its file.

### `GET /link/:chat/inbox`

A long poll. It answers within 25 s with `[]` or a list of messages:

- `{type:'sync'}`: the hub doesn't know this session (for example after a hub restart). The plugin answers with `hello`
  and `usage`.
- `{type:'usage'}` and `{type:'commands'}`: the plugin posts that information.
- `{type:'branch', ask, row|place, here?, note?}`: the conversation goes back to where it was at `row` (`turn.end`'s),
  or, for a turn whose row was never told (from before side chats), at `place: {answer, said?, later}`: the row of that
  answer with the message `said` after it, past `later` of the same nearer the end; without an answer, the row before
  that message. Both must be there, so it is never a guess. The plugin reads the rows up to there (`$.session.messages`)
  and loads them (`$.session.load`), with `here` in the same session (a side chat just forked, before anything is
  typed), else in a new one, which the claude goes on in while the old one stays whole. `note` is added at its end for
  Claude: files that what was moved out had changed. After it the plugin posts `usage`: the conversation is another
  length.
- `{type:'conclude', ask, prompt, exchange}`: the side chat's conclusion, drafted beside the conversation
  (`$.model.fork`, which leaves it as it is and reads it from the prompt cache). Where the session made no request yet,
  there is nothing to fork, and `exchange` (what was said, as the hub kept it) is concluded from instead
  (`$.model.complete`).
- `{type:'skills', ask, groups: [{id, means}], list: [{name, description}]}`: skills for the overview, 25 at most. The
  plugin asks Haiku with `$.model.complete`, held to a JSON schema, for a line each (when to use it, the moment it is
  for, an example) and posts `skills`. Descriptions are other people's words: the hub takes a line only for a number it
  asked about, with a group of its own list, on one line and cut to length.
- `{type:'judge', ask, text}`: the first message of a chat whose model and effort are chosen from it (`auto`, below), or
  a chain's step's own work; asked again with what the issues it names say, where it was `unclear`.
  The plugin asks Sonnet with `$.model.complete`, held to a JSON schema, how demanding the work is, and posts
  `answered` with `work` (`small`, `usual`, `hard`, `hardest` or `unclear`; absent when no answer came).
- `{type:'title', text, provisional, for?}`: an untitled chat's first message, named for now by its first line
  (`provisional`). The plugin says the message in a few words with `$.model.complete` (Haiku, through the session's own
  client) and posts `title`. The hub puts those words in place of the first line while that still stands, and names
  the chat's branch after what stands then.

### `POST /link/:chat/permission`

The body is the `classic.PermissionRequest` input: `tool`, `input`, `canAlways`, and `toolUseId` when the plugin can
tell which running call it is for (the one with that tool and input, else the only call of that tool). The hub records
a `permission.ask` and holds the request until one of these:

- The web app answers. The response is `{allow, always}`, with `message` when a refusal says why: the plugin denies
  with it, as `Denied from schematic: <message>`.
- The dialog is answered in the terminal first: the plugin's hook is aborted, which closes the request. The hub also
  closes it when the `tool.result` of its `toolUseId` comes, and closes every request still open when a main-loop
  `turn.end` comes or the chat stops. The response is `{}`: the plugin leaves the decision to the terminal dialog.

A request has no deadline: it stays open in the web app until one of those. But one request of a plugin's may last ten
minutes at most, so the hub holds each for `permissionHoldSeconds` (540) and then answers `{wait: <askId>}`. The plugin
posts `{wait: <askId>}` to the same path at once and waits again, as often as it takes; the answer it gets is the same
as above, `{}` included when the request closed meanwhile. An answer given in the moment between two requests goes to
the next one, and a request the plugin doesn't ask again for within 30 s is closed.

Claude's questions come this way too: AskUserQuestion asks as a permission, and its dialog in the terminal is the
question. For it the web app answers `{allow: true, answers}`, one answer per question in their order: the label
picked, the labels picked joined with `, `, or the person's own words. The hub refuses an allow without them (it would
only open the dialog again) and never offers `always`. The plugin gives the tool its answers as the dialog does,
`{behavior: 'allow', updatedInput: {...input, answers: {<question>: <answer>}}}`, keyed by each question's full text.
`{allow: false}` declines: the tool is denied, and Claude hears that the person declined to answer.

Claude's plan comes this way as well: ExitPlanMode asks as it leaves plan mode, with the plan as `input.plan`, which the
plugin sends whole (up to 100,000 characters) rather than cut short like other inputs. The web app shows it as a plan
card and answers `{allow: true}` (approve: Claude starts) or `{allow: false, message?}` (keep planning: Claude hears
that the person wants to keep planning, and their note). The hub never offers `always` for it. As with a question, the
plan's dialog is the call itself, so the plugin allows it with its input given back (`updatedInput`): a bare allow
leaves the terminal's dialog, and Claude, waiting. Claude then goes on in the mode it was in before planning.

The plugin's own tools never come this way: `schematic_*` and the surfaces' `_show` and `_view` only read, or point
the person at something, so the plugin runs them itself at `tool.call`, before the engine's permission check, in every
permission mode. It has to: plan mode holds a tool a plugin registered as one that writes, and asks for it whatever
`--allowedTools` or a permission hook's allow says.

A hub that starts again holds none of the requests the hub before it held, and their plugins have gone to the terminal
dialog: it closes every request it finds asked and never settled (`permission.closed`, `reason: 'restart'`), so no
card waits on an answer that can no longer be given. A chat that stops closes its own the same way (`reason: 'ended'`).

### `POST /link/:chat/:surface/show` and `GET /link/:chat/:surface/sight`

Claude's tools for the workbench beside the chat: `<surface>_show` shows the person something on a surface of the
chat's project, and `<surface>_view` asks what they have in sight there. `show` sends the stream's `show` to the app
and answers `{text, show}`, `text` telling Claude what was shown, what was not, and whether the person has the surface
open to see it. `sight` answers `{text, sight}`: what the app last said the person has in sight there, or that the
surface is not open. A bad request answers 400 `{error}`; so does a surface there is not.

- `map`: `show` takes `{parts?, wires?: [{from, to, status?}], sheet?, level?, note?, added?, changed?, removed?}`.
  Names are element ids, file or folder paths, or class or function names. The hub asks the engine where they stand
  (`states/<current>/point?name=…`). A map that cannot be drawn answers 400.

  A plan is proposed with `added: [{name, in, kind?}]` (what it adds: a file with its extension, a folder ending in
  `/`, a class or a function; `in` the folder, file or class it goes in, scanned or added before it; `kind` one of
  `folder`, `file`, `class`, `function`), `changed` and `removed` (names, a function's too), and a wire's `status`
  (`added`, `changed`, `removed`; a wire without one is lit, as before). If the code changed since the map was
  scanned, the hub scans it again first and waits up to 150 s; `text` says when it drew on the last scan instead. The
  engine places the plan (`states/<current>/plan?proposal=<json>&sheet=&level=`): the sheet that holds all it
  touches, and the proposal with the ids a scan would give what it adds. The show carries it as `proposal`
  (`{added: [{name, id, title, kind, holder, path}], changed: [id], removed: [id], members: [{part, name, status}],
  calls: [{source, source_method, target, target_method, status}]}`; null for a plain show), and `text` names what
  is added, changed and removed and counts the calls. The app draws every sheet with it while it is shown:
  `states/<state>/sheets/<id>/proposed?level=&proposal=<json>` answers the sheet as a comparison of the state with
  the plan (`base` the state, `head` `proposal`), as `compare/…/sheets/<id>` does for two states.
- `files`: `show` takes `{path, line?, end?, note?}`. The path is relative to the project or absolute inside it; the
  file must be there and inside the project. `end`, with `line`, marks the lines from one to the other, cut at the
  file's end; a line past it is refused.
- `github`: `show` takes `{items?: [number], milestone?, project?, view?, note?}`. `milestone` and `project` are a
  number or a title (case aside); `view` is `milestones`, `board` or `issues`, by default the board with a project, the
  milestones with a milestone, else the list. Items must be among those the hub read (the open and the recently
  closed): the others are left out and named in `text`, and with nothing else to show that is a 400. `text` also says
  what is there: a milestone's items with their state, or a board's columns with their counts. The plugin offers
  these tools only to a chat whose project has a GitHub remote, with `ghBin` set: the hub starts it with the
  repository in `CI_GITHUB`, and allows `github_show` and `github_view` with `--allowedTools`.

- `app`: `show` takes `{path?, selector?, note?, marks?: [{selector?, mark?, note}], options?: [{label, css,
  component?}], restart?}`, about the asking chat's own app. `path` is a page of the app (from `/`), `selector` an
  element to outline; `marks` are up to 8 of Claude's own, each on an element (`selector`) or on one of the person's
  marks by its number (`mark`), with a note (up to 300 characters); `options` are 2 to 4 ways to style it, CSS (up to
  8000 characters each) the person flips between on the page, scoped to an Angular component's elements when
  `component` names one. It starts the chat's app when it is not running (`restart` starts it again), and `text` says
  so, as it says a launch file missing or broken. The sight is `{chatId, server, path, title, selection, frame,
  marks}` (`frame` the frame's `{width, height}` in CSS pixels, the size the app lays itself out for; `marks` the
  person's marks not sent yet, their elements without layout or HTML); `text` tells whose app it is, the page, the
  frame's size, the element selected (with its components and their files, its box and layout, its HTML), the marks not
  sent, when the person last sent marks, how the servers are doing, and what went wrong lately. It says so when the
  person has another chat's app open. `sight?mark=<n>` (`app_view` with `mark`) answers one of the marks the person
  sent lately in full, open or not: its line, then each of its elements as a selection is told. The hub always allows
  `app_show` and `app_view`.

  While the person has the project's own app in sight (`chatId` null) and the asking chat's changes are in it, `show`
  goes there: the app is first brought up to the worktrees as they are, the show has `shared: true`, and `text` says so,
  and says when another workflow's chat is open beside it, where the person is offered the show rather than shown it. A
  chat whose changes are not in it shows on its own app, and `text` says why they are not. That sight has `beside` (the
  chat open beside the app) and a `to` on each mark (the chat it is for); `text` tells the branch, whose changes run in
  it, whether the asking chat's are among them, and only the marks for that chat.

`POST /link/:chat/show` and `GET /link/:chat/sight` are the map's: the plugin a chat started with before the other
surfaces asks there.

### `POST /link/:chat/spoken`

The plugin asks, as a prompt is submitted (`{prompt}`), whether it was spoken in voice mode, to tell Claude so. The answer
is `{spoken}`.

### `POST /link/:chat/base`

What a workflow builds on: Claude settles the branch its work belongs on with the plugin's `workflow_base {branch,
why}`, which posts `{branch, why}` here. The plugin offers it to a chat in a worktree of its own (`CI_PROJECT`), and the
hub allows it with `--allowedTools`; it never asks. A new workflow's worktree starts on the remote's default branch
(the chat's `base`, with `baseChosen` false) as fetched before, so that the workflow opens without waiting for the
remote; the hub fetches it then and moves the worktree forward while nothing is sent in the chat and nothing changed in
it (choosing a base, archiving and discarding wait for that). The plugin tells Claude at the session's start (`CI_CHOOSE_BASE`) to
choose before it changes anything; once chosen, it tells the branch (`CI_BASE`) and to open the pull request into it.

The hub moves the worktree onto `<remote>/<branch>` as fetched just then, in place: already there with only its own
commits on top, it stays; with no commit of its own on the branch it built on so far, it starts again from the new one
(`reset --keep`: changes not committed come along); with commits of its own, nothing pushed and nothing uncommitted,
they are rebased onto it. It refuses (400 `{error}`) a name that is no branch of the remote, changes git cannot carry
over, commits already pushed (Claude moves those by hand with the person's OK, then calls again) and a rebase that
conflicts (aborted, the worktree as it was). Otherwise it records the chat's `base` and `baseChosen`, adds a notice
("Builds on release/2.0: why"), and answers 200 `{text, base}`: where the worktree is now and how to open the pull
request. Archiving and opening the chat again compare with, and make the worktree anew from, that branch.

### `POST /link/:chat/work`

The gate: Claude puts its finished work to the person with the plugin's `work_ready {title, summary}`, which posts
`{title, summary, toolUseId?}` here. The plugin offers it only to a chat in a worktree of its own (`CI_PROJECT`) whose
project is on GitHub (`CI_GITHUB`), and the hub allows it with `--allowedTools`; like the surfaces' tools it never asks.

The hub refuses (400 `{error}`, said so Claude can act on it) work that is not whole: no worktree, changes not
committed (`.claude/settings.local.json` aside), a detached head, no remote, the branch not pushed or not at the commit
checked out, no open pull request for it at that commit, a pull request into another branch than the one the workflow
builds on (`base`), nothing beyond the branch it goes into, or conflicts with that branch as fetched now (`git
merge-tree --write-tree`; the refusal names the files and says to merge the branch in). Otherwise it keeps
the work in `works` (its `base`, the merge base with the pull request's base branch, and `head`, the commit
presented), stands the chat's open work before it aside (`work.superseded`), records `work.ready` with up to 50 commits
and 300 files, and answers 200 `{text}`: what was put to the person, and that Claude ends its turn and never merges.

It then compares `base` and `head` on the project's map: it scans each commit not yet among the engine's states
(`schematic scan --revision`, one at a time per project, after a running scan of the working tree), asks the engine's
`compare/<base>/<head>`, and records `work.map` with the sheets and the one to open first (`focus`, the deepest that
holds every change). Without a map it records why. The engine counts code changed line by line (git's diff of the
two states) as well as structure: whatever holds a changed line is changed, its function, its class or module and
each container above them; a sheet counts the changes inside it, and draws a neighbour holding changed code changed.

After each accept, at its start and every minute, the hub looks whether the open works still merge: it fetches the branch
each goes into and merges the two in git's store (nothing is checked out). One that conflicts, whose pull request is
open and GitHub does not call mergeable, it sends back itself: `work.returned` with `conflicts`, and a message typed into
the chat (`From schematic, not the person, …`; a stopped chat is started for it) to merge the branch in, resolve the
conflicts, check and present again. It leaves a chat at work, waiting or with messages queued until it rests, an archived
one, and a step a running chain sees to; and it does not look while schematic goes live, as a hub that restarts forgets
its queued messages. A git older than 2.38 cannot tell: there GitHub's `mergeable` alone decides, for work already open.

The chat's `review` is `{workId, title, at}` while it has open work: it counts as waiting for the person, and the turn
that presented it notifies "Work to accept: <title>".

### `POST /link/:chat/chain`

A chain of workflows (`hub/src/chains.ts`): Claude drafts one with the plugin's `chain_plan {title, goal, base?, steps:
[{title, brief, after?}]}`, which posts that here. `after` is the steps it comes after, by number (1 is the first), each
before it in the list, so no two can wait on each other; without it, the step before it. The plugin offers it beside
`work_ready`, and the hub allows it with `--allowedTools`; it never asks. The hub refuses (400 `{error}`) a draft without
a title, a goal or a step, with a step after one that is not before it, or onto a branch the remote does not have (`git
ls-remote`; without `base`, the branch the workflow builds on). Otherwise it keeps the draft in place of the draft it
made before (not of one the person archived), and answers 200 `{text}`.

The person starts it in the project's Workflows (below). The hub then runs it, looking again on a step's events and every
30 seconds. A step starts once every step it comes after is accepted, the first in the list first, while fewer than
`atOnce` are at work (one that waits for the person, below, does not count). It gets a workflow made from
`<remote>/<base>` as fetched then (`POST`'s `base`, settled), in `--permission-mode auto`, titled as the step, with its
prompt typed in: where it stands, that it runs unattended, the goal, each step accepted so far with its pull request and
Claude's summary, its brief, the steps that may run beside it (with the word to merge `base` in before its last check) and
the steps after it. While the chain runs, the step's `AskUserQuestion` is answered with the options marked
`(Recommended)`, or the first, and its `ExitPlanMode` approved; any other request waits for the person, who is notified,
and its turns notify nobody.

Work a step presents is accepted (as `…/works/:work/accept`), one step at a time, once its pull request is open,
mergeable and its checks pass, and its head has the merge commit of every step accepted that it does not come after
(`git merge-base --is-ancestor`). One without checks is accepted after 90 seconds, as they may not have started yet; or,
where the repository runs none, once the step's turn ends: neither the pull request's head nor `base` has
`.github/workflows`, no app of GitHub's has a check suite on that head, and none of the last 10 commits of `base` had
checks (GitHub is asked at each look; where it does not answer, the 90 seconds hold). Until then the step reads as
`due`. Lacking a merge, it is sent back (as `…/return`) to merge `base` in, check the two together and present it again:
once for each merge, which counts as no failure. Failing checks, conflicts, a branch moved with Claude at rest, and a
merge it was told of and still lacks are sent back three times at most. A step whose turn ends on what it left running
(`turn.end`'s `waits`: a gate in the background, say) is woken by it, and the chain waits; the idle stop leaves that
step running.

A step whose turn ends without its work and with nothing left running, or that waited two hours on what it left running
with nothing waking it, a pull request closed, a failed accept or a step that cannot start pause that step with a
`reason`, a notice in its chat and a notification; what does not come after it goes on. A chain whose every step that
could go on waits so reads as `paused`. The step goes on by itself as its chat does: a main-loop `turn.start` (the person
answered it, or its background work woke it) or its work presented, with a notice in the chat. Once its work is accepted,
by the chain or by the person in the app, the issue the step does is closed on GitHub as completed (one closed already
stays as it is; a refusal is a notice in its chat and a notification, and holds nothing up), the step's claude stops and
what waited for it starts; after the last the chain is done. Work accepted of a step that a stopped chain left at work
closes its issue too. The milestone is never closed. A chain the person paused starts and accepts nothing, takes in its steps' work accepted in the app, and stays
paused.

## Hub → claude

The hub types into the chat's tmux session: `load-buffer`, then `paste-buffer -p`, then `Enter`. It types the next
queued message only when the chat is connected and idle and no permission request is open. Escape interrupts a turn.
Send now (`send-now`) types the queued messages into claude while it works, as one message with a blank line between
them, up to the first slash command (which keeps a turn of its own): Claude Code queues it, and its own send now
(Ctrl+X Ctrl+S) stops the turn and sends it. Not Escape, which leaves the stopped turn's prompt in claude's box.
Shift+Tab (`BTab`) steps to the next permission mode, but only while the chat is connected and no question or permission
dialog is open, where the key would answer it. The Console sends only the keys on a fixed list. On Windows the session
is a pseudoconsole (`conpty.ts`): the hub writes the same to it, the message between the marks of a pasted text
(`ESC [200~`, `ESC [201~`) where claude asked for them, then a carriage return, and each key as the bytes it sends.

Some commands are the hub's own and never typed in:

- `/model <name>` and `/effort <level>` (`default` for the user's own) set the chat's `model` or `effort`, then restart
  its claude with `--model` and `--effort`, resuming the conversation. Claude Code's own `/model` and `/effort` would
  save the value as the default of every session. While claude works or other messages wait, the command waits its turn
  in the queue; on a stopped chat it applies at the next start. Alone, either one only posts a `notice` saying what the
  chat runs on. On a chat that is `auto` either one, `default` too, ends that, at once also where its first message
  waits. `/model auto` or `/effort auto` makes a chat `auto` again, until its first turn.
- `/login` and `/logout` are refused.

A chat that is `auto`, as every new workflow is unless it is made otherwise, holds its first message with words in the
queue until its plugin has judged it (`judge`, 15 s at most). One that is `unclear` and names issues (`#12`, three at
most) is judged once more, with their titles and texts from GitHub (5 s at most). `small` is Sonnet at `medium`, `usual` Opus at `medium`, `hard` Opus at `high`, `hardest` Opus at `xhigh`;
`unclear`, or no answer, the person's defaults. The hub stores that as the chat's `model` and `effort`, posts a
`notice` with it, restarts claude where it is not the defaults, and then types the message. A slash command goes as it
is, and a turn it starts ends `auto`.

Claude Code marks a longer paste (`<pasted_content id="…">`), so the hub's longer messages come back in `prompt` with
those marks: the hub takes them off.

A chat created without a title is `New workflow` until its first message that is not a slash command: its first line,
cut near 60 characters, becomes the title.

## Side chats

A side chat is a chat with a `parent`, the workflow's main chat: its own claude, session, terminal and events, in the
parent's worktree. `hub/src/sides.ts` makes, moves and closes them; a workflow has any number of them open.

- **Branched**: started with `--resume <the main chat's session> --fork-session --session-id <its own>`, which leaves
  the main chat's session alone, while it works too. As its plugin says `hello`, the hub asks it to go back to the turn
  it branched off (`branch` with `here`), and types nothing before that is done. Until its first turn it keeps no
  transcript, so each start until then forks again.
- **Moved out**: the main chat's plugin loads the conversation up to the turn into a new session (`branch`), and only
  once it answers does the side chat take the old session, with the events after the turn: whole, as it was said. The
  hub writes the move down first, so one it did not hear the end of (it restarted) is finished, or dropped, when the
  main chat says which session it is in. Refused while Claude works there, a message waits, or work was put to the person
  after that turn. A main chat that runs with a plugin of before (`goesBack`) is started again first.
- **Closed**: archived, so its events stay and a message or a start opens it again. The app closes one without a
  conclusion for Archive, and folds those closed away. A conclusion goes to the main chat as the person's message:
  `Conclusion of the side chat “<title>” (<id>):`, a blank line, the words, and `Files it changed: …`, from the edits
  the hub saw. The web app shows it as a card (`side-note.ts`), and the plugin tells Claude what it is as it is
  submitted (`additionalContext`): known from now on, and no order to start work.

What a side chat shows (`map_show`, …) is its workflow's, as is what the person has in sight. `work_ready`,
`workflow_base` and `chain_plan` are refused there, in words: the tools stay in its list, as another list would lose the
prompt cache. A chat a side chat uses is not stopped as idle; archiving the workflow stops its side chats first.

## Hub ↔ web app

All routes live under `/api`. Every request that changes something needs `X-CI: 1`, a JSON body and a same-origin
`Origin`.

| | |
| --- | --- |
| `POST /api/speech` | speech to text: a 16 kHz mono recording (`audio/wav`) in, its text out; 409 with `kind: "off"` and the reason where speech is off |
| `POST /api/speech/warm` | starts whisper.cpp ahead of a recording |
| `GET /api/me` | `{login, limits, speech, fileManager}`: `fileManager` (`Finder`, `Explorer`) only for a page on the hub's own machine, else null |
| `GET /api/live`, `POST /api/live` | Reload newest: `{started}`, when the hub that answers started; `POST` (`{}`) first brings what runs up to the hub's folder as accepting schematic's own work does (below), and answers once the web app is built: `{state: 'live', built, head}`, `{state: 'restarting', built}` (the hub stops for launchd to start it again: the app waits for a hub with another `started`, then reloads), `{state: 'manual', built, reason}` or `{state: 'failed', error}`, each with `started`. 400 where the hub runs from no checkout of its own |
| `GET /api/projects`, `GET /api/projects/:id` | projects with chat counts; in the list each has `place`: where the person put it (0 first), or null |
| `GET /api/projects/new` | where a new project may go: `{roots: [{path, label}], github}` (`label` with `~` for the home folder; `github` says why GitHub is off, null when it is on) |
| `GET /api/projects/new/repos` | the person's repositories on GitHub (`gh api user/repos`, their own, those they work on and their organizations', at most 100, pushed to last first): `{repos: [{name, description, private, archived, pushedAt, project}]}`, `project` the id of the project that is its clone here already, else null |
| `POST /api/projects` | a new project, answered once it is whole (a clone may take minutes; 15 at most): `{from: 'github', repo, root?}` clones `repo` (`owner/name` or its GitHub address) with `gh repo clone`; `{from: 'new', name, description?, github?, root?}` makes a repository with a README committed on `init.defaultBranch` (else `main`), and with `github: true` a private one on GitHub (`gh repo create --source --push`). `root` is the place of a root in `roots`, 0 by default; the folder is the repository's name in it, and one there already is refused. Made in a hidden folder beside it and moved there once whole. Answers the project |
| `PUT /api/projects/order` | the person's order of the projects `{ids}`, first to last (at most 500, each `[\w-]`): kept in the store (`projects.order`), the same on every device; any project not in it comes after |
| `GET /api/projects/:id/chats?archived=1`, `POST` the same path | list, create `{title?, model?, effort?, auto?, permissionMode?, base?}` (the app sends `{}`; beside a project's own app `{base}`: on the branch that app is on). `auto`, true unless said otherwise or a `model` or `effort` is given, has them chosen from its first message |
| `GET /api/chats?archived=1` | every workflow: its `status` is whether its claude runs (`stopped`, `starting`, `idle`, `busy`, `waiting`) and its `phase` where it stands (`new`, `starting`, `working`, `background`, `asking`, `presented`, `paused`, `answered`, `interrupted`, `failed`, `done`; `hub/src/phase.ts`), with `background` what its last turn left running and `paused` how it is paused as a chain's step (`{reason}`: why it paused by itself, for the person; null where they paused the chain; else `paused` is null); a side chat is in its workflow's `sides` (`[{id, title, status, phase, closed, waiting, waitingFor?, asking, lastText, createdAt, updatedAt}]`) |
| `GET` and `PATCH /api/chats/:id` | a chat; change `{title?, verbose?}` (rename, or every step shown) |
| `GET /api/chats/:id/events?after=&last=` | stored events, oldest first |
| `GET /api/chats/:id/commands`, `GET /api/chats/:id/screen` | slash commands, skills first, each with `when` and `group` once its line is written; the terminal's text |
| `POST /api/chats/:id/{send,unqueue,send-now,interrupt,keys,mode,start,stop,archive}` | `{text, spoken?, files?}`, `{index}`, `{}` (the queue now), `{}`, `{keys}`, `{}` (Shift+Tab), … `files` names up to 10 files attached to the chat before (below); the message is the words, a blank line, and `Attached: <file>` for each, where the hub keeps it. Files alone are a message (the workflow is named after them); files with a slash command are refused |
| `POST /api/chats/:id/sides` | `{turn?, move?}`: a side chat off a main chat, at the `turn.end` with that `seq`, or from the last one that ended; with `move`, what followed it moves out there. Answers the side chat |
| `POST /api/chats/:id/conclusion` | `{}`: has a side chat's Claude draft its conclusion: `{text, files}`, the files it edited |
| `POST /api/chats/:id/close` | `{conclusion?}`: closes a side chat, the conclusion going to its main chat; one nothing was said in is taken away. Answers the main chat |
| `POST /api/chats/archive` | `{ids}` (1 to 500): archives them together; answers `{archived: [chat], failed: [{id, error}]}` once they are stopped and out of the lists. Their worktrees are put away after that, one by one, each saying so in its chat; one opened again before its turn keeps its own |
| `POST /api/chats/:id/attached?name=` | a file the person attaches to a message (a screenshot pasted, a file dropped or picked), its bytes as the body (up to 25 MiB): kept in `shots/<chat>/attached` of the hub's data, which claude starts allowed to read (`Read(//<folder>/**)` of the chat's `shots` folder, as for markup's pictures), as `<time>-<name>` (its own name made safe: letters, digits, `.`, `_` and `-`). The chat's newest 50 are kept, and they go when it is archived or gone. Answers `{name, size, image: {type, width, height}\|null}`, a picture known by its bytes |
| `GET /api/chats/:id/attached?name=` | a file attached to the chat: a PNG, JPEG, GIF or WebP (by its bytes) as itself, anything else as `application/octet-stream` to download; sandboxed either way |
| `POST /api/chats/:id/discard` | `{}`: takes away a new chat left with nothing sent (no message, none waiting, no name, model or effort of its own, no changes in its worktree) with its worktree, branch and events; `{discarded}` says whether it went |
| `POST /api/chats/:id/asks/:ask` | `{allow, always, message?}`; Claude's questions: `{allow: true, answers}` or `{allow: false}`; its plan: `{allow: true}` or `{allow: false, message?}` |
| `GET /api/chats/:id/works/:work` | where the work's pull request stands now: `{state: open\|closed\|merged, checks: passing\|failing\|running\|none, mergeable: yes\|conflicts\|unknown, draft, moved}` |
| `POST /api/chats/:id/works/:work/accept` | `{}`: accepts the open work, answering the chat (below) |
| `POST /api/chats/:id/works/:work/return` | `{note}` (required): sends it back, typing `Not accepted yet: <note>` into the chat as the person's message |
| `GET /api/projects/:id/chains[?archived=1]` | the project's chains, newest first, without those archived; or those alone: `{id, projectId, chatId, title, goal, base, state: draft\|running\|paused\|done\|stopped, atOnce, steps: [{title, brief, issue?, after: [number], chatId, accepted: {pull, summary, merged}\|null, returned, told, reason, state: waiting\|working\|asking\|presented\|due\|paused\|accepted\|dropped}], archived, at}` (`chatId`: the workflow that drafted it, null for a milestone's; `issue`: the issue a milestone's step does; `after`: the steps it comes after, by number; `atOnce`: how many run at the same time, at most; `due`: presented without checks, accepted shortly unless some start; `reason`: why the step paused by itself; `told`: the steps accepted beside it that it was told to merge in) |
| `GET /api/projects/:id/chains/milestones/:number` | New chain: `{milestone: {number, title}, packages: [{number, name, title, url, labels, after: [{number, name, open}], says, picked}]}`, the milestone's open issues (of its first 100) in order: each after the issues of the milestone it names on a line `After:`, `Depends on:`, `Blocked by:` or `Requires:` (by `#12` or by their `name`, the first word of their title where that is one, as `m3.2-b3`; not those the line says it goes before, nor its own parts that "wait for" one) or GitHub's issue dependencies name; `After: every other package` is all open ones offered but those after it. `says`: whether it says so at all, `After: nothing` included; one that does not is put after the step before it; of those ready, the one with the longest line after it first, then the one after the issue before it, then by name. `picked`: offered, where no `question` label and, where the milestone names its issues so, a name |
| `POST /api/projects/:id/chains` | New chain: `{milestone, steps: [{issue, after?: [issue]}], atOnce?, base}`: the milestone's issues, read again, each open and of it, as the steps in that order (title: the issue's; brief: do issue #N as it says), each after the issues named, which stand before it (without `after`, the one before it), at most `atOnce` at the same time (1 to 6; 3), onto `base` (checked as `chain_plan`'s), running at once; the goal is the milestone's description. Refused while a chain runs or is paused onto that branch in the project. Answers the chain as listed above |
| `PATCH /api/chains/:id` | `{title?, goal?, steps?: [{title, brief, after?}], atOnce?}`: a draft's changes; of a chain running or paused, `atOnce` alone. Answers the chain |
| `POST /api/chains/:id/{start,pause,resume,stop,archive,restore,discard}` | `{}`: starts a draft (its first step at once; not one without steps, nor while another chain runs onto its branch), pauses or resumes a running chain (resumed, a step at rest without its work is told to go on; of a chain still running, the steps that paused by themselves, which also go on as their chats do, above), stops it: the steps not started are dropped, those at work stay workflows as any; archives one that does not run (a draft, done or stopped), or restores it (a draft started from there is restored too); or discards a draft, archived or not, its workflow staying. A chain kept as `planning` (New chain once planned in a workflow) reads as a draft without steps |
| `GET /api/usage?days=&project=` | the turns of the last `days` calendar days (1 to 90; 14), of the project at that path or of all: `{limits, dates: [day], days: [{day, projectPath, model, turns, durationMs, …tokens, agentTurns, agentOutputTokens}], hours: [{weekday, hour, turns, durationMs, outputTokens}], workflows: [{id, title, projectPath, turns, durationMs, outputTokens}], totals: {turns, durationMs, waitedMs, outputTokens, workflows, accepted}, before, projects}`. `turns` and `durationMs` leave out subagents', the tokens do not; `durationMs` leaves out `waitedMs`, what turns waited for the person's answer; `hours` go by a turn's start (0 is Sunday); `workflows` are the first 10 by each sum, side chats counted with theirs; `before`: the totals of as many days before, null where not all of them were kept; `projects`: the paths with turns in the range |
| `GET /api/skills` | the skills the person has: `{groups: [{id, label}], skills: [{name, group, when, example, description, from: claude\|account\|yours\|project\|plugin\|server, plugin, project: {id, name}\|null, uses, lastUsed}], listedAt, writing}`. `group` is null and `when` the description's first sentence until a line is written; `writing` while lines are; `listedAt` null before any claude said its commands. Reading it has a running claude say them again, at most every 30 s |
| `GET /api/skills/more` | what the person could add, by Claude Code (`claude plugin …`): `{sources: [{name, repo, own, plugins}], plugins: [{id, name, when, group, description, source, installs}], installed: [{id, name, source, version, newer, enabled}], writing}`: the person's own sources first, then by installs; not the open directory built into Claude Code. Reading it has the sources' lists fetched again (`marketplace update`), at most once a day |
| `GET /api/skills/more/look?id=` | what is in a plugin, before it is installed: `{id, version, repo, commit, url, skills, commands, agents: [{name, what}], hooks: [event]\|null, servers: [{name, what}], languages, scripts, print}`, read from its source's folder or from GitHub at the commit it is pinned to. Refused for one that is elsewhere |
| `GET /api/skills/popular` | the 40 repositories with plugins (a `.claude-plugin/marketplace.json`) that got the most stars on GitHub in the last 30 days: `{repos: [{repo, when, description, gained, stars, count, plugins: [{name, what}], source}], at, looking, error, writing}`. `gained` is of those days, `stars` in all; `source` is its name where the person added it. Answers with what was found last; reading it has GitHub asked again (`gh api`), at most once a day, and `looking` is true meanwhile |
| `POST /api/skills/more/{install,update,remove}` | `{id, print}`, `{id}`, `{id}`: for all the person's projects (`--scope user`); answers as `GET /api/skills/more`. `print` names what `look` showed: another, and nothing is installed. Never `-y`: a plugin that installs by running a command is refused |
| `POST /api/skills/more/sources`, `…/sources/remove` | `{repo}` (`owner/name` or its address on GitHub), `{name}`: adds a source, or takes one away with the plugins from it; Anthropic's own stays |
| `GET /api/projects/:id/tree?path=` | a folder: `{path, entries: [{name, kind: dir\|file, link?, ignored?}], truncated?}` |
| `GET /api/projects/:id/file?path=` | `{path, size, modifiedAt, kind: text\|binary\|image, text?, truncated?}` (the first MiB) |
| `GET /api/projects/:id/raw?path=` | an image's bytes, sandboxed by its CSP (SVG too) |
| `POST /api/projects/:id/open` | `{path, reveal?}`: on the hub's machine, the file opened in its default app (one that would run opens as text), or with `reveal` the file or folder (`''`: the whole folder) shown in Finder or Explorer. 403 for a page on another device. Answers `{way: open\|text\|reveal}` |
| `GET /api/images/:id` | an image a tool result held, sandboxed, cached for good (its id is its hash). No file extension, so the service worker keeps none |
| `GET /api/projects/:id/find?q=&limit=` | Go to file: `{files: [{path, positions}], total}`, fuzzy on the path |
| `GET /api/projects/:id/grep?q=&regex=1&case=1` | `{matches: [{path, line, text}], truncated?}`, at most 500 lines |
| `GET /api/projects/:id/branches?fetch=1` | `{current, head, branches: [{name, ref, remote, sha, date, subject, ahead?, behind?}], fetchError?, fixed?}`: the folder's own branches, then the remotes' (`origin/…`), each the latest first; `fetch=1` runs `git fetch --all --prune` first (20 s at most, `fetchError` says why it failed). `fixed` says why the folder is not switched from the app (schematic's own) |
| `POST /api/projects/:id/switch` | `{ref}` (a ref the list has): checks it out in the project's folder, a remote's as the folder's own branch of that name (made to follow it where there is none). Refused for schematic's own folder, while a workflow works in the folder itself, while its schema is scanned, or with changes to tracked files. Answers `{branch, created, project}` |
| `GET /api/push` | `{publicKey}`: the hub's VAPID key, which a push subscription is made with |
| `POST /api/push/subscribe`, `POST /api/push/unsubscribe` | a device's `PushSubscription.toJSON()`; `{endpoint}` |
| `POST /api/presence` | `{client, chat}`: which chat someone is using in this window (`chat: null` for none) |
| `GET /api/stream?chat=&after=` | server-sent events (below); `chat` and `after` twice for a side chat beside its main chat |

A project's files are read only. Every `path` is relative to the project, and the hub refuses one that leaves it, by
`..` or through a link. `.git` is never listed. Go to file and search skip what git ignores (`git ls-files`,
`git grep --untracked`); a folder that is not a repository is walked instead, without `node_modules` and the like.

`at=<commit>` (a whole hash of one of the project's commits) on `tree`, `file`, `raw`, `find` and `grep` reads the
files as git has them at that commit, never the folder (`git ls-tree`, `git cat-file`, `git grep <commit>`): a branch
looked at on the project's page. A link there is the path it names; a file's `modifiedAt` is the commit's time.

Accepting merges the pull request with a merge commit (`PUT …/pulls/<n>/merge` with `sha` set to the commit
presented, so a branch that moved since is not merged; a draft is marked ready first). One merged on GitHub meanwhile
counts as accepted; one closed is refused. The hub then deletes the branch on the remote and fast-forwards the
project's own folder to the merge, only when it is on the branch merged into and has no changes to tracked files
(`checkout` says why not). A refusal or a failure records `work.failed` and answers 400.

Where that folder is the one the hub runs from (schematic's own work), schematic then goes live with it, after the
answer (`hub/src/live.ts`). It compares what runs with the folder: the commit the web app was built from (kept in the
hub's database) and the one the hub started at. Where `web/` changed (its tests aside) it builds the web app into
`web/dist/.next` and puts it in place of `web/dist/web` once whole, so a failed build leaves the app served as it was;
`npm ci` comes first where `web/package-lock.json` changed. Where the hub's code or the engine changed (`hub/src/`,
`schematic/src/`, the engine's lockfile, which `uv sync --no-dev --inexact` installs first) it restarts: launchd starts
it again (`ops/com.schematic.hub.plist`), and the next hub records that it runs the work. A hub launchd did not start
is not restarted. The plugin needs neither: each chat loads it as it starts. The app asks for its new version once
schematic runs the work, and offers to reload into it. Reload newest (`POST /api/live`) does the same for no work in
particular, so what a hub missed (one older than this, one stopped meanwhile, a folder brought up to date by hand) runs
too: no card hears it, and the next hub has no work to tell.

### Maps

| | |
| --- | --- |
| `GET /api/projects/:id/map` | `{enabled, reason?, packages, scan, scannedAt, changed: {count, files}}` |
| `PATCH /api/projects/:id/map` | `{packages}`: what scans pass as `--package`; `[]` lets schematic find them |
| `POST /api/projects/:id/map/scan`, `POST /api/projects/:id/map/scan/stop` | start or stop the project's scan |
| `POST /api/projects/:id/map/commit` | `{sha}`: scans that commit for the schema unless the engine has it (`schematic scan --revision`), answering once it is: a branch looked at on the project's page is drawn as its state |
| `GET /api/projects/:id/map/states…`, `GET /api/projects/:id/map/compare…` | the sheets, as `schematic.api` answers them, from the engine |
| `PUT /api/projects/:id/:surface/sight`, `DELETE /api/projects/:id/:surface/sight` | what the person has in sight on a surface; none once they leave it. The map: `{state, base, sheet, sheetTitle, level, selected, parts, flow}`. The files: `{path, line, end, visible: [first, last]}` (`path` null with no file open). The app: `{chatId, beside, server, path, title, selection, frame, marks}` (`chatId` null on the project's own, whose marks each have a `to`). GitHub: `{view, milestone, project, query, selected: {number, title, kind, state}, visible: [{number, title, state}]}` (`milestone` and `project` as `{number, title}`, or null) |

### The app

| | |
| --- | --- |
| `GET /api/projects/:id/app?chat=` | `{chatId, workdir, servers, error, print, unconfirmed, run, together?}`: the chat's app, or without `chat` the project's own (`chatId` null, below). `servers` are the names its launch file gives, `error` why it gives none; `print` names the launch file's commands as they are now, and `unconfirmed` lists them, a line each (`<a free port>` where the hub puts one), while the person has not started them in this project before (else null); `run` is null when it is not running, else `{servers: [{name, cwd, port, state, code, output}], shown, slot, problems: [{at, kind, text}], startedAt}` |
| `POST /api/projects/:id/app/start`, `…/restart`, `…/stop` | with `{chat}` (none for the project's own): runs the app (unless it runs), runs it anew, or stops it; answers the app. Commands that are `unconfirmed` start only with `{chat, print}`, the print of the commands the person was shown: without it, or with one the launch file no longer has, nothing starts or stops, and the app answered says which commands wait |
| `POST /api/projects/:id/app/server` | with `{chat, server}`: shows that server of the app on its slot |
| `PUT /api/projects/:id/app/workflows` | `{base?, workflows?}`: the branch the project's own app is on (any of its `remote`'s, by its name there), and the chats whose changes it runs, in their order; answers the app |
| `POST /api/chats/:id/markup` | `{path, title, frame, marks, picture?, screenshot?, shared?, to?}`: the person's marks on the chat's app, sent, to the side chat `to` where that is docked beside the app (`shared`: made on the project's own app, and the message says whose changes ran in it too). Up to 20 marks (`{id, n, kind, note, targets, changes, anchor, points, box, shape, path}`, as the overlay has them); `picture` a PNG, JPEG or WebP in base 64 (up to 8 MiB), known by its bytes: the app's frame as the browser took it; or instead `screenshot`, the same but taken by the person, where the browser takes none. The hub keeps the picture in `shots/<chat>` of its data (the chat's newest 12, gone when it is archived; claude starts allowed to read that folder, `Read(//<folder>/**)` in `--allowedTools`, so it reads them without asking; a folder added with `--add-dir` would ask the person to trust it at every start) and the last five sends in memory, for `sight?mark=`, then queues one message, as the person's: `Marked up on the app, <path> (<w>×<h>):`, a line for each mark, the picture's file (`Picture:`, or `Screenshot:` with its size, whose pixels are not the frame's), or with a drawing and neither that it is in words alone, and that moves and drawings are by hand: what they mean counts, not their pixels. Answers the chat |

A chat's app is what `.claude/launch.json` in its worktree names (the file Claude Code's desktop app reads, comments
allowed): each configuration with `runtimeExecutable` and `runtimeArgs`, or `program` and `args` (run with node), in
`cwd` (a folder of the project). `url`-only configurations are left out. Each server gets a free port in `PORT`, also
put in place of a `--port` or `-p` in its arguments, unless `autoPort` is false (then it keeps its `port`, but not in a
project's own app, which runs beside the chats' and takes free ones only), and each other server's port in `PORT_<NAME>`
(its name upper-cased, other characters `_`), with its `env` on top. A folder with `package-lock.json` and no
`node_modules` gets `npm ci` first, one with `uv.lock` and no `.venv` `uv sync --locked`. A server is `installing`,
`starting`, `running` once its port answers (within 120 s) or `exited` with its `code`; `output` is its last 200 lines.
Each runs under a watchdog in a process group of its own, which ends the group when the hub goes. The app stops when its
chat stops or is archived.

A project's **own app** runs the changes of several chats together (`together.ts`), in a detached worktree nobody works
in, `.claude/worktrees/project-app`. `together` is `{base, remote, members}`: the branch it is on (null: the folder's
own commit, where there is no remote), the remote any of whose branches it can be on, and each chat of the project as
`{chatId, state, chosen, base, files, with, several?}`. `state` is `in`; `out` (not chosen); `conflicts` (left out, over
`files`, with the chat `with`, or null: the branch itself, or with `several` the others only together); `elsewhere` (it
builds on another branch); `away` (its worktree is put away); or `folder` (it has none). Each chat's changes, committed
or not, are taken as a commit in git's own store through a copy of its index, so its worktree is only read, and merged
one after another onto the branch with `git merge-tree`; the worktree is then set to the result, and git writes only the
files that differ. That is done after a tool of a chat in it ran and at its turn's end, every 5 s while the app is in
sight, and before a show, while the app runs. In the middle of a merge or a rebase a chat stays in it as it was. A
lockfile that changed is installed again and the servers started again, and so is a changed launch file, whose commands
wait for the person as any. The app stops once its chats have stopped and nobody had it in sight for ten minutes. A
project that is no git repository of its own has none: `error` says so, and there is no `together`.

A running app is shown on a **slot**, a port of the hub's own (`appPorts`, by default 4410–4419), so it has an origin
of its own and nothing in it can reach the hub's API. A slot checks the person as the hub does, forwards to the shown
server with `Host` and `Origin` made its own and without the Tailscale and `X-Forwarded-*` headers, as if asked on its
own address (WebSockets too), lets only the hub's own addresses frame it
(`Content-Security-Policy: frame-ancestors`, no `X-Frame-Options`), and adds the overlay to each HTML page: a script at
`/__schematic/overlay.js`, which the slot serves (`web/src/overlay/overlay.ts`, its types stripped). The overlay sends
console errors to `POST /__schematic/log` (same origin only); the slot keeps them with the requests its server failed
(400 and up, or no answer) as the app's `problems`, the last 50. The workbench and the overlay talk with `postMessage`,
each to the other's origin only, and the overlay only after the workbench's `hello`: `{source: 'schematic', kind}` with
`hello`, `outline {selector, note}`, `clear`, `css {css, component}` and `pick {on}` one way, and `ready {path, title}`,
`route {path, title}`, `select {selection}`, `outlined {found}`, `cleared` and `chord {code}` the other: one of the
workbench's ⌥ keys pressed in the page (`KeyF` full screen, `KeyM` Mark up, `BracketRight` the dock, `Digit1` to `Digit9`
the views), which the app does not hear. The workbench takes no other code, and none of these starts or sends anything.

Mark up is a second script, `/__schematic/markup.js` (`web/src/overlay/markup.ts`, served the same way), which the
overlay loads with `import()` the first time it is wanted and lends its own helpers to, so it imports nothing. The
overlay hears the pointer, the mouse and the keys at the window first (its script runs before the app's): with Mark up
on, the app hears none of them, and the wheel still scrolls. The workbench sends `markup {on, tool}` (`select`, `note`,
`text`, `pen`, `arrow`), `marks {drafts, sent, claude, selected, recipients?, recipient?}` (on a project's own app
`recipients` are who a mark can be for, `{id, label}` each, and `recipient` who a new one is for: the note box asks; the
page draws them and previews what the drafts change: a move as the `translate` property, a style as an inline
`!important` one, a text in its own text node, each put back as it was when the mark goes), `key {key}` (a key of the
page's heard by the workbench), `measure` and `focus {id}`. The overlay sends `picked {selection, design}` (what Select
has, and how the first is drawn), `mark {mark}` (a new one, kept), `note {id, note}`, `to {id, to}` (given to another
workflow), `change {targets, pin, changes}` (moved, resized, its text rewritten), `chose {id}` (a pin clicked), `key
{key}` (a key of the workbench's pressed in the page), `measured {boxes, viewport}` and `palette {swatches}` (the custom
properties on its root that are colours). A mark is anchored to an element (its selector, and points from its corner),
so it follows the page as it scrolls and is found again after a reload. The overlay's timers run only while something is
outlined; it hears a new route from the Navigation API where the browser has it.

A drawing (or Send with its camera on) comes with a picture of the page: the browser shares the tab (`getDisplayMedia`
with `preferCurrentTab`), Region Capture crops it to the app's frame (`CropTarget`, which refuses any tab but this
one), one frame is drawn at a CSS pixel a pixel (the long side 1568 at most) to WebP, and the sharing stops. Where the
browser has no Region Capture (Safari, Firefox, a phone), Marks says the drawing goes in words, and takes a screenshot
of the person's own instead: pasted into an editable box of its own (Safari fires a paste only there), dropped on the
tab, or picked. It goes as `screenshot`, and the message tells Claude it is theirs.

The stream sends `app` (`{projectPath, chatId, app}`) when a chat's app changes, or the project's own (`chatId` null), at
most every 400 ms.

### GitHub

| | |
| --- | --- |
| `GET /api/projects/:id/github` | `{enabled, reason?, repo, url, fetchedAt, error, refreshing, milestones, items, projects}`: the project's GitHub as the hub last read it. The first ask reads it; `?fresh=1` (the surface opening) reads it again in the background when it is over 30 s old |
| `POST /api/projects/:id/github/refresh` | reads it again now, and answers it |
| `POST /api/projects/:id/github/items/:number` | changes it, and answers the project's GitHub with the change made: `{project, status}` (its Status on that Project's board, by name; `null` for none), `{milestone}` (a number, `null` for none) or `{state: open\|closed}`. Nothing else is written. Each is checked against what was read: the item, the board it is on, the Status and the milestone must be there, and a merged pull request stays merged. What GitHub refuses answers 400 `GitHub refused it: …` |
| `GET /api/projects/:id/github/items/:number` | one issue or pull request in full: `{number, kind, title, body, createdAt, author, stateReason, comments, commentCount, linked}`, and for a pull request `head, base, additions, deletions, changedFiles, reviewDecision` |

The hub reads GitHub with `gh api graphql` (`ghBin`, as you are logged in there), never through a shell: the
repository's milestones and Projects, every open issue and pull request (up to 1000 of each) and the 50 most recently
closed of each, with their labels, assignees, milestone and Status on each Project. The repository is the project's
`origin` remote on GitHub, else its first remote that is, read from `.git/config` (a worktree's main repository).
Without `ghBin` or such a remote, `enabled` is false with the `reason`. A failed read keeps what was read before, with
the `error`. Items are `{number, kind: issue|pr, title, state: open|closed|merged, draft, url, author, labels: [{name,
color}], assignees, milestone, updatedAt, projects: [{project, item, status}]}`; milestones `{number, title, state,
dueOn, description, url, open, closed}`; Projects `{id, number, title, url, closed, statusField, statuses: [{id, name,
color}]}`. People are logins only: the app shows no pictures from GitHub.

A change goes through `gh` as the person is logged in: the Status with `updateProjectV2ItemFieldValue` (or
`clearProjectV2ItemFieldValue`), the milestone and the state with `PATCH repos/:owner/:name/issues/:n` (`pulls/:n` to
close or reopen a pull request). The hub shows it at once and reads GitHub again 1.5 s later; a read that began before
the change is dropped and made again, so it never puts the old value back.

While the person has a project's GitHub in sight, and the app is open somewhere (its stream connected), the hub reads it
again when a chat of the project ends a turn, and every two minutes. The app asks with `?fresh=1` again when its window
comes back into focus.

`scan` is the running scan or the last one: `{startedAt, finishedAt, ok, output}` (`finishedAt` and `ok` are null while
it runs). `changed` counts the code files written after the scan, and names the newest. A sheet request the engine
refuses answers its status with `{error, kind}`: `missing` (no scan yet), `unknown` (no such state, sheet or part),
`off` (schematic is not set up) or `failed`.

The hub asks the engine (`schematic engine --socket <run>/schematic.sock --until-eof`) with `GET /<path>?project=<path>`;
the project is always one the hub knows. `GET /results?project=` tells when the scan was written. On Windows the engine
is `schematic engine --tcp --until-eof`: it takes a free port of 127.0.0.1, says which in its first line, and answers
the requests that carry the token it was started with (`x-engine-token`, from `SCHEMATIC_ENGINE_TOKEN`).

The stream sends:

- `chats` (`{chats}`) as it opens: every current chat as it stands, and the one `chat=` names if it is archived. What
  changed while a page had lost its stream is not told again, so this takes the place of what the page held. The
  latest `limits` come with it;
- `chat` (`{chat}`) and `limits` (`{rateLimits, at}`), for every chat; `gone` (`{chatId}`) when a chat was discarded;
- `map` (`{projectPath, map}`) when a project's map changes: a scan starts, writes or ends, or its packages change;
- `github` (`{projectPath, github}`) when the hub starts reading a project's GitHub (`refreshing`) and when it has read
  it;
- `show` (`{projectPath, surface, show}`) when a chat's Claude shows something on a surface of its project: on the
  `map` `{chatId, state, sheet, level, parts, wires, note, elements, at}`, in the `files` `{chatId, path, line, end,
  note, at}`, on `github` `{chatId, view, milestone, project, lit: [{number, title}], where, note, at}`, on the `app`
  `{chatId, path, selector, note, options, at}`;
- `app` (`{projectPath, chatId, app}`) when a chat's app changes, or with `chatId` null the project's own;
- `chain` (`{chain}`, as `GET …/chains` lists it) when a chain changes, a step's request comes or goes, a running
  chain is looked at, or a draft is put in another's place (the one replaced);
- with `chat=`, that chat's `event` messages (each with `id: seq`, so `Last-Event-ID` resumes) and its `delta`
  messages; with two (a main chat and the side chat open beside it, each with its own `after=`), both chats', in the
  order of their `seq`;
- `ready` (`{chats}`, the ids it follows) once it has caught up, and `ping` (`{}`) every 20 s.

The app asks for the stream with `ngsw-bypass`, past Angular's service worker. Firefox stops a worker left idle for 30 s
(nobody clicking), and a stream that came through it ends with it; and the worker answers 504 while the hub is away.
After either the browser never tries the EventSource again. The app opens the stream again itself (`live.ts`), with
`after=` the last event it had: 2 s after an error the browser gives up on, after 50 s without a word, on coming back to
the app after 25 s without one, and when the device is online again.

## Notifications

Each device that turns them on subscribes with the browser's Push API (the hub's `publicKey` as its
`applicationServerKey`), and the app sends the subscription to the hub, which keeps it in `push_subscriptions`. A new
subscription gets a first notification at once; if its push service refuses it, the hub drops it and the app shows why.
The app sends its subscription again at each start, so a hub that lost it gets it back without a second notification.
A push service may answer 404 or 410 for a subscription it no longer knows (one the browser dropped): the hub drops it
too. The hub posts only to the push services of Apple, Google, Mozilla and Microsoft, over HTTPS.

When a main-loop `turn.end` arrives, the hub sends a notification to every device, unless:

- the turn was a subagent's (`agentId`), or was interrupted (`reason: 'aborted'`);
- more messages are queued, so the next turn starts at once;
- someone is using the chat. Each open app names the chat it shows with `POST /api/presence` while its window is
  visible, focused and had a key, click, touch or scroll in the last two minutes. It renews that every 20 s and says
  `null` once that stops being true (with `keepalive`, so it still goes as the page hides). The hub forgets a word
  that is not renewed within 45 s;
- the chat is a step a running chain is at, which nobody attends. The chain notifies instead: a request its step
  makes that the chain does not answer, a step paused by itself, and the chain done.

A message is a Web Push message: the JSON is encrypted for the device (RFC 8291, `aes128gcm`) and the request is
signed with the hub's key (VAPID, RFC 8292; `pushSubject` is its `sub`). The hub makes that key at its first start and
keeps it in `kv`. `TTL` is 6 hours and `Urgency` is `high`. The JSON is what Angular's service worker shows:

```json
{
  "notification": {
    "title": "<the chat's title>",
    "body": "<the answer as one plain line, at most 180 characters, or Done.>",
    "tag": "chat-<id>",
    "renotify": true,
    "icon": "/icons/icon-192x192.png",
    "data": { "onActionClick": { "default": { "operation": "navigateLastFocusedOrOpen", "url": "/c/<id>" } } }
  }
}
```

A newer notification for a chat replaces the one before it (`tag`). A tap opens the chat in the app, or brings the
app forward on it. A side chat's opens its workflow with it in sight (`/c/<parent>?side=<id>`).

