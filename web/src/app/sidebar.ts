import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter, map } from 'rxjs';
import { ago } from './format';
import { Limits } from './limits';
import { Live } from './live';
import { Workspace } from './workspace';

const OPEN_KEY = 'ci.sidebar.open';

/** The desktop's left column: every project, the open ones with their chats. */
@Component({
  selector: 'app-sidebar',
  imports: [RouterLink, RouterLinkActive, Limits],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      <a class="brand" routerLink="/">claude-interface</a>
      <span class="conn" [class.on]="live.connected()" [title]="live.connected() ? 'Connected to the hub' : 'Reconnecting…'"></span>
    </div>
    <input class="search" type="search" placeholder="Find a project or chat" [value]="query()" (input)="query.set($any($event.target).value)" />
    <nav class="tree">
      @for (project of shown(); track project.id) {
        <div class="project">
          <div class="project-row" [class.current]="project.id === currentProject()">
            <button class="caret" (click)="toggle(project.id)" [attr.aria-expanded]="isOpen(project.id)" [attr.aria-label]="'Show chats of ' + project.name">
              {{ isOpen(project.id) ? '▾' : '▸' }}
            </button>
            <a class="project-name ellipsis" [routerLink]="['/p', project.id]">{{ project.name }}</a>
            @if (project.waiting) {
              <span class="badge waiting">{{ project.waiting }}</span>
            } @else if (project.running) {
              <span class="dot busy" title="running"></span>
            }
            <a class="new" [routerLink]="['/p', project.id]" [queryParams]="{ new: 1 }" title="New chat" aria-label="New chat">+</a>
          </div>
          @if (isOpen(project.id)) {
            @for (chat of project.recent.slice(0, 12); track chat.id) {
              <a class="chat-row" [routerLink]="['/c', chat.id]" routerLinkActive="active">
                <span class="dot" [class]="chat.status" [class.waiting]="chat.asks.length > 0"></span>
                <span class="chat-title ellipsis">{{ chat.title }}</span>
                <span class="when">{{ ago(chat.updatedAt) }}</span>
              </a>
            } @empty {
              <a class="chat-row empty" [routerLink]="['/p', project.id]" [queryParams]="{ new: 1 }">Start a chat</a>
            }
            @if (project.recent.length > 12) {
              <a class="chat-row more" [routerLink]="['/p', project.id]">All {{ project.recent.length }} chats</a>
            }
          }
        </div>
      }
    </nav>
    <div class="foot">
      <app-limits />
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; background: var(--surface); border-right: 1px solid var(--border); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 14px 14px 8px; }
    .brand { font-weight: 700; color: var(--text); text-decoration: none; letter-spacing: -0.01em; }
    .conn { width: 8px; height: 8px; border-radius: 50%; background: var(--waiting); }
    .conn.on { background: var(--idle); }
    .search { margin: 0 10px 8px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); }
    .tree { flex: 1; overflow-y: auto; padding: 0 6px 12px; }
    .project-row { display: flex; align-items: center; gap: 2px; padding: 2px 4px; border-radius: 8px; }
    .project-row.current { background: var(--surface-2); }
    .caret { width: 22px; height: 26px; border: 0; background: none; color: var(--muted); font-size: 11px; }
    .project-name { flex: 1; min-width: 0; color: var(--text); text-decoration: none; font-weight: 600; font-size: 14px; padding: 3px 0; }
    .new { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--muted); text-decoration: none; font-size: 17px; visibility: hidden; }
    .project-row:hover .new, .project-row.current .new { visibility: visible; }
    .new:hover { background: var(--surface-2); color: var(--text); }
    .chat-row { display: flex; align-items: center; gap: 8px; padding: 4px 8px 4px 28px; border-radius: 8px; color: var(--text); text-decoration: none; font-size: 13.5px; }
    .chat-row:hover { background: var(--surface-2); }
    .chat-row.active { background: var(--accent-soft); }
    .chat-row .dot { width: 7px; height: 7px; }
    .chat-title { flex: 1; min-width: 0; }
    .when { flex: none; color: var(--muted); font-size: 11px; }
    .chat-row.empty, .chat-row.more { color: var(--muted); }
    .foot { border-top: 1px solid var(--border); padding: 6px 8px calc(6px + var(--bottom)); }
  `,
})
export class Sidebar {
  protected readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  private readonly router = inject(Router);
  protected readonly query = signal('');
  protected readonly ago = ago;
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
