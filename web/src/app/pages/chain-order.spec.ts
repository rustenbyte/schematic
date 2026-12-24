import { describe, expect, it } from 'vitest';
import { allBefore, directly, inWords, moveStep, railOf, removeStep, sideBySide } from './chain-order';

const steps = (...after: number[][]) => after.map((numbers, at) => ({ name: 'ABCDEFGH'[at] as string, after: numbers }));
/** B and C both after A, D after both. */
const DIAMOND = steps([], [1], [1], [2, 3]);
const LINE = steps([], [1], [2], [3]);
const shown = (list: { name: string; after: readonly number[] }[]) => list.map((step) => `${step.name}${step.after.join('')}`);

describe('the order of a chain’s steps', () => {
  it('knows all that comes before a step, and what of it to name', () => {
    expect([...allBefore(DIAMOND, 4)].sort()).toEqual([1, 2, 3]);
    expect(directly(steps([], [1], [1], [1, 2, 3]), 4)).toEqual([2, 3]);
    expect(directly(LINE, 1)).toEqual([]);
    expect([inWords([1]), inWords([1, 2]), inWords(['a', 'b', 'c'])]).toEqual(['1', '1 and 2', 'a, b and c']);
  });

  it('knows whether any two steps can run at the same time', () => {
    expect(sideBySide(DIAMOND)).toBe(true);
    expect(sideBySide(LINE)).toBe(false);
    expect(sideBySide(steps([], []))).toBe(true);
    expect(sideBySide([])).toBe(false);
  });

  it('moves a step: in a line the work changes places, side by side each keeps what it comes after', () => {
    expect(shown(moveStep(LINE, 2, -1))).toEqual(['A', 'C1', 'B2', 'D3']);
    expect(shown(moveStep(steps([], [1], [], [2]), 2, -1))).toEqual(['A', 'C', 'B1', 'D3']);
    expect(shown(moveStep(DIAMOND, 1, 1))).toEqual(['A', 'C1', 'B1', 'D23']);
    expect(shown(moveStep(DIAMOND, 0, -1))).toEqual(shown(DIAMOND));
    expect(shown(moveStep(DIAMOND, 3, 1))).toEqual(shown(DIAMOND));
  });

  it('removes a step: those after it come after what it came after', () => {
    expect(shown(removeStep(LINE, 1))).toEqual(['A', 'C1', 'D2']);
    expect(shown(removeStep(DIAMOND, 1))).toEqual(['A', 'C1', 'D12']);
    expect(shown(removeStep(DIAMOND, 0))).toEqual(['B', 'C', 'D12']);
  });

  it('draws a line as one lane, and side by side as lanes that part and come together', () => {
    expect(railOf(LINE)).toEqual({
      lanes: 1,
      rows: [
        { node: 0, past: [], into: [], down: true },
        { node: 0, past: [], into: [0], down: true },
        { node: 0, past: [], into: [0], down: true },
        { node: 0, past: [], into: [0], down: false },
      ],
    });
    expect(railOf(DIAMOND)).toEqual({
      lanes: 2,
      rows: [
        { node: 0, past: [], into: [], down: true },
        // A's line goes on past B, to C.
        { node: 1, past: [0], into: [0], down: true },
        { node: 0, past: [1], into: [0], down: true },
        { node: 0, past: [], into: [0, 1], down: false },
      ],
    });
  });

  it('lets the lines pass a row that is no step, and gives a step that waits for nothing a lane of its own', () => {
    const [a, b] = steps([], []);
    expect(railOf([a!, null, b!, { after: [1, 2] }]).rows).toEqual([
      { node: 0, past: [], into: [], down: true },
      { node: null, past: [0], into: [], down: false },
      { node: 1, past: [0], into: [], down: true },
      { node: 0, past: [], into: [0, 1], down: false },
    ]);
  });
});
