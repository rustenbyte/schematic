import { describe, expect, it } from 'vitest';
import { coverOf, nextDetent, sheetHeight, snapHeight } from './sheet';

describe('sheetHeight', () => {
  it('is the bar, half the work area, or all of it', () => {
    expect(sheetHeight('bar', 600, 60)).toBe(60);
    expect(sheetHeight('half', 600, 60)).toBe(300);
    expect(sheetHeight('full', 600, 60)).toBe(600);
  });

  it('is never lower than the bar', () => {
    expect(sheetHeight('half', 80, 60)).toBe(60);
    expect(sheetHeight('full', 40, 60)).toBe(60);
  });
});

describe('snapHeight', () => {
  it('rests at the nearest height when let go slowly', () => {
    expect(snapHeight(100, 0, 600, 60)).toBe('bar');
    expect(snapHeight(260, 0, 600, 60)).toBe('half');
    expect(snapHeight(480, 0, 600, 60)).toBe('full');
  });

  it('goes on to the next height in the direction of a flick', () => {
    expect(snapHeight(90, 1, 600, 60)).toBe('half');
    expect(snapHeight(320, 1, 600, 60)).toBe('full');
    expect(snapHeight(560, -1, 600, 60)).toBe('half');
    expect(snapHeight(280, -1, 600, 60)).toBe('bar');
  });

  it('stays at the end it was flicked past', () => {
    expect(snapHeight(600, 2, 600, 60)).toBe('full');
    expect(snapHeight(60, -2, 600, 60)).toBe('bar');
  });
});

describe('nextDetent', () => {
  it('goes up from the bar to all of it, then back down', () => {
    expect(nextDetent('bar')).toBe('half');
    expect(nextDetent('half')).toBe('full');
    expect(nextDetent('full')).toBe('bar');
  });
});

describe('coverOf', () => {
  it('is what the sheet covers above its bar', () => {
    expect(coverOf('bar', 600, 60)).toBe(0);
    expect(coverOf('half', 600, 60)).toBe(240);
    expect(coverOf('full', 600, 60)).toBe(540);
  });
});
