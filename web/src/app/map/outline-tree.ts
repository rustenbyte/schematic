import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, input, output, signal, untracked } from '@angular/core';
import { Icon, type IconName } from '../icon';
import type { OutlineNode } from './api';
import { holdersOf, rowOf, treeRows, treeStep, type Mark } from './outline';

const EXPANDED_KEY = 'ci.schema.tree.';

/** The nodes left open in a project's tree, as this device remembers them. */
function storedOpen(projectId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(EXPANDED_KEY + projectId) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string' && key !== '') : [];
  } catch {
    return [];
  }
}

const ICONS: Readonly<Record<OutlineNode['kind'], IconName>> = { folder: 'folder', file: 'file', class: 'sheet' };

/**
 * The schema as a tree: its folders, the files in each and the classes in each file. A folder's row opens its sheet;
 * a file's or a class's goes to the sheet that draws it and selects it there. The row of the open sheet is marked,
 * and the tree opens down to it as the drawing goes from sheet to sheet; the arrow keys move through it as through a
 * tree of files.
 */
@Component({
  selector: 'app-schema-tree',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tree" role="tree" aria-label="The schema's sheets and parts" (keydown)="onKey($event)">
      @for (row of rows(); track row.node.key) {
        <div
          class="item"
          role="treeitem"
          [attr.data-key]="row.node.key"
          [attr.aria-level]="row.depth + 1"
          [attr.aria-expanded]="row.holds ? row.open : null"
          [attr.aria-current]="row.node.key === current() ? 'page' : null"
          [attr.aria-selected]="row.node.key === chosen()"
          [attr.tabindex]="row.node.key === focusable() ? 0 : -1"
          [class.current]="row.node.key === current()"
          [class.chosen]="row.node.key === chosen()"
          [class.added]="row.status === 'added'"
          [class.changed]="row.status === 'changed'"
          [class.removed]="row.status === 'removed'"
          [style.padding-left.px]="4 + row.depth * 14"
          [title]="row.node.key"
          (click)="activate(row.node)"
          (focus)="focused.set(row.node.key)"
        >
          @if (row.holds && row.depth > 0) {
            <button type="button" class="caret" [class.open]="row.open" tabindex="-1" (click)="$event.stopPropagation(); toggle(row.node.key)" [attr.aria-label]="row.open ? 'Close' : 'Open'">
              <app-icon name="chevron-right" [size]="12" [stroke]="2.2" />
            </button>
          } @else {
            <span class="caret"></span>
          }
          <app-icon class="kind" [class.dir]="row.node.kind === 'folder'" [name]="row.node.kind === 'folder' && row.open ? 'folder-open' : icons[row.node.kind]" [size]="15" />
          <span class="name">{{ row.node.name }}</span>
          @if (row.count) {
            <span class="n">{{ row.count }}</span>
          }
        </div>
      } @empty {
        <div class="note">No sheets yet.</div>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .tree { padding: var(--s1) var(--s2) var(--s4); font-size: var(--fs-ui); }
    .item { display: flex; align-items: center; gap: 4px; height: 26px; padding-right: var(--s2); border-radius: var(--r-sm); color: var(--text); cursor: pointer; user-select: none; white-space: nowrap; transition: background-color var(--t-fast) var(--ease); }
    .item:hover { background: var(--surface-2); }
    .item.chosen { background: var(--surface-2); color: var(--text-strong); }
    .item.current { background: var(--accent-soft); color: var(--text-strong); font-weight: 620; }
    .item:focus-visible { outline-offset: -2px; }
    .caret { display: inline-grid; place-items: center; width: 14px; height: 20px; flex: none; padding: 0; border: 0; background: none; color: var(--faint); cursor: pointer; }
    .caret app-icon { transition: transform var(--t) var(--ease); }
    .caret.open app-icon { transform: rotate(90deg); }
    button.caret:hover { color: var(--text); }
    .kind { flex: none; color: var(--muted); }
    .kind.dir { color: var(--accent); }
    .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .n { margin-left: auto; padding-left: var(--s2); color: var(--faint); font-size: var(--fs-xs); font-weight: 400; font-variant-numeric: tabular-nums; }
    .item.added .n { color: var(--added); font-weight: 650; }
    .item.changed .n { color: var(--changed); font-weight: 650; }
    .item.removed .n { color: var(--removed); font-weight: 650; }
    .item.removed .name { color: var(--removed); text-decoration: line-through; }
    .note { padding: var(--s3) var(--s2); color: var(--faint); font-size: var(--fs-sm); }
    @media (pointer: coarse) {
      .item { height: 38px; }
      .caret { width: 26px; height: 38px; }
    }
    @media (prefers-reduced-motion: reduce) { .caret app-icon, .item { transition: none; } }
  `,
})
export class SchemaTree {
  readonly projectId = input.required<string>();
  /** The outline: every folder, then the files, then the classes, each with the node that holds it. */
  readonly nodes = input.required<readonly OutlineNode[]>();
  /** What each row says at its end: a folder's files, or in a comparison its changes. */
  readonly marks = input<ReadonlyMap<string, Mark>>(new Map());
  /** The open sheet: its row is marked, and the tree opens down to it. */
  readonly current = input<string | null>(null);
  /** The part selected on the drawing: its row, a file's or a class's, is marked too. */
  readonly selected = input<string | null>(null);
  /** A folder's row was chosen: open its sheet. */
  readonly sheet = output<string>();
  /** A file's or a class's row was chosen: go to the sheet that draws it, and select it. */
  readonly part = output<OutlineNode>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly focused = signal<string | null>(null);
  protected readonly icons = ICONS;

  protected readonly rows = computed(() => treeRows(this.nodes(), this.expanded(), this.marks()));
  /** The row of the part selected on the drawing, where the tree has one. */
  protected readonly chosen = computed(() => rowOf(this.nodes(), this.selected()));

  /** The one row in the tab order: the one in focus, else the open sheet's, else the first. */
  protected readonly focusable = computed(() => {
    const keys = new Set(this.rows().map((row) => row.node.key));
    const focused = this.focused();
    if (focused !== null && keys.has(focused)) return focused;
    const current = this.current();
    if (current !== null && keys.has(current)) return current;
    return this.rows()[0]?.node.key ?? null;
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      untracked(() => {
        this.expanded.set(new Set(storedOpen(projectId)));
        this.focused.set(null);
      });
    });
    // The drawing went to another sheet: the tree opens down to it, with what it holds, and brings its row into sight.
    effect(() => {
      const current = this.current();
      const nodes = this.nodes();
      if (current === null || !nodes.some((node) => node.key === current)) return;
      untracked(() => {
        this.open([...holdersOf(nodes, current), current]);
        this.intoSight(current);
      });
    });
    // A part selected on the drawing: its row comes into sight where its holders are open, without opening any.
    effect(() => {
      const chosen = this.chosen();
      if (chosen !== null) untracked(() => this.intoSight(chosen));
    });
  }

  protected activate(node: OutlineNode): void {
    this.focused.set(node.key);
    if (node.kind === 'folder') {
      this.open([node.key]);
      this.sheet.emit(node.key);
    } else {
      this.part.emit(node);
    }
  }

  protected toggle(key: string): void {
    const next = new Set(this.expanded());
    if (!next.delete(key)) next.add(key);
    this.keep(next);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = this.rows();
    const row = rows.find((each) => each.node.key === this.focusable());
    if (event.key === 'Enter' || event.key === ' ') {
      if (row === undefined) return;
      event.preventDefault();
      this.activate(row.node);
      return;
    }
    const step = treeStep(rows, this.focusable(), event.key);
    if (step === null) {
      // The arrows are the tree's own here: they do not also walk the drawing.
      if (event.key.startsWith('Arrow')) event.preventDefault();
      return;
    }
    event.preventDefault();
    if ('toggle' in step) {
      this.toggle(step.toggle);
    } else {
      this.focused.set(step.focus);
      const target = this.row(step.focus);
      target?.focus();
      target?.scrollIntoView({ block: 'nearest' });
    }
  }

  private open(keys: readonly string[]): void {
    const expanded = this.expanded();
    if (keys.every((key) => expanded.has(key))) return;
    this.keep(new Set([...expanded, ...keys]));
  }

  private keep(expanded: ReadonlySet<string>): void {
    this.expanded.set(expanded);
    try {
      localStorage.setItem(EXPANDED_KEY + this.projectId(), JSON.stringify([...expanded]));
    } catch {
      // A device that keeps nothing opens the tree at the open sheet each time.
    }
  }

  private intoSight(key: string): void {
    afterNextRender(() => this.row(key)?.scrollIntoView({ block: 'nearest' }), { injector: this.injector });
  }

  private row(key: string): HTMLElement | null {
    return this.host.nativeElement.querySelector(`[data-key="${CSS.escape(key)}"]`);
  }
}
