import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import type { Acceptance } from './accept.ts'
import { type Chats, type HubEvent, type PermissionAnswer, UserError } from './chats.ts'
import type { GitHub, MilestoneIssue, MilestoneIssues } from './github.ts'
import type { Paused } from './phase.ts'
import { projectId } from './projects.ts'
import type { Notice } from './push.ts'
import type { Store, WorkRecord } from './store.ts'
import { remoteOf } from './worktrees.ts'

/**
 * Chains of workflows: a milestone's packages, planned already, run in the order they need each other onto one branch (a
 * release branch), each in a workflow of its own with a fresh context, unattended. Those that do not need each other run
 * at the same time.
 *
 * The person makes one with New chain in the project's Workflows: a milestone on GitHub, whose open issues are its
 * packages, each saying which it comes after (`After: m3.2-b3, m3.2-b4`, `Depends on #12`, or GitHub's own "blocked
 * by"); they choose which, what each comes after, how many at once, and the branch, and it starts. Claude drafts one in
 * a workflow asked to, too (`chain_plan`): the person changes that draft in the project's Workflows and starts it.
 *
 * A step starts once the steps it comes after are accepted, as many at once as the chain allows, the first in the list
 * first. It gets a workflow made on the chain's branch as it stands, in auto permission mode, with its brief typed in (a
 * package's: its issue), what the steps before it did, and which steps run beside it. While the chain runs, a step's
 * questions take the option Claude marked (Recommended), or the first, and its plan is approved; any other request waits
 * for the person, who is told. Its work, presented as any (`work_ready`), is accepted once its pull request's checks
 * pass, which merges it into the branch and starts what waited for it; failing checks and conflicts go back to it, a few
 * times. A pull request without checks waits a little for them to start (`due`); where the repository runs none, it is
 * accepted as the step's turn ends.
 *
 * A package's issue closes as its work is merged into the chain's branch. GitHub closes an issue itself only for a pull
 * request into the default branch, and a step cannot: its part ends before the merge. The milestone stays the person's to
 * close, once the branch is released.
 *
 * The chain merges one step at a time, and never work that was checked without what went in beside it: a step whose
 * branch lacks another's merge is sent back to merge the chain's branch in, check the two together and present it again.
 * That is what a merge queue does, with the step's own Claude as the one that checks: a project may have no checks on
 * GitHub.
 *
 * A step whose turn ends on work it left running (a gate in the background, say) is woken by that work, and the chain
 * waits for it. A step that ends its turn without presenting its work, and with nothing left running, pauses for the
 * person, and what comes after it waits; the rest of the chain goes on. The person answers in its workflow, and it goes
 * on as they do. Its work accepted in the app counts as the chain's own.
 *
 * A chain that does not run, a draft or one that is over, is archived as a workflow is: out of the list, kept under
 * Archived, and brought back from there. A draft can be discarded instead, which takes it away for good.
 *
 * Chains are kept in the hub's key-value store. Each look at a running or paused chain works out from its steps'
 * workflows where they stand, so it goes on after the hub restarts (schematic's own accepted work restarts it).
 */

const exec = promisify(execFile)

const KEY = 'chains'
/** How many steps run at the same time unless the person says, and at most: each is a claude and its checks on this machine. */
const AT_ONCE = 3
const AT_ONCE_LIMIT = 6
const TITLE_LIMIT = 200
const TEXT_LIMIT = 20_000
/** How much of each step's summary the steps after it are told. */
const SUMMARY_TOLD = 1_200
/** How often a step's work goes back to it (failing checks, conflicts) before it pauses instead. */
const RETURNS = 3
const RECOMMENDED = /\(recommended\)/i
/** How long a step at rest waits on what it left running, which never woke it, before it pauses for the person. */
const WAIT_MS = 2 * 60 * 60_000
/** How much of a milestone's description every step reads, as the chain's goal. */
const GOAL_LIMIT = 4_000
const NO_REMOTE = "the project has no remote: a chain's steps go in as pull requests"

export type ChainState = 'draft' | 'running' | 'paused' | 'done' | 'stopped'

export type ChainStep = {
  title: string
  brief: string
  /** The issue it does, for a package of a milestone. */
  issue?: number
  /** The steps it comes after, by number (1 is the first), each before it in the list: it starts once all are accepted. */
  after: number[]
  /** The step's workflow, once it started. */
  chatId: string | null
  /** Its pull request, Claude's summary of it and the commit that merged it, once accepted. */
  accepted: { pull: number; summary: string; merged: string | null } | null
  /** How often its work went back to it. */
  returned: number
  /** The steps accepted while it was at work that it was told to merge in, by number. */
  told: number[]
  /** Why it paused by itself: it waits for the person, and the rest of the chain goes on. */
  reason: string | null
}

export type Chain = {
  id: string
  projectPath: string
  /** The workflow Claude drafted it in; null for one made of a milestone's packages. */
  chatId: string | null
  title: string
  /** What it delivers as a whole: every step reads it. */
  goal: string
  /** The branch every step builds on and goes into. */
  base: string
  /** `paused` by the person; one whose every step waits for them reads as paused too (`view`). */
  state: ChainState
  steps: ChainStep[]
  /** How many of its steps run at the same time, at most. */
  atOnce: number
  /** Put away by the person, under Archived: never one that runs or is paused. */
  archived: boolean
  at: number
}

/** Where a step stands, as the app shows it; `due`: presented without checks, and accepted shortly unless some start. */
export type StepState = 'waiting' | 'working' | 'asking' | 'presented' | 'due' | 'paused' | 'accepted' | 'dropped'
export type ChainView = Omit<Chain, 'steps'> & { projectId: string; steps: (ChainStep & { state: StepState })[] }

export type ChainsOptions = {
  /** Where a milestone's packages are read, and closed once merged; and whether a repository runs checks at all. */
  github?: Pick<GitHub, 'milestoneIssues' | 'closeIssue' | 'runsChecks'>
  /** Tells the person's devices: a chain that needs them, paused, or done. */
  notify?: (notice: Notice) => void
  /** Between two looks at a running chain. */
  everyMs?: number
  /** How long a pull request with no checks waits before it is accepted, where some may still start. */
  quietMs?: number
  /** After a step's turn ends, before the chain looks whether it presented its work. */
  settleMs?: number
  /** How long a step at rest waits on what its turn left running before it pauses. */
  waitMs?: number
}

/**
 * The answers a step's questions (AskUserQuestion's input) take, in their order: the option Claude marked
 * (Recommended), or else the first; where several are taken, every one marked, or else the first.
 */
export function recommended(input: unknown): string[] | undefined {
  const questions = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(questions) || questions.length === 0) return undefined
  return questions.map((question: unknown) => {
    const asked = (question ?? {}) as { options?: unknown; multiSelect?: unknown }
    const labels = (Array.isArray(asked.options) ? asked.options : [])
      .map((option: unknown) => (option as { label?: unknown } | null)?.label)
      .filter((label): label is string => typeof label === 'string' && label.trim() !== '')
    const first = labels[0]
    if (first === undefined) return 'Nobody is here to answer: decide on the merits yourself.'
    const marked = labels.filter((label) => RECOMMENDED.test(label))
    if (asked.multiSelect === true) return (marked.length > 0 ? marked : [first]).join(', ')
    return marked[0] ?? first
  })
}

/** An open issue of a milestone, offered as a step of its chain, where it comes in the order the issues give. */
export type ChainPackage = {
  number: number
  /** What the packages after it name it by: `m3.2-b3`, else `#12`. */
  name: string
  title: string
  url: string
  labels: string[]
  /** The issues of the milestone it comes after, as it says or GitHub does; `open`: not done yet. */
  after: { number: number; name: string; open: boolean }[]
  /** Whether it says what it comes after, if only `After: nothing`; one that does not follows the step before it. */
  says: boolean
  /** Offered as work: named as a package (`m3.2-b3 …`), where its milestone names them so, and no question. */
  picked: boolean
}

/** What a milestone's chain is made of: the milestone, and its open issues as packages, each after those it needs. */
export type ChainPackages = { milestone: { number: number; title: string }; packages: ChainPackage[] }

/** The name a package goes by: the first word of its title where it is one (`m3.2-b3`, `WP-12`, `B1`), else `#12`. */
export function packageName(issue: Pick<MilestoneIssue, 'number' | 'title'>): string {
  const [first, ...rest] = issue.title.trim().split(/\s+/)
  const word = (first ?? '').replace(/:$/, '')
  return rest.length > 0 && word.length <= 24 && /^[\w][\w.-]*$/.test(word) && /\d/.test(word) && /[a-z]/i.test(word) ? word : `#${issue.number}`
}

/** A line that says what an issue comes after: `After: m3.2-o2`, `**Depends on:** #12`, `Blocked by #12`. */
const AFTER_LINE = /^[\s>*+-]*(?:\*\*|__)?(?:after|depends on|blocked by|requires)(?:\*\*|__)?(?:\s*:|(?=\s+#\d))(.*)$/gim
/** What such a line says comes later, up to the end of its sentence: "It merges before m4-u4, which adds to it." */
const BEFORE_OTHERS = /\bbefore\b.*?(?=\.\s|$)/gi
/** Parts of the package itself that wait: "#569, #522 and #525 wait for m4-d2" comes after m4-d2 alone. */
const OWN_PARTS = /(?:#\d+(?:\s*,\s*|\s+and\s+)?)+\s*waits?\s+for\b/gi
/** The last package, which names no other: `After: every other package`. */
const EVERY_OTHER = /\b(?:every|all)\s+(?:the\s+)?(?:others?\b|(?:other\s+)?(?:work\s+)?(?:packages?|issues?|steps?)\b)/i
/** One that can start right away: `After: nothing`. */
const NOTHING = /^[\s*_]*(?:(?:nothing|none)\b|[-–—]\s*$)/i

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What an issue says it comes after: issues of the milestone, every other package, or nothing; or it does not say. */
type Said = { after: number[]; every: boolean; says: boolean }

/** What one issue of the milestone says it comes after, and what GitHub says blocks it. */
function saidOf(issue: MilestoneIssue, all: readonly MilestoneIssue[]): Said {
  const found = new Set(issue.blockedBy)
  let every = false
  let nothing = false
  for (const [, line = ''] of issue.body.matchAll(AFTER_LINE)) {
    const said = line.replaceAll(BEFORE_OTHERS, '').replaceAll(OWN_PARTS, '')
    if (EVERY_OTHER.test(said)) every = true
    if (NOTHING.test(said.replace(/^\s*(?:\*\*|__)/, ''))) nothing = true
    for (const [, number] of said.matchAll(/#(\d+)\b/g)) found.add(Number(number))
    for (const other of all) {
      const name = packageName(other)
      if (!name.startsWith('#') && new RegExp(`(?<![\\w.-])${escaped(name)}(?![\\w-])`, 'i').test(said)) found.add(other.number)
    }
  }
  found.delete(issue.number)
  const after = [...found].filter((number) => all.some((other) => other.number === number))
  return { after, every, says: after.length > 0 || every || nothing }
}

/** Whether an issue is offered as work: named as a package, where its milestone names them so, and no question. */
function offered(issue: MilestoneIssue, named: boolean): boolean {
  return (!named || !packageName(issue).startsWith('#')) && !issue.labels.some((label) => /question/i.test(label))
}

/** What each issue of the milestone comes after: those it says; one after every other package, those open it can. */
function aftersOf(issues: readonly MilestoneIssue[], named: boolean): Map<number, Said> {
  const said = new Map(issues.map((issue) => [issue.number, saidOf(issue, issues)]))
  const leadsTo = (from: number, to: number, seen = new Set<number>()): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (said.get(from)?.after ?? []).some((number) => leadsTo(number, to, seen))
  }
  for (const [number, one] of said) {
    if (!one.every) continue
    // Not one that comes after it, nor another that comes after every other: they would wait on each other.
    const others = issues.filter((other) => other.state === 'open' && offered(other, named) && said.get(other.number)?.every !== true && !leadsTo(other.number, number))
    one.after = [...new Set([...one.after, ...others.map((other) => other.number)])]
  }
  return said
}

/**
 * A milestone's open issues as the packages of a chain, in the order they come after each other: each after those it
 * names, the one with the longest line of packages waiting on it first, then the one after the package before it, then
 * by name (b2 before b10). Those that wait on each other in a circle follow by name; those not offered (a question)
 * come last.
 */
export function packagesOf(issues: readonly MilestoneIssue[]): ChainPackage[] {
  const open = issues.filter((issue) => issue.state === 'open')
  const isOpen = new Set(open.map((issue) => issue.number))
  const named = open.some((issue) => !packageName(issue).startsWith('#'))
  const said = aftersOf(issues, named)
  const waits = new Map(open.map((issue) => [issue.number, (said.get(issue.number)?.after ?? []).filter((number) => isOpen.has(number))]))
  // How long the line of open packages after each is: those first keep the chain moving.
  const depth = new Map<number, number>()
  const depthOf = (number: number, seen: Set<number>): number => {
    const known = depth.get(number)
    if (known !== undefined) return known
    if (seen.has(number)) return 0
    seen.add(number)
    const deeper = open.filter((other) => waits.get(other.number)?.includes(number)).map((other) => depthOf(other.number, seen))
    seen.delete(number)
    const found = 1 + Math.max(0, ...deeper)
    depth.set(number, found)
    return found
  }
  const byName = (a: MilestoneIssue, b: MilestoneIssue): number => packageName(a).localeCompare(packageName(b), undefined, { numeric: true }) || a.number - b.number
  const ordered: MilestoneIssue[] = []
  let left = open
  while (left.length > 0) {
    const waiting = new Set(left.map((issue) => issue.number))
    const ready = left.filter((issue) => (waits.get(issue.number) ?? []).every((number) => !waiting.has(number)))
    // Of two as far from the end, the one after the package placed last keeps its line together.
    const last = ordered.at(-1)?.number ?? 0
    const follows = (issue: MilestoneIssue): number => ((waits.get(issue.number) ?? []).includes(last) ? 1 : 0)
    const first = (a: MilestoneIssue, b: MilestoneIssue): number => depthOf(b.number, new Set()) - depthOf(a.number, new Set()) || follows(b) - follows(a) || byName(a, b)
    const next = (ready.length > 0 ? ready.sort(first) : [...left].sort(byName))[0] as MilestoneIssue
    ordered.push(next)
    left = left.filter((issue) => issue !== next)
  }
  const packages = ordered.map((issue) => ({
    number: issue.number,
    name: packageName(issue),
    title: issue.title,
    url: issue.url,
    labels: issue.labels,
    after: (said.get(issue.number)?.after ?? []).map((number) => {
      const other = issues.find((found) => found.number === number) as MilestoneIssue
      return { number, name: packageName(other), open: other.state === 'open' }
    }),
    says: said.get(issue.number)?.says === true,
    picked: offered(issue, named),
  }))
  // Those not offered after the packages: they are no step of the chain unless the person says so.
  return [...packages.filter((found) => found.picked), ...packages.filter((found) => !found.picked)]
}

/** What a package's step is told to do: its issue, planned already, done the project's way. */
export function packageBrief(issue: Pick<MilestoneIssue, 'number'>): string {
  return `Do issue #${issue.number} on GitHub. It is planned already and is this step's brief: read it (\`gh issue view ${issue.number}\`) and do it as it says, the way this project does its work.`
}

const newId = (): string => randomBytes(6).toString('base64url').replaceAll(/[-_]/g, 'x')

function clip(text: string, limit: number): string {
  const kept = text.trim()
  return kept.length > limit ? `${kept.slice(0, limit - 1).trimEnd()}…` : kept
}

/** The steps that come after one, by number: those that name it, and those after them. */
function comingAfter(steps: readonly Pick<ChainStep, 'after'>[], number: number): Set<number> {
  const found = new Set<number>()
  steps.forEach((step, at) => {
    if (step.after.some((before) => before === number || found.has(before))) found.add(at + 1)
  })
  return found
}

/**
 * What a step's workflow is told first: where it stands in the chain and that it runs unattended, the chain's goal, what
 * the steps before it did, its brief, the steps that may run beside it, and those still to come.
 */
export function stepPrompt(chain: Pick<Chain, 'title' | 'goal' | 'base' | 'steps'>, index: number): string {
  const step = chain.steps[index]
  if (step === undefined) throw new Error(`the chain has no step ${index + 1}`)
  const lines = [
    `Step ${index + 1} of ${chain.steps.length} of the chain "${chain.title}", onto ${chain.base}. It runs unattended: nobody reads along. Decide on the merits yourself rather than ask; a question you ask anyway takes its (Recommended) option.`,
    '',
    'The chain as a whole:',
    chain.goal,
  ]
  const all = chain.steps.map((one, at) => ({ ...one, number: at + 1 }))
  const before = all.filter((one) => one.accepted !== null)
  if (before.length > 0) {
    lines.push('', `Done before this step, and merged into ${chain.base}, which your worktree starts from:`)
    for (const done of before) {
      lines.push(`${done.number}. ${done.title} (pull request #${done.accepted?.pull})`)
      if (done.accepted?.summary) lines.push(clip(done.accepted.summary, SUMMARY_TOLD))
    }
  }
  lines.push('', `This step: ${step.title}`, step.brief)
  const later = comingAfter(chain.steps, index + 1)
  const beside = all.filter((one) => one.number !== index + 1 && one.accepted === null && !later.has(one.number))
  if (beside.length > 0) {
    lines.push('', `Beside this step, each in a workflow of its own that may run at the same time and goes into ${chain.base} when it is done: leave their work to them.`)
    for (const one of beside) lines.push(`${one.number}. ${one.title}`)
  }
  if (later.size > 0) {
    lines.push('', 'Still to come, each a step of its own: leave their work to them.')
    for (const one of all) if (later.has(one.number)) lines.push(`${one.number}. ${one.title}`)
  }
  lines.push(
    '',
    ...(beside.length > 0
      ? [
          `${chain.base} may move on while you work. Before your last check, merge it in (\`git fetch origin ${chain.base} && git merge origin/${chain.base}\`), so that what you check and present is your work together with theirs: the chain accepts no work that lacks what went in beside it.`,
          '',
        ]
      : []),
    `When the step is done and checked, open its pull request into ${chain.base} (\`gh pr create --base ${chain.base}\`) and present it with work_ready: the chain accepts it once its checks pass. To wait on something long, a gate say, run it in the background: its end wakes you, and the chain waits for it. If it cannot be done without the person, say why and end your turn with nothing left running: the step pauses for them.`,
  )
  return lines.join('\n')
}

/**
 * What a step's model and effort are chosen by (`Chats.judge`): its own work, not the chain's. A package is only named:
 * then its issue is read, and says it.
 */
function workOf(step: Pick<ChainStep, 'title' | 'brief' | 'issue'>): string {
  return step.issue === undefined ? `${step.title}\n\n${step.brief}` : `Do #${step.issue}`
}

function text(value: unknown, what: string, limit: number): string {
  if (typeof value !== 'string' || value.trim() === '') throw new UserError(`give ${what}`)
  if (value.trim().length > limit) throw new UserError(`${what} may have at most ${limit} characters`)
  return value.trim()
}

/** A step not started yet. */
const newStep = (step: Pick<ChainStep, 'title' | 'brief' | 'after' | 'issue'>): ChainStep => ({ ...step, chatId: null, accepted: null, returned: 0, told: [], reason: null })

/**
 * The steps as drafted or changed, each a title and a brief, ready to run. Each comes after the steps it names by number,
 * which stand before it in the list, so none can wait on each other; one that does not say, after the step before it.
 */
export function stepsOf(value: unknown): ChainStep[] {
  if (!Array.isArray(value) || value.length === 0) throw new UserError('give the chain its steps, in order')
  return value.map((item: unknown, at) => {
    const step = (item ?? {}) as { title?: unknown; brief?: unknown; after?: unknown }
    return newStep({ title: text(step.title, `step ${at + 1} a title`, TITLE_LIMIT), brief: text(step.brief, `step ${at + 1} a brief`, TEXT_LIMIT), after: afterFrom(step.after, at) })
  })
}

/** What the step at a place comes after, as asked: numbers of steps before it; without, the step before it. */
function afterFrom(value: unknown, at: number): number[] {
  if (value === undefined || value === null) return at === 0 ? [] : [at]
  if (!Array.isArray(value)) throw new UserError(`say what step ${at + 1} comes after as a list of step numbers: [] for nothing`)
  for (const number of value as unknown[]) {
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > at) {
      throw new UserError(at === 0 ? 'step 1 comes first: it can come after no other' : `step ${at + 1} can come after the steps before it only (1${at > 1 ? ` to ${at}` : ''}), not ${JSON.stringify(number)}`)
    }
  }
  return [...new Set(value as number[])].sort((a, b) => a - b)
}

/** How many steps run at the same time, as asked. */
function atOnceFrom(value: unknown): number {
  if (value === undefined) return AT_ONCE
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > AT_ONCE_LIMIT) throw new UserError(`a chain runs 1 to ${AT_ONCE_LIMIT} steps at the same time`)
  return value
}

/** A chain as an older schematic kept it, whose steps ran one after another and which paused as a whole. */
function upgraded(kept: Chain & { reason?: string | null }): Chain {
  const { reason = null, ...chain } = kept
  const current = chain.steps.findIndex((step) => step.accepted === null)
  const halted = chain.state === 'paused' && reason !== null
  return {
    ...chain,
    // Kept while its steps were planned in a workflow, as New chain once did: a draft without them.
    state: (chain.state as string) === 'planning' ? 'draft' : halted ? 'running' : chain.state,
    atOnce: chain.atOnce ?? AT_ONCE,
    archived: chain.archived ?? false,
    steps: chain.steps.map((step, at) => ({ ...step, after: step.after ?? (at === 0 ? [] : [at]), told: step.told ?? [], reason: step.reason ?? (halted && at === current ? reason : null) })),
  }
}

function said(error: unknown): string {
  if (error instanceof UserError) return error.message
  const failed = error as { stderr?: unknown; message?: unknown }
  const told = typeof failed.stderr === 'string' && failed.stderr.trim() !== '' ? failed.stderr : String(failed.message ?? error)
  return told.trim().split('\n').at(-1)?.replace(/^(fatal|error): /, '') ?? ''
}

const runs = (chain: Chain): boolean => chain.state === 'running' || chain.state === 'paused'
/** "step 2 (#8)", "steps 2 (#8) and 4 (#9)". */
function stepsNamed(chain: Chain, numbers: readonly number[]): string {
  const named = numbers.map((number) => `${number} (#${chain.steps[number - 1]?.accepted?.pull})`)
  return `${named.length === 1 ? 'step' : 'steps'} ${named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`}`
}

export class Chains extends EventEmitter<{ chain: [ChainView] }> {
  private readonly store: Store
  private readonly chats: Chats
  private readonly acceptance: Acceptance
  private readonly github: Pick<GitHub, 'milestoneIssues' | 'closeIssue' | 'runsChecks'> | undefined
  private readonly notify: (notice: Notice) => void
  private readonly everyMs: number
  private readonly quietMs: number
  private readonly settleMs: number
  private readonly waitMs: number
  /** The chains as kept: read once, written through. */
  private kept: Chain[] | undefined
  /** Each chain's line: one look at a time, in order. */
  private readonly lines = new Map<string, Promise<unknown>>()
  /** The works presented without checks that are accepted shortly, unless some start: told by the last look at each. */
  private readonly due = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  private closed = false

  constructor(store: Store, chats: Chats, acceptance: Acceptance, options: ChainsOptions = {}) {
    super()
    this.store = store
    this.chats = chats
    this.acceptance = acceptance
    this.github = options.github
    this.notify = options.notify ?? (() => undefined)
    this.everyMs = options.everyMs ?? 30_000
    this.quietMs = options.quietMs ?? 90_000
    this.settleMs = options.settleMs ?? 3_000
    this.waitMs = options.waitMs ?? WAIT_MS
    // The conflicts of a step at work are the chain's to send back, which counts them; of one it paused, the gate's.
    acceptance.seenTo = (chatId) => this.unattended(chatId)
    // The lists say of a workflow that it is paused, as its chain does.
    chats.pausedIn = (chatId) => this.pausedAt(chatId)
  }

  /** Hears the chats, and looks at the running and paused chains now and every while. */
  open(): void {
    this.chats.on('hub', (hub) => this.heard(hub))
    this.timer = setInterval(() => this.lookAll(), this.everyMs)
    this.timer.unref()
    this.lookAll()
  }

  /** Stops looking; what a chain does now ends first. */
  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.timer)
    await Promise.all(this.lines.values())
  }

  // What the app asks, and the person does.

  /** A project's chains, newest first: those in sight, or those archived. */
  list(projectPath: string, archived = false): ChainView[] {
    return this.all()
      .filter((chain) => chain.projectPath === projectPath && chain.archived === archived)
      .sort((a, b) => b.at - a.at)
      .map((chain) => this.view(chain))
  }

  /** Changes a draft: its title, goal and steps; and of any chain not over, how many steps run at the same time. */
  async edit(id: string, patch: { title?: unknown; goal?: unknown; steps?: unknown; atOnce?: unknown }): Promise<ChainView> {
    const changed = await this.serial(id, async () => {
      const chain = this.find(id)
      if (chain.state !== 'draft' && (patch.title !== undefined || patch.goal !== undefined || patch.steps !== undefined)) {
        throw new UserError('only a draft changes: stop the chain, and ask Claude for a new one')
      }
      if (chain.state !== 'draft' && !runs(chain)) throw new UserError('this chain is over already')
      return this.update(id, {
        ...(patch.title === undefined ? {} : { title: text(patch.title, 'the chain a title', TITLE_LIMIT) }),
        ...(patch.goal === undefined ? {} : { goal: text(patch.goal, 'the goal', TEXT_LIMIT) }),
        ...(patch.steps === undefined ? {} : { steps: stepsOf(patch.steps) }),
        ...(patch.atOnce === undefined ? {} : { atOnce: atOnceFrom(patch.atOnce) }),
      })
    })
    if (changed.state === 'running') this.look(id)
    return this.view(changed)
  }

  /**
   * Starts a draft, pauses or resumes a running chain, or stops it: the steps at work go on as any workflow. Archives
   * one that does not run, or restores it. Or discards a draft: the workflow it was drafted in stays. Resuming takes on
   * the steps that paused by themselves too.
   */
  async act(id: string, action: string): Promise<ChainView> {
    if (action === 'discard') return this.serial(id, async () => this.discard(id))
    await this.serial(id, async () => {
      const chain = this.find(id)
      if (action === 'start') {
        if (chain.state !== 'draft') throw new UserError('this chain has started already')
        if (chain.steps.length === 0) throw new UserError('this chain has no steps: give it some, or discard it')
        this.alone(chain.projectPath, await this.checkBase(chain.projectPath, chain.base))
        this.update(id, { state: 'running', archived: false })
      } else if (action === 'pause') {
        if (chain.state !== 'running') throw new UserError('this chain is not running')
        this.update(id, { state: 'paused' })
      } else if (action === 'resume') {
        const held = chain.steps.flatMap((step, at) => (step.accepted === null && step.reason !== null ? [at] : []))
        if (chain.state !== 'paused' && (chain.state !== 'running' || held.length === 0)) throw new UserError('this chain is not paused')
        // One the person paused goes on as a whole; of a running one, the steps that paused by themselves.
        const again = chain.state === 'paused' ? this.atWork(chain) : this.atWork(chain).filter((at) => held.includes(at))
        this.update(id, { state: 'running', steps: chain.steps.map((step, at) => (held.includes(at) || again.includes(at) ? { ...step, reason: null, returned: 0 } : step)) })
        for (const at of again) {
          const chatId = chain.steps[at]?.chatId as string
          if (this.resting(chatId) && this.store.openWork(chatId) === undefined && !this.store.hasEvent(chatId, 'work.accepted')) {
            await this.chats.send(chatId, 'The person resumed the chain: go on with your step, and present it with work_ready when it is done and checked.')
          }
        }
      } else if (action === 'stop') {
        if (chain.state === 'done' || chain.state === 'stopped') throw new UserError('this chain is over already')
        this.update(id, { state: 'stopped' })
      } else if (action === 'archive') {
        if (runs(chain)) throw new UserError('this chain is not over: stop it first, then archive it')
        this.update(id, { archived: true, at: chain.at })
      } else if (action === 'restore') {
        if (!chain.archived) throw new UserError('this chain is not archived')
        this.update(id, { archived: false, at: chain.at })
      } else {
        throw new UserError(`a chain cannot ${action}`)
      }
    })
    this.look(id)
    return this.view(this.find(id))
  }

  /** New chain: a milestone's open issues, as the packages of its chain, in the order they come after each other. */
  async packages(projectPath: string, milestone: number): Promise<ChainPackages> {
    const read = await this.milestone(projectPath, milestone)
    return { milestone: { number: read.number, title: read.title }, packages: packagesOf(read.issues) }
  }

  /**
   * New chain: the milestone's packages the person chose, each after those they left it after, run onto the branch they
   * chose, starting now. Each step is told its issue; the issues are read again here, so each is one of the milestone's,
   * still open.
   */
  async run(projectPath: string, asked: Record<string, unknown>): Promise<ChainView> {
    const number = asked.milestone
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) throw new UserError('a milestone is known by its number')
    if (!Array.isArray(asked.steps) || asked.steps.length === 0) throw new UserError("choose the milestone's issues the chain does, in order")
    const chosen = asked.steps.map((step: unknown) => (step ?? {}) as { issue?: unknown; after?: unknown })
    const places = new Map(chosen.map((step, at) => [step.issue, at + 1]))
    if (places.size !== chosen.length) throw new UserError('each issue is one step: choose it once')
    if (typeof asked.base !== 'string' || asked.base.trim() === '') throw new UserError('choose the branch every step builds on and goes into')
    const atOnce = atOnceFrom(asked.atOnce)
    const base = await this.checkBase(projectPath, asked.base.trim())
    this.alone(projectPath, base)
    const read = await this.milestone(projectPath, number)
    const steps = chosen.map((wanted, at): ChainStep => {
      const issue = read.issues.find((found) => found.number === wanted.issue)
      if (issue === undefined) throw new UserError(`#${String(wanted.issue)} is not an issue of the milestone ${read.title}`)
      if (issue.state !== 'open') throw new UserError(`#${issue.number} is closed: it is done already`)
      // By their issues, as the app knows them; by their numbers in the chain from here on.
      const before = Array.isArray(wanted.after)
        ? wanted.after.map((other: unknown) => {
            const place = places.get(other)
            if (place === undefined || place > at) throw new UserError(`#${issue.number} comes after #${String(other)}, which is not before it in the chain`)
            return place
          })
        : wanted.after
      return newStep({ title: clip(issue.title, TITLE_LIMIT), brief: packageBrief(issue), after: afterFrom(before, at), issue: issue.number })
    })
    const goal =
      read.description.trim() === ''
        ? `The milestone ${read.title} on GitHub: its packages, planned already, each after those it needs.`
        : `The milestone ${read.title} on GitHub:\n${clip(read.description, GOAL_LIMIT)}`
    const chain: Chain = { id: newId(), projectPath, chatId: null, title: read.title, goal, base, state: 'running', steps, atOnce, archived: false, at: Date.now() }
    this.add(chain)
    this.look(chain.id)
    return this.view(chain)
  }

  private async milestone(projectPath: string, number: number): Promise<MilestoneIssues> {
    if (this.github === undefined) throw new UserError('this hub reads no GitHub')
    return this.github.milestoneIssues(projectPath, number)
  }

  /** Refuses a second chain onto a branch one runs onto: their steps would build on each other's work half done. */
  private alone(projectPath: string, base: string): void {
    if (this.all().some((chain) => chain.projectPath === projectPath && chain.base === base && runs(chain))) {
      throw new UserError(`a chain runs onto ${base} already: let it finish, or stop it first`)
    }
  }

  /** Takes a draft away; the workflow it was drafted in stays. */
  private discard(id: string): ChainView {
    const chain = this.find(id)
    if (chain.state !== 'draft') throw new UserError('only a chain not started is discarded: stop this one instead')
    this.write(this.all().filter((found) => found.id !== id))
    const view = this.view(chain)
    this.emit('chain', view)
    return view
  }

  /** Whether a chat is a step a running chain is at: nobody attends it, so its turns tell nobody. */
  unattended(chatId: string): boolean {
    const found = this.stepOf(chatId)
    return found !== undefined && found.chain.state === 'running' && found.step.reason === null
  }

  /** How a workflow is paused as a step of a chain not over: by itself, with why, or as the person paused the chain. */
  private pausedAt(chatId: string): Paused | undefined {
    const found = this.stepOf(chatId)
    if (found === undefined || (found.step.reason === null && found.chain.state !== 'paused')) return undefined
    return { reason: found.step.reason }
  }

  // What Claude asks.

  /**
   * Claude's draft of a chain (`chain_plan`), for the person, in place of the draft it made before, unless they archived
   * that one to keep it; without a branch, the workflow's own.
   */
  async draft(chatId: string, asked: Record<string, unknown>): Promise<string> {
    const chat = this.chats.get(chatId)
    const title = text(asked.title, 'the chain a title', TITLE_LIMIT)
    const goal = text(asked.goal, 'the goal: what the chain delivers as a whole, which every step reads', TEXT_LIMIT)
    const steps = stepsOf(asked.steps)
    const base = await this.checkBase(chat.projectPath, typeof asked.base === 'string' && asked.base.trim() !== '' ? asked.base.trim() : chat.base)
    const replaced = this.all().filter((chain) => chain.chatId === chatId && chain.state === 'draft' && !chain.archived)
    this.write(this.all().filter((chain) => !replaced.includes(chain)))
    for (const chain of replaced) this.emit('chain', this.view(chain))
    // A new one, so changes not saved to the one before stay apart.
    this.add({ id: newId(), projectPath: chat.projectPath, chatId, title, goal, base, state: 'draft', steps, atOnce: AT_ONCE, archived: false, at: Date.now() })
    return (
      `Drafted as a chain of ${steps.length} step${steps.length === 1 ? '' : 's'} onto ${base}. The person finds it in the project's Workflows in schematic, ` +
      'changes what they want and starts it, or asks you to change it: call chain_plan again then, and the new draft takes the place of this one. ' +
      'End your turn now, with one short line at most.'
    )
  }

  /** The branch the steps build on: the one asked, or the remote's default; refused where the remote has none. */
  private async checkBase(projectPath: string, wanted: string | null): Promise<string> {
    const remote = await remoteOf(projectPath)
    if (remote === null) throw new UserError(NO_REMOTE)
    const git = async (args: string[]) => (await exec('git', ['-C', projectPath, ...args], { timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim()
    let base = wanted ?? ''
    if (base.startsWith(`${remote}/`)) base = base.slice(remote.length + 1)
    if (base === '') base = (await git(['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '')).slice(remote.length + 1)
    if (base === '' || base.startsWith('-')) throw new UserError('name the branch every step builds on and goes into (`base`), as the remote has it')
    const found = await git(['ls-remote', '--heads', remote, `refs/heads/${base}`]).catch((error: unknown) => {
      throw new UserError(`${remote} did not answer: ${said(error)}`)
    })
    if (found === '') throw new UserError(`${remote} has no branch ${base}: name one of its branches, as \`git branch -r\` lists them`)
    return base
  }

  // Kept.

  private all(): Chain[] {
    this.kept ??= (JSON.parse(this.store.get(KEY) ?? '[]') as Chain[]).map(upgraded)
    return this.kept
  }

  private write(chains: Chain[]): void {
    this.kept = chains
    this.store.set(KEY, JSON.stringify(chains))
  }

  private add(chain: Chain): void {
    this.write([...this.all(), chain])
    this.emit('chain', this.view(chain))
  }

  private find(id: string): Chain {
    const chain = this.all().find((found) => found.id === id)
    if (chain === undefined) throw new UserError('there is no such chain')
    return chain
  }

  /** Changes a chain as it is now, and tells the app, of its steps' workflows that pause or go on by it too; `at` in the change keeps its place among the others. */
  private update(id: string, patch: Partial<Chain>): Chain {
    const chain = { ...this.find(id), at: Date.now(), ...patch }
    const workflows = chain.steps.flatMap(({ chatId }) => (chatId === null ? [] : [chatId]))
    const before = workflows.map((chatId) => this.pausedAt(chatId)?.reason)
    this.write(this.all().map((found) => (found.id === id ? chain : found)))
    this.emit('chain', this.view(chain))
    for (const [at, chatId] of workflows.entries()) if (this.pausedAt(chatId)?.reason !== before[at]) this.chats.restate(chatId)
    return chain
  }

  private updateStep(id: string, index: number, patch: Partial<ChainStep>): Chain {
    return this.update(id, { steps: this.find(id).steps.map((step, at) => (at === index ? { ...step, ...patch } : step)) })
  }

  view(chain: Chain): ChainView {
    const steps = chain.steps.map((step) => ({ ...step, state: this.stateOf(chain, step) }))
    return { ...chain, state: chain.state === 'running' && this.stuck(chain) ? 'paused' : chain.state, projectId: projectId(chain.projectPath), steps }
  }

  private stateOf(chain: Chain, step: ChainStep): StepState {
    if (step.accepted !== null) return 'accepted'
    if (step.reason !== null && chain.state !== 'stopped') return 'paused'
    if (step.chatId === null || this.store.chat(step.chatId) === undefined) return chain.state === 'stopped' ? 'dropped' : 'waiting'
    if (!runs(chain)) return 'working'
    const work = this.store.openWork(step.chatId)
    if (work !== undefined) return chain.state === 'running' && this.due.has(work.id) ? 'due' : 'presented'
    return this.chats.get(step.chatId).asks.length > 0 ? 'asking' : 'working'
  }

  /** The step of a running or paused chain that a chat does now: started, and its work not accepted yet. */
  private stepOf(chatId: string): { chain: Chain; index: number; step: ChainStep } | undefined {
    for (const chain of this.all()) {
      if (!runs(chain)) continue
      const index = chain.steps.findIndex((step) => step.chatId === chatId && step.accepted === null)
      const step = chain.steps[index]
      if (step !== undefined) return { chain, index, step }
    }
    return undefined
  }

  /** The steps started and not accepted yet, those that paused by themselves too, by their place. */
  private atWork(chain: Chain): number[] {
    return chain.steps.flatMap((step, at) => (step.accepted === null && step.chatId !== null && this.store.chat(step.chatId) !== undefined ? [at] : []))
  }

  /** The steps that can start: not started, and all they come after accepted, by their place. */
  private ready(chain: Chain): number[] {
    const started = this.atWork(chain)
    return chain.steps.flatMap((step, at) =>
      step.accepted === null && step.reason === null && !started.includes(at) && step.after.every((number) => (chain.steps[number - 1]?.accepted ?? null) !== null) ? [at] : [],
    )
  }

  /** Whether every step that could go on waits for the person: nothing of the chain moves without them. */
  private stuck(chain: Chain): boolean {
    return chain.steps.some((step) => step.accepted === null && step.reason !== null) && this.ready(chain).length === 0 && this.atWork(chain).every((at) => chain.steps[at]?.reason !== null)
  }

  // The chain at work.

  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (): Promise<T> => (this.closed ? Promise.reject(new UserError('the hub is stopping')) : work())
    const next = (this.lines.get(id) ?? Promise.resolve()).then(run, run)
    this.lines.set(
      id,
      next.catch(() => undefined),
    )
    return next
  }

  private lookAll(): void {
    // A paused one too: its steps' work may have been accepted in the app meanwhile.
    for (const chain of this.all()) if (runs(chain)) this.look(chain.id)
  }

  /** Looks at a chain, after what it does now; `ended`: the step whose turn just ended. */
  private look(id: string, ended: string | null = null): void {
    void this.serial(id, () => this.step(id, ended)).catch((error: unknown) => {
      if (!this.closed) console.error(`chain ${id}: ${said(error)}`)
    })
  }

  /** What the chats say that a chain's step hears: a request, its work presented or accepted, its turn's end. */
  private heard(hub: HubEvent): void {
    if (hub.kind !== 'event' || this.closed) return
    const { chatId, type, data } = hub.event
    const found = this.stepOf(chatId)
    if (found === undefined) {
      if (type === 'work.accepted') this.acceptedAfterStop(chatId)
      return
    }
    const { chain, index, step } = found
    const attended = chain.state !== 'running' || step.reason !== null
    if (type === 'permission.ask' && !attended) return this.answer(chain, index, chatId, data)
    if (type.startsWith('permission.')) this.emit('chain', this.view(chain))
    // Its work accepted counts however the step or the chain was paused.
    if (type === 'work.accepted') return this.look(chain.id)
    if (chain.state !== 'running') return
    const main = data.agentId === undefined
    if (step.reason !== null) {
      // Paused by itself, it goes on as it does: a turn of its own (the person answered it, or what it left running woke
      // it), or its work presented.
      if ((type === 'turn.start' && main) || type === 'work.ready') this.goOn(chain.id, chatId)
      return
    }
    if (type === 'work.ready') this.look(chain.id)
    if (type === 'turn.end' && main && data.reason !== 'aborted') {
      setTimeout(() => this.look(chain.id, chatId), this.settleMs).unref()
    }
  }

  /** A chain stopped left its steps at work as workflows of their own: what one of them did is merged all the same. */
  private acceptedAfterStop(chatId: string): void {
    for (const chain of this.all()) {
      const step = chain.state === 'stopped' ? chain.steps.find((found) => found.chatId === chatId && found.accepted === null) : undefined
      if (step !== undefined) void this.serial(chain.id, () => this.closeIssue(chain, step)).catch(() => undefined)
    }
  }

  /** A step paused by itself goes on, as its workflow did. */
  private goOn(id: string, chatId: string): void {
    void this.serial(id, async () => {
      const found = this.stepOf(chatId)
      if (found === undefined || found.chain.state !== 'running' || found.step.reason === null) return
      this.updateStep(id, found.index, { reason: null, returned: 0 })
      this.chats.addEvent(chatId, 'notice', { text: 'The chain goes on with this step.', level: 'info' })
    }).then(
      () => this.look(id),
      () => undefined,
    )
  }

  /** A running step's request: its questions take the recommended options, its plan is approved, the rest wait. */
  private answer(chain: Chain, index: number, chatId: string, data: Record<string, unknown>): void {
    const tool = String(data.tool ?? '')
    const answers = tool === 'AskUserQuestion' ? recommended(data.input) : undefined
    const answer: PermissionAnswer | undefined = tool === 'ExitPlanMode' ? { allow: true } : answers === undefined ? undefined : { allow: true, answers }
    if (answer === undefined) {
      this.notify({ title: chain.title, body: `Step ${index + 1} needs you: Claude Code asks to use ${tool}.`, tag: `chain-${chain.id}-${index + 1}`, url: `/c/${chatId}` })
      this.emit('chain', this.view(chain))
      return
    }
    // The request is held once its event is told: it is answered right after.
    queueMicrotask(() => {
      try {
        this.chats.answer(chatId, String(data.askId), answer)
      } catch {
        // Answered meanwhile.
      }
    })
  }

  /**
   * Pauses a step by itself, for the person: in its workflow, and on their devices. What does not come after it goes on;
   * where nothing else can, the chain is paused as a whole.
   */
  private halt(id: string, index: number, reason: string): void {
    const chain = this.updateStep(id, index, { reason })
    const chatId = chain.steps[index]?.chatId ?? null
    const stuck = this.stuck(chain)
    const workflow = chatId !== null && this.store.chat(chatId) !== undefined ? chatId : null
    if (workflow !== null) this.chats.addEvent(workflow, 'notice', { text: `${stuck ? 'The chain paused here for you' : 'This step paused for you, and the rest of the chain goes on'}: ${reason}`, level: 'error' })
    this.notify({
      title: chain.title,
      body: stuck ? `Paused: ${clip(reason, 160)}` : `${clip(`${reason[0]?.toUpperCase()}${reason.slice(1)}`, 160)}; the rest goes on.`,
      tag: `chain-${id}-${index + 1}`,
      url: workflow === null ? `/p/${projectId(chain.projectPath)}` : `/c/${workflow}`,
    })
  }

  /** Whether a workflow is at rest: not at work, nothing queued, nothing asked. */
  private resting(chatId: string): boolean {
    const chat = this.chats.get(chatId)
    return (chat.status === 'idle' || chat.status === 'stopped') && chat.queue.length === 0 && chat.asks.length === 0
  }

  /**
   * Moves a chain on: takes in what was accepted, accepts the work of a step at work once its checks pass, starts the
   * steps nothing holds back any more, or ends it. A chain the person paused only takes in what they accepted in the app.
   */
  private async step(id: string, ended: string | null): Promise<void> {
    if (!runs(this.find(id))) return
    for (const index of this.atWork(this.find(id))) await this.takeIn(id, index)
    const chain = this.find(id)
    if (chain.steps.every((step) => step.accepted !== null)) {
      this.update(id, { state: 'done' })
      this.notify({ title: chain.title, body: `Done: its ${chain.steps.length} steps are merged into ${chain.base}.`, tag: `chain-${id}`, url: `/p/${projectId(chain.projectPath)}` })
      return
    }
    if (chain.state !== 'running') return
    for (const index of this.atWork(chain)) {
      const { chatId, reason } = this.find(id).steps[index] as ChainStep
      if (chatId === null || reason !== null) continue
      const merged = await this.attend(id, index, chatId, ended === chatId).catch((error: unknown) => {
        if (!this.closed) this.halt(id, index, `step ${index + 1} met an error: ${said(error)}`)
        return false
      })
      // One merge at a time: what is presented beside it lacks this one now, which the next look sees.
      if (merged) return this.look(id, ended)
    }
    for (;;) {
      const now = this.find(id)
      const busy = this.atWork(now).filter((at) => now.steps[at]?.reason === null).length
      const [next] = this.ready(now)
      if (next === undefined || busy >= now.atOnce) return
      await this.begin(now, next)
    }
  }

  /** Takes in a step's work once it is accepted, by the chain or in the app: its part is done. */
  private async takeIn(id: string, index: number): Promise<void> {
    const chatId = this.find(id).steps[index]?.chatId
    const accepted = chatId ? this.acceptedIn(chatId) : null
    if (!chatId || accepted === null) return
    // First: a hub that restarts in between takes the step in again, and an issue closed already stays closed.
    await this.closeIssue(this.find(id), this.find(id).steps[index] as ChainStep)
    const chain = this.updateStep(id, index, { accepted, reason: null })
    // Its claude and its app stop, to be opened again as any workflow.
    await this.chats.stop(chatId, `Its work is in ${chain.base}${chain.state === 'running' ? ': the chain goes on.' : '.'}`).catch(() => undefined)
  }

  /** Closes the issue of a step whose work is merged. Where GitHub refuses, the person is told, and the chain goes on. */
  private async closeIssue(chain: Chain, { issue, chatId }: ChainStep): Promise<void> {
    if (issue === undefined || this.github === undefined) return
    await this.github.closeIssue(chain.projectPath, issue).catch((error: unknown) => {
      const text = `Issue #${issue} is still open, though its work is in ${chain.base}: ${said(error)}`
      if (chatId !== null && this.store.chat(chatId) !== undefined) this.chats.addEvent(chatId, 'notice', { text, level: 'error' })
      this.notify({ title: chain.title, body: clip(text, 200), tag: `chain-${chain.id}-issue-${issue}`, url: chatId === null ? `/p/${projectId(chain.projectPath)}` : `/c/${chatId}` })
    })
  }

  /**
   * Sees to a step at work: accepts its work once its checks pass and it has what went in beside it, sends it back where
   * it cannot go in as it is, or pauses the step where it stopped. Says whether its work was merged now.
   */
  private async attend(id: string, index: number, chatId: string, turnEnded: boolean): Promise<boolean> {
    const chain = this.find(id)
    const step = chain.steps[index] as ChainStep
    const work = this.store.openWork(chatId)
    const halt = (reason: string): false => {
      this.halt(id, index, reason)
      return false
    }
    if (work === undefined) {
      if (this.resting(chatId)) {
        const waits = this.chats.waiting(chatId)
        // Its turn ended on work it left running (a gate in the background, say), which wakes it: the chain waits, unless
        // nothing did for long.
        if (waits !== undefined && Date.now() - waits.since > this.waitMs) {
          return halt(`step ${index + 1} waited ${Math.round((Date.now() - waits.since) / 60_000)} minutes on what it left running (${clip(waits.on.join('; '), 300)}), and nothing woke it`)
        }
        if (waits === undefined && turnEnded) {
          const last = clip(this.chats.get(chatId).lastText, 300)
          return halt(`step ${index + 1} ended its turn without presenting its work${last === '' ? '' : `: “${last}”`}`)
        }
      }
      // Made just before the hub stopped, its brief may not have reached it.
      if (!this.store.hasEvent(chatId, 'prompt') && this.resting(chatId) && Date.now() - this.chats.get(chatId).createdAt > 2 * this.everyMs) {
        await this.chats.send(chatId, stepPrompt(chain, index), false, [], workOf(step))
      }
      return false
    }
    const status = await this.acceptance.status(chatId, work.id).catch(() => undefined)
    // GitHub did not answer: the next look asks again.
    if (status === undefined) return false
    if (status.state === 'closed') return halt(`pull request #${work.pull.number} of step ${index + 1} was closed on GitHub`)
    const open = status.state === 'open'
    // What went in beside it and is not in its work: they were never checked together.
    const lacks = open && !(status.moved && !this.resting(chatId)) ? await this.lacking(chain, index, work.head) : []
    const mergeIn = `Merge it in (\`git fetch origin ${chain.base} && git merge origin/${chain.base}\`), resolve what conflicts, check your work with it, push, and present it again with work_ready.`
    if (lacks.some((number) => !step.told.includes(number))) {
      this.updateStep(id, index, { told: [...new Set([...step.told, ...lacks])] })
      await this.acceptance.sendBack(chatId, work.id, `${stepsNamed(chain, lacks)} of the chain went into ${chain.base} beside yours, and your branch does not have that yet: they were never checked together. ${mergeIn}`)
      return false
    }
    let back: string | null = null
    if (lacks.length > 0) back = `it lacks what ${stepsNamed(chain, lacks)} of the chain merged into ${chain.base}, as you were told. ${mergeIn}`
    else if (open && status.checks === 'failing') {
      back = `its checks fail on GitHub. Read why (\`gh pr checks ${work.pull.number}\`, and \`gh run view <run id> --log-failed\`), fix it, check it, push, and present it again with work_ready.`
    } else if (open && status.mergeable === 'conflicts') back = `it conflicts with ${chain.base}, which moved on. ${mergeIn}`
    else if (open && status.moved && this.resting(chatId)) back = 'its branch moved after you presented it. Push what is left, check it, and present it again with work_ready.'
    if (back !== null) {
      if (step.returned >= RETURNS) return halt(`the work of step ${index + 1} went back ${RETURNS} times, and still ${back.split('. ')[0]}`)
      this.updateStep(id, index, { returned: step.returned + 1 })
      await this.acceptance.sendBack(chatId, work.id, back)
      return false
    }
    const unchecked = open && !status.moved && status.checks === 'none'
    if (open && (status.moved || status.checks === 'running' || status.mergeable === 'unknown' || (unchecked && (await this.mayBeChecked(chain, chatId, work))))) {
      this.tellDue(id, work.id, unchecked)
      return false
    }
    this.due.delete(work.id)
    return this.acceptance.accept(chatId, work.id).then(
      () => true,
      (error: unknown) => halt(`the work of step ${index + 1} could not be accepted: ${said(error)}`),
    )
  }

  /**
   * Whether work presented without checks still waits for some to start: for a while, where the repository runs checks
   * or GitHub does not say. Where it runs none, only until the step's turn ends, so that its claude finishes what it says.
   */
  private async mayBeChecked(chain: Chain, chatId: string, work: WorkRecord): Promise<boolean> {
    if (Date.now() - work.at >= this.quietMs) return false
    if (!this.resting(chatId) || this.github === undefined) return true
    return this.github.runsChecks(chain.projectPath, work.head, work.into).catch(() => true)
  }

  /** Keeps whether a work is accepted shortly, and tells the app where that changed. */
  private tellDue(id: string, workId: string, due: boolean): void {
    if (this.due.has(workId) === due) return
    if (due) this.due.add(workId)
    else this.due.delete(workId)
    this.emit('chain', this.view(this.find(id)))
  }

  /**
   * The steps accepted that did not come before this one and whose merge its work does not have, by number: they went in
   * while it was at work.
   */
  private async lacking(chain: Chain, index: number, head: string): Promise<number[]> {
    const found: number[] = []
    for (const [at, other] of chain.steps.entries()) {
      const merged = other.accepted?.merged
      if (!merged || at === index || comingAfter(chain.steps, at + 1).has(index + 1)) continue
      const has = await exec('git', ['-C', chain.projectPath, 'merge-base', '--is-ancestor', merged, head], { timeout: 30_000 }).then(
        () => true,
        // 1: it is not in there; 128: this clone does not even have that commit yet.
        (error: { code?: unknown }) => (error.code === 1 || error.code === 128 ? false : Promise.reject(error as Error)),
      )
      if (!has) found.push(at + 1)
    }
    return found
  }

  /** Starts a step: its workflow on the chain's branch, in auto mode, on what its work asks for, told its brief. */
  private async begin(chain: Chain, index: number): Promise<void> {
    const step = chain.steps[index] as ChainStep
    const chat = await this.chats.create({ projectPath: chain.projectPath, title: step.title, auto: true, permissionMode: 'auto', base: chain.base }).catch((error: unknown) => {
      this.halt(chain.id, index, `step ${index + 1} could not start: ${said(error)}`)
      return undefined
    })
    if (chat === undefined) return
    if (chat.worktree === null || chat.base !== chain.base) {
      // It would work in the project's own folder, or on another branch: not unattended.
      await this.chats.stop(chat.id, `No worktree of its own on ${chain.base}: the step paused.`)
      return this.halt(chain.id, index, `step ${index + 1} got no worktree of its own on ${chain.base}`)
    }
    const begun = this.updateStep(chain.id, index, { chatId: chat.id })
    await this.chats.send(chat.id, stepPrompt(begun, index), false, [], workOf(step)).catch((error: unknown) => this.halt(chain.id, index, `step ${index + 1} could not be told its brief: ${said(error)}`))
  }

  /** A workflow's accepted work: its pull request, and Claude's summary as it presented it. */
  private acceptedIn(chatId: string): ChainStep['accepted'] {
    if (!this.store.hasEvent(chatId, 'work.accepted')) return null
    const events = this.store.events(chatId)
    const workId = events.findLast((event) => event.type === 'work.accepted')?.data.workId
    const ready = events.findLast((event) => event.type === 'work.ready' && event.data.workId === workId)
    const summary = ready?.data.summary
    const work = this.store.work(String(workId))
    return { pull: work?.pull.number ?? 0, summary: typeof summary === 'string' ? summary : '', merged: work?.merged || null }
  }
}
