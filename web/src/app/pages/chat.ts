import { NgTemplateOutlet } from '@angular/common';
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
import { Api, type Answer, type Chat, type ChatEvent, type Delta } from '../api';
import { AskCard } from '../chat/ask-card';
import { QuestionCard } from '../chat/question-card';
import { PlanCard } from '../chat/plan-card';
import { Changes, fileChanges } from '../chat/changes';
import { Composer, type Engine } from '../chat/composer';
import { Console } from '../chat/console';
import { FileBrowser, type FileTarget, isGoToFile, isSearchFiles } from '../files/browser';
import { FileOpener } from '../files/opener';
import { inProject } from '../files/paths';
import { StepsLine } from '../chat/steps';
import { TerminalWait } from '../chat/terminal-wait';
import { Icon } from '../icon';
import { ToolRow } from '../chat/tool-row';
import { ShowCard } from '../chat/show-card';
import { ChatModel, isShow, quiet, type Entry, type Item } from '../chat-model';
import { ChatActions } from '../chat-actions';
import { ContextMenu } from '../context-menu';
import { addToDraft, draftKey } from '../drafts';
import { Shows } from '../map/shows';
import { ChatAtHand } from '../workbench/at-hand';
import type { DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { modelName, seconds, STATUS_LABEL, tokens } from '../format';
import { isDictateKey, isWriting } from '../keys';
import { readFor, Voice } from '../voice';
import { Layout } from '../layout';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Workspace } from '../workspace';

type Panel = 'changes' | 'console' | 'files';
type EndItem = Extract<Item, { kind: 'end' }>;

/** How many of a chat's latest events open with it; the rest on request. */
const FIRST_EVENTS = 800;


@Component({
  selector: 'app-chat',
  imports: [NgTemplateOutlet, RouterLink, Workbench, DockTabBody, Markdown, ToolRow, ShowCard, AskCard, QuestionCard, PlanCard, Composer, Changes, Console, StepsLine, TerminalWait, FileBrowser, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '(document:keyup)': 'onKeyUp($event)', '[class.embedded]': 'embedded()' },
  providers: [FileOpener],
  template: `
    @if (embedded()) {
      <ng-container [ngTemplateOutlet]="conversation" />
    } @else {
    <app-workbench surface="chat" surfaceLabel="Chat" surfaceIcon="chat" initial="changes" [defaultWidth]="460" [tabs]="tabs()" [back]="chat() ? ['/p', chat()!.projectId] : ['/']">
      <ng-container ngProjectAs="[workbenchHead]">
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
      }
      </ng-container>
      <button
        #more
        workbenchEnd
        type="button"
        class="icon-btn"
        [class.on]="contextMenu.isFrom(more)"
        (click)="openMore(more)"
        aria-label="More"
        aria-haspopup="menu"
        [attr.aria-expanded]="contextMenu.isFrom(more)"
      >
        <app-icon name="more" [size]="18" />
      </button>
      <ng-container [ngTemplateOutlet]="conversation" />
      <ng-template dockTab="changes"><app-changes [items]="items()" [root]="root()" /></ng-template>
      <ng-template dockTab="console"><app-console [chatId]="chatId()" [running]="running()" /></ng-template>
      <ng-template dockTab="files" fill>
        @if (chat(); as c) {
          <app-files [projectId]="c.workdirId" [path]="openFile()?.path ?? null" [line]="openFile()?.line ?? null" [end]="openFile()?.end ?? null" [stamp]="toolStamp()" (go)="showFile(c.workdirId, $event)" />
        }
      </ng-template>
    </app-workbench>
    }

    <ng-template #conversation>
      <section class="conversation">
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
                  @if (item.spoken) {
                    <span class="origin spoken"><app-icon name="mic" [size]="11" [stroke]="2" /> spoken</span>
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
                @if (isShow(item.tool); as surface) {
                  <app-show-card [item]="item" [surface]="surface" [projectId]="chat()?.projectId ?? ''" />
                } @else {
                  <app-tool [item]="item" [root]="root()" />
                }
              } @else if (item.kind === 'ask') {
                <app-ask [item]="item" [root]="root()" [keys]="layout.desktop() && item.askId === openAsk()?.askId" [error]="answerError(item.askId)" (answer)="answer(item.askId, $event)" />
              } @else if (item.kind === 'question') {
                <app-question
                  [item]="item"
                  [keys]="layout.desktop() && item.askId !== null && item.askId === openAsk()?.askId"
                  [error]="answerError(item.askId)"
                  (answer)="item.askId !== null && answer(item.askId, $event)"
                  (openConsole)="showConsole()"
                />
              } @else if (item.kind === 'plan') {
                <app-plan-card
                  [item]="item"
                  [projectId]="chat()?.projectId ?? ''"
                  [keys]="layout.desktop() && item.askId !== null && item.askId === openAsk()?.askId"
                  [error]="answerError(item.askId)"
                  (answer)="item.askId !== null && answer(item.askId, $event)"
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
                  <span class="glyph"><app-icon [name]="intro()?.icon ?? 'chat'" [size]="20" /></span>
                  <h2>{{ intro()?.title ?? 'New chat' }}</h2>
                  <p>{{ intro()?.text }}</p>
                  @if (intro()?.hint; as hint) {
                    <p class="hint">{{ hint }}</p>
                  }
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
            [placeholder]="chat()?.status === 'busy' ? 'Queue a message' : 'Message Claude'"
            (send)="send($event)"
            (said)="send($event, true)"
            [voiceMode]="voiceOn()"
            (voiceOff)="voice.set(chatId(), false)"
            [mode]="chat()?.permissionMode ?? null"
            [engine]="engine()"
            [branch]="chat()?.branch ?? null"
            [projectId]="chat()?.projectId ?? null"
            (failed)="error.set($event)"
            (interrupt)="interrupt()"
            (unqueue)="unqueue($event)"
            (cycleMode)="cycleMode()"
          />
        </div>
      </section>

    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    :host(.embedded) { height: auto; flex: 1; min-height: 0; }
    .intro.beside { padding-top: 6vh; }
    .title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .title.pad { padding-left: var(--s2); }
    .title-btn { border: 0; background: none; padding: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); text-align: left; max-width: 100%; border-radius: var(--r-sm); }
    .title-btn:hover { color: var(--accent); }
    .rename { font-size: var(--fs-md); font-weight: 600; height: 24px; padding: 0 6px; margin-left: -7px; border: 1px solid var(--accent); border-radius: var(--r-sm); background: var(--surface); box-shadow: 0 0 0 1px var(--accent); outline: none; }
    .sub { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); white-space: nowrap; }
    .sub .status { gap: 6px; }
    .sub .status.attention { color: var(--waiting); font-weight: 500; }
    .sub .dot { width: 6px; height: 6px; }
    .sep { color: var(--border-strong); }
    .ctx { display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-sm); color: var(--muted); }
    .ctx .meter { width: 56px; height: 5px; }
    .ctx-label { color: var(--faint); }
    .ctx-pct { font-variant-numeric: tabular-nums; min-width: 28px; }
    .cost { font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; padding: 0 var(--s1); }
    .conversation { flex: 1; display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    .scroller { flex: 1; overflow-y: auto; overscroll-behavior: contain; scroll-padding-bottom: var(--s6); }
    .items { max-width: var(--measure); margin: 0 auto; padding: var(--s6) var(--s5) var(--s4); display: flex; flex-direction: column; gap: var(--s3); font-size: var(--fs-body); line-height: 1.65; }
    @media (max-width: 640px) { .items { padding: var(--s4) var(--s3) var(--s3); } }
    .earlier { align-self: center; margin-bottom: var(--s2); }
    .prompt { display: flex; flex-direction: column; align-items: flex-end; margin-top: var(--s4); }
    .prompt:first-child, .earlier + .prompt { margin-top: 0; }
    .bubble { max-width: min(85%, 620px); padding: 10px var(--s4); border-radius: var(--r-xl) var(--r-xl) var(--r-sm) var(--r-xl); background: var(--surface-2); border: 1px solid var(--border); color: var(--text-strong); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; animation: rise var(--t) var(--ease-out); }
    .prompt.command .bubble { display: inline-flex; align-items: center; gap: var(--s2); padding: 6px var(--s3); font-family: var(--mono); font-size: var(--fs-ui); color: var(--muted); background: transparent; border-style: dashed; border-radius: var(--r); }
    .origin { margin-top: var(--s1); font-size: var(--fs-xs); color: var(--faint); }
    .origin.spoken { display: inline-flex; align-items: center; gap: 4px; }
    .answer { color: var(--text); }
    .answer.agent, .thinking.agent { margin-left: var(--s5); padding-left: var(--s3); border-left: 2px solid var(--border-strong); font-size: var(--fs-md); }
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
    /* What happened to the chat, said quietly between the turns; a warning gets a box of its own. */
    .notice { align-self: center; max-width: min(100%, 60ch); padding: 2px var(--s2); color: var(--muted); font-size: var(--fs-sm); line-height: 1.5; text-align: center; text-wrap: balance; }
    .notice app-icon { display: inline-flex; vertical-align: -2px; margin-right: 6px; }
    .notice.warn { padding: 6px var(--s3); border: 1px solid var(--waiting-line); border-radius: var(--r); background: var(--waiting-soft); color: var(--waiting); text-align: left; }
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
  `,
})
export class ChatPage implements OnDestroy {
  readonly chatId = input.required<string>();
  /** Beside the map, in its panel: no header or panel of its own, and Esc stops Claude only from within it. */
  readonly embedded = input(false);
  /** What the empty chat says when docked beside a surface. */
  readonly intro = input<DockIntro | null>(null);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly isShow = isShow;
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  private readonly actions = inject(ChatActions);
  protected readonly voice = inject(Voice);
  /** Voice mode, for this chat on this device. */
  protected readonly voiceOn = computed(() => this.voice.on(this.chatId()));
  private readonly shows = inject(Shows);
  protected readonly contextMenu = inject(ContextMenu);
  private readonly atHand = inject(ChatAtHand);
  protected readonly layout = inject(Layout);
  private readonly bench = viewChild(Workbench);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly composer = viewChild(Composer);

  private model = new ChatModel();
  protected readonly items = signal<readonly Item[]>([]);
  private readonly fetched = signal<Chat | null>(null);
  protected readonly loaded = signal(false);
  protected readonly partial = signal(false);
  protected readonly error = signal('');
  protected readonly renaming = signal(false);
  /** The dock tab in sight: beside the chat, or on a phone in its place. */
  protected readonly side = computed(() => this.bench()?.shown() ?? null);
  /** The file open in the Files panel; switching to another chat of the same project keeps it. */
  private readonly file = signal<(FileTarget & { projectId: string }) | null>(null);
  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;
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
  protected readonly engine = computed<Engine | null>(() => {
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
  protected readonly needsYou = computed(() => (this.chat()?.asks.length ?? 0) > 0);
  protected readonly statusLabel = computed(() => {
    const chat = this.chat();
    if (chat === null) return '';
    return chat.asks.length > 0 ? 'Needs your answer' : STATUS_LABEL[chat.status];
  });
  protected readonly changeCount = computed(() => fileChanges(this.items()).length);
  /** The dock beside the chat: what it did (its changes and its terminal), and the project's files. */
  protected readonly tabs = computed<DockTab[]>(() => [
    { id: 'changes', label: 'Changes', icon: 'diff', count: this.changeCount() },
    { id: 'console', label: 'Console', icon: 'terminal' },
    { id: 'files', label: 'Files', icon: 'code', title: "The project's files (⌘P goes to one)" },
  ]);
  protected readonly openFile = computed(() => {
    const file = this.file();
    return file !== null && file.projectId === this.chat()?.workdirId ? file : null;
  });
  /** Moves with each tool Claude finishes: files may have changed, so the Files panel reads them again. */
  protected readonly toolStamp = computed(() => this.items().reduce((count, item) => count + (item.kind === 'tool' && item.result !== undefined ? 1 : 0), 0));
  /**
   * The newest request open in the chat, which the keys answer: a permission (Y, A, N, taken here), Claude's questions
   * or its plan (their cards take their own keys).
   */
  protected readonly openAsk = computed<{ askId: string; kind: 'ask' | 'question' | 'plan' } | null>(() => {
    for (const item of [...this.items()].reverse()) {
      if (item.kind === 'ask' && item.state === 'open') return { askId: item.askId, kind: 'ask' };
      if ((item.kind === 'question' || item.kind === 'plan') && item.ask === 'open' && item.askId !== null) return { askId: item.askId, kind: item.kind };
    }
    return null;
  });
  /** Why an answer did not go through, by its request: said on the request's card. */
  private readonly answerErrors = signal<ReadonlyMap<string, string>>(new Map());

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
      !(last?.kind === 'question' && !last.done) &&
      !(last?.kind === 'plan' && !last.done)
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
    inject(FileOpener).handle((path, line, end) => {
      const chat = this.chat();
      const relative = chat === null ? null : inProject(path, chat.workdir);
      if (chat === null || relative === null) return;
      // Docked beside a surface there is no Files tab: the file opens in the middle, in the project's files.
      if (this.embedded()) {
        void this.router.navigate(['/p', chat.projectId, 'files'], { queryParams: { path: relative, line, end } });
        return;
      }
      this.showFile(chat.workdirId, { path: relative, line, end });
      this.showSide('files');
    });
    // What a chat's Claude shows in the project's files, in the Files tab while it is open: it never opens the tab.
    effect(() => {
      const told = this.live.shown();
      const chat = this.chat();
      if (told === null || told.surface !== 'files' || told.show === this.lastTold || chat === null || told.projectPath !== chat.projectPath) return;
      this.lastTold = told.show;
      if (this.embedded() || this.side() !== 'files') return;
      untracked(() => this.showFile(chat.workdirId, { path: told.show.path, line: told.show.line, end: told.show.end }));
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
      this.side();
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
    this.voice.stop();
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
      this.bench()?.showSurface();
      this.unfolded.set(new Set());
    }
    const known = this.workspace.chat(id);
    this.fetched.set(known ?? null);
    try {
      const [chat, events] = await Promise.all([this.api.chat(id), this.api.events(id, all ? {} : { last: FIRST_EVENTS })]);
      if (id !== this.chatId()) return;
      this.fetched.set(chat);
      this.live.remember(chat);
      // A chat opened on its own page is the one at hand in its project, docked beside its other surfaces.
      if (!this.embedded()) this.atHand.set(chat.projectId, chat.id);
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
    this.voiced(event);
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
    // Ctrl+M dictates into the box: held to talk, or tapped to start and stop. It works while typing too.
    if (isDictateKey(event)) {
      this.composer()?.dictateKeyDown(event);
      return;
    }
    // Esc while dictating drops the recording, and while an answer is read it stops the reading: neither stops Claude.
    if (event.key === 'Escape' && this.composer()?.dictating()) {
      event.preventDefault();
      this.composer()?.cancelDictation();
      return;
    }
    if (event.key === 'Escape' && this.voice.speaking()) {
      event.preventDefault();
      this.voice.stop();
      return;
    }
    if (event.key === 'Escape') {
      // Beside the map, Esc there is the map's.
      if (this.embedded() && !this.host.nativeElement.contains(event.target as Node | null)) return;
      if (this.chat()?.status === 'busy' && !event.defaultPrevented) {
        event.preventDefault();
        this.interrupt();
      }
      return;
    }
    // y, a or n answer the newest open permission request, when nothing is being written (an empty composer is not).
    // Claude's questions take their own keys (digits and Enter, in the question card).
    const ask = this.openAsk();
    if (ask?.kind === 'ask' && !isWriting(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'y' || key === 'a' || key === 'n') {
        event.preventDefault();
        void this.answer(ask.askId, { allow: key !== 'n', always: key === 'a' });
      }
    }
  }

  /** A key let go: Ctrl or M ends a dictation held down with Ctrl+M. */
  protected onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Control' || event.key.toLowerCase() === 'm') this.composer()?.dictateKeyUp();
  }

  /** Whether a key is this chat's to take: y, a or n while a permission request waits and no text field has the keys. */
  wantsKey(event: KeyboardEvent): boolean {
    const ask = this.openAsk();
    if (ask === null || isWriting(event.target)) return false;
    const key = event.key.toLowerCase();
    return ask.kind === 'ask' ? ['y', 'a', 'n'].includes(key) : ask.kind === 'plan' ? ['y', 'n'].includes(key) : /^[1-9]$/.test(key);
  }

  /** Adds `text` to what is in the chat's box, as "Ask about this" on the map does, with the caret at its end. */
  draft(text: string): void {
    addToDraft(this.chatId(), text);
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? text);
  }

  /** The map opens with this chat beside it. */
  protected besideMap(): void {
    const chat = this.chat();
    if (chat !== null) this.shows.putBeside(chat.projectId, chat.id);
  }

  /** The ⋯ button: the chat's menu, the same as on its row in the sidebar. */
  protected openMore(button: HTMLElement): void {
    const chat = this.chat();
    if (chat === null) return;
    const items = this.actions.menu(chat, {
      page: true,
      act: (action) => void this.act(action),
      rename: () => this.startRename(),
      verbose: () => this.toggleVerbose(),
    });
    this.contextMenu.toggle(items, button);
  }

  /** Shows the chat's draft as kept, after it was written elsewhere (a chat started with one). */
  reloadDraft(): void {
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? '');
  }

  protected async send(text: string, spoken = false): Promise<void> {
    this.stick = true;
    await this.act(() => this.api.send(this.chatId(), text, spoken));
  }

  /** In voice mode, reads aloud what the stream brings for the person to hear: an answer, or that Claude waits. */
  private voiced(event: ChatEvent): void {
    if (!this.voiceOn()) return;
    const pieces = readFor(event);
    if (pieces.length > 0) this.voice.say(pieces);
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

  /**
   * Answers a permission request, Claude's questions (`answers`, one per question; `allow: false` declines them), or its
   * plan (`allow: false` sends it back, with the person's `message`). What goes wrong is said on the request's card.
   */
  protected async answer(askId: string, answer: Answer): Promise<void> {
    let failed = '';
    try {
      await this.api.answer(this.chatId(), askId, answer);
    } catch (error) {
      failed = (error as Error).message || 'the hub did not take the answer';
    }
    this.answerErrors.update((errors) => {
      const next = new Map(errors);
      if (failed) next.set(askId, failed);
      else next.delete(askId);
      return next;
    });
    this.composer()?.focus();
  }

  protected answerError(askId: string | null): string {
    return askId === null ? '' : (this.answerErrors().get(askId) ?? '');
  }

  protected startRename(): void {
    this.renaming.set(true);
    setTimeout(() => (document.querySelector('input.rename') as HTMLInputElement | null)?.select());
  }

  protected async saveTitle(title: string): Promise<void> {
    this.renaming.set(false);
    if (title.trim() && title !== this.chat()?.title) await this.act(() => this.api.rename(this.chatId(), title.trim()));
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
    this.bench()?.show(panel);
  }

  protected showFile(projectId: string, target: FileTarget): void {
    this.file.set({ projectId, ...target });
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
