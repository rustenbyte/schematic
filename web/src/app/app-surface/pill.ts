import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { Layout } from '../layout';

export type Size = { width: number; height: number };
/** Where the pill is kept: how far along the room it has to move in, from 0 (left, top) to 1 (right, bottom). */
export type Kept = { x: number; y: number };

/** The room the pill keeps to the window's edges, and the card to the pill, in px. */
const EDGE = 12;
const GAP = 8;
/** How wide the card at the pill is, where the window has it. */
const CARD = 440;
/** How far the pill must move before it is dragged rather than clicked, in px. */
const SLOP = 6;
/** At the foot of the window, in the middle, until it is moved. */
export const AT_FIRST: Kept = { x: 0.5, y: 1 };

export function pillKey(projectId: string): string {
  return `ci.pill.${projectId}`;
}

function between(value: number, least: number, most: number): number {
  return Math.max(least, Math.min(value, most));
}

/**
 * Where the pill goes, in px from the room's left and top: at its place in the room as it is now, so it stays in a
 * window made smaller, and moved along only as far as it must to be clear of what covers the room's right side.
 */
export function pillPlace(kept: Kept, room: Size, pill: Size, covered = 0): { left: number; top: number } {
  const left = EDGE + kept.x * Math.max(0, room.width - pill.width - 2 * EDGE);
  const top = EDGE + kept.y * Math.max(0, room.height - pill.height - 2 * EDGE);
  return { left: Math.round(Math.max(EDGE, Math.min(left, room.width - covered - pill.width - EDGE))), top: Math.round(top) };
}

/** The place to keep of a pill let go at `left` and `top`: never past the room's edges. */
export function keptPlace(left: number, top: number, room: Size, pill: Size): Kept {
  const along = (at: number, free: number) => (free <= 0 ? 0.5 : between((at - EDGE) / free, 0, 1));
  return { x: along(left, room.width - pill.width - 2 * EDGE), y: along(top, room.height - pill.height - 2 * EDGE) };
}

/** The place kept for a project's app, checked; where it starts when none is. */
export function readKept(value: string | null): Kept {
  try {
    const { x, y } = JSON.parse(value ?? '') as Partial<Kept>;
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) return { x: between(x, 0, 1), y: between(y, 0, 1) };
  } catch {
    // Not kept yet, or not by this app.
  }
  return AT_FIRST;
}

/**
 * The pill over an app in full screen: the page puts the controls in it, and a card at it (`[pillCard]`) while one is
 * open. It is dragged anywhere over the app, and its place is kept for the project, whose app has its own corners to
 * keep free. While a picture of the app is taken it is out of sight.
 */
@Component({
  selector: 'app-pill',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.bare]': 'layout.bare()',
    '[class.pressed]': 'pressed()',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'end($event)',
    '(pointercancel)': 'end($event)',
  },
  template: `
    <div
      class="pill"
      #pill
      role="toolbar"
      aria-label="The app in full screen"
      [class.placed]="size().width > 0"
      [class.dragging]="dragging() !== null"
      [style.left.px]="place().left"
      [style.top.px]="place().top"
      (pointerdown)="start($event)"
    >
      <ng-content />
    </div>
    @if (card()) {
      <div class="card" [style.width.px]="cardWidth()" [style.left.px]="cardLeft()" [style.top.px]="below() ? place().top + size().height + gap : null" [style.bottom.px]="below() ? null : room().height - place().top + gap">
        <ng-content select="[pillCard]" />
      </div>
    }
  `,
  styles: `
    :host { position: absolute; inset: 0; z-index: 10; pointer-events: none; }
    :host(.bare) { visibility: hidden; }
    /* Over the app while the pill is held: a quick drag is off the pill at once, and the app's frame would take it. */
    :host(.pressed) { pointer-events: auto; cursor: grabbing; }
    .pill { position: absolute; display: flex; align-items: center; gap: var(--s1); width: max-content; max-width: calc(100% - 24px); padding: 5px; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); pointer-events: auto; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; visibility: hidden; }
    .pill.placed { visibility: inherit; }
    .pill.dragging { cursor: grabbing; }
    .pill.dragging ::ng-deep * { pointer-events: none; }
    .card { position: absolute; max-height: 50%; overflow-y: auto; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); pointer-events: auto; }
  `,
})
export class Pill {
  protected readonly layout = inject(Layout);
  readonly projectId = input.required<string>();
  /** How much of the app's right side the dock covers, in px: the pill keeps clear of it. */
  readonly covered = input(0);
  /** Whether the card is open at the pill. */
  readonly card = input(false);
  protected readonly gap = GAP;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('pill');
  protected readonly room = signal<Size>({ width: 0, height: 0 });
  protected readonly size = signal<Size>({ width: 0, height: 0 });
  private readonly kept = linkedSignal(() => readKept(localStorage.getItem(pillKey(this.projectId()))));
  /** Where the pill is while it is dragged; null at rest. */
  protected readonly dragging = signal<{ left: number; top: number } | null>(null);
  protected readonly place = computed(() => this.dragging() ?? pillPlace(this.kept(), this.room(), this.size(), this.covered()));
  /** The card goes under a pill in the upper half of the app, else over it. */
  protected readonly below = computed(() => this.place().top + this.size().height / 2 < this.room().height / 2);
  protected readonly cardWidth = computed(() => Math.max(0, Math.min(CARD, this.room().width - this.covered() - 2 * EDGE)));
  protected readonly cardLeft = computed(() => {
    const middle = this.place().left + this.size().width / 2 - this.cardWidth() / 2;
    return Math.max(EDGE, Math.min(middle, this.room().width - this.covered() - this.cardWidth() - EDGE));
  });
  protected readonly pressed = signal(false);
  private drag: { pointer: number; x: number; y: number; from: { left: number; top: number }; moved: boolean } | null = null;
  /** A drag just ended: the click it ends in is not one on a button. */
  private dragged = false;

  constructor() {
    const host = this.host.nativeElement;
    const unclick = (event: Event) => {
      if (!this.dragged) return;
      event.preventDefault();
      event.stopPropagation();
    };
    host.addEventListener('click', unclick, { capture: true });
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      const pill = this.box().nativeElement;
      const measure = () => {
        this.room.set({ width: host.clientWidth, height: host.clientHeight });
        this.size.set({ width: pill.offsetWidth, height: pill.offsetHeight });
      };
      const observer = new ResizeObserver(measure);
      observer.observe(host);
      observer.observe(pill);
      destroyed.onDestroy(() => observer.disconnect());
      measure();
    });
  }

  protected start(event: PointerEvent): void {
    // A field in the pill keeps its own drag, which selects its text.
    if (event.button !== 0 || event.target instanceof HTMLInputElement) return;
    this.drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, from: this.place(), moved: false };
    this.pressed.set(true);
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || event.pointerId !== drag.pointer) return;
    // Let go out of the window, where nothing said so.
    if (event.buttons === 0) return this.end(event);
    const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
    if (!drag.moved) {
      if (Math.hypot(x, y) < SLOP) return;
      drag.moved = true;
      // From here on it is the pill's, over the dock and out of the window too; not before, or no button would be clicked.
      this.box().nativeElement.setPointerCapture?.(event.pointerId);
    }
    const kept = keptPlace(drag.from.left + x, drag.from.top + y, this.room(), this.size());
    this.dragging.set(pillPlace(kept, this.room(), this.size(), this.covered()));
  }

  protected end(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || event.pointerId !== drag.pointer) return;
    this.drag = null;
    this.pressed.set(false);
    const at = untracked(this.dragging);
    if (!drag.moved || at === null) return;
    const kept = keptPlace(at.left, at.top, this.room(), this.size());
    this.kept.set(kept);
    this.dragging.set(null);
    localStorage.setItem(pillKey(this.projectId()), JSON.stringify(kept));
    this.dragged = true;
    setTimeout(() => (this.dragged = false));
  }
}
