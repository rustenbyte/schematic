# Protocol

The three parts and how they talk:

- **plugin**: `hub-link`, running inside each chat's `claude`.
- **hub**: `hub/`.
- **web app**: `web/`.

## Plugin ↔ hub

Everything goes over HTTP on the Unix socket `~/.claude-interface/run/link.sock`. The plugin uses `$.http.fetch` with
`socketPath`. Every request carries the header `x-ci-secret: <the chat's secret>`, and the hub answers 403 to a wrong
secret.

### `POST /link/:chat/events`

The body is one event or a list of events, in order. The plugin posts:

| type | when | fields |
| --- | --- | --- |
| `hello` | at session start, and on `sync` | `sessionId`, `state`, `mode`? (the permission mode), `model`?, `effort`? (as the last request had them) |
| `mode` | the permission mode changed (Shift+Tab, plan mode ending, …) | `mode` (`default`, `acceptEdits`, `plan`, …) |
| `model` | a main-loop request names another model or effort than the last | `model` (a full id), `effort`? (absent where the model takes none) |
| `state` | `session.state` | `state` (`busy`, `waiting` or `idle`), `waitingFor`? |
| `prompt` | `prompt.submit` | `text`, `origin` (`{kind:'composer'}` for typed text) |
| `turn.start` | a turn begins | `turnId`, `agentId`? |
| `delta` | streamed text, at most every 120 ms | `turnId`, `step`, `index`, `text`. Not stored |
| `text`, `thinking` | a block ends | `turnId`, `step`, `index`, `text`, `agentId`? |
| `tool` | before a tool runs | `id`, `tool`, `input`, `agentId`? |
| `tool.result` | after it runs | `id`, `tool`, `ok`, `text`, `filePath`?, `kind`? (`create`, `edit` or `overwrite`), `patch`? (structured hunks, up to 800 lines), `content`? (a new file), `truncated`?, `show`? (what `map_show` showed, as the stream's `show` has it) |
| `turn.end` | `turn.complete` | `turnId`, `reason` (`answer`, `aborted`, …), `durationMs`, `answer`, `usage` |
| `usage` | after each turn, and on request | `usage: {startedAt, context, rateLimits, cost}` |
| `commands` | on request | `commands: [{name, description, source}]` |
| `session.end` | `session.end` | `reason` (`clear` means `/clear`; the session goes on with a new id) |
| `session` | after `/clear` | `sessionId`, the new id |

The hub stores what the web app needs. Every chat event has a `seq` that increases across all chats. Besides the
plugin's events, the hub stores:

- `notice{text, level}`: such as started, resumed, stopped or exited;
- `cleared` after `/clear`;
- `permission.ask`, `permission.answer`, `permission.closed` (answered in the terminal) and `permission.expired`.

The mode a `hello` or `mode` reports becomes the chat's `permissionMode`, so that a resume (after an idle stop, say)
starts claude in it again. The model and effort a `hello` or `model` reports are only shown (the chat's `reported`);
what the chat is launched with is its own `model` and `effort`, set by `/model` and `/effort` (below).

The first main-loop `turn.start` marks the chat `launched`: from then on a start resumes the session. Until then claude
keeps no transcript, and `--resume` would fail, so each start creates the session again.

The hub ignores what a stopped chat's claude posts on its way out.

### `GET /link/:chat/inbox`

A long poll. It answers within 25 s with `[]` or a list of messages:

- `{type:'sync'}`: the hub doesn't know this session (for example after a hub restart). The plugin answers with `hello`
  and `usage`.
- `{type:'usage'}` and `{type:'commands'}`: the plugin posts that information.

### `POST /link/:chat/permission`

The body is the `classic.PermissionRequest` input: `tool`, `input`, `canAlways`. The hub records a `permission.ask` and
holds the request until one of these:

- The web app answers. The response is `{allow, always}`.
- The timeout passes (`permissionTimeoutSeconds`). The response is `{}`: the plugin leaves the decision to the
  terminal dialog, which stays open.
- The plugin closes the request because the dialog was answered in the terminal.

### `POST /link/:chat/show` and `GET /link/:chat/sight`

Claude's `map_show` and `map_view` tools, on the map of the chat's project.

- `show` takes `{parts?, wires?: [{from, to}], sheet?, level?, note?}`. Names are element ids, file or folder paths,
  or class or function names. The hub asks the engine where they stand (`states/<current>/point?name=…`), sends the
  stream's `show` to the app, and answers `{text, show}`: `text` tells Claude what was shown and what was not found.
  A bad request, or a map that cannot be drawn, answers 400 `{error}`.
- `sight` answers `{text, sight}`: what the app last said the person has in sight on the map, or that no map is open.

## Hub → claude

The hub types into the chat's tmux session: `load-buffer`, then `paste-buffer -p`, then `Enter`. It types the next
queued message only when the chat is connected and idle and no permission request is open. Escape interrupts a turn.
Shift+Tab (`BTab`) steps to the next permission mode, but only while the chat is connected and no question or permission
dialog is open, where the key would answer it. The Console sends only the keys on a fixed list.

Some commands are the hub's own and never typed in:

- `/model <name>` and `/effort <level>` (`default` for the user's own) set the chat's `model` or `effort`, then restart
  its claude with `--model` and `--effort`, resuming the conversation. Claude Code's own `/model` and `/effort` would
  save the value as the default of every session. While claude works or other messages wait, the command waits its turn
  in the queue; on a stopped chat it applies at the next start. Alone, either one only posts a `notice` saying what the
  chat runs on.
- `/login` and `/logout` are refused.

A chat created without a title is `New chat` until its first message that is not a slash command: its first line,
cut near 60 characters, becomes the title.

## Hub ↔ web app

All routes live under `/api`. Every request that changes something needs `X-CI: 1`, a JSON body and a same-origin
`Origin`.

| | |
| --- | --- |
| `GET /api/me` | `{login, limits}` |
| `GET /api/projects`, `GET /api/projects/:id` | projects with chat counts |
| `GET /api/projects/:id/chats?archived=1`, `POST` the same path | list, create `{title?, model?, effort?, permissionMode?}` (the app sends `{}`) |
| `GET /api/chats?archived=1` | every chat |
| `GET` and `PATCH /api/chats/:id` | a chat; change `{title?, verbose?}` (rename, or every step shown) |
| `GET /api/chats/:id/events?after=&last=` | stored events, oldest first |
| `GET /api/chats/:id/commands`, `GET /api/chats/:id/screen` | slash commands; the terminal's text |
| `POST /api/chats/:id/{send,unqueue,interrupt,keys,mode,start,stop,archive}` | `{text}`, `{index}`, `{}`, `{keys}`, `{}` (Shift+Tab), … |
| `POST /api/chats/:id/asks/:ask` | `{allow, always}` |
| `GET /api/usage?days=` | `{limits, days: [{day, projectPath, turns, …tokens}]}` |
| `GET /api/stream?chat=&after=` | server-sent events (below) |

### Maps

| | |
| --- | --- |
| `GET /api/projects/:id/map` | `{enabled, reason?, packages, scan, scannedAt, changed: {count, files}}` |
| `PATCH /api/projects/:id/map` | `{packages}`: what scans pass as `--package`; `[]` lets schematic find them |
| `POST /api/projects/:id/map/scan`, `POST /api/projects/:id/map/scan/stop` | start or stop the project's scan |
| `GET /api/projects/:id/map/states…`, `GET /api/projects/:id/map/compare…` | the sheets, as `schematic.api` answers them, from the engine |
| `PUT /api/projects/:id/map/sight`, `DELETE /api/projects/:id/map/sight` | what the person has in sight on the map: `{state, base, sheet, sheetTitle, level, selected, parts, flow}`; none once they leave it |

`scan` is the running scan or the last one: `{startedAt, finishedAt, ok, output}` (`finishedAt` and `ok` are null while
it runs). `changed` counts the code files written after the scan, and names the newest. A sheet request the engine
refuses answers its status with `{error, kind}`: `missing` (no scan yet), `unknown` (no such state, sheet or part),
`off` (schematic is not set up) or `failed`.

The hub asks the engine (`schematic engine --socket <run>/schematic.sock --until-eof`) with `GET /<path>?project=<path>`;
the project is always one the hub knows. `GET /results?project=` tells when the scan was written.

The stream sends:

- `chat` (`{chat}`) and `limits` (`{rateLimits, at}`), for every chat;
- `map` (`{projectPath, map}`) when a project's map changes: a scan starts, writes or ends, or its packages change;
- `show` (`{projectPath, show: {chatId, state, sheet, level, parts, wires, note, elements, at}}`) when a chat's Claude
  shows something on its project's map;
- with `chat=`, that chat's `event` messages (each with `id: seq`, so `Last-Event-ID` resumes) and its `delta`
  messages;
- `ready` once it has caught up, and a ping every 20 s.
