import type { RateLimit, UsageDay, UsageHour, UsageSums, UsageTotals } from '../api';
import { hours, modelName, tokens } from '../format';

/** What the page's charts and lists count. */
export type Measure = keyof UsageSums;

export const MEASURES: { id: Measure; label: string; of: string }[] = [
  { id: 'outputTokens', label: 'Output', of: 'Output tokens' },
  { id: 'turns', label: 'Turns', of: 'Turns' },
  { id: 'durationMs', label: 'Time', of: "Claude's time" },
];

export function said(measure: Measure, value: number): string {
  if (measure === 'durationMs') return hours(value);
  return measure === 'outputTokens' ? tokens(value) : value.toLocaleString('en');
}

/** The families in the order they stack; each has its colour for good, whichever are in sight. */
export const FAMILIES = ['Opus', 'Sonnet', 'Haiku', 'Fable', 'Other'] as const;
export type Family = (typeof FAMILIES)[number];

export function familyOf(model: string): Family {
  return FAMILIES.find((family) => model.toLowerCase().includes(family.toLowerCase())) ?? 'Other';
}

export type Column = { date: string; total: number; parts: { family: Family; value: number }[] };

/** A column for every day, of the families that have a part in it. */
export function columnsOf(dates: readonly string[], days: readonly UsageDay[], measure: Measure): Column[] {
  return dates.map((date) => {
    const of = days.filter((day) => day.day === date);
    const parts = FAMILIES.map((family) => ({ family, value: sum(of.filter((day) => familyOf(day.model) === family), measure) })).filter((part) => part.value > 0);
    return { date, total: parts.reduce((total, part) => total + part.value, 0), parts };
  });
}

/** The scale's round steps above 0, up to the first at or over `max`: tokens and turns by tens, time by hours. */
export function ticks(max: number, measure: Measure): number[] {
  if (max <= 0) return [];
  const unit = measure === 'durationMs' ? 3_600_000 : 1;
  const rough = max / unit / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, ([1, 2, 5, 10].find((times) => times * power >= rough) ?? 10) * power);
  const count = Math.max(1, Math.ceil(max / unit / step));
  return Array.from({ length: count }, (_, index) => (index + 1) * step * unit);
}

export type Share = { key: string; label: string; value: number; share: number; family?: Family };

/** What each project, or each model, had of the measure, the most first. */
export function sharesOf(days: readonly UsageDay[], by: 'projectPath' | 'model', measure: Measure, label: (key: string) => string = modelName): Share[] {
  const all = sum(days, measure);
  return [...new Set(days.map((day) => day[by]))]
    .map((key) => ({ key, label: label(key), value: sum(days.filter((day) => day[by] === key), measure), ...(by === 'model' ? { family: familyOf(key) } : {}) }))
    .filter((one) => one.value > 0)
    .sort((a, b) => b.value - a.value)
    .map((one) => ({ ...one, share: one.value / all }));
}

/** The week from Monday, 24 hours a day; `level` is 0 for none, then 1 to 4 by its part of the busiest hour. */
export function weekOf(hourly: readonly UsageHour[], measure: Measure): { value: number; level: number }[][] {
  const max = Math.max(0, ...hourly.map((hour) => hour[measure]));
  return [1, 2, 3, 4, 5, 6, 0].map((weekday) =>
    Array.from({ length: 24 }, (_, hour) => {
      const value = hourly.find((one) => one.weekday === weekday && one.hour === hour)?.[measure] ?? 0;
      return { value, level: value === 0 ? 0 : Math.ceil((value / max) * 4) };
    }),
  );
}

export type Tile = { label: string; value: string; note: string };

/** The numbers at the head, each with how it compares with as many days before, where those were kept. */
export function tilesOf(days: readonly UsageDay[], totals: UsageTotals, before: UsageTotals | null, dates: number): Tile[] {
  const than = (key: keyof UsageTotals) => (before === null ? '' : change(totals[key], before[key], dates));
  const read = days.reduce((total, day) => total + day.cacheReadTokens, 0);
  const input = days.reduce((total, day) => total + day.inputTokens + day.cacheCreationTokens, read);
  const agents = days.reduce((total, day) => total + day.agentOutputTokens, 0);
  const runs = days.reduce((total, day) => total + day.agentTurns, 0);
  return [
    { label: 'Output tokens', value: tokens(totals.outputTokens), note: than('outputTokens') },
    { label: 'Turns', value: said('turns', totals.turns), note: than('turns') },
    { label: "Claude's time", value: hours(totals.durationMs), note: than('durationMs') },
    { label: 'Workflows', value: said('turns', totals.workflows), note: than('workflows') },
    { label: 'Work accepted', value: said('turns', totals.accepted), note: than('accepted') },
    { label: 'Waited for you', value: hours(totals.waitedMs), note: than('waitedMs') },
    { label: 'Input from cache', value: percent(read, input), note: `of ${tokens(input)} tokens` },
    { label: 'By subagents', value: percent(agents, totals.outputTokens), note: `of the output, in ${said('turns', runs)} ${runs === 1 ? 'run' : 'runs'}` },
  ];
}

export function percent(part: number, whole: number): string {
  if (whole === 0) return '0%';
  const of = (part / whole) * 100;
  // What is not all of it never reads as all of it, nor what is there as nothing.
  if (of > 99 && of < 100) return `${(Math.floor(of * 10) / 10).toFixed(1)}%`;
  return of > 0 && of < 1 ? '<1%' : `${Math.round(of)}%`;
}

function change(now: number, before: number, days: number): string {
  const than = `the ${days} days before`;
  if (before === 0) return now === 0 ? '' : `none in ${than}`;
  const by = Math.round((now / before - 1) * 100);
  return by === 0 ? `as in ${than}` : `${by > 0 ? '+' : '−'}${Math.abs(by)}% on ${than}`;
}

const WINDOW: Record<string, number> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 };

/**
 * Where a limit ends up if use goes on as it did since its window began: what is used at the reset, or when it is full.
 * Nothing early in the window, when a few turns would say too much, nor once the window of the reading is over.
 */
export function pace(limit: RateLimit, readAt: number, now = Date.now()): { percent: number; fullAt: number | null } | null {
  const length = WINDOW[limit.kind];
  if (length === undefined || !limit.resetsAt || limit.percentUsed >= 100) return null;
  const resets = Date.parse(limit.resetsAt);
  const began = resets - length;
  const passed = readAt - began;
  if (!(resets > now) || passed < length / 10) return null;
  const percentAtReset = Math.round((limit.percentUsed / passed) * length);
  if (percentAtReset <= 100) return { percent: percentAtReset, fullAt: null };
  const fullAt = began + (passed / limit.percentUsed) * 100;
  return fullAt > now ? { percent: percentAtReset, fullAt } : null;
}

function sum(rows: readonly UsageSums[], measure: Measure): number {
  return rows.reduce((total, row) => total + row[measure], 0);
}
