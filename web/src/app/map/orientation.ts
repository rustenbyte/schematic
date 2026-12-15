import { computed, inject, Injectable, signal } from '@angular/core';
import { Layout } from '../layout';
import type { Orientation } from './model';

const KEY = 'ci.schema.orientation';

export const ORIENTATIONS: readonly { id: Orientation; label: string; title: string }[] = [
  { id: 'landscape', label: 'Landscape', title: 'Calls run from left to right' },
  { id: 'portrait', label: 'Portrait', title: 'Calls run from top to bottom' },
];

/** How the schema stands unless chosen: in portrait on a phone, as its screen is tall, in landscape on a wide screen. */
export function usualOrientation(wide: boolean): Orientation {
  return wide ? 'landscape' : 'portrait';
}

function parse(value: string | null): Orientation | null {
  return value === 'landscape' || value === 'portrait' ? value : null;
}

/**
 * How the schema stands on this device: the one chosen here, else the usual one for the screen. Choosing the usual
 * one forgets the choice, so the schema follows the screen again.
 */
@Injectable({ providedIn: 'root' })
export class SchemaOrientation {
  private readonly layout = inject(Layout);
  private readonly chosen = signal<Orientation | null>(parse(localStorage.getItem(KEY)));
  readonly current = computed(() => this.chosen() ?? usualOrientation(this.layout.wide()));

  set(orientation: Orientation): void {
    const kept = orientation === usualOrientation(this.layout.wide()) ? null : orientation;
    this.chosen.set(kept);
    if (kept === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, kept);
  }
}
