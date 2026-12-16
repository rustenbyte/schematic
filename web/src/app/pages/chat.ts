import { NgTemplateOutlet } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Answer, type Chat, type ChatEvent, type Delta } from '../api';
import { AskCard } from '../chat/ask-card';
import { QuestionCard } from '../chat/question-card';
import { PlanCard } from '../chat/plan-card';
import { WorkCard } from '../chat/work-card';
import { ChainCard } from '../chat/chain-card';
import { Changes, fileChanges } from '../chat/changes';
import { Composer, type Engine } from '../chat/composer';
import { Console } from '../chat/console';
import { isGoToFile, isSearchFiles } from '../files/browser';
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
import { TitleEdit } from '../workbench/views';
import type { DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { modelName, seconds, tokens } from '../format';
import { isDictateKey, isWriting } from '../keys';
import { readFor, Voice } from '../voice';
import { Layout } from '../layout';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Workspace } from '../workspace';

type Panel = 'changes' | 'console';
type EndItem = Extract<Item, { kind: 'end' }>;

/** How many of a chat's latest events open with it; the rest on request. */
const FIRST_EVENTS = 800;


@Component({
  selector: 'app-chat',
  imports: [NgTemplateOutlet, Workbench, DockTabBody, Markdown, ToolRow, ShowCard, AskCard, QuestionCard, PlanCard, WorkCard, ChainCard, Composer, Changes, Console, StepsLine, TerminalWait, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '(document:keyup)': 'onKeyUp($event)', '[class.embedded]': 'embedded()' },
  providers: [FileOpener],
  template: `
    @if (embedded()) {
      <ng-container [ngTemplateOutlet]="conversation" />
    } @else {
    <app-workbench surface="chat" surfaceLabel="Chat" surfaceIcon="chat" initial="changes" [defaultWidth]="460" [projectId]="chat()?.projectId ?? ''" [chatId]="chatId()" [tabs]="tabs()" [back]="chat() ? ['/p', chat()!.projectId] : ['/']">
      <ng-container ngProjectAs="[workbenchEnd]">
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
      <button
        #more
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
      </ng-container>
      <ng-container [ngTemplateOutlet]="conversation" />
      <ng-template dockTab="changes"><app-changes [items]="items()" [root]="root()" /></ng-template>
      <ng-template dockTab="console"><app-console [chatId]="chatId()" [running]="running()" /></ng-template>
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
                  @if (item.chain) {
                    <span class="origin spoken"><app-icon name="chain" [size]="11" [stroke]="2" /> from the chain</span>
                  } @else if (item.origin !== 'composer') {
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
              } @else if (item.kind === 'work') {
                <app-work-card
                  [item]="item"
                  [chatId]="chatId()"
                  [projectId]="chat()?.projectId ?? ''"
                  [keys]="layout.desktop() && item.workId === openAsk()?.askId"
                />
              } @else if (item.kind === 'chain') {
                <app-chain-card [chainId]="item.chainId" />
              } @else if (item.kind === 'chain-step') {
                <div class="notice">
                  <app-icon name="chain" [size]="13" />
                  Step {{ item.step }} of {{ item.of }} of the chain “{{ item.title }}”.
                  @if (item.plannedIn !== chatId()) {
                    <button type="button" class="inline-link" (click)="openWorkflow(item.plannedIn)">Open the chain</button>
                  }
                </div>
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
                  <h2>{{ intro()?.title ?? 'New workflow' }}</h2>
                  <p>{{ intro()?.text }}</p>
                  @if (intro()?.hint; as hint) {
                    <p class="hint">{{ hint }}</p>
                  }
                </div>
              } @else if (loaded()) {
                <div class="empty-state intro">
                  <span class="glyph"><app-icon name="chat" [size]="20" /></span>
                  <h2>New workflow in {{ projectName() }}</h2>
                  <p>Its own claude session, in <code>{{ root() }}</code>.</p>
                  <p class="hint">Your first message names the workflow. Its worktree, branch and app are its own. <code>/model</code> and <code>/effort</code> set its model and effort; <kbd>/</kbd> lists every command.</p>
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
              @if (b.chain) {
                <button class="btn small" (click)="openWorkflow(b.chain)"><app-icon name="chain" [size]="13" /> Open the chain</button>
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
            [base]="chat()?.baseChosen ? (chat()?.base ?? null) : null"
            [projectId]="chat()?.projectId ?? null"
            (failed)="error.set($event)"
            (interrupt)="interrupt()"
            (unqueue)="unqueue($event)"
            (sendNow)="sendNow()"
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
    .inline-link { margin-left: 4px; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }
    .inline-link:hover { text-decoration: underline; text-underline-offset: 2px; }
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
    /* As wide as the messages and the box under it: the measure less their padding. */
    .banner { display: flex; align-items: center; gap: 10px; max-width: calc(var(--measure) - 2 * var(--s5)); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); padding: 6px 6px 6px var(--s3); border-radius: var(--r-lg); background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); font-size: var(--fs-ui); animation: rise var(--t) var(--ease-out); }
    .banner app-icon { flex: none; }
    .banner.warn { background: var(--waiting-soft); border-color: var(--waiting-line); color: var(--waiting); }
    .error-banner { background: var(--danger-soft); border-color: color-mix(in srgb, var(--danger) 35%, transparent); color: var(--danger); }
    .small-x { width: 28px; height: 28px; color: inherit; }
    .wait { display: block; max-width: calc(var(--measure) - 2 * var(--s5)); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); }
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
  protected readonly contextMenu = inject(ContextMenu);
  private readonly titleEdit = inject(TitleEdit);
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
  /** The dock tab in sight: beside the chat, or on a phone in its place. */
  protected readonly side = computed(() => this.bench()?.shown() ?? null);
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
  protected readonly changeCount = computed(() => fileChanges(this.items()).length);
  /** The dock beside the chat: what it did, its changes and its terminal. Its files are a view of their own. */
  protected readonly tabs = computed<DockTab[]>(() => [
    { id: 'changes', label: 'Changes', icon: 'diff', count: this.changeCount() },
    { id: 'console', label: 'Console', icon: 'terminal' },
  ]);
  /**
   * The newest request open in the chat, which the keys answer: a permission (Y, A, N, taken here), Claude's questions,
   * its plan or its work to accept (their cards take their own keys; a work's is its id).
   */
  protected readonly openAsk = computed<{ askId: string; kind: 'ask' | 'question' | 'plan' | 'work' } | null>(() => {
    for (const item of [...this.items()].reverse()) {
      if (item.kind === 'ask' && item.state === 'open') return { askId: item.askId, kind: 'ask' };
      if (item.kind === 'work' && item.state === 'open') return { askId: item.workId, kind: 'work' };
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

  protected readonly banner = computed<{ text: string; warn?: boolean; console?: boolean; start?: boolean; chain?: string } | null>(() => {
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
    // A step of a chain at work: nobody needs to attend it, until the chain pauses here.
    const chain = chat.chain ?? null;
    if (chain !== null && chain.step !== null && (chain.stepState === 'working' || chain.stepState === 'checking')) {
      const step = `Step ${chain.step} of ${chain.of} of the chain “${chain.title}”`;
      if (chain.state === 'running') return { text: `${step}, unattended: its questions take the recommended option, and its work is merged once its checks pass.`, chain: chain.plannedIn };
      if (chain.state === 'paused') return { text: `${step}, paused here: this workflow is yours until you resume the chain.`, warn: true, chain: chain.plannedIn };
    }
    return null;
  });

  constructor() {
    // A file the chat names opens in the workflow's Files view, at its lines.
    inject(FileOpener).handle((path, line, end) => {
      const chat = this.chat();
      const relative = chat === null ? null : inProject(path, chat.workdir);
      if (chat === null || relative === null) return;
      void this.router.navigate(['/c', chat.id, 'files'], { queryParams: { path: relative, line, end } });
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
    // ⌘P goes to a file, ⇧⌘F searches the files: in the workflow's Files view, opened for it. They work while typing.
    // Docked beside another view, that view has the keys.
    if ((isGoToFile(event) || isSearchFiles(event)) && !this.embedded()) {
      event.preventDefault();
      void this.router.navigate(['/c', this.chatId(), 'files'], { state: { find: isGoToFile(event) ? 'file' : 'search' } });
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

  /**
   * Whether a key is this chat's to take while a request waits and no text field has the keys: y, a or n for a
   * permission, y or n for a plan, n for work to accept (never a key to accept it), a digit for Claude's questions.
   */
  wantsKey(event: KeyboardEvent): boolean {
    const ask = this.openAsk();
    if (ask === null || isWriting(event.target)) return false;
    const key = event.key.toLowerCase();
    if (ask.kind === 'work') return key === 'n';
    return ask.kind === 'ask' ? ['y', 'a', 'n'].includes(key) : ask.kind === 'plan' ? ['y', 'n'].includes(key) : /^[1-9]$/.test(key);
  }

  /** Adds `text` to what is in the chat's box, as "Ask about this" on the map does, with the caret at its end. */
  draft(text: string): void {
    addToDraft(this.chatId(), text);
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? text);
  }

  /** The ⋯ button: the chat's menu, the same as on its row in the sidebar. */
  protected openMore(button: HTMLElement): void {
    const chat = this.chat();
    if (chat === null) return;
    const items = this.actions.menu(chat, {
      page: true,
      act: (action) => void this.act(action),
      rename: () => this.titleEdit.start(chat.id),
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
    this.workspace.sending(this.chatId());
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

  /** Claude stops, and the queued messages go to it now, together. */
  protected sendNow(): void {
    this.stick = true;
    void this.act(() => this.api.sendNow(this.chatId()));
  }

  protected start(): void {
    void this.act(() => this.api.start(this.chatId()));
  }

  /** Another workflow, at its chat: where a chain was planned. */
  protected openWorkflow(chatId: string): void {
    void this.router.navigate(['/c', chatId]);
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
