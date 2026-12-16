import type { Part } from './api';

/**
 * Below this the drawing is far: shown so small that its text cannot be read. Each part then gets its name written at
 * one size on the screen, whatever the size of the drawing, and what is too small to read steps back.
 */
export const FAR = 0.6;

/** A far name on the screen, in px: the height of its line, the width of a letter, and the room round it. */
const LINE = 16;
const LETTER = 6.6;
const ROOM = 10;

/** A part's name on a sheet shown small: the middle of its part in the drawing, its length, and how much it matters. */
export interface FarName {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly letters: number;
  readonly weight: number;
  /**
   * A title that stands on the drawing rather than in a part, as a folder's over its boundary: `x` is where it
   * starts and `y` the line it stands on, and it gives way to no other name.
   */
  readonly title?: boolean;
}

/**
 * How much a part's name matters among the others: the folder's own parts before what is outside it, a folder before
 * a file or a class, a library last, and then the part with more calls.
 */
export function nameWeight(part: Pick<Part, 'kind' | 'outside'>, calls: number): number {
  const place = part.kind === 'library' ? 0 : part.outside ? 1 : 2;
  return place * 2_000_000 + (part.kind === 'package' ? 1_000_000 : 0) + Math.min(calls, 999_999);
}

/**
 * The names left out of a sheet shown `k` times its size: each that would be written over one that matters more. A
 * name keeps its size on the screen, so the smaller the sheet is shown, the more of them give way.
 */
export function crowded(names: readonly FarName[], k: number): Set<number> {
  const kept: { x: number; y: number; half: number }[] = [];
  const out = new Set<number>();
  const titles = names.filter((name) => name.title === true);
  const rest = names.filter((name) => name.title !== true).sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const name of [...titles, ...rest]) {
    const half = (name.letters * LETTER + ROOM) / 2;
    // A title starts at its x and stands on its y: its middle is half its length on, and a little above it.
    const box = name.title === true ? { x: name.x * k + half, y: name.y * k - LINE / 3, half } : { x: name.x * k, y: name.y * k, half };
    const over = kept.some((other) => Math.abs(other.x - box.x) < other.half + box.half && Math.abs(other.y - box.y) < LINE);
    if (over && name.title !== true) out.add(name.index);
    else kept.push(box);
  }
  return out;
}
