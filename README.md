<img src="web/public/icons/icon-192x192.png" alt="" width="64">

# schematic

**A workbench for Claude Code: many chats side by side, each with its own branch and running app, beside a drawing of
your architecture.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-dark.webp">
  <img src="docs/images/app-light.webp" alt="A workflow in schematic: the app it is building runs in the middle, with two notes pinned on it, and the chat with Claude beside it.">
</picture>

Working with Claude Code in a terminal means reading a lot of text to find the few lines that matter, and losing the
thread once several things run at once. schematic shows the few lines, and gives each piece of work a place of its own.

- **A workflow per piece of work.** Each is a chat with its own context, git worktree, branch and running app, so
  several run at once without touching each other.
- **You decide, Claude does the rest.** Claude opens the pull request and puts the work to you with what changed and
  how it was checked. You accept it or send it back.
- **The architecture is in sight.** A project's schema is a C4 diagram drawn from the code itself. Claude points at it
  while you talk, walks its plans on it, and shows there what a change touched.
- **Point instead of describing.** Pin notes on the running app, select an element, draw an arrow: Claude gets exactly
  that element, and in an Angular app its component and source file too.
- **On your phone too.** Answer a question, review work or start something new from anywhere, over your own Tailscale
  network.

Every chat is the ordinary `claude`, unmodified, in a terminal on your own machine and your own subscription. There is
no API key, no Agent SDK and no telemetry.

> [!NOTE]
> This is a personal tool, used every day by the person who makes it, and public so that you can see how it works. It
> is not packaged for others yet: it can be installed, on a Mac above all, but expect rough edges.
>
> It runs commands on your computer as you. Read [what it trusts](SECURITY.md#what-it-trusts) before you try it.

## A closer look

### The schema

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/schema-dark.webp">
  <img src="docs/images/schema-light.webp" alt="schematic's own schema: the components of its file browser, the services they use and every call between them, drawn as a blueprint.">
</picture>

This is schematic's own file browser, as schematic draws it. The engine reads Python, TypeScript, Angular
and Rust with the project's own compilers, so every wire is a call that is really there. Compare two commits, and what
was added, changed and removed shows in green, amber and red.

### Questions and work to accept

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/question-dark.webp">
  <img src="docs/images/question-light.webp" alt="A question of Claude's with four options, each with its pros and cons.">
</picture>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/accept-dark.webp">
  <img src="docs/images/accept-light.webp" alt="Finished work to accept: a summary, the pull request, the parts of the schema it changed, and what Claude showed.">
</picture>
</td>
</tr>
<tr>
<td valign="top">Claude weighs its options for you: what speaks for each and what against it.</td>
<td valign="top">Finished work comes with its summary, its pull request and the change on the schema.</td>
</tr>
</table>

### On the phone

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.webp">
  <img src="docs/images/phone-light.webp" width="300" alt="schematic on a phone: what needs you first, then every workflow with its state.">
</picture>

There is more: chains of workflows that work through a milestone unattended, side chats, the project's GitHub board and
files, usage statistics, dictation. The [guide](docs/guide.md) has all of it.

## How it works

```
browser (desktop, or phone over Tailscale)
   │  REST and server-sent events
   ▼
hub             Node 24, no framework and no runtime dependencies; SQLite
   ├─ tmux       one session per chat, running claude with our plugin, which streams the chat to the hub
   ├─ engine     Python: scans a project and draws its schema
   └─ dev servers  each workflow's running app, on an origin of its own
```

| Part | What it is | Built with |
| --- | --- | --- |
| [`hub/`](hub) | the server: chats, worktrees, apps, GitHub, the gate for finished work | TypeScript run by Node as it is, `node:http`, `node:sqlite` |
| [`web/`](web) | the web app, for the desktop and the phone | Angular 22: signals, zoneless, standalone components |
| [`plugin/`](plugin) | the Claude Code plugin that connects a chat to the hub | TypeScript |
| [`schematic/`](schematic) | the engine that reads code and draws the schema | Python 3.15, strict mypy |

[docs/architecture.md](docs/architecture.md) tells how it fits together and why it is built this way.

schematic is made with itself. Claude Code writes nearly all of the code in its workflows, and a person decides what is
built and accepts each change: the [pull requests](https://github.com/rustenbyte/schematic/pulls?q=is%3Apr+is%3Amerged)
show how that goes.

## Try it

On a Mac with Apple silicon, with [Claude Code](https://code.claude.com/docs) signed in:

```sh
brew install node tmux uv gh
git clone https://github.com/rustenbyte/schematic.git
cd schematic && ops/install.sh
```

Then open <http://127.0.0.1:4400>. [docs/install.md](docs/install.md) has the requirements, Windows, the phone, updating,
removing it and every setting.

## Documentation

- [Guide](docs/guide.md): what the app does and how to work with it
- [Install](docs/install.md): setting it up, updating and settings
- [Architecture](docs/architecture.md): the parts, and the reasons behind them
- [Protocol](docs/protocol.md): the messages between the plugin, the hub and the web app
- [Security](SECURITY.md): what it protects against and what it trusts
- [Contributing](CONTRIBUTING.md): running it for development, and the checks

## License

[MIT](LICENSE). schematic is an independent project, not made or endorsed by Anthropic.
