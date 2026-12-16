import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal } from '@angular/core';
import type { Answer } from '../api';
import { isShow, type Item, type ToolItem } from '../chat-model';
import { Icon, type IconName } from '../icon';
import { isWriting } from '../keys';
import { Markdown } from '../markdown';
import { ShowCard } from './show-card';

type PlanItem = Extract<Item, { kind: 'plan' }>;

/** A plan longer than this many characters is folded until the person opens it whole. */
const FOLD_AT = 1200;

/** The plan's title, its first heading, and the rest of it to show below: a plan without a heading is "Claude's plan". */
export function titled(plan: string): { title: string; body: string } {
  const lines = plan.split('\n');
  const at = lines.findIndex((line) => line.trim() !== '');
  const heading = at === -1 ? null : /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(lines[at]);
  if (heading === null) return { title: "Claude's plan", body: plan.trim() };
  return { title: heading[1], body: lines.slice(at + 1).join('\n').trim() };
}

/** How a plan's request ended, in words, with its mark: approved, sent back (with the note), or where it was answered. */
export function outcomeOf(item: Pick<PlanItem, 'ask' | 'done' | 'failed' | 'note'> & { auto?: boolean }): { label: string; icon: IconName; back: boolean } {
  if (item.ask === 'allowed') return { label: item.auto ? 'Approved for the chain, as written' : 'Approved', icon: 'check-circle', back: false };
  if (item.ask === 'denied') return { label: item.note ? 'Sent back to planning:' : 'Sent back to planning', icon: 'x-circle', back: true };
  if (!item.done) {
    if (item.ask === 'ended') return { label: 'Ended without an answer', icon: 'x-circle', back: false };
    const where =
      item.ask === null ? 'Waiting for your answer in the terminal'
      : item.ask === 'expired' ? 'No answer in time, left to the terminal'
      : item.ask === 'left' ? 'The app restarted: answer it in the terminal'
      : 'Answered in the terminal';
    return { label: where, icon: 'terminal', back: false };
  }
  return item.failed ? { label: 'Sent back to planning in the terminal', icon: 'x-circle', back: true } : { label: 'Approved in the terminal', icon: 'check-circle', back: false };
}

/**
 * Claude's plan, put to the person as it leaves plan mode (ExitPlanMode): the plan, what Claude showed on the map
 * while planning (each step shows it again), and the answer. Approve lets Claude start; Keep planning sends it back,
 * with a note for Claude if the person writes one. The terminal's dialog asks too: whichever is answered first counts.
 *
 * With `keys`, Y approves and N opens the note (Enter sends it back, Escape cancels).
 */
@Component({
  selector: 'app-plan-card',
  imports: [Icon, Markdown, ShowCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <section class="card" [class.settled]="item().ask !== 'open'" [attr.aria-label]="'Plan: ' + parts().title">
      <div class="head">
        <span class="tile"><app-icon name="list" [size]="15" /></span>
        <span class="grow">
          <span class="kicker">{{ item().ask === 'open' ? 'Plan to approve' : 'Plan' }}</span>
          <span class="title">{{ parts().title }}</span>
        </span>
      </div>

      @if (parts().body) {
        <div class="plan" [class.folded]="folded()">
          <app-markdown [text]="parts().body" />
        </div>
        @if (foldable()) {
          <button type="button" class="link more" (click)="whole.set(!whole())" [attr.aria-expanded]="!folded()">
            <app-icon [name]="folded() ? 'chevron-down' : 'chevron-right'" [size]="12" [stroke]="2.2" />
            {{ folded() ? 'Show the whole plan' : 'Fold the plan' }}
          </button>
        }
      }

      <div class="walk">
        <div class="walk-head">Shown on the schema while planning</div>
        @for (step of item().steps; track step.key) {
          <app-show-card [item]="step" [surface]="surfaceOf(step)" [projectId]="projectId()" />
        } @empty {
          <p class="none"><app-icon name="info" [size]="13" /> Not walked on the schema.</p>
        }
      </div>

      @if (item().ask === 'open') {
        @if (noting()) {
          <div class="note-row">
            <input
              class="field"
              data-plan-note
              placeholder="What should Claude plan further? (optional)"
              aria-label="What should Claude plan further?"
              [value]="note()"
              (input)="note.set($any($event.target).value)"
            />
            <button type="button" class="btn primary" (click)="sendBack()" [disabled]="sending()">
              Send back
              @if (keys()) {
                <kbd>↵</kbd>
              }
            </button>
            <button type="button" class="btn ghost" (click)="noting.set(false)">Cancel</button>
          </div>
        } @else {
          <div class="buttons">
            <button type="button" class="btn primary" (click)="approve()" [disabled]="sending()">
              Approve
              @if (keys()) {
                <kbd>Y</kbd>
              }
            </button>
            <button type="button" class="btn" (click)="keepPlanning()" [disabled]="sending()">
              Keep planning
              @if (keys()) {
                <kbd>N</kbd>
              }
            </button>
            <span class="also">The terminal asks too: whichever is answered first counts.</span>
          </div>
        }
        @if (error()) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> Couldn't answer: {{ error() }}</p>
        }
      } @else {
        <div class="outcome" [class.back]="outcome().back" role="status">
          <app-icon [name]="outcome().icon" [size]="14" />
          <span>{{ outcome().label }}</span>
          @if (item().note) {
            <q class="said">{{ item().note }}</q>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .card { border: 1px solid var(--border-strong); border-radius: var(--r-lg); padding: var(--s4); background: var(--surface); font-size: var(--fs-md); line-height: 1.5; box-shadow: var(--shadow-sm); animation: rise var(--t) var(--ease-out); }
    .card.settled { border-color: var(--border); box-shadow: none; }
    .head { display: flex; align-items: flex-start; gap: var(--s3); }
    .tile { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 30px; height: 30px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--waiting); }
    .settled .tile { color: var(--muted); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; min-height: 30px; }
    .kicker { font-size: var(--fs-sm); color: var(--muted); }
    .title { color: var(--text-strong); font-weight: 620; overflow-wrap: anywhere; }
    .plan { margin-top: var(--s3); padding-top: var(--s3); border-top: 1px solid var(--border); }
    .plan.folded { max-height: 18rem; overflow: hidden; }
    .link { display: inline-flex; align-items: center; gap: 4px; margin-top: var(--s2); padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--fs-sm); font-weight: 550; cursor: pointer; }
    .link:hover { text-decoration: underline; text-underline-offset: 2px; }
    .walk { display: flex; flex-direction: column; gap: 6px; margin-top: var(--s3); padding-top: var(--s3); border-top: 1px solid var(--border); }
    .walk-head { font-size: var(--fs-sm); color: var(--muted); }
    .none { display: flex; align-items: center; gap: 6px; margin: 0; font-size: var(--fs-sm); color: var(--faint); }
    .buttons, .note-row { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s4); align-items: center; }
    .also { font-size: var(--fs-sm); color: var(--faint); }
    .note-row .field { flex: 1 1 16rem; min-width: 0; }
    .error { display: flex; align-items: center; gap: 6px; margin: var(--s2) 0 0; font-size: var(--fs-sm); color: var(--danger); }
    .outcome { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .outcome app-icon { color: var(--idle); }
    .outcome.back app-icon { color: var(--danger); }
    .said { color: var(--text); overflow-wrap: anywhere; }
  `,
})
export class PlanCard {
  readonly item = input.required<PlanItem>();
  readonly projectId = input('');
  /** Whether Y and N answer it: the newest open request, on a keyboard. */
  readonly keys = input(false);
  readonly answer = output<Answer>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The person opened the plan whole. */
  protected readonly whole = signal(false);
  /** Keep planning is open: the note for Claude is being written. */
  protected readonly noting = signal(false);
  protected readonly note = signal('');
  /** An answer is on its way: the buttons rest, so one click is one answer. */
  protected readonly sending = signal(false);
  /** Why the last answer did not go through, from the page. */
  readonly error = input('');

  protected readonly parts = computed(() => titled(this.item().plan));
  protected readonly foldable = computed(() => this.parts().body.length > FOLD_AT || this.item().ask !== 'open');
  protected readonly folded = computed(() => this.foldable() && !this.whole());
  protected readonly outcome = computed(() => outcomeOf(this.item()));

  protected surfaceOf(step: ToolItem) {
    return isShow(step.tool) ?? 'map';
  }

  protected approve(): void {
    this.give({ allow: true });
  }

  protected keepPlanning(): void {
    this.noting.set(true);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('[data-plan-note]')?.focus());
  }

  protected sendBack(): void {
    const note = this.note().trim();
    this.give({ allow: false, ...(note ? { message: note } : {}) });
  }

  private give(answer: Answer): void {
    if (this.sending()) return;
    this.sending.set(true);
    setTimeout(() => this.sending.set(false), 3000);
    this.answer.emit(answer);
  }

  protected onKey(event: KeyboardEvent): void {
    if (!this.keys() || this.item().ask !== 'open' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.dataset['planNote'] !== undefined) {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.sendBack();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.noting.set(false);
      }
      return;
    }
    if (isWriting(target) || this.noting()) return;
    const key = event.key.toLowerCase();
    if (key === 'y') {
      event.preventDefault();
      this.approve();
    } else if (key === 'n') {
      event.preventDefault();
      this.keepPlanning();
    }
  }
}
