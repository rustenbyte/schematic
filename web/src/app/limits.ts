import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Live } from './live';
import { limitLabel, until } from './format';

/** The subscription's limit windows, small, for a top bar; a tap opens Usage. */
@Component({
  selector: 'app-limits',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="limits" routerLink="/usage" aria-label="Usage">
      @for (limit of shown(); track limit.kind) {
        <span class="limit" [title]="label(limit) + (limit.resetsAt ? ', resets in ' + resets(limit.resetsAt) : '')">
          <span class="name">{{ limit.kind === 'five_hour' ? '5h' : limit.kind === 'seven_day' ? '7d' : limit.kind }}</span>
          <span class="meter" [class.hot]="limit.percentUsed >= 80"><span [style.width.%]="limit.percentUsed"></span></span>
          <span class="pct">{{ limit.percentUsed }}%</span>
        </span>
      } @empty {
        <span class="name">Usage</span>
      }
    </a>
  `,
  styles: `
    .limits { display: flex; gap: 10px; align-items: center; text-decoration: none; color: var(--muted); font-size: 11px; padding: 4px 6px; }
    .limit { display: grid; grid-template-columns: auto 34px auto; align-items: center; gap: 4px; }
    .pct { font-variant-numeric: tabular-nums; }
  `,
})
export class Limits {
  private readonly live = inject(Live);
  protected readonly shown = computed(() => this.live.limits()?.rateLimits ?? []);
  protected readonly label = limitLabel;
  protected readonly resets = until;
}
