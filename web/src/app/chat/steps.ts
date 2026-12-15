import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { Steps } from '../chat-model';
import { Icon } from '../icon';

/** A run of a turn's steps, folded into one line that says what they did. It unfolds them in place. */
@Component({
  selector: 'app-steps',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      [class.open]="steps().open"
      [class.live]="steps().live"
      [attr.aria-expanded]="steps().open"
      [title]="steps().open ? 'Fold these steps away' : 'Show these steps'"
      (click)="toggled.emit()"
    >
      @if (steps().live) {
        <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
      } @else {
        <app-icon name="list" [size]="13" />
      }
      <span class="sum">{{ steps().live ? 'Working · ' : '' }}{{ steps().summary }}</span>
      <app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" />
    </button>
  `,
  styles: `
    :host { display: flex; min-width: 0; }
    button { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 26px; padding: 2px var(--s2) 2px 6px; margin-left: -6px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font-size: var(--fs-ui); line-height: 1.5; text-align: left; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    button:hover { background: var(--surface-2); color: var(--text); }
    .live { color: var(--text); }
    app-icon { flex: none; }
    .sum { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .chev { color: var(--faint); transition: transform var(--t) var(--ease); }
    .open .chev { transform: rotate(90deg); }
    .dots { display: inline-flex; gap: 3px; margin: 0 2px; }
    .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); animation: blink 1.2s infinite ease-in-out both; }
    .dots i:nth-child(2) { animation-delay: 0.15s; }
    .dots i:nth-child(3) { animation-delay: 0.3s; }
    @keyframes blink { 0%, 80%, 100% { opacity: 0.25; transform: scale(0.8); } 40% { opacity: 1; transform: scale(1); } }
  `,
})
export class StepsLine {
  readonly steps = input.required<Steps>();
  readonly toggled = output<void>();
}
