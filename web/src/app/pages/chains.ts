import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type Chain, type ChainState, type ChainStep, type ChainStepState, type Chat } from '../api';
import { needsYou } from '../format';
import { Icon } from '../icon';
import { Live } from '../live';
import { workflowLink } from '../workbench/views';
import { Workspace } from '../workspace';

/** A chain's state in words, and its dot. */
export const CHAIN_STATE: Record<ChainState, { label: string; dot: string }> = {
  planning: { label: 'Planning', dot: 'busy' },
  draft: { label: 'Draft', dot: '' },
  running: { label: 'Running', dot: 'busy' },
  paused: { label: 'Paused', dot: 'waiting' },
  done: { label: 'Done', dot: 'idle' },
  stopped: { label: 'Stopped', dot: '' },
};

/** A step's state in words, and its dot; the step at work in a paused chain is where it paused. */
export function stepStatus(step: Pick<ChainStep, 'state' | 'accepted'>, chain: ChainState = 'running'): { label: string; dot: string } {
  const words: Record<ChainStepState, { label: string; dot: string }> = {
    waiting: { label: 'Waiting', dot: '' },
    working: chain === 'running' ? { label: 'Working', dot: 'busy' } : chain === 'paused' ? { label: 'Paused here', dot: 'waiting' } : { label: 'Left to its workflow', dot: '' },
    asking: { label: 'Needs you', dot: 'waiting' },
    presented: { label: 'Waiting on its checks', dot: 'busy' },
    accepted: { label: step.accepted === null ? 'Accepted' : `Accepted #${step.accepted.pull}`, dot: 'idle' },
    dropped: { label: 'Dropped', dot: '' },
  };
  return words[step.state];
}

/** Where the workflow planning a chain stands, in words, and its dot: at work, waiting for the person, or done without a draft. */
export function plannerStatus(chat: Pick<Chat, 'status' | 'asks' | 'review' | 'queue'> | undefined): { label: string; dot: string } {
  if (chat === undefined) return { label: 'Claude plans the steps in its workflow.', dot: 'busy' };
  if (needsYou(chat)) return { label: 'Claude needs you in its workflow before it drafts the steps.', dot: 'waiting' };
  if ((chat.status === 'idle' || chat.status === 'stopped') && chat.queue.length === 0) {
    return { label: 'Claude stopped without drafting the steps: answer it in its workflow.', dot: 'waiting' };
  }
  return { label: 'Claude is reading the work and cutting it into steps. Its draft shows here.', dot: 'busy' };
}

/** How far a chain came: its steps accepted, of all. */
export function progressOf(chain: Pick<Chain, 'steps'>): string {
  return `${chain.steps.filter((step) => step.accepted !== null).length} of ${chain.steps.length}`;
}

type Draft = { id: string; title: string; goal: string; steps: { title: string; brief: string }[] };

/**
 * The chains of workflows of a project, in its Workflows: those asked for in New chain while Claude plans them, Claude's
 * drafts (`chain_plan`), which the person changes and starts or discards, and the chains running their steps one after
 * another, each step a workflow of its own. The hub runs them
 * (`chains.ts`); here they are read, started, paused, resumed and stopped.
 */
@Component({
  selector: 'app-chains',
  imports: [RouterLink, Icon],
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
            <button class="head" [attr.aria-expanded]="isOpen(chain)" (click)="toggle(chain)">
              <span class="dot" [class]="state[chain.state].dot"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chain.title }}</span>
                <span class="meta"><app-icon name="branch" [size]="12" /> onto {{ chain.base || 'the branch Claude chooses' }}</span>
              </span>
              <span class="side">{{ chain.state === 'planning' ? state.planning.label : state[chain.state].label + ' · ' + progress(chain) }}</span>
              <app-icon class="fold" name="chevron-down" [size]="14" />
            </button>
            @if (isOpen(chain)) {
              <div class="body">
                @if (chain.reason) {
                  <p class="reason"><app-icon name="alert" [size]="14" /> {{ chain.reason }}</p>
                }
                @if (chain.state === 'planning') {
                  @let planner = plannerOf(chain);
                  <p class="planning"><span class="dot" [class]="planner.dot"></span> {{ planner.label }}</p>
                  @if (discarding() === chain.id) {
                    <div class="actions">
                      <span class="confirm">Discard this chain? The workflow planning it stays, as any.</span>
                      <button class="btn danger" [disabled]="busy() !== null" (click)="act(chain, 'discard')">Discard chain</button>
                      <button class="btn ghost" (click)="discarding.set(null)">Keep it</button>
                    </div>
                  } @else {
                    <div class="actions">
                      <a class="btn" [routerLink]="link(chain.chatId)">Open its workflow</a>
                      <button class="btn ghost" (click)="discarding.set(chain.id)">Discard</button>
                    </div>
                  }
                } @else if (chain.state === 'draft') {
                  @let draft = draftOf(chain);
                  <label class="field">
                    <span>Title</span>
                    <input class="input" [value]="draft.title" (input)="change(chain, { title: value($event) })" />
                  </label>
                  <label class="field">
                    <span>Goal: every step reads it</span>
                    <textarea class="input" rows="3" [value]="draft.goal" (input)="change(chain, { goal: value($event) })"></textarea>
                  </label>
                  <ol class="steps editing">
                    @for (step of draft.steps; track $index; let at = $index, last = $last) {
                      <li>
                        <span class="at">{{ at + 1 }}</span>
                        <div class="grow">
                          <input class="input" [attr.aria-label]="'Step ' + (at + 1) + ' title'" [value]="step.title" (input)="changeStep(chain, at, { title: value($event) })" />
                          <textarea class="input" rows="3" [attr.aria-label]="'Step ' + (at + 1) + ' brief'" [value]="step.brief" (input)="changeStep(chain, at, { brief: value($event) })"></textarea>
                        </div>
                        <span class="tools">
                          <button class="btn ghost small up" [disabled]="at === 0" [attr.aria-label]="'Move step ' + (at + 1) + ' up'" (click)="move(chain, at, -1)"><app-icon name="chevron-down" [size]="14" /></button>
                          <button class="btn ghost small" [disabled]="last" [attr.aria-label]="'Move step ' + (at + 1) + ' down'" (click)="move(chain, at, 1)"><app-icon name="chevron-down" [size]="14" /></button>
                          <button class="btn ghost small" [disabled]="draft.steps.length === 1" [attr.aria-label]="'Remove step ' + (at + 1)" (click)="remove(chain, at)"><app-icon name="x" [size]="14" /></button>
                        </span>
                      </li>
                    }
                  </ol>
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
                      <a class="planned" [routerLink]="link(chain.chatId)">Drafted in its workflow</a>
                    </div>
                  }
                } @else {
                  <ol class="steps">
                    @for (step of chain.steps; track $index; let at = $index) {
                      <li>
                        <span class="at">{{ at + 1 }}</span>
                        @let shown = status(step, chain.state);
                        <span class="dot" [class]="shown.dot"></span>
                        <span class="grow ellipsis" [title]="step.brief">{{ step.title }}</span>
                        <span class="side">{{ shown.label }}</span>
                        @if (step.chatId) {
                          <a class="open" [routerLink]="link(step.chatId)" [attr.aria-label]="'Open step ' + (at + 1)">Open</a>
                        }
                      </li>
                    }
                  </ol>
                  @if (stopping() === chain.id) {
                    <div class="actions">
                      <span class="confirm">Stop the chain? The steps not started are dropped; the step at work stays a workflow as any.</span>
                      <button class="btn danger" [disabled]="busy() !== null" (click)="act(chain, 'stop')">Stop chain</button>
                      <button class="btn ghost" (click)="stopping.set(null)">Keep it</button>
                    </div>
                  } @else if (chain.state === 'running' || chain.state === 'paused') {
                    <div class="actions">
                      @if (chain.state === 'running') {
                        <button class="btn" [disabled]="busy() !== null" (click)="act(chain, 'pause')">Pause</button>
                      } @else {
                        <button class="btn primary" [disabled]="busy() !== null" (click)="act(chain, 'resume')"><app-icon name="play" [size]="14" /> Resume</button>
                      }
                      <button class="btn ghost" (click)="stopping.set(chain.id)"><app-icon name="stop" [size]="14" /> Stop</button>
                      <a class="planned" [routerLink]="link(chain.chatId)">Drafted in its workflow</a>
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
    .head { display: flex; align-items: center; gap: var(--s3); width: 100%; padding: var(--s3) var(--s4); border: 0; background: none; color: inherit; text-align: left; cursor: pointer; }
    .head:hover { background: var(--surface-2); }
    .head:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent); }
    .head[aria-expanded='true'] .fold { transform: rotate(180deg); }
    .fold { color: var(--faint); flex: none; }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { display: inline-flex; align-items: center; gap: 4px; font: var(--fs-xs) var(--mono); color: var(--muted); }
    .side { flex: none; font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; }
    .body { display: flex; flex-direction: column; gap: var(--s3); padding: 0 var(--s4) var(--s4); }
    .planning { display: flex; align-items: center; gap: var(--s2); margin: 0; font-size: var(--fs-sm); color: var(--muted); }
    .planning .dot { flex: none; }
    .reason { display: flex; align-items: flex-start; gap: var(--s2); margin: 0; color: var(--waiting); font-size: var(--fs-sm); }
    .reason app-icon { margin-top: 2px; flex: none; }
    .field { display: flex; flex-direction: column; gap: 4px; margin: 0; font-size: var(--fs-sm); color: var(--muted); }
    .input { color: var(--text); }
    textarea.input { height: auto; padding: var(--s2) var(--s3); resize: vertical; font: inherit; font-size: var(--fs-sm); line-height: 1.45; color: var(--text); }
    .steps { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: var(--r); }
    .steps li { display: flex; align-items: center; gap: var(--s3); padding: var(--s2) var(--s3); min-width: 0; }
    .steps li + li { border-top: 1px solid var(--border); }
    .steps.editing li { align-items: flex-start; }
    .steps.editing .grow { gap: var(--s2); }
    .at { flex: none; width: 18px; color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
    .steps.editing .at { padding-top: 9px; }
    .tools { display: flex; gap: 2px; flex: none; }
    .up app-icon { transform: rotate(180deg); }
    .open { flex: none; font-size: var(--fs-sm); color: var(--accent); text-decoration: none; }
    .open:hover { text-decoration: underline; }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
    .planned { margin-left: auto; font-size: var(--fs-sm); color: var(--muted); }
    .confirm { flex-basis: 100%; font-size: var(--fs-sm); color: var(--muted); }
    @media (max-width: 640px) {
      .planned { margin-left: 0; flex-basis: 100%; }
      .steps.editing li { flex-wrap: wrap; align-items: center; }
      .steps.editing .at { padding-top: 0; }
      .steps.editing .tools { margin-left: auto; }
      .steps.editing .grow { order: 1; flex-basis: 100%; }
    }
  `,
})
export class Chains {
  readonly projectId = input.required<string>();
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  private readonly all = signal<Chain[]>([]);
  /** The ones still going first, then the newest. */
  protected readonly chains = computed(() => {
    const over = (chain: Chain) => chain.state === 'done' || chain.state === 'stopped';
    return [...this.all()].sort((a, b) => Number(over(a)) - Number(over(b)) || b.at - a.at);
  });
  /** The person's changes to a draft, not saved yet. */
  private readonly draft = signal<Draft | null>(null);
  /** The chains folded and unfolded by the person; the rest are open while they still go. */
  private readonly folded = signal<ReadonlyMap<string, boolean>>(new Map());
  protected readonly busy = signal<string | null>(null);
  protected readonly stopping = signal<string | null>(null);
  protected readonly discarding = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly state = CHAIN_STATE;
  protected readonly status = stepStatus;
  protected readonly progress = progressOf;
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

  /** A chain New chain just asked for, before the stream tells of it. */
  added(chain: Chain): void {
    this.all.update((all) => [chain, ...all.filter((found) => found.id !== chain.id)]);
  }

  private async load(projectId: string): Promise<void> {
    try {
      const chains = await this.api.chains(projectId);
      if (projectId === this.projectId()) this.all.set(chains);
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }

  protected plannerOf(chain: Chain): { label: string; dot: string } {
    return plannerStatus(this.workspace.chat(chain.chatId));
  }

  protected isOpen(chain: Chain): boolean {
    return this.folded().get(chain.id) ?? !(chain.state === 'done' || chain.state === 'stopped');
  }

  protected toggle(chain: Chain): void {
    this.folded.update((folded) => new Map(folded).set(chain.id, !this.isOpen(chain)));
  }

  protected draftOf(chain: Chain): Draft {
    const draft = this.draft();
    if (draft?.id === chain.id) return draft;
    return { id: chain.id, title: chain.title, goal: chain.goal, steps: chain.steps.map(({ title, brief }) => ({ title, brief })) };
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
    const steps = [...this.draftOf(chain).steps];
    const [step] = steps.splice(at, 1);
    if (step === undefined) return;
    steps.splice(at + by, 0, step);
    this.change(chain, { steps });
  }

  protected remove(chain: Chain, at: number): void {
    this.change(chain, { steps: this.draftOf(chain).steps.filter((_, index) => index !== at) });
  }

  protected addStep(chain: Chain): void {
    this.change(chain, { steps: [...this.draftOf(chain).steps, { title: '', brief: '' }] });
  }

  /** Saves the person's changes to a draft; true where there were none, or they were saved. */
  protected async save(chain: Chain): Promise<boolean> {
    const draft = this.draft();
    if (draft?.id !== chain.id) return true;
    return this.run(chain, async () => {
      const saved = await this.api.editChain(chain.id, { title: draft.title, goal: draft.goal, steps: draft.steps });
      this.draft.set(null);
      this.all.update((all) => all.map((found) => (found.id === saved.id ? saved : found)));
    });
  }

  protected async start(chain: Chain): Promise<void> {
    if (await this.save(chain)) await this.act(chain, 'start');
  }

  protected async act(chain: Chain, action: 'start' | 'pause' | 'resume' | 'stop' | 'discard'): Promise<void> {
    await this.run(chain, async () => {
      const changed = await this.api.chainAction(chain.id, action);
      this.stopping.set(null);
      this.discarding.set(null);
      if (action === 'discard') {
        if (this.draft()?.id === chain.id) this.draft.set(null);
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
