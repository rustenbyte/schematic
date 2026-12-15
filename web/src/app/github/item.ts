import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Api, type GitHubDetail, type GitHubEdit, type GitHubItem, type GitHubView } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { Markdown } from '../markdown';
import { GitHubLabelChip } from './label';
import { initials } from './model';

/** How an item stands, in a word, and the tone it is shown in. */
export function standing(item: Pick<GitHubItem, 'kind' | 'state' | 'draft'>, reason: string | null = null): { label: string; tone: string } {
  if (item.state === 'merged') return { label: 'Merged', tone: 'merged' };
  if (item.state === 'closed') return item.kind === 'issue' && reason !== 'NOT_PLANNED' ? { label: 'Closed', tone: 'done' } : { label: reason === 'NOT_PLANNED' ? 'Not planned' : 'Closed', tone: 'shut' };
  return item.draft ? { label: 'Draft', tone: 'draft' } : { label: 'Open', tone: 'open' };
}

const REVIEW: Readonly<Record<string, string>> = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' };

/**
 * The Item tab of the GitHub surface's dock: the selected issue or pull request in full, read when it is selected (and
 * again when GitHub is): where it stands, its description, what it links to and its comments. People are their initials,
 * and the text goes through the app's Markdown: no pictures from GitHub. One that is not among the items read (a link
 * to an old one) shows as its own read has it, to read: the hub changes only what it read.
 */
@Component({
  selector: 'app-github-item',
  imports: [Icon, Markdown, GitHubLabelChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown(); as it) {
      <article>
        <div class="top">
          <span [class]="'state ' + state().tone"><app-icon [name]="it.kind === 'pr' ? 'pull' : 'issue'" [size]="13" />{{ state().label }}</span>
          <span class="num">#{{ it.number }}</span>
          @if (it.author) {
            <span class="who" [title]="it.author">by {{ it.author }}</span>
          }
          <a class="icon-btn" [href]="it.url" target="_blank" rel="noopener noreferrer" title="Open on GitHub" aria-label="Open on GitHub"><app-icon name="open" [size]="15" /></a>
        </div>
        <h2>{{ it.title }}</h2>
        <dl class="facts">
          @if (listed()) {
            <dt><label [for]="'milestone-' + it.number">Milestone</label></dt>
            <dd>
              <select class="pick" [id]="'milestone-' + it.number" (change)="setMilestone(it.number, $any($event.target).value)">
                <option value="" [selected]="it.milestone === null">None</option>
                @for (one of milestones(); track one.number) {
                  <option [value]="one.number" [selected]="one.number === it.milestone">{{ one.title }}{{ one.state === 'closed' ? ' (closed)' : '' }}</option>
                }
              </select>
            </dd>
          } @else {
            <dt>Milestone</dt>
            <dd class="ellipsis">{{ milestoneTitle(it.milestone) }}</dd>
          }
          @for (placed of boards(); track placed.project) {
            <dt class="ellipsis" [title]="'Its Status on the board “' + placed.title + '”'"><label [for]="'status-' + placed.project">{{ boards().length > 1 ? placed.title : 'Status' }}</label></dt>
            <dd>
              @if (placed.statuses.length) {
                <select class="pick" [id]="'status-' + placed.project" (change)="setStatus(it.number, placed.project, $any($event.target).value)">
                  <option value="" [selected]="placed.status === null">No status</option>
                  @for (status of placed.statuses; track status) {
                    <option [value]="status" [selected]="status === placed.status">{{ status }}</option>
                  }
                </select>
              } @else {
                {{ placed.status ?? 'No status' }}
              }
            </dd>
          }
          @if (it.assignees.length) {
            <dt>Assignees</dt>
            <dd class="people">
              @for (login of it.assignees; track login) {
                <span class="person" [title]="login"><span class="initials" aria-hidden="true">{{ initials(login) }}</span>{{ login }}</span>
              }
            </dd>
          }
          @if (it.labels.length) {
            <dt>Labels</dt>
            <dd class="labels">
              @for (label of it.labels; track label.name) {
                <app-gh-label [label]="label" />
              }
            </dd>
          }
          @if (detail(); as d) {
            @if (d.head) {
              <dt>Branch</dt>
              <dd class="mono ellipsis" [title]="d.head + ' into ' + d.base">{{ d.head }} → {{ d.base }}</dd>
              <dt>Changes</dt>
              <dd>
                <span class="add">+{{ d.additions }}</span> <span class="del">−{{ d.deletions }}</span> in {{ d.changedFiles }}
                {{ d.changedFiles === 1 ? 'file' : 'files' }}
              </dd>
              @if (review(); as r) {
                <dt>Review</dt>
                <dd>{{ r }}</dd>
              }
            }
          }
        </dl>
        @if (!listed()) {
          <p class="faint">Not among the items read here, the open and the recently closed: change it on GitHub.</p>
        } @else if (it.state !== 'merged') {
          <div class="acts">
            <button type="button" class="btn small" (click)="change.emit({ number: it.number, change: { state: it.state === 'open' ? 'closed' : 'open' } })">
              <app-icon [name]="it.state === 'open' ? 'check-circle' : 'refresh'" [size]="14" />
              {{ it.state === 'open' ? (it.kind === 'pr' ? 'Close the pull request' : 'Close the issue') : 'Reopen' }}
            </button>
          </div>
        }
        @if (error(); as e) {
          <p class="error"><app-icon name="alert" [size]="15" />{{ e }}</p>
        } @else if (detail(); as d) {
          <section class="body">
            @if (d.body.trim()) {
              <app-markdown [text]="d.body" />
            } @else {
              <p class="none">No description.</p>
            }
          </section>
          @if (d.linked.length) {
            <section>
              <h3>{{ it.kind === 'pr' ? 'Closes' : 'Pull requests that close it' }}</h3>
              <ul class="linked">
                @for (one of d.linked; track one.number) {
                  <li>
                    <button type="button" class="link-row" (click)="select.emit(one.number)" [title]="'Select #' + one.number">
                      <span class="num">#{{ one.number }}</span>
                      <span class="ellipsis">{{ one.title }}</span>
                      <span class="faint">{{ one.state.toLowerCase() }}</span>
                    </button>
                  </li>
                }
              </ul>
            </section>
          }
          <section>
            <h3>Comments <span class="count">{{ d.commentCount }}</span></h3>
            @if (d.commentCount > d.comments.length) {
              <p class="faint">The last {{ d.comments.length }}; <a [href]="it.url" target="_blank" rel="noopener noreferrer">all on GitHub</a>.</p>
            }
            @for (comment of d.comments; track comment.url) {
              <div class="comment">
                <div class="comment-head">
                  <span class="initials" aria-hidden="true">{{ initials(comment.author ?? '?') }}</span>
                  <b>{{ comment.author ?? 'someone' }}</b>
                  <a class="faint" [href]="comment.url" target="_blank" rel="noopener noreferrer">{{ when(comment.createdAt) }}</a>
                </div>
                <app-markdown [text]="comment.body" />
              </div>
            } @empty {
              <p class="none">None yet.</p>
            }
          </section>
        } @else {
          <p class="faint loading">Reading #{{ it.number }}…</p>
        }
      </article>
    } @else if (number(); as number) {
      @if (error(); as e) {
        <div class="empty-state">
          <span class="glyph"><app-icon name="alert" [size]="20" /></span>
          <h2>#{{ number }} could not be read</h2>
          <p>{{ e }}</p>
        </div>
      } @else {
        <p class="faint loading reading">Reading #{{ number }}…</p>
      }
    } @else {
      <div class="empty-state">
        <span class="glyph"><app-icon name="issue" [size]="20" /></span>
        <h2>No item selected</h2>
        <p>Select an issue or pull request on the surface: it shows here in full, with its comments.</p>
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    article { display: flex; flex-direction: column; gap: var(--s3); padding: var(--s3) var(--s4) var(--s6); }
    .top { display: flex; align-items: center; gap: var(--s2); min-width: 0; }
    .top .who { color: var(--muted); font-size: var(--fs-sm); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .top .icon-btn { margin-left: auto; }
    .num { color: var(--muted); font-variant-numeric: tabular-nums; font-size: var(--fs-sm); }
    h2 { margin: 0; color: var(--text-strong); font-size: var(--fs-lg); font-weight: 650; line-height: 1.3; letter-spacing: -0.005em; overflow-wrap: anywhere; text-wrap: balance; }
    h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 var(--s2); font-size: var(--fs-sm); color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    h3 .count { font-weight: 500; }
    .state { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: var(--fs-xs); font-weight: 600; }
    .state.open { background: var(--added-soft); color: var(--add-text); }
    .state.draft { background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); }
    .state.merged, .state.done { background: var(--accent-soft); color: var(--accent-strong); }
    .state.shut { background: var(--surface-2); color: var(--muted); }
    .facts { display: grid; grid-template-columns: 88px minmax(0, 1fr); align-items: center; gap: 8px var(--s3); margin: 0; font-size: var(--fs-sm); }
    .facts .pick { min-width: 160px; }
    .facts dt { color: var(--muted); }
    .facts dd { margin: 0; min-width: 0; }
    .facts dt { align-self: center; }
    .facts label { cursor: default; }
    .pick { height: 28px; max-width: 100%; padding: 0 26px 0 var(--s2); border: 1px solid var(--border); border-radius: var(--r); background: var(--surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E") no-repeat right 8px center / 12px; color: var(--text); font-size: var(--fs-sm); appearance: none; }
    .pick:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .acts { display: flex; gap: var(--s2); }
    .people { display: flex; flex-wrap: wrap; gap: 4px 8px; }
    .labels { display: flex; flex-wrap: wrap; gap: 4px; }
    .person { display: inline-flex; align-items: center; gap: 5px; }
    .initials { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--surface-3); color: var(--text); font-size: 9px; font-weight: 650; letter-spacing: 0.02em; flex: none; }
    .mono { font-family: var(--mono); font-size: var(--fs-xs); }
    .add { color: var(--add-text); font-variant-numeric: tabular-nums; }
    .del { color: var(--del-text); font-variant-numeric: tabular-nums; }
    .body { border-top: 1px solid var(--border); padding-top: var(--s3); }
    .none, .faint { color: var(--faint); font-size: var(--fs-sm); margin: 0; }
    .loading { padding: var(--s2) 0; }
    .reading { padding: var(--s3) var(--s4); }
    .linked { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
    .link-row { display: flex; align-items: center; gap: var(--s2); width: 100%; padding: 6px var(--s2); border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text); text-align: left; font-size: var(--fs-sm); }
    .link-row:hover { background: var(--surface-2); }
    .link-row .ellipsis { flex: 1; min-width: 0; }
    .comment { padding: var(--s2) 0 var(--s3); border-top: 1px solid var(--border); }
    .comment-head { display: flex; align-items: center; gap: var(--s2); margin-bottom: var(--s1); font-size: var(--fs-sm); }
    .comment-head a { text-decoration: none; }
  `,
})
export class GitHubItemView {
  private readonly api = inject(Api);
  readonly projectId = input.required<string>();
  /** The number of the item selected on the surface. */
  readonly number = input.required<number | null>();
  /** The item selected, as the list knows it: null when it is not among those read. */
  readonly item = input.required<GitHubItem | null>();
  /** The project's GitHub, for the names of its milestones and Projects; read again, the item is too. */
  readonly github = input.required<GitHubView | null>();
  /** A linked issue or pull request was chosen: select it on the surface. */
  readonly select = output<number>();
  /** The person changed the item: its milestone, a Status, open or closed. */
  readonly change = output<{ number: number; change: GitHubEdit }>();

  protected readonly detail = signal<GitHubDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  /** Whether the item is among those read, and so changed from here. */
  protected readonly listed = computed(() => this.item() !== null);
  /** The item as the list knows it; else as its own read has it. */
  protected readonly shown = computed(() => {
    const detail = this.detail();
    return this.item() ?? (detail !== null && detail.number === this.number() ? detail.item : null);
  });
  protected readonly state = computed(() => {
    const item = this.shown();
    return item === null ? { label: '', tone: '' } : standing(item, this.detail()?.stateReason ?? null);
  });
  protected readonly boards = computed(() =>
    (this.shown()?.projects ?? []).map((placed) => {
      const project = this.github()?.projects.find((found) => found.number === placed.project);
      return {
        project: placed.project,
        title: project?.title ?? `Project ${placed.project}`,
        status: placed.status,
        // A closed Project, or one without a Status field, is not changed from here; nor is an item not read.
        statuses: this.listed() && project !== undefined && !project.closed && project.statusField !== null ? project.statuses.map((status) => status.name) : [],
      };
    }),
  );
  /** The milestones to choose from: the open ones, and the item's own though it be closed. */
  protected readonly milestones = computed(() => {
    const current = this.item()?.milestone ?? null;
    return (this.github()?.milestones ?? []).filter((milestone) => milestone.state === 'open' || milestone.number === current);
  });
  protected readonly review = computed(() => {
    const decision = this.detail()?.reviewDecision;
    return decision ? (REVIEW[decision] ?? null) : null;
  });
  protected readonly initials = initials;
  private asked = 0;

  constructor() {
    // Read the item when it is selected, and again when GitHub is read again (its comments may have changed).
    effect(() => {
      const projectId = this.projectId();
      const number = this.number();
      this.github()?.fetchedAt;
      untracked(() => void this.read(projectId, number));
    });
  }

  private async read(projectId: string, number: number | null): Promise<void> {
    const asked = ++this.asked;
    if (this.detail()?.number !== number) {
      this.detail.set(null);
      this.error.set(null);
    }
    if (number === null) return;
    try {
      const detail = await this.api.githubItem(projectId, number);
      if (asked !== this.asked) return;
      this.detail.set(detail);
      this.error.set(null);
    } catch (error) {
      if (asked !== this.asked) return;
      this.error.set(error instanceof Error ? error.message : String(error));
    }
  }

  protected milestoneTitle(number: number | null): string {
    if (number === null) return 'None';
    return this.github()?.milestones.find((milestone) => milestone.number === number)?.title ?? `Milestone ${number}`;
  }

  protected setMilestone(number: number, value: string): void {
    this.change.emit({ number, change: { milestone: value === '' ? null : Number(value) } });
  }

  protected setStatus(number: number, project: number, value: string): void {
    this.change.emit({ number, change: { project, status: value === '' ? null : value } });
  }

  protected when(iso: string): string {
    return ago(Date.parse(iso));
  }
}
