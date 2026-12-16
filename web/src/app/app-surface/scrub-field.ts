import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

/** A CSS length or number as one value: `12px`, `1.5`, `50%`; null for anything else (`8px 16px`, `normal`). */
export function parseNumber(value: string): { number: number; unit: string } | null {
  const found = /^\s*(-?\d*\.?\d+)([a-z%]*)\s*$/i.exec(value);
  return found === null ? null : { number: Number(found[1]), unit: found[2] ?? '' };
}

/** A number as a field shows it: at most two decimals, no trailing zeros. */
export function shown(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** `value` stepped by `by`, kept in `min`…`max`, in its unit (`px` where it has none and `unit` is given). */
export function stepped(value: string, by: number, min: number, max: number, unit: string): string | null {
  const parsed = parseNumber(value === '' ? '0' : value);
  if (parsed === null) return null;
  const next = Math.min(max, Math.max(min, Math.round((parsed.number + by) * 100) / 100));
  return `${shown(next)}${parsed.unit || unit}`;
}

/**
 * A number to scrub, as a design tool has: drag its label sideways, or ↑ ↓ in the field (Shift: ten at a time); typed
 * and Enter sets it. A value that is not one number (`8px 16px`) is typed only. `changed` says what it is now, and
 * whether a scrub goes on (a run of changes that undo as one).
 */
@Component({
  selector: 'app-scrub-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label class="scrub" [class.scrubbing]="scrubbing()">
      <span class="name" [class.can]="scrubbable()" (pointerdown)="down($event)" [title]="scrubbable() ? 'Drag sideways to change it' : ''">{{ label() }}</span>
      <input
        class="number"
        [value]="text()"
        (keydown)="key($event)"
        (change)="typed($any($event.target).value)"
        [attr.aria-label]="title()"
        [title]="title()"
        spellcheck="false"
        autocomplete="off"
      />
    </label>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .scrub { display: flex; flex-direction: row; align-items: center; gap: 4px; min-width: 0; height: 26px; padding: 0 2px 0 6px; border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--surface); }
    .scrub:focus-within { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .name { flex: none; min-width: 12px; color: var(--muted); font-size: var(--fs-xs); user-select: none; }
    .name.can { cursor: ew-resize; }
    .scrubbing .name { color: var(--accent); }
    .number { flex: 1; min-width: 0; width: 100%; height: auto; padding: 2px 4px; border: 0; background: none; color: var(--text); font: inherit; font-size: var(--fs-sm); font-variant-numeric: tabular-nums; outline: none; box-shadow: none; }
  `,
})
export class ScrubField {
  /** The short name beside the number: W, H, a stroke's weight… */
  readonly label = input.required<string>();
  /** What it is, in full: the field's name for a screen reader, and its tip. */
  readonly title = input.required<string>();
  readonly value = input.required<string>();
  readonly min = input(-10000);
  readonly max = input(10000);
  /** The unit a bare number gets: `px`, or none for an opacity. */
  readonly unit = input('px');
  /** How far one pixel of a drag goes. */
  readonly step = input(1);
  /** The value now, and whether a scrub is going on (the changes of one undo as one). */
  readonly changed = output<{ value: string; scrubbing: boolean }>();
  /** A scrub ended. */
  readonly settled = output<void>();

  protected readonly scrubbing = signal(false);
  protected readonly scrubbable = computed(() => parseNumber(this.value() === '' ? '0' : this.value()) !== null);
  protected readonly text = computed(() => {
    const parsed = parseNumber(this.value());
    return parsed === null ? this.value() : `${shown(parsed.number)}${parsed.unit === this.unit() ? '' : parsed.unit}`;
  });

  protected down(event: PointerEvent): void {
    if (!this.scrubbable() || event.button !== 0) return;
    event.preventDefault();
    const start = event.clientX;
    const from = this.value();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture?.(event.pointerId);
    this.scrubbing.set(true);
    let frame = 0;
    let last = start;
    const move = (moved: PointerEvent) => {
      last = moved.clientX;
      if (frame !== 0) return;
      // Once a frame, however fast the pointer: the page redraws once for it.
      frame = requestAnimationFrame(() => {
        frame = 0;
        const by = Math.round((last - start) * this.step() * (moved.shiftKey ? 10 : 1) * 100) / 100;
        const next = stepped(from, by, this.min(), this.max(), this.unit());
        if (next !== null && next !== this.value()) this.changed.emit({ value: next, scrubbing: true });
      });
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      this.scrubbing.set(false);
      this.settled.emit();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  protected key(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const by = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1) * this.step();
    const next = stepped((event.target as HTMLInputElement).value, by, this.min(), this.max(), this.unit());
    if (next !== null) this.changed.emit({ value: next, scrubbing: true });
  }

  protected typed(value: string): void {
    const trimmed = value.trim();
    if (trimmed === '') return;
    const parsed = parseNumber(trimmed);
    const next = parsed !== null && parsed.unit === '' ? `${shown(Math.min(this.max(), Math.max(this.min(), parsed.number)))}${this.unit()}` : trimmed;
    this.changed.emit({ value: next, scrubbing: false });
    this.settled.emit();
  }
}
