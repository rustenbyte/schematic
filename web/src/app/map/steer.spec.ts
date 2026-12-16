import { describe, expect, it } from 'vitest';
import type { Box } from './layout';
import { firstPart, towards } from './steer';

function box(x: number, y: number, w = 100, h = 30): Box {
  return { x, y, w, h };
}

/**
 * Three columns, as a folder's layers stand:
 *
 *   0 (0,0)      1 (300,0)     3 (600,40)
 *                2 (300,120)
 */
const boxes = new Map<number, Box>([
  [0, box(0, 0)],
  [1, box(300, 0)],
  [2, box(300, 120)],
  [3, box(600, 40)],
]);

describe('the arrow keys on a sheet', () => {
  it('go to the nearest part that way, one in line before one off to the side', () => {
    expect(towards(boxes, 0, 'right')).toBe(1);
    expect(towards(boxes, 1, 'right')).toBe(3);
    expect(towards(boxes, 3, 'left')).toBe(1);
    expect(towards(boxes, 1, 'down')).toBe(2);
    expect(towards(boxes, 2, 'up')).toBe(1);
  });

  it('take a part off to the side when none is ahead', () => {
    // The only other part stands far higher, and a little to the right.
    const sparse = new Map<number, Box>([
      [0, box(0, 300)],
      [1, box(120, 0)],
    ]);
    expect(towards(sparse, 0, 'right')).toBe(1);
    expect(towards(sparse, 0, 'up')).toBe(1);
  });

  it('go nowhere when no part is that way, or the part is not on the sheet', () => {
    expect(towards(boxes, 0, 'left')).toBeNull();
    expect(towards(boxes, 0, 'up')).toBeNull();
    expect(towards(boxes, 3, 'right')).toBeNull();
    expect(towards(boxes, 9, 'right')).toBeNull();
  });

  it('start at the part nearest the top left among the folder\'s own', () => {
    expect(firstPart(boxes, () => true)).toBe(0);
    expect(firstPart(boxes, (index) => index >= 2)).toBe(2);
    expect(firstPart(boxes, () => false)).toBe(0);
    expect(firstPart(new Map(), () => true)).toBeNull();
  });
});
