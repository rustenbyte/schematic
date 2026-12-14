import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ago, plain, STATUS_LABEL } from '../format';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Workspace } from '../workspace';

/** Home: what needs you, the latest chats anywhere, and every project. */
@Component({
  selector: 'app-projects',
  imports: [RouterLink, Limits],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <span class="title" style="padding-left: 8px">{{ layout.wide() ? 'Overview' : 'claude-interface' }}</span>
      @if (!layout.wide()) {
        <app-limits />
      }
    </header>
    <main class="page">
      @if (workspace.error()) {
        <p class="error">{{ workspace.error() }}</p>
      }
      @if (waiting().length) {
        <h3>Needs you</h3>
        <div class="list">
          @for (chat of waiting(); track chat.id) {
            <a class="card row attention" [routerLink]="['/c', chat.id]">
              <span class="dot waiting"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="small muted ellipsis">{{ projectName(chat.projectId) }} · {{ chat.asks.length ? 'permission request' : (chat.waitingFor ?? 'waiting') }}</span>
              </span>
            </a>
          }
        </div>
      }
      @if (recent().length) {
        <h3>Recent chats</h3>
        <div class="list">
          @for (chat of recent(); track chat.id) {
            <a class="card row" [routerLink]="['/c', chat.id]">
              <span class="dot" [class]="chat.status"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="small muted ellipsis">{{ projectName(chat.projectId) }} · {{ plain(chat.lastText) || 'Nothing said yet' }}</span>
              </span>
              <span class="side small muted">{{ label[chat.status] }}<br />{{ ago(chat.updatedAt) }}</span>
            </a>
          }
        </div>
      }
      <h3>Projects</h3>
      <input class="search" type="search" placeholder="Find a project" [value]="query()" (input)="query.set($any($event.target).value)" />
      <div class="grid">
        @for (project of projects(); track project.id) {
          <a class="card row" [routerLink]="['/p', project.id]">
            <span class="grow">
              <span class="name ellipsis">{{ project.name }}</span>
              <span class="small muted ellipsis">
                {{ project.branch ?? 'no branch' }}
                @if (project.chats) {
                  · {{ project.chats }} {{ project.chats === 1 ? 'chat' : 'chats' }}
                }
              </span>
            </span>
            @if (project.running) {
              <span class="badge">{{ project.running }} running</span>
            }
          </a>
        } @empty {
          @if (workspace.ready()) {
            <p class="muted">No projects. Add folders under <code>roots</code> or <code>pinned</code> in the hub's config.json.</p>
          }
        }
      </div>
    </main>
  `,
  styles: `
    h3 { margin: 18px 4px 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    h3:first-of-type { margin-top: 4px; }
    .grow { flex: 1; min-width: 0; }
    .grow > span { display: block; }
    .name { font-weight: 600; }
    .side { text-align: right; flex: none; }
    .attention { border-color: var(--waiting); }
    .search { width: 100%; padding: 9px 12px; margin-bottom: 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface); }
    .grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
  `,
})
export class ProjectsPage {
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  protected readonly query = signal('');
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected readonly label = STATUS_LABEL;

  protected readonly waiting = computed(() => this.workspace.chats().filter((chat) => chat.status === 'waiting' || chat.asks.length > 0));
  protected readonly recent = computed(() => this.workspace.chats().slice(0, 6));
  protected readonly projects = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    return this.workspace.summaries().filter((project) => words.every((word) => project.name.toLowerCase().includes(word)));
  });

  constructor() {
    document.title = 'claude-interface';
    void this.workspace.refresh();
  }

  protected projectName(id: string): string {
    return this.workspace.project(id)?.name ?? '';
  }
}
