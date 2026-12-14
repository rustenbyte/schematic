import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { toolSummary, type Item } from '../chat-model';
import { Diff, diffLines, diffStats } from '../diff';

type ToolItem = Extract<Item, { kind: 'tool' }>;

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** One tool call: a line that opens to its output; an edit opens to its diff by itself. */
@Component({
  selector: 'app-tool',
  imports: [Diff],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tool" [class.agent]="item().agent" [class.failed]="item().result?.ok === false">
      <button class="line" (click)="open.set(!isOpen())" [attr.aria-expanded]="isOpen()">
        <span class="state">
          @if (!item().result) {
            <span class="spin"></span>
          } @else if (item().result?.ok) {
            ✓
          } @else {
            ✗
          }
        </span>
        <span class="name">{{ item().tool }}</span>
        <span class="summary" [class.mono]="mono()">{{ summary() }}</span>
        @if (stats(); as s) {
          <span class="stats"><span class="add">+{{ s.added }}</span> <span class="del">−{{ s.removed }}</span></span>
        }
        <span class="caret">{{ isOpen() ? '▾' : '▸' }}</span>
      </button>
      @if (isOpen()) {
        <div class="body">
          @if (hasDiff()) {
            <app-diff [patch]="item().result?.patch" [created]="item().result?.content" [truncated]="item().result?.truncated ?? false" />
            @if (item().result?.ok === false) {
              <pre class="out">{{ item().result?.text }}</pre>
            }
          } @else {
            @if (item().tool === 'Bash') {
              <pre class="cmd">$ {{ item().input['command'] }}</pre>
            }
            @if (item().result) {
              <pre class="out">{{ item().result?.text || '(no output)' }}</pre>
            } @else if (item().tool !== 'Bash') {
              <pre class="out">{{ inputText() }}</pre>
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    .tool { border: 1px solid var(--border); border-radius: 10px; background: var(--surface); overflow: hidden; }
    .tool.agent { margin-left: 18px; opacity: 0.9; }
    .tool.failed { border-color: color-mix(in srgb, var(--danger) 45%, var(--border)); }
    .line { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; border: 0; background: none; text-align: left; font-size: 13px; min-height: 34px; }
    .state { width: 14px; flex: none; color: var(--idle); text-align: center; }
    .failed .state { color: var(--danger); }
    .name { flex: none; font-weight: 600; }
    .summary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
    .summary.mono { font-family: var(--mono); font-size: 12px; }
    .stats { flex: none; font: 12px var(--mono); }
    .stats .add { color: var(--idle); } .stats .del { color: var(--danger); }
    .caret { flex: none; color: var(--muted); font-size: 11px; }
    .body { border-top: 1px solid var(--border); max-height: 420px; overflow: auto; }
    pre { margin: 0; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
    .cmd { background: var(--surface-2); }
    .out { color: var(--text); }
    .spin { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--busy); border-right-color: transparent; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class ToolRow {
  readonly item = input.required<ToolItem>();
  readonly root = input('');
  protected readonly open = signal<boolean | null>(null);

  protected readonly hasDiff = computed(() => {
    const result = this.item().result;
    return EDITS.has(this.item().tool) && result?.filePath !== undefined && ((result.patch?.length ?? 0) > 0 || result.content !== undefined);
  });
  protected readonly isOpen = computed(() => this.open() ?? this.hasDiff());
  protected readonly summary = computed(() => toolSummary(this.item().tool, this.item().input, this.root()));
  protected readonly mono = computed(() => ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep'].includes(this.item().tool));
  protected readonly stats = computed(() => {
    if (!this.hasDiff()) return null;
    const result = this.item().result;
    return diffStats(diffLines(result?.patch, result?.content));
  });
  protected readonly inputText = computed(() => JSON.stringify(this.item().input, null, 2));
}
