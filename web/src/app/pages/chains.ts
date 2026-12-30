import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type Chain, type ChainAction, type ChainState, type ChainStep, type ChainStepState } from '../api';
import { ContextMenu, type MenuEntry, MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { Live } from '../live';
import { workflowLink } from '../workbench/views';
import { allBefore, directly, inWords, moveStep, type Rail, railOf, removeStep, sideBySide } from './chain-order';
import { AT_ONCE, type Before, ChainRail, ComesAfter } from './chain-steps';

/** A chain's state in words, and its dot. */
export const CHAIN_STATE: Record<ChainState, { label: string; dot: string }> = {
  draft: { label: 'Draft', dot: '' },
  running: { label: 'Running', dot: 'busy' },
  paused: { label: 'Paused', dot: 'waiting' },
  done: { label: 'Done', dot: 'idle' },
  stopped: { label: 'Stopped', dot: '' },
};

/**
 * A step's state in words, and its dot; `left`: the steps it still waits for, by number. A step at work in a chain the
 * person paused is paused with it; one that paused by itself is where the chain needs them.
 */
export function stepStatus(step: Pick<ChainStep, 'state' | 'accepted'>, chain: ChainState = 'running', left: readonly number[] = []): { label: string; dot: string } {
  const words: Record<ChainStepState, { label: string; dot: string }> = {
    waiting: { label: left.length ? `After ${inWords(left)}` : chain === 'running' ? 'Next' : 'Waiting', dot: '' },
    working: chain === 'running' ? { label: 'Working', dot: 'busy' } : chain === 'paused' ? { label: 'Paused', dot: 'waiting' } : { label: 'Left to its workflow', dot: '' },
    paused: { label: 'Paused here', dot: 'waiting' },
    asking: { label: 'Needs you', dot: 'waiting' },
    presented: { label: 'Waiting on its checks', dot: 'busy' },
    due: { label: 'Accepted in about a minute', dot: 'busy' },
    accepted: { label: step.accepted === null ? 'Accepted' : `Accepted #${step.accepted.pull}`, dot: 'idle' },
    dropped: { label: 'Dropped', dot: '' },
  };
  return words[step.state];
}

/** How far a chain came: its steps accepted, of all. */
export function progressOf(chain: Pick<Chain, 'steps'>): string {
  return `${chain.steps.filter((step) => step.accepted !== null).length} of ${chain.steps.length}`;
}

/** What a chain's head says beside its state: how far it came, and how many steps wait for the person while it goes on. */
export function headOf(chain: Pick<Chain, 'steps' | 'state'>): string {
  const waiting = chain.state === 'running' ? chain.steps.filter((step) => step.state === 'paused' || step.state === 'asking').length : 0;
  return `${progressOf(chain)}${waiting === 0 ? '' : waiting === 1 ? ' · 1 needs you' : ` · ${waiting} need you`}`;
}

type DraftStep = { title: string; brief: string; after: number[] };
type Draft = { id: string; title: string; goal: string; steps: DraftStep[]; atOnce: number };

/**
 * The chains of workflows of a project, in its Workflows: a milestone's packages started in New chain, Claude's drafts
 * (`chain_plan`), which the person changes and starts or discards, and the chains running their steps, each a workflow
 * of its own that starts once those it comes after are accepted. The rail beside the steps draws which those are. The
 * hub runs them (`chains.ts`); here they are read, started, paused, resumed and stopped, and archived once they do not
 * run: those show under the page's Archived (`archived`), to be restored from there.
 */
@Component({
  selector: 'app-chains',
  imports: [RouterLink, Icon, ChainRail, ComesAfter, MenuTrigger],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (chains().length) {
      <h2 class="section-title">Chains <span class="n">{{ chains().length }}</span></h2>
      @if (error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
      }
      <div class="list">
        @for (chain of chains(); track chain.id) {
          <section class="card chain" [attr.aria-label]="chain.title">
            <div class="top" [appMenu]="actions(chain)">
              <button class="head" [attr.aria-expanded]="isOpen(chain)" (click)="toggle(chain)">
                <span class="dot" [class]="state[chain.state].dot"></span>
                <span class="grow">
                  <span class="name ellipsis">{{ chain.title }}</span>
                  <span class="meta"><app-icon name="branch" [size]="12" /> onto {{ chain.base }}</span>
                </span>
                <span class="side">{{ state[chain.state].label }} · {{ head(chain) }}</span>
                <app-icon class="fold" name="chevron-down" [size]="14" />
              </button>
              <button
                #more
                type="button"
                class="icon-btn"
                [class.on]="menu.isFrom(more)"
                (click)="menu.toggle(actions(chain), more)"
                [attr.aria-label]="'More for ' + chain.title"
                aria-haspopup="menu"
                [attr.aria-expanded]="menu.isFrom(more)"
              >
                <app-icon name="more" [size]="16" />
              </button>
            </div>
            @if (isOpen(chain)) {
              <div class="body">
                @if (chain.state === 'draft') {
                  @let draft = draftOf(chain);
                  <label class="field">
                    <span>Title</span>
                    <input class="input" [value]="draft.title" (input)="change(chain, { title: value($event) })" />
                  </label>
                  <label class="field">
                    <span>Goal: every step reads it</span>
                    <textarea class="input" rows="3" [value]="draft.goal" (input)="change(chain, { goal: value($event) })"></textarea>
                  </label>
                  @let drawn = rail(draft.steps);
                  <ol class="steps editing">
                    @for (step of draft.steps; track $index; let at = $index, last = $last) {
                      <li>
                        <app-chain-rail [row]="drawn.rows[at]!" [lanes]="drawn.lanes" [dotAt]="27" />
                        <span class="at">{{ at + 1 }}</span>
                        <div class="grow">
                          <input class="input" [attr.aria-label]="'Step ' + (at + 1) + ' title'" [value]="step.title" (input)="changeStep(chain, at, { title: value($event) })" />
                          <textarea class="input" rows="3" [attr.aria-label]="'Step ' + (at + 1) + ' brief'" [value]="step.brief" (input)="changeStep(chain, at, { brief: value($event) })"></textarea>
                          <app-comes-after [name]="'Step ' + (at + 1)" [words]="afterWords(draft.steps, at)" [steps]="before(draft.steps, at)" (toggled)="toggleAfter(chain, at, $event)" />
                        </div>
                        <span class="tools">
                          <button class="btn ghost small up" [disabled]="at === 0" [attr.aria-label]="'Move step ' + (at + 1) + ' up'" (click)="move(chain, at, -1)"><app-icon name="chevron-down" [size]="14" /></button>
                          <button class="btn ghost small" [disabled]="last" [attr.aria-label]="'Move step ' + (at + 1) + ' down'" (click)="move(chain, at, 1)"><app-icon name="chevron-down" [size]="14" /></button>
                          <button class="btn ghost small" [disabled]="draft.steps.length === 1" [attr.aria-label]="'Remove step ' + (at + 1)" (click)="remove(chain, at)"><app-icon name="x" [size]="14" /></button>
                        </span>
                      </li>
                    }
                  </ol>
                  @if (parallel(draft.steps)) {
                    <label class="once">
                      <span>Steps that do not come after each other run at the same time, up to</span>
                      <select (change)="change(chain, { atOnce: +value($event) })">
                        @for (many of atOnce; track many) {
                          <option [value]="many" [selected]="many === draft.atOnce">{{ many }}</option>
                        }
                      </select>
                    </label>
                  }
                  @if (discarding() === chain.id) {
                    <div class="actions">
                      <span class="confirm">Discard this draft? The workflow that drafted it stays, as any.</span>
                      <button class="btn danger" [disabled]="busy() !== null" (click)="act(chain, 'discard')">Discard draft</button>
                      <button class="btn ghost" (click)="discarding.set(null)">Keep it</button>
                    </div>
                  } @else {
                    <div class="actions">
                      <button class="btn primary" [disabled]="busy() !== null" (click)="start(chain)"><app-icon name="play" [size]="14" /> Start chain</button>
                      <button class="btn" [disabled]="busy() !== null || !edited(chain)" (click)="save(chain)">Save</button>
                      <button class="btn ghost" [disabled]="busy() !== null" (click)="addStep(chain)"><app-icon name="plus" [size]="14" /> Add step</button>
                      <button class="btn ghost" [disabled]="busy() !== null" (click)="discarding.set(chain.id)">Discard</button>
                      @if (chain.chatId) {
                        <a class="planned" [routerLink]="link(chain.chatId)">Drafted in its workflow</a>
                      }
                    </div>
                  }
                } @else {
                  @let drawn = rail(chain.steps);
                  <ol class="steps">
                    @for (step of chain.steps; track $index; let at = $index) {
                      <li>
                        @let shown = status(step, chain.state, left(chain, at));
                        <app-chain-rail [row]="drawn.rows[at]!" [lanes]="drawn.lanes" [dot]="shown.dot" />
                        <span class="at">{{ at + 1 }}</span>
                        <span class="grow">
                          <span class="ellipsis" [title]="step.brief">{{ step.title }}</span>
                          @if (step.state === 'paused' && step.reason) {
                            <span class="reason">{{ step.reason }}</span>
                          }
                        </span>
                        <span class="side">{{ shown.label }}</span>
                        @if (step.chatId) {
                          <a class="open" [routerLink]="link(step.chatId)" [attr.aria-label]="'Open step ' + (at + 1)">Open</a>
                        }
                      </li>
                    }
                  </ol>
                  @if (parallel(chain.steps) && (chain.state === 'running' || chain.state === 'paused')) {
                    <label class="once">
                      <span>At the same time, up to</span>
                      <select [disabled]="busy() !== null" (change)="setAtOnce(chain, +value($event))">
                        @for (many of atOnce; track many) {
                          <option [value]="many" [selected]="many === chain.atOnce">{{ many }}</option>
                        }
                      </select>
                    </label>
                  }
                  @if (stopping() === chain.id) {
                    <div class="actions">
                      <span class="confirm">Stop the chain? The steps not started are dropped; those at work stay workflows as any.</span>
                      <button class="btn danger" [disabled]="busy() !== null" (click)="act(chain, 'stop')">Stop chain</button>
                      <button class="btn ghost" (click)="stopping.set(null)">Keep it</button>
                    </div>
                  } @else if (chain.state === 'running' || chain.state === 'paused') {
                    <div class="actions">
                      @if (chain.state === 'running') {
                        <button class="btn" [disabled]="busy() !== null" (click)="act(chain, 'pause')">Pause</button>
                      }
                      @if (chain.state === 'paused' || held(chain)) {
                        <button class="btn" [class.primary]="chain.state === 'paused'" [disabled]="busy() !== null" (click)="act(chain, 'resume')" [title]="chain.state === 'paused' ? '' : 'Tells the steps that paused to go on'"><app-icon name="play" [size]="14" /> Resume{{ chain.state === 'paused' ? '' : ' paused steps' }}</button>
                      }
                      <button class="btn ghost" (click)="stopping.set(chain.id)"><app-icon name="stop" [size]="14" /> Stop</button>
                      @if (chain.chatId) {
                        <a class="planned" [routerLink]="link(chain.chatId)">Drafted in its workflow</a>
                      }
                    </div>
                  }
                }
              </div>
            }
          </section>
        }
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    :host:has(.list) { margin-bottom: var(--s8); }
    .chain { overflow: hidden; }
    .top { display: flex; align-items: center; padding-right: var(--s2); }
    .top:hover { background: var(--surface-2); }
    .top .icon-btn:hover { background: var(--surface-3); }
    .head { display: flex; align-items: center; gap: var(--s3); flex: 1; min-width: 0; padding: var(--s3) var(--s2) var(--s3) var(--s4); border: 0; background: none; color: inherit; text-align: left; cursor: pointer; }
    .head:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent); }
    .head[aria-expanded='true'] .fold { transform: rotate(180deg); }
    .fold { color: var(--faint); flex: none; }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { display: inline-flex; align-items: center; gap: 4px; font: var(--fs-xs) var(--mono); color: var(--muted); }
    .side { flex: none; font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; }
    .body { display: flex; flex-direction: column; gap: var(--s3); padding: 0 var(--s4) var(--s4); }
    .reason { color: var(--muted); font-size: var(--fs-sm); line-height: 1.45; overflow-wrap: anywhere; }
    .reason::first-letter { text-transform: uppercase; }
    .once { display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-sm); color: var(--muted); }
    .once select { height: 28px; padding: 0 var(--s2); border: 1px solid var(--border-strong); border-radius: var(--r); background: var(--bg); color: var(--text); }
    .once select:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .field { display: flex; flex-direction: column; gap: 4px; margin: 0; font-size: var(--fs-sm); color: var(--muted); }
    .input { color: var(--text); }
    textarea.input { height: auto; padding: var(--s2) var(--s3); resize: vertical; font: inherit; font-size: var(--fs-sm); line-height: 1.45; color: var(--text); }
    .steps { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: var(--r); }
    .steps li { display: flex; align-items: flex-start; gap: var(--s3); line-height: 20px; padding: var(--s2) var(--s3); min-width: 0; }
    .steps li + li { border-top: 1px solid var(--border); }
    .steps.editing .grow { gap: var(--s2); }
    .steps.editing .at { padding-top: 8px; }
    .at { flex: none; width: 18px; color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
    .tools { display: flex; gap: 2px; flex: none; }
    .up app-icon { transform: rotate(180deg); }
    .open { flex: none; font-size: var(--fs-sm); color: var(--accent); text-decoration: none; }
    .open:hover { text-decoration: underline; }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
    .planned { margin-left: auto; font-size: var(--fs-sm); color: var(--muted); }
    .confirm { flex-basis: 100%; font-size: var(--fs-sm); color: var(--muted); }
    @media (max-width: 640px) {
      .planned { margin-left: 0; flex-basis: 100%; }
      /* The step's state and its workflow below its title, the rail beside both. */
      .steps:not(.editing) li { display: grid; grid-template-columns: auto auto 1fr auto; gap: 0 var(--s3); }
      .steps:not(.editing) app-chain-rail { grid-row: 1 / span 2; }
      .steps:not(.editing) .grow { grid-area: 1 / 3 / auto / span 2; }
      .steps:not(.editing) .side { grid-area: 2 / 3; }
      .steps:not(.editing) .open { grid-area: 2 / 4; }
      /* The fields below the number and the buttons, the rail beside both. */
      .steps.editing li { display: grid; grid-template-columns: auto 1fr auto; column-gap: var(--s3); }
      .steps.editing app-chain-rail { grid-row: 1 / span 2; }
      .steps.editing .tools { grid-area: 1 / 3; }
      .steps.editing .grow { grid-area: 2 / 2 / auto / span 2; }
    }
  `,
})
export class Chains {
  readonly projectId = input.required<string>();
  /** The archived ones, rather than those in sight. */
  readonly archived = input(false);
  private readonly api = inject(Api);
  protected readonly menu = inject(ContextMenu);
  private readonly live = inject(Live);
  private readonly all = signal<Chain[]>([]);
  /** The ones still going first, then the newest. */
  protected readonly chains = computed(() => {
    const over = (chain: Chain) => chain.state === 'done' || chain.state === 'stopped';
    return [...this.all()].sort((a, b) => Number(over(a)) - Number(over(b)) || b.at - a.at);
  });
  /** The person's changes to a draft, not saved yet. */
  private readonly draft = signal<Draft | null>(null);
  /** The chains folded and unfolded by the person; the rest are open while they still go, and are not archived. */
  private readonly folded = signal<ReadonlyMap<string, boolean>>(new Map());
  protected readonly busy = signal<string | null>(null);
  protected readonly stopping = signal<string | null>(null);
  protected readonly discarding = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly state = CHAIN_STATE;
  protected readonly status = stepStatus;
  protected readonly head = headOf;
  protected readonly atOnce = AT_ONCE;
  protected readonly parallel = sideBySide;
  protected readonly link = workflowLink;

  constructor() {
    effect(() => {
      const projectId = this.projectId();
      untracked(() => void this.load(projectId));
    });
    // A chain of this project changed, or a draft took another's place.
    effect(() => {
      const chain = this.live.chain();
      if (chain !== null && chain.projectId === untracked(this.projectId)) untracked(() => void this.load(chain.projectId));
    });
  }

  /** A chain New chain just started, before the stream tells of it. */
  added(chain: Chain): void {
    this.all.update((all) => [chain, ...all.filter((found) => found.id !== chain.id)]);
  }

  private async load(projectId: string): Promise<void> {
    try {
      const chains = await this.api.chains(projectId, this.archived());
      if (projectId === this.projectId()) this.all.set(chains);
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }

  protected isOpen(chain: Chain): boolean {
    return this.folded().get(chain.id) ?? !(chain.archived || chain.state === 'done' || chain.state === 'stopped');
  }

  /** What can be done to a chain from its head, folded or not: its ⋯ button's menu, and a right-click's. */
  protected actions(chain: Chain): MenuEntry[] {
    const disabled = this.busy() !== null;
    const run = (action: ChainAction) => () => void this.act(chain, action);
    if (chain.state === 'running' || chain.state === 'paused') {
      return [
        chain.state === 'running' ? { label: 'Pause', icon: 'pause', disabled, run: run('pause') } : { label: 'Resume', icon: 'play', disabled, run: run('resume') },
        'separator',
        { label: 'Stop', icon: 'stop', danger: true, disabled, run: () => this.asked(`Stop "${chain.title}"? The steps not started are dropped; those at work stay workflows as any.`, run('stop')) },
      ];
    }
    const count = chain.steps.length;
    return [
      chain.archived ? { label: 'Restore', icon: 'undo', disabled, run: run('restore') } : { label: 'Archive', icon: 'archive', disabled, run: () => void this.archive(chain) },
      ...(chain.state === 'draft'
        ? [
            'separator' as const,
            {
              label: 'Discard draft',
              icon: 'x' as const,
              danger: true,
              disabled,
              run: () => this.asked(`Discard "${chain.title}"? ${count === 1 ? 'Its step is' : `Its ${count} steps are`} gone for good; the workflow that drafted it stays, as any.`, run('discard')),
            },
          ]
        : []),
    ];
  }

  /** Does it once the person says so: from the menu the question may be asked of a chain that is folded. */
  private asked(question: string, run: () => void): void {
    if (confirm(question)) run();
  }

  /** Puts a chain away under Archived, with what the person changed in a draft. */
  private async archive(chain: Chain): Promise<void> {
    if (await this.save(chain)) await this.act(chain, 'archive');
  }

  protected toggle(chain: Chain): void {
    this.folded.update((folded) => new Map(folded).set(chain.id, !this.isOpen(chain)));
  }

  protected draftOf(chain: Chain): Draft {
    const draft = this.draft();
    if (draft?.id === chain.id) return draft;
    return { id: chain.id, title: chain.title, goal: chain.goal, steps: chain.steps.map(({ title, brief, after }) => ({ title, brief, after })), atOnce: chain.atOnce };
  }

  protected edited(chain: Chain): boolean {
    return this.draft()?.id === chain.id;
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected change(chain: Chain, patch: Partial<Omit<Draft, 'id'>>): void {
    this.draft.set({ ...this.draftOf(chain), ...patch });
  }

  protected changeStep(chain: Chain, at: number, patch: Partial<Draft['steps'][number]>): void {
    const draft = this.draftOf(chain);
    this.change(chain, { steps: draft.steps.map((step, index) => (index === at ? { ...step, ...patch } : step)) });
  }

  protected move(chain: Chain, at: number, by: -1 | 1): void {
    this.change(chain, { steps: moveStep(this.draftOf(chain).steps, at, by) });
  }

  protected remove(chain: Chain, at: number): void {
    this.change(chain, { steps: removeStep(this.draftOf(chain).steps, at) });
  }

  /** A step more, after the last one. */
  protected addStep(chain: Chain): void {
    const { steps } = this.draftOf(chain);
    this.change(chain, { steps: [...steps, { title: '', brief: '', after: steps.length ? [steps.length] : [] }] });
  }

  /** The steps a draft's step can come after: those before it, with what is chosen. */
  protected before(steps: readonly DraftStep[], at: number): Before[] {
    const direct = directly(steps, at + 1);
    const all = allBefore(steps, at + 1);
    return steps.slice(0, at).map((step, index) => {
      const number = index + 1;
      return { number, label: `${number} ${step.title || 'Untitled'}`, title: step.title, chosen: direct.includes(number), through: all.has(number) && !direct.includes(number) };
    });
  }

  protected afterWords(steps: readonly DraftStep[], at: number): string {
    const direct = directly(steps, at + 1);
    return direct.length ? `after ${inWords(direct)}` : 'starts at once';
  }

  protected toggleAfter(chain: Chain, at: number, number: number): void {
    const after = this.draftOf(chain).steps[at]?.after ?? [];
    this.changeStep(chain, at, { after: after.includes(number) ? after.filter((one) => one !== number) : [...after, number].sort((a, b) => a - b) });
  }

  /** The rail beside a list of steps. */
  protected rail(steps: readonly { after: readonly number[] }[]): Rail {
    return railOf(steps);
  }

  /** The steps a chain's step still waits for. */
  protected left(chain: Chain, at: number): number[] {
    return directly(chain.steps, at + 1).filter((number) => chain.steps[number - 1]?.accepted === null);
  }

  /** Whether a step paused by itself, while the rest may go on. */
  protected held(chain: Chain): boolean {
    return chain.steps.some((step) => step.state === 'paused');
  }

  /** How many steps run at the same time, changed while the chain runs. */
  protected async setAtOnce(chain: Chain, atOnce: number): Promise<void> {
    await this.run(chain, async () => {
      const saved = await this.api.editChain(chain.id, { atOnce });
      this.all.update((all) => all.map((found) => (found.id === saved.id ? saved : found)));
    });
  }

  /** Saves the person's changes to a draft; true where there were none, or they were saved. */
  protected async save(chain: Chain): Promise<boolean> {
    const draft = this.draft();
    if (draft?.id !== chain.id) return true;
    return this.run(chain, async () => {
      const saved = await this.api.editChain(chain.id, { title: draft.title, goal: draft.goal, steps: draft.steps, atOnce: draft.atOnce });
      this.draft.set(null);
      this.all.update((all) => all.map((found) => (found.id === saved.id ? saved : found)));
    });
  }

  protected async start(chain: Chain): Promise<void> {
    if (await this.save(chain)) await this.act(chain, 'start');
  }

  protected async act(chain: Chain, action: ChainAction): Promise<void> {
    await this.run(chain, async () => {
      const changed = await this.api.chainAction(chain.id, action);
      this.stopping.set(null);
      this.discarding.set(null);
      if (action === 'discard' && this.draft()?.id === chain.id) this.draft.set(null);
      // Discarded, or in the other list now: archived, restored, or started from Archived.
      if (action === 'discard' || changed.archived !== this.archived()) {
        this.all.update((all) => all.filter((found) => found.id !== chain.id));
      } else {
        this.all.update((all) => all.map((found) => (found.id === changed.id ? changed : found)));
      }
    });
  }

  private async run(chain: Chain, work: () => Promise<void>): Promise<boolean> {
    this.busy.set(chain.id);
    this.error.set('');
    try {
      await work();
      return true;
    } catch (error) {
      this.error.set((error as Error).message);
      return false;
    } finally {
      this.busy.set(null);
    }
  }
}
