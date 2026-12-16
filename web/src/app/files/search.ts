import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Api, type GrepMatch } from '../api';
import { Icon } from '../icon';
import { baseName, dirName } from './paths';

type Run = { text: string; hit: boolean };

/** The pattern a search looks for, as the hub reads it; null when it is not a valid one. */
export function searchPattern(query: string, options: { regex: boolean; caseSensitive: boolean }): RegExp | null {
  try {
    const source = options.regex ? query : query.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(source, options.caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

/** A line of code for a narrow list: without its indent, and starting a little before the match when that is far in. */
export function around(text: string, pattern: RegExp | null): string {
  const line = text.trimStart();
  const at = pattern === null ? -1 : line.search(pattern);
  return at > 32 ? `…${line.slice(at - 16)}` : line;
}

/** A line cut into what the pattern matched and what it did not. */
export function matchRuns(text: string, pattern: RegExp | null): Run[] {
  if (pattern === null) return [{ text, hit: false }];
  const runs: Run[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match[0] === '') break;
    if (match.index > last) runs.push({ text: text.slice(last, match.index), hit: false });
    runs.push({ text: match[0], hit: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), hit: false });
  return runs;
}

/** Search in files: every line with the words in it, file by file; a click opens the file at that line. */
@Component({
  selector: 'app-file-search',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bar">
      <div class="search-box">
        <app-icon name="search" [size]="14" />
        <input
          #input
          type="search"
          placeholder="Search in files"
          aria-label="Search in files"
          spellcheck="false"
          autocomplete="off"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
          (keydown.enter)="now()"
          (keydown.arrowdown)="step($event, 1)"
        />
      </div>
      <button class="toggle" [class.on]="caseSensitive()" [attr.aria-pressed]="caseSensitive()" (click)="caseSensitive.set(!caseSensitive())" title="Match case" aria-label="Match case">Aa</button>
      <button class="toggle" [class.on]="regex()" [attr.aria-pressed]="regex()" (click)="regex.set(!regex())" title="Regular expression" aria-label="Regular expression">.*</button>
    </div>
    <div class="status" role="status">
      @if (error()) {
        <span class="error-text">{{ error() }}</span>
      } @else if (searching()) {
        Searching…
      } @else if (done()) {
        @if (matches().length) {
          {{ matches().length }} {{ matches().length === 1 ? 'line' : 'lines' }} in {{ groups().length }} {{ groups().length === 1 ? 'file' : 'files' }}{{ truncated() ? ', only the first shown' : '' }}
        } @else {
          Nothing found.
        }
      } @else {
        Files git ignores are left out.
      }
    </div>
    <div class="results" #results (keydown)="onKey($event)">
      @for (group of groups(); track group.path) {
        <div class="group">
          <button class="file" (click)="toggle(group.path)" [attr.aria-expanded]="!collapsed().has(group.path)" [title]="group.path">
            <app-icon class="caret" [class.open]="!collapsed().has(group.path)" name="chevron-right" [size]="11" [stroke]="2.2" />
            <span class="base">{{ group.base }}</span>
            <span class="dir">{{ group.dir }}</span>
            <span class="count">{{ group.hits.length }}</span>
          </button>
          @if (!collapsed().has(group.path)) {
            @for (hit of group.hits; track hit.line) {
              <button class="hit" [class.current]="group.path === current() && hit.line === currentLine()" (click)="open.emit({ path: group.path, line: hit.line })">
                <span class="ln">{{ hit.line }}</span>
                <!-- One run per span, with no text between them: a line break there would show as a space. -->
                <span class="text">
                  @for (run of hit.runs; track $index) {
                    <span [class.match]="run.hit">{{ run.text }}</span>
                  }
                </span>
              </button>
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; }
    .bar { display: flex; align-items: center; gap: 4px; padding: var(--s2) var(--s2) var(--s1); }
    .search-box { flex: 1; }
    .search-box input { height: 30px; background: var(--bg); }
    .toggle { flex: none; width: 30px; height: 30px; border: 1px solid transparent; border-radius: var(--r-sm); background: none; color: var(--muted); font: 600 var(--fs-sm) var(--mono); }
    .toggle:hover { background: var(--surface-2); color: var(--text); }
    .toggle.on { background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); }
    .status { padding: 2px var(--s3) var(--s2); color: var(--faint); font-size: var(--fs-xs); }
    .error-text { color: var(--danger); }
    .results { flex: 1; min-height: 0; overflow-y: auto; padding: 0 var(--s2) var(--s4); }
    button { display: flex; align-items: center; width: 100%; border: 0; background: none; text-align: left; border-radius: var(--r-sm); white-space: nowrap; }
    button:hover { background: var(--surface-2); }
    button:focus-visible { outline-offset: -2px; }
    .file { gap: 6px; height: 26px; padding: 0 var(--s2) 0 2px; font-size: var(--fs-ui); }
    .caret { color: var(--faint); transition: transform var(--t) var(--ease); }
    .caret.open { transform: rotate(90deg); }
    .base { flex: none; font-weight: 600; color: var(--text-strong); }
    .dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font-size: var(--fs-xs); direction: rtl; text-align: left; }
    .count { flex: none; min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--surface-3); color: var(--muted); font-size: var(--fs-xs); line-height: 16px; text-align: center; font-variant-numeric: tabular-nums; }
    .hit { gap: var(--s2); min-height: 22px; padding: 1px var(--s2) 1px 20px; font: var(--fs-sm) / 1.5 var(--mono); color: var(--muted); }
    .hit.current { background: var(--accent-soft); color: var(--text); }
    .ln { flex: none; min-width: 28px; text-align: right; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
    .match { background: color-mix(in srgb, var(--waiting) 28%, transparent); color: var(--text-strong); border-radius: 2px; }
  `,
})
export class FileSearch {
  readonly projectId = input.required<string>();
  /** A commit searched, as git has it there; null for the folder as it is. */
  readonly at = input<string | null>(null);
  /** The open file and line, marked in the results. */
  readonly current = input<string | null>(null);
  readonly currentLine = input<number | null>(null);
  readonly open = output<{ path: string; line: number }>();

  private readonly api = inject(Api);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');
  private readonly results = viewChild.required<ElementRef<HTMLElement>>('results');
  protected readonly query = signal('');
  protected readonly regex = signal(false);
  protected readonly caseSensitive = signal(false);
  protected readonly matches = signal<GrepMatch[]>([]);
  protected readonly truncated = signal(false);
  protected readonly searching = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal('');
  protected readonly collapsed = signal<ReadonlySet<string>>(new Set());
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: AbortController | undefined;

  protected readonly groups = computed(() => {
    const pattern = searchPattern(this.query(), { regex: this.regex(), caseSensitive: this.caseSensitive() });
    const groups = new Map<string, { path: string; base: string; dir: string; hits: { line: number; runs: Run[] }[] }>();
    for (const match of this.matches()) {
      let group = groups.get(match.path);
      if (group === undefined) {
        group = { path: match.path, base: baseName(match.path), dir: dirName(match.path), hits: [] };
        groups.set(match.path, group);
      }
      group.hits.push({ line: match.line, runs: matchRuns(around(match.text, pattern), pattern) });
    }
    return [...groups.values()];
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      const query = this.query();
      const options = { regex: this.regex(), caseSensitive: this.caseSensitive(), at: this.at() };
      untracked(() => {
        clearTimeout(this.timer);
        if (query.trim().length < 2) {
          this.reset();
          return;
        }
        this.timer = setTimeout(() => void this.search(projectId, query, options), 300);
      });
    });
  }

  focus(): void {
    this.input().nativeElement.focus();
    this.input().nativeElement.select();
  }

  /** Enter searches at once, even for one letter. */
  protected now(): void {
    clearTimeout(this.timer);
    if (this.query() !== '') void this.search(this.projectId(), this.query(), { regex: this.regex(), caseSensitive: this.caseSensitive(), at: this.at() });
  }

  private reset(): void {
    this.running?.abort();
    this.matches.set([]);
    this.searching.set(false);
    this.done.set(false);
    this.error.set('');
  }

  private async search(projectId: string, query: string, options: { regex: boolean; caseSensitive: boolean; at: string | null }): Promise<void> {
    this.running?.abort();
    const running = new AbortController();
    this.running = running;
    this.searching.set(true);
    try {
      const result = await this.api.grep(projectId, query, options, running.signal);
      if (running.signal.aborted) return;
      this.matches.set(result.matches);
      this.truncated.set(result.truncated === true);
      this.collapsed.set(new Set());
      this.error.set('');
      this.done.set(true);
    } catch (error) {
      if (running.signal.aborted) return;
      this.matches.set([]);
      this.error.set((error as Error).message);
    } finally {
      if (this.running === running) this.searching.set(false);
    }
  }

  protected toggle(path: string): void {
    const next = new Set(this.collapsed());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    this.collapsed.set(next);
  }

  /** Arrows move through the results; up from the first goes back to the box. */
  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') this.step(event, 1);
    else if (event.key === 'ArrowUp') this.step(event, -1);
  }

  protected step(event: Event, by: number): void {
    const buttons = [...this.results().nativeElement.querySelectorAll<HTMLButtonElement>('button')];
    if (buttons.length === 0) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = index + by;
    if (next < 0) this.input().nativeElement.focus();
    else buttons[Math.min(next, buttons.length - 1)]?.focus();
  }
}
