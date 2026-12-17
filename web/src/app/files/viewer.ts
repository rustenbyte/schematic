import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Api, type FileText } from '../api';
import { Icon } from '../icon';
import { Markdown } from '../markdown';
import { Desktop } from './desktop';
import { highlight, languageOf, MAX_HIGHLIGHT } from './highlight';
import { ancestors, baseName, bytes } from './paths';

/** Each line's height and the space above the first, in px: a line's place is worked out, not measured. */
const LINE = 20;
const PAD = 12;
const PREVIEW_KEY = 'ci.files.preview';

/** The lines in sight in a scrolled box of code lines `count` long: the first and the last, at least partly shown. */
export function visibleLines(scrollTop: number, height: number, count: number): [number, number] | null {
  if (count === 0 || height <= 0) return null;
  const first = Math.min(count, Math.max(1, Math.floor((scrollTop - PAD) / LINE) + 1));
  const last = Math.min(count, Math.max(first, Math.ceil((scrollTop + height - PAD) / LINE)));
  return [first, last];
}

/** The lines marked, for the person: "Line 7", "Lines 7–12". */
export function markedLabel(line: number, end: number | null): string {
  return end === null || end <= line ? `Line ${line}` : `Lines ${line}–${end}`;
}

/** One file of a project, read only: its text with line numbers and colours, a preview of Markdown and SVG, an image. */
@Component({
  selector: 'app-file-view',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      @if (back()) {
        <button class="icon-btn" (click)="closed.emit()" aria-label="Back to the files"><app-icon name="chevron-left" [size]="18" /></button>
      }
      <nav class="crumbs" aria-label="Path">
        @for (crumb of crumbs(); track crumb.path) {
          <button class="crumb" (click)="folder.emit(crumb.path)" [title]="'Show ' + crumb.path + ' in the tree'">{{ crumb.name }}</button>
          <span class="slash" aria-hidden="true">/</span>
        }
        <span class="name" aria-current="page">{{ name() }}</span>
      </nav>
      @if (previewable()) {
        <div class="seg" role="group" aria-label="Show">
          <button [class.on]="!showPreview()" [attr.aria-pressed]="!showPreview()" (click)="setPreview(false)">Code</button>
          <button [class.on]="showPreview()" [attr.aria-pressed]="showPreview()" (click)="setPreview(true)">Preview</button>
        </div>
      }
      <button class="icon-btn" [class.on]="copied()" (click)="copyPath()" [title]="copied() ? 'Copied' : 'Copy the path' + (line() ? (markedEnd() ? ' and lines' : ' and line') : '')" [attr.aria-label]="copied() ? 'Copied' : 'Copy the path'">
        <app-icon [name]="copied() ? 'check' : 'copy'" [size]="15" />
      </button>
      @if (desktop.offered(at())) {
        <button class="icon-btn" (click)="desktop.open(projectId(), path())" title="Open in default app" aria-label="Open in default app">
          <app-icon name="open" [size]="15" />
        </button>
        <button class="icon-btn" (click)="desktop.reveal(projectId(), path())" [title]="desktop.revealLabel()" [attr.aria-label]="desktop.revealLabel()">
          <app-icon name="folder" [size]="15" />
        </button>
      }
    </header>
    @if (file(); as f) {
      <div class="facts">
        <span>{{ size() }}</span>
        @if (f.kind === 'text') {
          <span>{{ lineCount() }} {{ lineCount() === 1 ? 'line' : 'lines' }}</span>
          @if (language()) {
            <span>{{ language() }}</span>
          }
          @if (plain()) {
            <span title="Large files show without colours">no colours</span>
          }
        }
        @if (line(); as l) {
          <span class="at">{{ marked(l) }}</span>
        }
      </div>
    }
    <div class="body" #body (scroll)="reportVisible()">
      @if (error()) {
        <div class="empty-state">
          <span class="glyph"><app-icon name="alert" [size]="20" /></span>
          <h2>Can't show this file</h2>
          <p>{{ error() }}</p>
        </div>
      } @else if (file(); as f) {
        @if (f.kind === 'image' || (showPreview() && svg())) {
          <div class="image"><img [src]="raw()" [alt]="name()" /></div>
        } @else if (f.kind === 'binary') {
          <div class="empty-state">
            <span class="glyph"><app-icon name="file" [size]="20" /></span>
            <h2>A binary file</h2>
            <p>{{ size() }} of data that isn't text, so there is nothing to read here.</p>
          </div>
        } @else if (showPreview()) {
          <div class="preview"><app-markdown [text]="f.text ?? ''" /></div>
        } @else {
          <div class="code">
            <pre class="gutter" aria-hidden="true" (click)="pick($event)" title="Click a number to mark its line">{{ numbers() }}</pre>
            @if (line(); as l) {
              <div class="mark" [style.top.px]="top(l)" [style.height.px]="markHeight(l)"></div>
            }
            @if (html(); as h) {
              <pre class="text"><code class="hljs" [innerHTML]="h"></code></pre>
            } @else {
              <pre class="text"><code>{{ f.text }}</code></pre>
            }
          </div>
          @if (f.truncated) {
            <p class="more">Only the first MiB of this file is shown.</p>
          }
        }
      } @else {
        <div class="skeleton" aria-busy="true" aria-label="Loading">
          <span class="w60"></span><span class="w90"></span><span class="w75"></span><span class="w40"></span><span class="w90"></span>
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--surface); }
    .head { display: flex; align-items: center; gap: var(--s2); flex: none; height: 44px; padding: 0 var(--s2) 0 var(--s3); border-bottom: 1px solid var(--border); }
    .head .icon-btn { width: 28px; height: 28px; }
    .head .icon-btn.on { color: var(--idle); }
    .crumbs { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: flex-end; gap: 2px; overflow: hidden; font: var(--fs-sm) var(--mono); white-space: nowrap; }
    .crumbs > :first-child { margin-left: auto; }
    .crumb { flex: none; border: 0; background: none; padding: 2px 3px; border-radius: var(--r-sm); color: var(--muted); font: inherit; }
    .crumb:hover { background: var(--surface-2); color: var(--text); }
    .slash { flex: none; color: var(--faint); }
    .name { flex: none; padding: 2px 3px; font-weight: 600; color: var(--text-strong); }
    .seg button { height: 22px; padding: 0 8px; font-size: var(--fs-xs); }
    .facts { display: flex; gap: var(--s3); flex: none; padding: 4px var(--s3); border-bottom: 1px solid var(--border); background: var(--surface-2); color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; }
    .facts .at { margin-left: auto; color: var(--accent); font-weight: 500; }
    .body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
    .code { position: relative; display: flex; width: max-content; min-width: 100%; font: var(--fs-sm) / 20px var(--mono); }
    pre { margin: 0; padding: 12px 0; font: inherit; tab-size: 4; }
    .gutter { position: sticky; left: 0; z-index: 1; flex: none; min-width: 48px; padding-left: var(--s3); padding-right: var(--s3); text-align: right; color: var(--faint); background: var(--surface); border-right: 1px solid var(--border); user-select: none; cursor: pointer; opacity: 0.85; }
    .text { flex: 1; padding-left: var(--s4); padding-right: var(--s6); color: var(--text); white-space: pre; }
    .text code { font: inherit; background: none; border: 0; padding: 0; }
    .mark { position: absolute; left: 0; right: 0; height: 20px; z-index: 2; pointer-events: none; background: var(--accent-soft); }
    .more { margin: 0; padding: var(--s2) var(--s4) var(--s4); color: var(--faint); font-size: var(--fs-sm); }
    .preview { max-width: var(--measure); padding: var(--s5) var(--s6) var(--s8); font-size: var(--fs-body); line-height: 1.65; }
    .image { display: flex; align-items: center; justify-content: center; min-height: 100%; padding: var(--s6); background: repeating-conic-gradient(var(--surface-2) 0 25%, transparent 0 50%) 0 0 / 16px 16px; }
    .image img { max-width: 100%; height: auto; box-shadow: var(--shadow-md); }
    .empty-state { padding-top: 12vh; }
    .skeleton { display: flex; flex-direction: column; gap: 10px; padding: var(--s4); }
    .skeleton span { height: 10px; border-radius: 5px; background: var(--surface-2); animation: pulse 1.4s ease-in-out infinite; }
    .w40 { width: 40%; } .w60 { width: 60%; } .w75 { width: 75%; } .w90 { width: 90%; }
  `,
})
export class FileView {
  readonly projectId = input.required<string>();
  readonly path = input.required<string>();
  /** A commit the file is read at, as git has it there; null for the folder's own. */
  readonly at = input<string | null>(null);
  /** The marked line, scrolled to. */
  readonly line = input<number | null>(null);
  /** With `line`, the last of the lines marked: Claude marks a range. */
  readonly end = input<number | null>(null);
  /** Changes when the file may have changed on disk: it is read again, keeping the scroll. */
  readonly stamp = input(0);
  /** Shows a back button (the stacked layout). */
  readonly back = input(false);
  readonly lineChange = output<number | null>();
  /** A folder of the path was clicked. */
  readonly folder = output<string>();
  readonly closed = output<void>();
  /** The first and the last line in sight, as they change; null for a preview, an image, or nothing. */
  readonly visible = output<[number, number] | null>();

  private readonly api = inject(Api);
  /** Open the file in its default app, or show it in Finder: on the hub's machine. */
  protected readonly desktop = inject(Desktop);
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  protected readonly file = signal<FileText | null>(null);
  protected readonly html = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly copied = signal(false);
  private readonly preview = signal(localStorage.getItem(PREVIEW_KEY) !== 'code');
  private seq = 0;
  /** The commit the file shown was read at. */
  private loadedAt: string | null = null;
  private scrolledFor = '';
  private visibleSaid = '';

  protected readonly name = computed(() => baseName(this.path()));
  protected readonly crumbs = computed(() => ancestors(this.path()).map((path) => ({ path, name: baseName(path) })));
  protected readonly language = computed(() => languageOf(this.path()));
  protected readonly markdown = computed(() => this.language() === 'markdown');
  protected readonly svg = computed(() => this.path().toLowerCase().endsWith('.svg'));
  protected readonly previewable = computed(() => this.file()?.kind === 'text' && (this.markdown() || this.svg()));
  /** A marked line shows in the code. */
  protected readonly showPreview = computed(() => this.previewable() && this.preview() && this.line() === null);
  protected readonly raw = computed(() => this.api.rawUrl(this.projectId(), this.path(), this.at()));
  protected readonly size = computed(() => bytes(this.file()?.size ?? 0));
  protected readonly plain = computed(() => this.language() !== null && (this.file()?.text?.length ?? 0) > MAX_HIGHLIGHT);
  protected readonly lineCount = computed(() => {
    const text = this.file()?.text ?? '';
    const count = text.split('\n').length;
    return text.endsWith('\n') ? count - 1 : count;
  });
  protected readonly numbers = computed(() => Array.from({ length: this.lineCount() }, (_, index) => index + 1).join('\n'));
  /** The last line marked, past the first: a range. */
  protected readonly markedEnd = computed(() => {
    const line = this.line();
    const end = this.end();
    return line !== null && end !== null && end > line ? Math.min(end, this.lineCount() || end) : null;
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      const path = this.path();
      const at = this.at();
      this.stamp();
      untracked(() => void this.load(projectId, path, at));
    });
    // A new file opens at its top, or at the line asked for; reading it again leaves the scroll where it was.
    afterRenderEffect(() => {
      const file = this.file();
      const line = this.line();
      const body = this.body()?.nativeElement;
      if (file === null || body === undefined || file.path !== this.path()) return;
      const key = `${file.path}#${line}`;
      if (key === this.scrolledFor) return;
      this.scrolledFor = key;
      body.scrollTop = line === null ? 0 : Math.max(0, this.top(line) - body.clientHeight / 3);
    });
    // The lines in sight, once the file is shown and as it is shown otherwise.
    afterRenderEffect(() => {
      this.file();
      this.showPreview();
      this.line();
      this.reportVisible();
    });
  }

  protected marked(line: number): string {
    return markedLabel(line, this.markedEnd());
  }

  protected markHeight(line: number): number {
    return ((this.markedEnd() ?? line) - line + 1) * LINE;
  }

  /** Says which lines are in sight, when that changed. */
  protected reportVisible(): void {
    const body = this.body()?.nativeElement;
    const file = this.file();
    const lines =
      body === undefined || file === null || file.kind !== 'text' || this.showPreview() || file.path !== this.path()
        ? null
        : visibleLines(body.scrollTop, body.clientHeight, this.lineCount());
    const said = JSON.stringify(lines);
    if (said === this.visibleSaid) return;
    this.visibleSaid = said;
    this.visible.emit(lines);
  }

  protected top(line: number): number {
    return PAD + (line - 1) * LINE;
  }

  private async load(projectId: string, path: string, at: string | null): Promise<void> {
    const again = this.file()?.path === path && this.loadedAt === at;
    this.loadedAt = at;
    const seq = ++this.seq;
    if (!again) {
      this.file.set(null);
      this.html.set(null);
      this.error.set('');
      this.copied.set(false);
    }
    try {
      const file = await this.api.file(projectId, path, at);
      if (seq !== this.seq) return;
      const shown = this.file();
      if (again && shown !== null && shown.modifiedAt === file.modifiedAt && shown.size === file.size) return;
      const html = file.kind === 'text' ? await highlight(file.text ?? '', languageOf(path)).catch(() => null) : null;
      if (seq !== this.seq) return;
      this.file.set(file);
      this.html.set(html);
      this.error.set('');
    } catch (error) {
      if (seq !== this.seq) return;
      this.file.set(null);
      this.error.set((error as Error).message);
    }
  }

  /** A click on a line number marks that line, or unmarks it. */
  protected pick(event: MouseEvent): void {
    const gutter = event.currentTarget as HTMLElement;
    const line = Math.floor((event.clientY - gutter.getBoundingClientRect().top - PAD) / LINE) + 1;
    if (line < 1 || line > this.lineCount()) return;
    const next = line === this.line() ? null : line;
    this.scrolledFor = `${this.path()}#${next}`; // marked where it is: no jump
    this.lineChange.emit(next);
  }

  protected setPreview(on: boolean): void {
    this.preview.set(on);
    localStorage.setItem(PREVIEW_KEY, on ? 'preview' : 'code');
    if (on && this.line() !== null) this.lineChange.emit(null);
  }

  protected async copyPath(): Promise<void> {
    const line = this.line();
    const end = this.markedEnd();
    const text = line === null ? this.path() : `${this.path()}:${line}${end === null ? '' : `-${end}`}`;
    try {
      await navigator.clipboard.writeText(text);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 1500);
    } catch {
      prompt('Copy this:', text);
    }
  }
}
