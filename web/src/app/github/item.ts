import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Api, type GitHubDetail, type GitHubItem, type GitHubView } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { Markdown } from '../markdown';
import { initials, labelColor, labelInk } from './model';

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
 * and the text goes through the app's Markdown: no pictures from GitHub.
 */
@Component({
  selector: 'app-github-item',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (item(); as it) {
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
          <dt>Milestone</dt>
          <dd>{{ milestone() ?? 'None' }}</dd>
          @for (placed of boards(); track placed.title) {
            <dt class="ellipsis" [title]="placed.title">{{ placed.title }}</dt>
            <dd>{{ placed.status ?? 'No status' }}</dd>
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
                <span class="label" [style.background]="labelColor(label.color)" [style.color]="labelInk(label.color)">{{ label.name }}</span>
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
    h2 { margin: 0; font-size: var(--fs-lg); line-height: 1.3; overflow-wrap: anywhere; }
    h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 var(--s2); font-size: var(--fs-sm); color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    h3 .count { font-weight: 500; }
    .state { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: var(--fs-xs); font-weight: 600; }
    .state.open { background: var(--added-soft); color: var(--added); }
    .state.draft { background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); }
    .state.merged, .state.done { background: var(--accent-soft); color: var(--accent); }
    .state.shut { background: var(--surface-2); color: var(--muted); }
    .facts { display: grid; grid-template-columns: minmax(80px, max-content) 1fr; gap: 6px var(--s3); margin: 0; font-size: var(--fs-sm); }
    .facts dt { color: var(--muted); }
    .facts dd { margin: 0; min-width: 0; }
    .people, .labels { display: flex; flex-wrap: wrap; gap: 4px 8px; }
    .person { display: inline-flex; align-items: center; gap: 5px; }
    .initials { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--surface-3); color: var(--text); font-size: 9px; font-weight: 650; letter-spacing: 0.02em; flex: none; }
    .label { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: 999px; font-size: var(--fs-xs); font-weight: 550; }
    .mono { font-family: var(--mono); font-size: var(--fs-xs); }
    .add { color: var(--add-text); font-variant-numeric: tabular-nums; }
    .del { color: var(--del-text); font-variant-numeric: tabular-nums; }
    .body { border-top: 1px solid var(--border); padding-top: var(--s3); }
    .none, .faint { color: var(--faint); font-size: var(--fs-sm); margin: 0; }
    .loading { padding: var(--s2) 0; }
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
  /** The item selected on the surface, as the list knows it. */
  readonly item = input.required<GitHubItem | null>();
  /** The project's GitHub, for the names of its milestones and Projects; read again, the item is too. */
  readonly github = input.required<GitHubView | null>();
  /** A linked issue or pull request was chosen: select it on the surface. */
  readonly select = output<number>();

  protected readonly detail = signal<GitHubDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly state = computed(() => {
    const item = this.item();
    return item === null ? { label: '', tone: '' } : standing(item, this.detail()?.stateReason ?? null);
  });
  protected readonly milestone = computed(() => {
    const number = this.item()?.milestone ?? null;
    return number === null ? null : (this.github()?.milestones.find((milestone) => milestone.number === number)?.title ?? `#${number}`);
  });
  protected readonly boards = computed(() =>
    (this.item()?.projects ?? []).map((placed) => ({
      title: this.github()?.projects.find((project) => project.number === placed.project)?.title ?? `Project ${placed.project}`,
      status: placed.status,
    })),
  );
  protected readonly review = computed(() => {
    const decision = this.detail()?.reviewDecision;
    return decision ? (REVIEW[decision] ?? null) : null;
  });
  protected readonly initials = initials;
  protected readonly labelColor = labelColor;
  protected readonly labelInk = labelInk;
  private asked = 0;

  constructor() {
    // Read the item when it is selected, and again when GitHub is read again (its comments may have changed).
    effect(() => {
      const projectId = this.projectId();
      const number = this.item()?.number ?? null;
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

  protected when(iso: string): string {
    return ago(Date.parse(iso));
  }
}
