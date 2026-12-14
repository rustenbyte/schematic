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
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat, type ChatEvent, type Delta } from '../api';
import { AskCard } from '../chat/ask-card';
import { Changes, fileChanges } from '../chat/changes';
import { Composer } from '../chat/composer';
import { Console } from '../chat/console';
import { ToolRow } from '../chat/tool-row';
import { ChatModel, type Item } from '../chat-model';
import { seconds, STATUS_LABEL, tokens } from '../format';
import { Layout } from '../layout';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Workspace } from '../workspace';

type Panel = 'changes' | 'console';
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
  imports: [RouterLink, Markdown, ToolRow, AskCard, Composer, Changes, Console],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="icon-btn" [routerLink]="chat() ? ['/p', chat()!.projectId] : ['/']" aria-label="Back">‹</a>
      }
      <div class="title" [style.padding-left.px]="layout.wide() ? 8 : 0">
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
          <span class="dot" [class]="chat()?.status ?? 'stopped'"></span>
          {{ projectName() }} · {{ statusLabel() }}{{ chat()?.model ? ' · ' + chat()?.model : '' }}
        </span>
      </div>
      @if (context(); as ctx) {
        <span class="ctx" [title]="ctx.title">
          <span class="meter" [class.hot]="ctx.percent >= 80"><span [style.width.%]="ctx.percent"></span></span>
          <span class="small muted">{{ ctx.percent }}%</span>
        </span>
      }
      @if (layout.wide()) {
        @if (cost(); as usd) {
          <span class="small muted cost" title="What this session would cost on the API. Your subscription covers it.">{{ usd }}</span>
        }
        <div class="seg">
          <button [class.on]="panel() === 'changes'" (click)="togglePanel('changes')">Changes{{ changeCount() ? ' ' + changeCount() : '' }}</button>
          <button [class.on]="panel() === 'console'" (click)="togglePanel('console')">Console</button>
        </div>
      }
      <button class="icon-btn" (click)="menu.set(!menu())" aria-label="More">⋯</button>
      @if (menu()) {
        <div class="menu-backdrop" (click)="menu.set(false)"></div>
        <div class="menu card">
          @if (running()) {
            <button (click)="menu.set(false); stop()">Stop session</button>
          } @else {
            <button (click)="menu.set(false); start()">Start session</button>
          }
          <button (click)="menu.set(false); startRename()">Rename</button>
          <button (click)="menu.set(false); copy('claude --resume ' + chat()?.sessionId)">Copy resume command</button>
          <button (click)="menu.set(false); copy('tmux -L claude-interface attach -t ci-' + chat()?.id)">Copy terminal attach command</button>
          <button class="danger" (click)="menu.set(false); archive()">Archive</button>
        </div>
      }
    </header>

    @if (!layout.wide()) {
      <nav class="tabs">
        <button [class.on]="view() === 'chat'" (click)="view.set('chat')">Chat</button>
        <button [class.on]="view() === 'changes'" (click)="view.set('changes')">Changes{{ changeCount() ? ' ' + changeCount() : '' }}</button>
        <button [class.on]="view() === 'console'" (click)="view.set('console')">Console</button>
      </nav>
    }

    <div class="work" [class.split]="layout.wide() && panel() !== null" [style.--panel-width.px]="panelWidth()">
      <section class="conversation" [hidden]="!layout.wide() && view() !== 'chat'">
        <div class="scroller" #scroller (scroll)="onScroll()">
          <div class="items">
            @if (partial()) {
              <button class="btn small earlier" (click)="loadAll()">Show earlier messages</button>
            }
            @for (item of items(); track item.key) {
              @if (item.kind === 'prompt') {
                <div class="prompt" [class.command]="item.command">
                  <div class="bubble">{{ item.text }}</div>
                  @if (item.origin !== 'composer') {
                    <span class="origin small muted">from {{ item.origin }}</span>
                  }
                </div>
              } @else if (item.kind === 'text') {
                <div class="answer" [class.agent]="item.agent" [class.streaming]="item.streaming"><app-markdown [text]="item.text" /></div>
              } @else if (item.kind === 'thinking') {
                <details class="thinking" [class.agent]="item.agent">
                  <summary>Thinking</summary>
                  <div class="think-text">{{ item.text }}</div>
                </details>
              } @else if (item.kind === 'tool') {
                <app-tool [item]="item" [root]="root()" />
              } @else if (item.kind === 'ask') {
                <app-ask [item]="item" [root]="root()" [keys]="layout.desktop() && item.askId === openAsk()" (answer)="answer(item.askId, $event)" />
              } @else if (item.kind === 'end') {
                <div class="end small muted">{{ endLabel(item) }}</div>
              } @else if (item.kind === 'cleared') {
                <div class="divider"><span>Context cleared</span></div>
              } @else if (item.kind === 'notice') {
                <div class="notice small" [class.warn]="item.level === 'warning' || item.level === 'error'">{{ item.text }}</div>
              }
            } @empty {
              @if (loaded()) {
                <div class="empty muted">
                  <p>A new chat in <b>{{ projectName() }}</b>. It is its own claude session, in <code>{{ root() }}</code>.</p>
                  <p class="small">Type <code>/</code> for commands such as <code>/clear</code> or <code>/compact</code>.</p>
                </div>
              }
            }
            @if (working()) {
              <div class="working small muted"><span class="dot busy"></span> Working…</div>
            }
          </div>
        </div>

        @if (banner(); as b) {
          <div class="banner" [class.warn]="b.warn">
            <span class="grow">{{ b.text }}</span>
            @if (b.console) {
              <button class="btn small" (click)="showConsole()">Open Console</button>
            }
            @if (b.start) {
              <button class="btn small" (click)="start()">Start now</button>
            }
          </div>
        }
        @if (error()) {
          <div class="banner warn">
            <span class="grow">{{ error() }}</span>
            <button class="icon-btn" (click)="error.set('')" aria-label="Dismiss">×</button>
          </div>
        }
        <app-composer
          [chatId]="chatId()"
          [busy]="chat()?.status === 'busy'"
          [queue]="chat()?.queue ?? []"
          [placeholder]="chat()?.status === 'busy' ? 'Queue a message' : 'Message Claude'"
          (send)="send($event)"
          (interrupt)="interrupt()"
          (unqueue)="unqueue($event)"
        />
      </section>

      @if (layout.wide() ? panel() !== null : view() !== 'chat') {
        <aside class="panel">
          @if (layout.wide()) {
            <div class="resize" (pointerdown)="startResize($event)" title="Drag to resize"></div>
          }
          <div class="panel-body">
            @if ((layout.wide() ? panel() : view()) === 'changes') {
              <app-changes [items]="items()" [root]="root()" />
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
    .topbar { position: relative; }
    .title { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .title-btn { border: 0; background: none; padding: 0; font-weight: 600; text-align: left; max-width: 100%; }
    .rename { font-weight: 600; padding: 2px 6px; border: 1px solid var(--accent); border-radius: 6px; background: var(--surface); }
    .sub { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; }
    .sub .dot { width: 7px; height: 7px; }
    .ctx { display: flex; align-items: center; gap: 6px; }
    .ctx .meter { width: 52px; }
    .cost { font-variant-numeric: tabular-nums; }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 9px; overflow: hidden; }
    .seg button { border: 0; background: var(--surface); padding: 5px 11px; font-size: 13px; }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.on { background: var(--accent-soft); color: var(--accent); }
    .menu-backdrop { position: fixed; inset: 0; z-index: 20; }
    .menu { position: absolute; right: 8px; top: calc(100% - 4px); z-index: 21; display: flex; flex-direction: column; padding: 4px; min-width: 230px; box-shadow: 0 10px 30px rgb(0 0 0 / 18%); }
    .menu button { border: 0; background: none; text-align: left; padding: 8px 10px; border-radius: 8px; }
    .menu button:hover { background: var(--surface-2); }
    .menu .danger { color: var(--danger); }
    .tabs { display: flex; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--border); background: var(--bg); }
    .tabs button { flex: 1; border: 0; border-radius: 8px; padding: 6px; background: none; color: var(--muted); font-size: 14px; }
    .tabs button.on { background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--border); }
    .work { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); min-height: 0; }
    .work.split { grid-template-columns: minmax(0, 1fr) var(--panel-width, 460px); }
    .conversation { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    .conversation[hidden] { display: none; }
    .scroller { flex: 1; overflow-y: auto; overscroll-behavior: contain; }
    .items { max-width: 820px; margin: 0 auto; padding: 16px 14px 8px; display: flex; flex-direction: column; gap: 10px; }
    .earlier { align-self: center; }
    .prompt { display: flex; flex-direction: column; align-items: flex-end; margin-top: 8px; }
    .bubble { max-width: 85%; padding: 8px 12px; border-radius: 14px 14px 4px 14px; background: var(--accent-soft); white-space: pre-wrap; overflow-wrap: anywhere; }
    .prompt.command .bubble { font-family: var(--mono); font-size: 13px; background: var(--surface-2); }
    .origin { margin-top: 2px; }
    .answer.agent, .thinking.agent { margin-left: 18px; padding-left: 10px; border-left: 2px solid var(--border); }
    .answer.streaming::after { content: ''; display: inline-block; width: 7px; height: 15px; margin-left: 2px; background: var(--accent); vertical-align: text-bottom; animation: pulse 1s infinite; }
    .thinking { color: var(--muted); font-size: 13.5px; }
    .thinking summary { cursor: pointer; }
    .think-text { white-space: pre-wrap; padding: 6px 0 0 14px; }
    .end { align-self: flex-end; font-size: 11.5px; }
    .divider { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12px; margin: 10px 0; }
    .divider::before, .divider::after { content: ''; flex: 1; border-top: 1px dashed var(--border); }
    .notice { align-self: center; color: var(--muted); }
    .notice.warn { color: var(--waiting); }
    .working { display: flex; align-items: center; gap: 8px; }
    .empty { text-align: center; padding: 40px 10px; }
    .banner { display: flex; align-items: center; gap: 8px; max-width: 820px; width: calc(100% - 24px); margin: 0 auto 4px; padding: 6px 6px 6px 12px; border-radius: 10px; background: var(--surface-2); font-size: 13.5px; }
    .banner.warn { background: var(--waiting-soft); color: var(--waiting); }
    .grow { flex: 1; min-width: 0; }
    .panel { position: relative; border-left: 1px solid var(--border); background: var(--bg); min-height: 0; min-width: 0; display: flex; }
    .panel-body { flex: 1; min-width: 0; overflow-y: auto; }
    .resize { position: absolute; left: -3px; top: 0; bottom: 0; width: 6px; cursor: col-resize; z-index: 2; }
    .resize:hover { background: color-mix(in srgb, var(--accent) 30%, transparent); }
  `,
})
export class ChatPage implements OnDestroy {
  readonly chatId = input.required<string>();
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

  private stick = true;
  private pending: ChatEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Every event the stream brought since the chat opened, to apply again over a full reload. */
  private streamed: ChatEvent[] = [];
  private readonly listener = {
    onEvent: (event: ChatEvent) => this.onEvent(event),
    onDelta: (delta: Delta) => this.onDelta(delta),
  };

  protected readonly chat = computed(() => this.live.chats().get(this.chatId()) ?? this.fetched());
  protected readonly root = computed(() => this.chat()?.projectPath ?? '');
  protected readonly projectName = computed(() => {
    const chat = this.chat();
    return chat === null ? '' : (this.workspace.project(chat.projectId)?.name ?? chat.projectPath.split('/').pop() ?? '');
  });
  protected readonly running = computed(() => (this.chat()?.status ?? 'stopped') !== 'stopped');
  protected readonly statusLabel = computed(() => {
    const chat = this.chat();
    if (chat === null) return '';
    return chat.asks.length > 0 ? 'Needs your answer' : STATUS_LABEL[chat.status];
  });
  protected readonly changeCount = computed(() => fileChanges(this.items()).length);
  protected readonly openAsk = computed(() => {
    const asks = this.items().filter((item) => item.kind === 'ask' && item.state === 'open');
    return asks.at(-1)?.kind === 'ask' ? (asks.at(-1) as Extract<Item, { kind: 'ask' }>).askId : null;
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

  protected readonly working = computed(() => {
    if (this.chat()?.status !== 'busy') return false;
    const last = this.items().at(-1);
    return !(last?.kind === 'text' && last.streaming) && !(last?.kind === 'tool' && last.result === undefined) && last?.kind !== 'ask';
  });

  protected readonly banner = computed<{ text: string; warn?: boolean; console?: boolean; start?: boolean } | null>(() => {
    const chat = this.chat();
    if (chat === null) return null;
    if (chat.status === 'stopped') return { text: 'This chat is stopped. Your next message resumes it.', start: true };
    if (chat.status === 'starting') {
      return chat.hint
        ? { text: `Claude is starting. The terminal shows: ${chat.hint}`, warn: true, console: true }
        : { text: 'Claude is starting…' };
    }
    if (chat.status === 'waiting' && chat.asks.length === 0) {
      return { text: `Claude is waiting in the terminal${chat.waitingFor ? `: ${chat.waitingFor}` : ''}.`, warn: true, console: true };
    }
    return null;
  });

  constructor() {
    effect(() => {
      const id = this.chatId();
      untracked(() => void this.open(id));
    });
    effect(() => {
      const title = this.chat()?.title;
      if (title) document.title = title;
    });
    // Stay at the bottom while the conversation grows, unless scrolled up to read.
    afterRenderEffect(() => {
      this.items();
      this.view();
      const element = this.scroller()?.nativeElement;
      if (element !== undefined && this.stick) element.scrollTop = element.scrollHeight;
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.flushTimer);
    this.live.leave(this.listener);
  }

  private storedPanel(): Panel | null {
    const stored = localStorage.getItem(PANEL_KEY);
    return stored === 'none' ? null : stored === 'console' ? 'console' : 'changes';
  }

  private async open(id: string, all = false): Promise<void> {
    this.model = new ChatModel();
    this.items.set([]);
    this.pending = [];
    this.streamed = [];
    this.stick = true;
    this.loaded.set(false);
    this.error.set('');
    this.renaming.set(false);
    if (!all) this.view.set('chat');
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
    if (event.key === 'Escape') {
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
    // y, a or n answer the newest open request, when no text field has the keys.
    const ask = this.openAsk();
    if (ask !== null && !isTyping(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'y' || key === 'a' || key === 'n') {
        event.preventDefault();
        void this.answer(ask, { allow: key !== 'n', always: key === 'a' });
      }
    }
  }

  protected async send(text: string): Promise<void> {
    this.stick = true;
    await this.act(() => this.api.send(this.chatId(), text));
  }

  protected interrupt(): void {
    void this.act(() => this.api.interrupt(this.chatId()));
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

  protected async answer(askId: string, answer: { allow: boolean; always: boolean }): Promise<void> {
    await this.act(() => this.api.answer(this.chatId(), askId, answer.allow, answer.always));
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

  protected showConsole(): void {
    if (this.layout.wide()) {
      this.panel.set('console');
      localStorage.setItem(PANEL_KEY, 'console');
    } else {
      this.view.set('console');
    }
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
