import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Usage } from '../api';
import { tokens } from '../format';

/** How much of its context window a chat has used: a bar and its percentage. Nothing until its Claude said so. */
@Component({
  selector: 'app-context-meter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (context(); as used) {
      <span class="ctx" [title]="used.title" role="meter" [attr.aria-valuenow]="used.percent" aria-valuemin="0" aria-valuemax="100" aria-label="Context used">
        @if (labelled()) {
          <span class="label">Context</span>
        }
        <span class="meter" [class.hot]="used.percent >= 80"><span [style.width.%]="used.percent"></span></span>
        <span class="percent">{{ used.percent }}%</span>
      </span>
    }
  `,
  styles: `
    :host { display: contents; }
    .ctx { flex: none; display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-sm); color: var(--muted); }
    .meter { display: var(--meter-display, block); width: var(--meter-width, 56px); height: 5px; }
    .label { color: var(--faint); }
    .percent { font-variant-numeric: tabular-nums; min-width: var(--percent-width, 28px); }
  `,
})
export class ContextMeter {
  readonly usage = input<Usage | undefined>();
  /** Whether it says what it measures, where there is room. */
  readonly labelled = input(false);

  protected readonly context = computed(() => {
    const context = this.usage()?.context;
    if (context?.percent === undefined) return null;
    const used = context.tokens === undefined ? '' : `${tokens(context.tokens)} of `;
    return { percent: Math.round(context.percent), title: `Context: ${used}${tokens(context.window)} tokens` };
  });
}
