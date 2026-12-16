import type { Box } from './layout';

/** The way an arrow key points on the drawing. */
export type Heading = 'left' | 'right' | 'up' | 'down';

export const HEADINGS: Readonly<Record<string, Heading>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

function middle(box: Box): { x: number; y: number } {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/**
 * The part an arrow key goes to from the part selected: the nearest one that way, one in line with it before one off
 * to the side. A part more to the side than ahead is taken only when none is ahead. Null when no part is that way.
 */
export function towards(boxes: ReadonlyMap<number, Box>, from: number, heading: Heading): number | null {
  const start = boxes.get(from);
  if (start === undefined) return null;
  const here = middle(start);
  let ahead: { index: number; cost: number } | null = null;
  let aside: { index: number; cost: number } | null = null;
  for (const [index, box] of boxes) {
    if (index === from) continue;
    const there = middle(box);
    const dx = there.x - here.x;
    const dy = there.y - here.y;
    const along = heading === 'left' ? -dx : heading === 'right' ? dx : heading === 'up' ? -dy : dy;
    const across = Math.abs(heading === 'left' || heading === 'right' ? dy : dx);
    if (along <= 0) continue;
    const cost = along + 2 * across;
    if (across <= along) {
      if (ahead === null || cost < ahead.cost) ahead = { index, cost };
    } else if (aside === null || cost < aside.cost) {
      aside = { index, cost };
    }
  }
  return (ahead ?? aside)?.index ?? null;
}

/**
 * The part the arrow keys start at when none is selected: the one nearest the top left of the drawing, among those
 * `wanted` (the folder's own parts) when there are any.
 */
export function firstPart(boxes: ReadonlyMap<number, Box>, wanted: (index: number) => boolean): number | null {
  const all = [...boxes];
  const own = all.filter(([index]) => wanted(index));
  let best: number | null = null;
  let least = Infinity;
  for (const [index, box] of own.length > 0 ? own : all) {
    if (box.x + box.y < least) {
      least = box.x + box.y;
      best = index;
    }
  }
  return best;
}
