import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { Icon } from '../icon';
import type { RailRow } from './chain-order';

/** Between two lanes, and from the edge to the first, in pixels. */
const LANE = 14;
const EDGE = 6;

/** How many of a chain's steps can run at the same time: what the hub takes. */
export const AT_ONCE = [1, 2, 3, 4, 5, 6];

/** One row of the rail beside a chain's steps (`railOf`): its step's dot, and the lines from what it comes after. */
@Component({
  selector: 'app-chain-rail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg aria-hidden="true">
      @for (lane of row().past; track lane) {
        <line [attr.x1]="x(lane)" y1="0" [attr.x2]="x(lane)" y2="100%" />
      }
      @for (path of into(); track path) {
        <path [attr.d]="path" />
      }
      @if (row().down) {
        <line [attr.x1]="x(row().node!)" [attr.y1]="dotAt()" [attr.x2]="x(row().node!)" y2="100%" />
      }
    </svg>
    @if (row().node !== null) {
      <span class="dot" [class]="dot()" [class.none]="!dot()" [style.left.px]="x(row().node!) - 4" [style.top.px]="dotAt() - 4"></span>
    }
  `,
  styles: `
    /* As high as its row, its padding and the line above it included. */
    :host { position: relative; flex: none; align-self: stretch; margin-block: calc(-1px - var(--s2)) calc(-1 * var(--s2)); }
    /* A hair more than its row: rows of a broken height leave no gap in a line. */
    svg { position: absolute; top: 0; left: 0; width: 100%; height: calc(100% + 1px); overflow: visible; fill: none; stroke: var(--border-strong); stroke-width: 1.5; }
    .dot { position: absolute; }
    .dot.none { background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--faint); }
  `,
  host: { '[style.width.px]': 'width()' },
})
export class ChainRail {
  readonly row = input.required<RailRow>();
  /** How many lanes the whole rail has. */
  readonly lanes = input.required<number>();
  /** The dot's state, as the app's dots have it; none for a step that waits. */
  readonly dot = input('');
  /** How far the dot is from the top of its row, in pixels: at its first line of text. */
  readonly dotAt = input(19);
  protected readonly width = computed(() => 2 * EDGE + LANE * Math.max(0, this.lanes() - 1));
  /** From each lane that comes in, at the top, to the dot: straight down its own, or bending over from another. */
  protected readonly into = computed(() => {
    const { node, into } = this.row();
    const to = this.x(node ?? 0);
    const down = this.dotAt();
    return into.map((lane) => (lane === node ? `M${to} 0V${down}` : `M${this.x(lane)} 0C${this.x(lane)} ${down * 0.7} ${to} ${down * 0.3} ${to} ${down}`));
  });

  protected x(lane: number): number {
    return EDGE + LANE * lane;
  }
}

/** A step another can come after, as it is offered: chosen, or there already through a step chosen. */
export type Before = { number: number; label: string; title: string; chosen: boolean; through: boolean };

/** What a step comes after, in words; a click opens the steps before it, to choose from. */
@Component({
  selector: 'app-comes-after',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (steps().length) {
      <button type="button" class="said" [attr.aria-expanded]="open()" [attr.aria-label]="name() + ' ' + words() + ': change'" (click)="open.set(!open())">
        {{ words() }} <app-icon name="chevron-down" [size]="12" />
      </button>
      @if (open()) {
        <div class="choices" role="group" [attr.aria-label]="name() + ' starts after'">
          @for (step of steps(); track step.number) {
            <button
              type="button"
              [class.on]="step.chosen"
              [attr.aria-pressed]="step.chosen || step.through"
              [disabled]="step.through"
              [title]="step.through ? step.title + ': comes before it already, through a step chosen here' : step.title"
              (click)="toggled.emit(step.number)"
            >
              @if (step.chosen || step.through) {
                <app-icon name="check" [size]="12" />
              }
              <span class="ellipsis">{{ step.label }}</span>
            </button>
          }
        </div>
      }
    } @else {
      <span class="said">{{ words() }}</span>
    }
  `,
  styles: `
    /* No box of its own: the words stay in the line they are put in, and the choices take a line below it. */
    :host { display: contents; font-size: var(--fs-sm); color: var(--muted); }
    .said { display: inline-flex; align-items: center; gap: 3px; width: fit-content; min-width: 0; max-width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; }
    button.said { cursor: pointer; border-radius: 3px; }
    button.said:hover { color: var(--text); }
    button.said:focus-visible, .choices button:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .said app-icon { flex: none; color: var(--faint); }
    .said[aria-expanded='true'] app-icon { transform: rotate(180deg); }
    .choices { display: flex; flex: 1 0 100%; flex-wrap: wrap; gap: var(--s1); padding: var(--s2) 0 var(--s1); }
    .choices button { display: inline-flex; align-items: center; gap: 4px; max-width: min(100%, 260px); height: 26px; padding: 0 var(--s2); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--surface); color: var(--muted); font: inherit; cursor: pointer; }
    .choices button:hover:not(:disabled) { border-color: var(--border-strong); color: var(--text); }
    .choices button.on { background: var(--surface-2); border-color: var(--border-strong); color: var(--text-strong); }
    .choices button:disabled { cursor: default; background: none; color: var(--faint); }
    @media (pointer: coarse) { .said { min-height: 28px; } .choices button { height: 34px; } }
  `,
})
export class ComesAfter {
  /** The step, as it is named to who does not see it: "Step 3". */
  readonly name = input.required<string>();
  /** What it comes after, in words: "after 1 and 2", "starts at once". */
  readonly words = input.required<string>();
  /** The steps it can come after: those before it. */
  readonly steps = input.required<Before[]>();
  readonly toggled = output<number>();
  protected readonly open = signal(false);
}
