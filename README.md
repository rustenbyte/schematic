# claude-interface

A private web app for Claude Code on your own Mac, for the desktop and the phone. It has projects, with several separate
chats in each. Replies stream in, each edit shows as a diff, and permission requests are answered with a tap. Slash
commands such as `/clear` work, and the app shows your usage and subscription limits.

Every chat is an ordinary interactive `claude`, running in its own tmux session on your own subscription. There is no
API key and no Agent SDK. A small Claude Code plugin (`plugin/`, named `hub-link`) connects each chat to the hub.

```
browser (desktop, or phone over Tailscale)
   │  HTTPS: tailscale serve, tailnet only
   ▼
hub  127.0.0.1:4400        Node 24, no framework: REST + server-sent events, serves web/
   ▲  Unix socket ~/.claude-interface/run/link.sock (0600)
   │
tmux -L claude-interface   one session per chat: claude --plugin-dir plugin/ --session-id … (in the project folder)
   └─ hub-link plugin      streams turns, tool calls, diffs, permission requests and usage to the hub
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
  `tmux -L claude-interface attach -t ci-<chat id>` opens the same terminal on the Mac.
- **Screenshots** show in the chat. Whatever image a tool brought back (a screenshot from a browser or the screen, an
  image file Claude read) stays in sight under its step, even in a quiet chat, sized to fit; a click shows it full size
  (arrow keys go through several, Escape closes). Each chat's Claude knows this: asked for a screenshot, it reads the
  file so that you see it. The hub keeps the pictures in its database.
- **Files**: browse a project's code (read only) on its own page or in a chat's side panel. ⌘P goes to a file by name
  (`:12` for a line), ⇧⌘F searches the files, and each file Claude read or changed opens there from the chat.
- **Notifications**: turn them on per device (Settings on the phone's home page, the sidebar's foot on the Mac). When
  Claude finishes a turn, each device gets the chat's title and the start of the answer, and a tap opens the chat. None
  comes for a chat you are using right then: a window in front, showing it, with a key, click, touch or scroll in the
  last two minutes. A Mac left alone with the chat open lets the phone hear. A turn you interrupted, a subagent's, or
  one with more messages queued sends nothing. On the iPhone they need iOS 16.4 or later and the app added to the
  Home Screen.
- **Stopped chats** resume with `claude --resume`. Chats left idle for an hour are stopped to save memory, and your next
  message starts them again.

## Install

Requirements: macOS, Node 24.15 or later, tmux (`brew install tmux`) and Claude Code signed in with your subscription.

```sh
ops/install.sh
```

The script builds the web app, writes `~/.claude-interface/config.json` if it isn't there yet, and installs the hub as a
launchd agent (`com.claude-interface.hub`). The agent starts at login and restarts the hub if it stops. Open
<http://127.0.0.1:4400> on the Mac.

### On your phone

1. Connect the Mac to your tailnet with `tailscale up`. In the Tailscale admin console, turn on MagicDNS and HTTPS
   certificates.
2. Run `ops/tailscale-serve.sh`. It serves the hub at `https://<mac>.<tailnet>.ts.net` to your own devices only, and
   prints your login.
3. Add that login to `allowedLogins` in `~/.claude-interface/config.json`, then restart the hub:
   `launchctl kickstart -k gui/$(id -u)/com.claude-interface.hub`.
4. Open the address on your phone and add it to the Home Screen.
5. Open the app from the Home Screen and set Notifications to On. A first notification arrives at once.

So that it is always reachable, the Mac should never sleep (`sudo pmset -a sleep 0`), should start again after a power
cut (`sudo pmset -a autorestart 1`), and should log in automatically: the hub runs in your login session, where claude
finds your subscription in the Keychain.

## Settings

All settings live in `~/.claude-interface/config.json`. Everything is optional:

| Key | Default | |
| --- | --- | --- |
| `port` | `4400` | on 127.0.0.1 only |
| `roots` | `["~/dev/projects"]` | each git repository one level below a root is a project |
| `pinned` | `[]` | more project folders |
| `allowedLogins` | `[]` | Tailscale logins allowed in through Serve; when empty, the hub works only on the Mac itself |
| `idleStopMinutes` | `60` | stops idle chats; `0` never stops them |
| `permissionTimeoutSeconds` | `540` | how long a permission request waits for the app |
| `claudeBin`, `tmuxBin` | `~/.local/bin/claude`, `/opt/homebrew/bin/tmux` | |
| `schematicBin` | `~/dev/projects/schematic/.venv/bin/schematic` | `""` turns schematic off |
| `pushSubject` | `mailto:claude-interface@example.com` | the contact in each notification's VAPID signature, which push services ask for; a plain `mailto:` or `https:` URL |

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
- There is no telemetry and nothing loads from third parties. Data stays in `~/.claude-interface` (`hub.db` is SQLite).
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
CI_DATA_DIR=/tmp/ci-dev CI_PORT=4455 node hub/src/main.ts   # a second hub with its own data
```

`docs/protocol.md` describes the messages between the plugin, the hub and the web app.
