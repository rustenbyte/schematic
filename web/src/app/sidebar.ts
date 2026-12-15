import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter, map } from 'rxjs';
import { ago } from './format';
import { Icon } from './icon';
import { Limits } from './limits';
import { Live } from './live';
import { MapNav } from './map/map-nav';
import { Notify, NotifySwitch } from './notify';
import { ThemeSwitch } from './theme';
import { Workspace } from './workspace';

const OPEN_KEY = 'ci.sidebar.open';

/** The desktop's left column: every project, the open ones with their chats. */
@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, Limits, Icon, ThemeSwitch, NotifySwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="head">
      <a class="brand" routerLink="/">
        <span class="mark"><app-icon name="logo" [size]="14" [stroke]="2.4" /></span>
        <span>claude-interface</span>
      </a>
      <span class="conn" [class.on]="live.connected()" role="status" [attr.aria-label]="connLabel()" [title]="connLabel()"></span>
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
    </nav>
    <div class="label">Projects</div>
    <nav class="tree" aria-label="Projects">
      @for (project of shown(); track project.id) {
        <div class="project">
          <div class="project-row" [class.current]="project.id === currentProject()">
            <button class="caret" [class.open]="isOpen(project.id)" (click)="toggle(project.id)" [attr.aria-expanded]="isOpen(project.id)" [attr.aria-label]="'Show chats of ' + project.name">
              <app-icon name="chevron-right" [size]="12" [stroke]="2.2" />
            </button>
            <a class="project-name ellipsis" [routerLink]="['/p', project.id]">{{ project.name }}</a>
            @if (project.waiting) {
              <span class="badge waiting" [title]="project.waiting + ' waiting for you'">{{ project.waiting }}</span>
            } @else if (project.running) {
              <span class="dot busy" [title]="project.running + ' running'"></span>
            }
            <a class="new" [routerLink]="['/p', project.id, 'files']" title="Files" [attr.aria-label]="'Files of ' + project.name">
              <app-icon name="code" [size]="14" />
            </a>
            <button type="button" class="new" [class.busy]="workspace.starting() === project.id" (click)="workspace.newChat(project.id)" title="New chat" [attr.aria-label]="'New chat in ' + project.name">
              <app-icon name="plus" [size]="14" />
            </button>
          </div>
          @if (isOpen(project.id)) {
            <div class="chats">
              <a
                class="chat-row map-row"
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
              @for (chat of project.recent.slice(0, 12); track chat.id) {
                <a class="chat-row" [routerLink]="['/c', chat.id]" routerLinkActive="active">
                  <span class="dot" [class]="chat.status" [class.waiting]="chat.asks.length > 0"></span>
                  <span class="chat-title ellipsis">{{ chat.title }}</span>
                  <span class="when">{{ ago(chat.updatedAt) }}</span>
                </a>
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
      @if (notify.error()) {
        <p class="setting-error">{{ notify.error() }}</p>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; background: var(--sidebar); border-right: 1px solid var(--border); }
    .head { display: flex; align-items: center; justify-content: space-between; height: var(--topbar-h); padding: 0 var(--s4) 0 var(--s3); flex: none; }
    .brand { display: flex; align-items: center; gap: 10px; font-size: var(--fs-ui); font-weight: 650; color: var(--text-strong); text-decoration: none; letter-spacing: -0.01em; border-radius: var(--r); }
    .mark { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 5px; background: var(--primary); color: var(--primary-text); }
    .conn { width: 8px; height: 8px; border-radius: 50%; background: var(--waiting); box-shadow: 0 0 0 3px var(--waiting-soft); }
    .conn.on { background: var(--idle); box-shadow: 0 0 0 3px color-mix(in srgb, var(--idle) 16%, transparent); }
    .find { margin: var(--s1) var(--s3) var(--s3); }
    .find input { background: var(--bg); }
    .links { display: flex; flex-direction: column; gap: 1px; padding: 0 var(--s2); }
    .link { display: flex; align-items: center; gap: 10px; height: 32px; padding: 0 10px; border-radius: var(--r); color: var(--muted); text-decoration: none; font-size: var(--fs-ui); font-weight: 500; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .link:hover { background: var(--surface-2); color: var(--text); }
    .link.active { background: var(--surface-3); color: var(--text-strong); }
    .link .badge { margin-left: auto; }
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
    .chat-row.active { background: var(--accent-soft); color: var(--text-strong); }
    .chat-row.active::before { content: ''; position: absolute; left: -1px; top: 7px; bottom: 7px; width: 2px; border-radius: 2px; background: var(--accent); }
    .chat-row .dot { width: 6px; height: 6px; }
    .chat-row .dot.waiting { box-shadow: 0 0 0 2px var(--waiting-soft); }
    .chat-title { flex: 1; min-width: 0; }
    .when { flex: none; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .chat-row.quiet { color: var(--faint); gap: 6px; }
    .map-row { gap: 7px; padding-left: 12px; }
    .map-row app-icon { color: var(--faint); }
    .map-row.active app-icon { color: var(--accent); }
    .map-row.active:not(.current) { background: none; color: var(--text-strong); }
    .map-row.active:not(.current)::before { display: none; }
    .sheets { display: flex; flex-direction: column; gap: 1px; margin: 1px 0 var(--s1); }
    .sheet-row { position: relative; display: flex; align-items: center; gap: var(--s2); width: 100%; height: 26px; padding: 0 var(--s2) 0 calc(32px + var(--depth, 0) * 12px); border: 0; border-radius: var(--r); background: none; color: var(--muted); font-size: var(--fs-sm); text-align: left; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .sheet-row:hover { background: var(--surface-2); color: var(--text); }
    .sheet-row.current { color: var(--text-strong); font-weight: 620; }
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
  `,
})
export class Sidebar {
  protected readonly live = inject(Live);
  protected readonly workspace = inject(Workspace);
  protected readonly notify = inject(Notify);
  protected readonly nav = inject(MapNav);
  private readonly router = inject(Router);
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
  }

  /** Whether the open map shows a sheet below its top one. */
  protected readonly hasOpenSheet = computed(() => this.nav.sheets().some((sheet) => sheet.current));

  /** The map that is open already goes back to its top sheet; another opens. */
  protected openMap(event: MouseEvent, projectId: string): void {
    const top = this.nav.top();
    if (this.nav.projectId() !== projectId || top === null) return;
    event.preventDefault();
    this.nav.open(top);
  }

  /** ⌘K (Ctrl+K elsewhere) finds a project or chat. */
  protected onKey(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.search().nativeElement.focus();
      this.search().nativeElement.select();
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
