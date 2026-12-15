import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter, map } from 'rxjs';
import { Api, type Chat } from './api';
import { ChatActions } from './chat-actions';
import { copyText } from './clipboard';
import { MenuTrigger, type MenuEntry } from './context-menu';
import { ago } from './format';
import { Icon } from './icon';
import { Layout } from './layout';
import { Limits } from './limits';
import { Live } from './live';
import { MapNav } from './map/map-nav';
import { Notify, NotifySwitch } from './notify';
import { VoicePicker } from './voice';
import { ThemeSwitch } from './theme';
import { Workspace, type ProjectSummary } from './workspace';

const OPEN_KEY = 'ci.sidebar.open';

/** The desktop's left column: every project, the open ones with their chats. */
@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, Limits, Icon, ThemeSwitch, NotifySwitch, MenuTrigger, VoicePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="head">
      <a class="brand" routerLink="/">
        <span class="mark"><app-icon name="logo" [size]="24" [stroke]="1.4" /></span>
        <span>schematic</span>
      </a>
      <span class="head-end">
        <span class="conn" [class.on]="live.connected()" role="status" [attr.aria-label]="connLabel()" [title]="connLabel()"></span>
        <button type="button" class="icon-btn" (click)="layout.fold(true)" title="Hide the sidebar ([)" aria-label="Hide the sidebar">
          <app-icon name="sidebar" [size]="16" />
        </button>
      </span>
    </div>
    <div class="search-box find">
      <app-icon name="search" [size]="14" />
      <input #search type="search" placeholder="Find a project or chat" aria-label="Find a project or chat" [value]="query()" (input)="query.set($any($event.target).value)" (keydown.escape)="query.set(''); search.blur()" />
      @if (!query()) {
        <kbd>⌘K</kbd>
      }
    </div>
    <nav class="links" aria-label="Pages">
      <a class="link" routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">
        <app-icon name="grid" /> Overview
        @if (waitingCount()) {
          <span class="badge waiting">{{ waitingCount() }}</span>
        }
      </a>
      <a class="link" routerLink="/usage" routerLinkActive="active"><app-icon name="gauge" /> Usage</a>
      <a class="link" routerLink="/help" routerLinkActive="active" title="How schematic works, and its keys (?)"><app-icon name="question" /> Help <kbd>?</kbd></a>
    </nav>
    <div class="label">Projects</div>
    <nav class="tree" aria-label="Projects">
      @for (project of shown(); track project.id) {
        <div class="project">
          <div class="project-row" [class.current]="project.id === currentProject()" [appMenu]="projectMenu(project)">
            <button class="caret" [class.open]="isOpen(project.id)" (click)="toggle(project.id)" [attr.aria-expanded]="isOpen(project.id)" [attr.aria-label]="'Show chats of ' + project.name">
              <app-icon name="chevron-right" [size]="12" [stroke]="2.2" />
            </button>
            <a class="project-name ellipsis" [routerLink]="['/p', project.id]">{{ project.name }}</a>
            @if (project.waiting) {
              <span class="badge waiting" [title]="project.waiting + ' waiting for you'">{{ project.waiting }}</span>
            } @else if (project.running) {
              <span class="dot busy" [title]="project.running + ' running'"></span>
            }
            <button type="button" class="new" [class.busy]="workspace.starting() === project.id" (click)="workspace.newChat(project.id)" title="New chat" [attr.aria-label]="'New chat in ' + project.name">
              <app-icon name="plus" [size]="14" />
            </button>
          </div>
          @if (isOpen(project.id)) {
            <div class="chats">
              <a
                class="chat-row surface-row map-row"
                [routerLink]="['/p', project.id, 'map']"
                routerLinkActive="active"
                [class.current]="nav.projectId() === project.id && nav.top() !== null && !hasOpenSheet()"
                (click)="openMap($event, project.id)"
                title="The project's architecture, as schematic draws it"
              >
                <app-icon name="sheet" [size]="13" />
                <span class="chat-title ellipsis">Map</span>
              </a>
              @if (nav.projectId() === project.id && nav.sheets().length) {
                <div class="sheets" role="list" aria-label="Sheets">
                  @for (sheet of nav.sheets(); track sheet.id) {
                    <button
                      type="button"
                      role="listitem"
                      class="sheet-row"
                      [class.current]="sheet.current"
                      [class.layer-start]="sheet.layerStart"
                      [style.--depth]="sheet.depth"
                      [attr.aria-current]="sheet.current ? 'page' : null"
                      [title]="sheet.hint"
                      (click)="nav.open(sheet.id)"
                    >
                      <span class="chat-title ellipsis" [class]="'chat-title ellipsis ' + sheet.status">{{ sheet.title }}</span>
                      <span class="when" [class]="'when ' + sheet.status">{{ sheet.count }}</span>
                    </button>
                  }
                </div>
              }
              @if (project.github) {
                <a
                  class="chat-row surface-row"
                  [routerLink]="['/p', project.id, 'github']"
                  routerLinkActive="active"
                  [title]="'The milestones, board and issues of ' + project.github + ', with the chat at hand beside it'"
                >
                  <app-icon name="board" [size]="13" />
                  <span class="chat-title ellipsis">GitHub</span>
                </a>
                @if (githubMilestones(project); as milestones) {
                  <div class="sheets" role="list" aria-label="Milestones">
                    @for (milestone of milestones; track milestone.number) {
                      <a
                        role="listitem"
                        class="sheet-row"
                        [class.current]="milestone.current"
                        [attr.aria-current]="milestone.current ? 'page' : null"
                        [routerLink]="['/p', project.id, 'github']"
                        [queryParams]="{ view: 'milestones', milestone: milestone.number }"
                        [title]="milestone.title + ': ' + milestone.closed + ' of ' + (milestone.open + milestone.closed) + ' done'"
                      >
                        <span class="chat-title ellipsis">{{ milestone.title }}</span>
                        <span class="when">{{ milestone.open }}</span>
                      </a>
                    }
                  </div>
                }
              }
              <a class="chat-row surface-row" [routerLink]="['/p', project.id, 'files']" routerLinkActive="active" title="The project's code, with the chat at hand beside it">
                <app-icon name="code" [size]="13" />
                <span class="chat-title ellipsis">Files</span>
              </a>
              <a class="chat-row surface-row" [routerLink]="['/p', project.id, 'app']" routerLinkActive="active" title="The project's app, run from the chat at hand's worktree, with that chat beside it">
                <app-icon name="monitor" [size]="13" />
                <span class="chat-title ellipsis">App</span>
              </a>
              @for (chat of project.recent.slice(0, 12); track chat.id) {
                @if (renaming() === chat.id) {
                  <div class="chat-row renaming">
                    <span class="dot" [class]="chat.status" [class.waiting]="chat.asks.length > 0"></span>
                    <input
                      #rename
                      class="row-rename"
                      [value]="chat.title"
                      aria-label="Title"
                      (keydown.enter)="saveTitle(chat, rename.value)"
                      (keydown.escape)="endRename(chat.id, true); $event.stopPropagation()"
                      (blur)="endRename(chat.id, false)"
                    />
                  </div>
                } @else {
                  <a class="chat-row" [routerLink]="['/c', chat.id]" routerLinkActive="active" [attr.data-chat]="chat.id" [appMenu]="chatMenu(chat)">
                    <span class="dot" [class]="chat.status" [class.waiting]="chat.asks.length > 0"></span>
                    <span class="chat-title ellipsis">{{ chat.title }}</span>
                    <span class="when">{{ ago(chat.updatedAt) }}</span>
                  </a>
                }
              } @empty {
                <button type="button" class="chat-row quiet" (click)="workspace.newChat(project.id)"><app-icon name="plus" [size]="12" /> Start a chat</button>
              }
              @if (project.recent.length > 12) {
                <a class="chat-row quiet" [routerLink]="['/p', project.id]">All {{ project.recent.length }} chats</a>
              }
            </div>
          }
        </div>
      } @empty {
        @if (query()) {
          <p class="none">Nothing matches “{{ query() }}”.</p>
        }
      }
    </nav>
    <div class="foot">
      <app-limits [stacked]="true" />
      <div class="setting"><span>Theme</span><app-theme-switch /></div>
      <div class="setting"><span>Notifications</span><app-notify-switch /></div>
      <div class="setting" title="The voice that reads Claude's answers in voice mode (a chat's menu)"><span>Voice</span><app-voice-picker /></div>
      @if (notify.error()) {
        <p class="setting-error">{{ notify.error() }}</p>
      }
      @if (error()) {
        <p class="setting-error action-error" role="alert">
          <span>{{ error() }}</span>
          <button type="button" class="dismiss" (click)="error.set('')" aria-label="Dismiss"><app-icon name="x" [size]="12" /></button>
        </p>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; background: var(--sidebar); border-right: 1px solid var(--border); }
    .head { display: flex; align-items: center; justify-content: space-between; height: var(--topbar-h); padding: 0 var(--s2) 0 var(--s3); flex: none; }
    .head-end { display: flex; align-items: center; gap: var(--s2); }
    /* schematic's mark: the chip, and its name set wide and heavy. */
    .brand { display: flex; align-items: center; gap: 8px; font-size: var(--fs-md); font-weight: 760; font-stretch: expanded; color: var(--text-strong); text-decoration: none; letter-spacing: -0.015em; border-radius: var(--r); }
    .mark { display: inline-flex; flex: none; }
    .conn { width: 8px; height: 8px; border-radius: 50%; background: var(--waiting); }
    .conn.on { background: var(--idle); }
    .find { margin: var(--s1) var(--s3) var(--s3); }
    .find input { background: var(--bg); }
    .links { display: flex; flex-direction: column; gap: 1px; padding: 0 var(--s2); }
    .link { display: flex; align-items: center; gap: 10px; height: 32px; padding: 0 10px; border-radius: var(--r); color: var(--muted); text-decoration: none; font-size: var(--fs-ui); font-weight: 500; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .link:hover { background: var(--surface-2); color: var(--text); }
    .link.active { background: var(--surface-3); color: var(--text-strong); }
    .link .badge, .link kbd { margin-left: auto; }
    .link kbd { opacity: 0; transition: opacity var(--t-fast) var(--ease); }
    .link:hover kbd, .link:focus-visible kbd { opacity: 1; }
    .label { padding: var(--s5) var(--s5) var(--s2); font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
    .tree { flex: 1; overflow-y: auto; padding: 0 var(--s2) var(--s3); }
    .project + .project { margin-top: 1px; }
    .project-row { display: flex; align-items: center; gap: 2px; height: 32px; padding: 0 var(--s1) 0 2px; border-radius: var(--r); transition: background-color var(--t-fast) var(--ease); }
    .project-row:hover { background: var(--surface-2); }
    .project-row.current .project-name { color: var(--text-strong); }
    .caret { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; flex: none; border: 0; border-radius: var(--r-sm); background: none; color: var(--faint); }
    .caret:hover { color: var(--text); }
    .caret app-icon { transition: transform var(--t) var(--ease); }
    .caret.open app-icon { transform: rotate(90deg); }
    .project-name { flex: 1; min-width: 0; align-self: stretch; display: flex; align-items: center; color: var(--text); text-decoration: none; font-weight: 500; font-size: var(--fs-ui); border-radius: var(--r-sm); }
    .project-row .badge { height: 18px; padding: 0 6px; }
    .project-row .dot { margin: 0 6px; }
    .new { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; flex: none; padding: 0; border: 0; background: none; border-radius: var(--r-sm); color: var(--muted); text-decoration: none; opacity: 0; transition: opacity var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
    .project-row:hover .new, .project-row.current .new, .new:focus-visible, .new.busy { opacity: 1; }
    .new.busy { color: var(--accent); }
    .new:hover { background: var(--surface-3); color: var(--text); }
    .chats { position: relative; display: flex; flex-direction: column; gap: 1px; margin: 1px 0 var(--s2); padding-left: 14px; }
    .chats::before { content: ''; position: absolute; left: 13px; top: 2px; bottom: 2px; width: 1px; background: var(--border); }
    .chat-row { position: relative; display: flex; align-items: center; gap: var(--s2); height: 30px; padding: 0 var(--s2) 0 14px; border-radius: var(--r); color: var(--muted); text-decoration: none; font-size: var(--fs-ui); transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .chat-row:hover { background: var(--surface-2); color: var(--text); }
    .chat-row.active { background: var(--surface-3); color: var(--text-strong); }
    .chat-row .dot { width: 6px; height: 6px; }
    .chat-title { flex: 1; min-width: 0; }
    .when { flex: none; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .chat-row.quiet { color: var(--faint); gap: 6px; }
    /* The project's surfaces (its map, its files) come before its chats. */
    .surface-row { gap: 7px; padding-left: 12px; }
    .surface-row app-icon { color: var(--faint); }
    .surface-row.active app-icon { color: var(--accent); }
    .map-row.active:not(.current) { background: none; color: var(--text-strong); }
    .sheets { display: flex; flex-direction: column; gap: 1px; margin: 1px 0 var(--s1); }
    .sheet-row { position: relative; display: flex; align-items: center; gap: var(--s2); width: 100%; height: 26px; padding: 0 var(--s2) 0 calc(32px + var(--depth, 0) * 12px); border: 0; border-radius: var(--r); background: none; color: var(--muted); font-size: var(--fs-sm); text-align: left; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .sheet-row:hover { background: var(--surface-2); color: var(--text); }
    .sheet-row.current { color: var(--text-strong); font-weight: 620; }
    a.sheet-row { text-decoration: none; }
    .sheet-row.current::after { content: ''; position: absolute; left: calc(22px + var(--depth, 0) * 12px); top: 50%; width: 5px; height: 5px; margin-top: -2.5px; border-radius: 50%; background: var(--accent); }
    .sheet-row.layer-start::before { content: ''; position: absolute; left: calc(32px + var(--depth, 0) * 12px); right: var(--s2); top: 0; border-top: 1px dashed var(--border-strong); }
    .sheet-row .added { color: var(--added); }
    .sheet-row .removed { color: var(--removed); text-decoration: line-through; }
    .sheet-row .when.changed, .sheet-row .when.added, .sheet-row .when.removed { padding: 0 6px; border-radius: 999px; font-weight: 650; line-height: 16px; }
    .sheet-row .when.changed { color: var(--changed); background: var(--changed-soft); }
    .sheet-row .when.added { color: var(--added); background: var(--added-soft); text-decoration: none; }
    .sheet-row .when.removed { color: var(--removed); background: var(--removed-soft); text-decoration: none; }
    button.chat-row { width: 100%; border: 0; background: none; text-align: left; }
    .chat-row.quiet:hover { color: var(--text); }
    .none { margin: var(--s2) var(--s3); color: var(--faint); font-size: var(--fs-ui); }
    .foot { flex: none; border-top: 1px solid var(--border); padding: var(--s2) var(--s2) calc(var(--s2) + var(--bottom)); }
    .setting { display: flex; align-items: center; justify-content: space-between; padding: var(--s1) var(--s1) 0 10px; font-size: var(--fs-xs); font-weight: 600; color: var(--faint); }
    .setting-error { margin: var(--s1) var(--s1) 0 10px; font-size: var(--fs-xs); color: var(--danger); }
    .action-error { display: flex; align-items: flex-start; gap: var(--s1); }
    .action-error span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .dismiss { display: inline-flex; flex: none; padding: 2px; border: 0; border-radius: var(--r-sm); background: none; color: inherit; }
    .dismiss:hover { background: var(--danger-soft); }
    .chat-row.renaming { padding-right: 2px; }
    .row-rename { flex: 1; min-width: 0; height: 24px; padding: 0 6px; margin-left: -7px; font-size: var(--fs-ui); color: var(--text-strong); border: 1px solid var(--accent); border-radius: var(--r-sm); background: var(--surface); box-shadow: 0 0 0 1px var(--accent); outline: none; }
  `,
})
export class Sidebar {
  protected readonly live = inject(Live);
  protected readonly workspace = inject(Workspace);
  protected readonly notify = inject(Notify);
  protected readonly nav = inject(MapNav);
  private readonly router = inject(Router);
  private readonly api = inject(Api);
  private readonly actions = inject(ChatActions);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly layout = inject(Layout);
  private readonly injector = inject(Injector);
  private readonly renameInput = viewChild<ElementRef<HTMLInputElement>>('rename');
  /** The chat whose row is being renamed in place. */
  protected readonly renaming = signal<string | null>(null);
  /** What went wrong with the last thing done from a menu here. */
  protected readonly error = signal('');
  private readonly search = viewChild.required<ElementRef<HTMLInputElement>>('search');
  protected readonly query = signal('');
  protected readonly ago = ago;
  protected readonly connLabel = computed(() => (this.live.connected() ? 'Connected to the hub' : 'Reconnecting to the hub…'));
  protected readonly waitingCount = computed(() => this.workspace.chats().filter((chat) => chat.status === 'waiting' || chat.asks.length > 0).length);
  private readonly opened = signal<ReadonlySet<string>>(new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]));

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /** The project of the page or chat that is open. */
  protected readonly currentProject = computed(() => {
    const url = this.url();
    const project = /^\/p\/([\w-]+)/.exec(url)?.[1];
    if (project !== undefined) return project;
    const chat = /^\/c\/([\w-]+)/.exec(url)?.[1];
    return chat === undefined ? null : (this.workspace.chat(chat)?.projectId ?? null);
  });

  protected readonly shown = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
    return this.workspace
      .summaries()
      .map((project) => (words.length === 0 || matches(project.name) ? project : { ...project, recent: project.recent.filter((chat) => matches(chat.title)) }))
      .filter((project) => words.length === 0 || matches(project.name) || project.recent.length > 0);
  });

  constructor() {
    // The project in view opens by itself.
    effect(() => {
      const current = this.currentProject();
      if (current !== null && !this.opened().has(current)) this.setOpen(current, true);
    });
    // A row being renamed takes the keys, its title selected to type over.
    afterRenderEffect(() => {
      const input = this.renameInput()?.nativeElement;
      if (input === undefined) return;
      input.focus();
      input.select();
    });
  }

  /** A chat's menu on its row: the same as under its ⋯ button, and Rename in place. */
  protected chatMenu(chat: Chat): MenuEntry[] {
    return this.actions.menu(chat, { act: (action) => this.act(action), rename: () => this.renaming.set(chat.id) });
  }

  protected projectMenu(project: ProjectSummary): MenuEntry[] {
    return [
      { label: 'New chat', icon: 'plus', run: () => void this.workspace.newChat(project.id) },
      { label: 'Map', icon: 'sheet', run: () => void this.router.navigate(['/p', project.id, 'map']) },
      ...(project.github ? [{ label: 'GitHub', icon: 'board', run: () => void this.router.navigate(['/p', project.id, 'github']) } satisfies MenuEntry] : []),
      { label: 'Files', icon: 'code', run: () => void this.router.navigate(['/p', project.id, 'files']) },
      { label: 'App', icon: 'monitor', run: () => void this.router.navigate(['/p', project.id, 'app']) },
      'separator',
      { label: this.isOpen(project.id) ? 'Hide chats' : 'Show chats', icon: 'chat', run: () => this.toggle(project.id) },
      { label: 'Copy path', icon: 'copy', run: () => void copyText(project.path) },
    ];
  }

  protected saveTitle(chat: Chat, title: string): void {
    this.endRename(chat.id, true);
    const next = title.trim();
    if (next && next !== chat.title) this.act(async () => this.live.remember(await this.api.rename(chat.id, next)));
  }

  /** Ends renaming the row; from the keyboard (Enter, Escape) the focus goes back to it. */
  protected endRename(chatId: string, refocus: boolean): void {
    if (this.renaming() !== chatId) return;
    this.renaming.set(null);
    if (refocus) {
      afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(`a[data-chat="${CSS.escape(chatId)}"]`)?.focus(), { injector: this.injector });
    }
  }

  private act(action: () => Promise<unknown>): void {
    action().then(
      () => this.error.set(''),
      (error: unknown) => this.error.set(error instanceof Error ? error.message : String(error)),
    );
  }

  /** Whether the open map shows a sheet below its top one. */
  /**
   * While a project's GitHub is open, its open milestones, as the map has its sheets: the one in the address is
   * current. Null elsewhere.
   */
  protected githubMilestones(project: ProjectSummary): { number: number; title: string; open: number; closed: number; current: boolean }[] | null {
    const [path, query = ''] = this.url().split('?');
    if (path !== `/p/${project.id}/github`) return null;
    const params = new URLSearchParams(query);
    const shown = params.get('view') === 'milestones' ? Number(params.get('milestone')) : null;
    const milestones = (this.live.github().get(project.path)?.milestones ?? []).filter((milestone) => milestone.state === 'open');
    if (milestones.length === 0) return null;
    return milestones.map((milestone) => ({ ...milestone, current: milestone.number === shown }));
  }

  protected readonly hasOpenSheet = computed(() => this.nav.sheets().some((sheet) => sheet.current));

  /** The map that is open already goes back to its top sheet; another opens. */
  protected openMap(event: MouseEvent, projectId: string): void {
    const top = this.nav.top();
    if (this.nav.projectId() !== projectId || top === null) return;
    event.preventDefault();
    this.nav.open(top);
  }

  /** ⌘K (Ctrl+K elsewhere) finds a project or chat, showing a folded sidebar first. */
  protected onKey(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      const find = () => {
        this.search().nativeElement.focus();
        this.search().nativeElement.select();
      };
      if (!this.layout.folded()) return find();
      this.layout.fold(false);
      afterNextRender(find, { injector: this.injector });
    }
  }

  protected isOpen(id: string): boolean {
    return this.opened().has(id) || this.query().trim() !== '';
  }

  protected toggle(id: string): void {
    this.setOpen(id, !this.opened().has(id));
  }

  private setOpen(id: string, open: boolean): void {
    const next = new Set(this.opened());
    if (open) next.add(id);
    else next.delete(id);
    this.opened.set(next);
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
  }
}
