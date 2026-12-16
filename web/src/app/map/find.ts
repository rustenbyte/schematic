import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, output, signal, untracked, viewChild } from '@angular/core';
import { Icon, type IconName } from '../icon';
import type { Fetch, Finding, FoundKind, Match } from './api';

/** A stretch of a name, marked where it is what was asked for. */
export type Run = { readonly text: string; readonly hit: boolean };

/**
 * A found name with what was asked for marked in it: the last word asked, or where that is a path or a full name,
 * its last step (`services/store.py` marks `store.py`, `store.Store.add` marks `add`).
 */
export function markAsked(name: string, query: string): Run[] {
  const asked = query.trim().toLowerCase().split(/\s+/).at(-1) ?? '';
  const lower = name.toLowerCase();
  const file = asked.slice(Math.max(asked.lastIndexOf('/'), asked.lastIndexOf('\\')) + 1);
  for (const word of [asked, file, file.slice(file.lastIndexOf('.') + 1)]) {
    const at = word === '' ? -1 : lower.indexOf(word);
    if (at < 0) continue;
    return [
      { text: name.slice(0, at), hit: false },
      { text: name.slice(at, at + word.length), hit: true },
      { text: name.slice(at + word.length), hit: false },
    ].filter((run) => run.text !== '');
  }
  return [{ text: name, hit: false }];
}

/** Where a found element is, as a path below the folder the schema is of, with `/` between its folders. */
export function whereOf(path: string, root: string): string {
  const slashed = path.replaceAll('\\', '/');
  const base = root.replaceAll('\\', '/').replace(/\/+$/, '');
  return base !== '' && slashed.startsWith(`${base}/`) ? slashed.slice(base.length + 1) : slashed;
}

const ICONS: Readonly<Record<FoundKind, IconName>> = { folder: 'folder', file: 'file', class: 'sheet', function: 'code' };

/** How many matches the list shows: more than that is asked for more exactly. */
const MOST = 60;

/**
 * Find on the schema: type part of a name, of a folder, a file, a class or a function anywhere in the project, arrows
 * to choose, Enter to go there. The engine finds them (`states/<state>/find`); the page opens what is chosen.
 */
@Component({
  selector: 'app-schema-find',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="closed.emit()">
      <div class="palette" role="dialog" aria-modal="true" aria-label="Find on the schema" (click)="$event.stopPropagation()" (keydown.escape)="close($event)">
        <div class="search-box">
          <app-icon name="search" [size]="15" />
          <input
            #input
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="schema-find-list"
            aria-label="Find a folder, file, class or function"
            [attr.aria-activedescendant]="items().length ? 'schema-find-' + active() : null"
            placeholder="Find a folder, file, class or function"
            autocomplete="off"
            spellcheck="false"
            [value]="text()"
            (input)="text.set($any($event.target).value)"
            (keydown)="onKey($event)"
          />
        </div>
        <div class="found-list" id="schema-find-list" role="listbox" aria-label="Found">
          @for (item of items(); track $index; let i = $index) {
            <div
              class="found"
              role="option"
              [id]="'schema-find-' + i"
              [attr.aria-selected]="i === active()"
              [class.active]="i === active()"
              (mousedown)="$event.preventDefault()"
              (mousemove)="active.set(i)"
              (click)="choose(i)"
            >
              <app-icon [name]="item.icon" [size]="14" />
              <!-- One run per span, with no text between them: a line break there would show as a space. -->
              <span class="found-name">
                @for (run of item.name; track $index) {
                  <span [class.asked]="run.hit">{{ run.text }}</span>
                }
              </span>
              <span class="found-where">{{ item.where }}</span>
              <span class="found-kind">{{ item.match.kind }}</span>
            </div>
          } @empty {
            <div class="found-none">
              @if (error()) {
                {{ error() }}
              } @else if (query()) {
                {{ searching() ? 'Looking…' : 'Nothing in the schema has that name.' }}
              } @else {
                Type part of a name. More words narrow it: <kbd>api routes</kbd> finds routes in api.
              }
            </div>
          }
        </div>
        <div class="found-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
          <span><kbd>↵</kbd> go there</span>
          <span><kbd>esc</kbd> close</span>
          @if (total() > items().length) {
            <span class="found-total">{{ items().length }} of {{ total() }}</span>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    :host { display: contents; }
    .backdrop { position: fixed; inset: 0; z-index: 60; display: flex; justify-content: center; align-items: flex-start; padding: 12vh var(--s3) var(--s3); background: var(--scrim); animation: fade var(--t) var(--ease); }
    .palette { display: flex; flex-direction: column; width: 100%; max-width: 620px; max-height: 70vh; overflow: hidden; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); animation: rise var(--t) var(--ease-out); }
    .search-box { flex: none; padding: var(--s2); border-bottom: 1px solid var(--border); }
    .search-box app-icon { left: 20px; }
    .search-box input { height: 38px; border: 0; background: transparent; font-size: var(--fs-md); padding-left: 34px; }
    .search-box input:focus { box-shadow: none; }
    .found-list { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s1) var(--s2) var(--s2); }
    .found { display: flex; align-items: center; gap: var(--s2); height: 32px; padding: 0 var(--s2); border-radius: var(--r-sm); cursor: pointer; white-space: nowrap; font-size: var(--fs-ui); color: var(--text); }
    .found app-icon { flex: none; color: var(--muted); }
    .found.active { background: var(--accent-soft); }
    .found.active app-icon { color: var(--accent); }
    .found-name { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; color: var(--text-strong); font-weight: 500; }
    .found-where { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font-size: var(--fs-sm); direction: rtl; text-align: left; }
    .found-kind { flex: none; color: var(--faint); font-size: var(--fs-xs); }
    .asked { color: var(--accent); font-weight: 700; }
    .found-none { padding: var(--s4) var(--s2); color: var(--faint); font-size: var(--fs-ui); }
    .found-foot { display: flex; gap: var(--s4); flex: none; padding: 6px var(--s3); border-top: 1px solid var(--border); background: var(--surface-2); color: var(--faint); font-size: var(--fs-xs); }
    .found-foot span { display: inline-flex; align-items: center; gap: 3px; }
    .found-foot .found-total { margin-left: auto; }
    @media (pointer: coarse) { .found-foot { display: none; } .found { height: 40px; } }
  `,
})
export class SchemaFind {
  /** Reads the schema's answers, as the page does. */
  readonly ask = input.required<Fetch>();
  /** The state of the code that is searched: the one the schema shows. */
  readonly state = input.required<string>();
  /** The folder the schema is of: the paths are shown below it. */
  readonly root = input('');
  readonly pick = output<Match>();
  readonly closed = output<void>();

  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');
  protected readonly text = signal('');
  protected readonly active = signal(0);
  protected readonly searching = signal(false);
  protected readonly error = signal('');
  protected readonly total = signal(0);
  private readonly found = signal<readonly Match[]>([]);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  protected readonly query = computed(() => this.text().trim());

  protected readonly items = computed(() => {
    const query = this.query();
    const root = this.root();
    return this.found().map((match) => ({
      match,
      icon: ICONS[match.kind] ?? 'file',
      name: markAsked(match.name, query),
      where: whereOf(match.path, root),
    }));
  });

  constructor() {
    effect(() => {
      const query = this.query();
      untracked(() => {
        this.active.set(0);
        clearTimeout(this.timer);
        if (query === '') {
          this.seq++;
          this.found.set([]);
          this.total.set(0);
          this.searching.set(false);
          return;
        }
        this.searching.set(true);
        this.timer = setTimeout(() => void this.search(query), 80);
      });
    });
    afterNextRender(() => this.input().nativeElement.focus());
  }

  private async search(query: string): Promise<void> {
    const seq = ++this.seq;
    try {
      const path = `states/${encodeURIComponent(this.state())}/find?q=${encodeURIComponent(query)}&limit=${MOST}`;
      const finding = await this.ask()<Finding>(path);
      if (seq !== this.seq) return;
      this.found.set(finding.matches);
      this.total.set(finding.total);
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
    document.getElementById(`schema-find-${this.active()}`)?.scrollIntoView({ block: 'nearest' });
  }

  protected choose(index: number): void {
    const item = this.items()[index];
    if (item !== undefined) this.pick.emit(item.match);
  }

  /** Esc stops here: on the schema it would also clear the selection. */
  protected close(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closed.emit();
  }
}
