import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Live } from './live';
import { limitLabel, until } from './format';

/** The subscription's limit windows, small: a row each in the sidebar, side by side in a top bar. A tap opens Usage. */
@Component({
  selector: 'app-limits',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="limits" [class.stacked]="stacked()" routerLink="/usage" [attr.aria-label]="ariaLabel()">
      @for (limit of shown(); track limit.kind) {
        <span class="limit" [title]="label(limit) + (limit.resetsAt ? ', resets in ' + resets(limit.resetsAt) : '')">
          <span class="name">{{ short(limit.kind) }}</span>
          <span class="meter" [class.hot]="limit.percentUsed >= 80"><span [style.width.%]="limit.percentUsed"></span></span>
          <span class="pct">{{ limit.percentUsed }}%</span>
          @if (stacked() && limit.resetsAt) {
            <span class="reset">{{ resets(limit.resetsAt) }}</span>
          }
        </span>
      } @empty {
        @if (stacked()) {
          <span class="none">Limits show after a chat's first answer</span>
        } @else {
          <span class="limit"><span class="name">Usage</span></span>
        }
      }
    </a>
  `,
  styles: `
    .limits { display: flex; gap: var(--s3); align-items: center; padding: var(--s1) var(--s2); border-radius: var(--r); text-decoration: none; color: var(--muted); font-size: var(--fs-xs); transition: background-color var(--t-fast) var(--ease); }
    .limits:hover { background: var(--surface-2); }
    .limit { display: grid; grid-template-columns: auto 32px auto; align-items: center; gap: 6px; }
    .name { font-weight: 600; color: var(--faint); }
    .pct { font-variant-numeric: tabular-nums; color: var(--text); }
    .stacked { flex-direction: column; align-items: stretch; gap: 6px; padding: var(--s2) 10px; }
    .stacked .limit { grid-template-columns: 22px 1fr 34px auto; gap: var(--s2); }
    .stacked .pct { text-align: right; }
    .reset { color: var(--faint); font-variant-numeric: tabular-nums; min-width: 52px; text-align: right; }
    .meter { height: 4px; }
    .none { color: var(--faint); }
  `,
})
export class Limits {
  private readonly live = inject(Live);
  /** One limit a row, with its reset time. */
  readonly stacked = input(false);
  protected readonly shown = computed(() => this.live.limits()?.rateLimits ?? []);
  protected readonly label = limitLabel;
  protected readonly resets = until;
  protected readonly ariaLabel = computed(() => {
    const parts = this.shown().map((limit) => `${limitLabel(limit)} ${limit.percentUsed}% used`);
    // With nothing to show, the link's own text names it.
    return parts.length ? `Usage: ${parts.join(', ')}` : null;
  });

  protected short(kind: string): string {
    return kind === 'five_hour' ? '5h' : kind === 'seven_day' ? '7d' : kind;
  }
}
