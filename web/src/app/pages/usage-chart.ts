import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { type Column, FAMILIES, type Measure, MEASURES, said, ticks } from './usage-model';

/** A column a day, stacked by model family. Pointing at a day, tapping it or the arrow keys read it out. */
@Component({
  selector: 'app-usage-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      @for (family of families(); track family) {
        <span><i class="swatch" [attr.data-family]="family"></i>{{ family }}</span>
      }
    </div>
    <div class="chart">
      <div class="scale" aria-hidden="true">
        @for (tick of scale(); track tick) {
          <span [style.bottom.%]="(tick / top()) * 100">{{ said(measure(), tick) }}</span>
        }
      </div>
      <div
        class="plot"
        [class.tight]="columns().length > 45"
        tabindex="0"
        role="slider"
        [attr.aria-label]="name() + ' per day'"
        aria-valuemin="1"
        [attr.aria-valuemax]="columns().length"
        [attr.aria-valuenow]="(at() ?? columns().length - 1) + 1"
        [attr.aria-valuetext]="spoken()"
        (pointermove)="point($event)"
        (pointerdown)="point($event)"
        (pointerleave)="leave($event)"
        (focus)="focused()"
        (blur)="at.set(null)"
        (keydown)="key($event)"
      >
        @for (tick of scale(); track tick) {
          <span class="line" [style.bottom.%]="(tick / top()) * 100"></span>
        }
        @for (column of columns(); track column.date; let index = $index) {
          <div class="day" [class.on]="at() === index">
            <div class="stack" [style.height.%]="(column.total / top()) * 100">
              @for (part of column.parts; track part.family) {
                <span [attr.data-family]="part.family" [style.flex-grow]="part.value / column.total"></span>
              }
            </div>
          </div>
        }
        @if (shown(); as column) {
          <div class="tip" [style.left.%]="tipAt()" [style.transform]="'translateX(-' + tipAt() + '%)'">
            <div class="when">{{ dateName(column.date) }}</div>
            <div class="all">{{ said(measure(), column.total) }}</div>
            @for (part of stacked(column); track part.family) {
              <div class="part"><i class="key" [attr.data-family]="part.family"></i><b>{{ said(measure(), part.value) }}</b> {{ part.family }}</div>
            }
          </div>
        }
      </div>
      <div class="dates" aria-hidden="true">
        @for (label of labels(); track label.at) {
          <span [style.left.%]="label.at" [class.end]="label.last">{{ label.text }}</span>
        }
      </div>
    </div>
  `,
  styles: `
    :host { display: block; }
    .legend { display: flex; flex-wrap: wrap; gap: var(--s1) var(--s4); min-height: 18px; margin-bottom: var(--s4); font-size: var(--fs-sm); color: var(--muted); }
    .legend span { display: inline-flex; align-items: center; gap: 6px; }
    .swatch { width: 10px; height: 10px; border-radius: 3px; }
    .chart { display: grid; grid-template-columns: auto 1fr; column-gap: var(--s2); }
    .scale { position: relative; min-width: 44px; font-size: var(--fs-xs); color: var(--faint); font-variant-numeric: tabular-nums; }
    .scale span { position: absolute; right: 0; transform: translateY(50%); white-space: nowrap; }
    .plot { position: relative; display: flex; height: 200px; border-bottom: 1px solid var(--border-strong); outline: none; touch-action: pan-y; border-radius: 2px; }
    .plot:focus-visible { box-shadow: 0 0 0 1px var(--accent); }
    .line { position: absolute; inset-inline: 0; height: 1px; background: var(--border); }
    .day { position: relative; flex: 1 1 0; min-width: 0; display: flex; align-items: flex-end; justify-content: center; padding-inline: 1px; }
    .tight .day { padding-inline: 0.5px; }
    .day.on { background: var(--surface-2); }
    .stack { width: 100%; max-width: 24px; display: flex; flex-direction: column-reverse; gap: 2px; }
    .stack span { flex: 0 1 0; min-height: 0; }
    .stack span:last-child { border-radius: 4px 4px 0 0; }
    .tight .stack { gap: 1px; }
    .tight .stack span:last-child { border-radius: 2px 2px 0 0; }
    .dates { grid-column: 2; position: relative; height: 22px; font-size: var(--fs-xs); color: var(--faint); font-variant-numeric: tabular-nums; }
    .dates span { position: absolute; top: 6px; transform: translateX(-50%); white-space: nowrap; }
    .dates .end { transform: translateX(-100%); left: 100% !important; }
    .tip { position: absolute; bottom: calc(100% - 40px); z-index: 2; min-width: 120px; padding: var(--s2) var(--s3); border-radius: var(--r); background: var(--surface); box-shadow: var(--shadow-md); pointer-events: none; font-size: var(--fs-sm); color: var(--muted); white-space: nowrap; }
    .when { font-size: var(--fs-xs); }
    .all { font-size: var(--fs-md); font-weight: 650; color: var(--text-strong); }
    .part { display: flex; align-items: center; gap: 6px; }
    .part b { color: var(--text-strong); font-weight: 600; }
    .key { width: 10px; height: 3px; border-radius: 2px; }
  `,
})
export class UsageChart {
  readonly columns = input.required<Column[]>();
  readonly measure = input.required<Measure>();
  protected readonly said = said;
  /** The day read out; none again when the days or what they count change. */
  protected readonly at = linkedSignal<Column[], number | null>({ source: this.columns, computation: () => null });
  protected readonly shown = computed(() => this.columns()[this.at() ?? -1]);
  protected readonly name = computed(() => MEASURES.find((one) => one.id === this.measure())?.of ?? '');
  protected readonly scale = computed(() => ticks(Math.max(0, ...this.columns().map((column) => column.total)), this.measure()));
  protected readonly top = computed(() => this.scale().at(-1) ?? 1);
  protected readonly families = computed(() => {
    const there = new Set(this.columns().flatMap((column) => column.parts.map((part) => part.family)));
    return FAMILIES.filter((family) => there.has(family));
  });
  protected readonly tipAt = computed(() => (((this.at() ?? 0) + 0.5) / this.columns().length) * 100);
  protected readonly labels = computed(() => {
    const columns = this.columns();
    const every = Math.max(1, Math.ceil(columns.length / (columns.length > 7 ? 5 : 7)));
    return columns.flatMap((column, index) => {
      const back = columns.length - 1 - index;
      if (back % every !== 0) return [];
      return [{ at: ((index + 0.5) / columns.length) * 100, text: back === 0 ? 'Today' : shortDate(column.date), last: back === 0 && every > 1 }];
    });
  });
  protected readonly spoken = computed(() => {
    const column = this.shown() ?? this.columns().at(-1);
    if (column === undefined) return '';
    const parts = column.parts.map((part) => `${part.family} ${said(this.measure(), part.value)}`);
    return `${this.dateName(column.date)}: ${[said(this.measure(), column.total), ...parts].join(', ')}`;
  });

  protected point(event: PointerEvent): void {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const count = this.columns().length;
    this.at.set(Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * count))));
  }

  /** A finger lifted leaves the day read out; a mouse gone does not. */
  protected leave(event: PointerEvent): void {
    if (event.pointerType === 'mouse') this.at.set(null);
  }

  protected focused(): void {
    if (this.at() === null) this.at.set(this.columns().length - 1);
  }

  protected key(event: KeyboardEvent): void {
    const last = this.columns().length - 1;
    const at = this.at() ?? last;
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
    if (to === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    this.at.set(Math.min(last, Math.max(0, to)));
  }

  /** The parts as the column stacks them, from the top. */
  protected stacked(column: Column): Column['parts'] {
    return [...column.parts].reverse();
  }

  protected dateName(date: string): string {
    return dayOf(date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  }
}

/** A day of the hub's as this device's date, at noon so no time zone moves it. */
function dayOf(date: string): Date {
  return new Date(`${date}T12:00:00`);
}

export function shortDate(date: string): string {
  return dayOf(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
