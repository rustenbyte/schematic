import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type GoingLive, type WorkFile, type WorkMap, type WorkSheet, type WorkStatus } from '../api';
import { ChatActions } from '../chat-actions';
import { isShow, type ToolItem, type WorkItem } from '../chat-model';
import { FileOpener } from '../files/opener';
import { GitHubLinks } from '../github/links';
import { Icon, type IconName } from '../icon';
import { isWriting } from '../keys';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Shows } from '../map/shows';
import { AppUpdates } from '../updates';
import { Workspace } from '../workspace';
import { ShowCard } from './show-card';

/** A summary longer than this many characters is folded until the person opens it whole. */
const FOLD_AT = 900;
/** How many changed sheets the card lists; the schema shows them all. */
const SHEETS_LISTED = 8;
/** How many files that conflict a card names. */
const CONFLICTS_NAMED = 3;
/** How often the pull request's checks are read again while they run. */
const CHECKS_EVERY_MS = 30_000;

/** How far schematic came with an accepted work of its own, in words, with its mark; `waiting` while it is under way. */
export function goingLiveOf(live: GoingLive): { text: string; mark: IconName; waiting: boolean; failed: boolean } {
  switch (live.state) {
    case 'building':
      return { text: 'schematic is building its web app…', mark: 'refresh', waiting: true, failed: false };
    case 'restarting':
      return { text: live.built ? 'schematic built its web app and is restarting to run it…' : 'schematic is restarting to run it…', mark: 'refresh', waiting: true, failed: false };
    case 'live':
      return { text: live.built ? 'schematic runs it now, its web app rebuilt.' : 'schematic runs it now.', mark: 'check-circle', waiting: false, failed: false };
    case 'manual':
      return { text: `schematic does not run it yet: ${live.reason}.`, mark: 'info', waiting: false, failed: false };
    case 'failed':
      return { text: `schematic still runs what it ran before: ${live.error}`, mark: 'alert', waiting: false, failed: true };
  }
}

/** The versions schematic was seen to run, each asked for once: an old card does not ask again. */
const SEEN_LIVE = new Set<string>();

/** How a work stands, in words, with its mark: what the card's head says. */
export function kickerOf(item: Pick<WorkItem, 'state' | 'conflicts'>): string {
  switch (item.state) {
    case 'open':
      return 'Work to accept';
    case 'accepted':
      return 'Accepted';
    case 'returned':
      return item.conflicts === null ? 'Sent back' : 'Sent back for its conflicts';
    case 'superseded':
      return 'Presented again below';
  }
}

/** Where the pull request's checks stand, in words with a mark; null when it has none. */
export function checksOf(status: Pick<WorkStatus, 'checks'>): { label: string; icon: IconName; tone: 'ok' | 'bad' | 'busy' } | null {
  switch (status.checks) {
    case 'passing':
      return { label: 'Checks pass', icon: 'check-circle', tone: 'ok' };
    case 'failing':
      return { label: 'Checks fail', icon: 'x-circle', tone: 'bad' };
    case 'running':
      return { label: 'Checks running', icon: 'refresh', tone: 'busy' };
    case 'none':
      return null;
  }
}

/**
 * Why Accept cannot go through as things stand on GitHub, or '' when it can: the branch moved since it was presented,
 * the pull request was closed, or it conflicts with the branch it goes into.
 */
export function blockedBy(status: WorkStatus | null, into: string): string {
  if (status === null) return '';
  if (status.state === 'closed') return 'The pull request was closed on GitHub: reopen it there, or ask Claude to present the work again.';
  if (status.state === 'merged') return '';
  if (status.moved) return 'The branch moved since it was presented: ask Claude to present it again.';
  if (status.mergeable === 'conflicts') return `It conflicts with ${into}: schematic has Claude merge ${into} in and present it again, as soon as Claude is at rest.`;
  return '';
}

/** Why schematic sent a work back to Claude by itself, in words: the files that conflict, the first few by name. */
export function conflictOf({ into, conflicts }: Pick<WorkItem, 'into' | 'conflicts'>): string {
  const files = conflicts ?? [];
  const more = files.length - CONFLICTS_NAMED;
  const where = files.length === 0 ? '' : ` in ${files.slice(0, CONFLICTS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `It conflicts with ${into}${where}. schematic asked Claude to merge ${into} in, resolve that and present it again.`;
}

/** The lines a work's files add and remove, all told; null where a count is unknown (a binary file). */
export function lineCounts(files: readonly WorkFile[]): { added: number; removed: number } {
  return files.reduce((sum, file) => ({ added: sum.added + (file.added ?? 0), removed: sum.removed + (file.removed ?? 0) }), { added: 0, removed: 0 });
}

/** The sheets of the schema a work changed, the deepest first where they nest: what the card lists. */
export function changedSheets(map: WorkMap | null): WorkSheet[] {
  if (map === null || 'error' in map) return [];
  return map.sheets.filter((sheet) => sheet.status !== 'same');
}

/** What changed on a sheet, in a few words. */
export function sheetChange(sheet: Pick<WorkSheet, 'status' | 'changes'>): string {
  if (sheet.status === 'added') return 'new';
  if (sheet.status === 'removed') return 'gone';
  return sheet.changes === 1 ? '1 change' : `${sheet.changes} changes`;
}

const FILE_MARK: Record<WorkFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

/**
 * Claude's finished work, put to the person (work_ready): its summary, the pull request with its checks, the commits
 * and files, the change on the schema (the branch it goes into, compared with it), and what Claude showed while
 * finishing it. Once decided, only its head, facts and outcome stay. Accept changes merges the pull request, at the commit presented; Send back takes a note, which reaches
 * Claude as the person's message. Work that conflicts with its branch schematic sends back itself, and the card says so.
 * Once accepted, the workflow can be archived from here; where the work is schematic's
 * own, the card says how far schematic came with it, and the app asks for its new version once schematic runs it.
 *
 * Accept has no letter key: the message box has the keys, and a stray letter must never merge. With `keys`, N opens
 * Send back (Enter sends it, Escape cancels).
 */
@Component({
  selector: 'app-work-card',
  imports: [Icon, Markdown, ShowCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    @let w = item();
    <section class="card" [class.settled]="w.state !== 'open'" [attr.aria-label]="kicker() + ': ' + w.title">
      <div class="head">
        <span class="tile" [class.accepted]="w.state === 'accepted'"><app-icon [name]="w.state === 'accepted' ? 'check-circle' : 'pull'" [size]="15" /></span>
        <span class="grow">
          <span class="kicker">{{ kicker() }}</span>
          <span class="title">{{ w.title }}</span>
        </span>
      </div>

      @if (w.state !== 'superseded') {
        <div class="facts">
          <span class="fact branch" [title]="w.branch + ' into ' + w.into">
            <app-icon name="branch" [size]="12" /> <span class="ellipsis">{{ w.branch }}</span> <span class="arrow" aria-label="into">→</span> {{ w.into }}
          </span>
          @if (w.pull.number) {
            <a class="fact" [href]="w.pull.url" target="_blank" rel="noopener noreferrer" (click)="openPull($event)">
              <app-icon name="pull" [size]="12" /> #{{ w.pull.number }}
            </a>
          }
          <span class="fact">{{ commitCount() }}</span>
          <span class="fact">
            {{ fileCount() }}
            <span class="plus">+{{ lines().added }}</span>
            <span class="minus">−{{ lines().removed }}</span>
          </span>
          @if (w.state === 'open') {
            @if (checks(); as c) {
              <span class="fact" [class]="c.tone"><app-icon [name]="c.icon" [size]="12" /> {{ c.label }}</span>
            }
            @if (status()?.draft) {
              <span class="fact">Draft: marked ready on Accept</span>
            }
          }
        </div>
      }

      @if (w.state === 'open') {
        @if (w.summary) {
          <div class="summary" [class.folded]="folded()">
            <app-markdown [text]="w.summary" />
          </div>
          @if (foldable()) {
            <button type="button" class="link more" (click)="whole.set(!whole())" [attr.aria-expanded]="!folded()">
              <app-icon [name]="folded() ? 'chevron-down' : 'chevron-right'" [size]="12" [stroke]="2.2" />
              {{ folded() ? 'Show the whole summary' : 'Fold the summary' }}
            </button>
          }
        }

        <details class="list">
          <summary><app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" /> Commits and files</summary>
          <ol class="commits">
            @for (commit of w.commits; track commit.sha) {
              <li><code>{{ commit.sha.slice(0, 7) }}</code> <span>{{ commit.subject }}</span></li>
            }
            @if (w.more.commits) {
              <li class="faint">and {{ w.more.commits }} more</li>
            }
          </ol>
          <ul class="files">
            @for (file of w.files; track file.path) {
              <li>
                <span class="mark" [class]="file.status" [title]="file.status">{{ fileMark[file.status] }}</span>
                @if (opener && file.status !== 'deleted') {
                  <button type="button" class="path" (click)="openFile(file)" [title]="file.from ? file.from + ' → ' + file.path : file.path">{{ file.path }}</button>
                } @else {
                  <span class="path" [title]="file.path">{{ file.path }}</span>
                }
                @if (file.added === null) {
                  <span class="faint">binary</span>
                } @else {
                  <span class="plus">+{{ file.added }}</span> <span class="minus">−{{ file.removed }}</span>
                }
              </li>
            }
            @if (w.more.files) {
              <li class="faint">and {{ w.more.files }} more files</li>
            }
          </ul>
        </details>

        <div class="block">
          <div class="block-head">On the schema</div>
          @if (w.map === null) {
            <p class="line"><span class="spin" aria-hidden="true"></span> Scanning {{ w.into }} and the branch…</p>
          } @else if (mapError(); as error) {
            <p class="line faint"><app-icon name="info" [size]="13" /> No comparison on the schema: {{ error }}</p>
          } @else {
            @if (sheets().length) {
              <ul class="sheets">
                @for (sheet of sheets().slice(0, sheetsListed); track sheet.id) {
                  <li>
                    <span class="dot" [class]="sheet.status" aria-hidden="true"></span>
                    <span class="ellipsis">{{ sheet.title }}</span>
                    <span class="faint">{{ change(sheet) }}</span>
                  </li>
                }
                @if (sheets().length > sheetsListed) {
                  <li class="faint">and {{ sheets().length - sheetsListed }} more sheets</li>
                }
              </ul>
              <button type="button" class="link" (click)="showOnSchema()">
                <app-icon name="sheet" [size]="13" /> Show the change on the schema
              </button>
            } @else {
              <p class="line faint">None of the changed files are on the schema.</p>
            }
          }
        </div>

        <div class="block">
          <div class="block-head">Shown to you while finishing</div>
          @for (step of w.steps; track step.key) {
            <app-show-card [item]="step" [surface]="surfaceOf(step)" [projectId]="projectId()" />
          } @empty {
            <p class="line faint"><app-icon name="info" [size]="13" /> Nothing was shown in the app, the files or the schema.</p>
          }
        </div>
      }

      @if (w.state === 'open') {
        @if (blocked(); as why) {
          <p class="warn" role="status"><app-icon name="alert" [size]="13" /> {{ why }}</p>
        }
        @if (noting()) {
          <div class="note-row">
            <input
              class="field"
              data-work-note
              placeholder="What should Claude change?"
              aria-label="What should Claude change?"
              [value]="note()"
              (input)="note.set($any($event.target).value)"
            />
            <button type="button" class="btn primary" (click)="sendBack()" [disabled]="sending() || !note().trim()">
              Send back
              @if (keys()) {
                <kbd>↵</kbd>
              }
            </button>
            <button type="button" class="btn ghost" (click)="noting.set(false)">Cancel</button>
          </div>
        } @else {
          <div class="buttons">
            <button type="button" class="btn primary" data-accept (click)="accept()" [disabled]="sending() || blocked() !== ''">
              <app-icon name="check" [size]="14" [stroke]="2.2" />
              {{ sending() ? 'Accepting…' : 'Accept changes' }}
            </button>
            <button type="button" class="btn" (click)="openNote()" [disabled]="sending()">
              Send back
              @if (keys()) {
                <kbd>N</kbd>
              }
            </button>
            <span class="also">Accepting merges pull request #{{ w.pull.number }} into {{ w.into }}.</span>
          </div>
        }
        @if (failure(); as error) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> Not accepted: {{ error }}</p>
        }
      } @else if (w.state === 'accepted') {
        <div class="outcome" role="status">
          <app-icon name="check-circle" [size]="14" />
          <span>
            Merged into {{ w.into }}
            @if (w.merged) {
              as <code>{{ w.merged.slice(0, 7) }}</code>
            }
            (#{{ w.pull.number }}).
            @if (w.checkout; as checkout) {
              @if (checkout.updated) {
                The project folder is at it now.
              } @else {
                The project folder was left as it is: {{ checkout.reason }}.
              }
            }
            @if (!w.deleted) {
              The branch is still on GitHub.
            }
          </span>
        </div>
        @if (going(); as going) {
          <div class="outcome live" [class.failed]="going.failed" role="status">
            @if (going.waiting) {
              <span class="spin" aria-hidden="true"></span>
            } @else {
              <app-icon [name]="going.mark" [size]="14" />
            }
            <span>{{ going.text }}</span>
          </div>
        }
        @if (archivable()) {
          <div class="buttons">
            <button type="button" class="btn" (click)="archive()"><app-icon name="archive" [size]="14" /> Archive workflow</button>
          </div>
        }
      } @else if (w.state === 'returned' && w.conflicts) {
        <div class="outcome conflict" role="status">
          <app-icon name="branch" [size]="14" />
          <span class="said">{{ conflict() }}</span>
        </div>
      } @else if (w.state === 'returned') {
        <div class="outcome back" role="status">
          <app-icon name="x-circle" [size]="14" />
          <span>Sent back:</span>
          <q class="said">{{ w.note }}</q>
        </div>
      }
    </section>
  `,
  styles: `
    .card { border: 1px solid var(--border-strong); border-radius: var(--r-lg); padding: var(--s4); background: var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: var(--shadow-sm); animation: rise var(--t) var(--ease-out); }
    .card.settled { border-color: var(--border); box-shadow: none; }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .tile { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--waiting); }
    .tile.accepted { color: var(--idle); }
    .settled .tile:not(.accepted) { color: var(--muted); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .kicker { font-size: var(--fs-sm); color: var(--muted); }
    .title { color: var(--text-strong); font-weight: 620; overflow-wrap: anywhere; }
    .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s3); margin-top: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .fact { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
    .fact.branch { max-width: 100%; }
    a.fact { color: var(--accent); text-decoration: none; }
    a.fact:hover { text-decoration: underline; text-underline-offset: 2px; }
    .arrow { color: var(--faint); }
    .fact.ok app-icon { color: var(--idle); }
    .fact.bad { color: var(--danger); }
    .fact.busy app-icon { color: var(--busy); }
    .plus { color: var(--add-text); font-variant-numeric: tabular-nums; }
    .minus { color: var(--del-text); font-variant-numeric: tabular-nums; }
    .summary { margin-top: var(--s3); padding-top: var(--s3); border-top: 1px solid var(--border); }
    .summary.folded { max-height: 14rem; overflow: hidden; }
    .link { display: inline-flex; align-items: center; gap: 4px; margin-top: var(--s2); padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--fs-sm); font-weight: 550; cursor: pointer; align-self: flex-start; }
    .link:hover { text-decoration: underline; text-underline-offset: 2px; }
    .list { margin-top: var(--s3); font-size: var(--fs-sm); }
    .list summary { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; color: var(--muted); list-style: none; }
    .list summary::-webkit-details-marker { display: none; }
    .list[open] .chev { transform: rotate(90deg); }
    .commits, .files, .sheets { margin: var(--s2) 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
    .commits li { display: flex; gap: var(--s2); min-width: 0; }
    .commits code { color: var(--faint); flex: none; }
    .files li { display: grid; grid-template-columns: 1.2em minmax(0, 1fr) auto; gap: var(--s2); align-items: baseline; }
    .files li.faint { display: block; }
    .mark { font-family: var(--mono); font-size: var(--fs-xs); color: var(--faint); text-align: center; }
    .mark.added { color: var(--added); }
    .mark.deleted { color: var(--removed); }
    .mark.renamed, .mark.modified { color: var(--changed); }
    .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: var(--fs-xs); text-align: left; }
    button.path { border: 0; background: none; padding: 0; color: var(--text); cursor: pointer; }
    button.path:hover { color: var(--accent); }
    .block { display: flex; flex-direction: column; gap: 6px; margin-top: var(--s3); padding-top: var(--s3); border-top: 1px solid var(--border); }
    .block-head { font-size: var(--fs-sm); color: var(--muted); }
    .line { display: flex; align-items: center; gap: 6px; margin: 0; font-size: var(--fs-sm); }
    .faint { color: var(--faint); }
    .sheets { margin: 0; font-size: var(--fs-sm); }
    .sheets li { display: flex; align-items: center; gap: var(--s2); min-width: 0; }
    .dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--faint); }
    .dot.added { background: var(--added); }
    .dot.changed { background: var(--changed); }
    .dot.removed { background: var(--removed); }
    .spin { width: 11px; height: 11px; border: 1.5px solid var(--border-strong); border-top-color: var(--busy); border-radius: 50%; animation: spin 0.9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .buttons, .note-row { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .also { font-size: var(--fs-sm); color: var(--faint); }
    .note-row .field { flex: 1 1 16rem; min-width: 0; }
    .warn { display: flex; align-items: center; gap: 6px; margin: var(--s3) 0 0; font-size: var(--fs-sm); color: var(--text); }
    .warn app-icon { color: var(--waiting); flex: none; }
    .error { display: flex; align-items: center; gap: 6px; margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--danger); }
    .outcome { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; margin-top: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .outcome app-icon { color: var(--idle); align-self: center; }
    .outcome.back app-icon { color: var(--danger); }
    .outcome.conflict { flex-wrap: nowrap; }
    .outcome.conflict app-icon { color: var(--waiting); flex: none; align-self: flex-start; margin-top: 3px; }
    .outcome.live { margin-top: var(--s1); }
    .outcome.live.failed app-icon { color: var(--danger); }
    .spin { flex: none; align-self: center; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    .said { color: var(--text); overflow-wrap: anywhere; }
  `,
})
export class WorkCard {
  readonly item = input.required<WorkItem>();
  readonly chatId = input.required<string>();
  readonly projectId = input('');
  /** Whether N opens Send back: the newest open request, on a keyboard. */
  readonly keys = input(false);

  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly shows = inject(Shows);
  private readonly links = inject(GitHubLinks);
  private readonly workspace = inject(Workspace);
  private readonly actions = inject(ChatActions);
  private readonly updates = inject(AppUpdates);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Opens a file in the workflow's Files view: none outside a chat. */
  protected readonly opener = inject(FileOpener, { optional: true });

  protected readonly fileMark = FILE_MARK;
  protected readonly sheetsListed = SHEETS_LISTED;
  protected readonly change = sheetChange;
  protected readonly whole = signal(false);
  protected readonly noting = signal(false);
  protected readonly note = signal('');
  /** An answer is on its way: the buttons rest, so one click is one answer. */
  protected readonly sending = signal(false);
  /** Why the last answer did not go through, from the hub. */
  private readonly answerError = signal('');
  /** The pull request as GitHub has it now: read when the card opens, and again while its checks run. */
  protected readonly status = signal<WorkStatus | null>(null);

  protected readonly kicker = computed(() => kickerOf(this.item()));
  protected readonly lines = computed(() => lineCounts(this.item().files));
  protected readonly commitCount = computed(() => {
    const count = this.item().commits.length + this.item().more.commits;
    return count === 1 ? '1 commit' : `${count} commits`;
  });
  protected readonly fileCount = computed(() => {
    const count = this.item().files.length + this.item().more.files;
    return count === 1 ? '1 file' : `${count} files`;
  });
  protected readonly foldable = computed(() => this.item().summary.length > FOLD_AT);
  protected readonly folded = computed(() => this.foldable() && !this.whole());
  protected readonly checks = computed(() => {
    const status = this.status();
    return status === null ? null : checksOf(status);
  });
  protected readonly blocked = computed(() => blockedBy(this.status(), this.item().into));
  protected readonly conflict = computed(() => conflictOf(this.item()));
  protected readonly sheets = computed(() => changedSheets(this.item().map));
  protected readonly mapError = computed(() => {
    const map = this.item().map;
    return map !== null && 'error' in map ? map.error : '';
  });
  protected readonly failure = computed(() => this.answerError() || this.item().error);
  protected readonly going = computed(() => {
    const live = this.item().live;
    return live === null ? null : goingLiveOf(live);
  });
  /** The workflow is there to archive: not archived yet. */
  protected readonly archivable = computed(() => this.workspace.chat(this.chatId()) !== undefined);

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
    // While the work waits for the person, where its pull request stands; again while its checks run.
    effect(() => {
      const open = this.item().state === 'open';
      const chatId = this.chatId();
      const workId = this.item().workId;
      clearTimeout(timer);
      if (!open) return;
      const read = () =>
        this.api.workStatus(chatId, workId).then(
          (status) => {
            this.status.set(status);
            if (status.checks === 'running' && untracked(() => this.item().state) === 'open') timer = setTimeout(read, CHECKS_EVERY_MS);
          },
          () => undefined,
        );
      untracked(() => void read());
    });
    // schematic runs its own work now: the app asks for its new version, which it offers to reload into.
    effect(() => {
      const live = this.item().live;
      if (live?.state !== 'live' || SEEN_LIVE.has(live.head)) return;
      SEEN_LIVE.add(live.head);
      untracked(() => void this.updates.check());
    });
  }

  protected surfaceOf(step: ToolItem) {
    return isShow(step.tool) ?? 'map';
  }

  protected async accept(): Promise<void> {
    if (this.sending() || this.blocked() !== '') return;
    this.sending.set(true);
    this.answerError.set('');
    try {
      this.live.remember(await this.api.acceptWork(this.chatId(), this.item().workId));
    } catch (error) {
      this.answerError.set((error as Error).message || 'the hub did not take it');
      // What GitHub says now may be why: the branch moved, a conflict.
      this.api.workStatus(this.chatId(), this.item().workId).then((status) => this.status.set(status), () => undefined);
    } finally {
      this.sending.set(false);
    }
  }

  protected openNote(): void {
    this.noting.set(true);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('[data-work-note]')?.focus());
  }

  protected async sendBack(): Promise<void> {
    const note = this.note().trim();
    if (this.sending() || note === '') return;
    this.sending.set(true);
    this.answerError.set('');
    try {
      this.live.remember(await this.api.returnWork(this.chatId(), this.item().workId, note));
      this.noting.set(false);
      this.note.set('');
    } catch (error) {
      this.answerError.set((error as Error).message || 'the hub did not take it');
    } finally {
      this.sending.set(false);
    }
  }

  /** The change on the workflow's schema: the branch it goes into, compared with the commit presented. */
  protected showOnSchema(): void {
    const map = this.item().map;
    if (map === null || 'error' in map) return;
    this.shows.askComparison({ chatId: this.chatId(), base: map.base, head: map.head, sheet: map.focus });
    if (this.router.url.split(/[?#]/)[0] !== `/c/${this.chatId()}/schema`) void this.router.navigate(['/c', this.chatId(), 'schema']);
  }

  /** The pull request opens on the project's GitHub view; elsewhere on github.com. */
  protected openPull(event: MouseEvent): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (this.links.open(this.item().pull.url)) event.preventDefault();
  }

  protected openFile(file: WorkFile): void {
    this.opener?.open(file.path);
  }

  protected async archive(): Promise<void> {
    const chat = this.workspace.chat(this.chatId());
    if (chat !== undefined) await this.actions.archive(chat).catch((error: Error) => this.answerError.set(error.message));
  }

  protected onKey(event: KeyboardEvent): void {
    if (!this.keys() || this.item().state !== 'open' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.dataset['workNote'] !== undefined) {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.sendBack();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.noting.set(false);
      }
      return;
    }
    if (isWriting(target) || this.noting()) return;
    if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      this.openNote();
    }
  }
}
