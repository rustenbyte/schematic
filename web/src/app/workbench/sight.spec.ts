import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api';
import { Sight, SIGHT_DELAY } from './sight';

describe('Sight', () => {
  let told: [string, string, unknown][];
  let fail = false;

  beforeEach(() => {
    vi.useFakeTimers();
    told = [];
    fail = false;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: Api,
          useValue: {
            setSight: async (projectId: string, surface: string, sight: unknown) => {
              told.push([projectId, surface, sight]);
              if (fail) throw new Error('away');
              return {};
            },
          },
        },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  const file = (line: number | null) => ({ path: 'src/a.ts', line, end: null, visible: [1, 40] as [number, number] });

  it('tells the hub once the sight settles, the last of it, and not again when it is the same', async () => {
    const sight = TestBed.inject(Sight);
    sight.publish('p1', 'files', file(1));
    sight.publish('p1', 'files', file(2));
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told).toEqual([['p1', 'files', file(2)]]);
    sight.publish('p1', 'files', file(2));
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told).toHaveLength(1);
  });

  it('keeps each surface of each project apart', async () => {
    const sight = TestBed.inject(Sight);
    sight.publish('p1', 'files', file(1));
    sight.publish('p2', 'files', file(1));
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told.map(([projectId, surface]) => `${projectId} ${surface}`)).toEqual(['p1 files', 'p2 files']);
  });

  it('clears the sight at once on leaving, and what was waiting is not sent', async () => {
    const sight = TestBed.inject(Sight);
    sight.publish('p1', 'files', file(1));
    sight.publish('p1', 'files', null);
    expect(told).toEqual([['p1', 'files', null]]);
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told).toHaveLength(1);
    // Back again, the same sight is told anew.
    sight.publish('p1', 'files', file(1));
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told).toHaveLength(2);
  });

  it('tells it again after the hub missed it', async () => {
    const sight = TestBed.inject(Sight);
    fail = true;
    sight.publish('p1', 'files', file(1));
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    fail = false;
    sight.publish('p1', 'files', file(1));
    await vi.advanceTimersByTimeAsync(SIGHT_DELAY);
    expect(told).toHaveLength(2);
  });
});
