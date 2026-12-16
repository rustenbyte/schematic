import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import type { Acceptance, WorkStatus } from './accept.ts'
import { type ChatChain, type Chats, type HubEvent, type PermissionAnswer, UserError } from './chats.ts'
import { projectId } from './projects.ts'
import type { Notice } from './push.ts'
import type { ChainRecord, ChainStep, Store, WorkPull } from './store.ts'
import { remoteOf } from './worktrees.ts'

/**
 * Chains of workflows: a milestone's design packages run one after another, each in a workflow of its own with a fresh
 * context, unattended.
 *
 * Claude drafts a chain in a workflow (`chain_plan`): its title, its goal, the branch every step builds on and goes into
 * (a release branch), and its steps, each a brief. The person reads it on a card, changes what they want and starts it.
 * Each step then gets a workflow of its own, made on that branch as it stands, in Claude Code's auto permission mode;
 * the chain types its brief into it, with what the steps before it did. While the chain runs, nobody attends a step:
 * its questions take the option Claude marked (Recommended), or the first, and its plan is approved as written; any other
 * permission request waits for the person, who hears of it. Claude presents the step's work as any (`work_ready`); the
 * chain waits on its pull request's checks and accepts it (accept.ts), which merges it into the branch, and starts the
 * next step. Failing checks and conflicts go back to Claude, a few times. A step that ends its turn without its work is
 * nudged to go on, a few times, or waits for the account's usage limit to reset. Where it cannot go on by itself (Claude
 * says it is blocked, `chain_blocked`), it pauses and tells the person, who pauses, resumes or stops it as they like.
 *
 * Chains are kept in the database and go on after the hub restarts: schematic's own accepted work restarts it.
 */

const exec = promisify(execFile)

const STEPS_LIMIT = 20
const TITLE_LIMIT = 200
const GOAL_LIMIT = 10_000
const BRIEF_LIMIT = 20_000
const WHY_LIMIT = 2_000
/** How much of each step's summary the steps after it are told. */
const SUMMARY_TOLD = 1_200
/** How often a step that stopped without its work is nudged, and its work sent back, before the chain pauses. */
const NUDGES = 2
const SEND_BACKS = 3

const QUESTION_TOOL = 'AskUserQuestion'
const PLAN_TOOL = 'ExitPlanMode'
const RECOMMENDED = /\(recommended\)/i

/** How long the chain waits on things: between looks at a pull request, for its checks in all, and so on. */
export type ChainTiming = {
  /** Between two looks at a presented work's pull request. */
  checkEveryMs: number
  /** How long its checks may run, or GitHub not answer, before the chain pauses. */
  checksWaitMs: number
  /** How long a pull request with no checks waits before it is accepted: its checks may not have started yet. */
  quietMs: number
  /** After a turn ends, before the chain looks whether the step stopped without its work. */
  settleMs: number
  /** After the usage limit resets, before the chain tells the step to go on. */
  resetMs: number
}

const TIMING: ChainTiming = { checkEveryMs: 30_000, checksWaitMs: 60 * 60_000, quietMs: 90_000, settleMs: 3_000, resetMs: 60_000 }

/** A chain as the app sees it: as kept, with its project's id. */
export type ChainView = ChainRecord & { projectId: string }

/** A step as drafted, or as the person changes it: what it is to do. */
type StepDraft = Pick<ChainStep, 'title' | 'brief' | 'issue'>

/** What Claude hears when nobody is there to answer a question it asks with no options. */
const UNANSWERED = 'Nobody is here to answer: this step runs unattended in a chain. Decide on the merits yourself.'

/** What a step that ended its turn without its work hears. */
const NUDGE =
  'Nobody is reading along: this step runs unattended in a chain, so your turn ended with no one to answer. Go on with ' +
  'the step: decide on the merits yourself, finish it, check it, and present it with work_ready. If it cannot be done ' +
  'without the person, call chain_blocked with why.'

/**
 * The answers the chain gives Claude's questions (AskUserQuestion's input), in their order: the option Claude marked
 * (Recommended), or else the first; for a question that takes several, every option marked, or else the first.
 * Undefined where the input asks nothing.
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
    if (first === undefined) return UNANSWERED
    const marked = labels.filter((label) => RECOMMENDED.test(label))
    if (asked.multiSelect === true) return (marked.length > 0 ? marked : [first]).join(', ')
    return marked[0] ?? first
  })
}

function clip(text: string, limit: number): string {
  const kept = text.trim()
  return kept.length > limit ? `${kept.slice(0, limit - 1).trimEnd()}…` : kept
}

/**
 * What a step's workflow is told first: where it stands in the chain, the chain's goal, what the steps before it did
 * (their pull requests, and Claude's summary of each, cut short), its own brief, and the steps still to come, whose work
 * it leaves to them.
 */
export function stepPrompt(chain: Pick<ChainRecord, 'title' | 'goal' | 'base' | 'steps'>, index: number): string {
  const step = chain.steps[index]
  if (step === undefined) throw new Error(`the chain has no step ${index + 1}`)
  const lines = [
    `Step ${index + 1} of ${chain.steps.length} of the chain "${chain.title}", which builds on ${chain.base}. It runs unattended: nobody reads along or answers.`,
  ]
  if (chain.goal !== '') lines.push('', 'The chain as a whole:', chain.goal)
  const before = chain.steps.slice(0, index)
  if (before.length > 0) {
    lines.push('', `Done before this step, and merged into ${chain.base}, which your worktree starts from:`)
    before.forEach((done, at) => {
      lines.push(`${at + 1}. ${done.title}${done.pull === null ? '' : ` (pull request #${done.pull.number})`}`)
      if (done.summary) lines.push(clip(done.summary, SUMMARY_TOLD))
    })
  }
  const issue = step.issue === null ? '' : ` (issue #${step.issue}: read it with \`gh issue view ${step.issue}\`)`
  lines.push('', `This step: ${step.title}${issue}`, step.brief)
  const after = chain.steps.slice(index + 1)
  if (after.length > 0) {
    lines.push('', 'Still to come, each a step of its own: leave their work to them.')
    after.forEach((later, at) => lines.push(`${index + at + 2}. ${later.title}`))
  }
  lines.push('', `When the step is done and checked, open its pull request into ${chain.base} (\`gh pr create --base ${chain.base}\`) and present it with work_ready.`)
  return lines.join('\n')
}

function line(value: unknown, what: string, limit: number): string {
  if (typeof value !== 'string' || value.trim() === '') throw new UserError(`give ${what}`)
  if (value.trim().length > limit) throw new UserError(`${what} may have at most ${limit} characters`)
  return value.trim()
}

/** The steps as drafted or changed: each a title and a brief, and the issue it is, where it is one. */
export function stepsOf(value: unknown, least = 1): StepDraft[] {
  if (!Array.isArray(value)) throw new UserError('give the steps, in order')
  if (value.length < least) throw new UserError('give the chain a step at least')
  if (value.length > STEPS_LIMIT) throw new UserError(`a chain has at most ${STEPS_LIMIT} steps: cut the work into fewer, or plan two chains`)
  return value.map((item: unknown, at) => {
    const step = (item ?? {}) as { title?: unknown; brief?: unknown; issue?: unknown }
    const issue = step.issue === undefined || step.issue === null || step.issue === '' ? null : Number(step.issue)
    if (issue !== null && (!Number.isInteger(issue) || issue < 1)) throw new UserError(`step ${at + 1}: an issue is its number`)
    return { title: line(step.title, `step ${at + 1} a title`, TITLE_LIMIT), brief: line(step.brief, `step ${at + 1} a brief`, BRIEF_LIMIT), issue }
  })
}

function waiting(draft: StepDraft): ChainStep {
  return { ...draft, state: 'waiting', chatId: null, workId: null, pull: null, summary: null, checkingSince: null, nudges: 0, sentBack: 0 }
}

/** The step a chain is at: the first not accepted, or none when all are. */
function currentOf(chain: ChainRecord): number {
  return chain.steps.findIndex((step) => step.state !== 'accepted' && step.state !== 'dropped')
}

function said(error: unknown): string {
  const failed = error as { stderr?: unknown; message?: unknown }
  const text = typeof failed.stderr === 'string' && failed.stderr.trim() !== '' ? failed.stderr : String(failed.message ?? error)
  return text.trim().split('\n').at(-1)?.replace(/^(fatal|error): /, '') ?? ''
}

export type ChainsOptions = {
  /** Tells the person's devices: a chain that needs them, paused, or done. */
  notify?: (notice: Notice) => void
  timing?: Partial<ChainTiming>
}

export class Chains {
  private readonly store: Store
  private readonly chats: Chats
  private readonly acceptance: Acceptance
  private readonly notify: (notice: Notice) => void
  private readonly timing: ChainTiming
  /** Each chain's own line: one thing at a time, in order. */
  private readonly lines = new Map<string, Promise<unknown>>()
  /** The timer that looks at a chain's step again, or wakes it. */
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private closed = false

  constructor(store: Store, chats: Chats, acceptance: Acceptance, options: ChainsOptions = {}) {
    this.store = store
    this.chats = chats
    this.acceptance = acceptance
    this.notify = options.notify ?? (() => undefined)
    this.timing = { ...TIMING, ...options.timing }
  }

  /** Joins the chats, and takes up the chains that were running when the hub stopped. */
  open(): void {
    this.chats.useChains({ of: (chatId) => this.of(chatId), answerFor: (chatId, tool, input) => this.answerFor(chatId, tool, input) })
    this.chats.on('hub', (hub) => this.heard(hub))
    for (const chain of this.store.chains()) {
      if (chain.state === 'running') void this.serial(chain.id, () => this.recover(chain.id))
    }
  }

  /** Stops looking at the chains; what one does now ends first. */
  async close(): Promise<void> {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    await Promise.all(this.lines.values())
  }

  // What the app asks.

  view(chain: ChainRecord): ChainView {
    return { ...chain, projectId: projectId(chain.projectPath) }
  }

  get(id: string): ChainView {
    return this.view(this.record(id))
  }

  list(projectPath?: string): ChainView[] {
    return this.store.chains(projectPath).map((chain) => this.view(chain))
  }

  private record(id: string): ChainRecord {
    const chain = this.store.chain(id)
    if (chain === undefined) throw new UserError('there is no such chain')
    return chain
  }

  /** What a chat is of a chain: one of its steps, or the workflow that planned the newest it has. */
  of(chatId: string): ChatChain | null {
    const chat = this.store.chat(chatId)
    if (chat === undefined) return null
    const chain = chat.chain === null ? this.store.chainsPlannedIn(chatId).find((planned) => planned.state !== 'superseded') : this.store.chain(chat.chain)
    if (chain === undefined) return null
    const index = chat.chain === null ? -1 : chain.steps.findIndex((step) => step.chatId === chatId)
    return {
      id: chain.id,
      title: chain.title,
      step: index === -1 ? null : index + 1,
      of: chain.steps.length,
      state: chain.state,
      plannedIn: chain.chatId,
      stepState: index === -1 ? null : (chain.steps[index]?.state ?? null),
    }
  }

  /** The chain and step a chat is, where it is one. */
  private stepOf(chatId: string): { chain: ChainRecord; index: number; step: ChainStep } | undefined {
    const chainId = this.store.chat(chatId)?.chain
    if (chainId === null || chainId === undefined) return undefined
    const chain = this.store.chain(chainId)
    const index = chain?.steps.findIndex((step) => step.chatId === chatId) ?? -1
    const step = chain?.steps[index]
    return chain === undefined || step === undefined ? undefined : { chain, index, step }
  }

  /** The answer a step's request gets while its chain runs: its questions the recommended options, its plan approved. */
  private answerFor(chatId: string, tool: string, input: unknown): PermissionAnswer | undefined {
    if (this.stepOf(chatId)?.chain.state !== 'running') return undefined
    if (tool === PLAN_TOOL) return { allow: true }
    if (tool !== QUESTION_TOOL) return undefined
    const answers = recommended(input)
    return answers === undefined ? undefined : { allow: true, answers }
  }

  // What Claude asks.

  /**
   * Claude's draft of a chain (`chain_plan`), put to the person on a card in its chat: a draft of the same chat before
   * it stands aside. Answers what Claude is told.
   */
  async draft(chatId: string, asked: Record<string, unknown>): Promise<string> {
    const chat = this.chats.get(chatId)
    if (chat.chain !== null && chat.chain.step !== null) throw new UserError('this workflow is a step of a chain: a chain is planned in a workflow of its own')
    const title = line(asked.title, 'the chain a title', TITLE_LIMIT)
    const goal = line(asked.goal, 'the goal: what the chain delivers as a whole, which every step reads', GOAL_LIMIT)
    const steps = stepsOf(asked.steps)
    const wanted = typeof asked.base === 'string' && asked.base.trim() !== '' ? asked.base.trim() : chat.base
    const base = await this.checkBase(chat.projectPath, wanted)
    for (const before of this.store.chainsPlannedIn(chatId)) {
      if (before.state !== 'draft') continue
      this.store.updateChain(before.id, { state: 'superseded' })
      this.chats.addEvent(chatId, 'chain.superseded', { chainId: before.id })
    }
    const now = Date.now()
    const chain: ChainRecord = {
      id: randomBytes(6).toString('base64url').replaceAll(/[-_]/g, 'x'),
      projectPath: chat.projectPath,
      chatId,
      state: 'draft',
      title,
      goal,
      base,
      reason: null,
      wakeAt: null,
      steps: steps.map(waiting),
      createdAt: now,
      at: now,
    }
    this.store.addChain(chain)
    this.chats.addEvent(chatId, 'chain.draft', { chainId: chain.id, ...(typeof asked.toolUseId === 'string' ? { toolUseId: asked.toolUseId } : {}) })
    this.changed(chain)
    return (
      `Put to the person as a chain of ${steps.length} step${steps.length === 1 ? '' : 's'} onto ${base}. They read it in schematic, change what they want and start it, ` +
      'or ask you to change it: call chain_plan again then, which puts the new draft in its place. End your turn now, with one short line at most: the card shows the chain.'
    )
  }

  /** A step that cannot go on without the person (`chain_blocked`): the chain pauses for them. Answers what Claude is told. */
  async blocked(chatId: string, asked: Record<string, unknown>): Promise<string> {
    const found = this.stepOf(chatId)
    if (found === undefined) throw new UserError('this workflow is no step of a chain')
    const why = line(asked.why, 'why the step cannot go on without the person, and what they should decide', WHY_LIMIT)
    await this.serial(found.chain.id, async () => {
      const chain = this.record(found.chain.id)
      if (chain.state !== 'running') throw new UserError('the chain is not running: the person is here, so ask them in this chat')
      this.pause(chain, `Step ${found.index + 1} is blocked: ${why}`)
    })
    return 'The chain is paused for the person, with your reason: they answer in this chat and resume the chain. End your turn now, with one short line at most.'
  }

  /** The branch the steps build on: the one asked, or the remote's default branch; refused where the remote has none. */
  private async checkBase(projectPath: string, wanted: string | null): Promise<string> {
    const remote = await remoteOf(projectPath)
    if (remote === null) throw new UserError("the project has no remote: a chain's steps go in as pull requests")
    const git = async (args: string[]) => (await exec('git', ['-C', projectPath, ...args], { timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout
    let base = wanted ?? ''
    if (base.startsWith(`${remote}/`)) base = base.slice(remote.length + 1)
    if (base === '') base = (await git(['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '')).trim().slice(remote.length + 1)
    if (base === '' || base.startsWith('-')) throw new UserError('name the branch every step builds on and goes into (`base`): the release branch, as the remote has it')
    const found = await git(['ls-remote', '--heads', remote, `refs/heads/${base}`]).catch((error: unknown) => {
      throw new UserError(`${remote} did not answer: ${said(error)}`)
    })
    if (found.trim() === '') throw new UserError(`${remote} has no branch ${base}: name one of its branches, as \`git branch -r\` lists them`)
    return base
  }

  // What the person does.

  /** Changes a chain: its title and goal, and the steps not started yet (in a draft, all of them), in their order. */
  edit(id: string, patch: { title?: unknown; goal?: unknown; steps?: unknown }): ChainView {
    const chain = this.record(id)
    if (chain.state === 'done' || chain.state === 'stopped' || chain.state === 'superseded') throw new UserError('this chain is over: it can no longer change')
    const changes: Partial<ChainRecord> = {}
    if (patch.title !== undefined) changes.title = line(patch.title, 'the chain a title', TITLE_LIMIT)
    if (patch.goal !== undefined) changes.goal = line(patch.goal, 'the goal', GOAL_LIMIT)
    if (patch.steps !== undefined) {
      const started = chain.state === 'draft' ? [] : chain.steps.filter((step) => step.state !== 'waiting')
      changes.steps = [...started, ...stepsOf(patch.steps, started.length > 0 ? 0 : 1).map(waiting)]
    }
    const changed = this.store.updateChain(id, changes) ?? chain
    this.changed(changed)
    return this.view(changed)
  }

  /** Starts a drafted chain: its first step's workflow, at once. */
  async start(id: string): Promise<ChainView> {
    await this.serial(id, async () => {
      const chain = this.record(id)
      if (chain.state !== 'draft') throw new UserError(chain.state === 'superseded' ? 'Claude drafted this chain again: start the newest card' : 'this chain has started already')
      await this.checkBase(chain.projectPath, chain.base)
      this.changed(this.store.updateChain(id, { state: 'running', reason: null }) ?? chain)
      await this.advance(id)
    })
    return this.get(id)
  }

  /** Pauses a running chain: nothing more is answered for its step, accepted or started, until it is resumed. */
  async pauseByPerson(id: string): Promise<ChainView> {
    await this.serial(id, async () => {
      const chain = this.record(id)
      if (chain.state !== 'running') throw new UserError('this chain is not running')
      this.pause(chain, null)
    })
    return this.get(id)
  }

  /** Goes on with a paused chain: its step's work is looked at again, or its workflow told to go on. */
  async resume(id: string): Promise<ChainView> {
    await this.serial(id, async () => {
      const chain = this.record(id)
      if (chain.state !== 'paused') throw new UserError('this chain is not paused')
      const index = currentOf(chain)
      const steps = chain.steps.map((step, at) => (at === index ? { ...step, nudges: 0, sentBack: 0, checkingSince: step.state === 'checking' ? Date.now() : step.checkingSince } : step))
      const running = this.store.updateChain(id, { state: 'running', reason: null, wakeAt: null, steps }) ?? chain
      this.changed(running)
      const step = running.steps[index]
      if (step?.state === 'working' && step.chatId !== null && this.idle(step.chatId)) {
        await this.chats.send(step.chatId, 'The person resumed the chain: go on with your step, and present it with work_ready when it is done and checked.', false, true)
        return
      }
      await this.advance(id)
    })
    return this.get(id)
  }

  /** Ends a chain: the steps not started are dropped, and the step at work goes on as any workflow. */
  async stop(id: string): Promise<ChainView> {
    await this.serial(id, async () => {
      const chain = this.record(id)
      if (chain.state === 'done' || chain.state === 'stopped' || chain.state === 'superseded') throw new UserError('this chain is over already')
      this.clear(id)
      const steps = chain.steps.map((step): ChainStep => (step.state === 'waiting' ? { ...step, state: 'dropped' } : step))
      this.changed(this.store.updateChain(id, { state: 'stopped', wakeAt: null, steps }) ?? chain)
    })
    return this.get(id)
  }

  // The chain at work.

  /** Runs `work` after what the chain is doing now. */
  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const before = this.lines.get(id) ?? Promise.resolve()
    const run = (): Promise<T> => (this.closed ? Promise.reject(new UserError('the hub is stopping')) : work())
    const next = before.then(run, run)
    this.lines.set(
      id,
      next.catch(() => undefined),
    )
    return next
  }

  /** Looks at the chain again after `ms`: one timer for each chain, the newest. */
  private later(id: string, ms: number, what: () => Promise<void>): void {
    this.clear(id)
    if (this.closed) return
    const timer = setTimeout(() => {
      this.timers.delete(id)
      void this.serial(id, what).catch((error: unknown) => this.failed(id, error))
    }, ms)
    timer.unref()
    this.timers.set(id, timer)
  }

  private clear(id: string): void {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
  }

  /** Something went wrong that nothing else catches: the chain pauses with it, rather than standing still unseen. */
  private failed(id: string, error: unknown): void {
    const chain = this.store.chain(id)
    if (chain?.state === 'running') this.pause(chain, `the chain met an error: ${error instanceof UserError ? error.message : said(error)}`)
  }

  /** Tells the app, and the chats that are the chain's, how the chain stands now. */
  private changed(chain: ChainRecord): void {
    this.chats.broadcast({ kind: 'chain', chain: this.view(chain) })
    for (const chatId of [chain.chatId, ...chain.steps.flatMap((step) => (step.chatId === null ? [] : [step.chatId]))]) {
      if (this.store.chat(chatId) !== undefined) this.chats.touch(chatId)
    }
  }

  private saveStep(chain: ChainRecord, index: number, patch: Partial<ChainStep>): ChainRecord {
    const steps = chain.steps.map((step, at) => (at === index ? { ...step, ...patch } : step))
    const saved = this.store.updateChain(chain.id, { steps }) ?? chain
    this.changed(saved)
    return saved
  }

  /** Pauses a running chain: for the person, who said so (`reason` null), or because it cannot go on by itself. */
  private pause(chain: ChainRecord, reason: string | null): void {
    if (chain.state !== 'running') return
    this.clear(chain.id)
    const paused = this.store.updateChain(chain.id, { state: 'paused', reason, wakeAt: null }) ?? chain
    this.changed(paused)
    if (reason === null) return
    const step = paused.steps[currentOf(paused)]
    if (step?.chatId !== null && step?.chatId !== undefined) this.chats.addEvent(step.chatId, 'notice', { text: `The chain paused here for you: ${reason}`, level: 'error' })
    this.notify({ title: paused.title, body: `Paused: ${clip(reason, 160)}`, tag: `chain-${paused.id}`, url: `/c/${step?.chatId ?? paused.chatId}` })
  }

  /** Whether a step's workflow is at rest: not at work, nothing queued, nothing asked. */
  private resting(chatId: string): boolean {
    const chat = this.chats.get(chatId)
    return (chat.status === 'idle' || chat.status === 'stopped') && chat.queue.length === 0 && chat.asks.length === 0
  }

  /** Whether a step's workflow is at rest with no work presented: it stopped short of its work. */
  private idle(chatId: string): boolean {
    return this.resting(chatId) && this.store.openWork(chatId) === undefined
  }

  /** Starts the chain's next step, or looks at the one at work; with none left, the chain is done. */
  private async advance(id: string): Promise<void> {
    const chain = this.record(id)
    if (chain.state !== 'running') return
    const index = currentOf(chain)
    if (index === -1) {
      this.clear(id)
      const done = this.store.updateChain(id, { state: 'done', reason: null, wakeAt: null }) ?? chain
      this.changed(done)
      this.chats.addEvent(chain.chatId, 'notice', { text: `The chain "${chain.title}" is done: its ${chain.steps.length} steps are in ${chain.base}.`, level: 'info' })
      this.notify({ title: done.title, body: `Done: ${done.steps.length} steps merged into ${done.base}.`, tag: `chain-${id}`, url: `/c/${done.chatId}` })
      return
    }
    const step = chain.steps[index] as ChainStep
    if (step.state === 'checking') return this.later(id, 0, () => this.check(id))
    if (step.state === 'working') return
    let made: string | undefined
    const chat = await this.chats
      .create({
        projectPath: chain.projectPath,
        title: step.title,
        permissionMode: 'auto',
        base: chain.base,
        chain: chain.id,
        // Kept as the step's before its claude starts, which asks what it is.
        made: (chatId) => {
          made = chatId
          this.saveStep(chain, index, { state: 'working', chatId, nudges: 0, sentBack: 0, checkingSince: null })
        },
      })
      .catch((error: unknown) => {
        this.pause(this.record(id), `step ${index + 1} could not be started: ${error instanceof UserError ? error.message : said(error)}`)
        return undefined
      })
    if (chat === undefined) return
    if (chat.worktree === null || chat.base !== chain.base) {
      // It would work in the project's own folder, or on another branch: not unattended.
      await this.chats.stop(chat.id, `No worktree of its own on ${chain.base}: the chain pauses here.`)
      return this.pause(this.record(id), `step ${index + 1} has no worktree of its own on ${chain.base}`)
    }
    const started = this.record(id)
    if (made === undefined) return
    this.chats.addEvent(made, 'chain.step', { chainId: id, step: index + 1, of: started.steps.length, title: started.title, plannedIn: started.chatId })
    await this.chats.send(made, stepPrompt(started, index), false, true)
  }

  /** Takes up a chain the hub was running before it restarted: what its steps' works came to meanwhile. */
  private async recover(id: string): Promise<void> {
    let chain = this.record(id)
    // A step started just before the hub stopped may not have had its brief yet.
    const started = chain.steps.findIndex((step) => step.state === 'working' && step.chatId !== null && !this.store.hasEvent(step.chatId, 'prompt'))
    for (const [index, step] of chain.steps.entries()) {
      if ((step.state !== 'working' && step.state !== 'checking') || step.chatId === null) continue
      const work = this.store.latestWork(step.chatId)
      if (work?.state === 'accepted') {
        chain = this.saveStep(chain, index, { state: 'accepted', workId: work.id, pull: work.pull, summary: step.summary ?? this.summaryOf(step.chatId, work.id) })
      } else if (work?.state === 'open' && (step.state === 'working' || step.workId !== work.id)) {
        chain = this.saveStep(chain, index, { state: 'checking', workId: work.id, pull: work.pull, summary: this.summaryOf(step.chatId, work.id), checkingSince: work.at })
      }
    }
    if (chain.wakeAt !== null) {
      const wake = chain.wakeAt
      return this.later(id, Math.max(0, wake - Date.now()), () => this.wake(id))
    }
    await this.advance(id)
    const chatId = chain.steps[started]?.chatId
    if (started === -1 || chatId === null || chatId === undefined || currentOf(chain) !== started) return
    this.later(id, this.timing.settleMs * 3, async () => {
      const now = this.record(id)
      if (now.state === 'running' && now.steps[started]?.state === 'working' && !this.store.hasEvent(chatId, 'prompt') && this.resting(chatId)) {
        await this.chats.send(chatId, stepPrompt(now, started), false, true)
      }
    })
  }

  /** Claude's summary of a work, as it presented it. */
  private summaryOf(chatId: string, workId: string): string | null {
    const event = this.store
      .events(chatId)
      .findLast((found) => found.type === 'work.ready' && found.data.workId === workId)
    return typeof event?.data.summary === 'string' ? event.data.summary : null
  }

  /** What the chats say that a chain's step hears: its work presented, accepted, sent back; its turn's end; a request. */
  private heard(hub: HubEvent): void {
    if (hub.kind !== 'event' || this.closed) return
    const { chatId, type, data } = hub.event
    if (!['work.ready', 'work.accepted', 'work.returned', 'work.failed', 'turn.end', 'permission.ask'].includes(type)) return
    const found = this.stepOf(chatId)
    if (found === undefined) return
    void this.serial(found.chain.id, () => this.event(found.chain.id, chatId, type, data)).catch((error: unknown) => this.failed(found.chain.id, error))
  }

  private async event(id: string, chatId: string, type: string, data: Record<string, unknown>): Promise<void> {
    const chain = this.record(id)
    const index = chain.steps.findIndex((step) => step.chatId === chatId)
    const step = chain.steps[index]
    if (step === undefined) return
    const running = chain.state === 'running'
    switch (type) {
      case 'work.ready': {
        // Presented, at any time: the chain accepts it once its checks pass, while it runs.
        const pull = data.pull as WorkPull | undefined
        this.saveStep(chain, index, {
          state: 'checking',
          workId: String(data.workId),
          pull: pull ?? null,
          summary: typeof data.summary === 'string' ? data.summary : null,
          checkingSince: Date.now(),
          nudges: 0,
        })
        if (running) this.later(id, this.timing.checkEveryMs, () => this.check(id))
        return
      }
      case 'work.accepted': {
        if (step.workId !== null && data.workId !== step.workId) return
        this.clear(id)
        this.saveStep(chain, index, { state: 'accepted', checkingSince: null })
        // Its workflow's part is done: its claude and its app stop, to be opened again as any.
        await this.chats.stop(chatId, `Its work is accepted into ${chain.base}: the chain goes on.`).catch(() => undefined)
        if (running) await this.advance(id)
        return
      }
      case 'work.returned':
        if (data.workId === step.workId && step.state === 'checking') {
          this.clear(id)
          this.saveStep(chain, index, { state: 'working', checkingSince: null })
        }
        return
      case 'work.failed':
        if (running && data.workId === step.workId) this.pause(chain, `the work of step ${index + 1} could not be accepted: ${String(data.error ?? '')}`)
        return
      case 'turn.end':
        if (running && data.agentId === undefined && data.reason !== 'aborted' && step.state === 'working') {
          this.later(id, this.timing.settleMs, () => this.stalled(id, chatId))
        }
        return
      case 'permission.ask': {
        const tool = String(data.tool ?? '')
        if (!running || tool === QUESTION_TOOL || tool === PLAN_TOOL) return
        this.notify({ title: chain.title, body: `Step ${index + 1} needs you: Claude Code asks to use ${tool}.`, tag: `chain-${id}-ask`, url: `/c/${chatId}` })
        return
      }
      default:
        return
    }
  }

  /** A step's turn ended without its work: it is nudged to go on, waits for the usage limit, or the chain pauses. */
  private async stalled(id: string, chatId: string): Promise<void> {
    const chain = this.record(id)
    const index = currentOf(chain)
    const step = chain.steps[index]
    if (chain.state !== 'running' || step?.chatId !== chatId || step.state !== 'working' || !this.idle(chatId)) return
    const reset = this.usedUp()
    if (reset !== null) {
      const wakeAt = reset + this.timing.resetMs
      this.changed(this.store.updateChain(id, { wakeAt }) ?? chain)
      return this.later(id, Math.max(0, wakeAt - Date.now()), () => this.wake(id))
    }
    if (step.nudges >= NUDGES) {
      const last = clip(this.chats.get(chatId).lastText, 300)
      return this.pause(chain, `step ${index + 1} ended its turn ${NUDGES + 1} times without presenting its work${last === '' ? '' : `; it said last: “${last}”`}`)
    }
    this.saveStep(chain, index, { nudges: step.nudges + 1 })
    await this.chats.send(chatId, NUDGE, false, true)
  }

  /** When the account's usage limit resets, where one is used up: a step's turn ends early then. */
  private usedUp(): number | null {
    const now = Date.now()
    const resets = (this.chats.limits()?.rateLimits ?? [])
      .filter((limit) => limit.percentUsed >= 100)
      .map((limit) => Date.parse(limit.resetsAt))
      .filter((at) => Number.isFinite(at) && at > now)
    return resets.length === 0 ? null : Math.max(...resets)
  }

  /** The usage limit has reset: the step goes on. */
  private async wake(id: string): Promise<void> {
    const chain = this.record(id)
    if (chain.state !== 'running') return
    this.changed(this.store.updateChain(id, { wakeAt: null }) ?? chain)
    const step = chain.steps[currentOf(chain)]
    if (step?.state === 'working' && step.chatId !== null && this.idle(step.chatId)) {
      await this.chats.send(step.chatId, 'The usage limit has reset: go on with your step, and present it with work_ready when it is done and checked.', false, true)
      return
    }
    await this.advance(id)
  }

  /**
   * Looks at the pull request of a step's work: accepts it once its checks pass and it merges cleanly, sends it back
   * when they fail or it conflicts, and looks again later while they run.
   */
  private async check(id: string): Promise<void> {
    const chain = this.record(id)
    if (chain.state !== 'running') return
    const index = currentOf(chain)
    const step = chain.steps[index]
    if (step?.state !== 'checking' || step.chatId === null || step.workId === null) return
    const { chatId, workId } = step
    const work = this.store.work(workId)
    if (work?.state === 'accepted') {
      this.saveStep(chain, index, { state: 'accepted', checkingSince: null })
      return this.advance(id)
    }
    if (work?.state !== 'open') return
    const waited = Date.now() - (step.checkingSince ?? Date.now())
    const pull = `pull request #${work.pull.number}`
    let status: WorkStatus
    try {
      status = await this.acceptance.status(chatId, workId)
    } catch (error) {
      if (waited > this.timing.checksWaitMs) return this.pause(chain, `GitHub did not say how ${pull} stands: ${error instanceof UserError ? error.message : said(error)}`)
      return this.later(id, this.timing.checkEveryMs, () => this.check(id))
    }
    if (status.state === 'closed') return this.pause(chain, `${pull} of step ${index + 1} was closed on GitHub`)
    if (status.state === 'open' && status.moved) {
      // Pushed again after it was presented: it is presented again once it is whole.
      if (this.resting(chatId)) {
        return this.sendBack(chain, index, 'its branch moved after you presented it. Push what is left, check it, and present it again with work_ready.')
      }
      return this.later(id, this.timing.checkEveryMs, () => this.check(id))
    }
    if (status.state === 'open' && status.checks === 'failing') {
      return this.sendBack(chain, index, `its checks failed on GitHub. Read why (\`gh pr checks ${work.pull.number}\`, and \`gh run view <run id> --log-failed\` for a run that failed), fix it, check it here, push, and present it again with work_ready.`)
    }
    if (status.state === 'open' && status.mergeable === 'conflicts') {
      return this.sendBack(chain, index, `it conflicts with ${chain.base}, which moved on meanwhile. Merge it in (\`git fetch origin ${chain.base} && git merge origin/${chain.base}\`), resolve the conflicts, check it again, push, and present it again with work_ready.`)
    }
    const waits = status.state === 'open' && (status.checks === 'running' || status.mergeable === 'unknown' || (status.checks === 'none' && waited < this.timing.quietMs))
    if (waits) {
      if (waited > this.timing.checksWaitMs) return this.pause(chain, `the checks of ${pull} still run after ${Math.round(waited / 60_000)} minutes`)
      return this.later(id, this.timing.checkEveryMs, () => this.check(id))
    }
    try {
      await this.acceptance.accept(chatId, workId)
    } catch (error) {
      this.pause(this.record(id), `the work of step ${index + 1} could not be accepted: ${error instanceof UserError ? error.message : said(error)}`)
    }
  }

  /** Sends a step's work back to its Claude, as the chain; too often, and the chain pauses instead. */
  private async sendBack(chain: ChainRecord, index: number, note: string): Promise<void> {
    const step = chain.steps[index]
    if (step?.chatId === null || step?.workId === null || step === undefined) return
    if (step.sentBack >= SEND_BACKS) return this.pause(chain, `the work of step ${index + 1} came back ${SEND_BACKS} times and still: ${note.split('.')[0]}`)
    this.saveStep(chain, index, { sentBack: step.sentBack + 1, state: 'working', checkingSince: null })
    await this.acceptance.sendBack(step.chatId, step.workId, note, 'chain')
  }
}
