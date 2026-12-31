# Architecture

How schematic fits together, and why it is built this way. What each file does is in [CLAUDE.md](../CLAUDE.md), which
Claude reads before it works here; the messages between the parts are in [protocol.md](protocol.md).

## The parts

```
browser (desktop, or phone over Tailscale)
   │  HTTPS: tailscale serve, your tailnet only
   ▼
hub  127.0.0.1:4400        Node 24: REST and server-sent events, serves web/
   ▲  Unix socket ~/.schematic/run/link.sock (0600)
   │
tmux -L schematic          one session per chat: claude --plugin-dir plugin/ …, in the workflow's worktree
   └─ hub-link plugin      streams turns, tool calls, diffs, permission requests and usage to the hub

hub ─ Unix socket ~/.schematic/run/schematic.sock (0600)
   └─ schematic engine     Python (schematic/): the sheets of every project's schema, from its last scan

hub ─ 127.0.0.1:4410…4419  a port of its own for each running app (the project's .claude/launch.json), framed by the web app
   └─ dev servers          run in the workflow's worktree, stopped with it
```

The hub is the only part that keeps anything: `~/.schematic/hub.db`, in SQLite. The plugin, the web app and the engine
can each go away and come back without losing a chat. The chats outlive the hub too: they run in tmux, and a hub that
starts again finds them there.

## One message, from the box to the answer

1. The web app posts the message. The hub pastes it into the chat's terminal, as if you typed it.
2. Claude Code tells the plugin what happens: the turn began, a block of text, a tool call with its diff. The plugin
   posts each to the hub.
3. The hub stores each event and passes it on over the one event stream every open page has. The page turns events
   into what you see (`web/src/app/chat-model.ts`), and so does a page opened later, from the stored ones.
4. A permission request takes the same way, and waits: the app and the terminal both ask, and the first answer counts.

## Inside the hub

The hub's modules stand in layers. Each uses only those below it:

| Layer | Modules | |
| --- | --- | --- |
| Start | `main` | builds everything once and connects it |
| Web | `web` | the REST API, the event stream and the web app's files |
| Composed | `app-proxy`, `together`, `plugins`, `popular` | what needs several features at once |
| Features | `accept`, `apps`, `chains`, `github`, `link`, `push`, `sides`, `skills` | one capability each |
| Chats | `chats` | a chat's life: its claude, its queue, its requests, its events |
| Ground | `store`, `worktrees`, `tmux`, `projects`, `files`, `maps`, `config`, `auth` and others | know nothing of chats |

There is one known exception: `UserError`, the error whose words are meant for the person, is defined in `chats`, and
modules of the ground layer take it from there.

## Decisions

**The real `claude`, in a terminal.** A chat is the unmodified, interactive Claude Code, driven through its terminal and
heard through a plugin. That keeps it on your own subscription and login, and gives you all of Claude Code: slash
commands, skills, hooks, your own settings. The price is that the hub has to read a few of its dialogs from the screen.

**A worktree for every workflow.** Several Claudes in one folder overwrite each other. In worktrees they share the
repository and nothing else, and each piece of work ends as a pull request.

**A person accepts, never Claude.** Finished work passes one gate (`accept.ts`). It checks that the work is committed,
pushed and free of conflicts, and it merges only the exact commit you were shown.

**The schema comes from compilers.** The engine asks the project's own type checkers what calls what, so the drawing
has no guesses in it, and none of it needs a model.

**Claude offers, and never switches.** Claude can show you a file, a part of the schema or a page of the app. The view
marks that something is there, and you decide when to look.

**An origin for every app.** The app Claude is building is shown inside schematic, so it must not be able to reach the
hub, which can run commands. Each app has a port of its own, and the hub refuses every other origin.

**Few dependencies.** The hub has none at run time: Node brings the HTTP server, SQLite and TypeScript support. What is
not there needs no updating and cannot be compromised.

## What is not right yet

- The hub, the plugin and the web app each write down the types they share by hand, and they drift.
- There is no version number, and the database does not know which version it is at.
- `map-page.ts`, `github-page.ts`, `app-page.ts` and `apps.ts` do several jobs each.
- What a chat says while the hub restarts does not reach the app. Claude itself still has it.
- There is no test that runs the whole of it, from the browser to a chat.
