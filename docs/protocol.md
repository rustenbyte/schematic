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
| `hello` | at session start, and on `sync` | `sessionId`, `state` |
| `state` | `session.state` | `state` (`busy`, `waiting` or `idle`), `waitingFor`? |
| `prompt` | `prompt.submit` | `text`, `origin` (`{kind:'composer'}` for typed text) |
| `turn.start` | a turn begins | `turnId`, `agentId`? |
| `delta` | streamed text, at most every 120 ms | `turnId`, `step`, `index`, `text`. Not stored |
| `text`, `thinking` | a block ends | `turnId`, `step`, `index`, `text`, `agentId`? |
| `tool` | before a tool runs | `id`, `tool`, `input`, `agentId`? |
| `tool.result` | after it runs | `id`, `tool`, `ok`, `text`, `filePath`?, `kind`? (`create`, `edit` or `overwrite`), `patch`? (structured hunks, up to 800 lines), `content`? (a new file), `truncated`? |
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

## Hub → claude

The hub types into the chat's tmux session: `load-buffer`, then `paste-buffer -p`, then `Enter`. It types the next
queued message only when the chat is connected and idle and no permission request is open. Escape interrupts a turn.
The Console sends only the keys on a fixed list.

## Hub ↔ web app

All routes live under `/api`. Every request that changes something needs `X-CI: 1`, a JSON body and a same-origin
`Origin`.

| | |
| --- | --- |
| `GET /api/me` | `{login, limits}` |
| `GET /api/projects`, `GET /api/projects/:id` | projects with chat counts |
| `GET /api/projects/:id/chats?archived=1`, `POST` the same path | list, create `{title?, model?, permissionMode?}` |
| `GET /api/chats?archived=1` | every chat |
| `GET` and `PATCH /api/chats/:id` | a chat; change `{title?, verbose?}` (rename, or every step shown) |
| `GET /api/chats/:id/events?after=&last=` | stored events, oldest first |
| `GET /api/chats/:id/commands`, `GET /api/chats/:id/screen` | slash commands; the terminal's text |
| `POST /api/chats/:id/{send,unqueue,interrupt,keys,start,stop,archive}` | `{text}`, `{index}`, `{}`, `{keys}`, … |
| `POST /api/chats/:id/asks/:ask` | `{allow, always}` |
| `GET /api/usage?days=` | `{limits, days: [{day, projectPath, turns, …tokens}]}` |
| `GET /api/stream?chat=&after=` | server-sent events (below) |

### Maps

| | |
| --- | --- |
| `GET /api/projects/:id/map` | `{enabled, reason?, packages, scan, scannedAt, changed: {count, files}}` |
| `PATCH /api/projects/:id/map` | `{packages}`: what scans pass as `--package`; `[]` lets schematic find them |
| `POST /api/projects/:id/map/scan`, `POST /api/projects/:id/map/scan/stop` | start or stop the project's scan |
| `GET /api/projects/:id/map/states…`, `GET /api/projects/:id/map/compare…` | what `schematic serve` answers below `/api/`, from the engine |

`scan` is the running scan or the last one: `{startedAt, finishedAt, ok, output}` (`finishedAt` and `ok` are null while
it runs). `changed` counts the code files written after the scan, and names the newest. A sheet request the engine
refuses answers its status with `{error, kind}`: `missing` (no scan yet), `unknown` (no such state, sheet or part),
`off` (schematic is not set up) or `failed`.

The hub asks the engine (`schematic engine --socket <run>/schematic.sock --until-eof`) with `GET /<path>?project=<path>`;
the project is always one the hub knows. `GET /results?project=` tells when the scan was written.

The stream sends:

- `chat` (`{chat}`) and `limits` (`{rateLimits, at}`), for every chat;
- `map` (`{projectPath, map}`) when a project's map changes: a scan starts, writes or ends, or its packages change;
- with `chat=`, that chat's `event` messages (each with `id: seq`, so `Last-Event-ID` resumes) and its `delta`
  messages;
- `ready` once it has caught up, and a ping every 20 s.
