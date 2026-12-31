import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { givenName, tellAttached } from './attachments.ts'
import { engineFor, issuesNamed, readWork, type Work } from './auto-model.ts'
import { type Config, shotsFolder } from './config.ts'
import { imageOf } from './images.ts'
import { githubRepo, projectId } from './projects.ts'
import { type Paused, type Phase, phaseOf } from './phase.ts'
import type { ChatEvent, ChatRecord, Store } from './store.ts'
import type { Terminal } from './tmux.ts'
import { canBranch, catchUp, currentBranch, makeWorktree, moveWorktree, nameBranch, removeWorktree, restoreWorktree, type Worktree } from './worktrees.ts'

export type ChatStatus = 'stopped' | 'starting' | 'idle' | 'busy' | 'waiting'

/** `$.session.usage()` as the plugin reports it. */
export type Usage = {
  context?: { tokens?: number; window?: number; percent?: number }
  rateLimits?: { kind: string; percentUsed: number; resetsAt: string }[]
  cost?: { usd: number }
}

/** A command as a session lists it: `source` is where Claude Code says it comes from, `plugin` the plugin that adds it. */
export type Command = { name: string; description: string; source?: string; plugin?: string }

/** Skills for a session's model to say, in a line each, when a person would use them (skills.ts). */
export type LinesRequest = { ask: string; groups: { id: string; means: string }[]; list: { name: string; description: string }[] }

/** A chat as the web app sees it: what is kept, and how its claude is doing now. */
export type ChatView = Omit<ChatRecord, 'secret'> & {
  /** The project's id, as the projects list has it. */
  projectId: string
  /** Whether its claude runs, and what it does. */
  status: ChatStatus
  /** Where the chat stands, which the lists say (phase.ts). */
  phase: Phase
  /** How it is paused in its chain (chains.ts), as its phase says once it is at rest; null for any other. */
  paused: Paused | null
  /** What its last turn left running that wakes it again, a few words each, while it does. */
  background: string[]
  waitingFor?: string
  /** What the terminal shows while claude waits there before the plugin connects (a trust dialog). */
  hint?: string
  queue: string[]
  usage?: Usage
  /** Permission requests waiting for an answer. */
  asks: string[]
  /** The first of them: the tool it is for, and how many questions it asks (0 for a permission). */
  asking: { tool: string; questions: number } | null
  /** The model and effort the running claude reports: the chat's own, or the user's defaults where it has none. */
  reported: { model?: string; effort?: string }
  /** The folder its claude works in: its worktree, or the project's own folder; and that folder's id for the files. */
  workdir: string
  workdirId: string
  /** Work its Claude put to the person to accept, while it waits for them (accept.ts). */
  review: { workId: string; title: string; at: number } | null
  /** A workflow's side chats (sides.ts), open and closed, in the order they were branched off; none for a side chat. */
  sides: SideView[]
}

/** A side chat as its workflow's view carries it: enough to list it, and to say that it waits for the person. */
export type SideView = {
  id: string
  title: string
  status: ChatStatus
  phase: Phase
  /** Closed: it stays to be read, and a message or a start opens it again. */
  closed: boolean
  /** It waits for the person: a request of its own, or its terminal. */
  waiting: boolean
  waitingFor?: string
  asking: { tool: string; questions: number } | null
  lastText: string
  createdAt: number
  updatedAt: number
}

/** Whether a workflow waits for the person: itself, its work to accept, its chain's pause there, or a side chat of it. */
export function waitsForPerson(chat: ChatView): boolean {
  return chat.phase === 'asking' || chat.phase === 'presented' || (chat.phase === 'paused' && chat.paused?.reason != null) || chat.sides.some((side) => side.waiting)
}

/** Whether Claude is at work in a workflow, or in a side chat of it. */
export function atWork(chat: ChatView): boolean {
  return [chat, ...chat.sides].some(({ phase }) => phase === 'working' || phase === 'starting' || phase === 'background')
}

/** What the web app hears. */
export type HubEvent =
  | { kind: 'event'; event: ChatEvent }
  | { kind: 'delta'; chatId: string; turnId: string; step: number; index: number; text: string }
  | { kind: 'chat'; chat: ChatView }
  /** A chat taken away: a new one left with nothing sent in it (`discard`). */
  | { kind: 'gone'; chatId: string }
  | { kind: 'limits'; rateLimits: NonNullable<Usage['rateLimits']>; at: number }

/** A mistake in what was asked: the web app shows it as said. */
export class UserError extends Error {}

/** A chat's plugin that did not answer in time: what it was asked may still happen. */
export class TimedOut extends UserError {}

/** A chat's id, as it stands in addresses and in its terminal's name. */
export function newChatId(): string {
  return randomBytes(6).toString('base64url').replaceAll(/[-_]/g, 'x')
}

/**
 * An answer to a permission request; to Claude's questions (AskUserQuestion), `answers` in their order. A refusal may
 * carry the person's `message` for Claude: what to do instead, or, for a plan sent back, what to plan further.
 */
export type PermissionAnswer = { allow?: boolean; always?: boolean; answers?: string[]; message?: string }

/**
 * What the plugin's request for a permission hears: the answer; `{wait}` when it was held as long as one request may
 * last and the request is still open, so the plugin asks again; or `{}` when it closed with no answer from here.
 */
export type PermissionReply = PermissionAnswer | { wait: string }

/** Why a request closed with no answer anywhere; none where the terminal answered it. */
type CloseReason = 'ended' | 'restart'

type Ask = {
  id: string
  /** The tool it is for: AskUserQuestion for Claude's questions. */
  tool: string
  /** How many questions it asks: AskUserQuestion's; 0 for a permission. */
  questions: number
  /** The tool call it is for, where the plugin could tell: its result closes the ask. */
  toolUseId?: string
  /** The plugin's request that waits on it now; none in the moment between one request and the next. */
  waiter?: (reply: PermissionReply) => void
  /**
   * Ends it without an answer from here (`permission.closed`). It says why when nobody answered it in the terminal:
   * `ended` (Claude stopped, or the turn ended) or `restart`.
   */
  settle: (reason?: CloseReason) => void
  /** Ends the request that waits (`{wait}`), or, while none does, closes the ask when the plugin doesn't come back. */
  timer?: NodeJS.Timeout
}

/** An answer given in the moment between two of the plugin's requests: the next one takes it. */
type Given = { answer: PermissionAnswer; timer: NodeJS.Timeout }

const QUESTION_TOOL = 'AskUserQuestion'
/** Claude's plan, put to the person as it leaves plan mode: approved or sent back, never allowed for good. */
const PLAN_TOOL = 'ExitPlanMode'
const ANSWER_LIMIT = 10_000

/** The first open request, as the app says what a chat waits for. */
function firstAsk(asks: Map<string, Ask>): { tool: string; questions: number } | null {
  for (const ask of asks.values()) return { tool: ask.tool, questions: ask.questions }
  return null
}

/** How many questions a request asks: AskUserQuestion's list, 0 for any other tool. */
function questionCount(tool: string, input: unknown): number {
  const questions = (input as { questions?: unknown } | null)?.questions
  return tool === QUESTION_TOOL && Array.isArray(questions) ? questions.length : 0
}

/** One answer per question, each said: a label, labels joined, or the person's own words. */
function answersOf(value: unknown, count: number): string[] {
  if (!Array.isArray(value) || value.length !== count) throw new UserError(`answer each of the ${count} questions`)
  return value.map((answer) => {
    if (typeof answer !== 'string' || answer.trim() === '') throw new UserError('answer each question')
    if (answer.length > ANSWER_LIMIT) throw new UserError(`an answer may have at most ${ANSWER_LIMIT} characters`)
    return answer.trim()
  })
}

type Runtime = {
  status: ChatStatus
  waitingFor?: string
  hint?: string
  connected: boolean
  queue: string[]
  /** Which queued messages were spoken (voice mode), beside `queue`. */
  spokenQueue: boolean[]
  /** The spoken message typed last, until its turn ends: the plugin asks, so that Claude knows it was spoken. */
  spoken?: string
  inbox: Record<string, unknown>[]
  poll?: (messages: Record<string, unknown>[]) => void
  asks: Map<string, Ask>
  given: Map<string, Given>
  usage?: Usage
  commands: Command[]
  lastActivity: number
  startedAt: number
  /** When a message was typed that the session has not taken yet: nothing more is typed until it does. */
  typedAt?: number
  /** The model and effort the plugin last reported. */
  model?: string
  effort?: string
  /** This hub saw the chat's claude end: a poll from it after that is its last, not one from before a hub restart. */
  ended?: boolean
  /** The hub answered, or tried to answer, Claude Code's folder trust question in this launch: it does so once. */
  trustTried?: boolean
  /** What the main loop's last turn left running that wakes it again (background work, timers), and when it ended. */
  waits?: { on: string[]; since: number }
  /**
   * Nothing is typed meanwhile: its conversation is being cut, to branch it off or to move part of it out (sides.ts), or
   * what it runs on is being chosen.
   */
  held?: boolean
  /** What its plugin was asked to name it by, until it answers: a claude started again meanwhile is asked again. */
  naming?: Record<string, unknown>
  /** What a first message is judged by where its own words are not it (a chain's step), and that message. */
  judgedBy?: { message: string; work: string }
  /** Whether its plugin knows how to take the conversation back to a turn, as it says in its hello. */
  goesBack?: boolean
}

/**
 * Claude Code's folder trust question on a terminal's screen, with the answer its cursor is on (null where neither is
 * clear). Null when the screen does not ask it, or when claude exited after it (the launcher's last words).
 */
export function trustQuestion(screen: string): { choice: 'yes' | 'no' | null } | null {
  const lines = screen.split('\n').map((line) => line.trim())
  if (lines.some((line) => /^claude exited with code \d+$/.test(line))) return null
  if (!lines.some((line) => /trust this folder/i.test(line))) return null
  const cursor = lines.find((line) => line.startsWith('❯'))
  return { choice: cursor === undefined ? null : /\byes\b/i.test(cursor) ? 'yes' : /\bno\b/i.test(cursor) ? 'no' : null }
}

/** Commands the web app does not send, and why. */
export const REFUSED: Record<string, string> = {
  login: 'Log in from a terminal on the Mac mini.',
  logout: 'Log out from a terminal on the Mac mini.',
}

/** The new chat's title until its first message names it: a workflow, to the person. */
export const UNTITLED = 'New workflow'
/** What an untitled chat was called before: such a chat is still named by its next message. */
const UNTITLED_BEFORE = 'New chat'
/** A side chat's title until its first message names it. */
export const UNTITLED_SIDE = 'New side chat'
const UNNAMED = new Set([UNTITLED, UNTITLED_BEFORE, UNTITLED_SIDE])

/** `--effort`'s levels. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/** What `/model` and `/effort` take to have the first message choose both (again), before there was one. */
const AUTO = 'auto'

/** What `/model` and `/effort` set, as typed: claude's own would save it as the default of every session. */
type Setting = { key: 'model' | 'effort'; value: string | null } | { key: 'model' | 'effort'; value?: undefined }

/**
 * Reads `/model [name]` or `/effort [level]`: the hub's to handle, for this chat alone (`--model`, `--effort` at its
 * next launch). `default` goes back to the user's own, `auto` to what the first message chooses. Without an argument it
 * only asks which is in use.
 */
export function setting(message: string): Setting | undefined {
  const match = /^\/(model|effort)(?:\s+(.*))?$/s.exec(message.trim())
  if (match === null) return undefined
  const key = match[1] as 'model' | 'effort'
  const argument = match[2]?.trim()
  if (!argument) return { key }
  if (argument === 'default') return { key, value: null }
  if (argument === AUTO) return { key, value: AUTO }
  if (key === 'effort') {
    if (!EFFORTS.includes(argument)) throw new UserError(`/effort takes ${EFFORTS.join(', ')}, default or auto`)
    return { key, value: argument }
  }
  // An alias (`opus`, `sonnet[1m]`) or a full name (`claude-opus-5-5`).
  if (!/^[\w.-]+(\[\w+\])?$/.test(argument)) throw new UserError('/model takes one name, such as opus, sonnet, haiku, default or auto')
  return { key, value: argument }
}

/**
 * A message's own words, without the marks Claude Code puts around a longer paste (`<pasted_content id="…">`): all the
 * hub types comes in as a paste, so its longer messages arrive with them.
 */
export function unpasted(text: string): string {
  const words = text.replace(/\n*<pasted_content id="([\w-]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n*/g, (_, _id, pasted: string) => `\n\n${pasted}\n\n`)
  return words === text ? text : words.trim()
}

/**
 * Where a turn ended, for a plugin to find in its session: the transcript's row, or for a turn whose row was not told
 * (from before side chats, or to an older plugin) what stands around it: its answer, and the message that followed.
 */
export type Point = { row: string } | { place: Place }
/** `later`: how many of the same come after it in the chat. */
export type Place = { answer: string; said?: string; later: number }

/** A chat's `forkPoint` as it is kept: the row, or the place as JSON. */
export const keepPoint = (point: Point): string => ('row' in point ? point.row : JSON.stringify(point.place))
const readPoint = (kept: string): Point => (kept.startsWith('{') ? { place: JSON.parse(kept) as Place } : { row: kept })

/**
 * A title from a first message: its first line, cut at a word near `limit` characters. It stands until the plugin
 * says the message in a few words (`shortTitle`).
 */
export function titleFrom(text: string, limit = 60): string {
  const line =
    text
      .split('\n')
      .map((part) => part.replace(/^\s*(?:[#>]+|[-*]|\d+\.)\s+/, '').replace(/\s+/g, ' ').trim())
      .find((part) => part !== '') ?? ''
  const capital = /^[a-z]+(?=[\s,]|$)/.test(line) ? line.charAt(0).toUpperCase() + line.slice(1) : line
  if (capital.length <= limit) return capital
  const cut = capital.slice(0, limit)
  const space = cut.lastIndexOf(' ')
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`
}

/** The most of a first message the plugin is sent to name the chat by: its gist is at the start. */
const NAMING_TEXT_LIMIT = 4000
/** The most of a first message the plugin is sent to judge the work by, and how long the first message waits for it. */
const JUDGING_TEXT_LIMIT = 6000
const JUDGING_MS = 15_000
/** How long it waits for GitHub to say what the issues it names are about. */
const ISSUE_MS = 5000

/**
 * A chat's title from what the plugin's model made of its first message: its first line without quotes, a label or a
 * full stop, cut at a word near 48 characters. Null when nothing is left.
 */
export function shortTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const line = value
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '')
  if (line === undefined) return null
  const bare = line
    .replace(/^(?:#+\s*)?(?:\*\*)?(?:title|titel|name|naam)(?:\*\*)?\s*:\s*/i, '')
    .replace(/^[\s"'“”‘’`*_]+|[\s"'“”‘’`*_]+$/g, '')
    .replace(/[\s.,;:]+$/, '')
  return titleFrom(bare, 48) || null
}

/** Keys the console may press. */
const KEYS = new Set(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BTab', 'Space', 'BSpace', 'C-c', 'y', 'n', '1', '2', '3', '4', '5'])

/** The plugin's read-only schematic tools (plugin/hooks/register.ts). */
const SCHEMATIC_TOOLS = ['schematic_routes', 'schematic_trace', 'schematic_chip', 'schematic_flows', 'schematic_flow', 'map_show', 'map_view']
/** The workbench's tools that need nothing but the hub: they point at the files and the app, and ask what is open there. */
const WORKBENCH_TOOLS = ['files_show', 'files_view', 'app_show', 'app_view']
/** The GitHub surface's, for a project on GitHub with gh set up: they read it, and point at its issues. */
const GITHUB_TOOLS = ['github_show', 'github_view']
/** A chat in a worktree of a project on GitHub puts its finished work to the person: it only asks them. */
const GATE_TOOLS = ['work_ready', 'chain_plan']
/** A chat in a worktree settles the branch its work builds on: it moves only its own worktree. */
const WORKTREE_TOOLS = ['workflow_base']

/** The most of why a chat chose its base that the person is told. */
const BASE_WHY_LIMIT = 300
const TYPED_TIMEOUT_MS = 5000
/** How long Send now waits after typing the queued messages before Claude Code's send now: it queues them on the Enter. */
const SEND_NOW_AFTER_MS = 400

/** How many queued messages Send now takes: those before the first slash command, which keeps a turn of its own. */
export function sendable(queue: readonly string[]): number {
  const command = queue.findIndex((message) => message.startsWith('/'))
  return command === -1 ? queue.length : command
}

const POLL_MS = 25_000
/** How long a side chat's fork may take to go back to where it branched off. */
const TAKE_BACK_MS = 60_000
/** How long a claude may take to start before what waits on it gives up. */
const READY_MS = 60_000
/** How long an open request waits for the plugin to ask again after `{wait}`, before it counts the plugin as gone. */
const REJOIN_MS = 30_000

/**
 * A permission rule that lets claude read a folder outside its project, as Claude Code spells an absolute path: `//`
 * and the path, a Windows one in the POSIX form it matches (`C:\\Users\\a` as `//c/Users/a`).
 */
export function readRule(folder: string, platform: NodeJS.Platform = process.platform): string {
  const path = platform === 'win32' ? `/${folder.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase()).replaceAll('\\', '/')}` : folder
  return `Read(/${path}/**)`
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function clip(text: string, length = 240): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

/** The chats: their claude processes in the terminal, the plugin's link to each, and what the web app sees. */
export class Chats extends EventEmitter<{
  hub: [HubEvent]
  /** The commands a chat's claude has, each time it says them. */
  commands: [string, Command[]]
  /** What a chat's model answered an `askLines`; null when it gave nothing. */
  lines: [string, { ask: string; text: string | null }]
  /** A slash command sent from the app, by its name. */
  typed: [string]
}> {
  private readonly runtimes = new Map<string, Runtime>()
  private readonly timers: NodeJS.Timeout[] = []
  /** New worktrees catching up with their remote, by chat: what moves or removes one waits for it, and so does closing. */
  private readonly catching = new Map<string, Promise<unknown>>()
  /** What the hub asked a chat's plugin and waits to hear, by the request. */
  private readonly requests = new Map<string, { chatId: string; heard: (answer: Record<string, unknown>) => void; failed: (error: Error) => void }>()
  /** Worktrees of archived chats being put away, by chat: starting the chat again waits for it, and so does closing. */
  private readonly puttingAway = new Map<string, Promise<void>>()
  /** Closed with the hub: a timer left waiting does nothing more. */
  private closed = false
  private readonly store: Store
  private readonly terminal: Terminal
  private readonly config: Config
  /** The link socket the plugin reaches the hub on. On Windows, which has none, the link's loopback address. */
  socketPath: string

  constructor(store: Store, terminal: Terminal, config: Config) {
    super()
    this.store = store
    this.terminal = terminal
    this.config = config
    this.socketPath = join(config.dataDir, 'run', 'link.sock')
    if (process.platform === 'win32') this.socketPath = `http://127.0.0.1:${config.linkPort}`
  }

  /** Where the link listens, once it does: a link told to take any free port (`linkPort` 0) says which it took. */
  linkAt(address: string): void {
    this.socketPath = address
  }

  /** Finds the chats still running from before a restart, and starts the timers. */
  async open(): Promise<void> {
    // Requests left open by the hub before it: no plugin waits on them here, so the terminal's dialog has them.
    for (const { chatId, askId } of this.store.unsettledAsks()) this.add(chatId, 'permission.closed', { askId, reason: 'restart' })
    await this.reconcile()
    this.timers.push(setInterval(() => void this.reconcile().catch(() => undefined), 3000))
    this.timers.push(setInterval(() => void this.stopIdle().catch(() => undefined), 60_000))
  }

  /** Stops the timers and answers what waits; done once git is done with the new worktrees. */
  async close(): Promise<void> {
    this.closed = true
    for (const timer of this.timers) clearInterval(timer)
    for (const runtime of this.runtimes.values()) {
      for (const ask of runtime.asks.values()) clearTimeout(ask.timer)
      for (const given of runtime.given.values()) clearTimeout(given.timer)
      runtime.poll?.([])
    }
    for (const request of [...this.requests.values()]) request.failed(new UserError('the hub is restarting'))
    await Promise.all([...this.catching.values(), ...this.puttingAway.values()])
  }

  private runtime(id: string): Runtime {
    let runtime = this.runtimes.get(id)
    if (runtime === undefined) {
      runtime = { status: 'stopped', connected: false, queue: [], spokenQueue: [], inbox: [], asks: new Map(), given: new Map(), commands: [], lastActivity: Date.now(), startedAt: 0 }
      this.runtimes.set(id, runtime)
    }
    return runtime
  }

  private record(id: string): ChatRecord {
    const chat = this.store.chat(id)
    if (chat === undefined) throw new UserError(`no chat ${id}`)
    return chat
  }

  private terminalName(id: string): string {
    return `ci-${id}`
  }

  view(chat: ChatRecord): ChatView {
    const { secret: _secret, ...kept } = chat
    const runtime = this.runtime(chat.id)
    const workdir = chat.worktree ?? chat.projectPath
    const work = this.store.openWork(chat.id)
    return {
      ...kept,
      projectId: projectId(chat.projectPath),
      workdir,
      workdirId: projectId(workdir),
      status: runtime.status,
      phase: this.phase(chat.id, work !== undefined),
      paused: this.pausedIn(chat.id) ?? null,
      background: runtime.waits?.on ?? [],
      waitingFor: runtime.waitingFor,
      hint: runtime.hint,
      queue: [...runtime.queue],
      usage: runtime.usage,
      asks: [...runtime.asks.keys()],
      asking: firstAsk(runtime.asks),
      reported: { model: runtime.model, effort: runtime.effort },
      review: work === undefined ? null : { workId: work.id, title: work.title, at: work.at },
      sides: chat.parent === null ? this.store.sides(chat.id).map((side) => this.sideView(side)) : [],
    }
  }

  private phase(id: string, presented: boolean): Phase {
    const { status, asks, hint, queue, typedAt, waits } = this.runtime(id)
    return phaseOf({
      status,
      asks: asks.size,
      hint,
      sending: queue.length > 0 || typedAt !== undefined,
      waits: waits !== undefined,
      presented,
      accepted: this.store.acceptedLast(id),
      paused: this.pausedIn(id),
      turn: this.store.lastTurn(id),
    })
  }

  private sideView(side: ChatRecord): SideView {
    const { status, waitingFor, asks } = this.runtime(side.id)
    const { id, title, archived: closed, lastText, createdAt, updatedAt } = side
    const phase = this.phase(id, false)
    return { id, title, status, phase, closed, waiting: phase === 'asking', waitingFor, asking: firstAsk(asks), lastText, createdAt, updatedAt }
  }

  list(projectPath?: string, archived = false): ChatView[] {
    return this.store.chats({ projectPath, archived }).map((chat) => this.view(chat))
  }

  get(id: string): ChatView {
    return this.view(this.record(id))
  }

  commands(id: string): Command[] {
    this.record(id)
    return this.runtime(id).commands
  }

  /** The chats whose claude the plugin has connected, the one active last first. */
  private connected(): string[] {
    return [...this.runtimes]
      .filter(([, runtime]) => runtime.connected && runtime.status !== 'stopped')
      .sort(([, a], [, b]) => b.lastActivity - a.lastActivity)
      .map(([id]) => id)
  }

  /** Has a running claude say its commands again: skills may have come or gone since it started. False when none runs. */
  relist(): boolean {
    const id = this.connected()[0]
    if (id !== undefined) this.tell(id, { type: 'commands' })
    return id !== undefined
  }

  /**
   * Has a chat's model (`preferred`, or any that runs, but for those in `except`) say when to use some skills; `lines`
   * answers. Which chat was asked; null when there is none to ask.
   */
  askLines(request: LinesRequest, preferred?: string, except: ReadonlySet<string> = new Set()): string | null {
    const running = this.connected().filter((id) => !except.has(id))
    const id = preferred !== undefined && running.includes(preferred) ? preferred : running[0]
    if (id !== undefined) this.tell(id, { type: 'skills', ...request })
    return id ?? null
  }

  events(id: string, after = 0, last?: number): ChatEvent[] {
    this.record(id)
    return this.store.events(id, after, last)
  }

  /** How a chat is paused as a step of a chain: the chains say (`Chains`), and `restate` it as that changes. */
  pausedIn: (id: string) => Paused | undefined = () => undefined

  /** Tells the app where a chat stands again: its chain changed that. */
  restate(id: string): void {
    this.changed(id)
  }

  private changed(id: string): void {
    const chat = this.store.chat(id)
    if (chat === undefined) return
    this.emit('hub', { kind: 'chat', chat: this.view(chat) })
    // Its workflow lists it, and waits for the person where it does.
    if (chat.parent !== null) this.changed(chat.parent)
  }

  /** The workflow a chat is of: itself, or a side chat's main chat. Its worktree, its app and its surfaces are the workflow's. */
  workflowOf(id: string): string {
    return this.record(id).parent ?? id
  }

  /** Changes what the chats of a workflow share: its worktree's branch, and the branch its work builds on. */
  private updateWorkflow(id: string, patch: Pick<Partial<ChatRecord>, 'branch' | 'base' | 'baseChosen'>): void {
    const workflow = this.workflowOf(id)
    for (const each of [workflow, ...this.store.sides(workflow).map((side) => side.id)]) this.store.updateChat(each, patch)
    this.changed(workflow)
  }

  private add(id: string, type: string, data: Record<string, unknown>): ChatEvent {
    const event = this.store.addEvent(id, type, data)
    this.emit('hub', { kind: 'event', event })
    return event
  }

  private notice(id: string, text: string, level: 'info' | 'error' = 'info'): void {
    this.add(id, 'notice', { text, level })
  }

  /** Records an event of the chat that comes from elsewhere in the hub (the gate's), and tells the app. */
  addEvent(id: string, type: string, data: Record<string, unknown>): ChatEvent {
    return this.add(id, type, data)
  }

  /** Tells the app the chat changed outside its own doing: its work was presented, accepted or sent back. */
  touch(id: string): void {
    this.changed(id)
  }

  /**
   * A new chat, its claude starting at once. Without a title its first message names it. With a base (a chain's step)
   * its worktree starts from that branch, settled. With `auto` its first message chooses its model and effort
   * (auto-model.ts), unless they are given.
   */
  async create(input: { projectPath: string; title?: string; model?: string; effort?: string; auto?: boolean; permissionMode?: string; base?: string }): Promise<ChatView> {
    const model = input.model ? setting(`/model ${input.model}`) : undefined
    const effort = input.effort ? setting(`/effort ${input.effort}`) : undefined
    const now = Date.now()
    const chat: ChatRecord = {
      id: newChatId(),
      projectPath: input.projectPath,
      title: input.title?.trim() || UNTITLED,
      sessionId: randomUUID(),
      launched: false,
      model: model?.value ?? null,
      effort: effort?.value ?? null,
      auto: input.auto === true && model === undefined && effort === undefined,
      permissionMode: input.permissionMode || null,
      secret: randomBytes(24).toString('base64url'),
      createdAt: now,
      updatedAt: now,
      lastText: '',
      archived: false,
      verbose: false,
      worktree: null,
      branch: null,
      base: null,
      baseChosen: true,
      parent: null,
      forkSession: null,
      forkPoint: null,
    }
    let made: Worktree | undefined
    let unmade: string | undefined
    if (this.config.worktrees && (await canBranch(chat.projectPath))) {
      try {
        // On the remote's default branch for a start: its Claude says what the work builds on (`workflow_base`).
        made = await makeWorktree(chat.projectPath, chat.id, input.base ?? null)
        Object.assign(chat, { worktree: made.path, branch: made.branch, base: made.baseName, baseChosen: made.baseName === null || input.base !== undefined })
      } catch (error) {
        unmade = (error as Error).message.trim().split('\n').pop()
      }
    }
    this.store.createChat(chat)
    if (chat.worktree !== null) this.notice(chat.id, `Works in its own worktree, on branch ${chat.branch}.`)
    if (unmade !== undefined) this.notice(chat.id, `No worktree of its own (${unmade}): it works in the project folder.`, 'error')
    await this.start(chat.id)
    // Made from the remote's branch as fetched before, so that the workflow opens at once: it catches up meanwhile.
    if (made !== undefined && input.base === undefined) {
      const id = chat.id
      const caught = catchUp(chat.projectPath, made, () => !this.closed && this.store.chat(id) !== undefined && this.nothingSent(this.record(id)))
        .catch(() => false)
        .finally(() => this.catching.delete(id))
      this.catching.set(id, caught)
    }
    return this.get(chat.id)
  }

  /**
   * Keeps a side chat of a workflow: a chat of its own, in the workflow's worktree, on its model, effort and mode, which
   * forks from `forkSession` or, moved out of the main chat, goes on in the session it was held in (`launched`).
   */
  addSide(id: string, side: Pick<ChatRecord, 'sessionId' | 'launched' | 'forkSession' | 'forkPoint'> & { id?: string; title?: string; lastText?: string }): ChatRecord {
    const main = this.record(id)
    const now = Date.now()
    const chat: ChatRecord = {
      ...main,
      id: side.id ?? newChatId(),
      title: side.title || UNTITLED_SIDE,
      sessionId: side.sessionId,
      launched: side.launched,
      secret: randomBytes(24).toString('base64url'),
      createdAt: now,
      updatedAt: now,
      lastText: side.lastText ?? '',
      archived: false,
      auto: false,
      baseChosen: true,
      parent: id,
      forkSession: side.forkSession,
      forkPoint: side.forkPoint,
    }
    this.store.createChat(chat)
    return chat
  }

  /** How full a chat's context window is, where another chat's claude said it: of the session it took over. */
  setContext(id: string, context: Usage['context']): void {
    const runtime = this.runtime(id)
    runtime.usage = { ...runtime.usage, context }
  }

  /** Starts the chat's claude in its terminal: a new session the first time, or a side chat's fork; a resume after that. */
  async start(id: string): Promise<void> {
    const workflow = this.workflowOf(id)
    await this.puttingAway.get(workflow)
    const chat = this.record(id)
    const runtime = this.runtime(id)
    if (runtime.status !== 'stopped') return
    if (chat.archived) this.store.updateChat(id, { archived: false })
    // A side chat opened again brings an archived workflow back with it.
    if (workflow !== id && this.record(workflow).archived) {
      this.store.updateChat(workflow, { archived: false })
      this.changed(workflow)
    }
    if (chat.worktree !== null && chat.branch !== null) {
      // Archiving took it away: back on its branch, or anew where that went too.
      const again = await restoreWorktree(chat.projectPath, chat.worktree, chat.branch, chat.base).catch((error: Error) => {
        throw new UserError(`its worktree could not be made again: ${error.message.trim().split('\n').pop()}`)
      })
      if (again === 'branch') this.notice(id, `Its worktree is back, on branch ${chat.branch}.`)
      if (again === 'new') this.notice(id, `Its worktree is made anew${chat.base === null ? '' : ` from ${chat.base}`}: branch ${chat.branch} was gone.`)
    }
    // Before its first turn a chat has no conversation to resume, but the claude that ran may have kept a transcript of
    // its start all the same, and `--session-id` refuses an id in use: such a chat starts a session of its own again.
    const sessionId = chat.launched ? chat.sessionId : randomUUID()
    if (sessionId !== chat.sessionId) this.store.updateChat(id, { sessionId })
    // Until its first turn a side chat has none either: it forks again, from the same place in the main chat.
    const fork = chat.launched ? null : chat.forkSession
    const args = [this.config.claudeBin, '--plugin-dir', this.config.pluginDir]
    args.push(...(chat.launched ? ['--resume', sessionId] : [...(fork === null ? [] : ['--resume', fork, '--fork-session']), '--session-id', sessionId]))
    if (chat.model) args.push('--model', chat.model)
    if (chat.effort) args.push('--effort', chat.effort)
    if (chat.permissionMode) args.push('--permission-mode', chat.permissionMode)
    // The project's GitHub repository, when gh is set up: the plugin gives Claude the GitHub surface's tools.
    const github = this.config.ghBin ? ((await githubRepo(chat.projectPath)) ?? '') : ''
    // schematic's queries and the workbench's tools only read, or point the person at something: asking before each
    // would only be in the way.
    const allowed = [
      ...(this.config.schematicBin ? SCHEMATIC_TOOLS : []),
      ...WORKBENCH_TOOLS,
      ...(github ? GITHUB_TOOLS : []),
      ...(github && chat.worktree !== null ? GATE_TOOLS : []),
      ...(chat.worktree !== null ? WORKTREE_TOOLS : []),
    ]
    // And the pictures the person's markup of its app comes with, read without asking: a rule, not --add-dir, which
    // would ask the person to trust the folder at every start.
    // A side chat reads its workflow's too: what it forked from may name them.
    const shots = [id, ...(workflow === id ? [] : [workflow])].map((each) => readRule(shotsFolder(this.config.dataDir, each)))
    args.push('--allowedTools', [...allowed.map((tool) => `mcp__hub-link__${tool}`), ...shots].join(','))
    // A new secret for each launch: the claude a restart (/model, /effort) replaced lives on a moment, polls and says
    // hello again, and must not pass for the new one.
    const secret = randomBytes(24).toString('base64url')
    this.store.updateChat(id, { secret })
    const env: Record<string, string> = { CI_SOCKET: this.socketPath, CI_CHAT: id, CI_SECRET: secret, CI_SCHEMATIC: this.config.schematicBin, CI_GITHUB: github }
    // A chat in a worktree: the plugin tells Claude where the project's own folder is, which it leaves alone, and the
    // branch its work builds on, or that it has yet to choose one.
    if (chat.worktree !== null) {
      env.CI_PROJECT = chat.projectPath
      env.CI_BASE = chat.base ?? ''
      if (!chat.baseChosen) env.CI_CHOOSE_BASE = '1'
    }
    if (workflow !== id) env.CI_SIDE = '1'
    // On Windows the hub tells Claude at the start what the plugin tells it elsewhere, which a plugin of the person
    // may not do under an organization's Claude plan (told.ts); the plugin hears that it was said.
    if (process.platform === 'win32') {
      const { toldAtStart } = await import('./told.ts')
      args.push('--append-system-prompt', toldAtStart(chat.worktree === null ? null : chat.projectPath, github !== '', chat.base ?? '', !chat.baseChosen, workflow !== id).join('\n\n'))
      env.CI_TOLD = '1'
    }
    // Where no shell runs a launcher (Windows), the terminal starts claude itself, the secret in its environment.
    if (this.terminal.launch !== undefined) {
      Object.assign(runtime, { status: 'starting', connected: false, hint: undefined, waitingFor: undefined, startedAt: Date.now(), lastActivity: Date.now(), typedAt: undefined, ended: false, trustTried: false })
      await this.terminal.launch(this.terminalName(id), { cwd: chat.worktree ?? chat.projectPath, argv: args, env })
      this.notice(id, chat.launched ? 'Resumed.' : 'Started.')
      this.changed(id)
      return
    }
    // The launcher holds the chat's secret, so it is the session's to read once: it removes itself first.
    const script = join(this.config.dataDir, 'run', `launch-${id}.sh`)
    await writeFile(
      script,
      [
        '#!/bin/sh',
        'rm -f -- "$0"',
        ...Object.entries(env).map(([key, value]) => `export ${key}=${quote(value)}`),
        args.map(quote).join(' '),
        'code=$?',
        'if [ "$code" -ne 0 ]; then echo; echo "claude exited with code $code"; sleep 120; fi',
        '',
      ].join('\n'),
      { mode: 0o700 },
    )
    Object.assign(runtime, { status: 'starting', connected: false, hint: undefined, waitingFor: undefined, startedAt: Date.now(), lastActivity: Date.now(), typedAt: undefined, ended: false, trustTried: false })
    await this.terminal.start(this.terminalName(id), chat.worktree ?? chat.projectPath, script)
    this.notice(id, chat.launched ? 'Resumed.' : 'Started.')
    this.changed(id)
  }

  async stop(id: string, reason = 'Stopped.'): Promise<void> {
    this.record(id)
    await this.terminal.kill(this.terminalName(id))
    this.stopped(id, reason)
  }

  private stopped(id: string, reason: string): void {
    const runtime = this.runtime(id)
    if (runtime.status === 'stopped') return
    // Its requests go with it: the plugin's wait ends, and the cards say nobody answered.
    for (const ask of [...runtime.asks.values()]) ask.settle('ended')
    runtime.poll?.([])
    for (const request of [...this.requests.values()]) if (request.chatId === id) request.failed(new UserError('its Claude stopped before it answered'))
    Object.assign(runtime, { status: 'stopped', connected: false, waitingFor: undefined, hint: undefined, poll: undefined, inbox: [], typedAt: undefined, model: undefined, effort: undefined, ended: true, waits: undefined })
    this.notice(id, reason)
    this.changed(id)
  }

  /** Stops a chat and takes it out of the lists; its history stays, and its worktree is put away. */
  async archive(id: string): Promise<void> {
    await this.shelve(id)
    await this.putAway(id)
  }

  /**
   * Archives many at once: they all stop and leave the lists first, which is quick. Their worktrees are put away after
   * that (`away`), one by one, as a repository's worktrees and branches share git's locks. One that cannot be archived
   * is told with why, and the rest go on.
   */
  async archiveAll(ids: readonly string[]): Promise<{ archived: string[]; failed: { id: string; error: string }[]; away: Promise<void> }> {
    const archived: string[] = []
    const failed: { id: string; error: string }[] = []
    for (const id of new Set(ids)) {
      try {
        await this.shelve(id)
        archived.push(id)
      } catch (error) {
        failed.push({ id, error: (error as Error).message })
      }
    }
    const away = (async () => {
      for (const id of archived) {
        if (this.closed) return
        await this.putAway(id)
      }
    })()
    return { archived, failed, away }
  }

  private async shelve(id: string): Promise<void> {
    // A workflow's side chats stop with it: they work in its worktree. Those open stay so, for when it comes back.
    if (this.record(id).parent === null) {
      for (const side of this.store.sides(id)) if (this.runtime(side.id).status !== 'stopped') await this.stop(side.id, 'Stopped with its workflow.')
    }
    await this.stop(id)
    await this.catching.get(id)
    this.store.updateChat(id, { archived: true })
    this.changed(id)
  }

  /** Puts an archived chat's worktree away if nothing would be lost, and says so in the chat; one opened again since keeps it. */
  private async putAway(id: string): Promise<void> {
    const chat = this.store.chat(id)
    // A side chat's worktree is its workflow's.
    if (chat === undefined || !chat.archived || chat.parent !== null || chat.worktree === null || chat.branch === null) return
    const { projectPath, worktree, branch, base } = chat
    const putting = (async () => {
      try {
        const done = await removeWorktree(projectPath, worktree, branch, base)
        if (done === 'removed') this.notice(id, `Its worktree is put away. Opening the workflow again brings it back.`)
        if (done === 'changed') this.notice(id, 'Its worktree stays: it has changes that are not committed.')
      } catch (error) {
        this.notice(id, `Its worktree stays: ${(error as Error).message.trim().split('\n').pop()}`, 'error')
      }
    })().finally(() => this.puttingAway.delete(id))
    this.puttingAway.set(id, putting)
    await putting
  }

  /**
   * Whether nothing was ever sent in the chat: no message reached its claude (from here or at its terminal), none
   * waits to, Claude is not at work, and it keeps the name and the settings it was made with.
   */
  private unused(chat: ChatRecord): boolean {
    // A side chat has its workflow's settings from the start.
    return UNNAMED.has(chat.title) && (chat.parent !== null || (chat.model === null && chat.effort === null)) && this.nothingSent(chat)
  }

  /** Whether no message reached the chat's claude (from here or at its terminal), none waits to, and Claude is not at work. */
  private nothingSent(chat: ChatRecord): boolean {
    const runtime = this.runtime(chat.id)
    return (
      !chat.launched &&
      runtime.queue.length === 0 &&
      runtime.typedAt === undefined &&
      runtime.status !== 'busy' &&
      runtime.status !== 'waiting' &&
      !this.store.hasEvent(chat.id, 'prompt')
    )
  }

  /**
   * Takes away a new workflow the person left with nothing sent in it, as if it never was: its claude, its worktree
   * and branch, and all that was kept of it. One used in any way stays, and so does one whose worktree has changes.
   * Says whether it went.
   */
  async discard(id: string): Promise<boolean> {
    if (!this.unused(this.record(id))) return false
    await this.stop(id, 'Left with nothing sent.')
    await this.catching.get(id)
    const chat = this.record(id)
    if (chat.parent === null && chat.worktree !== null && chat.branch !== null) {
      try {
        if ((await removeWorktree(chat.projectPath, chat.worktree, chat.branch, chat.base)) === 'changed') {
          this.notice(id, 'Left with nothing sent, but its worktree has changes: it stays.')
          return false
        }
      } catch (error) {
        this.notice(id, `Left with nothing sent, but its worktree stays: ${(error as Error).message.trim().split('\n').pop()}`, 'error')
        return false
      }
    }
    const now = this.store.chat(id)
    if (now === undefined) return true
    // Sent to meanwhile (from another device): it stays, and its worktree comes back as it starts.
    if (!this.unused(now)) return false
    this.store.removeChat(id)
    this.runtimes.delete(id)
    this.emit('hub', { kind: 'gone', chatId: id })
    if (now.parent !== null) this.changed(now.parent)
    return true
  }

  /** Whether the chat was left as it was made: `discard` would take it away. */
  leftUnused(id: string): boolean {
    return this.unused(this.record(id))
  }

  /**
   * Has the chat's claude ready to go back in its conversation: one that runs with a plugin from before it could is
   * started again, with the one of now.
   */
  async readyToGoBack(id: string): Promise<void> {
    await this.ready(id)
    if (this.runtime(id).goesBack === true) return
    await this.terminal.kill(this.terminalName(id))
    this.stopped(id, 'Restarting Claude, which ran with an older version of schematic.')
    await this.ready(id)
  }

  /** Starts the chat's claude where it is stopped, and waits until its plugin said hello. */
  async ready(id: string, timeoutMs = READY_MS): Promise<void> {
    const runtime = this.runtime(id)
    if (runtime.status === 'stopped') await this.start(id)
    const up = () => runtime.connected && runtime.status !== 'starting'
    if (up()) return
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer)
        this.off('hub', look)
        if (error === undefined) resolve()
        else reject(error)
      }
      const look = (hub: HubEvent) => {
        if (hub.kind !== 'chat' || hub.chat.id !== id) return
        if (up()) done()
        else if (runtime.status === 'stopped') done(new UserError('its Claude did not start'))
      }
      const timer = setTimeout(() => done(new UserError('its Claude takes too long to start')), timeoutMs)
      this.on('hub', look)
    })
  }

  /** Asks the chat's plugin something, and waits for its answer (its `answered` event). */
  request(id: string, message: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const asked = randomBytes(6).toString('base64url')
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer)
        this.requests.delete(asked)
      }
      const failed = (error: Error) => {
        end()
        reject(error)
      }
      const heard = (answer: Record<string, unknown>) => {
        end()
        resolve(answer)
      }
      const timer = setTimeout(() => failed(new TimedOut('its Claude did not answer in time')), timeoutMs)
      this.requests.set(asked, { chatId: id, heard, failed })
      this.tell(id, { ...message, ask: asked })
    })
  }

  /**
   * Takes a side chat's fork back to where it branched off, before anything is typed into it: it forked from all the
   * main chat had said. Until its first turn it does so each time its plugin says hello; done twice, it changes nothing.
   */
  private async takeBack(id: string): Promise<void> {
    const chat = this.record(id)
    const runtime = this.runtime(id)
    if (chat.launched || chat.forkSession === null || chat.forkPoint === null || runtime.held === true) return
    runtime.held = true
    try {
      const answer = await this.request(id, { type: 'branch', ...readPoint(chat.forkPoint), here: true }, TAKE_BACK_MS)
      if (typeof answer.sessionId !== 'string') throw new UserError(str(answer.error) || 'Claude Code refused')
    } catch (error) {
      if (this.closed || this.runtime(id).status === 'stopped') return
      this.notice(id, `Could not go back to where this side chat branched off (${(error as Error).message}): it knows all the main chat does.`, 'error')
    } finally {
      runtime.held = false
    }
  }

  /** Keeps what is sent waiting while part of the chat's conversation is moved out; what waited then goes. */
  holdBack(id: string, held: boolean): void {
    this.runtime(id).held = held
    if (!held) void this.pump(id)
  }

  /** The session the chat goes on in, once the plugin moved it to another: what is kept of it is up to date before it is told. */
  private inSession(id: string, sessionId: string): void {
    const before = this.record(id).sessionId
    if (!sessionId) return
    if (sessionId !== before) this.store.updateChat(id, { sessionId })
    this.onSession(id, before, sessionId)
  }

  /** Told the session a chat's claude says it is in, and the one it was in before (sides.ts). */
  onSession: (id: string, before: string, now: string) => void = () => undefined

  /** Names a side chat moved out of its main chat after its own first message, a few words from the main chat's plugin. */
  nameMoved(id: string, message: string): void {
    const side = this.record(id)
    if (side.parent === null || message.startsWith('/')) return
    const title = titleFrom(message)
    if (!title) return
    this.store.updateChat(id, { title })
    this.tell(side.parent, { type: 'title', text: message.slice(0, NAMING_TEXT_LIMIT), provisional: title, for: id })
  }

  rename(id: string, title: string): void {
    this.record(id)
    if (!title.trim()) throw new UserError('a title is needed')
    this.store.updateChat(id, { title: title.trim() })
    this.changed(id)
  }

  /** Whether the app shows each step of this chat's turns, or only what Claude says. Every open view follows. */
  setVerbose(id: string, verbose: boolean): void {
    this.record(id)
    this.store.updateChat(id, { verbose })
    this.changed(id)
  }

  /**
   * Queues a message (or a slash command) for the chat, starting its claude if it is stopped. `/model` and `/effort`
   * are the hub's: they apply at once unless claude is busy or messages wait, and then in their turn. `work` is what a
   * first message is judged by, where its own words are not it (a chain's step).
   */
  async send(id: string, text: string, spoken = false, attached: readonly string[] = [], work?: string): Promise<void> {
    const chat = this.record(id)
    const words = text.trim()
    if (attached.length > 0 && words.startsWith('/')) throw new UserError('files go with a message, not with a command')
    // The files the person attached (`attachments.ts`), named after the words, a line for each.
    const message = tellAttached(words, attached)
    if (!message) throw new UserError('the message is empty')
    const command = /^\/([\w:-]+)/.exec(message)?.[1]
    if (command !== undefined && REFUSED[command] !== undefined) throw new UserError(REFUSED[command])
    const runtime = this.runtime(id)
    const asked = setting(message)
    if (asked !== undefined && asked.value === undefined) {
      this.notice(id, this.describe(id, asked.key))
      return
    }
    // Named after the words, or the names of the files sent without any.
    if (asked === undefined && command !== undefined) this.emit('typed', command)
    if (asked === undefined) this.name(id, chat, words || attached.map((file) => givenName(basename(file))).join(', '))
    runtime.lastActivity = Date.now()
    const later = runtime.status === 'busy' || runtime.status === 'waiting' || runtime.queue.length > 0 || runtime.typedAt !== undefined || runtime.held === true
    // Where the first message is yet to choose what it runs on, the person's choice goes before those that wait for it.
    const first = chat.auto && runtime.status !== 'busy' && runtime.status !== 'waiting' && runtime.typedAt === undefined
    if (asked !== undefined && (!later || first)) {
      await this.apply(id, asked.key, asked.value ?? null)
      return
    }
    if (work !== undefined) runtime.judgedBy = { message, work }
    runtime.queue.push(message)
    runtime.spokenQueue.push(spoken)
    this.changed(id)
    if (runtime.status === 'stopped') await this.start(id)
    await this.pump(id)
  }

  /**
   * Names an untitled chat after its first message (a slash command does not count): its first line at once, and a
   * few words once the plugin has said the message in them (`named`).
   */
  private name(id: string, chat: ChatRecord, message: string): void {
    if (!UNNAMED.has(chat.title) || message.startsWith('/')) return
    const title = titleFrom(message)
    if (!title) return
    this.store.updateChat(id, { title })
    const naming = { type: 'title', text: message.slice(0, NAMING_TEXT_LIMIT), provisional: title }
    this.runtime(id).naming = naming
    this.tell(id, naming)
  }

  /**
   * The plugin's few words for a chat's first message (null when its model gave none). They take the place of the
   * first line while that still stands, and the chat's branch is named after what stands, while nobody has pushed it.
   */
  private named(id: string, provisional: string, words: string | null): void {
    const chat = this.store.chat(id)
    if (chat === undefined || provisional === '' || chat.title !== provisional) return
    if (words !== null && words !== provisional) {
      this.store.updateChat(id, { title: words })
      this.changed(id)
    }
    // The branch is named after the workflow, never after a side chat of it.
    if (chat.worktree !== null && chat.parent === null) void this.branchMoved(id, nameBranch(chat.worktree, id, words ?? provisional))
  }

  /**
   * Settles the branch a chat's work builds on, and its pull request goes into (`workflow_base`): its worktree moves
   * onto that branch on the remote, in place, with what it holds of its own. Answers what Claude is told; what cannot
   * be done is refused, saying why.
   */
  async chooseBase(id: string, asked: { branch?: unknown; why?: unknown }): Promise<string> {
    const chat = this.record(id)
    if (chat.worktree === null) {
      throw new UserError("this workflow works in the project's own folder, with no worktree of its own to move: it builds on what that folder has checked out")
    }
    const wanted = typeof asked.branch === 'string' ? asked.branch.trim() : ''
    if (wanted === '') throw new UserError('name the branch the work builds on, as the remote has it: `main`, `release/2.0.0`')
    const why = typeof asked.why === 'string' ? asked.why.trim().replaceAll(/\s+/g, ' ').slice(0, BASE_WHY_LIMIT) : ''
    await this.catching.get(id)
    const result = await moveWorktree(chat.projectPath, chat.worktree, chat.base, wanted)
    if ('refused' in result) throw new UserError(result.refused)
    const { base, ref, how, commits, at, subject } = result.moved
    const before = chat.baseChosen ? chat.base : null
    this.updateWorkflow(id, { base, baseChosen: true })
    this.notice(id, `Builds on ${base}${before !== null && before !== base ? `, not ${before}` : ''}${why === '' ? '.' : `: ${why}`}`)
    this.changed(id)
    const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
    const now = `${at.slice(0, 10)} ${JSON.stringify(subject)}`
    const moved =
      how === 'there'
        ? `its worktree is on ${ref} already (${now})${commits > 0 ? `, with its ${plural(commits, 'commit')} on top` : ''}.`
        : how === 'reset'
          ? `its worktree now starts from ${ref} as fetched just now (${now}); any changes not committed came along. Install the dependencies again before you run what needs them: they may differ on this branch.`
          : `its ${plural(commits, 'commit')} now sit on ${ref} (${now}). Install the dependencies again before you run what needs them: they may differ on this branch.`
    return `This workflow builds on ${base}: ${moved} When the work is done, open its pull request into ${base} (\`gh pr create --base ${base}\`).`
  }

  /** Keeps the branch a chat's worktree is on, as it was renamed or as Claude switched it. */
  private async branchMoved(id: string, found: Promise<string | null>): Promise<void> {
    const branch = await found.catch(() => null)
    // git may answer after the hub closed (slowly, on Windows).
    const chat = this.closed || branch === null ? undefined : this.store.chat(id)
    if (branch === null || chat === undefined || chat.branch === branch) return
    this.updateWorkflow(id, { branch })
  }

  /** What `/model` or `/effort` alone says: what the chat runs on, and how to change it. */
  private describe(id: string, key: 'model' | 'effort'): string {
    const chosen = this.record(id)[key]
    const reported = this.runtime(id)[key]
    if (this.record(id).auto) return `${key === 'model' ? 'Model' : 'Effort'}: chosen from your first message. /${key} with a name, or default, sets it yourself.`
    const now = chosen ?? `your default${reported ? ` (${reported})` : ''}`
    return key === 'model'
      ? `Model: ${now}. /model opus, sonnet, haiku or default changes it for this chat alone.`
      : `Effort: ${now}. /effort ${EFFORTS.join(', ')} or default changes it for this chat alone.`
  }

  /** Sets the chat's model or effort, and restarts its claude with it (the conversation resumes). */
  private async apply(id: string, key: 'model' | 'effort', value: string | null): Promise<void> {
    const chat = this.record(id)
    const label = key === 'model' ? 'Model' : 'Effort'
    if (value === AUTO) return this.chooseAgain(id)
    // The person's own choice, their defaults too: nothing is chosen for them any more.
    if (chat.auto) this.store.updateChat(id, { auto: false })
    if (chat.auto && value === null) {
      this.notice(id, 'Runs on your defaults: its first message does not choose its model and effort.')
      this.changed(id)
      return
    }
    if (chat[key] === value) {
      this.notice(id, `${label} is already ${value ?? 'your default'} in this chat.`)
      return
    }
    this.store.updateChat(id, { [key]: value })
    await this.runWith(id, `${label} ${value === null ? 'back to your default' : `set to ${value}`} for this chat`)
  }

  /** Starts a chat's claude again on the model and effort it has now, as `said`; one that is stopped, when it starts. */
  private async runWith(id: string, said: string, restarting = 'Restarting Claude with it.'): Promise<void> {
    if (this.runtime(id).status === 'stopped') {
      this.notice(id, `${said}. It applies when the chat starts.`)
      this.changed(id)
      return
    }
    await this.terminal.kill(this.terminalName(id))
    this.stopped(id, `${said}. ${restarting}`)
    await this.start(id)
  }

  /** Leaves a chat's model and effort to its first message (`auto`), after the person set them; once there was one, no more. */
  private async chooseAgain(id: string): Promise<void> {
    const chat = this.record(id)
    if (chat.launched || chat.parent !== null) {
      this.notice(id, "Model and effort are chosen once, from a workflow's first message. /model and /effort with a name change them here.")
      return
    }
    if (chat.auto) {
      this.notice(id, 'Its first message chooses its model and effort already.')
      return
    }
    this.store.updateChat(id, { auto: true, model: null, effort: null })
    const said = 'Its first message chooses its model and effort'
    if (chat.model !== null || chat.effort !== null) return this.runWith(id, said, 'Restarting Claude on your defaults until then.')
    this.notice(id, `${said}.`)
    this.changed(id)
  }

  /**
   * What an issue or pull request of a chat's project says, for a first message that only names it to be judged by
   * (`main.ts`); undefined where it cannot be read.
   */
  readIssue: (projectPath: string, number: number) => Promise<string | undefined> = async () => undefined

  /**
   * How demanding the work is that a first message asks for, as its plugin's model says it. One that only names an issue
   * says too little: that is judged again with what the issue says.
   */
  private async judge(id: string, message: string): Promise<Work | undefined> {
    const ask = async (text: string) => readWork((await this.request(id, { type: 'judge', text: text.slice(0, JUDGING_TEXT_LIMIT) }, JUDGING_MS)).work)
    const { judgedBy } = this.runtime(id)
    const text = judgedBy?.message === message ? judgedBy.work : message
    const work = await ask(text)
    const named = work === 'unclear' ? issuesNamed(text) : []
    if (named.length === 0 || this.closed) return work
    const { projectPath } = this.record(id)
    const late = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ISSUE_MS).unref())
    const said = await Promise.all(named.map((number) => Promise.race([this.readIssue(projectPath, number).catch(() => undefined), late])))
    const issues = said.flatMap((issue, at) => (issue === undefined ? [] : [`Issue #${named[at]}, which it names:\n${issue}`]))
    // Taken back or settled meanwhile: nothing is left to judge.
    if (issues.length === 0 || this.closed || this.runtime(id).queue[0] !== message || !this.record(id).auto) return work
    return (await ask([text.slice(0, JUDGING_TEXT_LIMIT / 3), ...issues].join('\n\n'))) ?? work
  }

  /**
   * Chooses what a chat runs on from its first message, which waits in the queue meanwhile: its plugin's model says how
   * demanding the work is, and claude starts again on the model and effort for that (auto-model.ts). Where no answer
   * comes, or the message does not say what the work is, it goes on as it runs, on the person's defaults.
   */
  private async choose(id: string): Promise<void> {
    const runtime = this.runtime(id)
    const message = runtime.queue[0] as string
    let work: Work | undefined
    runtime.held = true
    try {
      work = await this.judge(id, message)
    } catch {
      // Too late, or its claude stopped: said below, or asked again at its next start.
    } finally {
      runtime.held = false
    }
    const chat = this.closed ? undefined : this.store.chat(id)
    if (chat === undefined || runtime.status === 'stopped') return
    // Taken back meanwhile: the next message chooses. Or a turn began, at its terminal: that settled it.
    if (runtime.queue[0] !== message || !chat.auto) return this.pump(id)
    const { model, effort, said } = engineFor(work)
    this.store.updateChat(id, { auto: false, model, effort })
    if (model === null && effort === null) {
      this.notice(id, said)
      this.changed(id)
      return this.pump(id)
    }
    try {
      await this.terminal.kill(this.terminalName(id))
      this.stopped(id, said)
      await this.start(id)
      // The claude that stopped may not have named the chat yet.
      if (runtime.naming !== undefined) this.tell(id, runtime.naming)
    } catch (error) {
      this.notice(id, `Claude did not start again: ${(error as Error).message}`, 'error')
    }
  }

  /** Takes a queued message back. */
  unqueue(id: string, index: number): void {
    const runtime = this.runtime(id)
    runtime.queue.splice(index, 1)
    runtime.spokenQueue.splice(index, 1)
    this.changed(id)
  }

  /**
   * Sends the queued messages now, as at the terminal: typed into claude while it works, where Claude Code queues them
   * itself, and then its send now (Ctrl+X Ctrl+S), which stops the turn and sends them. They go together, as one
   * message, up to a slash command: that one and what follows go in their turn. (Escape would leave the stopped turn's
   * prompt in claude's box, before what is typed next.)
   */
  async sendNow(id: string): Promise<void> {
    this.record(id)
    const runtime = this.runtime(id)
    const count = sendable(runtime.queue)
    if (count === 0) return
    // A dialog open in the terminal would take the keys as its answer.
    if (runtime.status === 'waiting' || runtime.asks.size > 0) throw new UserError('answer the open question first')
    // Not at work: the queue goes as it is, now.
    if (runtime.status !== 'busy') return this.pump(id)
    const taken = runtime.queue.splice(0, count)
    const spoken = runtime.spokenQueue.splice(0, count).some(Boolean)
    const text = taken.join('\n\n')
    runtime.spoken = spoken ? text : undefined
    runtime.lastActivity = Date.now()
    this.changed(id)
    const name = this.terminalName(id)
    try {
      await this.terminal.type(name, text)
      // Claude Code has queued it once it has taken the Enter.
      await new Promise((resolve) => setTimeout(resolve, SEND_NOW_AFTER_MS))
      await this.terminal.keys(name, ['C-x', 'C-s'])
    } catch (error) {
      runtime.spoken = undefined
      runtime.queue.unshift(...taken)
      runtime.spokenQueue.unshift(...taken.map(() => spoken))
      this.notice(id, `Could not send the queued messages now: ${(error as Error).message}`, 'error')
      this.changed(id)
    }
  }

  /** Types the next queued message once the session is idle. */
  private async pump(id: string): Promise<void> {
    const runtime = this.runtime(id)
    if (!runtime.connected || runtime.status !== 'idle' || runtime.queue.length === 0 || runtime.held === true) return
    if (runtime.typedAt !== undefined && Date.now() - runtime.typedAt < TYPED_TIMEOUT_MS) return
    // Its first message with words: what it runs on is chosen from it. A slash command goes as it is.
    if (this.record(id).auto && !runtime.queue[0]?.startsWith('/')) {
      void this.choose(id)
      return
    }
    const text = runtime.queue.shift() as string
    const spoken = runtime.spokenQueue.shift() ?? false
    const asked = setting(text)
    if (asked?.value !== undefined) {
      // A model or effort queued behind other messages: its turn has come. The restarted claude's hello goes on.
      this.changed(id)
      await this.apply(id, asked.key, asked.value)
      return
    }
    runtime.typedAt = Date.now()
    runtime.lastActivity = Date.now()
    setTimeout(() => {
      if (!this.closed && runtime.typedAt !== undefined && Date.now() - runtime.typedAt >= TYPED_TIMEOUT_MS) {
        runtime.typedAt = undefined
        this.changed(id)
        void this.pump(id)
      }
    }, TYPED_TIMEOUT_MS + 50)
    runtime.spoken = spoken ? text : undefined
    this.changed(id)
    try {
      await this.terminal.type(this.terminalName(id), text)
    } catch (error) {
      runtime.typedAt = undefined
      runtime.spoken = undefined
      runtime.queue.unshift(text)
      runtime.spokenQueue.unshift(spoken)
      this.notice(id, `Could not type the message into the session: ${(error as Error).message}`, 'error')
      this.changed(id)
    }
  }

  /** Whether `prompt` is the spoken message typed last into the chat: the person said it, in voice mode. */
  wasSpoken(id: string, prompt: string): boolean {
    const spoken = this.runtime(id).spoken
    const plain = (text: string) => text.replace(/\s+/g, ' ').trim()
    return spoken !== undefined && plain(spoken) === plain(unpasted(prompt))
  }

  /** Interrupts the running turn, as Escape at the terminal does. */
  async interrupt(id: string): Promise<void> {
    this.record(id)
    await this.terminal.keys(this.terminalName(id), ['Escape'])
  }

  async keys(id: string, keys: readonly string[]): Promise<void> {
    this.record(id)
    const refused = keys.filter((key) => !KEYS.has(key))
    if (refused.length > 0) throw new UserError(`keys not allowed: ${refused.join(', ')}`)
    if (this.runtime(id).status === 'stopped') throw new UserError('the chat is stopped')
    await this.terminal.keys(this.terminalName(id), keys)
  }

  /** Presses Shift+Tab as at the terminal: the next permission mode (default, accept edits, plan, …). The plugin says which. */
  async cycleMode(id: string): Promise<void> {
    this.record(id)
    const runtime = this.runtime(id)
    if (runtime.status === 'stopped') throw new UserError('the chat is stopped')
    if (!runtime.connected) throw new UserError('the chat is still starting')
    // A dialog open in the terminal would take the key as its own answer: Shift+Tab there allows edits for the session.
    if (runtime.status === 'waiting' || runtime.asks.size > 0) throw new UserError('answer the open question first')
    await this.terminal.keys(this.terminalName(id), ['BTab'])
  }

  async screen(id: string): Promise<string> {
    this.record(id)
    if (this.runtime(id).status === 'stopped') return ''
    return this.terminal.capture(this.terminalName(id)).catch(() => '')
  }

  /** Answers a permission request: allow or deny. Claude's questions are answered with `answers`, or declined. */
  answer(id: string, askId: string, answer: PermissionAnswer): void {
    const runtime = this.runtime(id)
    const ask = runtime.asks.get(askId)
    if (ask === undefined) throw new UserError('that request was already answered')
    const allow = answer.allow === true
    // A question allowed without its answers would leave the terminal's dialog to ask again.
    const answers = allow && ask.questions > 0 ? answersOf(answer.answers, ask.questions) : undefined
    const always = answer.always === true && ask.questions === 0 && ask.tool !== PLAN_TOOL
    const message = !allow && typeof answer.message === 'string' && answer.message.trim() !== '' ? answer.message.trim().slice(0, ANSWER_LIMIT) : undefined
    const given = { allow, always, ...(answers === undefined ? {} : { answers }), ...(message === undefined ? {} : { message }) }
    runtime.asks.delete(askId)
    clearTimeout(ask.timer)
    this.add(id, 'permission.answer', { askId, ...given })
    if (ask.waiter !== undefined) ask.waiter(given)
    else runtime.given.set(askId, { answer: given, timer: setTimeout(() => runtime.given.delete(askId), REJOIN_MS) })
    this.changed(id)
  }

  /** Ends the open requests `which` picks as answered elsewhere: in the terminal, or (with `reason`) by nobody. */
  private closeAsks(id: string, which: (ask: Ask) => boolean, reason?: CloseReason): void {
    for (const ask of [...this.runtime(id).asks.values()]) if (which(ask)) ask.settle(reason)
  }

  // The plugin's side.

  /** The chat a link request is for, if its secret is right. */
  linked(id: string, secret: string | undefined): ChatRecord | undefined {
    const chat = this.store.chat(id)
    return chat !== undefined && secret !== undefined && secret === chat.secret ? chat : undefined
  }

  /** Waits for messages for the plugin; an empty list after a while, and it asks again. */
  poll(id: string, signal: AbortSignal): Promise<Record<string, unknown>[]> {
    const runtime = this.runtime(id)
    if (!runtime.connected && runtime.ended !== true) {
      // A chat that was running before the hub restarted: have the plugin say where it stands.
      runtime.inbox.push({ type: 'sync' })
      if (runtime.status === 'stopped') Object.assign(runtime, { status: 'starting', startedAt: Date.now(), waits: this.stillRunning(id) })
    }
    if (runtime.inbox.length > 0) return Promise.resolve(runtime.inbox.splice(0))
    runtime.poll?.([])
    return new Promise((resolve) => {
      const done = (messages: Record<string, unknown>[]) => {
        clearTimeout(timer)
        if (runtime.poll === done) runtime.poll = undefined
        resolve(messages)
      }
      const timer = setTimeout(() => done([]), POLL_MS)
      signal.addEventListener('abort', () => done([]))
      runtime.poll = done
    })
  }

  private tell(id: string, message: Record<string, unknown>): void {
    const runtime = this.runtime(id)
    runtime.inbox.push(message)
    if (runtime.poll !== undefined) runtime.poll(runtime.inbox.splice(0))
  }

  /**
   * Holds a permission request until the person answers it here, the terminal does (the plugin's request closes) or
   * nobody can any more (Claude stopped, the turn ended). It has no deadline of its own: a request of the plugin's may
   * last ten minutes, so each is held `permissionHoldSeconds` and then hears `{wait}`, and the plugin asks again
   * (`wait`) while the card stays open.
   */
  ask(id: string, request: { tool: unknown; input: unknown; canAlways: unknown; toolUseId?: unknown }, signal: AbortSignal): Promise<PermissionReply> {
    const runtime = this.runtime(id)
    const askId = randomBytes(6).toString('base64url')
    const tool = str(request.tool)
    const toolUseId = str(request.toolUseId) || undefined
    const questions = questionCount(tool, request.input)
    this.add(id, 'permission.ask', {
      askId,
      tool,
      input: request.input,
      canAlways: request.canAlways === true && questions === 0 && tool !== PLAN_TOOL,
      ...(toolUseId === undefined ? {} : { toolUseId }),
    })
    const ask: Ask = {
      id: askId,
      tool,
      questions,
      toolUseId,
      settle: (reason) => {
        if (!runtime.asks.has(askId)) return
        runtime.asks.delete(askId)
        clearTimeout(ask.timer)
        this.add(id, 'permission.closed', { askId, ...(reason === undefined ? {} : { reason }) })
        ask.waiter?.({})
        this.changed(id)
      },
    }
    runtime.asks.set(askId, ask)
    this.changed(id)
    return this.hold(ask, signal)
  }

  /**
   * The plugin asking again for a request it heard `{wait}` for: the answer given meanwhile, `{wait}` once more, or
   * `{}` when it has closed.
   */
  wait(id: string, askId: string, signal: AbortSignal): Promise<PermissionReply> {
    const runtime = this.runtime(id)
    const given = runtime.given.get(askId)
    if (given !== undefined) {
      clearTimeout(given.timer)
      runtime.given.delete(askId)
      return Promise.resolve(given.answer)
    }
    const ask = runtime.asks.get(askId)
    if (ask === undefined || ask.waiter !== undefined) return Promise.resolve({})
    return this.hold(ask, signal)
  }

  /** Waits on an open request with one of the plugin's requests, which closes it if it ends first. */
  private hold(ask: Ask, signal: AbortSignal): Promise<PermissionReply> {
    clearTimeout(ask.timer)
    return new Promise((resolve) => {
      ask.waiter = (reply) => {
        clearTimeout(ask.timer)
        ask.waiter = undefined
        resolve(reply)
      }
      ask.timer = setTimeout(() => {
        ask.waiter = undefined
        // Nobody waits on it until the plugin asks again: a plugin that doesn't is gone.
        ask.timer = setTimeout(() => ask.settle(), REJOIN_MS)
        resolve({ wait: ask.id })
      }, this.config.permissionHoldSeconds * 1000)
      signal.addEventListener('abort', () => ask.settle())
    })
  }

  /** Keeps an image a tool result held, which the result's `images` then names; refuses what is no PNG, JPEG, GIF or WebP. */
  keepImage(bytes: Buffer): { id: string; type: string; width: number; height: number } {
    const image = imageOf(bytes)
    if (image === undefined) throw new UserError('not a PNG, JPEG, GIF or WebP image')
    this.store.addImage(image)
    return { id: image.id, type: image.type, width: image.width, height: image.height }
  }

  /** The plugin's events, in order. */
  receive(id: string, events: readonly Record<string, unknown>[]): void {
    for (const event of events) this.receiveOne(id, event)
  }

  private receiveOne(id: string, event: Record<string, unknown>): void {
    const runtime = this.runtime(id)
    // A stopped chat's claude is gone: what it posted on its way out must not make it look alive. One that lives on
    // after a hub restart polls first, which marks it starting.
    if (runtime.status === 'stopped') return
    runtime.lastActivity = Date.now()
    const type = str(event.type)
    switch (type) {
      case 'hello': {
        Object.assign(runtime, { connected: true, hint: undefined, goesBack: event.goesBack === true })
        const state = event.state as { status?: ChatStatus; waitingFor?: string } | undefined
        runtime.status = state?.status ?? 'idle'
        runtime.waitingFor = state?.waitingFor
        this.inSession(id, str(event.sessionId))
        this.mode(id, event.mode)
        this.reported(id, event)
        this.tell(id, { type: 'commands' })
        this.tell(id, { type: 'usage' })
        this.changed(id)
        void this.takeBack(id).then(() => this.pump(id))
        return
      }
      case 'state': {
        runtime.connected = true
        runtime.status = (str(event.status) as ChatStatus) || 'idle'
        runtime.waitingFor = str(event.waitingFor) || undefined
        if (runtime.status !== 'idle') runtime.typedAt = undefined
        this.changed(id)
        if (runtime.status === 'idle') void this.pump(id)
        return
      }
      case 'prompt': {
        const text = unpasted(str(event.text))
        if ((event.origin as { kind?: unknown } | null | undefined)?.kind === 'task-notification') {
          // Claude Code telling Claude that a background task ended, in a message of the person's: kept, but it is
          // neither what the hub typed nor what the person said, so it names nothing and is not the chat's last word.
          this.add(id, 'prompt', { text, origin: event.origin })
          return
        }
        runtime.typedAt = undefined
        this.add(id, 'prompt', { text, origin: event.origin ?? null, ...(this.wasSpoken(id, text) ? { spoken: true } : {}) })
        if (!text.startsWith('/')) this.store.updateChat(id, { lastText: clip(text), updatedAt: Date.now() })
        // Typed at the terminal: what the web app sends was named by then.
        this.name(id, this.record(id), text)
        this.changed(id)
        return
      }
      case 'delta':
        this.emit('hub', { kind: 'delta', chatId: id, turnId: str(event.turnId), step: num(event.step), index: num(event.index), text: str(event.text) })
        return
      case 'turn.start':
        // The session has a conversation now, which the next start resumes. Until its first turn there is none to
        // resume: such a chat starts a new session (`start`).
        // What it runs on is settled with it.
        if (event.agentId === undefined && !this.record(id).launched) this.store.updateChat(id, { launched: true, auto: false })
        if (event.agentId === undefined) runtime.waits = undefined
        this.add(id, type, this.data(event))
        return
      case 'text':
      case 'thinking':
      case 'tool':
      case 'command':
        this.add(id, type, this.data(event))
        return
      case 'tool.result':
        // The call ran, so its request was answered: in the terminal, where the plugin's request may still wait.
        this.closeAsks(id, (ask) => ask.toolUseId !== undefined && ask.toolUseId === str(event.id))
        this.add(id, type, this.data(event))
        return
      case 'turn.end': {
        // No request outlives the turn that made it (one interrupted while a dialog was open, say).
        if (event.agentId === undefined) this.closeAsks(id, () => true, 'ended')
        if (event.agentId === undefined) runtime.spoken = undefined
        if (event.agentId === undefined) {
          const on = Array.isArray(event.waits) ? event.waits.filter((line): line is string => typeof line === 'string') : []
          runtime.waits = on.length > 0 ? { on, since: Date.now() } : undefined
        }
        const worktree = this.record(id).worktree
        if (worktree !== null && event.agentId === undefined) void this.branchMoved(id, currentBranch(worktree))
        this.add(id, type, this.data(event))
        const usage = event.usage as Record<string, unknown> | null | undefined
        if (usage) {
          this.store.addTurn({
            chatId: id,
            turnId: str(event.turnId),
            at: Date.now(),
            model: str(usage.model),
            inputTokens: num(usage.input_tokens),
            outputTokens: num(usage.output_tokens),
            cacheReadTokens: num(usage.cache_read_input_tokens),
            cacheCreationTokens: num(usage.cache_creation_input_tokens),
            durationMs: num(event.durationMs),
            agent: event.agentId !== undefined,
          })
        }
        const answer = str(event.answer)
        if (answer && event.agentId === undefined) this.store.updateChat(id, { lastText: clip(answer), updatedAt: Date.now() })
        this.changed(id)
        return
      }
      case 'usage': {
        runtime.usage = event.usage as Usage
        const rateLimits = runtime.usage?.rateLimits
        if (rateLimits !== undefined && rateLimits.length > 0) {
          const at = Date.now()
          this.store.set('limits', JSON.stringify({ rateLimits, at }))
          this.emit('hub', { kind: 'limits', rateLimits, at })
        }
        this.changed(id)
        return
      }
      case 'commands':
        runtime.commands = Array.isArray(event.list) ? (event.list as Command[]) : []
        this.emit('commands', id, runtime.commands)
        return
      case 'skills':
        this.emit('lines', id, { ask: str(event.ask), text: typeof event.text === 'string' ? event.text : null })
        return
      case 'mode':
        this.mode(id, event.mode)
        this.changed(id)
        return
      case 'model':
        runtime.effort = undefined // a model that takes no effort is sent none
        this.reported(id, event)
        this.changed(id)
        return
      case 'session.end':
        if (event.reason === 'clear') this.add(id, 'cleared', { sessionId: str(event.sessionId) })
        // Moved to another session in the same claude (part of it moved out, /resume, /branch): its hello says which.
        else if (event.reason !== 'resume') runtime.connected = false // claude is exiting: the terminal closing marks it stopped
        return
      case 'compacted':
        // Claude goes on from a summary: what came before can be read here, but not branched off any more.
        this.add(id, type, {})
        return
      case 'answered': {
        const request = this.requests.get(str(event.ask))
        if (request?.chatId === id) request.heard(this.data(event))
        return
      }
      case 'session': {
        const sessionId = str(event.sessionId)
        if (sessionId) this.store.updateChat(id, { sessionId })
        return
      }
      case 'title':
        if (typeof event.for !== 'string') runtime.naming = undefined
        // A side chat moved out is named by its main chat's plugin: its own claude is not running yet.
        this.named(typeof event.for === 'string' && this.store.chat(event.for)?.parent === id ? event.for : id, str(event.provisional), shortTitle(event.title))
        return
      case 'error':
        this.notice(id, `Plugin: ${str(event.message)}`, 'error')
        return
      default:
        return
    }
  }

  /** Keeps the permission mode claude reports as the chat's own, so that a resume (after an idle stop) starts in it. */
  private mode(id: string, value: unknown): void {
    const mode = str(value)
    if (mode && mode !== this.record(id).permissionMode) this.store.updateChat(id, { permissionMode: mode })
  }

  /** The model and effort claude says it runs on (at hello, and when the main loop's change). */
  private reported(id: string, event: Record<string, unknown>): void {
    const runtime = this.runtime(id)
    if (str(event.model)) runtime.model = str(event.model)
    if (typeof event.effort === 'string' || typeof event.effort === 'number') runtime.effort = String(event.effort)
  }

  private data(event: Record<string, unknown>): Record<string, unknown> {
    const { type: _type, ...data } = event
    return data
  }

  /** The account's latest limits, as the last chat to report them saw them. */
  limits(): { rateLimits: NonNullable<Usage['rateLimits']>; at: number } | null {
    const kept = this.store.get('limits')
    return kept === undefined ? null : (JSON.parse(kept) as { rateLimits: NonNullable<Usage['rateLimits']>; at: number })
  }

  /** Matches the chats with the terminal: one whose terminal ended stopped; one still starting may wait in it. */
  async reconcile(): Promise<void> {
    const running = new Set(await this.terminal.list())
    for (const chat of this.store.chats({ sides: true })) {
      const runtime = this.runtime(chat.id)
      const name = this.terminalName(chat.id)
      if (runtime.status !== 'stopped' && !running.has(name)) {
        this.stopped(chat.id, 'Claude exited.')
      } else if (runtime.status === 'stopped' && running.has(name)) {
        Object.assign(runtime, { status: 'starting', startedAt: Date.now(), waits: runtime.ended === true ? undefined : this.stillRunning(chat.id), ended: false })
        this.changed(chat.id)
      } else if (runtime.status === 'starting' && !runtime.connected) {
        // A chat's own worktree is read from the start, so that its trust question is answered before the app shows it.
        const waited = Date.now() - runtime.startedAt > 4000
        if (!waited && chat.worktree === null) continue
        const screen = await this.terminal.capture(name).catch(() => '')
        if (chat.worktree !== null && (await this.trustWorktree(chat.id, name, screen))) continue
        if (!waited) continue
        const lines = screen.split('\n').map((line) => line.trim()).filter(Boolean)
        const hint = lines.slice(-12).join('\n')
        if (hint !== runtime.hint) {
          runtime.hint = hint
          this.changed(chat.id)
        }
      }
    }
  }

  /**
   * Answers Yes to Claude Code's folder trust question in a chat's own worktree. The hub made that worktree from the
   * project's own repository, which the person chose to work in, yet Claude Code asks for each new one. As the app's
   * Trust button does: move to Yes, read the screen again, and press Enter only with the cursor there. It tries once in
   * a launch; what it does not expect is left to the person, on the app's card. Says whether it answered.
   */
  private async trustWorktree(id: string, name: string, screen: string): Promise<boolean> {
    const runtime = this.runtime(id)
    let asked = trustQuestion(screen)
    if (asked === null || runtime.trustTried) return false
    runtime.trustTried = true
    if (asked.choice === 'no') {
      await this.terminal.keys(name, ['Down'])
      await new Promise((resolve) => setTimeout(resolve, 300))
      asked = trustQuestion(await this.terminal.capture(name).catch(() => ''))
    }
    if (asked?.choice !== 'yes') return false
    await this.terminal.keys(name, ['Enter'])
    // claude starts from here: what its terminal shows next is a start, not a wait.
    Object.assign(runtime, { startedAt: Date.now(), hint: undefined })
    this.notice(id, "Claude Code asked whether to trust this worktree: answered Yes, as it is the project's own.")
    this.changed(id)
    return true
  }

  /**
   * What a chat's claude left running when its last turn ended, which wakes it again: its background work (a shell,
   * an agent, a monitor) and its timers, a few words each, and since when. Undefined when nothing was, or it stopped.
   */
  waiting(id: string): { on: string[]; since: number } | undefined {
    return this.runtimes.get(id)?.waits
  }

  /** What a claude that outlived the hub before this one still waits on: its last turn said, and it was not started again since. */
  private stillRunning(id: string): { on: string[]; since: number } | undefined {
    const turn = this.store.lastTurn(id)
    if (turn === undefined || turn.waits.length === 0) return undefined
    const again = this.store.eventsOf(id, ['notice'], turn.seq).some((event) => event.data.text === 'Resumed.')
    return again ? undefined : { on: turn.waits, since: turn.at }
  }

  /**
   * Whether the idle stop leaves a chat running while it waits on what its last turn left running, which a stop would
   * end: a chain's step, which nobody attends (`main.ts`). Others stop as any.
   */
  keepWaiting: (id: string) => boolean = () => false

  /** When a workflow's running side chats were last used: now while Claude works in one, or it waits for the person. */
  private usedBeside(id: string, now: number): number {
    const beside = this.store.sides(id).flatMap((side) => this.runtimes.get(side.id) ?? [])
    return Math.max(0, ...beside.map((runtime) => (runtime.status === 'stopped' ? 0 : runtime.status === 'idle' ? runtime.lastActivity : now)))
  }

  /** Stops chats nobody has used for a while; the next message resumes them. */
  async stopIdle(now = Date.now()): Promise<void> {
    const minutes = this.config.idleStopMinutes
    if (minutes <= 0) return
    for (const [id, runtime] of this.runtimes) {
      const idle = runtime.status === 'idle' && runtime.queue.length === 0 && runtime.asks.size === 0
      if (idle && runtime.waits !== undefined && this.keepWaiting(id)) continue
      // A workflow in use in a side chat is in use: its app runs as long as its main chat does.
      if (idle && now - Math.max(runtime.lastActivity, this.usedBeside(id, now)) > minutes * 60_000) {
        await this.stop(id, `Stopped after ${minutes} minutes without use. Your next message resumes it.`)
      }
    }
  }
}
