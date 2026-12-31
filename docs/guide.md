# Using schematic

What the app does and how to work with it. The app's own Help page says the same in short, with every key (`?` opens
it). How to install it, and every setting: [install.md](install.md). How it is built:
[architecture.md](architecture.md).

A **workflow** is one chat with Claude, in a git worktree and a branch of its own, with its own running app. A project's
**schema** is its architecture as drawn from the code: a C4 diagram, kept by scanning.

- [Workflows](#workflows): [their views](#the-views), [the worktree and branch](#the-worktree-and-branch),
  [projects](#new-projects)
- [The chat](#the-chat): [permissions](#permission-requests), [questions](#claudes-questions), [model and
  effort](#model-and-effort), [side chats](#side-chats)
- [Work to accept](#work-to-accept) and [chains of workflows](#chains-of-workflows)
- [The schema](#the-schema), [the app and Mark up](#the-app), [files](#files) and [GitHub](#github)
- [The phone](#the-phone), [notifications](#notifications) and [speech](#speech)

## Workflows

### Starting one

New workflow opens one at once, with nothing to fill in: its first message names it. Left with nothing sent and an empty
box, it goes again, with its claude, worktree and branch. Its first line stands for a moment, until the chat's own
claude has said the message in a few words (Haiku, through your subscription, as Claude Code names its sessions); those
words become the workflow's name and its branch's. The chat shows the model and effort it runs on, under the message
box: a click there opens a menu to change them, and so do `/model opus` or `/effort high` (or `default`), for that chat
alone. The hub restarts its claude with `--model` and `--effort`, and the conversation goes on. The app never types
Claude Code's own `/model` or `/effort` into a chat, because they would save the value as your default for every new
session.

### The views

The sidebar lists each project's workflows, nothing else. A workflow's top bar holds its views, **Chat · App · Schema ·
Files · GitHub** (⌥1–⌥5), and every view is the workflow's own: its app, its worktree's files, what its Claude shows.
Beside the chat the dock holds its side chats, changes and console; beside its other views, its chat. A project's page
has **Workflows · App · Schema · Files · GitHub**, its own, where asking about something starts a workflow. `]` shows or
hides the dock, `[` the sidebar, and `A` puts what is selected into the chat's box. On the phone, the views and the
dock's tabs are a row under the top bar.

### The worktree and branch

A new workflow in a git project works in its own worktree (`.claude/worktrees/<chat id>`, where `claude --worktree` puts
them) on its own branch. Workflows then work side by side without touching each other's files or the project's own
folder, and each one's work goes in as a pull request. **What a workflow builds on is chosen for its work.** The
worktree starts on the remote's default branch, and before changing anything Claude chooses the branch the work belongs
on, from what you ask and how the project is worked on: its release branches, the branch the project folder is on, where
recent pull requests went, the open milestones. It asks you only when that is not clear. The worktree then moves onto
that branch as fetched just then (`workflow_base`), the chat says which and why, and the pull request goes into it. The
branch takes the workflow's name (`chat/fix-the-toolbar`) and shows under its title, with the branch it builds on (`→
release/2.0`). The worktree shares the project's local Claude settings and copies what `.worktreeinclude` names (an
`.env`, say); dependencies are installed in it as needed. The workflow's Files view reads the worktree. Archiving a
workflow puts its worktree away if nothing would be lost, and its branch too when all of it is merged; opening the
workflow again brings the worktree back. **Select**, over a project's workflows (and the phone's), archives several at
once, and **Archive done** beside it every one whose work is accepted. Claude Code asks whether to trust each new
worktree: the hub answers Yes, as the worktree is the project's own, and says so in the chat.

### Stopped workflows

**Stopped workflows** resume with `claude --resume`. Workflows left idle for an hour are stopped to save memory (their
apps with them), and your next message starts them again.

### New projects

New project (on the Overview's projects, the phone's Projects, or the + beside Projects in the sidebar) clones one of
your repositories from GitHub, or makes one from scratch. **From GitHub** lists the repositories you can reach, pushed
to last first, to find by name; type `owner/name` or paste its address for any other, and one you have here already
opens instead. **From scratch** makes a git repository with a README and its first commit, on your own first branch
(`init.defaultBranch`, else `main`), and with **On GitHub too** a private repository of yours, pushed to, so that its
workflows have pull requests to put their work to you with. Either goes in a folder of its own named after it, in the
first of `roots` (or the one you pick where there are more), and opens once it is whole: it is made in a hidden folder
beside it first, so a clone half done never shows as a project and one that fails leaves nothing.

### A project's branches

The branch under a project's name is the one its folder has checked out; click it to look at another (the folder's own
or a remote's, fetched as the list opens). Its Schema and Files then show that branch as committed, read from git and
scanned for it once, without touching the folder. While another branch is shown, the folder can be switched to it: not
with changes not committed, nor for schematic's own folder, which the hub runs from.

### Menus and help

Right-click a workflow or a project in the sidebar, or a part of the schema (Shift+F10 or the menu key from the
keyboard). The ⋯ button on a workflow's chat has the same menu; a project's menu opens its views.

The app explains itself on its Help page (the sidebar, or the phone's Settings tab), keys included. `?` opens it at the
keys from anywhere.

## The chat

### What it shows

A turn shows your message, one line that says what Claude did ("3 commands · 2 files edited"), and its answer. Click the
line to see those steps. **Verbose mode** (the list button, the chat's menu or Ctrl+O) shows every step of the chat, its
earlier turns included. Each chat keeps its own setting, the same on every device, and every step stays stored either
way.

### Messages and slash commands

**Messages and slash commands** are typed into the chat's terminal, so Claude gets them exactly as if you had typed
them.

### Files to Claude

Paste a screenshot into the message box, drop files on the chat, or pick them with the paperclip (on a phone: a photo or
the camera). Each goes to the hub at once; the message names where it is, and Claude reads it without asking. Pictures
show under your message.

### Screenshots

**Screenshots** show in the chat. Whatever image a tool brought back (a screenshot from a browser or the screen, an
image file Claude read) stays in sight under its step, even in a quiet chat, sized to fit; a click shows it full size
(arrow keys go through several, Escape closes). Each chat's Claude knows this: asked for a screenshot, it reads the file
so that you see it. The hub keeps the pictures in its database.

### Permission requests

**Permission requests** appear in the app and in the terminal at once. Whichever you answer first wins. They wait for
you as long as it takes: until you answer, Claude stops or the turn ends.

### Claude's questions

**Claude's questions** (AskUserQuestion) are a form in the chat: pick an option for each question, several where it asks
for several, or type your own answer; Decline answers none. On the Mac, digits pick an option and Enter sends. The
terminal asks at the same time, and an answer given there shows in the chat. Each option comes with what speaks for it
(+) and against it (−): every chat's Claude is told to weigh its options that way, and to recommend one only on its
merits, never for being the least work.

### Permission modes

Shift+Tab in the message box steps through them as it does in the terminal (manual, accept edits, plan, auto…), and the
line under the box shows the mode the way the terminal's footer does. Click it, or tap it on the phone, for the next
mode. A chat keeps its mode when it is stopped and resumed.

### Model and effort

Every new workflow has its model and effort chosen from its first message: the line under the box says "Model: auto"
until then. Sonnet, through your subscription, says how demanding the work is, which takes a second or two, and the chat
says what was chosen and why. Small, exact work (a text, a colour, a name) runs on Sonnet at medium effort, ordinary
work on Opus at medium, hard work on Opus at high and the hardest at xhigh. A message that only names an issue (`Do
#12`) is judged by what the issue says, and a chain's step by its own issue or brief. Your defaults are for a message
that does not say what the work is, and for a workflow that begins with a slash command. It is chosen once, as a change
later costs the conversation its prompt cache. What you pick yourself goes first at any time, and until the first
message `auto` leaves it to that again. Fable is never chosen for you, as it can cost usage credits.

### Side chats

A conversation takes a turn, and you want to come back from it. Right-click a message or an answer and **branch off**
there (or on the line that ends a turn, or ⌥B from now): a side chat opens beside the main one, a second conversation
that starts with all that Claude knew at that point, while the main chat keeps its own. **Close side chat** has Claude
draft what came of it; you change that, and it goes back to the main chat as your message, with the files the side chat
edited. **Archive** puts one you do not need any more away without; those archived are folded away under the list, to be
read or restored. **Move this and what follows to a side chat**, on the message a detour began with, does it afterwards:
all of it leaves the main chat, whose Claude goes on as if it was never said, and is the side chat's, whole. A workflow
has as many open at once as you like, each with a claude of its own, all in the workflow's one worktree, and one that
needs you marks its workflow. Beside the other views, tabs choose which chat is docked. A side chat has none of its own,
puts no work to you to accept, and cannot go back to before a `/clear` or a summary of the conversation.

### The Console

**The Console** shows a chat's live terminal and has the keys its dialogs need, such as the folder trust question. `tmux
-L schematic attach -t ci-<chat id>` opens the same terminal on the Mac.

### Skills

Skills (in the sidebar, or the phone's Settings) sorts every skill Claude Code has by the moment you are in, before you
build, while you build, checking, shipping, with a plain line each on when to use it, an example, and Try it, which
opens a workflow with it in the box. It keeps itself: the list comes from your own workflows and Haiku writes the lines,
through your subscription, for what is new or changed. **You could add** shows plugins from Anthropic's list and from
repositories you add (`owner/name`): what is in one, and what of it runs on the Mac, shows before Install does.
**Popular** finds more: the repositories with plugins that got the most stars on GitHub in the last 30 days, each of
which you can add as a source. `/` in the message box lists the same lines.

## Work to accept

When a workflow's work is done, Claude pushes it, opens its pull request and puts it to you (`work_ready`): a card of
its own in the chat, and "Work to accept" in the sidebar and in a notification. The card holds Claude's summary, the
commits and files, the pull request's checks, the change on the schema (the work's branch compared with where it left
the branch it goes into) and what Claude showed you while finishing, the app included. **Accept changes** merges the
pull request at the commit you were shown and brings the project's folder up to date; **Send back** (N) tells Claude
what to change, as your own message. Claude never merges. Conflicts resolve themselves: work that conflicts with the
branch it goes into is not put to you, and where that branch moves on while a card waits, schematic has Claude merge it
in, resolve the conflicts and present the work again. Work on schematic itself goes live as it is accepted: the hub
rebuilds its web app where that changed and restarts where its own code did, and the card says when schematic runs it.
**Reload newest** (under Version) does the same for whatever is in the hub's folder, then reloads the app.

## Chains of workflows

A milestone's packages, planned already, run without you, each in a workflow of its own so each starts with a clean
context. A package starts once those it builds on are merged, and packages that do not need each other run at the same
time: with B and C after A, and D after both, B and C run side by side. **New chain** in the project's Workflows lists a
milestone's open issues on GitHub, questions left out, with what each comes after drawn beside them: take steps in or
out, change what one comes after, choose how many run at the same time and the branch (the one named after the
milestone, a release branch), and start it. A workflow asked to draft a chain of other work does so with `chain_plan`:
change that draft under Chains and start it, or discard it.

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
Its work is accepted once its pull request's checks pass (at once where the repository runs none; after 90 seconds where
it does and none start), and the package's issue closes as it is merged. The milestone stays open until you close it,
once the branch is released. The chain merges one step at a time: a step whose branch lacks what went in beside it
merges that in and checks the two together first, so packages that each pass alone do not break the branch together.
Failing checks and conflicts go back to the step. A step that ends its turn to wait on what it runs in the background (a
long gate) is woken by it, and the chain waits. A request auto mode leaves, or a step that stops without its work, waits
for you and notifies you, while the steps that do not need it go on; it goes on by itself once you answer in its
workflow, or accept its work there yourself.

A chain's ⋯ (or a right-click) archives it once it does not run: a draft, or one that is done or stopped. It is kept
under Archived, to be restored from there, and its workflows stay as they are. A draft can be discarded for good.

## The schema

Each project has a schema: its architecture as drawn by the map engine (`schematic/`, see its README). The engine reads
the code with the project's own tools (mypy, the TypeScript and Angular compilers, rust-analyzer) and draws every folder
as a sheet at the four C4 levels, with the HTTP routes, the call paths and the flows its tests take.

- **The schema is a view**, of each workflow and of the project, as the files are: the workflow's chat, the sheets, a
  part's details and the flows are in the dock beside the drawing. The whole app is drawn in Paper and Blueprint (the
  theme switch), set in Mona Sans.
- **You talk about the schema with Claude.** In the chat beside the schema, Claude shows you what it talks about with
  `map_show`: the schema opens the sheet that holds it, lights those parts and the calls between them, zooms to them on
  a large sheet, and shows what Claude says of them. With `map_view` Claude sees what you have in sight there and what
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
  the sheet, into the box of the workflow's chat (on the project's schema, a new workflow's), by the names those tools
  know. Your question follows.

The hub starts one `schematic engine` when a schema is first opened, and asks it for every project's sheets on a Unix
socket in its private run folder. The engine stops with the hub.

### Pointing

**Claude points, and sees what you point at**, on each view. It shows you parts of the schema (`map_show`), the lines of
a file it means (`files_show`), issues on GitHub (`github_show`) and elements of the app (`app_show`): the workflow's
view shows them at once if it is open, a dot marks it if not, and a card in the chat opens it. It asks what you have in
sight with `map_view`, `files_view`, `github_view` and `app_view`. It never switches the view.

## The app

The project's own app, running from the workflow's worktree, with its chat beside it. The hub runs what the project's
`.claude/launch.json` names (the file Claude Code's desktop app reads) in that worktree, so Claude's changes show as it
makes them: each server on a free port (`PORT`, and `PORT_<NAME>` for the others), dependencies installed first where a
worktree has none. Alt+click selects an element: Claude sees it with the Angular components it is in and their source
files, which open in the files or on the schema, and `A` asks about it. Claude opens pages, outlines elements and offers
CSS options to try on the page before it builds one. Console errors, failed requests and the servers' output are in the
Log, and Claude reads them too. On the phone, Select makes the next tap select.

**Mark up** (`M`) is for many changes at once, on the app itself. Put numbered notes on elements or on an area you drag,
move things, rewrite a text, draw with the pen or an arrow, and change what is selected under Properties, in a design
tool's words. One Send gives all of it to Claude as one message, with the elements each mark is about; a drawing goes
with a picture of the page, where the browser may take one. A move or a drawing is read as an idea of what you want, and
a value under Properties as exact.

### Several workflows in one app

A project's own App view runs the changes of the workflows you put in it together, committed or not, with their chats
beside it (`J` and `K` go through them). Each mark goes to the workflow you choose, or starts a new one, and one Send
gives each its own. Two that change the same lines cannot both be in it: the later one is left out, says with which it
conflicts, and can be shown instead. The branch in its toolbar puts it on any other of the remote's. It runs in a
worktree of its own and on free ports only, so no workflow's files or app are touched.

## Files

Browse a workflow's worktree (read only), as Claude changed it, with its chat beside it; a project's Files are its own
folder. ⌘P goes to a file by name (`:12` for a line), ⇧⌘F searches the files, and each file Claude read or changed opens
there from the chat. `A` asks the chat about the open file, at the line marked. Claude sees the file you have open and
the lines in sight, and marks the lines it shows you. On the computer the hub runs on, a file also opens in its default
app (a script opens as text, never run) and a file or folder shows in Finder or Explorer: beside the open file, in a
row's menu, and for the whole folder.

## GitHub

A project whose git remote is on GitHub has its planning as a view, with the workflow's chat beside it: its milestones
(how far each is, when due, what it holds), the board of its GitHub Project (a column for each Status) and its issues
and pull requests, to filter. Select one to have Claude see it; Enter shows it in full in the dock, `A` asks about it.
Drag a card to another column (or Shift+←/→) to change its Status, and set the milestone or close and reopen in the
dock: each change shows at once and goes to GitHub as you. Claude changes GitHub with `gh` in the chat, as any command,
and the view reads GitHub again when the turn ends. The hub reads it with your `gh`; people show as initials, and
nothing loads from GitHub.

## The phone

**On the phone**, a tab bar holds what the Mac's sidebar does: **Workflows** (what needs you, every workflow, and New
workflow), **Projects**, **Usage** and **Settings** (theme, notifications, voice, the hub's connection, Skills and the
help). A project and a workflow open over them, with a Back.

### Notifications

Turn them on per device (the phone's Settings tab, the sidebar's foot on the Mac). When Claude finishes a turn, each
device gets the workflow's title and the start of the answer, and a tap opens it. None comes for a workflow you are
using right then, at any of its views: a window in front, showing it, with a key, click, touch or scroll in the last two
minutes. A Mac left alone with the chat open lets the phone hear. A turn you interrupted, a subagent's, or one with more
messages queued sends nothing. On the iPhone they need iOS 16.4 or later and the app added to the Home Screen.

### Speech

The mic in the message box (hold or tap Ctrl+M on the Mac) turns what you say into text, in Dutch, and puts it where the
cursor was, to check before you send it. Whisper does this on the Mac itself (whisper.cpp with Metal, large-v3-turbo),
so the recording goes over your tailnet to the Mac and no further, and is never kept. It is told the project's name and
common code words, so that those come out as written. The mic shows once the Mac has whisper.cpp and its models: see
[Speech](install.md#speech). **Voice mode** (a workflow's menu, per device) makes it a conversation: what you say is
sent as soon as you stop, Claude is told it was spoken (the plugin adds that to the prompt, which reaches Claude
unchanged), and its answers are read aloud by the device's own Dutch voice, without code and tables. A permission
request or a question is announced. Pick the voice in Settings.
