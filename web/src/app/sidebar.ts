import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter, map } from 'rxjs';
import { Api, type Chat } from './api';
import { ChatActions } from './chat-actions';
import { copyText } from './clipboard';
import { MenuTrigger, type MenuEntry } from './context-menu';
import { ago, needsYou, openSides, stateOf } from './format';
import { Icon } from './icon';
import { Layout } from './layout';
import { Limits } from './limits';
import { Live } from './live';
import { Notify, NotifySwitch } from './notify';
import { VoicePicker } from './voice';
import { ThemeSwitch } from './theme';
import { AppUpdates, ReloadNewest } from './updates';
import { views, workflowLink } from './workbench/views';
import { Workspace, type ProjectSummary } from './workspace';

const OPEN_KEY = 'ci.sidebar.open';

/** The desktop's left column: every project, the open ones with their workflows. */
@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, Limits, Icon, ThemeSwitch, NotifySwitch, MenuTrigger, VoicePicker, ReloadNewest],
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
      <input #search type="search" placeholder="Find a project or workflow" aria-label="Find a project or workflow" [value]="query()" (input)="query.set($any($event.target).value)" (keydown.escape)="query.set(''); search.blur()" />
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
      <a class="link" routerLink="/skills" routerLinkActive="active" title="What to use when"><app-icon name="sparkle" /> Skills</a>
      <a class="link" routerLink="/help" routerLinkActive="active" title="How schematic works, and its keys (?)"><app-icon name="question" /> Help <kbd>?</kbd></a>
    </nav>
    <div class="label">
      <span>Projects</span>
      <button type="button" class="new add" (click)="workspace.addingProject.set(true)" title="New project: from GitHub, or from scratch" aria-label="New project">
        <app-icon name="plus" [size]="14" />
      </button>
    </div>
    <nav class="tree" aria-label="Projects">
      @for (project of shown(); track project.id) {
        <div class="project">
          <div class="project-row" [class.current]="project.id === currentProject()" [appMenu]="projectMenu(project)">
            <button class="caret" [class.open]="isOpen(project.id)" (click)="toggle(project.id)" [attr.aria-expanded]="isOpen(project.id)" [attr.aria-label]="'Show the workflows of ' + project.name">
              <app-icon name="chevron-right" [size]="12" [stroke]="2.2" />
            </button>
            <a class="project-name ellipsis" [routerLink]="['/p', project.id]">{{ project.name }}</a>
            @if (project.waiting) {
              <span class="badge waiting" [title]="project.waiting + ' waiting for you'">{{ project.waiting }}</span>
            } @else if (project.running) {
              <span class="dot busy" [title]="project.running + ' working'"></span>
            }
            <button type="button" class="new" [class.busy]="workspace.starting() === project.id" (click)="workspace.newChat(project.id)" title="New workflow" [attr.aria-label]="'New workflow in ' + project.name">
              <app-icon name="plus" [size]="14" />
            </button>
          </div>
          @if (isOpen(project.id)) {
            <div class="chats">
              @for (chat of project.recent.slice(0, 12); track chat.id) {
                @if (renaming() === chat.id) {
                  <div class="chat-row renaming">
                    <span class="dot" [class]="stateOf(chat).dot" role="img" [attr.aria-label]="stateOf(chat).label" [title]="stateOf(chat).label + ': ' + stateOf(chat).title"></span>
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
                  <a
                    class="chat-row"
                    [routerLink]="link(chat.id, url())"
                    [class.active]="currentChat() === chat.id"
                    [attr.aria-current]="currentChat() === chat.id ? 'page' : null"
                    [attr.data-chat]="chat.id"
                    [appMenu]="chatMenu(chat)"
                  >
                    <span class="dot" [class]="stateOf(chat).dot" role="img" [attr.aria-label]="stateOf(chat).label" [title]="stateOf(chat).label + ': ' + stateOf(chat).title"></span>
                    <span class="chat-title ellipsis">{{ chat.title }}</span>
                    @if (openSides(chat).length; as open) {
                      <span class="sides" [title]="open === 1 ? '1 side chat open' : open + ' side chats open'"><app-icon name="branch" [size]="12" />{{ open }}</span>
                    }
                    @if (live.apps().get(chat.id)?.run) {
                      <app-icon class="app-mark" name="monitor" [size]="12" title="Its app is running" />
                    }
                    <span class="when">{{ ago(chat.updatedAt) }}</span>
                  </a>
                }
              } @empty {
                <button type="button" class="chat-row quiet" (click)="workspace.newChat(project.id)"><app-icon name="plus" [size]="12" /> New workflow</button>
              }
              @if (project.recent.length > 12) {
                <a class="chat-row quiet" [routerLink]="['/p', project.id]">All {{ project.recent.length }} workflows</a>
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
      <div class="setting" title="The voice that reads Claude's answers in voice mode (a workflow's menu)"><span>Voice</span><app-voice-picker /></div>
      <div class="setting"><span>Version</span><app-reload-newest /></div>
      @if (updates.problem(); as problem) {
        <p class="setting-note" [class.failed]="problem.failed" role="status">
          <app-icon [name]="problem.failed ? 'alert' : 'info'" [size]="12" /><span>{{ problem.text }}</span>
        </p>
      }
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
    .label { display: flex; align-items: center; justify-content: space-between; padding: var(--s5) calc(var(--s2) + var(--s1)) var(--s2) var(--s5); font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
    .label .new { margin: -6px 0; }
    .label:hover .new.add { opacity: 1; }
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
    .app-mark { flex: none; color: var(--faint); }
    .sides { flex: none; display: inline-flex; align-items: center; gap: 2px; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    button.chat-row { width: 100%; border: 0; background: none; text-align: left; }
    .chat-row.quiet:hover { color: var(--text); }
    .none { margin: var(--s2) var(--s3); color: var(--faint); font-size: var(--fs-ui); }
    .foot { flex: none; border-top: 1px solid var(--border); padding: var(--s2) var(--s2) calc(var(--s2) + var(--bottom)); }
    .setting { display: flex; align-items: center; justify-content: space-between; padding: var(--s1) var(--s1) 0 10px; font-size: var(--fs-xs); font-weight: 600; color: var(--faint); }
    .setting-error { margin: var(--s1) var(--s1) 0 10px; font-size: var(--fs-xs); color: var(--danger); }
    /* Why Reload newest did not reload: in words, with one mark. */
    .setting-note { display: flex; align-items: flex-start; gap: 6px; margin: var(--s1) var(--s1) 0 10px; font-size: var(--fs-xs); color: var(--muted); }
    .setting-note app-icon { flex: none; margin-top: 2px; color: var(--faint); }
    .setting-note.failed app-icon { color: var(--danger); }
    .setting-note span { min-width: 0; overflow-wrap: anywhere; }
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
  protected readonly updates = inject(AppUpdates);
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
  protected readonly stateOf = stateOf;
  protected readonly openSides = openSides;
  protected readonly connLabel = computed(() => (this.live.connected() ? 'Connected to the hub' : 'Reconnecting to the hub…'));
  protected readonly waitingCount = computed(() => this.workspace.chats().filter(needsYou).length);
  private readonly opened = signal<ReadonlySet<string>>(new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]));

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /** The workflow open, at any of its views. */
  protected readonly currentChat = computed(() => /^\/c\/([\w-]+)/.exec(this.url())?.[1] ?? null);
  /** A workflow's row opens it at the view it was left at: read again as the address changes. */
  protected link(chatId: string, _url: string): string[] {
    return workflowLink(chatId);
  }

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
      { label: 'New workflow', icon: 'plus', run: () => void this.workspace.newChat(project.id) },
      'separator',
      ...views(project.id, null, project.github !== null).map(
        (view): MenuEntry => ({ label: view.label, icon: view.icon, run: () => void this.router.navigate(view.link) }),
      ),
      'separator',
      { label: this.isOpen(project.id) ? 'Hide workflows' : 'Show workflows', icon: 'chat', run: () => this.toggle(project.id) },
      { label: 'Copy path', icon: 'copy', run: () => void copyText(project.path) },
      'separator',
      ...this.workspace.placeMenu(project.id),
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

  /** ⌘K (Ctrl+K elsewhere) finds a project or chat, showing a folded sidebar first, and leaving full screen for it. */
  protected onKey(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      const find = () => {
        this.search().nativeElement.focus();
        this.search().nativeElement.select();
      };
      if (!this.layout.folded() && this.layout.full() === null) return find();
      this.layout.full.set(null);
      if (this.layout.folded()) this.layout.fold(false);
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
