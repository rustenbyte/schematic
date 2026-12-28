import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { access, readFile } from 'node:fs/promises'
import { connect, createServer, type AddressInfo } from 'node:net'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { type Chats, type ChatView, UserError } from './chats.ts'
import { scanEnvironment } from './maps.ts'
import { type AppSelection, type ClaudeMark, type Mark, type Markups, type Sent, markLine, readClaudeMarks, readMarks, readSelection, tellMark, tellSelection } from './markup.ts'
import type { Surface } from './surfaces.ts'
import type { Member, Together, TogetherView } from './together.ts'

export { type AppComponent, type AppSelection, elementName, readSelection } from './markup.ts'

/** Where a project says how its app is run: the file Claude Code's desktop app reads for its previews too. */
export const LAUNCH_FILE = '.claude/launch.json'

/** What Claude is told when a project has no launch file: enough to write one. */
export const NO_LAUNCH =
  `This project has no ${LAUNCH_FILE}, which says how to run its app. Write one in the chat's worktree (and commit it), ` +
  'in the format Claude Code\'s desktop app uses: {"version": "0.0.1", "configurations": [{"name": "web", ' +
  '"runtimeExecutable": "npm", "runtimeArgs": ["run", "start", "--", "--port", "4200"], "cwd": "frontend", "port": 4200}]}. ' +
  'Each configuration is a server the app needs, the one to show first. Each gets a free port of its own, as PORT and in ' +
  'a --port or -p argument, and the ports of the others as PORT_<NAME> (PORT_API for one named api): a dev proxy should ' +
  'read those rather than a fixed port. The person starts a new launch file themselves the first time, on the App surface, ' +
  'where they read its commands.'

/**
 * What Claude is told when the workflow's worktree has no launch file but the project's own folder has one: the
 * workflow builds on a branch the file is not on (yet).
 */
export const LAUNCH_ELSEWHERE =
  `This workflow's worktree has no ${LAUNCH_FILE}, though the project's own folder has one: the branch the workflow ` +
  'builds on does not have it. If the work belongs on the branch the project folder is on, move the workflow there ' +
  `(workflow_base). Otherwise write one in the worktree and commit it, like the project folder's ${LAUNCH_FILE}.`

/** What the project's own app says when what it runs has no launch file. */
export const NO_LAUNCH_TOGETHER =
  `There is no ${LAUNCH_FILE} here, which says how to run the app: neither on the branch the app is on, nor in the workflows in it. ` +
  'Put a workflow in that has one, or have one written in a workflow of its own.'

/** The lines of a server's output that are kept. */
const OUTPUT_LINES = 300
/** How many of them the app is sent. */
const OUTPUT_SENT = 200
/** How often a server's output reaches the app while it writes. */
const OUTPUT_EVERY_MS = 400
/** How long a server may take to answer on its port. */
const READY_MS = 120_000
const READY_POLL_MS = 300
/** The problems kept for each app: console errors and failed requests. */
const PROBLEMS = 50
/** How many launch files' commands a project remembers the person started: its branches may differ in theirs. */
const KNOWN_LAUNCHES = 8

/** A server of a project's app, as its launch file describes it. */
export type LaunchServer = {
  name: string
  command: string
  args: string[]
  /** Its folder, inside the chat's working folder: '' for the folder itself. */
  cwd: string
  /** The port it asks for; it gets a free one instead, unless `autoPort` is false. */
  port: number | null
  autoPort: boolean
  env: Record<string, string>
}

export type ServerState = 'installing' | 'starting' | 'running' | 'exited'
export type ServerView = { name: string; cwd: string; port: number; state: ServerState; code: number | null; output: string[] }
/** Something that went wrong in the app: a console error in the page, or a request its server failed. */
export type Problem = { at: number; kind: 'console' | 'request'; text: string }
/** A chat's app while it runs: its servers, the one shown, and the proxy port it is shown on. */
export type AppRunView = { servers: ServerView[]; shown: string; slot: number | null; problems: Problem[]; startedAt: number }
/**
 * A chat's app as the web app sees it: what its launch file names, and its run, if it has one. `print` tells the
 * launch file's commands as they are now; `unconfirmed` lists them, each as a line, while the person has not started
 * them in this project before: until they do, only they can. The project's own app (`chatId` null) says whose changes
 * it runs, `together`.
 */
export type AppView = {
  chatId: string | null
  workdir: string
  servers: string[]
  error: string | null
  print: string | null
  unconfirmed: string[] | null
  run: AppRunView | null
  together?: TogetherView
}
export type AppEvent = { kind: 'app'; projectPath: string; chatId: string | null; app: AppView }

type Server = {
  spec: LaunchServer
  port: number
  state: ServerState
  code: number | null
  output: string[]
  child?: ChildProcess
}

type Run = {
  /** Whose it is, among the runs: the chat's id, or the project's own (`projectAppId`). */
  id: string
  chatId: string | null
  projectPath: string
  workdir: string
  servers: Server[]
  shown: string
  slot: number | null
  problems: Problem[]
  startedAt: number
  stopped: boolean
  timer?: ReturnType<typeof setTimeout>
  /** The project's own: since when nobody has it in sight and its workflows are all stopped. */
  unused?: number
}

/** Whose an app is: a chat's, run in the folder it works in, or the project's own (`chatId` null), run in its worktree. */
type Owner = { id: string; chatId: string | null; projectPath: string; workdir: string }

/** What the project's own app goes by among the runs: no chat has such an id. */
function projectAppId(projectPath: string): string {
  return `project:${projectPath}`
}

/** What is installed from a lockfile, where it goes and how. */
const INSTALLS = [
  { lock: 'package-lock.json', into: 'node_modules', command: 'npm', args: ['ci'] },
  { lock: 'uv.lock', into: '.venv', command: 'uv', args: ['sync', '--locked'] },
] as const

/** The project's own app stops this long after it was last in sight with a workflow of it at work. */
const UNUSED_MS = 10 * 60_000

/** Where the commands the person started are remembered, by project: the hub's store. */
export type Kept = { get(key: string): string | undefined; set(key: string, value: string): void }

/** What a chat's launch file last read as: its print, and its commands while the person has not started them. */
type Launch = Pick<AppView, 'print' | 'unconfirmed'>

/**
 * What runs each of an app's commands: it starts the command in a process group of its own, and ends the whole group
 * when its standard input closes. However the hub stops, its apps stop with it.
 */
const WATCHDOG = `
const { spawn } = require('node:child_process')
const [command, ...args] = JSON.parse(process.argv[1])
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true })
const group = (signal) => { try { process.kill(-child.pid, signal) } catch {} }
let ending = false
const end = () => {
  if (ending) return
  ending = true
  group('SIGTERM')
  setTimeout(() => { group('SIGKILL'); process.exit(1) }, 3000).unref()
}
child.on('error', (error) => { console.error(command + ': ' + error.message); process.exit(127) })
child.on('exit', (code) => { group('SIGKILL'); process.exit(code ?? 1) })
process.stdin.on('end', end)
process.stdin.on('error', end)
process.stdin.resume()
process.on('SIGTERM', end)
process.on('SIGINT', end)
`

/** JSON with comments, as launch files are written: drops `//` and `/* *\/` comments and trailing commas. */
export function stripJsonComments(text: string): string {
  let out = ''
  let index = 0
  while (index < text.length) {
    const char = text[index] as string
    if (char === '"') {
      let end = index + 1
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      out += text.slice(index, end + 1)
      index = end + 1
    } else if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end === -1 ? text.length : end + 2
    } else {
      out += char
      index++
    }
  }
  return out.replaceAll(/,(\s*[}\]])/g, '$1')
}

function strings(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new UserError(`${what} must be a list of text`)
  return value as string[]
}

/** A launch file's configurations that run something, checked: each a server of the app. */
export function parseLaunch(text: string): LaunchServer[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonComments(text))
  } catch (error) {
    throw new UserError(`${LAUNCH_FILE} is not valid JSON: ${(error as Error).message}`)
  }
  const configurations = (parsed as { configurations?: unknown } | null)?.configurations
  if (!Array.isArray(configurations)) throw new UserError(`${LAUNCH_FILE} has no list of configurations`)
  const servers: LaunchServer[] = []
  for (const item of configurations) {
    const given = (item ?? {}) as Record<string, unknown>
    const name = typeof given.name === 'string' ? given.name.trim() : ''
    if (name === '') throw new UserError(`each configuration in ${LAUNCH_FILE} needs a name`)
    if (servers.some((server) => server.name === name)) throw new UserError(`${LAUNCH_FILE} names ${name} twice`)
    let command: string
    let args: string[]
    if (typeof given.runtimeExecutable === 'string' && given.runtimeExecutable !== '') {
      command = given.runtimeExecutable
      args = strings(given.runtimeArgs, `runtimeArgs of ${name}`)
    } else if (typeof given.program === 'string' && given.program !== '') {
      command = process.execPath
      args = [given.program, ...strings(given.args, `args of ${name}`)]
    } else {
      continue // a server already running elsewhere (only a url): nothing to start
    }
    const port = given.port
    if (port !== undefined && (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535)) {
      throw new UserError(`the port of ${name} must be a number from 1 to 65535`)
    }
    const env: Record<string, string> = {}
    if (given.env !== undefined) {
      if (typeof given.env !== 'object' || given.env === null || Array.isArray(given.env)) throw new UserError(`env of ${name} must be an object`)
      for (const [key, value] of Object.entries(given.env)) {
        if (typeof value !== 'string') throw new UserError(`env ${key} of ${name} must be text`)
        env[key] = value
      }
    }
    servers.push({ name, command, args, cwd: folderOf(given.cwd, name), port: (port as number | undefined) ?? null, autoPort: given.autoPort !== false, env })
  }
  if (servers.length === 0) throw new UserError(`${LAUNCH_FILE} has no configuration that runs a server`)
  return servers
}

/**
 * What a server runs, by name: a `program` is run by the hub's own node, whose path holds its version where Homebrew
 * installed it. It is `node` to the person and in the print, so an upgrade of node makes no command a new one.
 */
function runs(server: LaunchServer): string {
  return server.command === process.execPath ? 'node' : server.command
}

/**
 * A launch file's commands as one print: what each server runs, where, and with which variables. A name or a port
 * runs nothing, so a change of those leaves the print as it was.
 */
export function launchPrint(servers: readonly LaunchServer[]): string {
  const commands = servers.map((server) => [runs(server), server.args, server.cwd, Object.entries(server.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))])
  return createHash('sha256').update(JSON.stringify(commands)).digest('base64url')
}

/** A word of a command as the person reads it: quoted where a shell would need it, nothing in it unseen. */
function word(text: string): string {
  if (/^[\w@%+=:,./-]+$/.test(text)) return text
  // A line break, an escape or a mark that turns the reading direction would show a command other than the one run.
  return JSON.stringify(text).replaceAll(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`)
}

/** What stands for the port in a command shown before it runs: the hub finds one as it starts. */
const FREE_PORT = '<a free port>'

/** Whether a server keeps the port its launch file names: never in a project's own app (`own`), beside its workflows'. */
function keepsPort(server: LaunchServer, own: boolean): boolean {
  return !server.autoPort && !own
}

/**
 * A server's command as one line, whole: what the person reads before they start it. The port it names is not the one
 * it runs on, unless it keeps it: a free one is said there instead.
 */
export function commandLine(server: LaunchServer, own = false): string {
  const env = Object.entries(server.env).map(([key, value]) => `${word(key)}=${word(value)}`)
  const run = keepsPort(server, own) ? server.args : withPort(server.args, FREE_PORT)
  const args = server.args.map((arg, index) => (run[index] === arg ? word(arg) : run[index]))
  return `${[...env, word(runs(server)), ...args].join(' ')}${server.cwd === '' ? '' : `  (in ${server.cwd})`}`
}

/** A configuration's folder, inside the working folder. */
function folderOf(value: unknown, name: string): string {
  if (value === undefined) return ''
  if (typeof value !== 'string') throw new UserError(`cwd of ${name} must be text`)
  const given = value.replace(/^\$\{workspaceFolder\}\/?/, '')
  if (given === '' || given === '.') return ''
  const folder = normalize(given).replace(process.platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
  if (isAbsolute(folder) || folder === '..' || folder.startsWith(`..${sep}`)) throw new UserError(`cwd of ${name} must be a folder of the project`)
  return folder
}

/**
 * What an app's commands run with: the hub's environment, as a scan's, without schematic's own variables (`CI_*`)
 * or Claude Code's, which a hub started from a chat has: the app is not in a chat.
 */
export function appEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = scanEnvironment(env)
  for (const key of Object.keys(clean)) if (/^(CI_|CLAUDE_CODE_|CLAUDECODE$)/.test(key)) delete clean[key]
  return clean
}

/** The arguments with the port they name (`--port 4200`, `--port=4200`, `-p 4200`) made `port`. */
export function withPort(args: readonly string[], port: number | string): string[] {
  const out = [...args]
  for (let index = 0; index < out.length; index++) {
    const arg = out[index] as string
    if ((arg === '--port' || arg === '-p') && /^\d+$/.test(out[index + 1] ?? '')) {
      out[index + 1] = String(port)
      index++
    } else if (/^--port=\d+$/.test(arg)) {
      out[index] = `--port=${port}`
    }
  }
  return out
}

/** The variable a server's port is passed to the others in: `PORT_API` for `api`. */
export function portVariable(name: string): string {
  return `PORT_${name.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}`
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

/** A lockfile as it is now, for whether what is installed is still what it says; null where there is none. */
async function lockPrint(file: string): Promise<string | null> {
  return readFile(file).then(
    (bytes) => createHash('sha256').update(bytes).digest('base64url'),
    () => null,
  )
}

/**
 * What a folder needs installed before it runs: its lockfile's install, where nothing is installed yet. With `was`
 * (each lockfile as it was when installed last) also where the lockfile changed since.
 */
export async function installSteps(folder: string, was?: Readonly<Record<string, string>>): Promise<{ lock: string; command: string; args: string[] }[]> {
  const steps: { lock: string; command: string; args: string[] }[] = []
  for (const { lock, into, command, args } of INSTALLS) {
    const print = await lockPrint(join(folder, lock))
    if (print === null || ((await exists(join(folder, into))) && (was === undefined || was[lock] === print))) continue
    steps.push({ lock, command, args: [...args] })
  }
  return steps
}

/** A port nothing listens on now, from the system. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

/** Whether something answers on the port, over IPv4 or IPv6 (a dev server on `localhost` may take either). */
export function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: 'localhost', port, autoSelectFamily: true })
    socket.setTimeout(1000)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

/**
 * Each chat's app: the servers its launch file names, run in the chat's own worktree on ports of their own, and shown
 * through a proxy port of the hub's (a slot, app-proxy.ts), so the app never shares the hub's origin. An app starts
 * when the person opens it or Claude shows something on it, and stops when its chat stops.
 *
 * A launch file is in the worktree, where Claude writes, and its commands run on this Mac as the person. So commands
 * start by themselves (the page opening, Claude's show, which never asks) only once the person has started those very
 * commands in the project: new or changed ones wait for them, shown as they are.
 *
 * A project has an app of its own too (`chatId` null), which runs the changes of several of its workflows together, in a
 * worktree nobody works in (together.ts). So what its lockfiles ask for is installed again here as they change, and it
 * stops once it is out of sight with its workflows all stopped.
 */
export class Apps extends EventEmitter<{ app: [AppEvent] }> {
  private readonly runs = new Map<string, Run>()
  private readonly chatOf: (chatId: string) => ChatView
  private readonly kept: Kept
  /** Each chat's launch file as last read, for what is told between two reads. */
  private readonly launches = new Map<string, Launch>()
  /** The servers each launch file named as last read. */
  private readonly servers = new Map<string, string[]>()
  /** The proxy ports listening: an app is shown on one of them. */
  private slots: number[] = []
  /** Each chat's status as last heard, to see it stop. */
  private readonly statuses = new Map<string, string>()
  /** The person's markup each chat's app was sent lately, and its pictures; null where the hub keeps none. */
  readonly markups: Markups | null
  /** The workflows' changes the projects' own apps run; null where the hub has none. */
  readonly together: Together | null
  private timer?: ReturnType<typeof setInterval>

  constructor(chatOf: (chatId: string) => ChatView, kept: Kept, markups: Markups | null = null, together: Together | null = null) {
    super()
    this.chatOf = chatOf
    this.kept = kept
    this.markups = markups
    this.together = together
    together?.on('moved', ({ projectPath, files }) => this.moved(projectPath, files))
    // Which workflows are in it changed: the pages that have it open are told, whether it runs or not.
    together?.on('view', ({ projectPath }) => this.emit('app', this.projectEvent(projectPath)))
  }

  useSlots(slots: readonly number[]): void {
    this.slots = [...slots]
  }

  /**
   * Stops a chat's app when the chat stops: archived, idle, or by hand. The project's own stops once nobody has it in
   * sight (`seen`) and its workflows are all stopped, for ten minutes.
   */
  follow(chats: Chats, seen: (projectPath: string) => boolean = () => false): void {
    this.timer = setInterval(() => this.stopUnused(seen), 60_000)
    this.timer.unref()
    chats.on('hub', (event) => {
      if (event.kind === 'gone') {
        this.statuses.delete(event.chatId)
        this.launches.delete(event.chatId)
        this.servers.delete(event.chatId)
        void this.markups?.forget(event.chatId).catch(() => undefined)
      }
      if (event.kind !== 'chat') return
      const before = this.statuses.get(event.chat.id)
      this.statuses.set(event.chat.id, event.chat.status)
      if (event.chat.status === 'stopped' && before !== undefined && before !== 'stopped') this.stop(event.chat.id)
    })
  }

  /** Stops the projects' own apps nobody uses: called every minute, `now` for the tests. */
  stopUnused(seen: (projectPath: string) => boolean, now = Date.now()): void {
    for (const run of [...this.runs.values()]) {
      if (run.chatId !== null) continue
      const used = seen(run.projectPath) || (this.together?.chosen(run.projectPath) ?? []).some((id) => this.atWork(id))
      if (used) run.unused = undefined
      else if (run.unused === undefined) run.unused = now
      else if (now - run.unused >= UNUSED_MS) this.stop(null, run.projectPath)
    }
  }

  private atWork(chatId: string): boolean {
    try {
      const chat = this.chatOf(chatId)
      return !chat.archived && (chat.status !== 'stopped' || chat.sides?.some((side) => side.status !== 'stopped') === true)
    } catch {
      return false // a workflow that is gone
    }
  }

  private owner(projectPath: string, chatId: string | null): Owner {
    if (chatId === null) {
      if (this.together === null) throw new UserError('this hub runs no app of a project')
      return { id: projectAppId(projectPath), chatId, projectPath, workdir: this.together.folder(projectPath) }
    }
    const chat = this.chatOf(chatId)
    if (chat.projectPath !== projectPath) throw new UserError(`chat ${chatId} is not in this project`)
    return { id: chatId, chatId, projectPath, workdir: chat.workdir }
  }

  /** The other workflows whose changes are in the project's own app beside a chat's, by their titles and branches. */
  others(projectPath: string, chatId: string | null): string[] {
    return (this.together?.members(projectPath) ?? []).filter((id) => id !== chatId).map((id) => this.named(id))
  }

  /** The project's own app as a chat's Claude hears of it, with the workflow whose chat is open beside it. */
  shared(projectPath: string, asking: string | null, beside: string | null): Shared {
    const view = this.together?.view(projectPath) ?? null
    const name = (id: string) => `${this.named(id)}${id === asking ? ', yours' : ''}`
    return {
      base: view?.base ?? null,
      members: (this.together?.members(projectPath) ?? []).map(name),
      own: view?.members.find((member) => member.chatId === asking) ?? null,
      beside: beside !== null && view?.members.some((member) => member.chatId === beside) === true ? name(beside) : null,
    }
  }

  /** A workflow as Claude hears of it: `"Cart" (chat/cart)`. */
  private named(chatId: string): string {
    const { title, branch } = this.chatOf(chatId)
    return `"${title}"${branch === null ? '' : ` (${branch})`}`
  }

  /** The prints of the commands the person started in a project, the last first. */
  private known(projectPath: string): string[] {
    try {
      const prints = JSON.parse(this.kept.get(`launch:${projectPath}`) ?? '[]') as unknown
      return Array.isArray(prints) ? prints.filter((print): print is string => typeof print === 'string') : []
    } catch {
      return []
    }
  }

  /** A chat's launch file as it is now: read, and remembered for what is told until it is read again. */
  private async launchOf(chat: Owner): Promise<{ specs: LaunchServer[]; print: string; known: boolean }> {
    try {
      const specs = await readLaunch(chat)
      const print = launchPrint(specs)
      const known = this.known(chat.projectPath).includes(print)
      this.launches.set(chat.id, { print, unconfirmed: known ? null : specs.map((spec) => commandLine(spec, chat.chatId === null)) })
      this.servers.set(chat.id, specs.map((server) => server.name))
      return { specs, print, known }
    } catch (error) {
      this.launches.set(chat.id, { print: null, unconfirmed: null })
      this.servers.delete(chat.id)
      throw error
    }
  }

  /** The project's own app as it is opened: with its workflows' changes as they are now, and its branch fetched behind. */
  async open(projectPath: string): Promise<AppView> {
    const { workdir } = this.owner(projectPath, null)
    try {
      await this.together?.look(projectPath, true)
    } catch (error) {
      if (!(error instanceof UserError)) throw error
      // A project it cannot be made for (no git repository of its own): the page says why.
      return { chatId: null, workdir, servers: [], error: error.message, print: null, unconfirmed: null, run: null }
    }
    return this.view(projectPath, null)
  }

  /** A chat's app, or the project's own: what its launch file names, and how its run is doing. */
  async view(projectPath: string, chatId: string | null): Promise<AppView> {
    const chat = this.owner(projectPath, chatId)
    if (chatId === null && this.together?.view(projectPath) === null) await this.together.look(projectPath)
    let servers: string[] = []
    let error: string | null = null
    try {
      servers = (await this.launchOf(chat)).specs.map((server) => server.name)
    } catch (failure) {
      if (!(failure instanceof UserError)) throw failure
      error = failure.message
    }
    const run = this.runs.get(chat.id)
    return { chatId, workdir: chat.workdir, servers, error, ...this.launch(chat.id), run: run === undefined ? null : runView(run), ...this.whose(projectPath, chatId) }
  }

  /** Whose changes the project's own app runs, in its view; nothing in a chat's. */
  private whose(projectPath: string, chatId: string | null): Pick<AppView, 'together'> {
    const together = chatId === null ? (this.together?.view(projectPath) ?? null) : null
    return together === null ? {} : { together }
  }

  private launch(id: string): Launch {
    return this.launches.get(id) ?? { print: null, unconfirmed: null }
  }

  private alive(id: string): boolean {
    return this.runs.get(id)?.servers.some((server) => server.state !== 'exited') === true
  }

  /** Whether the project's own app runs. */
  runsOwn(projectPath: string): boolean {
    return this.alive(projectAppId(projectPath))
  }

  /**
   * The project's own app moved to other files. Its servers reload what they watch; a launch file, or a lockfile of a
   * folder they run in, that changed has it installed and started again: nobody works in its worktree to do that.
   */
  private moved(projectPath: string, files: readonly string[]): void {
    const run = this.runs.get(projectAppId(projectPath))
    if (run === undefined || !this.runsOwn(projectPath)) return
    const asked = new Set(run.servers.flatMap(({ spec }) => INSTALLS.map(({ lock }) => join(spec.cwd, lock).replaceAll(sep, '/'))))
    if (!files.includes(LAUNCH_FILE) && !files.some((file) => asked.has(file))) return
    this.startKnown(projectPath, null, true).catch((error: unknown) => {
      const [first] = run.servers
      if (first === undefined) return
      first.output = [...first.output, `Its launch file changed, and it runs on as it was started: ${(error as Error).message}`].slice(-OUTPUT_LINES)
      this.announce(run, true)
    })
  }

  /**
   * The servers a start may run, or null where it may not: commands the person has not started in this project run
   * only when they name them, by the print of what they were shown (`confirmed`). A print the launch file no longer
   * has names nothing: the file changed since they read it.
   */
  private async cleared(chat: Owner, confirmed: string | undefined): Promise<LaunchServer[] | null> {
    // The project's own runs its workflows as they are now; this makes its worktree, too, the first time.
    if (chat.chatId === null) await this.together?.look(chat.projectPath)
    if (!(await exists(chat.workdir))) throw new UserError("the workflow's worktree is put away: open it to bring it back")
    const { specs, print, known } = await this.launchOf(chat)
    if (!known && confirmed !== print) return null
    if (confirmed === print) {
      const prints = [print, ...this.known(chat.projectPath).filter((found) => found !== print)].slice(0, KNOWN_LAUNCHES)
      this.kept.set(`launch:${chat.projectPath}`, JSON.stringify(prints))
      this.launches.set(chat.id, { print, unconfirmed: null })
    }
    return specs
  }

  /**
   * Starts a chat's app, unless it runs: installs what its folders need, then starts every server. Commands the
   * person has not started before start only with their `print`, which the page sends from where it shows them.
   */
  async start(projectPath: string, chatId: string | null, print?: string): Promise<AppView> {
    const chat = this.owner(projectPath, chatId)
    if (this.alive(chat.id)) return this.view(projectPath, chatId)
    const specs = await this.cleared(chat, print)
    return specs === null ? this.view(projectPath, chatId) : this.begin(chat, specs)
  }

  /** Stops a chat's app and starts it again; one whose commands wait for the person is left as it runs. */
  async restart(projectPath: string, chatId: string | null, print?: string): Promise<AppView> {
    const chat = this.owner(projectPath, chatId)
    const specs = await this.cleared(chat, print)
    if (specs === null) return this.view(projectPath, chatId)
    this.stop(chatId, projectPath)
    return this.begin(chat, specs)
  }

  /**
   * Starts a chat's app for Claude, whose show never asks: only with commands the person started before. Others wait
   * for the person, and an app that runs is left running; the page, where it is open, is told so at once.
   */
  async startKnown(projectPath: string, chatId: string | null, restart = false): Promise<AppView> {
    const chat = this.owner(projectPath, chatId)
    if (!restart && this.alive(chat.id)) return this.view(projectPath, chatId)
    const specs = await this.cleared(chat, undefined)
    if (specs === null) {
      const view = await this.view(projectPath, chatId)
      this.emit('app', { kind: 'app', projectPath, chatId, app: view })
      return view
    }
    if (restart) this.stop(chatId, projectPath)
    return this.begin(chat, specs)
  }

  private async begin(chat: Owner, specs: LaunchServer[]): Promise<AppView> {
    const { id, chatId, projectPath } = chat
    const running = this.runs.get(id)
    if (running !== undefined) this.end(running)
    const servers: Server[] = []
    // A server that still installs does not listen yet, so the system may give its port again: those given are passed over.
    const held = new Set([...this.runs.values()].flatMap((run) => run.servers.map((server) => server.port)))
    for (const spec of specs) {
      const fixed = spec.port ?? 3000
      let port = fixed
      if (!keepsPort(spec, chatId === null)) {
        do port = await freePort()
        while (held.has(port))
      }
      held.add(port)
      const output = spec.autoPort || port === fixed ? [] : [`The launch file keeps ${spec.name} on port ${fixed} (autoPort is false). The project's own app runs it on ${port}, so that it never takes the port of a workflow's app.`]
      servers.push({ spec, port, state: 'starting', code: null, output })
    }
    const taken = new Set([...this.runs.values()].map((run) => run.slot))
    const run: Run = {
      id,
      chatId,
      projectPath,
      workdir: chat.workdir,
      servers,
      shown: (specs[0] as LaunchServer).name,
      slot: this.slots.find((slot) => !taken.has(slot)) ?? null,
      problems: [],
      startedAt: Date.now(),
      stopped: false,
    }
    this.runs.set(id, run)
    void this.launchRun(run)
    return this.view(projectPath, chatId)
  }

  /** Stops a chat's app, or a project's own (`chatId` null); nothing when it has none. */
  stop(chatId: string): void
  stop(chatId: string | null, projectPath: string): void
  stop(chatId: string | null, projectPath = ''): void {
    const id = chatId ?? projectAppId(projectPath)
    const run = this.runs.get(id)
    if (run === undefined) return
    this.end(run)
    this.runs.delete(id)
    this.emit('app', {
      kind: 'app',
      projectPath: run.projectPath,
      chatId,
      app: { chatId, workdir: run.workdir, servers: run.servers.map((server) => server.spec.name), error: null, ...this.launch(id), run: null, ...this.whose(run.projectPath, chatId) },
    })
  }

  /** Shows another of the app's servers on its slot. */
  async choose(projectPath: string, chatId: string | null, name: string): Promise<AppView> {
    const run = this.runs.get(this.owner(projectPath, chatId).id)
    if (run === undefined) throw new UserError('the app is not running')
    if (!run.servers.some((server) => server.spec.name === name)) throw new UserError(`the app has no server ${name}`)
    run.shown = name
    this.announce(run, true)
    return this.view(projectPath, chatId)
  }

  /** Where a slot forwards to: the port of the server its app shows, while that app runs. */
  target(slot: number): { port: number; chatId: string | null } | null {
    for (const run of this.runs.values()) {
      if (run.slot !== slot || run.stopped) continue
      const server = run.servers.find((found) => found.spec.name === run.shown)
      return server === undefined ? null : { port: server.port, chatId: run.chatId }
    }
    return null
  }

  /** What went wrong in the app on a slot: a request its server failed, or an error in the page's console. */
  problem(slot: number, kind: Problem['kind'], text: string): void {
    const run = [...this.runs.values()].find((found) => found.slot === slot && !found.stopped)
    if (run === undefined) return
    run.problems = [...run.problems, { at: Date.now(), kind, text: text.slice(0, 1000) }].slice(-PROBLEMS)
    this.announce(run)
  }

  /** A chat's app as it runs now, or the project's own (`chatId` null), for Claude: null when it has none. */
  running(chatId: string): AppRunView | null
  running(chatId: string | null, projectPath: string): AppRunView | null
  running(chatId: string | null, projectPath = ''): AppRunView | null {
    const run = this.runs.get(chatId ?? projectAppId(projectPath))
    return run === undefined ? null : runView(run)
  }

  /** Every app that runs, as its event: what a stream that opens is told first. */
  runningEvents(): AppEvent[] {
    return [...this.runs.values()].filter((run) => !run.stopped).map((run) => this.event(run))
  }

  close(): void {
    clearInterval(this.timer)
    for (const run of this.runs.values()) this.end(run)
    this.runs.clear()
  }

  private end(run: Run): void {
    run.stopped = true
    clearTimeout(run.timer)
    for (const server of run.servers) {
      server.child?.stdin?.end()
      server.child = undefined
      if (server.state !== 'exited') server.state = 'exited'
    }
  }

  private async launchRun(run: Run): Promise<void> {
    // Each folder first gets what it needs installed (a new worktree has none of it); its servers wait for it.
    const failed = new Set<string>()
    for (const folder of [...new Set(run.servers.map((server) => server.spec.cwd))]) {
      const servers = run.servers.filter((server) => server.spec.cwd === folder)
      const first = servers[0] as Server
      // In the project's own app what is installed must be what the lockfile says now, as nobody else sees to it.
      const was = run.chatId === null ? this.installed(run.projectPath, folder) : undefined
      for (const step of await installSteps(join(run.workdir, folder), was)) {
        if (run.stopped) return
        for (const server of servers) server.state = 'installing'
        first.output = [...first.output, `$ ${[step.command, ...step.args].join(' ')}${folder === '' ? '' : ` (in ${folder})`}`]
        this.announce(run, true)
        const print = await lockPrint(join(run.workdir, folder, step.lock))
        const code = await this.watch(run, first, step.command, step.args, join(run.workdir, folder), appEnvironment())
        if (run.stopped) return
        if (code !== 0) {
          failed.add(folder)
          for (const server of servers) Object.assign(server, { state: 'exited', code })
          first.output = [...first.output, `${step.command} ${step.args[0]} failed (exit ${code}): the servers in ${folder || 'the project'} do not start.`]
          this.announce(run, true)
          break
        }
        if (was !== undefined && print !== null) {
          was[step.lock] = print
          this.kept.set(installedKey(run.projectPath, folder), JSON.stringify(was))
        }
      }
    }
    const ports = Object.fromEntries(run.servers.map((server) => [portVariable(server.spec.name), String(server.port)]))
    for (const server of run.servers) {
      if (run.stopped) return
      if (failed.has(server.spec.cwd)) continue
      server.state = 'starting'
      const env = { ...appEnvironment(), ...server.spec.env, ...ports, PORT: String(server.port) }
      void this.watch(run, server, server.spec.command, withPort(server.spec.args, server.port), join(run.workdir, server.spec.cwd), env).then((code) => {
        if (run.stopped || server.state === 'exited') return
        Object.assign(server, { state: 'exited', code })
        this.announce(run, true)
      })
      void this.ready(run, server)
    }
    this.announce(run, true)
  }

  /** The lockfiles of a folder of the project's own app as they were when it was last installed. */
  private installed(projectPath: string, folder: string): Record<string, string> {
    try {
      return JSON.parse(this.kept.get(installedKey(projectPath, folder)) ?? '{}') as Record<string, string>
    } catch {
      return {}
    }
  }

  /** Runs a command for a server, its output kept as the server's; answers its exit code. */
  private watch(run: Run, server: Server, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
    // On Windows the watchdog is another one (watchdog-windows.cjs): there is no process group to signal there.
    const watchdog = process.platform === 'win32' ? [join(import.meta.dirname, 'watchdog-windows.cjs')] : ['-e', WATCHDOG]
    const child = spawn(process.execPath, [...watchdog, JSON.stringify([command, ...args])], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    server.child = child
    let partial = ''
    const take = (chunk: Buffer) => {
      const lines = (partial + chunk.toString('utf8')).split(/\r?\n/)
      partial = lines.pop() ?? ''
      // Terminal colours and cursor moves are left out: the app shows plain lines.
      server.output = [...server.output, ...lines.map(plain)].slice(-OUTPUT_LINES)
      this.announce(run)
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    child.stdin?.on('error', () => undefined)
    return new Promise((resolve) => {
      child.on('error', (error) => {
        server.output = [...server.output, `${command} did not start: ${error.message}`].slice(-OUTPUT_LINES)
        resolve(127)
      })
      child.on('close', (code) => {
        if (partial !== '') server.output = [...server.output, plain(partial)].slice(-OUTPUT_LINES)
        if (server.child === child) server.child = undefined
        resolve(code ?? 1)
      })
    })
  }

  /** Waits for a server to answer on its port: then it runs. One that never does is stopped, and says why. */
  private async ready(run: Run, server: Server): Promise<void> {
    const child = server.child
    const deadline = Date.now() + READY_MS
    while (!run.stopped && server.child === child && server.state === 'starting') {
      if (await answers(server.port)) {
        if (run.stopped || server.state !== 'starting') return
        server.state = 'running'
        this.announce(run, true)
        return
      }
      if (Date.now() > deadline) {
        server.output = [
          ...server.output,
          `Nothing answered on port ${server.port} in ${READY_MS / 60_000} minutes. A server takes its port from PORT, or from a --port or -p argument in runtimeArgs.`,
        ].slice(-OUTPUT_LINES)
        child?.stdin?.end()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
  }

  /** Tells the app how a run is doing: at once, or with what else changes within a moment (output as it comes). */
  private event(run: Run): AppEvent {
    return {
      kind: 'app',
      projectPath: run.projectPath,
      chatId: run.chatId,
      app: { chatId: run.chatId, workdir: run.workdir, servers: run.servers.map((server) => server.spec.name), error: null, ...this.launch(run.id), run: runView(run), ...this.whose(run.projectPath, run.chatId) },
    }
  }

  /** The project's own app as it is, as an event: its run where it has one. */
  private projectEvent(projectPath: string): AppEvent {
    const id = projectAppId(projectPath)
    const run = this.runs.get(id)
    if (run !== undefined && !run.stopped) return this.event(run)
    const { workdir } = this.owner(projectPath, null)
    return { kind: 'app', projectPath, chatId: null, app: { chatId: null, workdir, servers: this.servers.get(id) ?? [], error: null, ...this.launch(id), run: null, ...this.whose(projectPath, null) } }
  }

  private announce(run: Run, now = false): void {
    if (now) clearTimeout(run.timer)
    else if (run.timer !== undefined) return
    const send = () => {
      run.timer = undefined
      if (this.runs.get(run.id) !== run) return
      this.emit('app', this.event(run))
    }
    if (now) send()
    else run.timer = setTimeout(send, OUTPUT_EVERY_MS)
  }
}

/** Where the lockfiles of a folder of a project's own app are kept as they were when installed. */
function installedKey(projectPath: string, folder: string): string {
  return `installed:${projectPath}:${folder}`
}

/** The servers a chat's launch file names, read in the folder it works in. */
async function readLaunch(chat: Pick<Owner, 'projectPath' | 'workdir' | 'chatId'>): Promise<LaunchServer[]> {
  let text: string
  try {
    text = await readFile(join(chat.workdir, LAUNCH_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (chat.chatId === null) throw new UserError(NO_LAUNCH_TOGETHER)
    const elsewhere = chat.workdir !== chat.projectPath && (await exists(join(chat.projectPath, LAUNCH_FILE)))
    throw new UserError(elsewhere ? LAUNCH_ELSEWHERE : NO_LAUNCH)
  }
  return parseLaunch(text)
}

function runView(run: Run): AppRunView {
  return {
    servers: run.servers.map((server) => ({
      name: server.spec.name,
      cwd: server.spec.cwd,
      port: server.port,
      state: server.state,
      code: server.code,
      output: server.output.slice(-OUTPUT_SENT),
    })),
    shown: run.shown,
    slot: run.slot,
    problems: run.problems,
    startedAt: run.startedAt,
  }
}

/** A line of output without its terminal colours and cursor moves. */
export function plain(line: string): string {
  return line.replaceAll(/\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g, '').replaceAll('\r', '')
}

/** What the person has in sight on the app: whose app, which server and page, the element selected, the marks not
 * sent yet, and `frame`, the size the app lays itself out in (CSS pixels), when known. On the project's own app
 * (`chatId` null) `beside` is the workflow whose chat is open beside it, and each mark says who it is for. */
export type AppSight = {
  chatId: string | null
  beside: string | null
  server: string
  path: string
  title: string
  selection: AppSelection | null
  frame: { width: number; height: number } | null
  /** The person's marks on the page they have not sent yet: their elements told briefly (no layout or HTML). */
  marks: (Mark & { to?: string })[]
  at: number
}

/** Whether what is in sight on the app surface is the project's own app. */
export function ownInSight(sight: object | null): boolean {
  return sight !== null && (sight as AppSight).chatId === null
}

/** CSS Claude offers to try on the page: one option, previewed live; `component` scopes it to that component's elements. */
export type AppOption = { label: string; css: string; component: string | null }

/**
 * What a chat's Claude showed on its app: a page to open, an element to outline, marks of its own, options to try;
 * `shared` where it showed it on the project's own app, which its workflow is in.
 */
export type AppShow = { chatId: string; shared?: true; path: string | null; selector: string | null; note: string; marks: ClaudeMark[]; options: AppOption[]; at: number }

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function size(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
}

/** A sight of the app as the web app sends it, checked. */
export function readAppSight(given: Record<string, unknown>): AppSight {
  const own = given.chatId === null
  if (!own && (typeof given.chatId !== 'string' || given.chatId === '')) throw new UserError("chatId names the chat whose app is open, null for the project's own")
  let marks: AppSight['marks'] = []
  try {
    const sent = Array.isArray(given.marks) ? (given.marks as ({ to?: unknown } | null)[]) : []
    marks = (sent.length > 0 ? readMarks(sent) : []).map((mark, index) => {
      const to = own ? text(sent[index]?.to, 64) : ''
      return to === '' ? mark : { ...mark, to }
    })
  } catch {
    marks = [] // a sight is never refused for its marks: they are told again with the next
  }
  return {
    chatId: own ? null : (given.chatId as string).slice(0, 64),
    beside: own && typeof given.beside === 'string' && given.beside !== '' ? given.beside.slice(0, 64) : null,
    server: text(given.server, 100),
    path: text(given.path, 1000),
    title: text(given.title, 300),
    selection: readSelection(given.selection),
    frame: readFrame(given.frame),
    marks,
    at: Date.now(),
  }
}

function readFrame(value: unknown): AppSight['frame'] {
  if (typeof value !== 'object' || value === null) return null
  const given = value as Record<string, unknown>
  const frame = { width: size(given.width), height: size(given.height) }
  return frame.width > 0 && frame.height > 0 ? frame : null
}

function clock(at: number): string {
  return new Date(at).toTimeString().slice(0, 8)
}

/** The project's own app as a chat's Claude hears of it: the branch it is on, whose changes it runs, and whether its own are in. */
export type Shared = { base: string | null; members: string[]; own: Member | null; beside: string | null }

/** Why a workflow's changes are not in the project's own app. */
function notIn({ own, base }: Pick<Shared, 'own' | 'base'>): string {
  if (own?.state === 'conflicts') {
    const files = own.files.length === 0 ? '' : `, in ${own.files.slice(0, 5).join(', ')}${own.files.length > 5 ? ', …' : ''}`
    return `your changes conflict with ${own.several ? 'those of the workflows in it, taken together' : own.with === null ? (base ?? 'what it is on') : "another workflow's"}${files}, so they were left out`
  }
  if (own?.state === 'elsewhere') return `your work builds on ${own.base ?? 'another branch'}`
  return 'the person did not put your workflow in it'
}

function tellShared(shared: Shared): string[] {
  const { base, members, own, beside } = shared
  const on = base === null ? '' : ` on ${base}`
  const lines = [
    members.length === 0
      ? `It is the project's own app${on}, with no workflow's changes in it.`
      : `It is the project's own app: the changes of these workflows run in it together${on}: ${members.join('; ')}.`,
  ]
  if (own?.state !== 'in') lines.push(`Yours are not in it: ${notIn(shared)}. app_show shows them on your own app.`)
  else if (members.length > 1) lines.push("Yours are in it, as they stand now. An element or a file there that your worktree does not have is another workflow's: leave that to it.")
  if (beside !== null) lines.push(`The chat open beside it is that of ${beside}.`)
  return lines
}

/**
 * What the person has in sight on the app, told for Claude: with their marks not sent yet, what they sent last, how the
 * app's servers are doing, and its problems. On the project's own app (`shared`) with whose changes run in it, and only
 * the marks meant for the workflow that asks.
 */
export function tellAppSight(sight: AppSight, run: AppRunView | null, asking: string | null, sent: Sent | null = null, shared: Shared | null = null): string {
  const whose =
    sight.chatId === null ? "the project's own app" : asking === null || asking === sight.chatId ? 'its app' : `the app of another chat (${sight.chatId}), not yours`
  const page = sight.path === '' ? '' : ` at ${sight.path}${sight.title === '' ? '' : ` ("${sight.title}")`}`
  const lines = [`The person has ${whose} open on the workbench, ${sight.server === '' ? 'its first server' : `the server ${sight.server}`}${page}.`]
  if (shared !== null) lines.push(...tellShared(shared))
  if (sight.frame !== null) {
    lines.push(`It is shown ${sight.frame.width}×${sight.frame.height} CSS pixels big: it lays itself out for that width, as on a screen that size.`)
  }
  const selection = sight.selection
  if (selection === null) {
    lines.push('Nothing is selected: they select an element with Alt+click, or with Select in Mark up.')
  } else {
    const [first, ...rest] = tellSelection(selection)
    lines.push(`Selected: ${first ?? ''}`, ...rest)
  }
  const marks = sight.chatId === null && asking !== null ? sight.marks.filter((mark) => (mark.to ?? sight.beside) === asking) : sight.marks
  if (marks.length > 0) {
    lines.push('Marked up on the page, not sent yet (they come to you as a message when the person sends them):', ...marks.map((mark) => `  ${markLine(mark)}`))
  }
  if (sent !== null) {
    lines.push(`They last sent marks ${sent.marks.map((mark) => mark.n).join(', ')} at ${clock(sent.at)}, on ${sent.path}: app_view with mark: n tells one in full.`)
  }
  lines.push(...tellRun(run))
  return lines.join('\n')
}

/** How an app's servers are doing, and what went wrong lately, for Claude. */
export function tellRun(run: AppRunView | null): string[] {
  if (run === null) return ['Its servers are not running.']
  const lines = [
    `Its servers: ${run.servers
      .map((server) => `${server.name} ${server.state === 'exited' ? `stopped${server.code === null ? '' : ` (exit ${server.code})`}` : server.state} on port ${server.port}`)
      .join(', ')}.`,
  ]
  for (const server of run.servers.filter((found) => found.state === 'exited' && found.code !== 0)) {
    lines.push(`The last lines of ${server.name}:`, ...server.output.slice(-15).map((line) => `  ${line}`))
  }
  const problems = run.problems.slice(-15)
  if (problems.length > 0) {
    lines.push('What went wrong lately:', ...problems.map((problem) => `  ${clock(problem.at)} ${problem.kind === 'console' ? 'console: ' : ''}${problem.text}`))
  }
  return lines
}

/** The options Claude offers to try, checked. */
function readOptions(value: unknown): AppOption[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length < 2 || value.length > 4) throw new UserError('options are 2 to 4 approaches, each with a label and its css')
  return value.map((item: unknown, index) => {
    const option = (item ?? {}) as Record<string, unknown>
    if (typeof option.label !== 'string' || option.label.trim() === '') throw new UserError(`option ${index + 1} needs a label`)
    if (typeof option.css !== 'string' || option.css.trim() === '') throw new UserError(`option ${index + 1} needs css`)
    if (option.css.length > 8000) throw new UserError(`the css of option ${index + 1} is too long (at most 8000 characters)`)
    const component = typeof option.component === 'string' && option.component.trim() !== '' ? option.component.trim().slice(0, 200) : null
    return { label: option.label.trim().slice(0, 100), css: option.css, component }
  })
}

const LETTERS = 'ABCD'

/**
 * The app as a surface of the workbench: Claude opens a page of the chat's app, outlines an element, marks the page,
 * offers options; and asks what the person has in sight there, or one of the marks they sent, in full.
 */
export function appSurface(apps: Apps): Surface<AppSight, AppShow> {
  return {
    name: 'app',
    title: "the project's app",
    readSight: readAppSight,
    tell(sight, asking, projectPath) {
      const from = asking ?? sight.chatId
      const last = from === null ? null : (apps.markups?.last(from) ?? null)
      return tellAppSight(sight, apps.running(sight.chatId, projectPath), asking, last, sight.chatId === null ? apps.shared(projectPath, asking, sight.beside) : null)
    },
    ask(asking, asked) {
      if (asked.mark === undefined) return null
      const n = Number(asked.mark)
      if (!Number.isInteger(n) || n < 1) throw new UserError('mark is the number of a mark the person sent: 1 and on')
      const found = asking === null ? null : (apps.markups?.find(asking, n) ?? null)
      return found === null
        ? `The person sent no mark ${n} from this chat's app lately. The hub keeps their last five messages of marks, until it restarts; the message itself has each mark's line.`
        : tellMark(found.sent, found.mark)
    },
    async show(projectPath, chatId, asked, _open, sight) {
      const path = asked.path === undefined ? null : asked.path
      if (path !== null && (typeof path !== 'string' || !path.startsWith('/'))) throw new UserError('path is a page of the app, from its root: /settings')
      const selector = asked.selector === undefined ? null : asked.selector
      if (selector !== null && (typeof selector !== 'string' || selector.trim() === '')) throw new UserError('selector is a CSS selector of the element to outline')
      const options = readOptions(asked.options)
      const marks = readClaudeMarks(asked.marks)
      const restart = asked.restart === true
      // The project's own app, while the person has that in sight and this workflow's changes are in it; else its own.
      const own = ownInSight(sight)
      if (own) await apps.together?.look(projectPath)
      const shared = own && apps.together?.members(projectPath).includes(chatId) === true
      const view = await apps.startKnown(projectPath, shared ? null : chatId, restart)
      const show: AppShow = {
        chatId,
        ...(shared ? { shared: true } : {}),
        path: path === null ? null : path.slice(0, 1000),
        selector: selector === null ? null : selector.trim().slice(0, 1000),
        note: typeof asked.note === 'string' ? asked.note.slice(0, 500) : '',
        marks,
        options,
        at: Date.now(),
      }
      const what = [
        show.path === null ? '' : `the page ${show.path}`,
        show.selector === null ? '' : `\`${show.selector}\` outlined (the person sees whether it was found)`,
        marks.length === 0 ? '' : `${marks.length === 1 ? 'a mark' : `${marks.length} marks`} of yours on the page (${marks.map((mark) => (mark.mark === null ? `\`${mark.selector}\`` : `on their mark ${mark.mark}`)).join(', ')})`,
        options.length === 0 ? '' : `${options.length} options to try on the page (${options.map((option, index) => `${LETTERS[index]}: ${option.label}`).join(', ')}): the person flips between them, and Build this asks you to build one`,
      ].filter((part) => part !== '')
      const run = view.run
      const servers = run?.servers ?? []
      const runs = servers.some((server) => server.state !== 'exited')
      // Commands the person has not started in this project are theirs to start: the App surface shows them there.
      const held = view.unconfirmed !== null && (restart || !runs)
      const state = held
        ? `\nThe app was not ${runs ? 'restarted: it runs as it was started' : 'started'}. The commands of ${LAUNCH_FILE} are new or changed, and such commands the person starts themselves, on the App surface, where they read them first. Tell them so; they see what you showed once it runs.`
        : servers.some((server) => server.state === 'installing')
          ? '\nThe app is installing its dependencies, then starts: the person sees it once its server answers.'
          : servers.some((server) => server.state === 'starting')
            ? '\nThe app is starting: the person sees it once its server answers.'
            : ''
      const slot = run !== null && run.slot === null ? '\nEvery proxy port is taken by other chats\' apps: the person has to stop one to see this.' : ''
      const inSight = shared || (sight !== null && sight.chatId === chatId)
      // Another workflow's app open in its place is not this one: they see it from the message, as with none open.
      const closed = inSight
        ? ''
        : own
          ? `\nThe person has the project's own app open, but ${notIn(apps.shared(projectPath, chatId, null))}: they see this on your workflow's own app, when they open it from your message.`
          : '\nThe app is not open now: the person sees this when they open it from your message.'
      // Beside another workflow's chat the page stays where the person is, until they ask for this.
      const waits = shared && sight?.beside !== chatId ? "\nAnother workflow's chat is open beside it: the person is offered this there, and sees it once they choose to." : ''
      return { text: `Shown on ${shared ? "the project's own app, which your changes run in with other workflows'" : 'the app'}: ${what.length === 0 ? 'the app' : what.join('; ')}.${state}${slot}${closed}${waits}`, show }
    },
  }
}
