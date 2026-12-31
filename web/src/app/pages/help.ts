import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { SidebarToggle } from '../sidebar-toggle';

/** A section of the help, as its contents list it. */
export const SECTIONS: readonly { id: string; title: string }[] = [
  { id: 'start', title: 'Getting started' },
  { id: 'workflows', title: 'Workflows' },
  { id: 'chats', title: 'The chat' },
  { id: 'side-chats', title: 'Side chats' },
  { id: 'answers', title: 'Answering Claude' },
  { id: 'skills', title: 'Skills' },
  { id: 'speech', title: 'Speaking instead of typing' },
  { id: 'workbench', title: 'The workbench' },
  { id: 'panels', title: 'Changes, Console and Files' },
  { id: 'schema', title: 'The schema' },
  { id: 'github', title: 'GitHub' },
  { id: 'app', title: 'The app' },
  { id: 'menus', title: 'Menus' },
  { id: 'notifications', title: 'Notifications' },
  { id: 'phone', title: 'On the phone' },
  { id: 'keys', title: 'Keyboard shortcuts' },
  { id: 'settings', title: 'Settings and privacy' },
];

/** One shortcut: the keys that do it (any one of them), and what it does. */
export type Shortcut = { readonly keys: readonly string[]; readonly what: string };

/** Every key the app answers, by where it works. ⌘ is Ctrl away from the Mac. */
export const SHORTCUTS: readonly { title: string; rows: readonly Shortcut[] }[] = [
  {
    title: 'Anywhere',
    rows: [
      { keys: ['⌘K'], what: 'Find a project or workflow, in the sidebar' },
      { keys: ['?'], what: 'This help, at its keys' },
      { keys: ['['], what: 'Fold the sidebar away, or show it again' },
      { keys: [']'], what: 'Show or hide the dock beside the view in the middle; ⌥] does while typing too' },
      { keys: ['⌥1–⌥5'], what: 'The views of a workflow (Chat, App, Schema, Files, GitHub) or of a project, in the order of its top bar; while typing too' },
      { keys: ['Right-click', 'Shift+F10', 'Menu key'], what: 'The menu of a workflow, a project, a message or an answer in the main chat (right-click), a side chat in its list, a file or folder in the files, a part of the schema, or what Claude showed you on the app' },
      { keys: ['Shift+right-click'], what: 'The browser’s own menu instead' },
    ],
  },
  {
    title: 'In a menu',
    rows: [
      { keys: ['↑', '↓'], what: 'Move through it' },
      { keys: ['Home', 'End'], what: 'The first or the last item' },
      { keys: ['Enter'], what: 'Do it' },
      { keys: ['Esc', 'Tab'], what: 'Close it' },
    ],
  },
  {
    title: 'New project',
    rows: [
      { keys: ['↑', '↓', 'Ctrl+N', 'Ctrl+P'], what: 'Choose a repository, From GitHub' },
      { keys: ['Enter'], what: 'Clone it, or open it where it is here already; From scratch, create the project' },
      { keys: ['Esc'], what: 'Close it: a project being made still is' },
    ],
  },
  {
    title: 'Selecting workflows',
    rows: [
      { keys: ['Space'], what: 'Tick the workflow in focus, or untick it' },
      { keys: ['↑', '↓'], what: 'The workflow above or below' },
      { keys: ['Shift+click'], what: 'Tick every workflow from the one ticked last to this one' },
      { keys: ['⌘A'], what: 'Tick them all' },
      { keys: ['Esc'], what: 'Stop selecting' },
    ],
  },
  {
    title: 'New chain',
    rows: [
      { keys: ['⌘Enter', 'Ctrl+Enter'], what: 'Start the chain: its first package starts in a workflow of its own' },
      { keys: ['Alt+↑', 'Alt+↓'], what: 'Move the step in focus up or down' },
      { keys: ['Space'], what: 'Take the step in focus in, or leave it out' },
      { keys: ['Esc'], what: 'Close it' },
    ],
  },
  {
    title: 'In a chat',
    rows: [
      { keys: ['Enter'], what: 'Send, or queue it while Claude works; in an empty box, stop Claude and send what is queued now' },
      { keys: ['Shift+Enter'], what: 'A new line' },
      { keys: ['Esc'], what: 'Stop Claude; while dictating, drop the recording; while an answer is read aloud, stop reading' },
      { keys: ['Shift+Tab'], what: 'The next permission mode, in the message box' },
      { keys: ['/'], what: 'Skills and commands, each with when to use it, at the start of a message: ↑ ↓ choose, Tab completes, Esc hides them; the last row opens Skills' },
      { keys: ['⌘V'], what: 'In the message box, a screenshot or files copied are attached to the message; text pastes as text. In Marks, where the browser takes no picture, a screenshot goes with the marks' },
      { keys: ['⌥B'], what: 'Branch a side chat off the main chat, from now; while typing too' },
      { keys: ['Ctrl+O'], what: 'Verbose mode on or off' },
      { keys: ['Ctrl+M'], what: 'Dictate into the message box (in voice mode: speak to Claude): hold it while you talk, or tap it to start and again (or Enter) to stop. Esc cancels' },
      { keys: ['Y', 'A', 'N'], what: 'Allow, always allow, or deny the newest permission request, while the message box is empty' },
      { keys: ['1–9'], what: 'Pick an option of Claude’s question, while the message box is empty; the number after the last option types your own. Enter sends' },
      { keys: ['Y', 'N'], what: 'Approve Claude’s plan, or keep planning: N opens a note for Claude, Enter sends it back, Esc cancels' },
      { keys: ['N'], what: 'Send back the work Claude put to you, with what to change: Enter sends it, Esc cancels. Accept changes has no key' },
      { keys: ['⌘P'], what: 'Go to a file, in the Files view' },
      { keys: ['⇧⌘F'], what: 'Search the workflow’s files' },
      { keys: ['←', '→'], what: 'The screenshots shown full size, one by one. Esc closes them' },
    ],
  },
  {
    title: 'Closing a side chat',
    rows: [
      { keys: ['⌘Enter', 'Ctrl+Enter'], what: 'Bring the conclusion back to the main chat, and close the side chat' },
      { keys: ['Esc'], what: 'Keep going in it: your conclusion stays while nothing more is said there' },
    ],
  },
  {
    title: 'Files',
    rows: [
      { keys: ['⌘P'], what: 'Go to file: part of its name, and :12 for line 12' },
      { keys: ['↑', '↓', 'Ctrl+N', 'Ctrl+P'], what: 'Choose in Go to file; Enter opens, Esc closes' },
      { keys: ['⇧⌘F'], what: 'Search in the files' },
      { keys: ['↑', '↓'], what: 'Move through the tree' },
      { keys: ['→'], what: 'Open a folder' },
      { keys: ['←'], what: 'Close a folder, or go to the folder it is in' },
      { keys: ['Enter', 'Space'], what: 'Open a file' },
      { keys: ['Shift+F10', 'Menu key'], what: 'On the computer schematic runs on: open the file in its default app, or show it in Finder or Explorer' },
      { keys: ['A'], what: 'Ask the workflow’s chat about the open file, at the line marked; on a project, start a workflow about it' },
    ],
  },
  {
    title: 'On the schema',
    rows: [
      { keys: ['Click', 'Enter'], what: 'Select a part or a wire; Details shows it' },
      { keys: ['A'], what: 'Ask the workflow’s chat about what is selected; on a project, start a workflow about it' },
      { keys: ['Backspace'], what: 'The sheet of the folder above' },
      { keys: ['Esc'], what: 'Clear the selection' },
      { keys: ['Scroll', 'Pinch'], what: 'Zoom; drag to move the sheet' },
    ],
  },
  {
    title: 'On GitHub',
    rows: [
      { keys: ['↑', '↓'], what: 'The next or previous issue in the list, or in the board’s column' },
      { keys: ['←', '→'], what: 'The next column of the board, or the next milestone' },
      { keys: ['Shift+←', 'Shift+→'], what: 'Move the selected card to the Status before or after, on GitHub' },
      { keys: ['Enter', 'Double-click'], what: 'The selected issue or pull request in full, in the dock' },
      { keys: ['A'], what: 'Ask the workflow’s chat about the selected issue or pull request; on a project, start a workflow about it' },
      { keys: ['/'], what: 'Filter: words, a label, a person, or #12' },
      { keys: ['Esc'], what: 'Clear the selection; in the filter, clear it' },
    ],
  },
  {
    title: 'On the app',
    rows: [
      { keys: ['Alt+hover'], what: 'Outline an element of the app, with the component it is in' },
      { keys: ['Alt+click'], what: 'Select it: Claude sees it, and Element shows its components and their files' },
      { keys: ['A'], what: 'Ask the workflow’s chat about the selected element' },
      { keys: ['J', 'K'], what: 'On a project’s own app: the chat of the next workflow in it, or of the one before' },
      { keys: ['⌥F'], what: 'Full screen: the app takes the whole window, or gives it back; while the app has the keyboard and while typing too' },
      { keys: ['⌥]', '⌥M', '⌥1–⌥5'], what: 'The dock, Mark up and the views, while the app has the keyboard: once you click in it, the keys without ⌥ are its own' },
      { keys: ['Esc'], what: 'Clear the selection' },
    ],
  },
  {
    title: 'Mark up, on the app',
    rows: [
      { keys: ['M'], what: 'Mark up on or off' },
      { keys: ['V'], what: 'Select: click an element, Shift+click adds one; drag it to move it, its handles to resize it; double-click a text to rewrite it' },
      { keys: ['C'], what: 'Note: click an element or drag an area, and say what should change' },
      { keys: ['T'], what: 'Text: click a text and rewrite it in place' },
      { keys: ['P'], what: 'Pen: draw on the page' },
      { keys: ['L'], what: 'Arrow: drag from one thing to another' },
      { keys: ['←', '→', '↑', '↓'], what: 'Nudge what is selected a pixel; with Shift, ten' },
      { keys: ['⌥↑', '⌥↓'], what: 'Select its parent, or back down' },
      { keys: ['Enter'], what: 'A note on what is selected; in the note, keep it' },
      { keys: ['⌘Enter'], what: 'Send the marks to the workflow’s chat, as one message; on a project’s own app, each to the workflow it is for' },
      { keys: ['⌘Z', '⇧⌘Z'], what: 'Undo, redo' },
      { keys: ['Backspace'], what: 'Remove the chosen mark, and what it changed' },
      { keys: ['Esc'], what: 'Step back: the note, the selection, the tool, Mark up' },
    ],
  },
];

/** The app's help: how it works and every key, for the desktop and the phone. `?` opens it at the keys. */
@Component({
  selector: 'app-help',
  imports: [RouterLink, Icon, SidebarToggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (!layout.wide()) {
        <a class="icon-btn" routerLink="/settings" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
      }
      <span class="title" [class.pad]="layout.wide()">Help</span>
    </header>
    <main class="page help">
      <nav class="contents" aria-label="On this page">
        <span class="contents-title">On this page</span>
        @for (section of sections; track section.id) {
          <a
            [routerLink]="[]"
            [fragment]="section.id"
            [class.current]="current() === section.id"
            [attr.aria-current]="current() === section.id ? 'location' : null"
            (click)="scrollTo(section.id)"
            >{{ section.title }}</a
          >
        }
      </nav>

      <article class="doc">
        <div class="page-head">
          <div>
            <h1>Help</h1>
            <p>How schematic works, and its keys. Press <kbd>?</kbd> anywhere to come back to the keys.</p>
          </div>
        </div>

        <section id="start" aria-labelledby="start-title">
          <h2 id="start-title">Getting started</h2>
          <p>
            schematic runs Claude Code on your Mac, and you use it from the Mac or your phone. Each <strong>project</strong> is a git repository in one
            of the folders the hub looks in (<code>roots</code> in its settings, <code>~/dev/projects</code> unless you change it). You work on a
            project in <strong>workflows</strong>, and each project has a <strong>schema</strong>: its architecture, drawn.
          </p>
          <ul>
            <li>
              <strong>A new project</strong>: New project on the Overview (Projects on the phone), or the <app-icon class="inline" name="plus" [size]="13" />
              beside Projects in the sidebar. <strong>From GitHub</strong> lists your repositories, to find by name: Enter clones the one chosen (type
              <code>owner/name</code> or paste its address for another), and one you have here already opens. <strong>From scratch</strong> makes a
              repository with a README, committed, and with On GitHub too a private repository of yours, so its workflows have pull requests to put
              their work to you with. It goes in a folder named after it in <code>~/dev/projects</code> (the first of <code>roots</code>), and opens
              once it is made; close the window meanwhile and it still is.
            </li>
            <li>
              <strong>A new workflow</strong>: the <app-icon class="inline" name="plus" [size]="13" /> beside a project in the sidebar, or New workflow
              on the project's page or the Overview (which asks for the project). It opens at once; your first message names it.
              Leave it with nothing sent and nothing in its box, and it goes again.
            </li>
            <li>
              Every workflow's chat is an ordinary <code>claude</code> in its own terminal on the Mac, on your own subscription. What you send reaches
              it as if you had typed it there.
            </li>
            <li><strong>Overview</strong> shows what needs you, the latest workflows and every project. <strong>Usage</strong> shows your subscription limits
              and where they go at this pace, and what the last 7, 30 or 90 days add up to, of every project or one: output, turns and Claude's time by day, model,
              project, workflow and hour of the week. Point at a day or an hour (on the phone, tap it) to read it out.</li>
            <li>
              The projects are in your own order once you set one: drag a project's card to another place on the Overview, or choose Move earlier or
              Move later in its menu (right-click it, or the menu key), there or in the sidebar. The order is the same everywhere and on every device;
              a project you have not placed comes after the others, the busiest first.
            </li>
          </ul>
        </section>

        <section id="workflows" aria-labelledby="workflows-title">
          <h2 id="workflows-title">Workflows</h2>
          <p>
            A workflow is one piece of work on a project: a chat with Claude, in a git <strong>worktree</strong> of its own on a branch of its own
            (<code>chat/…</code>), with its own running <strong>app</strong>. Before it changes anything, Claude chooses the branch the work builds on
            from what you ask (a release branch for that release's work, say), asking you only when that is not clear; the chat says which and why, and the
            title bar shows it after the workflow's branch (<code>→ release/2.0</code>). Claude commits there and opens a pull request into that branch;
            the project's own folder is not touched. On GitHub, Claude puts the finished work to you to accept.
          </p>
          <ul>
            <li>
              The sidebar lists each project's workflows. A <app-icon class="inline" name="monitor" [size]="13" /> on a row says its app is running.
              A workflow opens at the view you left it at.
            </li>
            <li>
              Its <strong>views</strong> are in its top bar: <strong>Chat</strong>, <strong>App</strong>, <strong>Schema</strong>,
              <strong>Files</strong> (its worktree's) and <strong>GitHub</strong> (with a GitHub remote). <kbd>⌥1</kbd> to <kbd>⌥5</kbd> switch
              between them, also while you write. A dot on a view says Claude showed you something there that you have not seen yet.
            </li>
            <li>
              A <strong>project</strong>'s page has views too: its <strong>Workflows</strong>, its own <strong>App</strong> (several workflows'
              changes together, see <a routerLink="/help" fragment="app">The app</a>), and its own Schema, Files (the project's folder) and
              GitHub, to look around without a workflow. Asking about something there starts a workflow about it.
            </li>
            <li>
              The <app-icon class="inline" name="branch" [size]="13" /> <strong>branch</strong> under a project's name in its top bar is the one
              its folder has checked out. Click it to look at another: the folder's own branches and each remote's, fetched as the list opens.
              The project's Schema and Files then show that branch as committed (its schema scanned for it once), and the top bar says which
              branch the folder is on; nothing in the folder changes. Choose the folder's own branch to go back to it. While another branch is
              shown, <strong>Switch the folder to</strong> it checks it out in the folder, as its own branch of that name: not while the folder has
              changes not committed, a workflow works in it, or the schema is being scanned, and never for schematic's own folder, which the hub
              runs from. A new workflow still builds on the branch its chat calls for.
            </li>
            <li>
              A <strong>chain</strong> does a milestone's packages, planned already, each in a workflow of its own (a fresh context), onto one
              branch, a release branch say, without you. A package starts once those it comes after are merged, and packages that do not need each
              other run at the same time. <strong>New chain</strong>, beside New workflow on the project's Workflows, makes one: choose a milestone on
              GitHub, and its open issues are listed as the steps, questions left out, with lines drawn from each to what comes after it. Take steps
              in or out, move them, click what a step comes after to change it, choose how many run <strong>at the same time</strong> and the branch
              (the one named after the milestone, else main), and <strong>Start chain</strong>: it shows under <strong>Chains</strong>. A step marked
              <em>not done, and not before it</em> comes after a package left out or later.
            </li>
            <li>
              A package says <strong>what it comes after</strong> on a line of its issue: <code>After: m4-b1, m4-k1</code> (or <code>#12</code>)
              names the packages it builds on, <code>After: nothing</code> starts it at once, and <code>After: every other package</code> puts it
              last. GitHub's own blocked by counts too. One that says nothing runs after the step before it. Claude knows this when it plans a
              milestone's packages: ask it which can run side by side.
            </li>
            <li>
              Each step of a chain starts on its branch as it stands, in auto mode, told its brief (a package: do its issue as it says), what the steps
              before it did and which run beside it. Its questions take the option Claude recommends and its plan is approved; its work is accepted
              once its pull request's checks pass, one step at a time, and the package's issue closes as it is merged; the milestone is yours to
              close, once the branch is released. Where the repository runs no checks it is accepted at once; where it does and none have started,
              the step says <strong>Accepted in about a minute</strong>, and goes in then unless some start. A step whose branch lacks what went in beside it merges that in and checks
              again first; failing checks or conflicts go back to it. A step that waits on what it runs in the background, a long gate say, is woken
              by it, and the chain waits.
            </li>
            <li>
              Anything else a step asks waits for you, and a step that stops without its work pauses: you are notified, the steps that do not need it
              go on, and it goes on by itself as you answer in its workflow or accept its work there yourself. <strong>Resume paused steps</strong>
              tells it to go on as it is. <strong>Pause</strong> keeps the whole chain paused until you <strong>Resume</strong> it, whatever its
              steps do, though work you accept still counts; <strong>Stop</strong> leaves the steps at work as workflows of their own. Ask Claude in
              a workflow to draft a chain of other work, and its draft shows under Chains too: change its title, goal, steps and their order, and
              <strong>Start chain</strong> or <strong>Discard</strong> it.
            </li>
            <li>
              To get a chain out of the way, choose <strong>Archive</strong> from its <app-icon class="inline" name="more" [size]="13" /> or by
              right-clicking it: a draft, or one that is done or stopped (<strong>Stop</strong> a running one first). It is kept under Archived on
              the project's page, where the same menu has <strong>Restore</strong>; its workflows are not touched.
              <strong>Discard draft</strong> takes a draft away for good.
            </li>
            <li>
              <strong>Rename</strong> a workflow by clicking its title in the top bar, or from its menu. <strong>Archive</strong> stops its Claude
              and its app, puts its worktree away if nothing would be lost, and keeps its history under Archived on the project's page; opening
              it or sending it a message brings it back.
            </li>
            <li>
              Over the workflows on the project's page (on a phone, in Workflows too, for every project), <strong>Archive … done</strong> archives
              every one that says Done, whose work you accepted; the button shows how many. To archive others together, press
              <strong>Select</strong>, tick them and press <strong>Archive</strong>. Both ask first, and Select names those with work you have not accepted, a
              question for you, or Claude still at work.
            </li>
            <li>
              Its <strong>state</strong> says where the work stands. <strong>Working</strong>: Claude is at it. <strong>In background</strong>: Claude
              answered and left something running, such as tests, which wakes it when it ends. <strong>Needs you</strong>: a question, a permission or
              a plan waits for your answer. <strong>Work to accept</strong>: the work is finished, for you to accept or send back.
              <strong>Paused</strong>: a step of a chain that paused, for you to answer in it, or because you paused the chain.
              <strong>Answered</strong>: Claude answered, and the next word is yours. <strong>Done</strong>: you accepted its work, and asked nothing
              since. <strong>Interrupted</strong>: the last turn was stopped halfway. <strong>Failed</strong>: it ended on an error, or Claude did not
              start. <strong>New</strong>: nothing asked yet.
            </li>
            <li>
              A workflow left alone for an hour stops its Claude, to save memory, and its app with it. Its state stays as it was. Your next message
              resumes it, or Start session in its menu does.
            </li>
          </ul>
        </section>

        <section id="chats" aria-labelledby="chats-title">
          <h2 id="chats-title">The chat</h2>
          <ul>
            <li>
              <strong>Sending</strong>: <kbd>Enter</kbd> sends and <kbd>Shift+Enter</kbd> starts a new line. While Claude works, what you send waits in
              a queue above the box; × takes a message out again. Stop, or <kbd>Esc</kbd>, stops Claude. Send now on the queue, or
              <kbd>Enter</kbd> in an empty box, does as <kbd>Ctrl+X Ctrl+S</kbd> at the terminal: Claude stops, and what is queued goes to it at
              once, as one message (a slash command keeps a turn of its own).
            </li>
            <li>
              <strong>Commands</strong>: type <kbd>/</kbd> at the start of a message for Claude Code's commands, your own and your plugins' included.
              <code>/login</code> and <code>/logout</code> are refused: use a terminal on the Mac for those.
            </li>
            <li>
              <strong>Model and effort</strong>: the end of the line under the box shows what the chat runs on, and a click there opens a menu
              to change it, for this workflow alone. <code>/model opus</code> or <code>/effort high</code> does the same, and <code>default</code> goes
              back to your defaults. <code>opus</code> is the Opus Claude Code picks, which can stay a version behind a new release; the list
              also has each family's newest version in full, such as <code>claude-opus-5-6</code>. Claude restarts on the new setting and the conversation goes on. <code>/model</code> on its own says what the
              chat runs on.
            </li>
            <li>
              <strong>Model: auto</strong>: every new workflow chooses its model and effort from your first message. Small, exact work runs on Sonnet
              at medium effort, ordinary work on Opus at medium, hard work on Opus at high or xhigh. A message that only names an issue (“Do #12”) is
              judged by what the issue says, a chain's step by its own work. A message that does not say what the work is, or a slash command, runs on
              your defaults. The chat says which and why. It is chosen once, and what you pick yourself always goes first: before your first message or
              after it. Until that is sent, Auto in the menu leaves it to the message again. Fable is never chosen for you.
            </li>
            <li>
              <strong>Permission mode</strong>: the line under the box shows it, as the terminal's footer does. <kbd>Shift+Tab</kbd> in the box, or a
              click on the line, goes to the next one: manual, accept edits, plan, auto. A workflow keeps its mode when it stops and starts again.
            </li>
            <li>
              <strong>Quiet or verbose</strong>: each turn shows your message, one line saying what Claude did (“3 commands · 2 files edited”) and its
              answer. Click the line to see those steps. <strong>Verbose mode</strong> (the list button, the chat's menu, or <kbd>Ctrl+O</kbd>) shows
              every step. Each workflow keeps its own setting, the same on every device.
            </li>
            <li>
              <strong>Screenshots</strong> and other images a tool brings back stay in sight under their step. Click one to see it full size.
            </li>
            <li>
              <strong>Files</strong>: paste a screenshot into the message box (<kbd>⌘V</kbd>), drop files on the chat, or pick them with the paperclip
              (on a phone: a photo, the camera or a file). They go to the Mac at once and show small in the box; × takes one out. Sent, the message
              tells Claude where each is, and Claude reads them without asking. Up to 10 files a message, 25 MB each. The pictures show under your
              message, any other file by its name. An iPhone's HEIC photo goes as a JPEG, which Claude can read. A workflow keeps its newest 50 files, and they go when it is archived.
            </li>
            <li>
              <strong>Context and cost</strong>: the meter in the top bar is how much of the context window the chat has used; a side chat has its own,
              beside its title. The amount beside it is what the session would cost on the API; your subscription covers it.
            </li>
          </ul>
        </section>

        <section id="side-chats" aria-labelledby="side-chats-title">
          <h2 id="side-chats-title">Side chats</h2>
          <p>
            A side chat is a second conversation in the same workflow, for what would take the main chat off its path. It starts with all that Claude
            knew at the point you pick, neither chat reads the other, and it closes with a conclusion for the main chat. A workflow can have several
            open at once, each with a Claude of its own at work.
          </p>
          <ul>
            <li>
              <strong>Branch off</strong>: <kbd>⌥B</kbd> branches off from now. To go from an earlier point, right-click there: your message to
              branch off before it, Claude's answer to branch off after it. The <app-icon class="inline" name="branch" [size]="13" /> button on the
              line that ends a turn does the same, on a phone too. The main chat keeps all it has.
            </li>
            <li>
              <strong>Move a detour out</strong>: right-click the message it began with and choose Move this and what follows to a side chat. All of it
              leaves the main chat. Its Claude goes on from before it as if it was never said, and the side chat has it whole. Files changed meanwhile stay
              changed, and Claude is told which. It waits until Claude is done and nothing is queued.
            </li>
            <li>
              <strong>Side chats</strong>, in the dock beside the chat, lists them. With more than one open, tabs go between them. Beside App, Schema,
              Files and GitHub the same tabs, with the main chat first, choose which chat is docked there. The keys are for the chat you clicked or typed
              in last.
            </li>
            <li>
              <strong>Close side chat</strong>: Claude drafts what was decided, why, and what is still open. Change it as you like, then
              <strong>Bring back to main</strong> sends it to the main chat as your message, with the files the side chat edited named under it.
              <strong>Close without</strong> sends nothing. Either way it is archived.
            </li>
            <li>
              <strong>Archive</strong> puts a side chat you don't need any more away at once, without a conclusion: the button on its row in the list
              (or right-click the row), or its ⋯ menu. Those archived are folded away under the list, to be read there. Restore, or a
              message, brings one back.
            </li>
            <li>
              All of them work in the workflow's one folder, on its branch: two chats that change the same file see each other's changes. Work to
              accept is put to you from the main chat only.
            </li>
            <li>
              A side chat that needs you marks its workflow as waiting in every list. The number beside a workflow in the sidebar is how many are open.
            </li>
            <li>
              Not possible: a side chat of a side chat, and branching off from before a <code>/clear</code> or a summary of the conversation. For
              selected text, a link or a picture, a right-click keeps the browser's own menu.
            </li>
          </ul>
        </section>

        <section id="answers" aria-labelledby="answers-title">
          <h2 id="answers-title">Answering Claude</h2>
          <ul>
            <li>
              <strong>Permission requests</strong> show as a card in the chat: Allow <kbd>Y</kbd>, Always allow <kbd>A</kbd> (for this in this
              project), or Deny <kbd>N</kbd>. The keys work while nothing is typed in the message box. The terminal asks at the same time, and the
              first answer wins. The card waits for you as long as it takes, until Claude stops or its turn ends. If an
              answer doesn't go through, the card says why. schematic's own tools (showing you the schema, the files, GitHub or the app, and the
              schema's queries) never ask.
            </li>
            <li>
              <strong>Claude's questions</strong> are a form: pick an option for each question, several where it asks for several, or type your own
              answer. Decline answers none. On the Mac, <kbd>1</kbd>–<kbd>9</kbd> pick an option and <kbd>Enter</kbd> sends. Each option says what
              speaks for it (+) and against it (−); Claude recommends one only on its merits, never because it is the least work.
            </li>
            <li>
              <strong>Claude's plan</strong>, as it leaves plan mode, is a card of its own: the plan, and what Claude showed you on the schema while
              planning, each step there to show again. In plan mode Claude first walks the plan on the schema, step by step: what each step adds, changes and
              removes. Approve <kbd>Y</kbd> lets Claude start, in the mode it was in before planning. Keep planning <kbd>N</kbd> sends it back, with a note
              for Claude if you write one (<kbd>Enter</kbd> sends it). The card stays in the chat with how it was answered.
            </li>
            <li>
              <strong>Work to accept</strong>: when a workflow on GitHub is done, Claude pushes its branch, opens the pull request and puts the work to
              you on a card of its own: its summary, the pull request with its checks, the commits and files, the change on the schema (the
              work's branch compared with where it left the branch it goes into) and what Claude showed you while finishing, the app included.
              <strong>Accept changes</strong> merges the pull request, only at the commit you were shown, takes the branch off GitHub and brings the
              project's own folder up to it when it is on that branch with nothing changed. Nothing else is deployed, but schematic's own work: schematic
              rebuilds its web app and restarts its hub as needed, the card says when it runs the work, and the app offers to reload into it.
              Accept has no key, so a stray letter never merges. Send back <kbd>N</kbd> takes a note, which reaches Claude as your message
              (<kbd>Enter</kbd> sends it). Work that conflicts with the branch it goes into needs nothing from you: schematic looks after each accept
              and every minute, and asks Claude to merge that branch in, resolve the conflicts and present the work again, which the card says.
              Presented again, the old card says so. Once accepted, the card offers to archive the workflow.
            </li>
            <li>
              The workflows waiting for an answer, with work to accept, or where a chain paused for you, are counted in the sidebar (on the phone, on its Workflows tab), and
              listed under Needs you on the Overview.
            </li>
          </ul>
        </section>

        <section id="skills" aria-labelledby="skills-title">
          <h2 id="skills-title">Skills</h2>
          <p>
            A skill is a way of working Claude can follow: reviewing a change, making a PDF, researching a question. Claude picks many up by
            itself. <a routerLink="/skills">Skills</a>, in the sidebar or the phone's Settings, says when to use which.
          </p>
          <ul>
            <li>
              <strong>What you have</strong> is sorted by the moment you are in, a plain line each. Open one for an example, its own description,
              and how often it was used. <strong>Try it</strong> starts a workflow with the skill in its message box; nothing is sent until you
              do. <kbd>/</kbd> in a message box lists the same lines.
            </li>
            <li>
              It keeps itself: the list is what your workflows' Claude says it has, and a small model of your own subscription writes the lines,
              for new and changed skills only. What is gone from Claude Code is gone here.
            </li>
            <li>
              <strong>You could add</strong> shows plugins from Anthropic's list and from the sources you add, a repository on GitHub as
              <code>owner/name</code>. Open one to see what it adds and what of it runs on your machine: hooks, servers and scripts run as you.
              Install is only there, and only you can press it: Claude cannot.
            </li>
            <li>
              <strong>Popular</strong> shows what got the most stars on GitHub in the last 30 days, of the repositories with plugins for Claude
              Code, looked up once a day while you look. Add source puts one's plugins under You could add, where you see what is in each before
              you install it. Stars say that people like it, not that it is safe.
            </li>
            <li>
              What you install is there in every project, for new workflows; one that runs has it once it starts again. Remove is in its ⋯ menu,
              and Update shows where its source has another version.
            </li>
          </ul>
        </section>

        <section id="speech" aria-labelledby="speech-title">
          <h2 id="speech-title">Speaking instead of typing</h2>
          <ul>
            <li>
              The <app-icon class="inline" name="mic" [size]="13" /> button in the message box listens while you speak; tap it again when you are
              done. On the Mac, hold <kbd>Ctrl+M</kbd> while you talk, or tap it to start and again (or <kbd>Enter</kbd>) to stop; <kbd>Esc</kbd>
              cancels. What you said goes into the box where the cursor was, to check before you send it.
            </li>
            <li>
              It listens for Dutch. Whisper turns your speech into text on the Mac itself, told the project's name and common code words so that
              they come out as written. The recording goes over your tailnet to the Mac and is never kept; nothing reaches anyone else.
            </li>
            <li>
              The first time, the browser asks for the microphone. An app on the iPhone's Home Screen may ask again after it has been closed.
            </li>
            <li>
              <strong>Voice mode</strong> (a workflow's menu) is for talking with Claude: what you say is sent as soon as you stop, or queued while
              Claude works, and Claude's answers are read aloud in a Dutch voice of the device, without the code and tables (they stay in the
              chat). Claude is told your message was spoken, so it starts its answer with the gist. Asked for permission or a question, it
              says so. The mic, or <kbd>Esc</kbd>, stops the reading. It is this device's: the phone in your hand talks, the Mac does not.
              Pick the voice under Voice in Settings. Keep the phone's screen on: iOS stops the sound of an app in the background.
            </li>
            <li>
              The button shows when the Mac has whisper.cpp and its models (see Speech in docs/install.md). <code>speechLanguage</code> in the hub's
              settings sets the language, or <code>auto</code> to tell it each time.
            </li>
          </ul>
        </section>

        <section id="workbench" aria-labelledby="workbench-title">
          <h2 id="workbench-title">The workbench</h2>
          <p>
            The middle of the window holds one view of the workflow or project open, chosen in the top bar. Beside it on the right is the
            <strong>dock</strong>, with what you work with; the view's own controls are in the row above it.
          </p>
          <ul>
            <li>Beside the chat, the dock holds its Changes and Console.</li>
            <li>
              Beside a workflow's other views, the dock holds <strong>its chat</strong>, always this workflow's, with the view's own tabs (the
              schema's Sheets, Details and Flows; GitHub's Item; the app's Marks, Element and Log). Beside a project's views it starts a new workflow.
            </li>
            <li><kbd>]</kbd> shows or hides the dock, as does its ×; drag its edge to size it. Each view keeps its own.</li>
            <li>On a phone the dock is a sheet over the view: its tabs wait in a bar at the foot, and it rises when you open one.</li>
            <li>
              <kbd>[</kbd> folds the sidebar away, to give the middle the whole width, as an app's desktop layout may need; the
              <app-icon class="inline" name="sidebar" [size]="13" /> at the start of the top bar, or <kbd>[</kbd> again, shows it. This device
              remembers it.
            </li>
            <li>
              <kbd>A</kbd> puts what is selected (a part of the schema, an issue, the open file at its line, an element of the app) into the box of
              the workflow's chat; your question follows. On a project's view it starts a workflow with it.
            </li>
            <li>
              Claude sees what you have in sight on the schema, on GitHub, in the files and in the app, and <strong>points</strong> at what it talks
              about: it lights parts of the schema and issues on GitHub, marks the lines of a file, and outlines an element of the app. The workflow's
              view shows it at once, with what Claude says of it, if you have it open; otherwise a dot marks the view. Each show also stays in the chat
              as a card that opens it. Claude never switches the view: that is yours.
            </li>
          </ul>
        </section>

        <section id="panels" aria-labelledby="panels-title">
          <h2 id="panels-title">Changes, Console and Files</h2>
          <ul>
            <li><strong>Changes</strong>, in the chat's dock: every file Claude changed in this workflow, each with its diff.</li>
            <li>
              <strong>Console</strong>, in the chat's dock: the chat's live terminal, with the keys its dialogs need, such as the question whether to
              trust a project's folder (a workflow's own worktree is trusted for you). Copy terminal attach command, in the workflow's menu, gives the command that opens the same terminal on the Mac.
            </li>
            <li>
              <strong>Files</strong>, a view of its own: the workflow's worktree, read only, as Claude changed it (a project's Files are its folder).
              Browse the tree or search it. <kbd>⌘P</kbd> goes to a file by name (<code>:12</code> for a line) and <kbd>⇧⌘F</kbd> searches the
              files, also from the chat. A file Claude read or changed opens here from the chat, and so do the lines Claude marks for you.
              On the computer schematic runs on, a file also opens in its default app, as a double-click would (one that would run, a script, opens
              as text instead), and a file or folder shows in Finder, or Explorer on Windows: the buttons beside the open file's name, a row's
              menu in the tree, and Show in Finder above the files for the whole worktree or folder. On a phone or another computer they are not
              offered: what opened would open there, out of sight.
            </li>
          </ul>
        </section>

        <section id="schema" aria-labelledby="schema-title">
          <h2 id="schema-title">The schema</h2>
          <p>
            Each project has a schema: its architecture as schematic draws it from the code. Every folder is a <strong>sheet</strong>, drawn at four
            levels (Context, Container, Component and Code), with the calls between its parts, its HTTP routes, and the flows its tests take. Open it
            with Schema in a workflow's or a project's top bar; the dock's Sheets tab lists its sheets.
          </p>
          <h3>Getting around</h3>
          <ul>
            <li>A click selects a part or a wire, and the Details tab tells about it. A click never opens anything.</li>
            <li>
              Right-click a part for <strong>Go there</strong> (its own sheet), <strong>Open beside</strong> (its sheet in a second pane on the right),
              Show methods, and Ask about this.
            </li>
            <li>
              <kbd>Backspace</kbd> opens the folder above. The browser's Back and Forward walk the sheets you saw (on a phone, Back goes home), and the address keeps the view, so a
              link to it shows the same.
            </li>
            <li>
              Scroll or pinch to zoom, drag to move; Fit shows the sheet. When the whole sheet would be too small to read, Fit shows the folder's own
              parts, and the libraries it uses stay beside them to move to. The toolbar picks the level, how parts are grouped, and how the
              schema stands: <strong>Landscape</strong>, its calls running from left to right with the libraries along the top, or
              <strong>Portrait</strong>, its calls running down with the libraries down the right. A phone starts in portrait, a wide screen in
              landscape; each device keeps what you choose.
            </li>
            <li>
              With nothing selected, Details lists the sheet's parts: inside the folder, then outside it, each with its calls. Tap one to select it on
              the schema; its <app-icon class="inline" name="chevron-right" [size]="13" /> goes into it.
            </li>
            <li>
              <strong>On a phone</strong>: pinch to zoom, drag with one finger or two. A tap selects a part, and the sheet rises with its details:
              <strong>Open</strong> goes into it, and the sheet lowers again. Drag the sheet up for the parts, down to see the whole schema.
              <app-icon class="inline" name="arrow-up" [size]="13" /> goes to the folder above, the folder's name opens Sheets, and
              <app-icon class="inline" name="more" [size]="13" /> holds Scan, Group by, Expand all, Collapse all, and Landscape or Portrait.
            </li>
            <li>With more than one state scanned, the row above it compares two of them: a part is green where it was added, amber where it changed and dashed red where it was removed; a
              method in it is marked +, Δ or −. A part changed when any of its code did, not only its methods and calls: git tells which lines changed, and
              whatever holds them is changed, its method, its component, its container and every box drawn round them, a neighbour's box too.</li>
          </ul>
          <h3>Talking about it with Claude</h3>
          <ul>
            <li>
              The dock holds the workflow's chat, beside the schema. Claude sees what you have in sight and what you selected, and shows you what it
              talks about: the schema opens that sheet and lights the parts and the calls between them. Each show stays in the chat as a card that
              shows it again.
            </li>
            <li>
              <strong>Claude's plan on the schema</strong>: while planning, Claude draws what a step would do into the schema as it is now, scanned
              again first if the code changed. What it adds, changes and removes is highlighted in green, amber and red (dashed), as when
              two scans are compared, and a method in it is marked +, Δ or −. The bar says “Claude proposes this” with the list; the plan stays drawn on
              every sheet and level until you clear it with ×. A planned part has nothing to read yet: its details say so.
            </li>
            <li><kbd>A</kbd>, or Ask about this, puts what is selected into the chat's box (on a project's schema, a new workflow's); your question follows.</li>
            <li>In any workflow, Claude can look up the schema's routes, call paths and flows itself.</li>
          </ul>
          <h3>Scans and flows</h3>
          <ul>
            <li>
              <strong>Scan</strong> reads the code again; its output streams in. The row above the schema says when files changed since the last scan.
              A scan writes only to <code>~/.cache/schematic</code>, never into the project.
            </li>
            <li><strong>Flows</strong> lists the paths the tests take; pick one to light it on the schema.</li>
          </ul>
        </section>

        <section id="github" aria-labelledby="github-title">
          <h2 id="github-title">GitHub</h2>
          <p>
            A project whose git remote is on GitHub has a <strong>GitHub</strong> view, in its workflows and on its page: its planning, with the
            workflow's chat beside it. The hub reads it with <code>gh</code>, logged in on the Mac.
          </p>
          <ul>
            <li>
              <strong>Milestones</strong>: each with how much of it is done, when it is due (late in amber) and its issues and pull requests.
            </li>
            <li>
              <strong>Board</strong>: the GitHub Project the repository's issues are on, a column for each Status. Choose another Project above it.
              Drag a card to another column, or press <kbd>Shift+←</kbd> or <kbd>Shift+→</kbd>, to change its Status on GitHub.
            </li>
            <li><strong>Issues &amp; PRs</strong>: all the open ones and the recently closed, to filter by state, kind, milestone and words.</li>
            <li>
              Select an issue to have Claude see it; <kbd>Enter</kbd> shows it in full in the dock's Item tab, with its description, linked pull
              requests and comments. There you change its milestone and its Status on each board, and close or reopen it. <kbd>A</kbd> asks the
              workflow's chat about it.
            </li>
            <li>
              A change shows at once and goes to GitHub as you; if GitHub refuses it, the surface says why and puts it back. Claude changes GitHub
              with <code>gh</code> in the chat, asking you first as for any command. When a workflow of the project ends a turn,
              GitHub is read again while you have it open, and every two minutes too; <app-icon class="inline" name="refresh" [size]="13" /> reads it
              now.
            </li>
            <li>
              A link to the project's own issue, pull request or milestone, in the chat or in an item, opens here: an issue or pull request in the
              Item tab, even one closed long ago. <kbd>⌘</kbd>-click it to open it on github.com.
            </li>
            <li>People show as their initials, and nothing loads from GitHub: Open on GitHub is a link for you to follow.</li>
          </ul>
        </section>

        <section id="app" aria-labelledby="app-title">
          <h2 id="app-title">The app</h2>
          <p>
            A workflow's <strong>App</strong> view runs the project's app from the workflow's own worktree and shows it, with the workflow's chat
            beside it: what Claude changes shows as it changes it. Each workflow has its own.
          </p>
          <p>
            A <strong>project</strong> has an <strong>App</strong> view too, for reviewing several workflows in one go: it runs the changes of the
            workflows you put in it together, committed or not, with their chats beside it.
          </p>
          <ul>
            <li>
              <strong>Several workflows</strong>: in the project's App, the <strong>Workflows</strong> tab (Chats on a phone) switches between the
              chats of the workflows in it, also with <kbd>J</kbd> and <kbd>K</kbd>. <strong>All</strong> lists the project's workflows, to put in
              or leave out; New workflow starts one that is in it at once. A workflow's menu has <strong>Open in the project's app</strong>. With
              none in it, the app is its branch as it is.
            </li>
            <li>
              Two workflows that change the same lines cannot both be in it: the later one is left out, and All says with which it conflicts and in
              which file. <strong>Show this one instead</strong> swaps them. The app is on one branch, named above it (in its ⋯ on a phone):
              click it to put the app on any other of the remote's. Workflows that build on another branch are left out until the app is on theirs.
            </li>
            <li>
              On it, each <strong>mark</strong> says who it is for: the workflow whose chat was open as you made it, unless you choose another, or a
              new workflow, in its note or in Marks. One Send gives each its own. What Claude shows takes the page only from the workflow whose chat
              is open; what another shows waits in the Workflows tab, with <strong>Show it</strong>.
            </li>
            <li>
              It runs in a worktree of its own that nobody works in, so no workflow's files are touched. It stops ten minutes after its workflows have
              stopped and nobody looks at it. A project without git has none.
            </li>
            <li>
              The hub runs what the project's <code>.claude/launch.json</code> names, the file Claude Code's desktop app reads: each server on a free
              port of its own, whatever port the file names, given as <code>PORT</code> (and each other server's as
              <code>PORT_&lt;NAME&gt;</code>), so apps never get in each other's way. A server with <code>"autoPort": false</code> keeps its port in a
              workflow's app; a project's own app gives it a free one too. The Log tab says which port each runs on. A worktree without its
              dependencies gets them first (<code>npm ci</code>, <code>uv sync</code>). Without the file, Ask Claude to write it.
            </li>
            <li>
              Commands you have not started in the project before, a new launch file or one whose commands changed, are shown to you first and run
              when you press Start. Until then nothing starts them: not opening the App, and not Claude showing you something on it.
            </li>
            <li>
              <strong>Full screen</strong> (<kbd>⌥F</kbd>, on a wide screen) gives the app the whole window, for its desktop layout. A small pill over
              it says whether Claude works, needs you or answered, and opens the chat, which slides over the app until you close it
              (<kbd>⌥]</kbd>). Mark up is in the pill too, with Properties for what you select; what Claude shows you waits there, marked. The page to go
              to, Reload and the servers are in its ⋯. Drag the pill to where the app has nothing: its place is kept for the project, and whether a
              workflow is in full screen for that workflow, on this device.
            </li>
            <li>
              A workflow's app stops when its workflow stops or is archived, and with the hub. Start, Restart and Stop are in the row above it (in its ⋯ while Mark
              up is on); with several servers, choose which to see there.
            </li>
            <li>
              <kbd>Alt</kbd>+hover outlines an element with the component it is in; <kbd>Alt</kbd>+click selects it, and the app never hears that
              click. Claude sees what you select. The <strong>Element</strong> tab shows its components, each file opening in the files or on the schema,
              and how it is laid out. <kbd>A</kbd> asks the workflow's chat about it.
            </li>
            <li>
              <strong>Mark up</strong> (<kbd>M</kbd>) is for many changes at once: numbered notes on elements and on areas you drag, the note typed on
              the page; elements moved, resized and nudged, their text rewritten in place, their fill, stroke, corners, type and spacing changed in
              <strong>Properties</strong> (the Element tab, with the project's own colours); freehand lines and arrows. What you change shows on the
              page at once, and is undone by removing its mark or with <kbd>⌘Z</kbd>. The app never hears a click or a key of Mark up.
            </li>
            <li>
              The <strong>Marks</strong> tab lists them. <strong>Send</strong> (<kbd>⌘Enter</kbd>) gives them to the workflow's chat as one message
              of yours, a line for each, in exact values (<code>Corner 4px → 12px</code>); Claude can ask for one in full. With a drawing, or the
              camera on, a picture of the page goes with it: your browser asks to share this tab, and only the app is in it (Chrome and Edge on a
              computer). Other browsers take no picture: Marks says so, and takes a <strong>screenshot</strong> of yours instead, to go with the
              marks: paste it into its box (<kbd>⌘V</kbd>; <kbd>⌃⇧⌘4</kbd> copies a part of the screen), drop it, or pick it. The hub keeps a
              workflow's last 12 pictures, and none once it is archived. Sent marks stay on the page, dimmed, until you clear them.
            </li>
            <li>
              Claude opens pages and outlines elements here, marks things on the page with a note each (dashed, lettered, also in Marks: an answer
              to one of your marks sits on it), and can offer ways to style something to <strong>try</strong> on the page: flip between them, then
              Build this asks Claude to build the one on.
            </li>
            <li>
              Right-click what Claude showed you (or its <app-icon class="inline" name="more" [size]="13" />), or one of its options, to
              <strong>Like</strong> or <strong>Dislike</strong> it: the workflow's chat is told at once, in your words, and the card says what you
              thought. <strong>Comment</strong> puts what it is about into the chat's box, for you to say more.
            </li>
            <li>
              The <strong>Log</strong> tab has what went wrong lately (errors in the page's console, requests the server failed) and each server's
              output. Claude reads the same.
            </li>
            <li>
              The app is shown on a port of its own (4410 and up), never under the hub's address, so nothing in it can reach the hub or a workflow. Open
              it in a tab of its own with <app-icon class="inline" name="open" [size]="13" />.
            </li>
          </ul>
        </section>

        <section id="menus" aria-labelledby="menus-title">
          <h2 id="menus-title">Menus</h2>
          <p>
            Right-click a workflow or a project in the sidebar, a file or folder in the files, a part of the schema, or what Claude showed you on the app, for what you can do with
            it. A project's menu opens its
            views. The <app-icon class="inline" name="more" [size]="13" /> button on a workflow's chat has the same menu as its row. From the keyboard, <kbd>Shift+F10</kbd> or the
            menu key opens the menu of what has the focus. <kbd>Shift</kbd> with a right-click gives the browser's own menu, to copy a link.
          </p>
        </section>

        <section id="notifications" aria-labelledby="notifications-title">
          <h2 id="notifications-title">Notifications</h2>
          <ul>
            <li>
              Turn them on for each device: at the foot of the sidebar on the Mac, or in the phone's Settings. When Claude finishes a turn, the device
              gets the workflow's title and the start of the answer; a tap opens it.
            </li>
            <li>
              None comes for the workflow you are using, at any of its views: the window in front, showing it, used in the last two minutes. A turn you stopped, or one with
              more messages queued, sends nothing.
            </li>
            <li>On the iPhone they need iOS 16.4 or later, and the app added to the Home Screen.</li>
          </ul>
        </section>

        <section id="phone" aria-labelledby="phone-title">
          <h2 id="phone-title">On the phone</h2>
          <ul>
            <li>The phone reaches the Mac over your tailnet. Add the app to the Home Screen.</li>
            <li>
              A new version of the app comes in by itself: while you are away from it, or with Reload when it says it was updated.
              <strong>Reload newest</strong> in Settings runs the newest schematic at once, restarting the hub where its code changed. What you
              were typing stays.
            </li>
            <li>
              The tab bar at the foot holds what the Mac's sidebar does: <strong>Workflows</strong> (what needs you, every workflow, and New
              workflow), <strong>Projects</strong>, <strong>Usage</strong>, and <strong>Settings</strong> (theme, notifications, voice, the hub's
              connection, Reload newest, Skills and this help).
            </li>
            <li>
              A project and a workflow open as pages of their own over the tabs: the Back button goes from a workflow to its project, and from a
              project to Projects. A swipe from the left edge goes home, to Workflows, from anywhere. Under the top bar a row holds the views.
            </li>
            <li>
              The dock is a sheet at the foot of the view. Its bar holds its tabs (the chat, and the view's own: Side chats, Changes and Console; Sheets,
              Details and Flows; the Item; Marks, Element and Log): tap one to raise the sheet halfway, tap it again to lower it. Drag the handle to
              raise it all the way, or down to the bar. While you type in the chat, the bar steps aside.
            </li>
            <li>
              On the app there is no Alt: turn on <strong>Select</strong> above it, and the next tap selects an element instead of pressing it.
              <strong>Mark up</strong> works by touch too: a tap notes an element or rewrites a text, a drag draws or makes an arrow, and Properties
              are in the sheet; moving and resizing need a mouse, and the picture is a screenshot you add in Marks.
            </li>
            <li>
              There is no <kbd>A</kbd> either: tap a part of the schema and its Details offer <strong>Ask about this</strong>; an issue, a file or an
              element is offered at the top of the Chat (or Ask) tab.
            </li>
            <li>Return adds a line: send with the button. The <app-icon class="inline" name="more" [size]="13" /> button on the chat has the workflow's menu.</li>
          </ul>
        </section>

        <section id="keys" aria-labelledby="keys-title">
          <h2 id="keys-title">Keyboard shortcuts</h2>
          <p>On the Mac. Away from it, <kbd>Ctrl</kbd> stands in for <kbd>⌘</kbd>.</p>
          @for (group of shortcuts; track group.title) {
            <h3>{{ group.title }}</h3>
            <table class="keys">
              <tbody>
                @for (row of group.rows; track $index) {
                  <tr>
                    <th scope="row">
                      @for (key of row.keys; track key; let last = $last) {
                        <kbd>{{ key }}</kbd>
                        @if (!last) {
                          <span class="or" aria-label="or">/</span>
                        }
                      }
                    </th>
                    <td>{{ row.what }}</td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </section>

        <section id="settings" aria-labelledby="settings-title">
          <h2 id="settings-title">Settings and privacy</h2>
          <ul>
            <li>
              <strong>Theme</strong>: Paper (light), Blueprint (dark), or the system's choice; at the foot of the sidebar, or in the phone's Settings.
            </li>
            <li>
              <strong>Reload newest</strong>, under Version at the foot of the sidebar or in the phone's Settings: runs the newest schematic in
              the hub's folder and reloads, without waiting for it to come in by itself. The hub rebuilds its web app where that changed and
              restarts where its own code did, so work merged outside the app, or that the hub missed, runs too. Where the hub cannot restart
              itself, it says so under the button. What you were typing stays.
            </li>
            <li>
              The hub's settings are in <code>~/.schematic/config.json</code>: <code>roots</code> and <code>pinned</code> for the projects,
              <code>allowedLogins</code> for your phone, <code>idleStopMinutes</code>, <code>ghBin</code>
              (gh for GitHub; <code>""</code> turns GitHub off), and <code>whisperServer</code> and <code>speechLanguage</code> for speech
              (<code>""</code> turns it off). Restart the hub after changing them.
            </li>
            <li>
              Everything stays on the Mac, in <code>~/.schematic</code>. Nothing loads from elsewhere and nothing is tracked; GitHub is read by the
              hub, with your gh, and speech is turned into text on the Mac. Claude's answers can't
              load remote images or run HTML. Notifications are the one thing that leaves: encrypted for your device, through its browser's push
              service.
            </li>
          </ul>
        </section>
      </article>
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .help { max-width: 1080px; }
    .doc { min-width: 0; max-width: var(--measure); font-size: var(--fs-body); line-height: 1.65; color: var(--text); }
    .doc .page-head { margin-bottom: var(--s5); }
    .doc section { scroll-margin-top: calc(var(--topbar-h) + var(--top) + var(--s4)); }
    .doc section + section { margin-top: var(--s8); padding-top: var(--s6); border-top: 1px solid var(--border); }
    .doc h2 { margin: 0 0 var(--s3); font-size: var(--fs-lg); font-weight: 650; letter-spacing: -0.01em; color: var(--text-strong); }
    .doc h3 { margin: var(--s5) 0 var(--s2); font-size: var(--fs-md); font-weight: 650; color: var(--text-strong); }
    .doc p, .doc ul { margin: 0 0 0.85em; }
    .doc ul { padding-left: 1.4em; }
    .doc li { padding-left: 0.2em; }
    .doc li + li { margin-top: 0.45em; }
    .doc li::marker { color: var(--faint); }
    .doc strong { font-weight: 600; color: var(--text-strong); }
    .doc code { background: var(--code-bg); border: 1px solid var(--border); padding: 0.08em 0.3em; border-radius: 5px; font-size: 0.86em; color: var(--text-strong); }
    .doc .inline { display: inline-flex; vertical-align: -2px; color: var(--muted); }
    /* One width for the keys in every group, so the tables line up one under the other. */
    .keys { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: var(--fs-ui); border: 1px solid var(--border); border-radius: var(--r); overflow: hidden; }
    .keys th, .keys td { padding: 7px var(--s3); text-align: left; vertical-align: top; border-bottom: 1px solid var(--border); }
    .keys tr:last-child th, .keys tr:last-child td { border-bottom: 0; }
    .keys th { width: 34%; font-weight: 400; line-height: 2; background: var(--surface-2); border-right: 1px solid var(--border); }
    .keys td { color: var(--text); }
    .keys kbd { white-space: nowrap; }
    .keys .or { margin: 0 4px; color: var(--faint); }
    @media (max-width: 640px) { .keys th { width: 42%; } }
    .contents { display: flex; flex-wrap: wrap; gap: var(--s1) var(--s2); margin-bottom: var(--s6); font-size: var(--fs-ui); }
    .contents-title { width: 100%; font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
    .contents a { color: var(--muted); text-decoration: none; border-radius: var(--r-sm); }
    .contents a:hover { color: var(--text); }
    .contents a.current { color: var(--accent); }
    /* Wide enough, the contents stand beside the text and stay in sight. */
    @media (min-width: 1240px) {
      .help { display: grid; grid-template-columns: minmax(0, 1fr) 200px; gap: var(--s8); align-items: start; }
      .contents { grid-column: 2; grid-row: 1; position: sticky; top: calc(var(--topbar-h) + var(--top) + var(--s6)); flex-direction: column; flex-wrap: nowrap; gap: 2px; margin: 0; }
      .contents-title { margin-bottom: var(--s2); }
      .contents a { position: relative; padding: 3px 0 3px var(--s3); }
      .contents a.current::before { content: ''; position: absolute; left: 0; top: 5px; bottom: 5px; width: 2px; border-radius: 2px; background: var(--accent); }
      .doc { grid-column: 1; grid-row: 1; }
    }
  `,
})
export class HelpPage {
  protected readonly layout = inject(Layout);
  protected readonly sections = SECTIONS;
  protected readonly shortcuts = SHORTCUTS;
  /** The section being read, which the contents mark. */
  protected readonly current = signal(SECTIONS[0]?.id ?? '');
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly fragment = toSignal(inject(ActivatedRoute).fragment, { initialValue: null });

  constructor() {
    // The address names a section (#keys, as ? opens it): it comes into sight. With none, the help opens at its top,
    // wherever the page before it was scrolled to.
    afterRenderEffect(() => {
      const id = this.fragment();
      if (id) this.scrollTo(id);
      else this.host.nativeElement.scrollIntoView?.({ block: 'start' });
    });
    // The section at the top of the window is the one being read.
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof IntersectionObserver === 'undefined') return;
      const shown = new Set<string>();
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) shown.add(entry.target.id);
            else shown.delete(entry.target.id);
          }
          const first = SECTIONS.find((section) => shown.has(section.id));
          if (first !== undefined) this.current.set(first.id);
        },
        { rootMargin: '-80px 0px -60% 0px' },
      );
      this.host.nativeElement.querySelectorAll('section[id]').forEach((section) => observer.observe(section));
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected scrollTo(id: string): void {
    const section = this.host.nativeElement.querySelector<HTMLElement>(`section#${CSS.escape(id)}`);
    if (section === null) return;
    section.scrollIntoView?.({ block: 'start' });
    this.current.set(id);
  }
}
