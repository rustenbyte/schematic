import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import type { Acceptance } from './accept.ts'
import { type Chats, type HubEvent, type PermissionAnswer, UserError } from './chats.ts'
import { projectId } from './projects.ts'
import type { Notice } from './push.ts'
import type { Store } from './store.ts'
import { remoteOf } from './worktrees.ts'

/**
 * Chains of workflows: a milestone's design packages run one after another onto one branch (a release branch), each
 * in a workflow of its own with a fresh context, unattended.
 *
 * The person asks for one with New chain in the project's Workflows (a milestone, what it should do, the branch it goes
 * onto): a workflow of its own is made, where Claude plans the steps, and the chain shows as planning until Claude
 * drafts it there (`chain_plan`); Claude drafts one in any workflow asked to, too. The person reads the draft in the
 * project's Workflows, changes what they want and starts it. Each step then gets a workflow made on the chain's branch as it stands, in auto permission mode,
 * with its brief typed in, and what the steps before it did. While the chain runs, a step's questions take the option
 * Claude marked (Recommended), or the first, and its plan is approved; any other request waits for the person, who is
 * told. Its work, presented as any (`work_ready`), is accepted once its pull request's checks pass, which merges it
 * into the branch and starts the next step; failing checks and conflicts go back to it, a few times. A step that ends
 * its turn without presenting its work pauses the chain: the person answers in its workflow and resumes the chain.
 *
 * Chains are kept in the hub's key-value store. Each look at a running chain works out from its step's workflow where
 * it stands, so it goes on after the hub restarts (schematic's own accepted work restarts it).
 */

const exec = promisify(execFile)

const KEY = 'chains'
const STEPS_LIMIT = 20
const TITLE_LIMIT = 200
const TEXT_LIMIT = 20_000
/** How much of each step's summary the steps after it are told. */
const SUMMARY_TOLD = 1_200
/** How often a step's work goes back to it (failing checks, conflicts) before the chain pauses instead. */
const RETURNS = 3
const RECOMMENDED = /\(recommended\)/i
/** How much of what the person asked for names a chain without a milestone. */
const NAME_LIMIT = 80
const NO_REMOTE = "the project has no remote: a chain's steps go in as pull requests"

/** `planning`: asked for in New chain, while Claude plans its steps in its workflow; then a draft, to start. */
export type ChainState = 'planning' | 'draft' | 'running' | 'paused' | 'done' | 'stopped'

export type ChainStep = {
  title: string
  brief: string
  /** The step's workflow, once it started. */
  chatId: string | null
  /** Its pull request and Claude's summary of it, once accepted. */
  accepted: { pull: number; summary: string } | null
  /** How often its work went back to it. */
  returned: number
}

export type Chain = {
  id: string
  projectPath: string
  /** The workflow Claude drafts it in. */
  chatId: string
  title: string
  /** What it delivers as a whole: every step reads it. While planning, what the person asked for. */
  goal: string
  /** The branch every step builds on and goes into; while planning, '' where Claude chooses it. */
  base: string
  state: ChainState
  /** Why it paused by itself. */
  reason: string | null
  steps: ChainStep[]
  at: number
}

/** Where a step stands, as the app shows it. */
export type StepState = 'waiting' | 'working' | 'asking' | 'presented' | 'accepted' | 'dropped'
export type ChainView = Omit<Chain, 'steps'> & { projectId: string; steps: (ChainStep & { state: StepState })[] }

export type ChainsOptions = {
  /** Tells the person's devices: a chain that needs them, paused, or done. */
  notify?: (notice: Notice) => void
  /** Between two looks at a running chain. */
  everyMs?: number
  /** How long a pull request with no checks waits before it is accepted: its checks may not have started yet. */
  quietMs?: number
  /** After a step's turn ends, before the chain looks whether it presented its work. */
  settleMs?: number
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

/** What the person asks for in New chain: a milestone, what the chain should do, the branch it goes onto. */
export type ChainAsk = { milestone: { number: number; title: string } | null; request: string; base: string | null }

/** The person's New chain, checked: a milestone, or what the chain should do, or both. */
export function askOf(value: Record<string, unknown>): ChainAsk {
  let milestone: ChainAsk['milestone'] = null
  if (value.milestone !== undefined && value.milestone !== null) {
    const given = value.milestone as { number?: unknown; title?: unknown }
    if (typeof given.number !== 'number' || !Number.isInteger(given.number) || given.number < 1) throw new UserError('a milestone is known by its number')
    milestone = { number: given.number, title: text(given.title, 'the milestone its title', TITLE_LIMIT) }
  }
  const request = typeof value.request === 'string' ? value.request.trim() : ''
  if (request.length > TEXT_LIMIT) throw new UserError(`what the chain should do may have at most ${TEXT_LIMIT} characters`)
  if (milestone === null && request === '') throw new UserError('choose a milestone, or say what the chain should do')
  const base = typeof value.base === 'string' && value.base.trim() !== '' ? value.base.trim() : null
  return { milestone, request, base }
}

/**
 * What the workflow that plans a chain is told, typed in as the person's own words: the work, the branch, and to
 * draft it with chain_plan, changing nothing itself.
 */
export function planPrompt(ask: ChainAsk): string {
  const work = ask.milestone === null ? 'Plan a chain of workflows' : `Plan the milestone "${ask.milestone.title}" (#${ask.milestone.number} on GitHub) as a chain of workflows`
  const lines = [`${work} onto ${ask.base ?? 'the branch its work belongs on'}.`]
  if (ask.request !== '') lines.push('', ask.request)
  lines.push(
    '',
    `First learn what the work is: ${ask.milestone === null ? '' : 'the milestone and its issues (gh), '}the schema and the code. ` +
      `Then cut it into steps that each build on the one before and can be checked on their own, and draft the chain with chain_plan${ask.base === null ? '' : ` (base ${ask.base})`}. ` +
      "Change nothing yourself: the chain's steps do the work. I check the draft in the project's Workflows and start it there.",
  )
  return lines.join('\n')
}

const newId = (): string => randomBytes(6).toString('base64url').replaceAll(/[-_]/g, 'x')

function clip(text: string, limit: number): string {
  const kept = text.trim()
  return kept.length > limit ? `${kept.slice(0, limit - 1).trimEnd()}…` : kept
}

/**
 * What a step's workflow is told first: where it stands in the chain and that it runs unattended, the chain's goal,
 * what the steps before it did, its brief, and the steps still to come.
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
  const before = chain.steps.slice(0, index)
  if (before.length > 0) {
    lines.push('', `Done before this step, and merged into ${chain.base}, which your worktree starts from:`)
    before.forEach((done, at) => {
      lines.push(`${at + 1}. ${done.title}${done.accepted === null ? '' : ` (pull request #${done.accepted.pull})`}`)
      if (done.accepted?.summary) lines.push(clip(done.accepted.summary, SUMMARY_TOLD))
    })
  }
  lines.push('', `This step: ${step.title}`, step.brief)
  const after = chain.steps.slice(index + 1)
  if (after.length > 0) {
    lines.push('', 'Still to come, each a step of its own: leave their work to them.')
    after.forEach((later, at) => lines.push(`${index + at + 2}. ${later.title}`))
  }
  lines.push(
    '',
    `When the step is done and checked, open its pull request into ${chain.base} (\`gh pr create --base ${chain.base}\`) and present it with work_ready: the chain accepts it once its checks pass. If it cannot be done without the person, say why and end your turn: the chain pauses for them.`,
  )
  return lines.join('\n')
}

function text(value: unknown, what: string, limit: number): string {
  if (typeof value !== 'string' || value.trim() === '') throw new UserError(`give ${what}`)
  if (value.trim().length > limit) throw new UserError(`${what} may have at most ${limit} characters`)
  return value.trim()
}

/** The steps as drafted or changed, each a title and a brief, ready to run. */
export function stepsOf(value: unknown): ChainStep[] {
  if (!Array.isArray(value) || value.length === 0) throw new UserError('give the chain its steps, in order')
  if (value.length > STEPS_LIMIT) throw new UserError(`a chain has at most ${STEPS_LIMIT} steps: cut the work into fewer, or plan two chains`)
  return value.map((item: unknown, at) => {
    const step = (item ?? {}) as { title?: unknown; brief?: unknown }
    return { title: text(step.title, `step ${at + 1} a title`, TITLE_LIMIT), brief: text(step.brief, `step ${at + 1} a brief`, TEXT_LIMIT), chatId: null, accepted: null, returned: 0 }
  })
}

function said(error: unknown): string {
  if (error instanceof UserError) return error.message
  const failed = error as { stderr?: unknown; message?: unknown }
  const told = typeof failed.stderr === 'string' && failed.stderr.trim() !== '' ? failed.stderr : String(failed.message ?? error)
  return told.trim().split('\n').at(-1)?.replace(/^(fatal|error): /, '') ?? ''
}

/** The step a chain is at: the first not accepted; -1 when all are. */
const currentOf = (chain: Chain): number => chain.steps.findIndex((step) => step.accepted === null)

export class Chains extends EventEmitter<{ chain: [ChainView] }> {
  private readonly store: Store
  private readonly chats: Chats
  private readonly acceptance: Acceptance
  private readonly notify: (notice: Notice) => void
  private readonly everyMs: number
  private readonly quietMs: number
  private readonly settleMs: number
  /** The chains as kept: read once, written through. */
  private kept: Chain[] | undefined
  /** Each chain's line: one look at a time, in order. */
  private readonly lines = new Map<string, Promise<unknown>>()
  private timer: NodeJS.Timeout | undefined
  private closed = false

  constructor(store: Store, chats: Chats, acceptance: Acceptance, options: ChainsOptions = {}) {
    super()
    this.store = store
    this.chats = chats
    this.acceptance = acceptance
    this.notify = options.notify ?? (() => undefined)
    this.everyMs = options.everyMs ?? 30_000
    this.quietMs = options.quietMs ?? 90_000
    this.settleMs = options.settleMs ?? 3_000
  }

  /** Hears the chats, and looks at the running chains now and every while. */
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

  list(projectPath: string): ChainView[] {
    return this.all()
      .filter((chain) => chain.projectPath === projectPath)
      .sort((a, b) => b.at - a.at)
      .map((chain) => this.view(chain))
  }

  /** Changes a draft: its title, goal and steps, in their order. */
  edit(id: string, patch: { title?: unknown; goal?: unknown; steps?: unknown }): Promise<ChainView> {
    return this.serial(id, async () => {
      if (this.find(id).state !== 'draft') throw new UserError('only a draft changes: stop the chain, and ask Claude for a new one')
      return this.view(
        this.update(id, {
          ...(patch.title === undefined ? {} : { title: text(patch.title, 'the chain a title', TITLE_LIMIT) }),
          ...(patch.goal === undefined ? {} : { goal: text(patch.goal, 'the goal', TEXT_LIMIT) }),
          ...(patch.steps === undefined ? {} : { steps: stepsOf(patch.steps) }),
        }),
      )
    })
  }

  /**
   * Starts a draft, pauses or resumes a running chain, or stops it: the step at work goes on as any workflow. Or
   * discards one not started: the workflow it was planned in stays.
   */
  async act(id: string, action: string): Promise<ChainView> {
    if (action === 'discard') return this.serial(id, async () => this.discard(id))
    await this.serial(id, async () => {
      const chain = this.find(id)
      const over = chain.state === 'done' || chain.state === 'stopped'
      if (action === 'start') {
        if (chain.state === 'planning') throw new UserError('Claude is still planning its steps: start it once they are drafted')
        if (chain.state !== 'draft') throw new UserError('this chain has started already')
        await this.checkBase(chain.projectPath, chain.base)
        this.update(id, { state: 'running' })
      } else if (action === 'pause') {
        if (chain.state !== 'running') throw new UserError('this chain is not running')
        this.update(id, { state: 'paused', reason: null })
      } else if (action === 'resume') {
        if (chain.state !== 'paused') throw new UserError('this chain is not paused')
        const index = currentOf(chain)
        this.update(id, { state: 'running', reason: null, steps: chain.steps.map((step, at) => (at === index ? { ...step, returned: 0 } : step)) })
        const chatId = chain.steps[index]?.chatId
        if (chatId && this.resting(chatId) && this.store.openWork(chatId) === undefined) {
          await this.chats.send(chatId, 'The person resumed the chain: go on with your step, and present it with work_ready when it is done and checked.')
        }
      } else if (action === 'stop') {
        if (over) throw new UserError('this chain is over already')
        this.update(id, { state: 'stopped' })
      } else {
        throw new UserError(`a chain cannot ${action}`)
      }
    })
    this.look(id)
    return this.view(this.find(id))
  }

  /**
   * The person's New chain: a workflow of its own, on the branch asked for, told to plan the steps (as the person's
   * own words); the chain shows as planning until Claude drafts it there.
   */
  async plan(projectPath: string, asked: Record<string, unknown>): Promise<ChainView> {
    const ask = askOf(asked)
    const base = ask.base === null ? null : await this.checkBase(projectPath, ask.base)
    if (base === null && (await remoteOf(projectPath)) === null) throw new UserError(NO_REMOTE)
    const title = ask.milestone?.title ?? clip(ask.request.split('\n')[0] ?? '', NAME_LIMIT)
    const chat = await this.chats.create({ projectPath, title: `Plan chain: ${title}`, ...(base === null ? {} : { base }) })
    await this.chats.send(chat.id, planPrompt({ ...ask, base }))
    const chain: Chain = { id: newId(), projectPath, chatId: chat.id, title, goal: ask.request, base: base ?? '', state: 'planning', reason: null, steps: [], at: Date.now() }
    this.add(chain)
    return this.view(chain)
  }

  /** Takes a chain not started away: a draft, or one still planned. */
  private discard(id: string): ChainView {
    const chain = this.find(id)
    if (chain.state !== 'draft' && chain.state !== 'planning') throw new UserError('only a chain not started is discarded: stop this one instead')
    this.write(this.all().filter((found) => found.id !== id))
    const view = this.view(chain)
    this.emit('chain', view)
    return view
  }

  /** Whether a chat is the step a running chain is at: nobody attends it, so its turns tell nobody. */
  unattended(chatId: string): boolean {
    return this.stepOf(chatId)?.chain.state === 'running'
  }

  // What Claude asks.

  /**
   * Claude's draft of a chain (`chain_plan`), for the person: the chain the person asked this workflow to plan, or in
   * place of the draft it made before. Without a branch, the one the person asked for, else the workflow's own.
   */
  async draft(chatId: string, asked: Record<string, unknown>): Promise<string> {
    const chat = this.chats.get(chatId)
    const title = text(asked.title, 'the chain a title', TITLE_LIMIT)
    const goal = text(asked.goal, 'the goal: what the chain delivers as a whole, which every step reads', TEXT_LIMIT)
    const steps = stepsOf(asked.steps)
    const planning = this.all().find((chain) => chain.chatId === chatId && chain.state === 'planning')
    const base = await this.checkBase(chat.projectPath, typeof asked.base === 'string' && asked.base.trim() !== '' ? asked.base.trim() : planning?.base || chat.base)
    const replaced = this.all().filter((chain) => chain.chatId === chatId && (chain.state === 'draft' || chain.state === 'planning'))
    this.write(this.all().filter((chain) => !replaced.includes(chain)))
    for (const chain of replaced) if (chain !== planning) this.emit('chain', this.view(chain))
    // The chain planned keeps its place; a draft again is a new one, so changes not saved to the one before stay apart.
    const id = planning?.id ?? newId()
    this.add({ id, projectPath: chat.projectPath, chatId, title, goal, base, state: 'draft', reason: null, steps, at: Date.now() })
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
    this.kept ??= JSON.parse(this.store.get(KEY) ?? '[]') as Chain[]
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

  /** Changes a chain as it is now, and tells the app. */
  private update(id: string, patch: Partial<Chain>): Chain {
    const chain = { ...this.find(id), ...patch, at: Date.now() }
    this.write(this.all().map((found) => (found.id === id ? chain : found)))
    this.emit('chain', this.view(chain))
    return chain
  }

  private updateStep(id: string, index: number, patch: Partial<ChainStep>): Chain {
    return this.update(id, { steps: this.find(id).steps.map((step, at) => (at === index ? { ...step, ...patch } : step)) })
  }

  view(chain: Chain): ChainView {
    const index = currentOf(chain)
    const steps = chain.steps.map((step, at) => ({ ...step, state: this.stateOf(chain, step, at === index) }))
    return { ...chain, projectId: projectId(chain.projectPath), steps }
  }

  private stateOf(chain: Chain, step: ChainStep, current: boolean): StepState {
    if (step.accepted !== null) return 'accepted'
    if (step.chatId === null || this.store.chat(step.chatId) === undefined) return chain.state === 'stopped' ? 'dropped' : 'waiting'
    if (!current) return 'working'
    if (this.store.openWork(step.chatId) !== undefined) return 'presented'
    return this.chats.get(step.chatId).asks.length > 0 ? 'asking' : 'working'
  }

  /** The chain whose current step a chat is, running or paused. */
  private stepOf(chatId: string): { chain: Chain; index: number } | undefined {
    for (const chain of this.all()) {
      if (chain.state !== 'running' && chain.state !== 'paused') continue
      const index = currentOf(chain)
      if (chain.steps[index]?.chatId === chatId) return { chain, index }
    }
    return undefined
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
    for (const chain of this.all()) if (chain.state === 'running') this.look(chain.id)
  }

  /** Looks at a chain, after what it does now; `turnEnded`: its step's turn just ended. What goes wrong pauses it. */
  private look(id: string, turnEnded = false): void {
    void this.serial(id, () => this.step(id, turnEnded)).catch((error: unknown) => {
      if (!this.closed && this.all().find((chain) => chain.id === id)?.state === 'running') this.halt(id, `the chain met an error: ${said(error)}`)
    })
  }

  /** What the chats say that a running chain's step hears: a request, its work presented or accepted, its turn's end. */
  private heard(hub: HubEvent): void {
    if (hub.kind !== 'event' || this.closed) return
    const { chatId, type, data } = hub.event
    const found = this.stepOf(chatId)
    if (found === undefined) return
    const { chain, index } = found
    if (type === 'permission.ask' && chain.state === 'running') return this.answer(chain, index, chatId, data)
    if (type.startsWith('permission.')) this.emit('chain', this.view(chain))
    if (chain.state !== 'running') return
    if (type === 'work.ready' || type === 'work.accepted') this.look(chain.id)
    if (type === 'turn.end' && data.agentId === undefined && data.reason !== 'aborted') {
      setTimeout(() => this.look(chain.id, true), this.settleMs).unref()
    }
  }

  /** A running step's request: its questions take the recommended options, its plan is approved, the rest wait. */
  private answer(chain: Chain, index: number, chatId: string, data: Record<string, unknown>): void {
    const tool = String(data.tool ?? '')
    const answers = tool === 'AskUserQuestion' ? recommended(data.input) : undefined
    const answer: PermissionAnswer | undefined = tool === 'ExitPlanMode' ? { allow: true } : answers === undefined ? undefined : { allow: true, answers }
    if (answer === undefined) {
      this.notify({ title: chain.title, body: `Step ${index + 1} needs you: Claude Code asks to use ${tool}.`, tag: `chain-${chain.id}`, url: `/c/${chatId}` })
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

  /** Pauses a running chain by itself, for the person: in the step's workflow, and on their devices. */
  private halt(id: string, reason: string): void {
    const chain = this.update(id, { state: 'paused', reason })
    const chatId = chain.steps[currentOf(chain)]?.chatId ?? null
    if (chatId !== null && this.store.chat(chatId) !== undefined) this.chats.addEvent(chatId, 'notice', { text: `The chain paused here for you: ${reason}`, level: 'error' })
    this.notify({ title: chain.title, body: `Paused: ${clip(reason, 160)}`, tag: `chain-${id}`, url: chatId === null ? `/p/${projectId(chain.projectPath)}` : `/c/${chatId}` })
  }

  /** Whether a workflow is at rest: not at work, nothing queued, nothing asked. */
  private resting(chatId: string): boolean {
    const chat = this.chats.get(chatId)
    return (chat.status === 'idle' || chat.status === 'stopped') && chat.queue.length === 0 && chat.asks.length === 0
  }

  /** Moves a running chain on: starts its step, accepts the step's work once its checks pass, or ends it. */
  private async step(id: string, turnEnded: boolean): Promise<void> {
    const chain = this.find(id)
    if (chain.state !== 'running') return
    const index = currentOf(chain)
    const step = chain.steps[index]
    if (step === undefined) {
      this.update(id, { state: 'done', reason: null })
      this.notify({ title: chain.title, body: `Done: its ${chain.steps.length} steps are merged into ${chain.base}.`, tag: `chain-${id}`, url: `/p/${projectId(chain.projectPath)}` })
      return
    }
    if (step.chatId === null || this.store.chat(step.chatId) === undefined) return this.begin(chain, index)
    const chatId = step.chatId
    const accepted = this.acceptedIn(chatId)
    if (accepted !== null) {
      this.updateStep(id, index, { accepted })
      // Its part is done: its claude and its app stop, to be opened again as any workflow.
      await this.chats.stop(chatId, `Its work is in ${chain.base}: the chain goes on.`).catch(() => undefined)
      return this.step(id, false)
    }
    const work = this.store.openWork(chatId)
    if (work === undefined) {
      if (turnEnded && this.resting(chatId)) {
        const last = clip(this.chats.get(chatId).lastText, 300)
        return this.halt(id, `step ${index + 1} ended its turn without presenting its work${last === '' ? '' : `: “${last}”`}`)
      }
      // Made just before the hub stopped, its brief may not have reached it.
      if (!this.store.hasEvent(chatId, 'prompt') && this.resting(chatId) && Date.now() - this.chats.get(chatId).createdAt > 2 * this.everyMs) {
        await this.chats.send(chatId, stepPrompt(chain, index))
      }
      return
    }
    const status = await this.acceptance.status(chatId, work.id).catch(() => undefined)
    // GitHub did not answer: the next look asks again.
    if (status === undefined) return
    if (status.state === 'closed') return this.halt(id, `pull request #${work.pull.number} of step ${index + 1} was closed on GitHub`)
    const open = status.state === 'open'
    const back =
      open && status.checks === 'failing'
        ? `its checks fail on GitHub. Read why (\`gh pr checks ${work.pull.number}\`, and \`gh run view <run id> --log-failed\`), fix it, check it, push, and present it again with work_ready.`
        : open && status.mergeable === 'conflicts'
          ? `it conflicts with ${chain.base}, which moved on. Merge it in (\`git fetch origin ${chain.base} && git merge origin/${chain.base}\`), resolve the conflicts, check it again, push, and present it again with work_ready.`
          : open && status.moved && this.resting(chatId)
            ? 'its branch moved after you presented it. Push what is left, check it, and present it again with work_ready.'
            : null
    if (back !== null) {
      if (step.returned >= RETURNS) return this.halt(id, `the work of step ${index + 1} went back ${RETURNS} times, and still ${back.split('.')[0]}`)
      this.updateStep(id, index, { returned: step.returned + 1 })
      return this.acceptance.sendBack(chatId, work.id, back)
    }
    if (open && (status.moved || status.checks === 'running' || status.mergeable === 'unknown' || (status.checks === 'none' && Date.now() - work.at < this.quietMs))) return
    await this.acceptance.accept(chatId, work.id).catch((error: unknown) => this.halt(id, `the work of step ${index + 1} could not be accepted: ${said(error)}`))
  }

  /** Starts a step: its workflow on the chain's branch, in auto mode, told its brief. */
  private async begin(chain: Chain, index: number): Promise<void> {
    const step = chain.steps[index] as ChainStep
    const chat = await this.chats.create({ projectPath: chain.projectPath, title: step.title, permissionMode: 'auto', base: chain.base }).catch((error: unknown) => {
      this.halt(chain.id, `step ${index + 1} could not start: ${said(error)}`)
      return undefined
    })
    if (chat === undefined) return
    if (chat.worktree === null || chat.base !== chain.base) {
      // It would work in the project's own folder, or on another branch: not unattended.
      await this.chats.stop(chat.id, `No worktree of its own on ${chain.base}: the chain paused.`)
      return this.halt(chain.id, `step ${index + 1} got no worktree of its own on ${chain.base}`)
    }
    await this.chats.send(chat.id, stepPrompt(this.updateStep(chain.id, index, { chatId: chat.id }), index))
  }

  /** A workflow's accepted work: its pull request, and Claude's summary as it presented it. */
  private acceptedIn(chatId: string): ChainStep['accepted'] {
    if (!this.store.hasEvent(chatId, 'work.accepted')) return null
    const events = this.store.events(chatId)
    const workId = events.findLast((event) => event.type === 'work.accepted')?.data.workId
    const ready = events.findLast((event) => event.type === 'work.ready' && event.data.workId === workId)
    const summary = ready?.data.summary
    return { pull: this.store.work(String(workId))?.pull.number ?? 0, summary: typeof summary === 'string' ? summary : '' }
  }
}
