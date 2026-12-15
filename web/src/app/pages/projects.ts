import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '../icon';
import { SidebarToggle } from '../sidebar-toggle';
import { Workspace } from '../workspace';

/** Every project, to find by name: on the desktop's Overview, and the phone's Projects. */
@Component({
  selector: 'app-project-list',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="projects-head">
      @if (heading()) {
        <h2 class="section-title">Projects <span class="n">{{ workspace.projects().length }}</span></h2>
      }
      <div class="search-box">
        <app-icon name="search" [size]="14" />
        <input type="search" placeholder="Find a project" aria-label="Find a project" [value]="query()" (input)="query.set($any($event.target).value)" />
      </div>
    </div>
    <div class="grid">
      @for (project of projects(); track project.id) {
        <a class="card row project" [routerLink]="['/p', project.id]">
          <span class="folder"><app-icon name="folder" [size]="16" /></span>
          <span class="grow">
            <span class="name ellipsis">{{ project.name }}</span>
            <span class="meta">
              <app-icon name="branch" [size]="11" />
              <span class="ellipsis">{{ project.branch ?? 'no branch' }}</span>
            </span>
          </span>
          <span class="pstats">
            @if (project.waiting) {
              <span class="badge waiting">{{ project.waiting }} waiting</span>
            } @else if (project.running) {
              <span class="badge accent">{{ project.running }} running</span>
            }
            @if (project.chats) {
              <span class="chats">{{ project.chats }} {{ project.chats === 1 ? 'workflow' : 'workflows' }}</span>
            }
          </span>
        </a>
      } @empty {
        @if (workspace.ready()) {
          <div class="empty-state wide-empty">
            <span class="glyph"><app-icon name="folder" [size]="20" /></span>
            @if (query()) {
              <h2>No project matches “{{ query() }}”</h2>
            } @else {
              <h2>No projects yet</h2>
              <p>Add folders under <code>roots</code> or <code>pinned</code> in the hub's <code>config.json</code>.</p>
            }
          </div>
        }
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .projects-head { display: flex; align-items: center; gap: var(--s3); margin-bottom: var(--s3); }
    .projects-head .section-title { margin: 0; flex: 1; }
    .projects-head .search-box { width: 240px; }
    @media (max-width: 640px) { .projects-head { flex-wrap: wrap; } .projects-head .search-box { width: 100%; } }
    .grid { display: grid; gap: var(--s2); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .project { padding: var(--s3); }
    .folder { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 34px; height: 34px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); transition: color var(--t-fast) var(--ease); }
    .project:hover .folder { color: var(--accent); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); }
    .meta > .ellipsis { min-width: 0; }
    .pstats { display: flex; flex-direction: column; align-items: flex-end; gap: var(--s1); flex: none; }
    .chats { font-size: var(--fs-xs); color: var(--faint); }
    .wide-empty { grid-column: 1 / -1; }
  `,
})
export class ProjectList {
  protected readonly workspace = inject(Workspace);
  /** Says "Projects" and how many over the list; a page that is only the list has it in its top bar. */
  readonly heading = input(true);
  protected readonly query = signal('');
  protected readonly projects = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    return this.workspace.summaries().filter((project) => words.every((word) => project.name.toLowerCase().includes(word)));
  });
}

/** The phone's Projects: every project, to open its workflows, schema, files and GitHub. */
@Component({
  selector: 'app-projects',
  imports: [ProjectList, SidebarToggle, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      <span class="title pad">Projects</span>
      <span class="n">{{ workspace.projects().length }}</span>
    </header>
    <main class="page">
      @if (workspace.error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ workspace.error() }}</p>
      }
      <app-project-list [heading]="false" />
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .n { padding-right: var(--s2); color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
  `,
})
export class ProjectsPage {
  protected readonly workspace = inject(Workspace);

  constructor() {
    void this.workspace.refresh();
  }
}
