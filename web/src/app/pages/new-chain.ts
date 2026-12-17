import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Api, type Branch, type Chain, type ChainPackage, type GitHubMilestone } from '../api';
import { Icon } from '../icon';

/**
 * The branches a chain can go onto: the remotes' (a chain's steps go in as pull requests), each name once, without
 * the workflows' own (`chat/…`), newest first as listed.
 */
export function chainBases(branches: readonly Branch[]): string[] {
  const names = branches.filter((branch) => branch.remote !== null).map((branch) => branch.name.slice((branch.remote as string).length + 1));
  return [...new Set(names)].filter((name) => !name.startsWith('chat/'));
}

/** The branch a milestone's chain goes onto unless the person says: the one named after it (`release/0.3.2`), else main. */
export function baseFor(bases: readonly string[], milestone: string): string {
  const named = bases.find((name) => name === milestone || name.endsWith(`/${milestone}`) || name.endsWith(`-${milestone}`));
  return named ?? (bases.includes('main') ? 'main' : bases.includes('master') ? 'master' : (bases[0] ?? ''));
}

/** The packages one of the chain comes after that are not done and not before it in the chain: their names. */
export function waitsOn(packages: readonly ChainPackage[], steps: readonly number[], number: number): string[] {
  const at = steps.indexOf(number);
  const found = packages.find((one) => one.number === number);
  return (found?.after ?? []).filter((before) => before.open && !(steps.includes(before.number) && steps.indexOf(before.number) < at)).map((before) => before.name);
}

/**
 * New chain, over the whole app, from the project's Workflows: a milestone on GitHub, whose open issues are its
 * packages, planned already, in the order they say they come after each other. The person chooses which, in what
 * order, and the branch, and it starts: each package a workflow of its own, one after another, its work accepted once
 * its checks pass.
 */
@Component({
  selector: 'app-new-chain',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="close()">
      <div
        #dialog
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-chain-title"
        tabindex="-1"
        (click)="$event.stopPropagation()"
        (keydown.escape)="close($event)"
        (keydown)="onKey($event)"
      >
        <header class="head">
          <h2 id="new-chain-title">New chain</h2>
          <button type="button" class="icon-btn" (click)="close()" aria-label="Close" title="Close (Esc)"><app-icon name="x" [size]="16" /></button>
        </header>

        <form class="form" id="new-chain-form" (submit)="$event.preventDefault(); start()">
          <p class="lead">
            A chain does a milestone's packages one after another onto one branch, each in a workflow of its own, without you. Each package's work is
            accepted once its checks pass, and the next one starts.
          </p>
          @if (github() === 'off') {
            <p class="note">New chain runs the open issues of a milestone on GitHub, and this project has no open milestone there.</p>
          } @else {
            <div class="field">
              <label for="new-chain-milestone">Milestone</label>
              <select #first id="new-chain-milestone" [disabled]="github() === 'loading'" (change)="pick($any($event.target).value)">
                @if (github() === 'loading') {
                  <option value="">Reading the milestones on GitHub…</option>
                } @else {
                  <option value="" [selected]="milestone() === null" disabled>Choose a milestone</option>
                  @for (one of milestones(); track one.number) {
                    <option [value]="one.number" [selected]="milestone()?.number === one.number">{{ one.title }} · {{ one.open }} open</option>
                  }
                }
              </select>
            </div>
          }
          @if (milestone()) {
            <div class="field">
              <label for="new-chain-base">Onto branch</label>
              <select id="new-chain-base" (change)="chooseBase($any($event.target).value)" aria-describedby="new-chain-base-hint">
                @if (!bases().length) {
                  <option value="">Reading the branches…</option>
                }
                @for (name of bases(); track name) {
                  <option [value]="name" [selected]="base() === name">{{ name }}</option>
                }
              </select>
              <span class="hint" id="new-chain-base-hint">Every step starts from it and its pull request goes into it: a release branch, say.</span>
            </div>
            <div class="field">
              <div class="label-row">
                <span id="new-chain-steps">Steps, in order</span>
                @if (packages().length) {
                  <span class="count">{{ steps().length }} of {{ packages().length }}</span>
                }
              </div>
              @if (reading()) {
                <p class="note">Reading its issues on GitHub…</p>
              } @else if (!packages().length) {
                <p class="note">This milestone has no open issues.</p>
              } @else {
                <ol class="packages" aria-labelledby="new-chain-steps">
                  @for (one of packages(); track one.number; let at = $index, last = $last) {
                    @let place = steps().indexOf(one.number);
                    @let waits = waiting(one.number);
                    <li [class.off]="place < 0">
                      <input type="checkbox" [id]="'new-chain-' + one.number" [checked]="place >= 0" (change)="toggle(one.number)" (keydown)="onRowKey($event, at)" />
                      <span class="at" aria-hidden="true">{{ place >= 0 ? place + 1 : '' }}</span>
                      <label class="grow" [for]="'new-chain-' + one.number">
                        <span class="title">{{ one.title }}</span>
                        <span class="sub">
                          #{{ one.number }}
                          @if (place >= 0 && waits.length) {
                            <span class="waits"><app-icon name="alert" [size]="12" /> after {{ waits.join(', ') }}: not done, and not before it</span>
                          } @else if (one.after.length) {
                            · after {{ afterWords(one) }}
                          }
                        </span>
                      </label>
                      <span class="tools">
                        <button type="button" class="btn ghost small up" [disabled]="at === 0" [attr.aria-label]="'Move #' + one.number + ' up'" (click)="move(at, -1)">
                          <app-icon name="chevron-down" [size]="14" />
                        </button>
                        <button type="button" class="btn ghost small" [disabled]="last" [attr.aria-label]="'Move #' + one.number + ' down'" (click)="move(at, 1)">
                          <app-icon name="chevron-down" [size]="14" />
                        </button>
                      </span>
                    </li>
                  }
                </ol>
                <span class="hint">In the order each says it comes after another. Each step is told to do its issue as it says.</span>
              }
            </div>
          }
        </form>

        <footer class="foot">
          <span class="state" role="status">
            @if (error()) {
              <span class="error"><app-icon name="x-circle" [size]="13" /> {{ error() }}</span>
            } @else if (busy()) {
              <span>Starting its first step…</span>
            } @else if (milestone()) {
              <span class="keys"><kbd>⌘↵</kbd> start · <kbd>⌥↑</kbd><kbd>⌥↓</kbd> move a step</span>
            }
          </span>
          <button type="submit" form="new-chain-form" class="btn primary small" [disabled]="!canStart()">
            @if (busy()) {
              <span class="spin" aria-hidden="true"></span> Starting…
            } @else {
              <app-icon name="play" [size]="13" /> Start chain
            }
          </button>
        </footer>
      </div>
    </div>
  `,
  styles: `
    /* Over the whole app: no box of its own in the page it opens from. */
    :host { display: contents; }
    .backdrop { position: fixed; inset: 0; z-index: 60; display: flex; justify-content: center; align-items: flex-start; padding: 10vh var(--s3) var(--s3); background: var(--scrim); animation: fade var(--t) var(--ease); }
    .dialog { display: flex; flex-direction: column; width: 100%; max-width: 640px; max-height: 80vh; overflow: hidden; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); animation: rise var(--t) var(--ease-out); }
    .dialog:focus { outline: none; }
    .head { display: flex; align-items: center; gap: var(--s3); flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s4); border-bottom: 1px solid var(--border); }
    .head h2 { flex: 1; margin: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); }
    .form { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s4) var(--s4) var(--s1); }
    .lead { margin: 0 0 var(--s4); color: var(--muted); font-size: var(--fs-ui); line-height: 1.5; }
    .note { margin: 0 0 var(--s3); color: var(--muted); font-size: var(--fs-ui); line-height: 1.5; }
    .field select { width: 100%; }
    .label-row { display: flex; align-items: baseline; justify-content: space-between; gap: var(--s3); }
    .count { color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
    .hint { color: var(--faint); font-size: var(--fs-sm); line-height: 1.45; }
    .packages { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: var(--r); }
    .packages li { display: flex; align-items: flex-start; gap: var(--s2); padding: var(--s2) var(--s2) var(--s2) var(--s3); min-width: 0; }
    .packages li + li { border-top: 1px solid var(--border); }
    .packages input { flex: none; width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--accent); }
    .at { flex: none; width: 16px; padding-top: 1px; color: var(--faint); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; text-align: right; }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; cursor: pointer; }
    .title { font-size: var(--fs-ui); line-height: 1.4; color: var(--text); overflow-wrap: anywhere; }
    .off .title { color: var(--muted); }
    .sub { font: var(--fs-xs) var(--mono); color: var(--faint); }
    .waits { margin-left: 4px; font-family: var(--sans); color: var(--waiting); }
    .waits app-icon { margin-right: 2px; vertical-align: -2px; }
    .tools { display: flex; gap: 2px; flex: none; }
    .up app-icon { transform: rotate(180deg); }
    .foot { display: flex; align-items: center; gap: var(--s3); flex: none; min-height: 44px; padding: 6px var(--s2) 6px var(--s4); border-top: 1px solid var(--border); background: var(--surface-2); font-size: var(--fs-sm); color: var(--muted); }
    .state { flex: 1; min-width: 0; display: flex; justify-content: flex-end; text-align: right; }
    .state .error { display: inline-flex; align-items: flex-start; gap: 5px; color: var(--danger); overflow-wrap: anywhere; text-align: left; }
    .state .error app-icon { margin-top: 2px; flex: none; }
    .keys { display: inline-flex; align-items: center; gap: 4px; color: var(--faint); font-size: var(--fs-xs); }
    .foot .btn { flex: none; }
    .spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    @media (pointer: coarse) { .keys { display: none; } .backdrop { padding-top: 4vh; } .dialog { max-height: 90dvh; } }
  `,
})
export class NewChain {
  readonly projectId = input.required<string>();
  readonly closed = output<void>();
  /** The chain started, its first step on its way. */
  readonly started = output<Chain>();
  private readonly api = inject(Api);

  /** The project's GitHub: its milestones read, being read, or none to choose from (no GitHub, or none open). */
  protected readonly github = signal<'loading' | 'ready' | 'off'>('loading');
  protected readonly milestones = signal<GitHubMilestone[]>([]);
  protected readonly milestone = signal<GitHubMilestone | null>(null);
  /** The milestone's open issues, in the order the person put them. */
  protected readonly packages = signal<ChainPackage[]>([]);
  protected readonly picked = signal<ReadonlySet<number>>(new Set());
  protected readonly reading = signal(false);
  protected readonly bases = signal<string[]>([]);
  protected readonly base = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  /** The issues the chain does, in order. */
  protected readonly steps = computed(() => this.packages().filter((one) => this.picked().has(one.number)).map((one) => one.number));
  protected readonly canStart = computed(() => !this.busy() && !this.reading() && this.milestone() !== null && this.steps().length > 0 && this.base() !== '');
  /** Whether the person chose the branch: then a milestone chosen after does not change it. */
  private baseChosen = false;
  private gone = false;

  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  private readonly first = viewChild<ElementRef<HTMLSelectElement>>('first');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      this.dialog()?.nativeElement.focus();
      void this.load();
    });
  }

  private async load(): Promise<void> {
    const projectId = this.projectId();
    void this.api.branches(projectId).then(
      (list) => {
        this.bases.set(chainBases(list.branches));
        this.suggestBase();
      },
      () => undefined,
    );
    try {
      const github = await this.api.github(projectId);
      const open = github.enabled ? github.milestones.filter((one) => one.state === 'open') : [];
      this.milestones.set(open);
      this.github.set(open.length ? 'ready' : 'off');
      if (open.length && !this.gone) setTimeout(() => this.first()?.nativeElement.focus());
    } catch {
      this.github.set('off');
    }
  }

  protected async pick(value: string): Promise<void> {
    const milestone = this.milestones().find((one) => String(one.number) === value) ?? null;
    this.milestone.set(milestone);
    this.packages.set([]);
    this.picked.set(new Set());
    this.error.set('');
    if (milestone === null) return;
    this.suggestBase();
    this.reading.set(true);
    try {
      const read = await this.api.chainPackages(this.projectId(), milestone.number);
      // Another milestone was chosen meanwhile.
      if (this.gone || this.milestone()?.number !== milestone.number) return;
      this.packages.set(read.packages);
      this.picked.set(new Set(read.packages.filter((one) => one.picked).map((one) => one.number)));
    } catch (error) {
      if (!this.gone && this.milestone()?.number === milestone.number) this.error.set((error as Error).message);
    } finally {
      if (this.milestone()?.number === milestone.number) this.reading.set(false);
    }
  }

  private suggestBase(): void {
    const milestone = this.milestone();
    if (milestone !== null && !this.baseChosen) this.base.set(baseFor(this.bases(), milestone.title));
  }

  protected chooseBase(name: string): void {
    this.baseChosen = true;
    this.base.set(name);
  }

  protected waiting(number: number): string[] {
    return waitsOn(this.packages(), this.steps(), number);
  }

  protected afterWords(one: ChainPackage): string {
    return one.after.map((before) => (before.open ? before.name : `${before.name} (done)`)).join(', ');
  }

  protected toggle(number: number): void {
    this.picked.update((picked) => {
      const next = new Set(picked);
      if (!next.delete(number)) next.add(number);
      return next;
    });
  }

  protected move(at: number, by: -1 | 1): void {
    const packages = [...this.packages()];
    const [moved] = packages.splice(at, 1);
    if (moved === undefined || at + by < 0 || at + by > packages.length) return;
    packages.splice(at + by, 0, moved);
    this.packages.set(packages);
  }

  /** Alt+↑/↓ on a step moves it, and it keeps the focus. */
  protected onRowKey(event: KeyboardEvent, at: number): void {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const number = this.packages()[at]?.number;
    this.move(at, event.key === 'ArrowUp' ? -1 : 1);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>(`#new-chain-${number}`)?.focus());
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      void this.start();
    }
  }

  protected async start(): Promise<void> {
    const milestone = this.milestone();
    if (!this.canStart() || milestone === null) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const chain = await this.api.runChain(this.projectId(), { milestone: milestone.number, issues: this.steps(), base: this.base() });
      this.started.emit(chain);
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
