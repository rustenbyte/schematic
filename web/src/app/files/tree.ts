import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, input, output, signal, untracked } from '@angular/core';
import { Api, type Listing } from '../api';
import { MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { Desktop } from './desktop';
import { ancestors, childPath, dirName } from './paths';

type Row =
  | { kind: 'dir' | 'file'; path: string; name: string; depth: number; open: boolean; ignored: boolean; link: boolean }
  | { kind: 'note'; path: string; text: string; depth: number; error?: boolean };

const EXPANDED_KEY = 'ci.tree.';

/** The folders left open in a project, as this browser remembers them. */
function storedFolders(projectId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(EXPANDED_KEY + projectId) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((folder): folder is string => typeof folder === 'string' && folder !== '') : [];
  } catch {
    return [];
  }
}

/** A project's folders and files, opened folder by folder as they are needed. Arrow keys move through it. */
@Component({
  selector: 'app-file-tree',
  imports: [Icon, MenuTrigger],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tree" role="tree" aria-label="Files" (keydown)="onKey($event)">
      @for (row of rows(); track row.path) {
        @if (row.kind === 'note') {
          <div class="note" [class.error]="row.error" [style.padding-left.px]="pad(row.depth) + 22">{{ row.text }}</div>
        } @else {
          <div
            class="row"
            role="treeitem"
            [attr.data-path]="row.path"
            [attr.aria-level]="row.depth + 1"
            [attr.aria-expanded]="row.kind === 'dir' ? row.open : null"
            [attr.aria-selected]="row.path === selected()"
            [attr.tabindex]="row.path === focusable() ? 0 : -1"
            [class.selected]="row.path === selected()"
            [class.ignored]="row.ignored"
            [style.padding-left.px]="pad(row.depth)"
            [title]="row.path"
            [appMenu]="desktop.menu(projectId(), at(), row.path, row.kind)"
            (click)="activate(row.path)"
            (focus)="focused.set(row.path)"
          >
            @if (row.kind === 'dir') {
              <app-icon class="caret" [class.open]="row.open" name="chevron-right" [size]="12" [stroke]="2.2" />
              <app-icon class="kind dir" [name]="row.open ? 'folder-open' : 'folder'" [size]="15" />
            } @else {
              <span class="caret"></span>
              <app-icon class="kind" name="file" [size]="15" />
            }
            <span class="name">{{ row.name }}</span>
            @if (row.link) {
              <span class="link" title="A link">↪</span>
            }
            @if (loading().has(row.path)) {
              <span class="spin" aria-label="Loading"></span>
            }
          </div>
        }
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .tree { padding: var(--s1) var(--s2) var(--s4); font-size: var(--fs-ui); }
    .row { display: flex; align-items: center; gap: 4px; height: 26px; padding-right: var(--s2); border-radius: var(--r-sm); color: var(--text); cursor: pointer; user-select: none; white-space: nowrap; transition: background-color var(--t-fast) var(--ease); }
    .row:hover, .row.menu-open { background: var(--surface-2); }
    .row.selected { background: var(--accent-soft); color: var(--text-strong); }
    .row:focus-visible { outline-offset: -2px; }
    .row.ignored { color: var(--faint); }
    .row.ignored .kind { opacity: 0.6; }
    .caret { display: inline-flex; width: 14px; flex: none; color: var(--faint); transition: transform var(--t) var(--ease); }
    .caret.open { transform: rotate(90deg); }
    .kind { color: var(--muted); }
    .kind.dir { color: var(--accent); }
    .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .link { color: var(--faint); font-size: var(--fs-xs); }
    .note { height: 24px; display: flex; align-items: center; color: var(--faint); font-size: var(--fs-sm); font-style: italic; white-space: nowrap; }
    .note.error { color: var(--danger); font-style: normal; }
    .spin { width: 10px; height: 10px; margin-left: auto; flex: none; border-radius: 50%; border: 2px solid var(--accent-soft); border-top-color: var(--accent); animation: spin 0.7s linear infinite; }
  `,
})
export class FileTree {
  readonly projectId = input.required<string>();
  /** A commit whose folders are listed, as git has them there; null for the folder as it is. */
  readonly at = input<string | null>(null);
  /** The open file, marked and shown: its folders open. */
  readonly selected = input<string | null>(null);
  readonly open = output<string>();

  private readonly api = inject(Api);
  /** Open a file, or show it in Finder: each row's menu, on the hub's machine. */
  protected readonly desktop = inject(Desktop);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly listings = signal<ReadonlyMap<string, Listing | { error: string }>>(new Map());
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly loading = signal<ReadonlySet<string>>(new Set());
  protected readonly focused = signal<string | null>(null);
  private readonly inflight = new Map<string, Promise<void>>();

  protected readonly rows = computed<Row[]>(() => {
    const listings = this.listings();
    const expanded = this.expanded();
    const rows: Row[] = [];
    const visit = (folder: string, depth: number, ignored: boolean) => {
      const listing = listings.get(folder);
      if (listing === undefined) {
        rows.push({ kind: 'note', path: `note:${folder}`, text: 'Loading…', depth });
      } else if ('error' in listing) {
        rows.push({ kind: 'note', path: `note:${folder}`, text: listing.error, depth, error: true });
      } else {
        if (listing.entries.length === 0) rows.push({ kind: 'note', path: `note:${folder}`, text: 'Empty', depth });
        for (const entry of listing.entries) {
          const path = childPath(folder, entry.name);
          const open = entry.kind === 'dir' && expanded.has(path);
          const hidden = ignored || entry.ignored === true;
          rows.push({ kind: entry.kind, path, name: entry.name, depth, open, ignored: hidden, link: entry.link === true });
          if (open) visit(path, depth + 1, hidden);
        }
        if (listing.truncated) rows.push({ kind: 'note', path: `more:${folder}`, text: `Only the first ${listing.entries.length} are shown`, depth });
      }
    };
    visit('', 0, false);
    return rows;
  });

  /** The rows a keyboard can land on. */
  private readonly items = computed(() => this.rows().filter((row) => row.kind !== 'note'));

  /** The one row in the tab order: the focused one, else the open file, else the first. */
  protected readonly focusable = computed(() => {
    const paths = new Set(this.items().map((row) => row.path));
    const focused = this.focused();
    if (focused !== null && paths.has(focused)) return focused;
    const selected = this.selected();
    if (selected !== null && paths.has(selected)) return selected;
    return this.items()[0]?.path ?? null;
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      this.at();
      untracked(() => {
        const stored = storedFolders(projectId);
        this.listings.set(new Map());
        this.expanded.set(new Set(stored));
        this.focused.set(null);
        for (const folder of ['', ...stored]) void this.load(folder);
      });
    });
    // The open file's folders open, and its row scrolls into view.
    effect(() => {
      const selected = this.selected();
      if (selected === null) return;
      untracked(() => void this.reveal(selected));
    });
  }

  /** Every folder shown is read again (after Claude changed something); closed ones load when next opened. */
  refresh(): void {
    const expanded = this.expanded();
    const kept = new Map([...this.listings()].filter(([folder]) => folder === '' || expanded.has(folder)));
    this.listings.set(kept);
    for (const folder of kept.keys()) void this.load(folder, true);
  }

  /** Opens the folders down to `path`, once they are read scrolls to it, and with `focus` moves the keyboard there. */
  async reveal(path: string, focus = false): Promise<void> {
    await Promise.all(ancestors(path).map((folder) => this.expand(folder)));
    afterNextRender(
      () => {
        const row = this.row(path);
        row?.scrollIntoView({ block: 'nearest' });
        if (focus && row !== null) {
          this.focused.set(path);
          row.focus();
        }
      },
      { injector: this.injector },
    );
  }

  protected pad(depth: number): number {
    return 4 + depth * 14;
  }

  protected activate(path: string): void {
    this.focused.set(path);
    const row = this.items().find((each) => each.path === path);
    if (row?.kind === 'dir') void this.toggle(path);
    else if (row?.kind === 'file') this.open.emit(path);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const items = this.items();
    const current = this.focusable();
    const index = items.findIndex((row) => row.path === current);
    const row = items[index];
    const move = (to: number) => {
      const target = items[Math.max(0, Math.min(items.length - 1, to))];
      if (target === undefined) return;
      this.focused.set(target.path);
      this.row(target.path)?.focus();
      this.row(target.path)?.scrollIntoView({ block: 'nearest' });
    };
    switch (event.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(items.length - 1);
        break;
      case 'ArrowRight':
        if (row?.kind !== 'dir') return;
        if (!row.open) void this.toggle(row.path);
        else move(index + 1);
        break;
      case 'ArrowLeft':
        if (row === undefined) return;
        if (row.kind === 'dir' && row.open) void this.toggle(row.path);
        else if (dirName(row.path) !== '') move(items.findIndex((each) => each.path === dirName(row.path)));
        break;
      case 'Enter':
      case ' ':
        if (row === undefined) return;
        this.activate(row.path);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private toggle(folder: string): Promise<void> {
    if (!this.expanded().has(folder)) return this.expand(folder);
    this.setExpanded(folder, false);
    return Promise.resolve();
  }

  private expand(folder: string): Promise<void> {
    if (!this.expanded().has(folder)) this.setExpanded(folder, true);
    return this.listings().has(folder) ? Promise.resolve() : this.load(folder);
  }

  private setExpanded(folder: string, open: boolean): void {
    const next = new Set(this.expanded());
    if (open) next.add(folder);
    else next.delete(folder);
    this.expanded.set(next);
    localStorage.setItem(EXPANDED_KEY + this.projectId(), JSON.stringify([...next]));
  }

  /** Reads a folder; a second call while it is on its way waits for the same answer. */
  private load(folder: string, quiet = false): Promise<void> {
    const key = `${this.projectId()}\0${this.at() ?? ''}\0${folder}`;
    const pending = this.inflight.get(key) ?? this.fetch(folder, quiet).finally(() => this.inflight.delete(key));
    this.inflight.set(key, pending);
    return pending;
  }

  private async fetch(folder: string, quiet: boolean): Promise<void> {
    const projectId = this.projectId();
    const at = this.at();
    const still = () => projectId === this.projectId() && at === this.at();
    if (!quiet) this.loading.set(new Set(this.loading()).add(folder));
    try {
      const listing = await this.api.tree(projectId, folder, at);
      if (still()) this.listings.set(new Map(this.listings()).set(folder, listing));
    } catch (error) {
      if (!still()) return;
      // A folder that went away closes; any other failure shows in its place.
      if (folder !== '' && /is not there/.test((error as Error).message)) {
        this.setExpanded(folder, false);
        const next = new Map(this.listings());
        next.delete(folder);
        this.listings.set(next);
      } else {
        this.listings.set(new Map(this.listings()).set(folder, { error: (error as Error).message }));
      }
    } finally {
      const next = new Set(this.loading());
      next.delete(folder);
      this.loading.set(next);
    }
  }

  private row(path: string): HTMLElement | null {
    return this.host.nativeElement.querySelector(`[data-path="${CSS.escape(path)}"]`);
  }
}
