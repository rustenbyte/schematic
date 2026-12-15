import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { imagesOf, shortPath, toolSummary, type Item } from '../chat-model';
import { Diff, diffLines, diffStats, firstChange } from '../diff';
import { FileOpener } from '../files/opener';
import { inProject } from '../files/paths';
import { Icon, toolIcon } from '../icon';
import { Images } from './images';
import { PathLabel } from './path';

type ToolItem = Extract<Item, { kind: 'tool' }>;

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const FILE_TOOLS = new Set(['Read', ...EDITS]);

/** One tool call: a line that opens to its output; an edit opens to its diff by itself, a screenshot to its picture. */
@Component({
  selector: 'app-tool',
  imports: [Diff, Icon, Images, PathLabel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tool" [class.agent]="item().agent" [class.failed]="item().result?.ok === false" [class.open]="isOpen()">
      <div class="head">
        <button class="line" (click)="open.set(!isOpen())" [attr.aria-expanded]="isOpen()">
          <span class="icon" [class.run]="!item().result">
            <app-icon [name]="icon()" [size]="14" />
          </span>
          <span class="name">{{ item().tool }}</span>
          @if (filePath(); as path) {
            <app-path class="summary mono" [path]="path" [root]="root()" />
          } @else {
            <span class="summary" [class.mono]="mono()">{{ summary() }}</span>
          }
          @if (stats(); as s) {
            <span class="stats"><span class="add">+{{ s.added }}</span><span class="del">−{{ s.removed }}</span></span>
          }
          <span class="state" [attr.aria-label]="!item().result ? 'Running' : item().result?.ok ? 'Done' : 'Failed'">
            @if (!item().result) {
              <span class="spin"></span>
            } @else if (item().result?.ok) {
              <app-icon name="check" [size]="13" [stroke]="2.4" />
            } @else {
              <app-icon name="x" [size]="13" [stroke]="2.4" />
            }
          </span>
          <app-icon class="caret" name="chevron-right" [size]="12" [stroke]="2.2" />
        </button>
        @if (target(); as t) {
          <button class="open-file" (click)="opener?.open(t.path, t.line)" [title]="'Open ' + t.short + ' in Files'" [attr.aria-label]="'Open ' + t.short + ' in Files'">
            <app-icon name="code" [size]="14" />
          </button>
        }
      </div>
      @if (isOpen()) {
        <div class="body" [class.pictures]="images().length > 0">
          @if (hasDiff()) {
            <app-diff [patch]="item().result?.patch" [created]="item().result?.content" [truncated]="item().result?.truncated ?? false" />
            @if (item().result?.ok === false) {
              <pre class="out err">{{ item().result?.text }}</pre>
            }
          } @else {
            @if (item().tool === 'Bash') {
              <pre class="cmd"><span class="prompt-mark">$</span> {{ item().input['command'] }}</pre>
            }
            @if (images().length > 0) {
              <app-images class="images" [images]="images()" [label]="imageLabel()" />
            }
            @if (item().result && (item().result?.text || images().length === 0)) {
              <pre class="out" [class.err]="item().result?.ok === false">{{ item().result?.text || '(no output)' }}</pre>
            } @else if (!item().result && item().tool !== 'Bash') {
              <pre class="out">{{ inputText() }}</pre>
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    .tool { border: 1px solid var(--border); border-radius: var(--r); background: var(--surface); overflow: hidden; font-size: var(--fs-ui); line-height: 1.5; transition: border-color var(--t-fast) var(--ease); }
    .tool:hover { border-color: var(--border-strong); }
    .tool.agent { margin-left: var(--s5); }
    .tool.failed { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); }
    .head { display: flex; align-items: center; }
    .open-file { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; margin-right: 4px; border: 0; border-radius: var(--r-sm); background: none; color: var(--faint); opacity: 0; transition: opacity var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
    .tool:hover .open-file, .open-file:focus-visible { opacity: 1; }
    .open-file:hover { background: var(--surface-2); color: var(--accent); }
    @media (hover: none) { .open-file { opacity: 1; } }
    .line { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; width: 100%; min-height: 36px; padding: 0 10px 0 var(--s2); border: 0; background: none; text-align: left; font-size: var(--fs-ui); transition: background-color var(--t-fast) var(--ease); }
    .line:hover { background: var(--surface-2); }
    .icon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 24px; height: 24px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--muted); }
    .icon.run { color: var(--accent); background: var(--accent-soft); }
    .failed .icon { color: var(--danger); background: var(--danger-soft); }
    .name { flex: none; font-weight: 600; color: var(--text-strong); }
    .summary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
    .summary.mono { font-family: var(--mono); font-size: var(--fs-sm); }
    app-path.summary { color: var(--text); }
    .stats { flex: none; display: inline-flex; gap: 6px; font: 500 var(--fs-xs) var(--mono); font-variant-numeric: tabular-nums; }
    .stats .add { color: var(--idle); } .stats .del { color: var(--danger); }
    .state { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; color: var(--idle); }
    .failed .state { color: var(--danger); }
    .caret { flex: none; color: var(--faint); transition: transform var(--t) var(--ease); }
    .open .caret { transform: rotate(90deg); }
    .body { border-top: 1px solid var(--border); max-height: 420px; overflow: auto; background: var(--code-bg); }
    .body.pictures { max-height: none; }
    .pictures .out { max-height: 160px; overflow: auto; border-top: 1px solid var(--border); }
    .images { padding: 10px var(--s3); }
    pre { margin: 0; padding: 10px var(--s3); white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-sm); line-height: 1.55; }
    .cmd { color: var(--text-strong); border-bottom: 1px solid var(--border); }
    .prompt-mark { color: var(--accent); user-select: none; }
    .out { color: var(--muted); }
    .out.err { color: var(--danger); }
    .spin { display: inline-block; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--accent-soft); border-top-color: var(--accent); animation: spin 0.7s linear infinite; }
  `,
})
export class ToolRow {
  readonly item = input.required<ToolItem>();
  readonly root = input('');
  protected readonly open = signal<boolean | null>(null);
  /** In a chat, a file the tool read or wrote opens in the Files panel. */
  protected readonly opener = inject(FileOpener, { optional: true });

  /** The file a file tool works on, shown by its name with its folder before it. */
  protected readonly filePath = computed(() => {
    const item = this.item();
    return FILE_TOOLS.has(item.tool) ? String(item.input['file_path'] ?? item.input['notebook_path'] ?? '') : '';
  });

  protected readonly target = computed(() => {
    const item = this.item();
    if (this.opener === null || !FILE_TOOLS.has(item.tool)) return null;
    const path = String(item.input['file_path'] ?? item.input['notebook_path'] ?? '');
    if (path === '' || inProject(path, this.root()) === null) return null;
    const offset = Number(item.input['offset']);
    const line = item.tool === 'Read' ? (offset > 0 ? offset : null) : firstChange(item.result?.patch);
    return { path, line, short: shortPath(path, this.root()) };
  });

  protected readonly hasDiff = computed(() => {
    const result = this.item().result;
    return EDITS.has(this.item().tool) && result?.filePath !== undefined && ((result.patch?.length ?? 0) > 0 || result.content !== undefined);
  });
  /** Screenshots and image files read: what the result showed Claude, the person sees too. */
  protected readonly images = computed(() => imagesOf(this.item()));
  protected readonly imageLabel = computed(() => {
    const path = String(this.item().input['file_path'] ?? '');
    return this.item().tool === 'Read' && path !== '' ? (path.split('/').pop() ?? path) : 'Screenshot';
  });
  protected readonly isOpen = computed(() => this.open() ?? (this.hasDiff() || this.images().length > 0));
  protected readonly icon = computed(() => toolIcon(this.item().tool));
  protected readonly summary = computed(() => toolSummary(this.item().tool, this.item().input, this.root()));
  protected readonly mono = computed(() => ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep'].includes(this.item().tool));
  protected readonly stats = computed(() => {
    if (!this.hasDiff()) return null;
    const result = this.item().result;
    return diffStats(diffLines(result?.patch, result?.content));
  });
  protected readonly inputText = computed(() => JSON.stringify(this.item().input, null, 2));
}
