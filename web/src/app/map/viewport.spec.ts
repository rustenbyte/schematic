import { describe, expect, it } from 'vitest';
import { pinchStep, type View } from './viewport';

/** The point of the drawing under a point of the stage, as a view shows it. */
function under(view: View, x: number, y: number): { x: number; y: number } {
  return { x: (x - view.x) / view.k, y: (y - view.y) / view.k };
}

describe('pinchStep', () => {
  const view: View = { x: 10, y: 20, k: 0.5 };

  it('zooms by how much further apart the fingers are, about their middle', () => {
    const next = pinchStep(
      view,
      [
        { x: 100, y: 200 },
        { x: 200, y: 200 },
      ],
      [
        { x: 50, y: 200 },
        { x: 250, y: 200 },
      ],
    );
    expect(next.k).toBeCloseTo(1);
    expect(under(next, 150, 200)).toEqual(under(view, 150, 200));
  });

  it('moves the drawing with the fingers as they move together', () => {
    const next = pinchStep(
      view,
      [
        { x: 100, y: 200 },
        { x: 200, y: 200 },
      ],
      [
        { x: 130, y: 240 },
        { x: 230, y: 240 },
      ],
    );
    expect(next.k).toBe(0.5);
    expect(next.x).toBe(40);
    expect(next.y).toBe(60);
  });

  it('keeps the size within its bounds', () => {
    const far = pinchStep(
      view,
      [
        { x: 100, y: 100 },
        { x: 101, y: 100 },
      ],
      [
        { x: 0, y: 100 },
        { x: 400, y: 100 },
      ],
    );
    expect(far.k).toBe(4);
    const near = pinchStep(
      view,
      [
        { x: 0, y: 100 },
        { x: 400, y: 100 },
      ],
      [
        { x: 200, y: 100 },
        { x: 201, y: 100 },
      ],
    );
    expect(near.k).toBe(0.08);
  });

  it('only moves when the fingers start on one spot', () => {
    const next = pinchStep(
      view,
      [
        { x: 100, y: 100 },
        { x: 100, y: 100 },
      ],
      [
        { x: 110, y: 100 },
        { x: 130, y: 100 },
      ],
    );
    expect(next.k).toBe(0.5);
  });
});
