import { describe, expect, it } from 'vitest';
import { linesOf } from './show-card';

describe('linesOf', () => {
  it('says the lines a show of the files marks', () => {
    expect(linesOf({ line: null, end: null })).toBe('');
    expect(linesOf({ line: 7, end: null })).toBe('line 7');
    expect(linesOf({ line: 7, end: 12 })).toBe('lines 7–12');
  });
});
