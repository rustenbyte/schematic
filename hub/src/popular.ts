import { execFile } from 'node:child_process'
import { UserError } from './chats.ts'
import { commandOf } from './command.ts'
import type { Config } from './config.ts'
import { repoOf } from './new-project.ts'
import type { Plugins } from './plugins.ts'
import { firstSentence, type Skills } from './skills.ts'
import type { Store } from './store.ts'

/** A repository on GitHub with plugins for Claude Code, and the stars it got in the last 30 days. */
type Found = {
  repo: string
  description: string
  /** Stars of the last 30 days, and in all. */
  gained: number
  stars: number
  /** How many plugins its own list has, and the first of them. */
  count: number
  plugins: { name: string; what: string }[]
}

export type PopularRepo = Found & {
  /** What it is for: the model's line, else its description's first sentence. */
  when: string
  /** The source it is in the person's Claude Code, by name; null where they did not add it. */
  source: string | null
}

export type PopularView = {
  repos: PopularRepo[]
  /** When GitHub was asked; null before it ever was. */
  at: number | null
  /** GitHub is being asked now: the page looks again in a moment. */
  looking: boolean
  /** Why GitHub was last not read. */
  error: string | null
  writing: boolean
}

type Kept = { at: number; repos: Found[] }
type Candidate = Omit<Found, 'gained'>
export type Gh = (args: readonly string[]) => Promise<string>

const KEPT = 'skills.popular'
const DAY_MS = 24 * 60 * 60 * 1000
/** After GitHub did not answer, it is asked again no sooner than this. */
const REST_MS = 10 * 60 * 1000
const DAYS = 30
/** Whole weeks to ask for: the running one may have one day in it yet, and 30 days then reach into a sixth. */
const WEEKS = 6
/** How many the page shows. */
const SHOWN = 40
/** How many of a repository's plugins are named. */
const NAMED = 8
/** How many repositories one GraphQL request asks for their list, and how many requests run beside each other. */
const BATCH = 40
const AT_ONCE = 8
const OUTPUT_LIMIT = 64 * 1024 * 1024

/**
 * Where skills are looked for: GitHub has no list of them, and no search by recent stars. The topics miss some of the
 * best known, which have none, so names and descriptions are searched too; and what is new, whose stars in all are few.
 */
function searches(now: number): string[] {
  const since = new Date(now - DAYS * DAY_MS).toISOString().slice(0, 10)
  return [
    ...['agent-skills', 'claude-skills', 'claude-code', 'claude-code-plugin', 'skills'].map((topic) => `topic:${topic}`),
    'skills in:name',
    'skill in:name',
    '"claude code" in:description',
    `claude skill created:>${since}`,
  ].map((query) => `${query} archived:false`)
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : []
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** The stars of the last 30 days, today's among them, from GitHub's history: weeks, each with its start and its days. */
export function gainedIn(history: unknown, now: number): number {
  const since = now - DAYS * DAY_MS
  let sum = 0
  for (const { week, days } of rows(history)) {
    if (typeof week !== 'number' || !Array.isArray(days)) continue
    for (const [index, count] of days.entries()) if (typeof count === 'number' && week * 1000 + index * DAY_MS > since) sum += count
  }
  return sum
}

/** The plugins a repository's own list (`marketplace.json`) names; null where it is none Claude Code would take. */
function listed(text: unknown): Pick<Found, 'count' | 'plugins'> | null {
  try {
    const plugins = rows(record(JSON.parse(str(text))).plugins).filter((plugin) => str(plugin.name) !== '')
    if (plugins.length === 0) return null
    return { count: plugins.length, plugins: plugins.slice(0, NAMED).map((plugin) => ({ name: str(plugin.name).slice(0, 80), what: firstSentence(str(plugin.description)) })) }
  } catch {
    return null
  }
}

/**
 * The repositories with plugins for Claude Code that got the most stars on GitHub in the last 30 days: to find skills
 * nobody told the person about. It only shows them. To have one the person adds it as a source, and then sees what is
 * in each plugin before installing it, as with any other (`plugins.ts`).
 */
export class Popular {
  private readonly store: Store
  private readonly skills: Skills
  private readonly plugins: Pick<Plugins, 'sourceNames'>
  private readonly gh: Gh
  private looking: Promise<void> | null = null
  private failed: { at: number; why: string } | null = null

  constructor(config: Config, store: Store, skills: Skills, plugins: Pick<Plugins, 'sourceNames'>, gh: Gh = ghOf(config)) {
    this.store = store
    this.skills = skills
    this.plugins = plugins
    this.gh = gh
  }

  /** What was found last, at once; GitHub is asked again behind it, at most once a day and only while someone looks. */
  async view(now = Date.now()): Promise<PopularView> {
    const kept = this.kept()
    if (this.looking === null && now - (kept?.at ?? 0) > DAY_MS && now - (this.failed?.at ?? 0) > REST_MS) this.looking = this.look(now)
    const repos = kept?.repos ?? []
    this.skills.also('popular', repos.map(({ repo, description }) => ({ key: `repo:${repo}`, name: repo, description })))
    // Without Claude Code's list the page still shows what is popular.
    const sources = await this.plugins.sourceNames().catch(() => new Map<string, string>())
    return {
      repos: repos.map((found) => ({ ...found, when: this.skills.lineOf(`repo:${found.repo}`)?.when ?? firstSentence(found.description), source: sources.get(found.repo.toLowerCase()) ?? null })),
      at: kept?.at ?? null,
      looking: this.looking !== null,
      error: this.failed?.why ?? null,
      writing: this.skills.busy(),
    }
  }

  /** Until GitHub was read, where it is being. */
  async settled(): Promise<void> {
    await this.looking
  }

  private async look(now: number): Promise<void> {
    try {
      const repos = await this.ranked(await this.candidates(now), now)
      this.store.set(KEPT, JSON.stringify({ at: now, repos } satisfies Kept))
      this.failed = null
    } catch (error) {
      this.failed = { at: now, why: (error as Error).message }
    } finally {
      this.looking = null
    }
  }

  /** The repositories the searches find that have a list of plugins, those with the most stars first. */
  private async candidates(now: number): Promise<Candidate[]> {
    const found = new Map<string, Pick<Found, 'repo' | 'description' | 'stars'>>()
    const pages = await each(searches(now), AT_ONCE / 2, (query) => this.gh(['api', '-X', 'GET', 'search/repositories', '-f', `q=${query}`, '-f', 'sort=stars', '-f', 'per_page=100']))
    for (const item of pages.flatMap((page) => rows(record(JSON.parse(page)).items))) {
      const repo = repoOf(str(item.full_name))
      if (repo !== null && typeof item.stargazers_count === 'number') found.set(repo, { repo, description: str(item.description), stars: item.stargazers_count })
    }
    const all = [...found.values()].sort((a, b) => b.stars - a.stars)
    const batches = Array.from({ length: Math.ceil(all.length / BATCH) }, (_, index) => all.slice(index * BATCH, (index + 1) * BATCH))
    const lists = await each(batches, AT_ONCE / 2, async (batch) => {
      const fields = batch.map(({ repo }, index) => {
        const [owner, name] = repo.split('/')
        return `r${index}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){object(expression:"HEAD:.claude-plugin/marketplace.json"){... on Blob{text}}}`
      })
      const data = record(record(JSON.parse(await this.gh(['api', 'graphql', '-f', `query={${fields.join(' ')}}`]))).data)
      return batch.flatMap((one, index) => {
        const list = listed(record(record(data[`r${index}`]).object).text)
        return list === null ? [] : [{ ...one, ...list }]
      })
    })
    return lists.flat()
  }

  /** The most starred of the last 30 days. */
  private async ranked(candidates: readonly Candidate[], now: number): Promise<Found[]> {
    let top: Found[] = []
    let missed = 0
    for (let at = 0; at < candidates.length; at += AT_ONCE) {
      const batch = candidates.slice(at, at + AT_ONCE)
      // They come by their stars in all, and none got more than those this month: the rest cannot come in any more.
      if (top.length === SHOWN && batch[0]!.stars <= top.at(-1)!.gained) break
      const found = await each(batch, AT_ONCE, async (one): Promise<Found | null> => {
        try {
          return { ...one, gained: gainedIn(JSON.parse(await this.gh(['api', `repos/${one.repo}/stargazers/history?per_page=${WEEKS}`])), now) }
        } catch {
          missed += 1
          return null
        }
      })
      // One that is gone since is passed over; where most fail, GitHub is not answering, and what was kept stands.
      if (missed > AT_ONCE && missed > at / 2) throw new UserError('GitHub did not say how many stars were given lately: this is tried again later')
      top = [...top, ...found.filter((one) => one !== null && one.gained > 0) as Found[]].sort((a, b) => b.gained - a.gained).slice(0, SHOWN)
    }
    if (top.length === 0) throw new UserError('GitHub showed no repositories with skills: this is tried again later')
    return top
  }

  private kept(): Kept | null {
    try {
      return JSON.parse(this.store.get(KEPT) ?? 'null') as Kept | null
    } catch {
      return null
    }
  }
}

/** Does `run` for each of `list`, at most `atOnce` beside each other; the answers in the list's order. */
async function each<T, R>(list: readonly T[], atOnce: number, run: (one: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < list.length) {
      const index = next++
      answers[index] = await run(list[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, worker))
  return answers
}

function ghOf(config: Config): Gh {
  return (args) =>
    new Promise((resolve, reject) => {
      if (!config.ghBin) return reject(new UserError('schematic asks GitHub with gh, which is not set up for the hub: set ghBin in its config'))
      execFile(...commandOf(config.ghBin, args), { timeout: 60_000, maxBuffer: OUTPUT_LIMIT, windowsHide: true }, (error, stdout, stderr) => {
        // A repository gone since the search is an error beside the answer about the others.
        if (error === null || (args[1] === 'graphql' && stdout.startsWith('{"data":{'))) resolve(stdout)
        else reject(new UserError(`GitHub did not answer: ${stderr.trim().split('\n').at(-1) || error.message}`))
      })
    })
}
