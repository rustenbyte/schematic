/** The Usage page's numbers: the turns of the last days, of every project or one, added up in the ways it shows them. */
import type { Store, UsageDay, UsageHour, UsageTotals, UsageWorkflow } from './store.ts'

export type UsageReport = {
  /** Every day of the range, today last, as `2026-12-30`; days without turns too. */
  dates: string[]
  days: UsageDay[]
  hours: UsageHour[]
  workflows: UsageWorkflow[]
  totals: UsageTotals
  /** The same number of days before these; null where the hub was not keeping turns yet for all of them. */
  before: UsageTotals | null
  /** The projects with turns in the range, whichever is asked for. */
  projects: string[]
}

/** The last `days` days, whole ones in local time with today so far. */
export function usageReport(store: Store, days: number, projectPath: string | null, now = new Date()): UsageReport {
  // By the calendar, not by 24 hours: a day has 23 or 25 where the clocks change.
  const dayStart = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
  const since = dayStart(days - 1).getTime()
  const earlier = dayStart(2 * days - 1).getTime()
  const first = store.firstTurnAt()
  return {
    dates: Array.from({ length: days }, (_, index) => dateOf(dayStart(days - 1 - index))),
    days: store.usageByDay(since, projectPath),
    hours: store.usageByHour(since, projectPath),
    workflows: store.usageByWorkflow(since, projectPath),
    totals: store.usageTotals(since, Number.MAX_SAFE_INTEGER, projectPath),
    before: first !== null && first <= earlier ? store.usageTotals(earlier, since, projectPath) : null,
    projects: store.usageProjects(since),
  }
}

function dateOf(day: Date): string {
  const two = (part: number) => String(part).padStart(2, '0')
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`
}
