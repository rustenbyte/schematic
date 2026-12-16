import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Hunk } from './chat-model';

export type DiffLine = { kind: 'add' | 'del' | 'same' | 'gap'; old?: number; new?: number; text: string };

/** The lines of a patch with their numbers, a gap between hunks; a new file is all additions. */
export function diffLines(patch: readonly Hunk[] | undefined, created?: string): DiffLine[] {
  if (created !== undefined && (patch === undefined || patch.length === 0)) {
    const lines = created.split('\n');
    if (lines.length > 1 && lines.at(-1) === '') lines.pop(); // the file's last newline ends a line, it starts none
    return lines.map((text, index) => ({ kind: 'add', new: index + 1, text }));
  }
  const lines: DiffLine[] = [];
  for (const [index, hunk] of (patch ?? []).entries()) {
    if (index > 0 || hunk.oldStart > 1) lines.push({ kind: 'gap', text: `@@ ${hunk.oldStart},${hunk.oldLines} → ${hunk.newStart},${hunk.newLines}` });
    let old = hunk.oldStart;
    let now = hunk.newStart;
    for (const line of hunk.lines) {
      const mark = line[0];
      const text = line.slice(1);
      if (mark === '+') lines.push({ kind: 'add', new: now++, text });
      else if (mark === '-') lines.push({ kind: 'del', old: old++, text });
      else if (mark === '\\') continue; // "\ No newline at end of file"
      else lines.push({ kind: 'same', old: old++, new: now++, text });
    }
  }
  return lines;
}

/** The line of the new file where a patch first changes something: where to look. */
export function firstChange(patch: readonly Hunk[] | undefined): number | null {
  const hunk = patch?.[0];
  if (hunk === undefined) return null;
  let line = hunk.newStart;
  for (const text of hunk.lines) {
    if (text[0] === '+' || text[0] === '-') return line;
    if (text[0] !== '\\') line++;
  }
  return hunk.newStart;
}

export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((line) => line.kind === 'add').length,
    removed: lines.filter((line) => line.kind === 'del').length,
  };
}

@Component({
  selector: 'app-diff',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="diff">
      <table>
        @for (line of lines(); track $index) {
          <tr [class]="line.kind">
            @if (line.kind === 'gap') {
              <td class="gap" [attr.colspan]="numbers() ? 3 : 1">{{ line.text }}</td>
            } @else {
              @if (numbers()) {
                <td class="num">{{ line.old ?? '' }}</td>
                <td class="num">{{ line.new ?? '' }}</td>
              }
              <td class="code"><span class="mark">{{ line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ' }}</span>{{ line.text }}</td>
            }
          </tr>
        }
      </table>
      @if (truncated()) {
        <div class="more">Longer than shown.</div>
      }
    </div>
  `,
  styles: `
    .diff { overflow-x: auto; font: var(--fs-sm)/1.6 var(--mono); background: var(--surface); }
    table { border-collapse: collapse; min-width: 100%; }
    td { padding: 0 var(--s2); vertical-align: top; }
    /* The numbers and the marks are dimmed in their colours, never with opacity: that makes each cell a layer of its own for the browser to put together, thousands in a long workflow, at every key typed. */
    .num { width: 1%; min-width: 36px; color: color-mix(in srgb, var(--faint) 80%, transparent); text-align: right; user-select: none; white-space: nowrap; font-size: var(--fs-xs); }
    tr:not(.gap) .num + .num { border-right: 1px solid var(--border); }
    .code { white-space: pre; padding-left: 0; }
    .mark { display: inline-block; width: 1.6em; text-align: center; user-select: none; color: color-mix(in srgb, currentColor 75%, transparent); }
    tr.add { background: var(--add); color: var(--add-text); }
    tr.add .num { background: color-mix(in srgb, var(--add-strong) 75%, transparent); color: color-mix(in srgb, var(--add-text) 75%, transparent); }
    tr.del { background: var(--del); color: var(--del-text); }
    tr.del .num { background: color-mix(in srgb, var(--del-strong) 75%, transparent); color: color-mix(in srgb, var(--del-text) 75%, transparent); }
    .gap { color: var(--faint); background: var(--surface-2); padding: 3px var(--s3); font-size: var(--fs-xs); }
    .more { padding: 6px var(--s3); color: var(--faint); font: var(--fs-xs) var(--sans); border-top: 1px solid var(--border); }
  `,
})
export class Diff {
  readonly patch = input<readonly Hunk[] | undefined>(undefined);
  readonly created = input<string | undefined>(undefined);
  readonly truncated = input(false);
  /** Line numbers; off where they would be made up. */
  readonly numbers = input(true);
  protected readonly lines = computed(() => diffLines(this.patch(), this.created()));
}
