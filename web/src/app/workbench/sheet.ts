/**
 * The phone's dock: a sheet over the view, resting at one of three heights. At `bar` only its head shows (a handle and
 * the tabs), at `half` it covers the lower half of the work area, and at `full` all of it.
 */
export type Detent = 'bar' | 'half' | 'full';

const DETENTS: readonly Detent[] = ['bar', 'half', 'full'];

/** How fast a sheet let go must move, in px per ms, to go on to the next height rather than the nearest. */
const FLICK = 0.45;

/** The sheet's height at a detent, in a work area `area` px high, whose bar is `bar` px high. */
export function sheetHeight(detent: Detent, area: number, bar: number): number {
  if (detent === 'bar') return bar;
  if (detent === 'half') return Math.max(bar, Math.round(area / 2));
  return Math.max(bar, area);
}

/**
 * Where a sheet let go at `height` comes to rest. `velocity` is how fast it moved, in px per ms, upward positive: a flick
 * goes on to the next height in its direction, a slow release to the nearest.
 */
export function snapHeight(height: number, velocity: number, area: number, bar: number): Detent {
  const heights = DETENTS.map((detent) => ({ detent, at: sheetHeight(detent, area, bar) }));
  if (velocity > FLICK) return heights.find((found) => found.at > height + 1)?.detent ?? 'full';
  if (velocity < -FLICK) return [...heights].reverse().find((found) => found.at < height - 1)?.detent ?? 'bar';
  return heights.reduce((nearest, found) => (Math.abs(found.at - height) < Math.abs(nearest.at - height) ? found : nearest)).detent;
}

/** What a tap on the sheet's handle does: from its bar to half, from half to all of it, and from there back down. */
export function nextDetent(detent: Detent): Detent {
  return detent === 'bar' ? 'half' : detent === 'half' ? 'full' : 'bar';
}

/** How much of the view a sheet at `detent` covers above its bar, in px. */
export function coverOf(detent: Detent, area: number, bar: number): number {
  return Math.max(0, sheetHeight(detent, area, bar) - bar);
}
