import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Api, type Found } from '../api';
import { Icon } from '../icon';
import { baseName, dirName, marked, recentFiles } from './paths';

export type Pick = { path: string | null; line: number | null };

/** `src/app.ts:42` → the query and the line; `:42` alone is a line of the open file. */
export function splitLine(query: string): { query: string; line: number | null } {
  const match = /^(.*?):(\d+)$/.exec(query.trim());
  return match === null ? { query: query.trim(), line: null } : { query: match[1] ?? '', line: Number(match[2]) || null };
}

/** Go to file: type part of a path, arrows to choose, Enter to open. */
@Component({
  selector: 'app-quick-open',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="closed.emit()">
      <div class="palette" role="dialog" aria-modal="true" aria-label="Go to file" (click)="$event.stopPropagation()" (keydown.escape)="close($event)">
        <div class="search-box">
          <app-icon name="search" [size]="15" />
          <input
            #input
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="quick-open-list"
            [attr.aria-activedescendant]="items().length ? 'quick-open-' + active() : null"
            placeholder="Go to file  (add :12 for a line)"
            autocomplete="off"
            spellcheck="false"
            [value]="text()"
            (input)="text.set($any($event.target).value)"
            (keydown)="onKey($event)"
          />
        </div>
        <div class="list" id="quick-open-list" role="listbox" aria-label="Files">
          @if (!parsed().query && recent().length) {
            <div class="label">Recently opened</div>
          }
          @for (item of items(); track item.path; let i = $index) {
            <div
              class="item"
              role="option"
              [id]="'quick-open-' + i"
              [attr.aria-selected]="i === active()"
              [class.active]="i === active()"
              (mousedown)="$event.preventDefault()"
              (mousemove)="active.set(i)"
              (click)="choose(i)"
            >
              <app-icon name="file" [size]="14" />
              <!-- One run per span, with no text between them: a line break there would show as a space. -->
              <span class="base">
                @for (run of item.base; track $index) {
                  <span [class.hit]="run.hit">{{ run.text }}</span>
                }
              </span>
              <span class="dir">
                @for (run of item.dir; track $index) {
                  <span [class.hit]="run.hit">{{ run.text }}</span>
                }
              </span>
            </div>
          } @empty {
            <div class="none">
              @if (error()) {
                {{ error() }}
              } @else if (parsed().query) {
                {{ searching() ? 'Looking…' : 'No file matches.' }}
              } @else if (parsed().line) {
                Press Enter to go to line {{ parsed().line }}.
              } @else {
                Type part of a file's name or path.
              }
            </div>
          }
        </div>
        <div class="foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
          @if (total()) {
            <span class="total">{{ total() }} files</span>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    .backdrop { position: fixed; inset: 0; z-index: 60; display: flex; justify-content: center; align-items: flex-start; padding: 12vh var(--s3) var(--s3); background: var(--scrim); animation: fade var(--t) var(--ease); }
    .palette { display: flex; flex-direction: column; width: 100%; max-width: 620px; max-height: 70vh; overflow: hidden; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); animation: rise var(--t) var(--ease-out); }
    .search-box { flex: none; padding: var(--s2); border-bottom: 1px solid var(--border); }
    .search-box app-icon { left: 20px; }
    .search-box input { height: 38px; border: 0; background: transparent; font-size: var(--fs-md); padding-left: 34px; }
    .search-box input:focus { box-shadow: none; }
    .list { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s1) var(--s2) var(--s2); }
    .label { padding: var(--s2) var(--s2) var(--s1); font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
    .item { display: flex; align-items: center; gap: var(--s2); height: 32px; padding: 0 var(--s2); border-radius: var(--r-sm); cursor: pointer; white-space: nowrap; font-size: var(--fs-ui); }
    .item app-icon { color: var(--muted); }
    .item.active { background: var(--accent-soft); }
    .item.active app-icon { color: var(--accent); }
    .base { flex: none; color: var(--text-strong); font-weight: 500; }
    .dir { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font-size: var(--fs-sm); direction: rtl; text-align: left; }
    .hit { color: var(--accent); font-weight: 700; }
    .none { padding: var(--s4) var(--s2); color: var(--faint); font-size: var(--fs-ui); }
    .foot { display: flex; gap: var(--s4); flex: none; padding: 6px var(--s3); border-top: 1px solid var(--border); background: var(--surface-2); color: var(--faint); font-size: var(--fs-xs); }
    .foot span { display: inline-flex; align-items: center; gap: 3px; }
    .foot .total { margin-left: auto; }
    @media (pointer: coarse) { .foot { display: none; } .item { height: 40px; } }
  `,
})
export class QuickOpen {
  readonly projectId = input.required<string>();
  /** A commit whose files are found, as git has them there; null for the folder as it is. */
  readonly at = input<string | null>(null);
  readonly pick = output<Pick>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');
  protected readonly text = signal('');
  protected readonly active = signal(0);
  protected readonly searching = signal(false);
  protected readonly error = signal('');
  protected readonly total = signal(0);
  private readonly found = signal<Found[]>([]);
  protected readonly recent = signal<string[]>([]);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  protected readonly parsed = computed(() => splitLine(this.text()));

  protected readonly items = computed(() => {
    const files: Found[] = this.parsed().query ? this.found() : this.recent().map((path) => ({ path, positions: [] }));
    return files.map((file) => {
      const positions = new Set(file.positions);
      const dir = dirName(file.path);
      return { path: file.path, base: marked(baseName(file.path), positions, dir === '' ? 0 : dir.length + 1), dir: marked(dir, positions) };
    });
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      untracked(() => {
        this.recent.set(recentFiles(projectId));
        void this.search(projectId, ''); // the count of files, and a warm list on the hub
      });
    });
    effect(() => {
      const query = this.parsed().query;
      untracked(() => {
        this.active.set(0);
        clearTimeout(this.timer);
        if (query === '') {
          this.found.set([]);
          return;
        }
        this.searching.set(true);
        this.timer = setTimeout(() => void this.search(this.projectId(), query), 60);
      });
    });
    afterNextRender(() => this.input().nativeElement.focus());
  }

  private async search(projectId: string, query: string): Promise<void> {
    const seq = ++this.seq;
    try {
      const result = await this.api.find(projectId, query, 60, this.at());
      if (seq !== this.seq) return;
      this.found.set(result.files);
      this.total.set(result.total);
      this.error.set('');
    } catch (error) {
      if (seq === this.seq) this.error.set((error as Error).message);
    } finally {
      if (seq === this.seq) this.searching.set(false);
    }
  }

  protected onKey(event: KeyboardEvent): void {
    const count = this.items().length;
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
      this.active.set(count === 0 ? 0 : (this.active() + 1) % count);
    } else if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
      this.active.set(count === 0 ? 0 : (this.active() - 1 + count) % count);
    } else if (event.key === 'Enter' && !event.isComposing) {
      this.choose(this.active());
    } else {
      return;
    }
    event.preventDefault();
    document.getElementById(`quick-open-${this.active()}`)?.scrollIntoView({ block: 'nearest' });
  }

  protected choose(index: number): void {
    const { query, line } = this.parsed();
    const item = this.items()[index];
    if (item !== undefined) this.pick.emit({ path: item.path, line });
    else if (query === '' && line !== null) this.pick.emit({ path: null, line });
  }

  /** Esc stops here: on the chat page it would also interrupt Claude. */
  protected close(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closed.emit();
  }
}
