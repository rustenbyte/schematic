# Security

schematic runs commands on your computer as you: it starts Claude Code, and Claude edits files and runs programs. This
page says what keeps others out, and what it does not guard against.

**Reporting a problem.** Please do not open a public issue for it. Use [Report a
vulnerability](https://github.com/rustenbyte/schematic/security/advisories/new). This is a personal project, so there is
no promised response time, and only the newest `main` is looked after.

## What it does to stay private

- The hub listens on 127.0.0.1 only. Through `tailscale serve`, only your tailnet can reach it, and every request must
  carry a login listed in `allowedLogins`. Funnel requests, other proxies and unexpected Host headers are refused.
- Every request that changes something needs the `X-CI` header and a same-origin `Origin`. A web page you open elsewhere
  therefore can't send prompts to your chats. It can't make the hub read anything either: a read asked by a page
  elsewhere is refused.
- The plugin connects through a Unix socket that only your user can open. Each chat has its own secret, which never
  appears on a command line.
- On Windows, which has no such socket, the plugin, the engine and each workflow's terminal are reached on ports of
  127.0.0.1. Another program on the machine can open such a port, so each request must carry a secret: the chat's own
  for the plugin's link, and a token made at each start for the engine and for a terminal, which the hub hands over in
  the environment or on the standard input, never on a command line. A request that names a web page as its origin, or
  another host, is refused: a page you open cannot use them.
- Claude's markdown is sanitized: raw HTML shows as text, and images show as links, so a page never loads a remote URL
  by itself.
- The app's pages run the hub's own files and nothing else (a content security policy): script written into a page would
  not run, even if the sanitizing ever failed. On this origin such script could send prompts.
- Files open read only and only inside the project: the hub refuses a path that leaves it, by `..` or through a link.
  Opening one in its default app, or showing it in Finder or Explorer, is done for a page on the hub's own computer only
  (straight to 127.0.0.1, or through Tailscale Serve from one of its own addresses), and never runs a file: one that
  would run (a script, an executable) opens as text.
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
  source, in the app; Claude has no tool for it. What is in it shows first, and one that changed since is not installed.
  What cannot be looked into (not on GitHub) is not installed here either. A source you add is as good as whoever keeps
  it. The sources' lists are fetched from GitHub by Claude Code, at most once a day and only while you look at You could
  add.
- There is no telemetry, and the app loads nothing from third parties. Your chats go to Anthropic, as Claude Code always
  sends them; the hub adds no one else. Data stays in `~/.schematic` (`hub.db` is SQLite).
- GitHub is read by the hub, with `gh` as you are logged in, for a project with a GitHub remote. Popular, under Skills,
  asks it for public repositories and their stars, at most once a day and only while you look at it: the searches are
  the same for everyone and say nothing of you or your projects. New project asks it for your repositories, clones with `gh repo clone` and makes a private repository with `gh repo create`, the
  repository named as `owner/name` only (no other address or option reaches git), into a folder of a root. The app shows
  no pictures from GitHub (people are their initials), descriptions and comments go through the same sanitized markdown,
  and Open on GitHub is a plain link.
- Notifications leave the tailnet: the hub posts them to the push service of the device's browser (Apple's for the
  iPhone), which is the only way to wake a phone. Each is encrypted for that device alone (RFC 8291) and signed with the
  hub's own key (VAPID, kept in `hub.db`), so the push service carries the chat's title and the start of the answer
  without being able to read them. It does see when they are sent. The hub posts only to Apple's, Google's, Mozilla's
  and Microsoft's push services.

## What it trusts

The checks above keep out the internet, other people on your tailnet and the websites you visit. These are inside them,
and schematic does not guard against them:

- **Every program on the Mac.** The hub asks for no login on 127.0.0.1, so a program running as you, or as another
  account of the Mac, can use the API as the app does: answer a permission request, send a prompt, accept work. It can
  also give the hub any Tailscale login. Use schematic on a Mac that is yours alone.
- **Every device logged in to your tailnet as an allowed login.** An unlocked phone is a shell on the Mac: there is no
  second step. In Tailscale's admin console, turn on device approval, and let only your own devices reach the Mac on 443
  and 4410–4419 with an ACL.
- **A project's repository, in each worktree of it.** Claude Code asks whether to trust a folder before it works there,
  as its settings and hooks can run commands. In a workflow's own worktree the hub answers Yes for you: it made the
  worktree from the project you chose. The question for the project's own folder stays yours.
- **The code in a worktree, once its app runs.** A permission prompt guards a tool call of Claude's. The app Claude
  wrote is your code by then: it runs with your rights, reads your files and can reach the hub.
- **The disk.** `hub.db` holds every chat in plain text, with whatever a tool printed, and the notifications' key. Turn
  on FileVault.
