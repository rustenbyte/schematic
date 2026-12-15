import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { shortPath, type Hunk, type Item } from '../chat-model';
import { Diff, diffLines, diffStats, firstChange } from '../diff';
import { FileOpener } from '../files/opener';
import { inProject } from '../files/paths';
import { Icon } from '../icon';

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
  imports: [Diff, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (files().length) {
      <div class="summary">
        <span class="count">{{ files().length }} {{ files().length === 1 ? 'file' : 'files' }} changed</span>
        <span class="stats"><span class="add">+{{ totals().added }}</span><span class="del">−{{ totals().removed }}</span></span>
        <button class="btn ghost small" (click)="toggleAll()">{{ allOpen() ? 'Collapse all' : 'Expand all' }}</button>
      </div>
      <div class="files">
        @for (file of files(); track file.path) {
          <div class="file" [class.open]="isOpen(file.path)">
            <div class="file-head">
              <button class="head" (click)="toggle(file.path)" [attr.aria-expanded]="isOpen(file.path)" [title]="file.path">
                <app-icon class="caret" name="chevron-right" [size]="12" [stroke]="2.2" />
                <app-icon class="ficon" name="file" [size]="14" />
                <span class="path">
                  @if (dir(file.path)) {
                    <span class="dir">{{ dir(file.path) }}</span><span class="slash">/</span>
                  }
                  <span class="base">{{ base(file.path) }}</span>
                </span>
                @if (file.created) {
                  <span class="badge accent">new</span>
                }
                <span class="stats"><span class="add">+{{ file.added }}</span><span class="del">−{{ file.removed }}</span></span>
              </button>
              @if (opener !== null && inProject(file.path, root()) !== null) {
                <button class="open-file" (click)="openFile(file)" [title]="'Open ' + base(file.path) + ' in Files'" [attr.aria-label]="'Open ' + base(file.path) + ' in Files'">
                  <app-icon name="code" [size]="14" />
                </button>
              }
            </div>
            @if (isOpen(file.path)) {
              @for (edit of file.edits; track edit.key) {
                <app-diff [patch]="edit.patch" [created]="edit.created ? edit.content : undefined" [truncated]="edit.truncated" />
              }
            }
          </div>
        }
      </div>
    } @else {
      <div class="empty-state">
        <span class="glyph"><app-icon name="diff" [size]="20" /></span>
        <h2>No changes yet</h2>
        <p>Files Claude edits in this chat show up here, file by file.</p>
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    .summary { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 var(--s2) 0 var(--s4); border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--sidebar) 90%, transparent); backdrop-filter: blur(10px); font-size: var(--fs-ui); }
    .count { font-weight: 600; color: var(--text); }
    .summary .btn { margin-left: auto; }
    .files { display: flex; flex-direction: column; gap: var(--s2); padding: var(--s3); }
    .file { border: 1px solid var(--border); border-radius: var(--r); overflow: hidden; background: var(--surface); }
    .file-head { display: flex; align-items: center; background: var(--surface); }
    .file.open .file-head { border-bottom: 1px solid var(--border); }
    .open-file { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; margin-right: 4px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); }
    .open-file:hover { background: var(--surface-2); color: var(--accent); }
    .head { display: flex; align-items: center; gap: var(--s2); flex: 1; min-width: 0; width: 100%; height: 36px; padding: 0 var(--s3) 0 10px; border: 0; background: var(--surface); text-align: left; font-size: var(--fs-ui); transition: background-color var(--t-fast) var(--ease); }
    .head:hover { background: var(--surface-2); }
    .caret { color: var(--faint); transition: transform var(--t) var(--ease); }
    .file.open .caret { transform: rotate(90deg); }
    .ficon { color: var(--muted); }
    .path { flex: 1; min-width: 0; display: flex; font-family: var(--mono); font-size: var(--fs-sm); white-space: nowrap; overflow: hidden; }
    .dir { color: var(--faint); overflow: hidden; text-overflow: ellipsis; direction: rtl; flex-shrink: 1; min-width: 0; }
    .slash { color: var(--faint); flex: none; }
    .base { color: var(--text-strong); font-weight: 500; flex: none; }
    .stats { flex: none; display: inline-flex; gap: 6px; font: 500 var(--fs-xs) var(--mono); font-variant-numeric: tabular-nums; }
    .add { color: var(--idle); } .del { color: var(--danger); }
    app-diff + app-diff { display: block; border-top: 1px dashed var(--border-strong); }
    .empty-state { padding-top: 15vh; }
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
  /** In a chat, a changed file opens in the Files panel, at the latest change. */
  protected readonly opener = inject(FileOpener, { optional: true });
  protected readonly inProject = inProject;

  protected openFile(file: FileChange): void {
    const last = file.edits.at(-1);
    this.opener?.open(file.path, firstChange(last?.patch) ?? (last?.created ? 1 : null));
  }
  protected readonly allOpen = computed(() => this.closed().size === 0);

  protected dir(path: string): string {
    const short = shortPath(path, this.root());
    return short.includes('/') ? short.slice(0, short.lastIndexOf('/')) : '';
  }

  protected base(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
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
