import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Api, type Branch, type Chain, type ChainAsk, type GitHubMilestone } from '../api';
import { Icon } from '../icon';

/**
 * The branches a chain can go onto: the remotes' (a chain's steps go in as pull requests), each name once, without
 * the workflows' own (`chat/…`), newest first as listed.
 */
export function chainBases(branches: readonly Branch[]): string[] {
  const names = branches.filter((branch) => branch.remote !== null).map((branch) => branch.name.slice((branch.remote as string).length + 1));
  return [...new Set(names)].filter((name) => !name.startsWith('chat/'));
}

/** What New chain sends: a milestone chosen, what the person wrote, the branch (none: Claude chooses). */
export function chainAsk(milestone: Pick<GitHubMilestone, 'number' | 'title'> | null, request: string, base: string): ChainAsk {
  return { milestone: milestone === null ? null : { number: milestone.number, title: milestone.title }, request: request.trim(), base: base === '' ? null : base };
}

/**
 * New chain, over the whole app, from the project's Workflows: a milestone or what the chain should deliver, and the
 * branch it goes onto. Claude plans the steps in a workflow of its own; the chain shows in the project's Chains at
 * once, planning, and becomes the draft to check and start.
 */
@Component({
  selector: 'app-new-chain',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="close()">
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-chain-title" (click)="$event.stopPropagation()" (keydown.escape)="close($event)" (keydown)="onKey($event)">
        <header class="head">
          <h2 id="new-chain-title">New chain</h2>
          <button type="button" class="icon-btn" (click)="close()" aria-label="Close" title="Close (Esc)"><app-icon name="x" [size]="16" /></button>
        </header>

        <form class="form" id="new-chain-form" (submit)="$event.preventDefault(); plan()">
          <p class="lead">
            A chain does a larger piece of work in steps, one after another, each in a workflow of its own, onto one branch, without you. Claude plans the
            steps first; you check them under Chains and start it.
          </p>
          @if (github() !== 'off') {
            <div class="field">
              <label for="new-chain-milestone">Milestone <span class="optional">optional</span></label>
              <select #first id="new-chain-milestone" [disabled]="github() === 'loading'" (change)="pick($any($event.target).value)">
                @if (github() === 'loading') {
                  <option value="">Reading the milestones on GitHub…</option>
                } @else {
                  <option value="" [selected]="milestone() === null">None</option>
                  @for (one of milestones(); track one.number) {
                    <option [value]="one.number" [selected]="milestone()?.number === one.number">{{ one.title }} · {{ one.open }} open</option>
                  }
                }
              </select>
            </div>
          }
          <div class="field">
            <label for="new-chain-request">
              @if (milestone()) {
                Anything Claude should know <span class="optional">optional</span>
              } @else {
                What should it deliver?
              }
            </label>
            <textarea
              #requestBox
              id="new-chain-request"
              class="input"
              rows="5"
              [placeholder]="milestone() ? 'What to do first, what to leave out…' : 'The work, as you would ask a workflow for it. Claude cuts it into steps.'"
              [value]="request()"
              (input)="request.set($any($event.target).value)"
            ></textarea>
          </div>
          <div class="field">
            <label for="new-chain-base">Onto branch</label>
            <select id="new-chain-base" (change)="base.set($any($event.target).value)" aria-describedby="new-chain-base-hint">
              <option value="" [selected]="base() === ''">Claude chooses</option>
              @for (name of bases(); track name) {
                <option [value]="name" [selected]="base() === name">{{ name }}</option>
              }
            </select>
            <span class="hint" id="new-chain-base-hint">Every step starts from it and its pull request goes into it: a release branch, say.</span>
          </div>
        </form>

        <footer class="foot">
          <span class="state" role="status">
            @if (error()) {
              <span class="error"><app-icon name="x-circle" [size]="13" /> {{ error() }}</span>
            } @else if (busy()) {
              <span>Starting the workflow that plans it…</span>
            } @else {
              <span class="keys"><kbd>⌘↵</kbd> plan the steps</span>
            }
          </span>
          <button type="submit" form="new-chain-form" class="btn primary small" [disabled]="!canPlan()">
            @if (busy()) {
              <span class="spin" aria-hidden="true"></span> Planning…
            } @else {
              Plan the steps
            }
          </button>
        </footer>
      </div>
    </div>
  `,
  styles: `
    /* Over the whole app: no box of its own in the page it opens from. */
    :host { display: contents; }
    .backdrop { position: fixed; inset: 0; z-index: 60; display: flex; justify-content: center; align-items: flex-start; padding: 12vh var(--s3) var(--s3); background: var(--scrim); animation: fade var(--t) var(--ease); }
    .dialog { display: flex; flex-direction: column; width: 100%; max-width: 560px; max-height: 76vh; overflow: hidden; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); animation: rise var(--t) var(--ease-out); }
    .head { display: flex; align-items: center; gap: var(--s3); flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s4); border-bottom: 1px solid var(--border); }
    .head h2 { flex: 1; margin: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); }
    .form { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s4) var(--s4) var(--s1); }
    .lead { margin: 0 0 var(--s4); color: var(--muted); font-size: var(--fs-ui); line-height: 1.5; }
    .field select { width: 100%; }
    textarea.input { height: auto; min-height: 96px; padding: var(--s2) var(--s3); resize: vertical; font-size: var(--fs-ui); line-height: 1.45; color: var(--text); }
    .optional { color: var(--faint); font-weight: 400; }
    .hint { color: var(--faint); font-size: var(--fs-sm); line-height: 1.45; }
    .foot { display: flex; align-items: center; gap: var(--s3); flex: none; min-height: 44px; padding: 6px var(--s2) 6px var(--s4); border-top: 1px solid var(--border); background: var(--surface-2); font-size: var(--fs-sm); color: var(--muted); }
    .state { flex: 1; min-width: 0; display: flex; justify-content: flex-end; text-align: right; }
    .state .error { display: inline-flex; align-items: flex-start; gap: 5px; color: var(--danger); overflow-wrap: anywhere; text-align: left; }
    .state .error app-icon { margin-top: 2px; flex: none; }
    .keys { display: inline-flex; align-items: center; gap: 4px; color: var(--faint); font-size: var(--fs-xs); }
    .foot .btn { flex: none; }
    .spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    @media (pointer: coarse) { .keys { display: none; } .backdrop { padding-top: 6vh; } .dialog { max-height: 86dvh; } }
  `,
})
export class NewChain {
  readonly projectId = input.required<string>();
  readonly closed = output<void>();
  /** The chain asked for, planning now. */
  readonly planned = output<Chain>();
  private readonly api = inject(Api);

  /** The project's GitHub: its milestones read, being read, or none to choose from (no GitHub, or none open). */
  protected readonly github = signal<'loading' | 'ready' | 'off'>('loading');
  protected readonly milestones = signal<GitHubMilestone[]>([]);
  protected readonly milestone = signal<GitHubMilestone | null>(null);
  protected readonly request = signal('');
  protected readonly bases = signal<string[]>([]);
  protected readonly base = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly canPlan = computed(() => !this.busy() && (this.milestone() !== null || this.request().trim() !== ''));
  private gone = false;

  private readonly first = viewChild<ElementRef<HTMLSelectElement>>('first');
  private readonly requestBox = viewChild<ElementRef<HTMLTextAreaElement>>('requestBox');

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      this.requestBox()?.nativeElement.focus();
      void this.load();
    });
  }

  private async load(): Promise<void> {
    const projectId = this.projectId();
    void this.api.branches(projectId).then(
      (list) => this.bases.set(chainBases(list.branches)),
      () => undefined,
    );
    try {
      const github = await this.api.github(projectId);
      const open = github.enabled ? github.milestones.filter((one) => one.state === 'open') : [];
      this.milestones.set(open);
      this.github.set(open.length ? 'ready' : 'off');
      // Nothing typed yet: the milestone comes first.
      if (open.length && !this.gone && this.request() === '') setTimeout(() => this.first()?.nativeElement.focus());
    } catch {
      this.github.set('off');
    }
  }

  protected pick(value: string): void {
    this.milestone.set(this.milestones().find((one) => String(one.number) === value) ?? null);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      void this.plan();
    }
  }

  protected async plan(): Promise<void> {
    if (!this.canPlan()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const chain = await this.api.planChain(this.projectId(), chainAsk(this.milestone(), this.request(), this.base()));
      this.planned.emit(chain);
      this.closed.emit();
    } catch (error) {
      if (!this.gone) this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected close(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.closed.emit();
  }
}
