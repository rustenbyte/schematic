import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type MenuEntry, MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { SidebarToggle } from '../sidebar-toggle';
import { type ProjectSummary, Workspace } from '../workspace';

/** What a dragged project card carries: its project's id, so only a card of ours drops in the list. */
const PROJECT_DRAG = 'application/x-schematic-project';

/** Where a point falls among cards laid out in rows: how many come before it, read row by row. */
export function dropSlot(cards: readonly { top: number; bottom: number; left: number; width: number }[], point: { x: number; y: number }): number {
  return cards.filter((card) => card.bottom < point.y || (card.top <= point.y && card.left + card.width / 2 < point.x)).length;
}

/**
 * Every project, to find by name: on the desktop's Overview, and the phone's Projects. A card dragged to another place
 * (or moved by its menu) puts the projects in the person's own order, the same everywhere they show.
 */
@Component({
  selector: 'app-project-list',
  imports: [RouterLink, Icon, MenuTrigger],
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
      <button type="button" class="btn small" (click)="workspace.addingProject.set(true)" title="From GitHub, or from scratch"><app-icon name="plus" [size]="14" [stroke]="2.2" /> New project</button>
    </div>
    <div class="grid" #grid [class.arranging]="dragging() !== null" (dragover)="dragOver($event)" (dragleave)="dragLeave($event)" (drop)="drop($event)">
      @if (dropLine(); as line) {
        <span class="drop-line" aria-hidden="true" [style.left.px]="line.x" [style.top.px]="line.y" [style.height.px]="line.height"></span>
      }
      @for (project of projects(); track project.id) {
        <a
          class="card row project"
          [routerLink]="['/p', project.id]"
          [attr.data-project]="project.id"
          [appMenu]="cardMenu(project)"
          [attr.draggable]="query() === '' ? 'true' : null"
          [class.dragging]="dragging() === project.id"
          (dragstart)="dragStart($event, project.id)"
          (dragend)="dragEnd()"
        >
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
              <p>Clone one of your repositories from GitHub, or start one from scratch.</p>
              <button type="button" class="btn primary small" (click)="workspace.addingProject.set(true)"><app-icon name="plus" [size]="14" [stroke]="2.2" /> New project</button>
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
    .projects-head .btn { flex: none; }
    @media (max-width: 640px) { .projects-head { flex-wrap: wrap; } .projects-head .search-box { flex: 1; width: auto; min-width: 0; } }
    .empty-state .btn { margin-top: var(--s3); }
    .grid { position: relative; display: grid; gap: var(--s2); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    /* While a card is dragged there is room under the last row, to drop it last. */
    .grid.arranging { padding-bottom: var(--s6); }
    .project.dragging { opacity: 0.4; }
    .drop-line { position: absolute; width: 2px; border-radius: 1px; background: var(--accent); pointer-events: none; }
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
  private readonly router = inject(Router);
  private readonly grid = viewChild.required<ElementRef<HTMLElement>>('grid');
  /** The project whose card is being dragged, while it is. */
  protected readonly dragging = signal<string | null>(null);
  /** Where it would land: its place among the other cards, and the line drawn there. */
  private readonly landing = signal<{ index: number; line: { x: number; y: number; height: number } | null } | null>(null);
  protected readonly dropLine = computed(() => this.landing()?.line ?? null);
  /** Says "Projects" and how many over the list; a page that is only the list has it in its top bar. */
  readonly heading = input(true);
  protected readonly query = signal('');
  protected readonly projects = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    return this.workspace.summaries().filter((project) => words.every((word) => project.name.toLowerCase().includes(word)));
  });

  /** A card's menu: open it, start a workflow in it, and move it among the projects. */
  protected cardMenu(project: ProjectSummary): MenuEntry[] {
    return [
      { label: 'Open', icon: 'folder-open', run: () => void this.router.navigate(['/p', project.id]) },
      { label: 'New workflow', icon: 'plus', run: () => void this.workspace.newChat(project.id) },
      'separator',
      ...this.workspace.placeMenu(project.id),
    ];
  }

  protected dragStart(event: DragEvent, id: string): void {
    if (this.query() !== '' || event.dataTransfer === null) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(PROJECT_DRAG, id);
    this.dragging.set(id);
  }

  /** Where the card would land among the others, worked out from the cards as they stand; a line shows it. */
  protected dragOver(event: DragEvent): void {
    const id = this.dragging();
    if (id === null || event.dataTransfer?.types.includes(PROJECT_DRAG) !== true) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const grid = this.grid().nativeElement;
    const cards = [...grid.querySelectorAll<HTMLElement>('a.project')].filter((card) => card.dataset['project'] !== id).map((card) => card.getBoundingClientRect());
    const index = dropSlot(cards, { x: event.clientX, y: event.clientY });
    const frame = grid.getBoundingClientRect();
    const next = cards[index];
    const previous = cards[index - 1];
    const gap = Number.parseFloat(getComputedStyle(grid).columnGap) || 0;
    // On the pointer's row: after the card before it there, else before the one after it.
    const after = previous !== undefined && (next === undefined || event.clientY <= previous.bottom);
    const line = after
      ? { x: previous.right - frame.left + gap / 2 - 1, y: previous.top - frame.top, height: previous.height }
      : next !== undefined
        ? { x: next.left - frame.left - gap / 2 - 1, y: next.top - frame.top, height: next.height }
        : null;
    const was = this.landing();
    if (was?.index !== index || was.line?.x !== line?.x || was.line?.y !== line?.y) this.landing.set({ index, line });
  }

  protected dragLeave(event: DragEvent): void {
    if (!this.grid().nativeElement.contains(event.relatedTarget as Node | null)) this.landing.set(null);
  }

  protected drop(event: DragEvent): void {
    const id = this.dragging();
    const landing = this.landing();
    if (id === null || landing === null) return;
    event.preventDefault();
    this.dragEnd();
    void this.workspace.moveProject(id, landing.index);
  }

  protected dragEnd(): void {
    this.dragging.set(null);
    this.landing.set(null);
  }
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
