import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type UsageDay, type UsageReport } from '../api';
import { Live } from '../live';
import { Workspace } from '../workspace';
import { UsagePage } from './usage';
import { columnsOf, familyOf, pace, percent, sharesOf, ticks, tilesOf, weekOf } from './usage-model';

const day = (date: string, model: string, outputTokens: number, more: Partial<UsageDay> = {}): UsageDay => ({
  day: date,
  projectPath: '/work/a',
  model,
  turns: 1,
  durationMs: 60_000,
  outputTokens,
  inputTokens: 1,
  cacheReadTokens: 98,
  cacheCreationTokens: 1,
  agentTurns: 0,
  agentOutputTokens: 0,
  ...more,
});

describe('the numbers of Usage', () => {
  it('has a column for every day, a family stacked once whatever its versions', () => {
    const days = [day('2026-12-29', 'claude-opus-5-5', 10), day('2026-12-29', 'claude-opus-5-6', 5), day('2026-12-29', 'claude-haiku-5-5', 1)];
    const [quiet, busy] = columnsOf(['2026-12-28', '2026-12-29'], days, 'outputTokens');
    expect(quiet).toEqual({ date: '2026-12-28', total: 0, parts: [] });
    expect(busy?.parts).toEqual([{ family: 'Opus', value: 15 }, { family: 'Haiku', value: 1 }]);
    expect(familyOf('something-else')).toBe('Other');
  });

  it('scales to round steps that reach the most', () => {
    expect(ticks(0, 'turns')).toEqual([]);
    expect(ticks(1, 'turns')).toEqual([1]);
    expect(ticks(5_300_000, 'outputTokens')).toEqual([2_000_000, 4_000_000, 6_000_000]);
    expect(ticks(11 * 3_600_000, 'durationMs').map((ms) => ms / 3_600_000)).toEqual([5, 10, 15]);
  });

  it('shares out the measure, the most first, without those that had none', () => {
    const days = [day('d', 'claude-haiku-5-5', 25, { turns: 0 }), day('d', 'claude-opus-5-6', 75)];
    expect(sharesOf(days, 'model', 'outputTokens').map((one) => [one.label, one.share])).toEqual([['Opus 5.6', 0.75], ['Haiku 5.5', 0.25]]);
    expect(sharesOf(days, 'model', 'turns')).toHaveLength(1);
  });

  it('has the week from Monday', () => {
    const week = weekOf([{ weekday: 0, hour: 23, turns: 8, outputTokens: 0, durationMs: 0 }, { weekday: 1, hour: 0, turns: 1, outputTokens: 0, durationMs: 0 }], 'turns');
    expect(week[0]?.[0]).toEqual({ value: 1, level: 1 });
    expect(week[6]?.[23]).toEqual({ value: 8, level: 4 });
  });

  it('compares with the days before only where they were kept', () => {
    const totals = { turns: 3, durationMs: 0, outputTokens: 150, waitedMs: 0, workflows: 1, accepted: 2 };
    const notes = (before: typeof totals | null) => tilesOf([], totals, before, 7).slice(0, 5).map((tile) => tile.note);
    expect(notes(null)).toEqual(['', '', '', '', '']);
    expect(notes({ turns: 4, durationMs: 0, outputTokens: 100, waitedMs: 0, workflows: 1, accepted: 0 })).toEqual([
      '+50% on the 7 days before', '−25% on the 7 days before', '', 'as in the 7 days before', 'none in the 7 days before',
    ]);
    expect([percent(0, 0), percent(1, 1000), percent(9996, 10000), percent(1, 1)]).toEqual(['0%', '<1%', '99.9%', '100%']);
  });

  it('says where a limit goes at this pace, once enough of its window passed', () => {
    const now = Date.parse('2026-12-30T12:00:00Z');
    const limit = (percentUsed: number, hoursLeft: number) => ({ kind: 'five_hour', percentUsed, resetsAt: new Date(now + hoursLeft * 3_600_000).toISOString() });
    expect(pace(limit(20, 2.5), now, now)).toEqual({ percent: 40, fullAt: null });
    expect(pace(limit(80, 2.5), now, now)).toEqual({ percent: 160, fullAt: now + 0.625 * 3_600_000 });
    expect(pace(limit(5, 4.8), now, now)).toBeNull();
    expect(pace(limit(20, -1), now - 3 * 3_600_000, now)).toBeNull();
    expect(pace({ ...limit(20, 2.5), kind: 'another' }, now, now)).toBeNull();
  });
});

describe('UsagePage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('asks again for other days and one project, and keeps the latest answer', async () => {
    const report = (title: string): UsageReport => ({
      limits: null,
      dates: ['2026-12-30'],
      days: [day('2026-12-30', 'claude-opus-5-6', 1500)],
      hours: [{ weekday: 3, hour: 9, turns: 1, outputTokens: 1500, durationMs: 60_000 }],
      workflows: [{ id: 'one', title, projectPath: '/work/a', turns: 1, durationMs: 60_000, outputTokens: 1500 }],
      totals: { turns: 1, durationMs: 60_000, outputTokens: 1500, waitedMs: 0, workflows: 1, accepted: 0 },
      before: null,
      projects: ['/work/a'],
    });
    const answers: ((report: UsageReport) => void)[] = [];
    const usage = vi.fn((_days: number, _project: string | null) => new Promise<UsageReport>((resolve) => answers.push(resolve)));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: Api, useValue: { usage } },
        { provide: Live, useValue: { limits: signal(null) } },
        { provide: Workspace, useValue: { projects: signal([{ path: '/work/a', name: 'Project A' }]) } },
      ],
    });
    TestBed.overrideComponent(UsagePage, { set: { imports: [] , template: `{{ report()?.workflows?.[0]?.title }}|{{ days() }}|{{ loading() }}` } });
    const page = TestBed.createComponent(UsagePage);
    await page.whenStable();
    const show = (days: number, project: string | null) => (page.componentInstance as unknown as { show: (days: number, project: string | null) => Promise<void> }).show(days, project);
    void show(7, null);
    void show(7, '/work/a');
    expect(usage.mock.calls).toEqual([[30, null], [7, null], [7, '/work/a']]);
    answers[2]?.(report('The latest'));
    answers[0]?.(report('Too late'));
    await page.whenStable();
    expect((page.nativeElement as HTMLElement).textContent).toBe('The latest|7|false');
  });
});
