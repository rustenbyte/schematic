import { describe, expect, it } from 'vitest';
import { crowded, nameWeight, type FarName } from './far';

function name(index: number, x: number, y: number, letters = 6, weight = 0): FarName {
  return { index, x, y, letters, weight };
}

describe('the names on a sheet shown small', () => {
  it('keeps every name that has room', () => {
    const names = [name(0, 0, 0), name(1, 400, 0), name(2, 0, 200)];
    expect(crowded(names, 0.5)).toEqual(new Set());
  });

  it('leaves out a name that would be written over one that matters more', () => {
    const names = [name(0, 100, 100, 6, 1), name(1, 130, 104, 6, 5), name(2, 900, 100, 6, 1)];
    expect(crowded(names, 0.3)).toEqual(new Set([0]));
  });

  it('gives more names way the smaller the sheet is shown', () => {
    const names = [name(0, 0, 0, 8, 3), name(1, 200, 0, 8, 2), name(2, 400, 0, 8, 1)];
    expect(crowded(names, 0.5)).toEqual(new Set());
    expect(crowded(names, 0.25)).toEqual(new Set([1]));
    expect(crowded(names, 0.1)).toEqual(new Set([1, 2]));
  });

  it('keeps names one above the other where their lines do not meet', () => {
    const names = [name(0, 0, 0), name(1, 0, 60)];
    expect(crowded(names, 0.5)).toEqual(new Set());
    expect(crowded(names, 0.2)).toEqual(new Set([1]));
  });

  it('keeps the first of two names that matter as much', () => {
    expect(crowded([name(4, 0, 0), name(2, 5, 0)], 0.5)).toEqual(new Set([4]));
  });

  it('gives way to a title on the drawing, which gives way to none', () => {
    const title: FarName = { index: -1, x: 100, y: 100, letters: 8, weight: 0, title: true };
    // The title starts at 30 px and runs on for some 60: a name in that stretch gives way, one further on stays.
    expect(crowded([name(0, 200, 90, 6, 9), name(1, 600, 90, 6, 9), title], 0.3)).toEqual(new Set([0]));
    expect(crowded([title, { ...title, index: -2 }], 0.3)).toEqual(new Set());
  });

  it('weighs the own parts of a folder over what is outside it, and a folder over a file', () => {
    const folder = nameWeight({ kind: 'package', outside: false }, 0);
    const file = nameWeight({ kind: 'module', outside: false }, 500);
    const outside = nameWeight({ kind: 'package', outside: true }, 9000);
    const library = nameWeight({ kind: 'library', outside: true }, 9000);
    expect(folder).toBeGreaterThan(file);
    expect(file).toBeGreaterThan(outside);
    expect(outside).toBeGreaterThan(library);
    expect(nameWeight({ kind: 'class', outside: false }, 12)).toBeGreaterThan(nameWeight({ kind: 'class', outside: false }, 3));
  });
});
