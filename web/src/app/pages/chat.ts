import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat, type ChatEvent, type Delta } from '../api';
import { AskCard } from '../chat/ask-card';
import { QuestionCard } from '../chat/question-card';
import { Changes, fileChanges } from '../chat/changes';
import { Composer } from '../chat/composer';
import { Console } from '../chat/console';
import { FileBrowser, type FileTarget, isGoToFile, isSearchFiles } from '../files/browser';
import { FileOpener } from '../files/opener';
import { inProject } from '../files/paths';
import { StepsLine } from '../chat/steps';
import { TerminalWait } from '../chat/terminal-wait';
import { Icon } from '../icon';
import { ToolRow } from '../chat/tool-row';
import { MapCard } from '../chat/map-card';
import { ChatModel, isMapShow, quiet, type Entry, type Item } from '../chat-model';
import { addToDraft, draftKey } from '../drafts';
import { besideChatKey } from '../map/shows';
import { modelName, seconds, STATUS_LABEL, tokens } from '../format';
import { Layout } from '../layout';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Workspace } from '../workspace';

type Panel = 'changes' | 'console' | 'files';
type EndItem = Extract<Item, { kind: 'end' }>;

/** How many of a chat's latest events open with it; the rest on request. */
const FIRST_EVENTS = 800;
const PANEL_KEY = 'ci.panel';
const PANEL_WIDTH_KEY = 'ci.panel.width';

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

@Component({
  selector: 'app-chat',
  imports: [RouterLink, Markdown, ToolRow, MapCard, AskCard, QuestionCard, Composer, Changes, Console, StepsLine, TerminalWait, FileBrowser, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '[class.embedded]': 'embedded()' },
  providers: [FileOpener],
  template: `
    @if (!embedded()) {
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="icon-btn" [routerLink]="chat() ? ['/p', chat()!.projectId] : ['/']" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
      }
      <div class="title" [class.pad]="layout.wide()">
        @if (renaming()) {
          <input
            class="rename"
            #rename
            [value]="chat()?.title ?? ''"
            (keydown.enter)="saveTitle(rename.value)"
            (keydown.escape)="renaming.set(false); $event.stopPropagation()"
            (blur)="renaming.set(false)"
            aria-label="Title"
          />
        } @else {
          <button class="title-btn ellipsis" (click)="startRename()" title="Rename">{{ chat()?.title ?? '…' }}</button>
        }
        <span class="sub">
          <span class="status" [class.attention]="needsYou()">
            <span class="dot" [class]="chat()?.status ?? 'stopped'" [class.waiting]="needsYou()"></span>
            {{ statusLabel() }}
          </span>
          @if (layout.wide() && projectName()) {
            <span class="sep" aria-hidden="true">/</span>
            <span class="ellipsis">{{ projectName() }}</span>
          }
          @if (chat()?.branch; as branch) {
            <span class="branch" [title]="'Works in its own worktree, on branch ' + branch">
              <app-icon name="branch" [size]="12" [stroke]="2" /><span class="ellipsis">{{ branch }}</span>
            </span>
          }
          @if (engine(); as e) {
            <button
              type="button"
              class="badge engine"
              [class.own]="e.own"
              (click)="pickModel()"
              [title]="e.title"
              [attr.aria-label]="'Model ' + e.model + (e.effort ? ', ' + e.effort + ' effort' : '') + '. Change it with /model or /effort'"
            >
              {{ e.model }}
              @if (e.effort) {
                <span class="effort">· {{ e.effort }}</span>
              }
            </button>
          }
        </span>
      </div>
      @if (context(); as ctx) {
        <span class="ctx" [title]="ctx.title" role="meter" [attr.aria-valuenow]="ctx.percent" aria-valuemin="0" aria-valuemax="100" aria-label="Context used">
          @if (layout.wide()) {
            <span class="ctx-label">Context</span>
          }
          <span class="meter" [class.hot]="ctx.percent >= 80"><span [style.width.%]="ctx.percent"></span></span>
          <span class="ctx-pct">{{ ctx.percent }}%</span>
        </span>
      }
      @if (layout.wide()) {
        @if (cost(); as usd) {
          <span class="cost" title="What this session would cost on the API. Your subscription covers it.">{{ usd }}</span>
        }
        @if (chat(); as c) {
          <a class="btn small" [routerLink]="['/p', c.projectId, 'map']" (click)="besideMap()" title="The project's map, with this chat beside it: Claude shows you there what it talks about">
            <app-icon name="sheet" [size]="14" /> Map
          </a>
        }
        <button
          class="icon-btn"
          [class.on]="verbose()"
          [attr.aria-pressed]="verbose()"
          (click)="toggleVerbose()"
          aria-label="Verbose mode"
          [title]="verbose() ? 'Verbose: every step shows. Ctrl+O folds them away' : 'Quiet: steps fold into one line. Ctrl+O shows them all'"
        >
          <app-icon name="list" [size]="16" />
        </button>
        <div class="seg" role="group" aria-label="Side panel">
          <button [class.on]="panel() === 'changes'" [attr.aria-pressed]="panel() === 'changes'" (click)="togglePanel('changes')">
            <app-icon name="diff" [size]="14" /> Changes
            @if (changeCount()) {
              <span class="count">{{ changeCount() }}</span>
            }
          </button>
          <button [class.on]="panel() === 'console'" [attr.aria-pressed]="panel() === 'console'" (click)="togglePanel('console')">
            <app-icon name="terminal" [size]="14" /> Console
          </button>
          <button [class.on]="panel() === 'files'" [attr.aria-pressed]="panel() === 'files'" (click)="togglePanel('files')" title="The project's files (⌘P goes to one)">
            <app-icon name="code" [size]="14" /> Files
          </button>
        </div>
      }
      <div class="menu-anchor">
        <button class="icon-btn" [class.on]="menu()" (click)="menu.set(!menu())" aria-label="More" aria-haspopup="menu" [attr.aria-expanded]="menu()"><app-icon name="more" [size]="18" /></button>
        @if (menu()) {
          <div class="menu-backdrop" (click)="menu.set(false)"></div>
          <div class="menu" role="menu">
            @if (running()) {
              <button role="menuitem" (click)="menu.set(false); stop()"><app-icon name="power" /> Stop session</button>
            } @else {
              <button role="menuitem" (click)="menu.set(false); start()"><app-icon name="play" [size]="14" /> Start session</button>
            }
            <button role="menuitem" (click)="menu.set(false); startRename()"><app-icon name="pencil" /> Rename</button>
            <button role="menuitemcheckbox" [attr.aria-checked]="verbose()" (click)="menu.set(false); toggleVerbose()">
              <app-icon name="list" /> Verbose mode
              @if (verbose()) {
                <app-icon class="tick" name="check" [stroke]="2.4" />
              }
            </button>
            <hr />
            <button role="menuitem" (click)="menu.set(false); copy('claude --resume ' + chat()?.sessionId)"><app-icon name="copy" /> Copy resume command</button>
            <button role="menuitem" (click)="menu.set(false); copy('tmux -L schematic attach -t ci-' + chat()?.id)"><app-icon name="terminal" /> Copy terminal attach command</button>
            <hr />
            <button role="menuitem" class="danger" (click)="menu.set(false); archive()"><app-icon name="archive" /> Archive</button>
          </div>
        }
      </div>
    </header>
    }

    @if (!layout.wide() && !embedded()) {
      <nav class="tabs" aria-label="View">
        <div class="seg">
          <button [class.on]="view() === 'chat'" [attr.aria-pressed]="view() === 'chat'" (click)="view.set('chat')"><app-icon name="chat" [size]="14" /> Chat</button>
          <button [class.on]="view() === 'changes'" [attr.aria-pressed]="view() === 'changes'" (click)="view.set('changes')">
            <app-icon name="diff" [size]="14" /> Changes
            @if (changeCount()) {
              <span class="count">{{ changeCount() }}</span>
            }
          </button>
          <button [class.on]="view() === 'console'" [attr.aria-pressed]="view() === 'console'" (click)="view.set('console')"><app-icon name="terminal" [size]="14" /> Console</button>
          <button [class.on]="view() === 'files'" [attr.aria-pressed]="view() === 'files'" (click)="view.set('files')"><app-icon name="code" [size]="14" /> Files</button>
        </div>
      </nav>
    }

    <div class="work" [class.split]="layout.wide() && panel() !== null && !embedded()" [style.--panel-width.px]="panelWidth()">
      <section class="conversation" [hidden]="!embedded() && !layout.wide() && view() !== 'chat'">
        <div class="scroller" #scroller (scroll)="onScroll()">
          <div class="items" [attr.aria-busy]="!loaded()">
            @if (partial()) {
              <button class="btn small earlier" (click)="loadAll()"><app-icon name="chevron-down" [size]="14" /> Show earlier messages</button>
            }
            @for (item of shown(); track item.key) {
              @if (item.kind === 'steps') {
                <app-steps [steps]="item" (toggled)="toggleSteps(item.key)" />
              } @else if (item.kind === 'prompt') {
                <div class="prompt" [class.command]="item.command" [attr.data-anchor]="item.key">
                  @if (item.command) {
                    <div class="bubble"><app-icon name="terminal" [size]="13" /> {{ item.text }}</div>
                  } @else {
                    <div class="bubble">{{ item.text }}</div>
                  }
                  @if (item.origin !== 'composer') {
                    <span class="origin">from {{ item.origin }}</span>
                  }
                </div>
              } @else if (item.kind === 'text') {
                <div class="answer" [class.agent]="item.agent" [class.streaming]="item.streaming"><app-markdown [text]="item.text" /></div>
              } @else if (item.kind === 'thinking') {
                <details class="thinking" [class.agent]="item.agent">
                  <summary><app-icon name="sparkle" [size]="14" /> Thinking <app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" /></summary>
                  <div class="think-text">{{ item.text }}</div>
                </details>
              } @else if (item.kind === 'tool') {
                @if (isMapShow(item.tool)) {
                  <app-map-card [item]="item" [projectId]="chat()?.projectId ?? ''" />
                } @else {
                  <app-tool [item]="item" [root]="root()" />
                }
              } @else if (item.kind === 'ask') {
                <app-ask [item]="item" [root]="root()" [keys]="layout.desktop() && item.askId === openAsk()?.askId" (answer)="answer(item.askId, $event)" />
              } @else if (item.kind === 'question') {
                <app-question
                  [item]="item"
                  [keys]="layout.desktop() && item.askId !== null && item.askId === openAsk()?.askId"
                  (answer)="item.askId !== null && answer(item.askId, $event)"
                  (openConsole)="showConsole()"
                />
              } @else if (item.kind === 'end') {
                <div class="end" [class.stopped]="item.reason === 'aborted'" [attr.data-anchor]="item.key">
                  <app-icon [name]="item.reason === 'aborted' ? 'stop' : 'check'" [size]="12" [stroke]="2.2" />
                  {{ endLabel(item) }}
                </div>
              } @else if (item.kind === 'cleared') {
                <div class="divider" role="separator"><span>Context cleared</span></div>
              } @else if (item.kind === 'notice') {
                <div class="notice" [class.warn]="item.level === 'warning' || item.level === 'error'">
                  <app-icon [name]="item.level === 'warning' || item.level === 'error' ? 'alert' : 'info'" [size]="13" />
                  {{ item.text }}
                </div>
              }
            } @empty {
              @if (loaded() && embedded()) {
                <div class="empty-state intro beside">
                  <span class="glyph"><app-icon name="sheet" [size]="20" /></span>
                  <h2>Talk about the map</h2>
                  <p>Claude sees what you select on it, and shows you the parts it talks about.</p>
                  <p class="hint">Press <kbd>A</kbd> on the map to ask about what is selected.</p>
                </div>
              } @else if (loaded()) {
                <div class="empty-state intro">
                  <span class="glyph"><app-icon name="chat" [size]="20" /></span>
                  <h2>New chat in {{ projectName() }}</h2>
                  <p>Its own claude session, in <code>{{ root() }}</code>.</p>
                  <p class="hint">Your first message names the chat. <code>/model</code> and <code>/effort</code> set its model and effort; <kbd>/</kbd> lists every command.</p>
                </div>
              } @else {
                <div class="skeleton" aria-hidden="true">
                  <span class="line r w40"></span>
                  <span class="line w90"></span>
                  <span class="line w75"></span>
                  <span class="line w60"></span>
                </div>
              }
            }
            @if (working()) {
              <div class="working" role="status"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> Working</div>
            }
          </div>
        </div>

        <div class="dock">
          @if (waiting(); as wait) {
            <app-terminal-wait class="wait" [chatId]="wait.id" [folder]="wait.folder" [hint]="wait.hint" (openConsole)="showConsole()" (failed)="error.set($event)" />
          }
          @if (banner(); as b) {
            <div class="banner" [class.warn]="b.warn" role="status">
              <app-icon [name]="b.warn ? 'alert' : 'info'" [size]="15" />
              <span class="grow">{{ b.text }}</span>
              @if (b.console) {
                <button class="btn small" (click)="showConsole()"><app-icon name="terminal" [size]="13" /> Open Console</button>
              }
              @if (b.start) {
                <button class="btn small" (click)="start()"><app-icon name="play" [size]="12" /> Start now</button>
              }
            </div>
          }
          @if (error()) {
            <div class="banner error-banner" role="alert">
              <app-icon name="x-circle" [size]="15" />
              <span class="grow">{{ error() }}</span>
              <button class="icon-btn small-x" (click)="error.set('')" aria-label="Dismiss"><app-icon name="x" [size]="14" /></button>
            </div>
          }
          <app-composer
            [chatId]="chatId()"
            [busy]="chat()?.status === 'busy'"
            [queue]="chat()?.queue ?? []"
            [placeholder]="chat()?.status === 'busy' ? 'Queue a message for when Claude is done' : 'Message Claude'"
            (send)="send($event)"
            [mode]="chat()?.permissionMode ?? null"
            (interrupt)="interrupt()"
            (unqueue)="unqueue($event)"
            (cycleMode)="cycleMode()"
          />
        </div>
      </section>

      @if (!embedded() && (layout.wide() ? panel() !== null : view() !== 'chat')) {
        <aside class="panel" [attr.aria-label]="side() === 'changes' ? 'Changes' : side() === 'files' ? 'Files' : 'Console'">
          @if (layout.wide()) {
            <div class="resize" (pointerdown)="startResize($event)" title="Drag to resize" aria-hidden="true"></div>
          }
          <div class="panel-body" [class.files]="side() === 'files'">
            @if (side() === 'changes') {
              <app-changes [items]="items()" [root]="root()" />
            } @else if (side() === 'files') {
              @if (chat(); as c) {
                <app-files [projectId]="c.workdirId" [path]="openFile()?.path ?? null" [line]="openFile()?.line ?? null" [stamp]="toolStamp()" (go)="showFile(c.workdirId, $event)" />
              }
            } @else {
              <app-console [chatId]="chatId()" [running]="running()" />
            }
          </div>
        </aside>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    :host(.embedded) { height: auto; flex: 1; min-height: 0; }
    .intro.beside { padding-top: 6vh; }
    .topbar { position: relative; gap: var(--s3); }
    .title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .title.pad { padding-left: var(--s2); }
    .title-btn { border: 0; background: none; padding: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); text-align: left; max-width: 100%; border-radius: var(--r-sm); }
    .title-btn:hover { color: var(--accent); }
    .rename { font-size: var(--fs-md); font-weight: 600; height: 24px; padding: 0 6px; margin-left: -7px; border: 1px solid var(--accent); border-radius: var(--r-sm); background: var(--surface); box-shadow: 0 0 0 3px var(--accent-soft); outline: none; }
    .sub { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); white-space: nowrap; }
    .sub .status { gap: 6px; }
    .sub .status.attention { color: var(--waiting); font-weight: 500; }
    .sub .dot { width: 6px; height: 6px; }
    .sub .branch { display: inline-flex; align-items: center; gap: 4px; min-width: 0; font-family: var(--mono); color: var(--text); }
    .sep { color: var(--border-strong); }
    .engine { display: inline-block; height: 18px; line-height: 16px; padding: 0 7px; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; transition: color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease); }
    @media (max-width: 640px) { .engine .effort { display: none; } }
    .engine:hover { color: var(--accent); border-color: var(--accent-line); }
    .engine.own { color: var(--text); }
    .engine .effort { color: var(--faint); }
    .ctx { display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-sm); color: var(--muted); }
    .ctx .meter { width: 56px; height: 5px; }
    .ctx-label { color: var(--faint); }
    .ctx-pct { font-variant-numeric: tabular-nums; min-width: 28px; }
    .cost { font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; padding: 0 var(--s1); }
    .menu-anchor { position: relative; }
    .menu-backdrop { position: fixed; inset: 0; z-index: 20; }
    .menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 21; }
    .tabs { padding: var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--bg); }
    .tabs .seg { display: flex; }
    .tabs .seg button { flex: 1; height: 32px; font-size: var(--fs-ui); }
    .work { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); min-height: 0; }
    .work.split { grid-template-columns: minmax(0, 1fr) var(--panel-width, 460px); }
    .conversation { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    .conversation[hidden] { display: none; }
    .scroller { flex: 1; overflow-y: auto; overscroll-behavior: contain; scroll-padding-bottom: var(--s6); }
    .items { max-width: var(--measure); margin: 0 auto; padding: var(--s6) var(--s5) var(--s4); display: flex; flex-direction: column; gap: var(--s3); font-size: var(--fs-body); line-height: 1.65; }
    @media (max-width: 640px) { .items { padding: var(--s4) var(--s3) var(--s3); } }
    .earlier { align-self: center; margin-bottom: var(--s2); }
    .prompt { display: flex; flex-direction: column; align-items: flex-end; margin-top: var(--s4); }
    .prompt:first-child, .earlier + .prompt { margin-top: 0; }
    .bubble { max-width: min(85%, 620px); padding: 10px var(--s4); border-radius: var(--r-xl) var(--r-xl) var(--r-sm) var(--r-xl); background: var(--surface-2); border: 1px solid var(--border); color: var(--text-strong); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; animation: rise var(--t) var(--ease-out); }
    .prompt.command .bubble { display: inline-flex; align-items: center; gap: var(--s2); padding: 6px var(--s3); font-family: var(--mono); font-size: var(--fs-ui); color: var(--muted); background: transparent; border-style: dashed; border-radius: var(--r); }
    .origin { margin-top: var(--s1); font-size: var(--fs-xs); color: var(--faint); }
    .answer { color: var(--text); }
    .answer.agent, .thinking.agent { margin-left: var(--s5); padding-left: var(--s3); border-left: 2px solid var(--border-strong); font-size: var(--fs-md); }
    .menu .tick { margin-left: auto; color: var(--accent); }
    .answer.streaming ::ng-deep .md > :last-child::after { content: ''; display: inline-block; width: 7px; height: 1em; margin-left: 3px; border-radius: 1px; background: var(--accent); vertical-align: -0.15em; animation: pulse 1s infinite; }
    .thinking { color: var(--muted); font-size: var(--fs-ui); }
    .thinking summary { display: inline-flex; align-items: center; gap: 6px; padding: 2px var(--s2) 2px 6px; margin-left: -6px; border-radius: var(--r-sm); cursor: pointer; list-style: none; color: var(--muted); user-select: none; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .thinking summary::-webkit-details-marker { display: none; }
    .thinking summary:hover { background: var(--surface-2); color: var(--text); }
    .thinking .chev { color: var(--faint); transition: transform var(--t) var(--ease); }
    .thinking[open] .chev { transform: rotate(90deg); }
    .think-text { white-space: pre-wrap; margin: var(--s1) 0 0 7px; padding: var(--s1) 0 var(--s1) var(--s3); border-left: 2px solid var(--border); line-height: 1.6; font-style: italic; }
    .end { display: flex; align-items: center; gap: 6px; font-size: var(--fs-xs); color: var(--faint); font-variant-numeric: tabular-nums; margin-top: calc(var(--s1) * -1); }
    .end app-icon { color: var(--idle); }
    .end.stopped app-icon { color: var(--faint); }
    .divider { display: flex; align-items: center; gap: var(--s3); color: var(--faint); font-size: var(--fs-xs); font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; margin: var(--s3) 0; }
    .divider::before, .divider::after { content: ''; flex: 1; border-top: 1px dashed var(--border-strong); }
    .notice { align-self: center; display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); font-size: var(--fs-sm); line-height: 1.5; }
    .notice.warn { background: var(--waiting-soft); border-color: var(--waiting-line); color: var(--waiting); }
    .working { display: flex; align-items: center; gap: 10px; font-size: var(--fs-ui); color: var(--muted); }
    .dots { display: inline-flex; gap: 3px; }
    .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); animation: blink 1.2s infinite ease-in-out both; }
    .dots i:nth-child(2) { animation-delay: 0.15s; }
    .dots i:nth-child(3) { animation-delay: 0.3s; }
    @keyframes blink { 0%, 80%, 100% { opacity: 0.25; transform: scale(0.8); } 40% { opacity: 1; transform: scale(1); } }
    .intro { padding-top: 12vh; }
    .intro code { font-size: var(--fs-sm); }
    .intro .hint { margin-top: var(--s2); color: var(--faint); }
    .skeleton { display: flex; flex-direction: column; gap: var(--s3); padding-top: var(--s2); }
    .skeleton .line { height: 12px; border-radius: 6px; background: linear-gradient(90deg, var(--surface-2), var(--surface-3), var(--surface-2)); background-size: 200% 100%; animation: shimmer 1.4s linear infinite; }
    .skeleton .r { align-self: flex-end; height: 36px; border-radius: var(--r-xl); }
    .w40 { width: 40%; } .w60 { width: 60%; } .w75 { width: 75%; } .w90 { width: 90%; }
    @keyframes shimmer { to { background-position: -200% 0; } }
    .dock { flex: none; }
    .banner { display: flex; align-items: center; gap: 10px; max-width: var(--measure); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); padding: 6px 6px 6px var(--s3); border-radius: var(--r-lg); background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); font-size: var(--fs-ui); animation: rise var(--t) var(--ease-out); }
    .banner app-icon { flex: none; }
    .banner.warn { background: var(--waiting-soft); border-color: var(--waiting-line); color: var(--waiting); }
    .error-banner { background: var(--danger-soft); border-color: color-mix(in srgb, var(--danger) 35%, transparent); color: var(--danger); }
    .small-x { width: 28px; height: 28px; color: inherit; }
    .wait { display: block; max-width: var(--measure); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); }
    @media (max-width: 640px) { .banner, .wait { width: calc(100% - 2 * var(--s3)); } }
    .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .panel { position: relative; border-left: 1px solid var(--border); background: var(--sidebar); min-height: 0; min-width: 0; display: flex; }
    .panel-body { flex: 1; min-width: 0; overflow-y: auto; }
    .panel-body.files { display: flex; flex-direction: column; overflow: hidden; }
    .panel-body.files app-files { flex: 1; }
    .resize { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; z-index: 2; }
    .resize::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 2px; background: transparent; transition: background-color var(--t) var(--ease); }
    .resize:hover::after { background: var(--accent); }
  `,
})
export class ChatPage implements OnDestroy {
  readonly chatId = input.required<string>();
  /** Beside the map, in its panel: no header or panel of its own, and Esc stops Claude only from within it. */
  readonly embedded = input(false);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly isMapShow = isMapShow;
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly composer = viewChild(Composer);

  private model = new ChatModel();
  protected readonly items = signal<readonly Item[]>([]);
  private readonly fetched = signal<Chat | null>(null);
  protected readonly loaded = signal(false);
  protected readonly partial = signal(false);
  protected readonly error = signal('');
  protected readonly renaming = signal(false);
  protected readonly menu = signal(false);
  protected readonly panel = signal<Panel | null>(this.storedPanel());
  protected readonly panelWidth = signal(Number(localStorage.getItem(PANEL_WIDTH_KEY)) || 460);
  protected readonly view = signal<'chat' | Panel>('chat');
  /** What the side shows: the panel beside the chat, or the tab in its place on a phone. */
  protected readonly side = computed<Panel | null>(() => (this.layout.wide() ? this.panel() : this.view() === 'chat' ? null : (this.view() as Panel)));
  /** The file open in the Files panel; switching to another chat of the same project keeps it. */
  private readonly file = signal<(FileTarget & { projectId: string }) | null>(null);
  private readonly browser = viewChild(FileBrowser);
  private readonly injector = inject(Injector);
  /** The folded runs of steps unfolded here, by key. */
  protected readonly unfolded = signal<ReadonlySet<string>>(new Set());

  private stick = true;
  /** What was in sight when verbose mode was asked to change, to keep in sight once it has. */
  private anchor: { key: string; offset: number; verbose: boolean } | null = null;
  private pending: ChatEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Every event the stream brought since the chat opened, to apply again over a full reload. */
  private streamed: ChatEvent[] = [];
  private readonly listener = {
    onEvent: (event: ChatEvent) => this.onEvent(event),
    onDelta: (delta: Delta) => this.onDelta(delta),
  };

  protected readonly chat = computed(() => this.live.chats().get(this.chatId()) ?? this.fetched());
  /** Where its paths are read from: the chat's own worktree, or the project's folder. */
  protected readonly root = computed(() => this.chat()?.workdir ?? '');
  protected readonly projectName = computed(() => {
    const chat = this.chat();
    return chat === null ? '' : (this.workspace.project(chat.projectId)?.name ?? chat.projectPath.split('/').pop() ?? '');
  });
  protected readonly running = computed(() => (this.chat()?.status ?? 'stopped') !== 'stopped');
  /** The model and effort the chat runs on: as claude reports them, else as the chat sets them, else the defaults. */
  protected readonly engine = computed(() => {
    const chat = this.chat();
    if (chat === null) return null;
    const model = chat.reported?.model ?? chat.model;
    const effort = chat.reported?.effort ?? chat.effort;
    const own = chat.model !== null || chat.effort !== null;
    return {
      model: model ? modelName(model) : 'Default model',
      effort,
      own,
      title: `${own ? 'Set for this chat' : 'Your defaults'}. /model and /effort change them for this chat alone.`,
    };
  });

  /** The model chip: `/model ` in the box, its values listed. */
  protected pickModel(): void {
    this.composer()?.insert('/model ');
  }
  protected readonly needsYou = computed(() => (this.chat()?.asks.length ?? 0) > 0);
  protected readonly statusLabel = computed(() => {
    const chat = this.chat();
    if (chat === null) return '';
    return chat.asks.length > 0 ? 'Needs your answer' : STATUS_LABEL[chat.status];
  });
  protected readonly changeCount = computed(() => fileChanges(this.items()).length);
  protected readonly openFile = computed(() => {
    const file = this.file();
    return file !== null && file.projectId === this.chat()?.workdirId ? file : null;
  });
  /** Moves with each tool Claude finishes: files may have changed, so the Files panel reads them again. */
  protected readonly toolStamp = computed(() => this.items().reduce((count, item) => count + (item.kind === 'tool' && item.result !== undefined ? 1 : 0), 0));
  /** The newest request open in the chat, which the keys answer: a permission (Y, A, N), or Claude's questions. */
  protected readonly openAsk = computed<{ askId: string; question: boolean } | null>(() => {
    for (const item of [...this.items()].reverse()) {
      if (item.kind === 'ask' && item.state === 'open') return { askId: item.askId, question: false };
      if (item.kind === 'question' && item.ask === 'open' && item.askId !== null) return { askId: item.askId, question: true };
    }
    return null;
  });

  protected readonly context = computed(() => {
    const context = this.chat()?.usage?.context;
    if (context?.percent === undefined) return null;
    const used = context.tokens === undefined ? '' : `${tokens(context.tokens)} of `;
    return { percent: Math.round(context.percent), title: `Context: ${used}${tokens(context.window)} tokens` };
  });
  protected readonly cost = computed(() => {
    const usd = this.chat()?.usage?.cost?.usd;
    if (usd === undefined || usd === 0) return null;
    return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
  });

  private readonly busy = computed(() => this.chat()?.status === 'busy');
  /** A setting of the chat (so the phone and the Mac agree): every step in sight, or only what Claude says. */
  protected readonly verbose = computed(() => this.chat()?.verbose === true);
  /** What the conversation shows: every item when verbose, otherwise each run of steps folded into one line. */
  protected readonly shown = computed<readonly Entry[]>(() =>
    this.verbose() ? this.items() : quiet(this.items(), this.unfolded(), this.busy()),
  );

  protected readonly working = computed(() => {
    if (!this.busy()) return false;
    const shown = this.shown();
    // A folded turn that is running says so on its own line.
    if (shown.some((entry) => entry.kind === 'steps' && entry.live)) return false;
    const last = shown.at(-1);
    return (
      !(last?.kind === 'text' && last.streaming) &&
      !(last?.kind === 'tool' && last.result === undefined) &&
      last?.kind !== 'ask' &&
      !(last?.kind === 'question' && !last.done)
    );
  });

  /** A claude that waits in its terminal before connecting (the folder trust question, or it exited). */
  protected readonly waiting = computed(() => {
    const chat = this.chat();
    return chat?.status === 'starting' && chat.hint ? { id: chat.id, folder: chat.workdir, hint: chat.hint } : null;
  });

  protected readonly banner = computed<{ text: string; warn?: boolean; console?: boolean; start?: boolean } | null>(() => {
    const chat = this.chat();
    if (chat === null) return null;
    if (chat.status === 'stopped') {
      return { text: `This chat is stopped. Your next message ${chat.launched ? 'resumes' : 'starts'} it.`, start: true };
    }
    // What the terminal shows while claude waits there is the job of the card above.
    if (chat.status === 'starting') return chat.hint ? null : { text: 'Claude is starting…' };
    if (chat.status === 'waiting' && chat.asks.length === 0) {
      return { text: `Claude is waiting in the terminal${chat.waitingFor ? `: ${chat.waitingFor}` : ''}.`, warn: true, console: true };
    }
    return null;
  });

  constructor() {
    inject(FileOpener).handle((path, line) => {
      const chat = this.chat();
      const relative = chat === null ? null : inProject(path, chat.workdir);
      if (chat === null || relative === null) return;
      // Beside the map there is no Files panel: the file opens on the project's Files page (its own folder's copy).
      if (this.embedded()) {
        void this.router.navigate(['/p', chat.projectId, 'files'], { queryParams: { path: relative, line } });
        return;
      }
      this.showFile(chat.workdirId, { path: relative, line });
      this.showSide('files');
    });
    effect(() => {
      const id = this.chatId();
      untracked(() => void this.open(id));
    });
    effect(() => {
      const title = this.chat()?.title;
      if (title && !this.embedded()) document.title = title;
    });
    // Stay at the bottom while the conversation grows, unless scrolled up to read. Read where verbose mode changed,
    // and what was in sight stays where it was.
    afterRenderEffect(() => {
      this.shown();
      this.view();
      const element = this.scroller()?.nativeElement;
      if (element === undefined) return;
      const anchor = this.anchor;
      if (anchor !== null && anchor.verbose === this.verbose()) {
        this.anchor = null;
        const target = element.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(anchor.key)}"]`);
        if (!this.stick && target !== null) {
          element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
          return;
        }
      }
      if (this.stick) element.scrollTop = element.scrollHeight;
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.flushTimer);
    this.live.leave(this.listener);
  }

  private storedPanel(): Panel | null {
    const stored = localStorage.getItem(PANEL_KEY);
    return stored === 'none' ? null : stored === 'console' || stored === 'files' ? stored : 'changes';
  }

  private async open(id: string, all = false): Promise<void> {
    this.model = new ChatModel();
    this.items.set([]);
    this.pending = [];
    this.streamed = [];
    this.stick = true;
    this.anchor = null;
    this.loaded.set(false);
    this.error.set('');
    this.renaming.set(false);
    if (!all) {
      this.view.set('chat');
      this.unfolded.set(new Set());
    }
    const known = this.workspace.chat(id);
    this.fetched.set(known ?? null);
    try {
      const [chat, events] = await Promise.all([this.api.chat(id), this.api.events(id, all ? {} : { last: FIRST_EVENTS })]);
      if (id !== this.chatId()) return;
      this.fetched.set(chat);
      this.live.remember(chat);
      this.items.set(this.model.apply(events));
      this.partial.set(!all && events.length >= FIRST_EVENTS);
      this.loaded.set(true);
      this.live.open(id, this.model.after, this.listener);
    } catch (error) {
      if (id === this.chatId()) this.error.set((error as Error).message);
    }
  }

  protected async loadAll(): Promise<void> {
    const streamed = this.streamed;
    await this.open(this.chatId(), true);
    this.items.set(this.model.apply(streamed));
  }

  private onEvent(event: ChatEvent): void {
    if (event.chatId !== this.chatId()) return;
    this.streamed.push(event);
    this.pending.push(event);
    // Events come in bursts (a catch-up, a turn's end): one update for a burst.
    if (this.flushTimer === undefined) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        const events = this.pending;
        this.pending = [];
        this.items.set(this.model.apply(events));
      }, 30);
    }
  }

  private onDelta(delta: Delta): void {
    if (delta.chatId === this.chatId()) this.items.set(this.model.stream(delta));
  }

  protected onScroll(): void {
    const element = this.scroller()?.nativeElement;
    if (element !== undefined) this.stick = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  }

  protected onKey(event: KeyboardEvent): void {
    // ⌘P goes to a file, ⇧⌘F searches the files: in the Files panel, opened for it. They work while typing too.
    // Beside the map there is no Files panel to open them in.
    if ((isGoToFile(event) || isSearchFiles(event)) && !this.embedded()) {
      event.preventDefault();
      const goTo = isGoToFile(event);
      this.showSide('files');
      afterNextRender(() => (goTo ? this.browser()?.openQuickOpen() : this.browser()?.openSearch()), { injector: this.injector });
      return;
    }
    // Ctrl+O, as in Claude Code's own terminal: every step, or only what Claude says. It works while typing too.
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      this.toggleVerbose();
      return;
    }
    if (event.key === 'Escape') {
      // Beside the map, Esc there is the map's.
      if (this.embedded() && !this.host.nativeElement.contains(event.target as Node | null)) return;
      if (this.menu()) {
        this.menu.set(false);
        return;
      }
      if (this.chat()?.status === 'busy' && !event.defaultPrevented) {
        event.preventDefault();
        this.interrupt();
      }
      return;
    }
    // y, a or n answer the newest open permission request, when no text field has the keys. Claude's questions take
    // their own keys (digits and Enter, in the question card).
    const ask = this.openAsk();
    if (ask !== null && !ask.question && !isTyping(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'y' || key === 'a' || key === 'n') {
        event.preventDefault();
        void this.answer(ask.askId, { allow: key !== 'n', always: key === 'a' });
      }
    }
  }

  /** Whether a key is this chat's to take: y, a or n while a permission request waits and no text field has the keys. */
  wantsKey(event: KeyboardEvent): boolean {
    const ask = this.openAsk();
    return ask !== null && !ask.question && !isTyping(event.target) && ['y', 'a', 'n'].includes(event.key.toLowerCase());
  }

  /** Adds `text` to what is in the chat's box, as "Ask about this" on the map does, with the caret at its end. */
  draft(text: string): void {
    addToDraft(this.chatId(), text);
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? text);
  }

  /** The map opens with this chat beside it. */
  protected besideMap(): void {
    const chat = this.chat();
    if (chat !== null) localStorage.setItem(besideChatKey(chat.projectId), chat.id);
  }

  protected async send(text: string): Promise<void> {
    this.stick = true;
    await this.act(() => this.api.send(this.chatId(), text));
  }

  protected interrupt(): void {
    void this.act(() => this.api.interrupt(this.chatId()));
  }

  /** Shift+Tab in the terminal; the chat's mode changes once claude says where it landed. */
  protected cycleMode(): void {
    void this.act(() => this.api.cycleMode(this.chatId()));
  }

  protected unqueue(index: number): void {
    void this.act(() => this.api.unqueue(this.chatId(), index));
  }

  protected start(): void {
    void this.act(() => this.api.start(this.chatId()));
  }

  protected stop(): void {
    void this.act(() => this.api.stop(this.chatId()));
  }

  /** Answers a permission request, or Claude's questions (`answers`, one per question; `allow: false` declines them). */
  protected async answer(askId: string, answer: { allow: boolean; always?: boolean; answers?: string[] }): Promise<void> {
    await this.act(() => this.api.answer(this.chatId(), askId, answer));
    this.composer()?.focus();
  }

  protected async archive(): Promise<void> {
    const chat = this.chat();
    if (chat === null || !confirm(`Archive "${chat.title}"? Its claude session stops; the history stays.`)) return;
    await this.act(() => this.api.archive(chat.id));
    await this.router.navigate(['/p', chat.projectId]);
  }

  protected startRename(): void {
    this.renaming.set(true);
    setTimeout(() => (document.querySelector('input.rename') as HTMLInputElement | null)?.select());
  }

  protected async saveTitle(title: string): Promise<void> {
    this.renaming.set(false);
    if (title.trim() && title !== this.chat()?.title) await this.act(() => this.api.rename(this.chatId(), title.trim()));
  }

  protected async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      prompt('Copy this:', text);
    }
  }

  protected togglePanel(panel: Panel): void {
    this.panel.set(this.panel() === panel ? null : panel);
    localStorage.setItem(PANEL_KEY, this.panel() ?? 'none');
  }

  /** Shows or folds away every step in this chat, on each device it is open on. What is in sight stays in sight. */
  protected toggleVerbose(): void {
    const chat = this.chat();
    if (chat === null) return;
    this.anchor = this.inSight(!chat.verbose);
    void this.act(() => this.api.setVerbose(chat.id, !chat.verbose));
  }

  /** The first prompt or turn end in sight, and how far down: both show in either mode, so the view can keep to it. */
  private inSight(verbose: boolean): { key: string; offset: number; verbose: boolean } | null {
    const element = this.scroller()?.nativeElement;
    if (element === undefined) return null;
    const top = element.getBoundingClientRect().top;
    for (const found of Array.from(element.querySelectorAll<HTMLElement>('[data-anchor]'))) {
      const box = found.getBoundingClientRect();
      if (box.bottom > top) return { key: found.dataset['anchor'] ?? '', offset: box.top - top, verbose };
    }
    return null;
  }

  /** Unfolds a run of steps in place, or folds it again. The view stays put: the steps open below their line. */
  protected toggleSteps(key: string): void {
    const unfolded = new Set(this.unfolded());
    if (unfolded.delete(key)) {
      this.unfolded.set(unfolded);
      return;
    }
    unfolded.add(key);
    this.stick = false;
    this.unfolded.set(unfolded);
  }

  protected showConsole(): void {
    this.showSide('console');
  }

  private showSide(panel: Panel): void {
    if (this.layout.wide()) {
      this.panel.set(panel);
      localStorage.setItem(PANEL_KEY, panel);
    } else {
      this.view.set(panel);
    }
  }

  protected showFile(projectId: string, target: FileTarget): void {
    this.file.set({ projectId, ...target });
  }

  protected startResize(start: PointerEvent): void {
    start.preventDefault();
    const from = this.panelWidth();
    const move = (event: PointerEvent) => {
      this.panelWidth.set(Math.min(Math.max(from + start.clientX - event.clientX, 320), Math.max(320, window.innerWidth - 640)));
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      localStorage.setItem(PANEL_WIDTH_KEY, String(this.panelWidth()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  protected endLabel(item: EndItem): string {
    const parts = [item.reason === 'aborted' ? 'Stopped' : item.reason === 'answer' ? 'Done' : item.reason];
    if (item.durationMs) parts.push(seconds(item.durationMs));
    if (item.outputTokens) parts.push(`${tokens(item.outputTokens)} tokens out`);
    return parts.join(' · ');
  }

  private async act<T>(action: () => Promise<T>): Promise<void> {
    try {
      const result = await action();
      if (result !== null && typeof result === 'object' && 'status' in result) this.live.remember(result as unknown as Chat);
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }
}
