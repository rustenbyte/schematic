import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  type OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import type { OverlayComponent, OverlaySelection, ToOverlay } from '../../overlay/overlay';
import { Api, type AppShow, type AppView } from '../api';
import { ContextMenu, MenuTrigger, type MenuEntry } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Shows } from '../map/shows';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Sight } from '../workbench/sight';
import { Workspace } from '../workspace';
import { AppElement } from './element';
import { AppLog } from './log';
import {
  aboutElement,
  buildOption,
  commentOn,
  elementName,
  inProject,
  commandsToConfirm,
  isRunning,
  LETTERS,
  mapShowOf,
  type Pointing,
  type Reaction,
  reactTo,
  readOverlayMessage,
  serverState,
  shownServer,
  showWhat,
  slotOrigin,
} from './model';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** What the workflow's chat is asked when its project has no launch file. */
export const WRITE_LAUNCH =
  'Write a `.claude/launch.json` for this project, so schematic can run its app on the workbench (app_show says how), and show me the app.';

/**
 * A workflow's running app, as its view on the workbench: run from the workflow's own worktree by the hub and shown on
 * a port of its own, with the workflow's chat docked beside it. Alt+click selects an element for Claude, and A
 * asks about it; Claude opens pages, outlines elements and offers CSS options to try here.
 */
@Component({
  selector: 'app-app-page',
  imports: [Icon, Workbench, DockTabBody, DockedChat, AppElement, AppLog, MenuTrigger],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '(window:message)': 'onMessage($event)' },
  template: `
    <app-workbench surface="app" surfaceLabel="App" surfaceIcon="monitor" initial="chat" [projectId]="projectId()" [chatId]="chatId()" [tabs]="tabs()" [back]="['/p', projectId()]">
      <ng-container ngProjectAs="[surfaceBar]">
        @if (view(); as v) {
          @if (layout.wide() && v.servers.length > 1 && v.run) {
            <select class="input server" [value]="v.run.shown" (change)="showServer($any($event.target).value)" aria-label="The server shown" title="The server shown">
              @for (name of v.servers; track name) {
                <option [value]="name">{{ name }}</option>
              }
            </select>
          }
          @if (origin()) {
            <form class="address" (submit)="$event.preventDefault(); go(address.value)">
              <input #address class="input" [value]="path()" aria-label="The page of the app" spellcheck="false" autocomplete="off" />
            </form>
            <button type="button" class="icon-btn" (click)="reload()" title="Reload the page" aria-label="Reload the page"><app-icon name="refresh" [size]="15" /></button>
            @if (layout.wide()) {
              <a class="icon-btn" [href]="origin() + path()" target="_blank" rel="noopener" title="Open the page in a tab of its own" aria-label="Open in a new tab"><app-icon name="open" [size]="15" /></a>
            }
            @if (!layout.desktop()) {
              <button type="button" class="btn small" [class.on]="picking()" [attr.aria-pressed]="picking()" (click)="setPicking(!picking())" title="The next tap selects an element">Select</button>
            }
          }
          @if (layout.wide()) {
            @if (running()) {
              <button type="button" class="btn small ghost" (click)="restart()" title="Restart the app's servers"><app-icon name="refresh" [size]="14" /> Restart</button>
              <button type="button" class="btn small ghost" (click)="stop()" title="Stop the app's servers"><app-icon name="stop" [size]="14" /> Stop</button>
            } @else if (v.servers.length) {
              <button type="button" class="btn small" (click)="start()" title="Run the app from the chat's worktree"><app-icon name="play" [size]="14" /> Start</button>
            }
          } @else if (v.servers.length) {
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
          }
        }
      </ng-container>
      <div class="app-surface" #surface tabindex="-1">
        @if (pointer(); as p) {
          <!-- Right-click (or its ⋯) to like it, dislike it or comment on it. -->
          <div class="pointer" role="status" [appMenu]="shownMenu()">
            <span class="pointer-mark" aria-hidden="true"><app-icon name="monitor" [size]="14" /></span>
            <div class="pointer-text">
              <span class="pointer-from">
                Claude showed you this{{ p.from ? ' in ' + p.from : '' }}{{ outlineMissing() ? ': the element is not on this page' : '' }}
                @if (reactionOf(null); as r) {
                  · <span class="reacted" [class]="r"><app-icon [name]="r === 'like' ? 'thumbs-up' : 'thumbs-down'" [size]="12" [stroke]="2" /></span>
                  {{ r === 'like' ? 'You liked it' : 'You disliked it' }}
                }
              </span>
              @if (p.note) {
                <span class="pointer-note">{{ p.note }}</span>
              }
              @if (p.what) {
                <span class="pointer-what">{{ p.what }}</span>
              }
              @if (unsent()) {
                <span class="pointer-fault">{{ unsent() }}</span>
              }
            </div>
            <button
              #react
              type="button"
              class="icon-btn"
              [class.on]="contextMenu.isFrom(react)"
              (click)="contextMenu.toggle(shownMenu(), react)"
              title="Like, dislike or comment"
              aria-label="Like, dislike or comment"
              aria-haspopup="menu"
              [attr.aria-expanded]="contextMenu.isFrom(react)"
            >
              <app-icon name="more" [size]="14" />
            </button>
            <button type="button" class="icon-btn" (click)="clearShown()" title="Clear what Claude showed" aria-label="Clear what Claude showed">
              <app-icon name="x" [size]="14" />
            </button>
          </div>
        }
        @if (options().length) {
          <div class="options" role="group" aria-label="Claude's options">
            <span class="options-label">Try</span>
            <div class="seg">
              @for (option of options(); track $index) {
                <button
                  type="button"
                  [class.on]="chosen() === $index"
                  [attr.aria-pressed]="chosen() === $index"
                  (click)="choose($index)"
                  [title]="option.label"
                  [appMenu]="optionMenus()[$index] ?? []"
                >
                  {{ letters[$index] }} <span class="option-name">{{ option.label }}</span>
                  @if (reactionOf($index); as r) {
                    <span class="reacted" [class]="r"><app-icon [name]="r === 'like' ? 'thumbs-up' : 'thumbs-down'" [size]="12" [stroke]="2" /></span>
                    <span class="sr">{{ r === 'like' ? ', you liked it' : ', you disliked it' }}</span>
                  }
                </button>
              }
              <button type="button" [class.on]="chosen() === null" [attr.aria-pressed]="chosen() === null" (click)="choose(null)" title="The page as it is">Off</button>
            </div>
            <button type="button" class="btn small primary" [disabled]="chosen() === null" (click)="build()">Build this</button>
          </div>
        }
        @if (failure()) {
          <div class="state empty-state">
            <span class="glyph fault"><app-icon name="alert" [size]="20" /></span>
            <h2>The app could not be reached</h2>
            <p>{{ failure() }}</p>
          </div>
        } @else if (!view()) {
          <div class="state"><span class="spin" aria-hidden="true"></span> Looking for the app…</div>
        } @else if (view()?.error) {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="file" [size]="20" /></span>
            <h2>No way to run the app yet</h2>
            <p>{{ view()?.error }}</p>
            <button type="button" class="btn primary" (click)="askForLaunch()"><app-icon name="sparkle" [size]="14" /> Ask Claude to write it</button>
          </div>
        } @else if (toConfirm()) {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="terminal" [size]="20" /></span>
            <h2>{{ view()?.run ? 'The launch file changed' : 'New commands to start' }}</h2>
            <p>
              You have not started these in this project before. They run on this Mac as you, in the workflow's worktree, after any install its
              folders need.
            </p>
            <pre class="tail commands">{{ commandText() }}</pre>
            <div class="confirm">
              @if (view()?.run) {
                <button type="button" class="btn" (click)="confirming.set(false)">Not now</button>
              }
              <button type="button" class="btn primary" (click)="confirm()"><app-icon name="play" [size]="14" /> {{ view()?.run ? 'Start these' : 'Start' }}</button>
            </div>
          </div>
        } @else if (server(); as s) {
          @if (s.state === 'running' && origin()) {
            <iframe
              #frame
              class="frame"
              title="The project's app"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
              (load)="greet()"
            ></iframe>
          } @else if (s.state === 'running') {
            <div class="state empty-state">
              <span class="glyph fault"><app-icon name="alert" [size]="20" /></span>
              <h2>No port free to show it on</h2>
              <p>Every port the hub shows apps on is taken by another chat's app. Stop one of them, then Restart this one.</p>
            </div>
          } @else {
            <div class="state">
              <p class="state-line" [class.fault]="s.state === 'exited' && s.code !== 0">
                @if (s.state !== 'exited') {
                  <span class="spin" aria-hidden="true"></span>
                }
                {{ s.name }}: {{ serverState(s) }}
              </p>
              @if (s.output.length) {
                <pre class="tail">{{ tail(s.output) }}</pre>
              }
              @if (s.state === 'exited') {
                <button type="button" class="btn" (click)="restart()"><app-icon name="refresh" [size]="14" /> Start again</button>
              }
            </div>
          }
        } @else {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="monitor" [size]="20" /></span>
            <h2>The app is not running</h2>
            <p>Its servers start in the workflow's worktree.</p>
            <button type="button" class="btn primary" (click)="start()"><app-icon name="play" [size]="14" /> Start</button>
          </div>
        }
      </div>
      <ng-template dockTab="chat" fill>
        <app-docked-chat [projectId]="projectId()" [chatId]="chatId()" view="app" [selection]="selectionName()" [intro]="intro" (ask)="askAbout()" />
      </ng-template>
      <ng-template dockTab="element">
        <app-app-element [selection]="selection()" [touch]="!layout.desktop()" (openFile)="openFile($event)" (onMap)="showOnMap($event)" (ask)="askAbout()" />
        @if (notice()) {
          <p class="notice">{{ notice() }}</p>
        }
      </ng-template>
      <ng-template dockTab="log">
        <app-app-log [run]="view()?.run ?? null" />
      </ng-template>
    </app-workbench>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    .crumbs { display: flex; align-items: center; gap: 6px; font-weight: 500; }
    .crumbs a { color: var(--muted); text-decoration: none; border-radius: var(--r-sm); }
    .crumbs a:hover { color: var(--text); }
    .crumbs app-icon { color: var(--faint); }
    .server { width: auto; max-width: 9rem; padding-block: 3px; }
    .address { flex: 1; min-width: 3rem; max-width: 26rem; }
    .address .input { width: 100%; padding-block: 3px; font-family: var(--mono, ui-monospace, monospace); font-size: var(--fs-sm); }
    .btn.on { background: var(--surface-2); border-color: var(--accent); color: var(--text); }
    .app-surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; outline: none; }
    .frame { flex: 1; min-height: 0; width: 100%; border: 0; background: #fff; }
    .state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s3); padding: var(--s5); color: var(--muted); font-size: var(--fs-ui); }
    .state-line { display: flex; align-items: center; gap: var(--s2); margin: 0; color: var(--text); }
    .state-line.fault { color: var(--fault); }
    .glyph.fault { color: var(--fault); }
    .tail { align-self: stretch; max-width: 60rem; margin: 0 auto; max-height: 50vh; overflow: auto; padding: var(--s2); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--code-bg); color: var(--text); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
    /* Whole, however long: a command is read before it runs, so none of it may be cut or scroll out of sight sideways. */
    .commands { align-self: center; width: 100%; max-width: 44rem; text-align: left; font-family: var(--mono, ui-monospace, monospace); }
    .confirm { display: flex; gap: var(--s2); }
    .pointer { display: flex; align-items: flex-start; gap: 10px; flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); line-height: 1.45; }
    .pointer-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); background: var(--surface-2); border: 1px solid var(--border); color: var(--current); }
    .pointer-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pointer-from { color: var(--muted); font-size: var(--fs-xs); }
    .pointer-note { color: var(--text); font-weight: 560; overflow-wrap: anywhere; }
    .pointer-what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .pointer-fault { color: var(--fault); font-size: var(--fs-sm); }
    .pointer .icon-btn { flex: none; width: 26px; height: 26px; }
    .pointer .icon-btn.on { background: var(--surface-2); color: var(--text); }
    .reacted { display: inline-flex; vertical-align: -2px; }
    .reacted.like { color: var(--added); }
    .reacted.dislike { color: var(--removed); }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .options { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2); flex: none; padding: var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); }
    .options-label { color: var(--muted); font-size: var(--fs-sm); }
    .option-name { max-width: 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
    .seg button.on .option-name { color: inherit; }
    .notice { margin: 0 var(--s3) var(--s3); color: var(--muted); font-size: var(--fs-sm); }
    .spin { width: 14px; height: 14px; border: 2px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class AppPage implements OnDestroy {
  readonly projectId = input.required<string>();
  /** The workflow whose app this is. */
  readonly chatId = input.required<string>();
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  private readonly shows = inject(Shows);
  private readonly sight = inject(Sight);
  private readonly injector = inject(Injector);
  protected readonly layout = inject(Layout);
  protected readonly contextMenu = inject(ContextMenu);
  private readonly bench = viewChild.required(Workbench);
  protected readonly docked = viewChild(DockedChat);
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private readonly surface = viewChild<ElementRef<HTMLElement>>('surface');
  protected readonly letters = LETTERS;
  protected readonly serverState = serverState;
  /** Without a keyboard there is no Alt or A: Select, a tap, and Ask about it at the top of this tab. */
  protected readonly intro: DockIntro = {
    icon: 'monitor',
    title: 'Talk about the app',
    text: 'The workflow’s chat, beside its app: the app runs from its worktree, so what Claude changes shows here.',
    hint: this.layout.desktop()
      ? 'Alt+click an element to select it; Claude sees it, and A asks about it.'
      : 'Turn on Select and tap an element; Claude sees it, and Ask about it here asks about it.',
  };

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  /** The chat's app as the hub last told: loaded as it opens, then from the stream. */
  private readonly loaded = signal<AppView | null>(null);
  protected readonly view = computed(() => {
    const chatId = this.chatId();
    const loaded = this.loaded();
    return loaded?.chatId !== chatId ? null : loaded;
  });
  protected readonly failure = signal('');
  /** A start or a restart was held back: its commands are new to this project, and wait for the person. */
  protected readonly confirming = signal(false);
  /** The launch commands to read before they run, where there are such. */
  protected readonly toConfirm = computed(() => commandsToConfirm(this.view(), this.confirming()));
  protected readonly commandText = computed(() => (this.toConfirm() ?? []).join('\n'));
  protected readonly server = computed(() => shownServer(this.view()?.run ?? null));
  protected readonly running = computed(() => isRunning(this.view()?.run ?? null));
  /** Where the app is shown: the slot's own origin, never the workbench's. */
  protected readonly origin = computed(() => {
    const slot = this.view()?.run?.slot;
    return slot === null || slot === undefined || this.server()?.state !== 'running' ? '' : slotOrigin(location, slot);
  });
  /** The page of the app in sight, as the overlay tells it. */
  protected readonly path = signal('/');
  private readonly title = signal('');
  /** Whether the overlay in the page answered: it takes messages then. */
  private readonly ready = signal(false);
  protected readonly selection = signal<OverlaySelection | null>(null);
  /** The size the app has to lay itself out in: the frame's, in CSS pixels. */
  private readonly frameSize = signal<{ width: number; height: number } | null>(null);
  protected readonly selectionName = computed(() => {
    const picked = this.selection();
    return picked === null ? null : elementName(picked);
  });
  protected readonly picking = signal(false);
  /** What Claude last showed on this app, and its options. */
  protected readonly shown = signal<AppShow | null>(null);
  protected readonly options = computed(() => this.shown()?.options ?? []);
  protected readonly chosen = signal<number | null>(null);
  protected readonly outlineMissing = signal(false);
  protected readonly notice = signal('');
  protected readonly pointer = computed(() => {
    const show = this.shown();
    if (show === null) return null;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    return { from: from === '' ? '' : `“${from}”`, note: show.note, what: showWhat(show) };
  });
  /** What the person told Claude they think of its shows and their options, by `reactionKey`: kept while the page is open. */
  private readonly reactions = signal<ReadonlyMap<string, Reaction>>(new Map());
  /** Why a like or a dislike did not reach the chat. */
  protected readonly unsent = signal('');
  /** The menu of what Claude showed: like it, dislike it or comment on it, and the same for the option being tried. */
  protected readonly shownMenu = computed<MenuEntry[]>(() => {
    const show = this.shown();
    if (show === null) return [];
    const chosen = this.chosen();
    const items = this.feedback(null);
    if (chosen !== null && show.options[chosen] !== undefined) items.push('separator', ...this.feedback(chosen));
    items.push('separator', { label: 'Clear', icon: 'x', run: () => this.clearShown() });
    return items;
  });
  /** Each option's menu: like it, dislike it or comment on it, or have it built. */
  protected readonly optionMenus = computed<MenuEntry[][]>(() =>
    this.options().map((_, index) => [
      ...this.feedback(index),
      'separator',
      { label: `Build option ${LETTERS[index]}`, icon: 'sparkle', run: () => this.build(index) },
    ]),
  );
  protected readonly tabs = computed<readonly DockTab[]>(() => {
    const problems = this.view()?.run?.problems.length ?? 0;
    return [
      { id: 'chat', label: 'Chat', icon: 'chat', title: "The workflow's chat: A asks it about the selected element" },
      { id: 'element', label: 'Element', icon: 'pointer', title: 'The element selected in the app, and the components it is in' },
      { id: 'log', label: 'Log', icon: 'terminal', count: problems || undefined, title: "What went wrong in the app, and its servers' output" },
    ];
  });

  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;
  /** The chats whose app this page started, once each: Stop is not undone by the page itself. */
  private readonly started = new Set<string>();
  /** The page asked of the frame, and what to do once the overlay in it answers. */
  private wanted = '/';
  private greeting: ReturnType<typeof setInterval> | undefined;
  private told: string | null = null;

  constructor() {
    // The workflow's app: its launch file and its run, and the app started if it is not running.
    effect(() => {
      const projectId = this.projectId();
      const chatId = this.chatId();
      untracked(() => {
        this.reset();
        void this.load(projectId, chatId);
      });
    });
    effect(() => {
      const told = this.live.apps().get(this.chatId());
      if (told !== undefined) untracked(() => this.loaded.set(told));
    });
    // The frame loads the page wanted once the app is shown on a port.
    effect(() => {
      const frame = this.frame()?.nativeElement;
      const origin = this.origin();
      if (frame === undefined || origin === '') return;
      untracked(() => {
        this.ready.set(false);
        frame.src = `${origin}${this.wanted}`;
      });
    });
    // What the workflow's Claude shows on its app, here in place.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'app' || path === undefined || told.projectPath !== path || told.show === this.lastTold) return;
      this.lastTold = told.show;
      if (told.show.chatId !== this.chatId()) return;
      const show = told.show;
      untracked(() => this.apply(show));
    });
    // A show asked for from a chat (a click on its card).
    effect(() => {
      const chatId = this.chatId();
      if (this.shows.askedApp() === null) return;
      untracked(() => {
        const show = this.shows.takeApp(chatId);
        if (show !== null) {
          this.bench().showSurface();
          this.apply(show);
        }
      });
    });
    // The frame's size, which decides the app's layout (a desktop one or a phone one).
    effect((onCleanup) => {
      const frame = this.frame()?.nativeElement;
      if (frame === undefined) return this.frameSize.set(null);
      const observer = new ResizeObserver(() => {
        const size = { width: Math.round(frame.clientWidth), height: Math.round(frame.clientHeight) };
        const was = untracked(this.frameSize);
        if (was === null || was.width !== size.width || was.height !== size.height) this.frameSize.set(size);
      });
      observer.observe(frame);
      onCleanup(() => observer.disconnect());
    });
    // What the person has in sight, for Claude (app_view).
    effect(() => {
      const projectId = this.projectId();
      const chatId = this.chatId();
      const sight = { chatId, server: this.view()?.run?.shown ?? '', path: this.path(), title: this.title(), selection: this.selection(), frame: this.frameSize() };
      untracked(() => {
        if (this.told !== null && this.told !== projectId) this.sight.publish(this.told, 'app', null);
        this.told = projectId;
        this.sight.publish(projectId, 'app', sight);
      });
    });
    effect(() => {
      document.title = `App · ${this.project()?.name ?? 'Project'}`;
    });
  }

  ngOnDestroy(): void {
    clearInterval(this.greeting);
    if (this.told !== null) this.sight.publish(this.told, 'app', null);
  }

  private reset(): void {
    this.loaded.set(null);
    this.failure.set('');
    this.confirming.set(false);
    this.selection.set(null);
    this.shown.set(null);
    this.chosen.set(null);
    this.outlineMissing.set(false);
    this.notice.set('');
    this.unsent.set('');
    this.path.set('/');
    this.title.set('');
    this.wanted = '/';
  }

  private async load(projectId: string, chatId: string): Promise<void> {
    try {
      const view = await this.api.app(projectId, chatId);
      if (this.chatId() !== chatId) return;
      this.loaded.set(view);
      if (view.run === null && view.error === null && view.servers.length > 0 && !this.started.has(chatId)) {
        this.started.add(chatId);
        this.loaded.set(await this.api.startApp(projectId, chatId));
      }
    } catch (error) {
      if (this.chatId() === chatId) this.failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  private async act(call: (projectId: string, chatId: string) => Promise<AppView>): Promise<void> {
    const chatId = this.chatId();
    try {
      this.failure.set('');
      this.started.add(chatId);
      this.loaded.set(await call(this.projectId(), chatId));
    } catch (error) {
      this.failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  /** Starts or restarts, and says when the hub held it back: commands new to this project are read first. */
  private async launch(call: (projectId: string, chatId: string) => Promise<AppView>): Promise<void> {
    await this.act(call);
    this.confirming.set(this.view()?.unconfirmed != null);
  }

  protected start(): void {
    void this.launch((projectId, chatId) => this.api.startApp(projectId, chatId));
  }

  protected restart(): void {
    void this.launch((projectId, chatId) => this.api.restartApp(projectId, chatId));
  }

  /** Starts the commands shown: only here is their print sent, where the person has them in front of them. */
  protected confirm(): void {
    const view = this.view();
    const print = view?.print ?? undefined;
    if (view === null || print === undefined) return;
    void this.launch((projectId, chatId) => (view.run === null ? this.api.startApp(projectId, chatId, print) : this.api.restartApp(projectId, chatId, print)));
  }

  protected stop(): void {
    void this.act((projectId, chatId) => this.api.stopApp(projectId, chatId));
  }

  protected showServer(name: string): void {
    this.wanted = '/';
    void this.act((projectId, chatId) => this.api.showServer(projectId, chatId, name));
  }

  /** On a phone, the ⋯ button: which server to see, the page in a tab of its own, and Start, Restart or Stop. */
  protected openMore(button: HTMLElement): void {
    const view = this.view();
    if (view === null) return;
    const shown = view.run?.shown ?? null;
    const items: MenuEntry[] = [];
    if (view.run !== null && view.servers.length > 1) {
      for (const name of view.servers) items.push({ label: `Show ${name}`, icon: 'monitor', checked: name === shown, run: () => this.showServer(name) });
      items.push('separator');
    }
    const origin = this.origin();
    if (origin !== '') items.push({ label: 'Open in a new tab', icon: 'open', run: () => void window.open(`${origin}${this.path()}`, '_blank', 'noopener') });
    if (this.running()) {
      items.push({ label: 'Restart', icon: 'refresh', run: () => this.restart() }, { label: 'Stop', icon: 'stop', run: () => this.stop() });
    } else {
      items.push({ label: 'Start', icon: 'play', run: () => this.start() });
    }
    this.contextMenu.toggle(items, button);
  }

  /** Opens a page of the app in the frame. */
  protected go(path: string): void {
    const page = path.trim() === '' ? '/' : path.trim().startsWith('/') ? path.trim() : `/${path.trim()}`;
    this.wanted = page;
    const frame = this.frame()?.nativeElement;
    const origin = this.origin();
    if (frame === undefined || origin === '') return;
    this.ready.set(false);
    frame.src = `${origin}${page}`;
  }

  protected reload(): void {
    this.go(this.path());
  }

  /** Says hello to the overlay in the page as it loads, until it answers: only then does it talk. */
  protected greet(): void {
    clearInterval(this.greeting);
    let tries = 0;
    const hello = () => {
      if (this.ready() || ++tries > 40) {
        clearInterval(this.greeting);
        return;
      }
      this.post({ source: 'schematic', kind: 'hello' });
    };
    hello();
    this.greeting = setInterval(hello, 250);
  }

  private post(message: ToOverlay): void {
    const target = this.frame()?.nativeElement.contentWindow;
    const origin = this.origin();
    if (target !== null && target !== undefined && origin !== '') target.postMessage(message, origin);
  }

  protected onMessage(event: MessageEvent): void {
    const frame = this.frame()?.nativeElement;
    if (frame === undefined || event.source !== frame.contentWindow || event.origin !== this.origin()) return;
    const message = readOverlayMessage(event.data);
    if (message === null) return;
    switch (message.kind) {
      case 'ready':
        clearInterval(this.greeting);
        this.ready.set(true);
        this.path.set(message.path);
        this.title.set(message.title);
        this.onReady();
        break;
      case 'route':
        this.path.set(message.path);
        this.title.set(message.title);
        break;
      case 'select': {
        const server = this.server();
        const workdir = this.view()?.workdir ?? '';
        this.selection.set(server === null ? message.selection : inProject(message.selection, server.cwd, workdir));
        this.notice.set('');
        if (this.picking()) this.setPicking(false);
        // The workbench's keys (A, Esc, ]) work again: the click went to the frame.
        this.surface()?.nativeElement.focus();
        break;
      }
      case 'outlined':
        this.outlineMissing.set(!message.found);
        break;
      case 'cleared':
        this.selection.set(null);
        break;
    }
  }

  /** The page loaded anew: what was shown on it is shown again. */
  private onReady(): void {
    const show = this.shown();
    if (show?.selector) this.post({ source: 'schematic', kind: 'outline', selector: show.selector, note: show.note });
    const index = this.chosen();
    const option = index === null ? undefined : show?.options[index];
    if (option !== undefined) this.post({ source: 'schematic', kind: 'css', css: option.css, component: option.component });
    if (this.picking()) this.post({ source: 'schematic', kind: 'pick', on: true });
  }

  /** Shows what Claude showed: its page, its element outlined, its options with the first one on. */
  private apply(show: AppShow): void {
    if (this.shown() !== show) this.unsent.set('');
    this.shown.set(show);
    this.outlineMissing.set(false);
    this.chosen.set(show.options.length > 0 ? 0 : null);
    if (show.path !== null && show.path !== this.path()) {
      this.go(show.path);
      return;
    }
    if (this.ready()) this.onReady();
  }

  protected clearShown(): void {
    this.shown.set(null);
    this.unsent.set('');
    this.chosen.set(null);
    this.outlineMissing.set(false);
    this.post({ source: 'schematic', kind: 'clear' });
    this.post({ source: 'schematic', kind: 'css', css: null, component: null });
    this.selection.set(null);
  }

  protected choose(index: number | null): void {
    this.chosen.set(index);
    const option = index === null ? undefined : this.options()[index];
    this.post({ source: 'schematic', kind: 'css', css: option?.css ?? null, component: option?.component ?? null });
  }

  /** Asks the workflow's chat to build the option on, or another one (from its menu), which goes on first. */
  protected build(index = this.chosen()): void {
    const show = this.shown();
    if (show === null || index === null) return;
    if (index !== this.chosen()) this.choose(index);
    this.draft(buildOption(show, index));
  }

  /** Where a reaction to a show, or to one of its options, is kept: the same show shown again keeps it. */
  private reactionKey(show: AppShow, index: number | null): string {
    return `${show.chatId} ${show.at} ${index ?? 'shown'}`;
  }

  /** What the person told Claude they think of what it showed (`index` null) or of one of its options. */
  protected reactionOf(index: number | null): Reaction | null {
    const show = this.shown();
    return show === null ? null : (this.reactions().get(this.reactionKey(show, index)) ?? null);
  }

  /** Like, Dislike and Comment, on what Claude showed (`index` null) or on one of its options. */
  private feedback(index: number | null): MenuEntry[] {
    const reaction = this.reactionOf(index);
    const option = index === null ? '' : ` option ${LETTERS[index]}`;
    return [
      { label: `Like${option}`, icon: 'thumbs-up', checked: reaction === 'like', run: () => void this.react('like', index) },
      { label: `Dislike${option}`, icon: 'thumbs-down', checked: reaction === 'dislike', run: () => void this.react('dislike', index) },
      { label: index === null ? 'Comment…' : `Comment on${option}…`, icon: 'chat', run: () => this.comment(index) },
    ];
  }

  /**
   * Tells the workflow's chat at once that the person likes or dislikes what Claude showed, or one of its options, in
   * their own words (queued while Claude works). The card says so; once said, the same again sends nothing.
   */
  private async react(reaction: Reaction, index: number | null): Promise<void> {
    const show = this.shown();
    if (show === null) return;
    const key = this.reactionKey(show, index);
    const was = this.reactions().get(key);
    if (was === reaction) return;
    this.reactions.update((now) => new Map(now).set(key, reaction));
    this.unsent.set('');
    const chatId = this.chatId();
    this.workspace.sending(chatId);
    try {
      await this.api.send(chatId, reactTo(show, reaction, index));
    } catch (error) {
      this.reactions.update((now) => {
        if (now.get(key) !== reaction) return now;
        const next = new Map(now);
        if (was === undefined) next.delete(key);
        else next.set(key, was);
        return next;
      });
      if (this.shown() === show) this.unsent.set(`The ${reaction} did not reach Claude: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Puts what Claude showed, or one of its options, into the box of the workflow's chat, for the person to say more. */
  private comment(index: number | null): void {
    const show = this.shown();
    if (show !== null) this.draft(commentOn(show, index));
  }

  protected setPicking(on: boolean): void {
    this.picking.set(on);
    this.post({ source: 'schematic', kind: 'pick', on });
  }

  protected askForLaunch(): void {
    this.draft(WRITE_LAUNCH);
  }

  /** Puts the selected element into the box of the workflow's chat, in the dock. */
  protected askAbout(): void {
    const picked = this.selection();
    if (picked === null) return;
    this.draft(aboutElement(picked, this.path()));
  }

  private draft(text: string): void {
    this.bench().show('chat');
    const docked = this.docked();
    if (docked !== undefined) docked.draft(text);
    else afterNextRender(() => this.docked()?.draft(text), { injector: this.injector });
  }

  /** A component's file in the workflow's files, at its line. */
  protected openFile(component: OverlayComponent): void {
    if (component.file === null) return;
    void this.router.navigate(['/c', this.chatId(), 'files'], { queryParams: { path: component.file, line: component.line } });
  }

  /** A component's file on the schema: the sheet that holds it, with its part lit. */
  protected async showOnMap(component: OverlayComponent): Promise<void> {
    const chatId = this.chatId();
    if (component.file === null) return;
    const base = `/api/projects/${this.projectId()}/map/`;
    try {
      const states = (await (await fetch(`${base}states`)).json()) as { current?: string };
      const state = states.current ?? 'working';
      const answer = await fetch(`${base}states/${encodeURIComponent(state)}/point?name=${encodeURIComponent(component.file)}`);
      const show = answer.ok ? mapShowOf((await answer.json()) as Pointing, state, chatId) : null;
      if (show === null) {
        this.notice.set(`${component.file} is not on the schema: scan the project, or look for its folder there.`);
        return;
      }
      this.shows.ask(show);
      void this.router.navigate(['/c', chatId, 'schema']);
    } catch {
      this.notice.set('The schema could not be reached.');
    }
  }

  protected tail(lines: readonly string[]): string {
    return lines.slice(-30).join('\n');
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.docked()?.wantsKey(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
    if ((event.key === 'a' || event.key === 'A') && this.selection() !== null) {
      event.preventDefault();
      this.askAbout();
    } else if (event.key === 'Escape' && this.selection() !== null) {
      event.preventDefault();
      this.selection.set(null);
      this.post({ source: 'schematic', kind: 'clear' });
      const show = this.shown();
      if (show?.selector) this.post({ source: 'schematic', kind: 'outline', selector: show.selector, note: show.note });
    }
  }
}
