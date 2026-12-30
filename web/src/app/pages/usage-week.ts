import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import type { UsageHour } from '../api';
import { type Measure, said, weekOf } from './usage-model';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** When turns start: the hours of the week, darker where there was more. A cell pointed at or tapped is read out above. */
@Component({
  selector: 'app-usage-week',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="readout" aria-live="polite">{{ readout() }}</div>
    <div class="week" role="img" [attr.aria-label]="'Hours of the week. ' + busiest()" (pointerleave)="at.set(null)">
      @for (row of week(); track $index; let day = $index) {
        <span class="name">{{ days[day].slice(0, 3) }}</span>
        @for (cell of row; track $index; let hour = $index) {
          <span class="cell" [attr.data-level]="cell.level" [class.on]="at()?.day === day && at()?.hour === hour" (pointerenter)="at.set({ day, hour })" (pointerdown)="at.set({ day, hour })"></span>
        }
      }
      <span></span>
      @for (hour of [0, 6, 12, 18]; track hour) {
        <span class="hour">{{ clock(hour) }}</span>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    .readout { min-height: 18px; margin-bottom: var(--s3); font-size: var(--fs-sm); color: var(--muted); }
    .week { display: grid; grid-template-columns: 34px repeat(24, minmax(0, 1fr)); font-size: var(--fs-xs); color: var(--faint); }
    .name { align-self: center; }
    /* The border is the gap between cells, so a pointer never falls between two. */
    .cell { height: 22px; border: 1px solid var(--surface); border-radius: 4px; background: var(--surface-2); }
    .cell[data-level='1'] { background: color-mix(in oklab, var(--accent) 28%, var(--surface-2)); }
    .cell[data-level='2'] { background: color-mix(in oklab, var(--accent) 52%, var(--surface-2)); }
    .cell[data-level='3'] { background: color-mix(in oklab, var(--accent) 76%, var(--surface-2)); }
    .cell[data-level='4'] { background: var(--accent); }
    .cell.on { border-color: var(--text-strong); }
    .hour { grid-column: span 6; padding-top: 4px; font-variant-numeric: tabular-nums; }
  `,
})
export class UsageWeek {
  readonly hours = input.required<UsageHour[]>();
  readonly measure = input.required<Measure>();
  protected readonly days = DAYS;
  protected readonly week = computed(() => weekOf(this.hours(), this.measure()));
  protected readonly at = linkedSignal<unknown, { day: number; hour: number } | null>({ source: this.week, computation: () => null });
  protected readonly busiest = computed(() => {
    const cells = this.week().flatMap((row, day) => row.map((cell, hour) => ({ day, hour, value: cell.value })));
    const most = cells.reduce((a, b) => (b.value > a.value ? b : a));
    return most.value === 0 ? 'No turns' : `Busiest: ${this.tell(most.day, most.hour)}`;
  });
  protected readonly readout = computed(() => {
    const at = this.at();
    return at === null ? this.busiest() : this.tell(at.day, at.hour);
  });

  protected clock(hour: number): string {
    return `${String(hour).padStart(2, '0')}:00`;
  }

  private tell(day: number, hour: number): string {
    const value = this.week()[day]?.[hour]?.value ?? 0;
    const measure = this.measure();
    const unit = measure === 'outputTokens' ? ' output tokens' : measure === 'turns' ? (value === 1 ? ' turn' : ' turns') : '';
    return `${DAYS[day]} ${this.clock(hour)} to ${this.clock((hour + 1) % 24)}, ${said(measure, value)}${unit}`;
  }
}
