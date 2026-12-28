import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { Branch } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { type AppBranch, appBranches, appBranchNote, branchNote, filterBranches, isCheckedOut, localName, ProjectBranches, type Viewed } from './branches';

/** The most rows the list draws; typing narrows the rest down. */
const SHOWN = 200;

type Row = { branch: Branch; index: number; note: string; looked: boolean };

/**
 * The branch a project's page looks at: its folder's own branches, then each remote's, the latest first. Choosing one
 * shows it on the project's Schema and Files as git has it, without touching the folder; the branch checked out is the
 * folder as it is. While another branch is looked at, the folder can be switched to it, where the hub allows that.
 *
 * With `app` it is the branch the project's own app is on instead: any of the remote's, those workflows build on first.
 */
@Component({
  selector: 'app-branch-picker',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="closed.emit()">
      <div class="palette" role="dialog" aria-modal="true" [attr.aria-label]="app() ? 'Branch the app is on' : 'Branch to look at'" (click)="$event.stopPropagation()" (keydown.escape)="close($event)">
        <div class="search-box">
          <app-icon name="search" [size]="15" />
          <input
            #input
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="branch-list"
            [attr.aria-activedescendant]="rows().length ? 'branch-' + active() : null"
            placeholder="Find a branch"
            autocomplete="off"
            spellcheck="false"
            [value]="text()"
            (input)="find($any($event.target).value)"
            (keydown)="onKey($event)"
          />
        </div>
        @if (app(); as a) {
          <div class="switch">
            <div class="switch-text">
              <span>The app is on <b>{{ a.base ?? "the folder's commit" }}</b>, with the changes of the workflows in it that build on it.</span>
            </div>
          </div>
        } @else if (viewed(); as v) {
          <div class="switch">
            <div class="switch-text">
              <span>Looking at <b>{{ v.name }}</b> as committed; the folder is on {{ list()?.current ?? 'no branch' }}.</span>
              @if (switchError()) {
                <span class="error"><app-icon name="x-circle" [size]="13" /> {{ switchError() }}</span>
              } @else if (list()?.fixed; as why) {
                <span class="why">{{ why }}.</span>
              }
            </div>
            @if (!list()?.fixed) {
              <button type="button" class="btn small" [disabled]="switching()" (click)="switchFolder(v)">
                @if (switching()) {
                  <span class="spin" aria-hidden="true"></span> Switching…
                } @else {
                  Switch the folder to {{ local(v) }}
                }
              </button>
            }
          </div>
        }
        <div class="list" id="branch-list" role="listbox" aria-label="Branches">
          @for (group of groups(); track group.label) {
            <div class="label">{{ group.label }}</div>
            @for (row of group.rows; track row.branch.ref) {
              <div
                class="item"
                role="option"
                [id]="'branch-' + row.index"
                [attr.aria-selected]="row.index === active()"
                [class.active]="row.index === active()"
                [title]="row.branch.subject"
                (mousedown)="$event.preventDefault()"
                (mousemove)="active.set(row.index)"
                (click)="choose(row.index)"
              >
                <app-icon name="branch" [size]="14" />
                <span class="name">{{ row.branch.name }}</span>
                @if (row.note) {
                  <span class="note">{{ row.note }}</span>
                }
                <span class="when">{{ ago(row.branch.date) }}</span>
                <span class="mark">
                  @if (row.looked) {
                    <app-icon name="check" [size]="14" [stroke]="2.2" />
                  }
                </span>
              </div>
            }
          } @empty {
            <div class="none">
              @if (error()) {
                {{ error() }}
              } @else if (loading()) {
                Reading the branches…
              } @else {
                {{ text() ? 'No branch matches.' : 'The project has no branches.' }}
              }
            </div>
          }
          @if (more() > 0) {
            <div class="none">{{ more() }} more: type to narrow them down.</div>
          }
        </div>
        <div class="foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
          <span><kbd>↵</kbd> {{ app() ? 'put the app on it' : 'look at it' }}</span>
          <span><kbd>esc</kbd> close</span>
          <span class="fetch" [title]="fetchError()">{{ fetchState() }}</span>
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
    .switch { display: flex; align-items: center; gap: var(--s3); flex: none; padding: var(--s2) var(--s3); border-bottom: 1px solid var(--border); font-size: var(--fs-ui); line-height: 1.45; }
    .switch-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; color: var(--muted); overflow-wrap: anywhere; }
    .switch-text b { color: var(--text-strong); font-weight: 600; font-family: var(--mono); font-size: var(--fs-sm); }
    .switch .btn { flex: none; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .why { color: var(--faint); font-size: var(--fs-sm); }
    .error { display: inline-flex; align-items: flex-start; gap: 5px; color: var(--danger); font-size: var(--fs-sm); }
    .error app-icon { margin-top: 2px; flex: none; }
    .list { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s1) var(--s2) var(--s2); }
    .label { padding: var(--s2) var(--s2) var(--s1); font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
    .item { display: flex; align-items: center; gap: var(--s2); height: 32px; padding: 0 var(--s2); border-radius: var(--r-sm); cursor: pointer; white-space: nowrap; font-size: var(--fs-ui); }
    .item app-icon { color: var(--muted); flex: none; }
    .item.active { background: var(--accent-soft); }
    .item.active app-icon { color: var(--accent); }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-family: var(--mono); font-size: var(--fs-sm); color: var(--text-strong); }
    .note { flex: none; color: var(--muted); font-size: var(--fs-xs); }
    .when { flex: none; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .mark { flex: none; display: inline-flex; width: 14px; }
    .mark app-icon { color: var(--accent); }
    .none { padding: var(--s4) var(--s2); color: var(--faint); font-size: var(--fs-ui); }
    .foot { display: flex; gap: var(--s4); flex: none; padding: 6px var(--s3); border-top: 1px solid var(--border); background: var(--surface-2); color: var(--faint); font-size: var(--fs-xs); }
    .foot span { display: inline-flex; align-items: center; gap: 3px; }
    .foot .fetch { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    @media (pointer: coarse) { .foot span:not(.fetch) { display: none; } .item { height: 40px; } .backdrop { padding-top: 8vh; } }
    @media (max-width: 640px) { .switch { flex-direction: column; align-items: stretch; } .switch .btn { max-width: none; } }
  `,
})
export class BranchPicker {
  readonly projectId = input.required<string>();
  /** Where the branch is the one the project's own app is on: which that can be, and what choosing one does. */
  readonly app = input<AppBranch | null>(null);
  readonly closed = output<void>();

  private readonly branches = inject(ProjectBranches);
  private readonly layout = inject(Layout);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');
  protected readonly text = signal('');
  protected readonly active = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly fetching = signal(false);
  protected readonly fetched = signal(false);
  protected readonly fetchError = signal('');
  protected readonly switching = signal(false);
  protected readonly switchError = signal('');
  protected readonly ago = ago;
  protected readonly local = localName;

  protected readonly list = computed(() => this.branches.lists().get(this.projectId()));
  protected readonly viewed = computed(() => this.branches.viewed(this.projectId()));
  private readonly matching = computed(() => {
    const app = this.app();
    const all = this.list()?.branches ?? [];
    return filterBranches(app === null ? all : appBranches(all, app), this.text());
  });
  protected readonly more = computed(() => Math.max(0, this.matching().length - SHOWN));
  /** The rows shown, by place: the one looked at (the folder's branch when none is) is ticked. */
  protected readonly rows = computed<Row[]>(() => {
    const list = this.list();
    const viewed = this.viewed();
    const app = this.app();
    return this.matching()
      .slice(0, SHOWN)
      .map((branch, index) => ({
        branch,
        index,
        note: app !== null ? appBranchNote(branch, app, list) : branchNote(branch, list),
        looked: app !== null ? branch.name === app.base : viewed === null ? isCheckedOut(list, branch.ref) : branch.ref === viewed.ref,
      }));
  });
  /** The folder's own branches, then each remote's; for the app those workflows build on, then the remote's others. */
  protected readonly groups = computed(() => {
    const app = this.app();
    const groups = new Map<string, Row[]>();
    for (const row of this.rows()) {
      const label = app?.workflows.has(row.branch.name) ? 'Workflows build on' : (row.branch.remote ?? 'This folder');
      groups.set(label, [...(groups.get(label) ?? []), row]);
    }
    return [...groups].map(([label, rows]) => ({ label, rows }));
  });
  protected readonly fetchState = computed(() => {
    if (this.fetching()) return 'Fetching from the remotes…';
    if (this.fetchError()) return `Not fetched: ${this.fetchError()}`;
    return this.fetched() ? 'Fetched just now' : '';
  });

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      untracked(() => void this.read(projectId));
    });
    // A keyboard types at once; a phone's would cover the list. Closed, the focus goes back where it was.
    const before = document.activeElement;
    afterNextRender(() => {
      if (this.layout.desktop()) this.input().nativeElement.focus();
    });
    inject(DestroyRef).onDestroy(() => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    });
  }

  /** The branches as last fetched at once, then fetched from the remotes. */
  private async read(projectId: string): Promise<void> {
    this.loading.set(this.list() === undefined);
    try {
      await this.branches.load(projectId);
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
      return;
    } finally {
      this.loading.set(false);
    }
    this.active.set(Math.max(0, this.rows().findIndex((row) => row.looked)));
    document.getElementById(`branch-${this.active()}`)?.scrollIntoView({ block: 'nearest' });
    this.fetching.set(true);
    try {
      const list = await this.branches.load(projectId, true);
      this.fetchError.set(list.fetchError ?? '');
      this.fetched.set(list.fetchError === undefined);
    } catch (error) {
      this.fetchError.set((error as Error).message);
    } finally {
      this.fetching.set(false);
    }
  }

  /** Typing starts at the best match, at once: Enter may follow. With nothing typed, at the branch looked at. */
  protected find(text: string): void {
    this.text.set(text);
    this.active.set(text ? 0 : Math.max(0, this.rows().findIndex((row) => row.looked)));
  }

  protected onKey(event: KeyboardEvent): void {
    const count = this.rows().length;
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
    document.getElementById(`branch-${this.active()}`)?.scrollIntoView({ block: 'nearest' });
  }

  protected choose(index: number): void {
    const row = this.rows()[index];
    if (row === undefined) return;
    const app = this.app();
    if (app === null) this.branches.choose(this.projectId(), row.branch);
    else if (row.branch.name !== app.base) app.choose(row.branch.name);
    this.closed.emit();
  }

  protected async switchFolder(viewed: Viewed): Promise<void> {
    this.switching.set(true);
    this.switchError.set('');
    try {
      await this.branches.switchTo(this.projectId(), viewed.ref);
      this.closed.emit();
    } catch (error) {
      this.switchError.set((error as Error).message);
    } finally {
      this.switching.set(false);
    }
  }

  /** Esc stops here: on a page with a chat it would also interrupt Claude. */
  protected close(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closed.emit();
  }
}
