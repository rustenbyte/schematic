import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type Chain, type ChainAction, type ChainStep, type Chat } from '../api';
import { GitHubLinks } from '../github/links';
import { Icon, type IconName } from '../icon';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { Workspace } from '../workspace';

/** A step of a draft as the card edits it: its `key` keeps its fields in place as it moves. */
export type DraftStep = { key: number; title: string; brief: string; issue: number | null };
export type ChainDraft = { title: string; goal: string; steps: DraftStep[] };

/** How a chain stands, in words: what the card's head says. */
export function chainKicker(chain: Pick<Chain, 'state'>): string {
  switch (chain.state) {
    case 'draft':
      return 'Chain to start';
    case 'running':
      return 'Chain running';
    case 'paused':
      return 'Chain paused';
    case 'done':
      return 'Chain done';
    case 'stopped':
      return 'Chain stopped';
    case 'superseded':
      return 'Drafted again below';
  }
}

/** A chain's state in a word, as a list of them says it. */
export const CHAIN_STATE: Record<Chain['state'], string> = {
  draft: 'Draft',
  running: 'Running',
  paused: 'Paused',
  done: 'Done',
  stopped: 'Stopped',
  superseded: 'Drafted again',
};

/**
 * Where a step stands, in words with one small mark: an icon, or a dot (`icon` null) in its tone. A step whose workflow
 * asks the person needs them; the step a paused chain stopped at says so.
 */
export function stepStatus(
  step: Pick<ChainStep, 'state'>,
  chat: Pick<Chat, 'status' | 'asks'> | undefined,
  chainState: Chain['state'],
): { label: string; icon: IconName | null; tone: 'ok' | 'busy' | 'wait' | 'faint' } {
  switch (step.state) {
    case 'waiting':
      return { label: 'Waiting', icon: null, tone: 'faint' };
    case 'accepted':
      return { label: 'Accepted', icon: 'check-circle', tone: 'ok' };
    case 'dropped':
      return { label: 'Dropped', icon: 'x', tone: 'faint' };
    case 'working':
    case 'checking': {
      if (chat !== undefined && (chat.status === 'waiting' || chat.asks.length > 0)) return { label: 'Needs you', icon: 'alert', tone: 'wait' };
      if (chainState === 'paused') return { label: 'Paused here', icon: 'pause', tone: 'wait' };
      if (chainState !== 'running') return { label: 'Left as it was', icon: null, tone: 'faint' };
      return step.state === 'checking' ? { label: 'Checks running', icon: 'refresh', tone: 'busy' } : { label: 'Working', icon: null, tone: 'busy' };
    }
  }
}

/** How far a chain came: its steps accepted, of all. */
export function progressOf(chain: Pick<Chain, 'steps'>): string {
  const accepted = chain.steps.filter((step) => step.state === 'accepted').length;
  return `${accepted} of ${chain.steps.length} accepted`;
}

/** The steps with the one at `from` put at `to`; as they were where either is out of range. */
export function moveStep<T>(steps: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= steps.length || to < 0 || to >= steps.length || from === to) return [...steps];
  const moved = [...steps];
  const [step] = moved.splice(from, 1);
  moved.splice(to, 0, step);
  return moved;
}

let keys = 0;

/** A chain as the card edits it: its own copy, each step with a key of its own. */
export function draftOf(chain: Pick<Chain, 'title' | 'goal' | 'steps'>): ChainDraft {
  return { title: chain.title, goal: chain.goal, steps: chain.steps.map((step) => ({ key: ++keys, title: step.title, brief: step.brief, issue: step.issue })) };
}

/** Whether the card's copy says what the chain does: then it stays, with its keys, and no field is made again. */
export function sameDraft(draft: ChainDraft, chain: Pick<Chain, 'title' | 'goal' | 'steps'>): boolean {
  return (
    draft.title === chain.title &&
    draft.goal === chain.goal &&
    draft.steps.length === chain.steps.length &&
    draft.steps.every((step, at) => step.title === chain.steps[at]?.title && step.brief === chain.steps[at]?.brief && step.issue === chain.steps[at]?.issue)
  );
}

/** What a brief begins with, on one line: what a folded step shows of it. */
export function briefLine(brief: string): string {
  const line = brief.split('\n').map((text) => text.replace(/^[#>*\-\s]+/, '').trim()).find((text) => text !== '') ?? '';
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/**
 * A chain Claude drafted in this workflow (chain_plan): steps that run one after another, each in a workflow of its own,
 * unattended, each one's work merged into the chain's branch once its checks pass.
 *
 * A draft is the person's to change: its title, goal and steps (a title and a brief each), moved with the arrows or
 * Alt+↑/↓, or taken out. Start chain starts the first step; it has no letter key, as Accept has none. Once started the
 * card follows the chain: each step's state in words with one small mark and a link to its workflow, Pause, Resume and
 * Stop (which asks first: the steps not started are dropped).
 */
@Component({
  selector: 'app-chain-card',
  imports: [Icon, Markdown, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKey($event)' },
  template: `
    @if (chain(); as c) {
      <section class="card" [class.settled]="settled()" [attr.aria-label]="kicker() + ': ' + c.title">
        <div class="head">
          <span class="tile" [class.done]="c.state === 'done'"><app-icon [name]="c.state === 'done' ? 'check-circle' : 'chain'" [size]="15" /></span>
          <span class="grow">
            <span class="kicker">{{ kicker() }}</span>
            @if (draft(); as d) {
              <input class="input title-field" data-chain-title aria-label="The chain's title" [value]="d.title" (input)="setTitle($any($event.target).value)" (change)="save()" />
            } @else {
              <span class="title">{{ c.title }}</span>
            }
          </span>
        </div>

        @if (c.state !== 'superseded') {
          <div class="facts">
            <span class="fact"><app-icon name="branch" [size]="12" /> into {{ c.base }}</span>
            @if (c.state === 'draft') {
              <span class="fact">{{ stepCount() }}</span>
            } @else {
              <span class="fact">{{ progress() }}</span>
            }
            @if (wakesAt(); as at) {
              <span class="fact"><app-icon name="gauge" [size]="12" /> Goes on at {{ at }}, when the usage limit resets</span>
            }
          </div>
        }

        @if (draft(); as d) {
          <label class="block">
            <span class="block-head">Goal, which every step reads</span>
            <textarea class="input goal" data-chain-goal rows="3" [value]="d.goal" (input)="setGoal($any($event.target).value)" (change)="save()"></textarea>
          </label>
          <div class="block">
            <div class="block-head">Steps, in the order they run</div>
            <ol class="edit-steps">
              @for (step of d.steps; track step.key; let i = $index, first = $first, last = $last) {
                <li class="edit-step" [attr.data-step]="i">
                  <div class="edit-row">
                    <span class="n">{{ i + 1 }}</span>
                    <input class="input" data-field="title" [attr.aria-label]="'Step ' + (i + 1) + ' title'" [value]="step.title" (input)="setStep(i, 'title', $any($event.target).value)" (change)="save()" />
                    @if (step.issue !== null) {
                      <span class="faint issue">#{{ step.issue }}</span>
                    }
                    <button type="button" class="icon-btn" (click)="move(i, i - 1)" [disabled]="first || acting()" [attr.aria-label]="'Move step ' + (i + 1) + ' up'" title="Move up (Alt+↑)">
                      <app-icon name="chevron-down" class="up" [size]="14" />
                    </button>
                    <button type="button" class="icon-btn" (click)="move(i, i + 1)" [disabled]="last || acting()" [attr.aria-label]="'Move step ' + (i + 1) + ' down'" title="Move down (Alt+↓)">
                      <app-icon name="chevron-down" [size]="14" />
                    </button>
                    <button type="button" class="icon-btn" (click)="remove(i)" [disabled]="d.steps.length === 1 || acting()" [attr.aria-label]="'Take step ' + (i + 1) + ' out'" title="Take it out">
                      <app-icon name="x" [size]="14" />
                    </button>
                  </div>
                  <details class="brief" [open]="opened().has(step.key)" (toggle)="toggled(step.key, $any($event.target).open)">
                    <summary>
                      <app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" />
                      <span class="ellipsis">{{ opened().has(step.key) ? 'Brief' : briefLine(step.brief) || 'Brief' }}</span>
                    </summary>
                    <textarea class="input" data-field="brief" rows="8" [attr.aria-label]="'Step ' + (i + 1) + ' brief'" [value]="step.brief" (input)="setStep(i, 'brief', $any($event.target).value)" (change)="save()"></textarea>
                  </details>
                </li>
              }
            </ol>
          </div>
          <div class="buttons">
            <button type="button" class="btn primary" data-start (click)="act('start')" [disabled]="acting() || !startable()">
              <app-icon name="play" [size]="12" />
              {{ acting() === 'start' ? 'Starting…' : 'Start chain' }}
            </button>
            <button type="button" class="btn ghost" (click)="act('stop')" [disabled]="acting() !== null">Discard</button>
          </div>
          <p class="also">
            Each step runs in a workflow of its own on {{ c.base }}, with nobody attending: a question takes the option Claude recommends, a plan is approved,
            and its work is merged once its checks pass. Anything else it asks waits for you, and the chain tells you.
          </p>
        } @else if (c.state !== 'superseded') {
          @if (c.reason && (c.state === 'paused' || c.state === 'stopped')) {
            <p class="warn" role="status"><app-icon name="alert" [size]="13" /> {{ c.reason }}</p>
          }
          <ol class="steps">
            @for (step of c.steps; track $index; let i = $index) {
              @let s = status(step);
              <li class="step" [class.now]="i === current()">
                <span class="mark" [class]="s.tone" aria-hidden="true">
                  @if (s.icon) {
                    <app-icon [name]="s.icon" [size]="13" />
                  } @else {
                    <span class="dot"></span>
                  }
                </span>
                <span class="n">{{ i + 1 }}</span>
                @if (step.chatId) {
                  <a class="step-title ellipsis" [routerLink]="['/c', step.chatId]" [title]="'Open the workflow of step ' + (i + 1)">{{ step.title }}</a>
                } @else {
                  <span class="step-title ellipsis">{{ step.title }}</span>
                }
                <span class="state">{{ s.label }}</span>
                @if (step.pull; as pull) {
                  <a class="pull" [href]="pull.url" target="_blank" rel="noopener noreferrer" (click)="openPull($event, pull.url)">#{{ pull.number }}</a>
                }
              </li>
            }
          </ol>
          <details class="list">
            <summary><app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" /> The goal</summary>
            <div class="goal-text"><app-markdown [text]="c.goal" /></div>
          </details>
          @if (stopping()) {
            <div class="buttons">
              <span class="ask">Stop the chain? The steps not started are dropped; the workflow at work stays, as any other.</span>
              <button type="button" class="btn primary" data-stop (click)="act('stop')" [disabled]="acting() !== null">Stop chain</button>
              <button type="button" class="btn ghost" (click)="stopping.set(false)">Cancel</button>
            </div>
          } @else if (c.state === 'running' || c.state === 'paused') {
            <div class="buttons">
              @if (c.state === 'running') {
                <button type="button" class="btn" (click)="act('pause')" [disabled]="acting() !== null"><app-icon name="pause" [size]="13" /> Pause</button>
              } @else {
                <button type="button" class="btn primary" (click)="act('resume')" [disabled]="acting() !== null"><app-icon name="play" [size]="12" /> Resume</button>
              }
              <button type="button" class="btn ghost" (click)="stopping.set(true)" [disabled]="acting() !== null"><app-icon name="stop" [size]="12" /> Stop</button>
              <span class="also">{{ c.state === 'running' ? 'Pausing leaves each workflow to you: nothing is answered, accepted or started for it.' : 'Resuming goes on with the step it stopped at.' }}</span>
            </div>
          } @else if (c.state === 'done') {
            <div class="outcome" role="status"><app-icon name="check-circle" [size]="14" /> All {{ c.steps.length }} steps are in {{ c.base }}.</div>
          }
        }
        @if (error()) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> {{ error() }}</p>
        }
      </section>
    } @else if (error()) {
      <p class="error" role="alert"><app-icon name="alert" [size]="13" /> No chain to show: {{ error() }}</p>
    } @else {
      <p class="line faint"><span class="spin" aria-hidden="true"></span> Reading the chain…</p>
    }
  `,
  styles: `
    .card { border: 1px solid var(--border-strong); border-radius: var(--r-lg); padding: var(--s4); background: var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: var(--shadow-sm); animation: rise var(--t) var(--ease-out); }
    .card.settled { border-color: var(--border); box-shadow: none; }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .tile { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--accent); }
    .tile.done { color: var(--idle); }
    .settled .tile:not(.done) { color: var(--muted); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .kicker { font-size: var(--fs-sm); color: var(--muted); }
    .title { color: var(--text-strong); font-weight: 620; overflow-wrap: anywhere; }
    .title-field { height: 32px; margin-top: 2px; font-weight: 620; color: var(--text-strong); }
    .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s3); margin-top: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .fact { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
    .block { display: flex; flex-direction: column; gap: 6px; margin-top: var(--s3); padding-top: var(--s3); border-top: 1px solid var(--border); }
    .block-head { font-size: var(--fs-sm); color: var(--muted); }
    textarea.input { width: 100%; height: auto; padding: var(--s2) var(--s3); resize: vertical; font-size: var(--fs-sm); line-height: 1.5; }
    .edit-steps, .steps { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
    .edit-steps { gap: var(--s2); }
    .edit-step { display: flex; flex-direction: column; gap: 4px; }
    .edit-row { display: flex; align-items: center; gap: var(--s2); }
    .edit-row .input { flex: 1; min-width: 0; height: 32px; font-size: var(--fs-ui); }
    .n { flex: none; min-width: 1.4em; color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; text-align: right; }
    .issue { flex: none; font-size: var(--fs-sm); }
    .icon-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border: 0; border-radius: var(--r); background: none; color: var(--muted); cursor: pointer; }
    .icon-btn:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
    .icon-btn:disabled { opacity: 0.4; cursor: default; }
    .icon-btn:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .up { transform: rotate(180deg); }
    .brief { margin-left: calc(1.4em + var(--s2)); font-size: var(--fs-sm); }
    .brief summary, .list summary { display: flex; align-items: center; gap: 4px; min-width: 0; cursor: pointer; color: var(--muted); list-style: none; }
    .brief summary::-webkit-details-marker, .list summary::-webkit-details-marker { display: none; }
    .brief[open] .chev, .list[open] .chev { transform: rotate(90deg); }
    .brief textarea { margin-top: 4px; }
    .steps { margin-top: var(--s3); gap: 2px; font-size: var(--fs-sm); }
    .step { display: flex; align-items: center; gap: var(--s2); min-width: 0; padding: 3px var(--s2); border-radius: var(--r); }
    .step.now { background: var(--surface-2); }
    .mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 14px; }
    .mark.ok { color: var(--idle); }
    .mark.busy { color: var(--busy); }
    .mark.wait { color: var(--waiting); }
    .mark.faint { color: var(--faint); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
    .step-title { flex: 1; min-width: 0; color: var(--text); text-decoration: none; }
    a.step-title:hover { color: var(--accent); }
    .state { flex: none; color: var(--muted); }
    .pull { flex: none; color: var(--accent); text-decoration: none; font-variant-numeric: tabular-nums; }
    .pull:hover { text-decoration: underline; text-underline-offset: 2px; }
    .list { margin-top: var(--s3); font-size: var(--fs-sm); }
    .goal-text { margin-top: var(--s2); }
    .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .also { margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--faint); }
    .buttons .also { margin: 0; }
    .ask { flex-basis: 100%; font-size: var(--fs-sm); color: var(--text); }
    .warn { display: flex; align-items: center; gap: 6px; margin: var(--s3) 0 0; font-size: var(--fs-sm); color: var(--text); }
    .warn app-icon { color: var(--waiting); flex: none; }
    .error { display: flex; align-items: center; gap: 6px; margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--danger); }
    .outcome { display: flex; align-items: center; gap: 6px; margin-top: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .outcome app-icon { color: var(--idle); }
    .line { display: flex; align-items: center; gap: 6px; margin: 0; font-size: var(--fs-sm); }
    .faint { color: var(--faint); }
    .spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class ChainCard {
  readonly chainId = input.required<string>();

  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  private readonly links = inject(GitHubLinks);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly briefLine = briefLine;
  /** The chain as the hub has it: read when the card opens, then as the stream tells. */
  protected readonly chain = computed(() => this.live.chains().get(this.chainId()) ?? null);
  /** The person's copy of a draft, while it is one: what the fields show. */
  private readonly copy = signal<ChainDraft | null>(null);
  protected readonly draft = computed(() => (this.chain()?.state === 'draft' ? this.copy() : null));
  /** The steps whose brief is open, by their key. */
  protected readonly opened = signal<ReadonlySet<number>>(new Set());
  /** What the card asked the hub, while it is on its way. */
  protected readonly acting = signal<ChainAction | 'save' | null>(null);
  protected readonly stopping = signal(false);
  protected readonly error = signal('');
  /** The copy has changes the hub has not had yet. */
  private dirty = false;

  protected readonly kicker = computed(() => {
    const chain = this.chain();
    return chain === null ? '' : chainKicker(chain);
  });
  protected readonly settled = computed(() => {
    const state = this.chain()?.state;
    return state === 'done' || state === 'stopped' || state === 'superseded';
  });
  protected readonly stepCount = computed(() => {
    const count = this.draft()?.steps.length ?? this.chain()?.steps.length ?? 0;
    return count === 1 ? '1 step' : `${count} steps`;
  });
  protected readonly progress = computed(() => {
    const chain = this.chain();
    return chain === null ? '' : progressOf(chain);
  });
  /** The step the chain is at: the first not accepted. */
  protected readonly current = computed(() => {
    const chain = this.chain();
    if (chain === null || (chain.state !== 'running' && chain.state !== 'paused')) return -1;
    return chain.steps.findIndex((step) => step.state !== 'accepted' && step.state !== 'dropped');
  });
  protected readonly wakesAt = computed(() => {
    const at = this.chain()?.wakeAt ?? null;
    if (at === null || this.chain()?.state !== 'running') return null;
    const when = new Date(at);
    return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  });
  /** Every step has a title and a brief, and the chain a title and a goal. */
  protected readonly startable = computed(() => {
    const draft = this.draft();
    return draft !== null && draft.title.trim() !== '' && draft.goal.trim() !== '' && draft.steps.every((step) => step.title.trim() !== '' && step.brief.trim() !== '');
  });

  constructor() {
    effect(() => {
      const id = this.chainId();
      untracked(() =>
        this.api.chain(id).then(
          (chain) => this.live.rememberChain(chain),
          (error: Error) => this.error.set(error.message),
        ),
      );
    });
    // The copy follows the chain as the hub has it, unless the person changed it since.
    effect(() => {
      const chain = this.chain();
      if (chain === null || chain.state !== 'draft' || this.dirty) return;
      const copy = untracked(() => this.copy());
      if (copy === null || !sameDraft(copy, chain)) untracked(() => this.copy.set(draftOf(chain)));
    });
  }

  protected status(step: ChainStep) {
    const chain = this.chain();
    return stepStatus(step, step.chatId === null ? undefined : this.workspace.chat(step.chatId), chain?.state ?? 'running');
  }

  private change(edit: (draft: ChainDraft) => ChainDraft): void {
    const draft = this.copy();
    if (draft === null) return;
    this.dirty = true;
    this.copy.set(edit(draft));
  }

  protected setTitle(title: string): void {
    this.change((draft) => ({ ...draft, title }));
  }

  protected setGoal(goal: string): void {
    this.change((draft) => ({ ...draft, goal }));
  }

  protected setStep(index: number, field: 'title' | 'brief', value: string): void {
    this.change((draft) => ({ ...draft, steps: draft.steps.map((step, at) => (at === index ? { ...step, [field]: value } : step)) }));
  }

  protected toggled(key: number, open: boolean): void {
    this.opened.update((opened) => {
      const next = new Set(opened);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  protected move(from: number, to: number): void {
    const steps = this.copy()?.steps ?? [];
    if (to < 0 || to >= steps.length) return;
    this.change((draft) => ({ ...draft, steps: moveStep(draft.steps, from, to) }));
    void this.save();
  }

  protected remove(index: number): void {
    if ((this.copy()?.steps.length ?? 0) <= 1) return;
    this.change((draft) => ({ ...draft, steps: draft.steps.filter((_, at) => at !== index) }));
    void this.save();
  }

  /** Sends the person's changes to the hub, where there are any. */
  protected async save(): Promise<boolean> {
    const draft = this.copy();
    if (!this.dirty || draft === null) return true;
    this.dirty = false;
    try {
      const saved = await this.api.editChain(this.chainId(), {
        title: draft.title,
        goal: draft.goal,
        steps: draft.steps.map((step) => ({ title: step.title, brief: step.brief, issue: step.issue })),
      });
      this.error.set('');
      // What the hub has is the copy now: the fields stay as typed, keys and all.
      if (this.copy() === draft) this.live.rememberChain(saved);
      else this.dirty = true;
      return true;
    } catch (error) {
      this.dirty = true;
      this.error.set(`Not saved: ${(error as Error).message}`);
      return false;
    }
  }

  protected async act(action: ChainAction): Promise<void> {
    if (this.acting() !== null) return;
    this.acting.set(action);
    this.error.set('');
    try {
      if (action === 'start' && !(await this.save())) return;
      this.live.rememberChain(await this.api.chainAction(this.chainId(), action));
      this.stopping.set(false);
    } catch (error) {
      this.error.set((error as Error).message || 'the hub did not take it');
    } finally {
      this.acting.set(null);
    }
  }

  /** The pull request opens on the project's GitHub view; elsewhere on github.com. */
  protected openPull(event: MouseEvent, url: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (this.links.open(url)) event.preventDefault();
  }

  /** Alt+↑ and Alt+↓ in a step of a draft move it, the field it is in keeping the focus. */
  protected onKey(event: KeyboardEvent): void {
    if (!event.altKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || this.draft() === null) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const row = target?.closest<HTMLElement>('[data-step]');
    if (row === null || row === undefined) return;
    event.preventDefault();
    const from = Number(row.dataset['step']);
    const to = event.key === 'ArrowUp' ? from - 1 : from + 1;
    if (to < 0 || to >= (this.copy()?.steps.length ?? 0)) return;
    const field = target?.dataset['field'] ?? 'title';
    this.move(from, to);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>(`[data-step="${to}"] [data-field="${field}"]`)?.focus());
  }
}
