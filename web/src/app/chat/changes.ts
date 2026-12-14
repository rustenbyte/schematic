import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { shortPath, type Hunk, type Item } from '../chat-model';
import { Diff, diffLines, diffStats } from '../diff';

export type FileChange = {
  path: string;
  edits: { key: string; tool: string; patch?: Hunk[]; content?: string; truncated: boolean; created: boolean }[];
  added: number;
  removed: number;
  created: boolean;
};

/** Every file the chat changed, the latest first, with each of its edits in order. */
export function fileChanges(items: readonly Item[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const item of items) {
    if (item.kind !== 'tool' || !item.result?.ok || item.result.filePath === undefined) continue;
    const { filePath, patch, content, kind, truncated } = item.result;
    if ((patch?.length ?? 0) === 0 && content === undefined) continue;
    const file = files.get(filePath) ?? { path: filePath, edits: [], added: 0, removed: 0, created: false };
    const stats = diffStats(diffLines(patch, content));
    file.edits.push({ key: item.key, tool: item.tool, patch, content, truncated: truncated === true, created: kind === 'create' });
    file.added += stats.added;
    file.removed += stats.removed;
    file.created ||= kind === 'create';
    files.delete(filePath); // most recent last, then reversed
    files.set(filePath, file);
  }
  return [...files.values()].reverse();
}

/** The side panel's Changes: what this chat wrote, file by file. */
@Component({
  selector: 'app-changes',
  imports: [Diff],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (files().length) {
      <div class="summary small muted">
        {{ files().length }} {{ files().length === 1 ? 'file' : 'files' }} ·
        <span class="add">+{{ totals().added }}</span> <span class="del">−{{ totals().removed }}</span>
        <button class="btn small" (click)="toggleAll()">{{ allOpen() ? 'Collapse all' : 'Expand all' }}</button>
      </div>
      @for (file of files(); track file.path) {
        <div class="file">
          <button class="head" (click)="toggle(file.path)" [attr.aria-expanded]="isOpen(file.path)">
            <span class="caret">{{ isOpen(file.path) ? '▾' : '▸' }}</span>
            <span class="path" [title]="file.path">{{ short(file.path) }}</span>
            @if (file.created) {
              <span class="badge">new</span>
            }
            <span class="stats"><span class="add">+{{ file.added }}</span> <span class="del">−{{ file.removed }}</span></span>
          </button>
          @if (isOpen(file.path)) {
            @for (edit of file.edits; track edit.key) {
              <app-diff [patch]="edit.patch" [created]="edit.created ? edit.content : undefined" [truncated]="edit.truncated" />
            }
          }
        </div>
      }
    } @else {
      <p class="muted empty">No changes yet. Files Claude edits in this chat show up here.</p>
    }
  `,
  styles: `
    :host { display: block; padding: 10px; }
    .summary { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
    .summary .btn { margin-left: auto; }
    .file { border: 1px solid var(--border); border-radius: 10px; overflow: hidden; margin-bottom: 8px; background: var(--surface); }
    .head { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 10px; border: 0; background: var(--surface-2); text-align: left; font-size: 13px; }
    .caret { color: var(--muted); font-size: 11px; width: 10px; }
    .path { flex: 1; min-width: 0; font-family: var(--mono); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
    .stats { flex: none; font: 12px var(--mono); }
    .add { color: var(--idle); } .del { color: var(--danger); }
    app-diff + app-diff { display: block; border-top: 1px dashed var(--border); }
    .empty { padding: 12px 4px; }
  `,
})
export class Changes {
  readonly items = input.required<readonly Item[]>();
  readonly root = input('');
  protected readonly files = computed(() => fileChanges(this.items()));
  protected readonly totals = computed(() =>
    this.files().reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 }),
  );
  private readonly closed = signal<ReadonlySet<string>>(new Set());
  protected readonly allOpen = computed(() => this.closed().size === 0);

  protected short(path: string): string {
    return shortPath(path, this.root());
  }

  protected isOpen(path: string): boolean {
    return !this.closed().has(path);
  }

  protected toggle(path: string): void {
    const next = new Set(this.closed());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    this.closed.set(next);
  }

  protected toggleAll(): void {
    this.closed.set(this.allOpen() ? new Set(this.files().map((file) => file.path)) : new Set());
  }
}
