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
 * them in this project before: until they do, only they can.
 */
export type AppView = {
  chatId: string
  workdir: string
  servers: string[]
  error: string | null
  print: string | null
  unconfirmed: string[] | null
  run: AppRunView | null
}
export type AppEvent = { kind: 'app'; projectPath: string; chatId: string; app: AppView }

type Server = {
  spec: LaunchServer
  port: number
  state: ServerState
  code: number | null
  output: string[]
  child?: ChildProcess
}

type Run = {
  chatId: string
  projectPath: string
  workdir: string
  servers: Server[]
  shown: string
  slot: number | null
  problems: Problem[]
  startedAt: number
  stopped: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** The chat an app belongs to: its project, and the folder it works in. */
export type AppChat = Pick<ChatView, 'id' | 'projectPath' | 'workdir'>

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

/** A server's command as one line, whole: what the person reads before they start it. */
export function commandLine(server: LaunchServer): string {
  const env = Object.entries(server.env).map(([key, value]) => `${word(key)}=${word(value)}`)
  return `${[...env, word(runs(server)), ...server.args.map(word)].join(' ')}${server.cwd === '' ? '' : `  (in ${server.cwd})`}`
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
export function withPort(args: readonly string[], port: number): string[] {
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

/** What a folder needs installed before it runs: its lockfile's install, where nothing is installed yet. */
export async function installSteps(folder: string): Promise<{ command: string; args: string[] }[]> {
  const steps: { command: string; args: string[] }[] = []
  if ((await exists(join(folder, 'package-lock.json'))) && !(await exists(join(folder, 'node_modules')))) steps.push({ command: 'npm', args: ['ci'] })
  if ((await exists(join(folder, 'uv.lock'))) && !(await exists(join(folder, '.venv')))) steps.push({ command: 'uv', args: ['sync', '--locked'] })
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
 */
export class Apps extends EventEmitter<{ app: [AppEvent] }> {
  private readonly runs = new Map<string, Run>()
  private readonly chatOf: (chatId: string) => AppChat
  private readonly kept: Kept
  /** Each chat's launch file as last read, for what is told between two reads. */
  private readonly launches = new Map<string, Launch>()
  /** The proxy ports listening: an app is shown on one of them. */
  private slots: number[] = []
  /** Each chat's status as last heard, to see it stop. */
  private readonly statuses = new Map<string, string>()
  /** The person's markup each chat's app was sent lately, and its pictures; null where the hub keeps none. */
  readonly markups: Markups | null

  constructor(chatOf: (chatId: string) => AppChat, kept: Kept, markups: Markups | null = null) {
    super()
    this.chatOf = chatOf
    this.kept = kept
    this.markups = markups
  }

  useSlots(slots: readonly number[]): void {
    this.slots = [...slots]
  }

  /** Stops a chat's app when the chat stops: archived, idle, or by hand. */
  follow(chats: Chats): void {
    chats.on('hub', (event) => {
      if (event.kind === 'gone') {
        this.statuses.delete(event.chatId)
        this.launches.delete(event.chatId)
        void this.markups?.forget(event.chatId).catch(() => undefined)
      }
      if (event.kind !== 'chat') return
      const before = this.statuses.get(event.chat.id)
      this.statuses.set(event.chat.id, event.chat.status)
      if (event.chat.status === 'stopped' && before !== undefined && before !== 'stopped') this.stop(event.chat.id)
    })
  }

  private chat(projectPath: string, chatId: string): AppChat {
    const chat = this.chatOf(chatId)
    if (chat.projectPath !== projectPath) throw new UserError(`chat ${chatId} is not in this project`)
    return chat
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
  private async launchOf(chat: AppChat): Promise<{ specs: LaunchServer[]; print: string; known: boolean }> {
    try {
      const specs = await readLaunch(chat)
      const print = launchPrint(specs)
      const known = this.known(chat.projectPath).includes(print)
      this.launches.set(chat.id, { print, unconfirmed: known ? null : specs.map(commandLine) })
      return { specs, print, known }
    } catch (error) {
      this.launches.set(chat.id, { print: null, unconfirmed: null })
      throw error
    }
  }

  /** A chat's app: what its launch file names, and how its run is doing. */
  async view(projectPath: string, chatId: string): Promise<AppView> {
    const chat = this.chat(projectPath, chatId)
    let servers: string[] = []
    let error: string | null = null
    try {
      servers = (await this.launchOf(chat)).specs.map((server) => server.name)
    } catch (failure) {
      if (!(failure instanceof UserError)) throw failure
      error = failure.message
    }
    const run = this.runs.get(chatId)
    return { chatId, workdir: chat.workdir, servers, error, ...this.launch(chatId), run: run === undefined ? null : runView(run) }
  }

  private launch(chatId: string): Launch {
    return this.launches.get(chatId) ?? { print: null, unconfirmed: null }
  }

  private alive(chatId: string): boolean {
    return this.runs.get(chatId)?.servers.some((server) => server.state !== 'exited') === true
  }

  /**
   * The servers a start may run, or null where it may not: commands the person has not started in this project run
   * only when they name them, by the print of what they were shown (`confirmed`). A print the launch file no longer
   * has names nothing: the file changed since they read it.
   */
  private async cleared(chat: AppChat, confirmed: string | undefined): Promise<LaunchServer[] | null> {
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
  async start(projectPath: string, chatId: string, print?: string): Promise<AppView> {
    const chat = this.chat(projectPath, chatId)
    if (this.alive(chatId)) return this.view(projectPath, chatId)
    const specs = await this.cleared(chat, print)
    return specs === null ? this.view(projectPath, chatId) : this.begin(chat, specs)
  }

  /** Stops a chat's app and starts it again; one whose commands wait for the person is left as it runs. */
  async restart(projectPath: string, chatId: string, print?: string): Promise<AppView> {
    const chat = this.chat(projectPath, chatId)
    const specs = await this.cleared(chat, print)
    if (specs === null) return this.view(projectPath, chatId)
    this.stop(chatId)
    return this.begin(chat, specs)
  }

  /**
   * Starts a chat's app for Claude, whose show never asks: only with commands the person started before. Others wait
   * for the person, and an app that runs is left running; the page, where it is open, is told so at once.
   */
  async startKnown(projectPath: string, chatId: string, restart = false): Promise<AppView> {
    const chat = this.chat(projectPath, chatId)
    if (!restart && this.alive(chatId)) return this.view(projectPath, chatId)
    const specs = await this.cleared(chat, undefined)
    if (specs === null) {
      const view = await this.view(projectPath, chatId)
      this.emit('app', { kind: 'app', projectPath, chatId, app: view })
      return view
    }
    if (restart) this.stop(chatId)
    return this.begin(chat, specs)
  }

  private async begin(chat: AppChat, specs: LaunchServer[]): Promise<AppView> {
    const { id: chatId, projectPath } = chat
    const running = this.runs.get(chatId)
    if (running !== undefined) this.end(running)
    const servers: Server[] = []
    for (const spec of specs) {
      const port = spec.autoPort ? await freePort() : (spec.port ?? 3000)
      servers.push({ spec, port, state: 'starting', code: null, output: [] })
    }
    const taken = new Set([...this.runs.values()].map((run) => run.slot))
    const run: Run = {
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
    this.runs.set(chatId, run)
    void this.launchRun(run)
    return this.view(projectPath, chatId)
  }

  /** Stops a chat's app; nothing when it has none. */
  stop(chatId: string): void {
    const run = this.runs.get(chatId)
    if (run === undefined) return
    this.end(run)
    this.runs.delete(chatId)
    this.emit('app', {
      kind: 'app',
      projectPath: run.projectPath,
      chatId,
      app: { chatId, workdir: run.workdir, servers: run.servers.map((server) => server.spec.name), error: null, ...this.launch(chatId), run: null },
    })
  }

  /** Shows another of the app's servers on its slot. */
  async choose(projectPath: string, chatId: string, name: string): Promise<AppView> {
    this.chat(projectPath, chatId)
    const run = this.runs.get(chatId)
    if (run === undefined) throw new UserError('the app is not running')
    if (!run.servers.some((server) => server.spec.name === name)) throw new UserError(`the app has no server ${name}`)
    run.shown = name
    this.announce(run, true)
    return this.view(projectPath, chatId)
  }

  /** Where a slot forwards to: the port of the server its app shows, while that app runs. */
  target(slot: number): { port: number; chatId: string } | null {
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

  /** A chat's app as it runs now, for Claude: null when it has none. */
  running(chatId: string): AppRunView | null {
    const run = this.runs.get(chatId)
    return run === undefined ? null : runView(run)
  }

  /** Every app that runs, as its event: what a stream that opens is told first. */
  runningEvents(): AppEvent[] {
    return [...this.runs.values()].filter((run) => !run.stopped).map((run) => this.event(run))
  }

  close(): void {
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
      for (const step of await installSteps(join(run.workdir, folder))) {
        if (run.stopped) return
        for (const server of servers) server.state = 'installing'
        first.output = [...first.output, `$ ${[step.command, ...step.args].join(' ')}${folder === '' ? '' : ` (in ${folder})`}`]
        this.announce(run, true)
        const code = await this.watch(run, first, step.command, step.args, join(run.workdir, folder), appEnvironment())
        if (run.stopped) return
        if (code !== 0) {
          failed.add(folder)
          for (const server of servers) Object.assign(server, { state: 'exited', code })
          first.output = [...first.output, `${step.command} ${step.args[0]} failed (exit ${code}): the servers in ${folder || 'the project'} do not start.`]
          this.announce(run, true)
          break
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
      app: { chatId: run.chatId, workdir: run.workdir, servers: run.servers.map((server) => server.spec.name), error: null, ...this.launch(run.chatId), run: runView(run) },
    }
  }

  private announce(run: Run, now = false): void {
    if (now) clearTimeout(run.timer)
    else if (run.timer !== undefined) return
    const send = () => {
      run.timer = undefined
      if (this.runs.get(run.chatId) !== run) return
      this.emit('app', this.event(run))
    }
    if (now) send()
    else run.timer = setTimeout(send, OUTPUT_EVERY_MS)
  }
}

/** The servers a chat's launch file names, read in the folder it works in. */
async function readLaunch(chat: Pick<AppChat, 'projectPath' | 'workdir'>): Promise<LaunchServer[]> {
  let text: string
  try {
    text = await readFile(join(chat.workdir, LAUNCH_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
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
 * sent yet, and `frame`, the size the app lays itself out in (CSS pixels), when known. */
export type AppSight = {
  chatId: string
  server: string
  path: string
  title: string
  selection: AppSelection | null
  frame: { width: number; height: number } | null
  /** The person's marks on the page they have not sent yet: their elements told briefly (no layout or HTML). */
  marks: Mark[]
  at: number
}

/** CSS Claude offers to try on the page: one option, previewed live; `component` scopes it to that component's elements. */
export type AppOption = { label: string; css: string; component: string | null }

/** What a chat's Claude showed on its app: a page to open, an element to outline, marks of its own, options to try. */
export type AppShow = { chatId: string; path: string | null; selector: string | null; note: string; marks: ClaudeMark[]; options: AppOption[]; at: number }

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function size(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
}

/** A sight of the app as the web app sends it, checked. */
export function readAppSight(given: Record<string, unknown>): AppSight {
  if (typeof given.chatId !== 'string' || given.chatId === '') throw new UserError('chatId names the chat whose app is open')
  let marks: Mark[] = []
  try {
    marks = Array.isArray(given.marks) && given.marks.length > 0 ? readMarks(given.marks) : []
  } catch {
    marks = [] // a sight is never refused for its marks: they are told again with the next
  }
  return {
    chatId: given.chatId.slice(0, 64),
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

/**
 * What the person has in sight on the app, told for Claude: with their marks not sent yet, what they sent last, how the
 * app's servers are doing, and its problems.
 */
export function tellAppSight(sight: AppSight, run: AppRunView | null, asking: string | null, sent: Sent | null = null): string {
  const whose = asking === null || asking === sight.chatId ? 'its app' : `the app of another chat (${sight.chatId}), not yours`
  const page = sight.path === '' ? '' : ` at ${sight.path}${sight.title === '' ? '' : ` ("${sight.title}")`}`
  const lines = [`The person has ${whose} open on the workbench, ${sight.server === '' ? 'its first server' : `the server ${sight.server}`}${page}.`]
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
  if (sight.marks.length > 0) {
    lines.push('Marked up on the page, not sent yet (they come to you as a message when the person sends them):', ...sight.marks.map((mark) => `  ${markLine(mark)}`))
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
    tell: (sight, asking) => tellAppSight(sight, apps.running(sight.chatId), asking ?? null, apps.markups?.last(asking ?? sight.chatId) ?? null),
    ask(asking, asked) {
      if (asked.mark === undefined) return null
      const n = Number(asked.mark)
      if (!Number.isInteger(n) || n < 1) throw new UserError('mark is the number of a mark the person sent: 1 and on')
      const found = asking === null ? null : (apps.markups?.find(asking, n) ?? null)
      return found === null
        ? `The person sent no mark ${n} from this chat's app lately. The hub keeps their last five messages of marks, until it restarts; the message itself has each mark's line.`
        : tellMark(found.sent, found.mark)
    },
    async show(projectPath, chatId, asked, open) {
      const path = asked.path === undefined ? null : asked.path
      if (path !== null && (typeof path !== 'string' || !path.startsWith('/'))) throw new UserError('path is a page of the app, from its root: /settings')
      const selector = asked.selector === undefined ? null : asked.selector
      if (selector !== null && (typeof selector !== 'string' || selector.trim() === '')) throw new UserError('selector is a CSS selector of the element to outline')
      const options = readOptions(asked.options)
      const marks = readClaudeMarks(asked.marks)
      const restart = asked.restart === true
      const view = await apps.startKnown(projectPath, chatId, restart)
      const show: AppShow = {
        chatId,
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
      const closed = open ? '' : '\nThe app is not open now: the person sees this when they open it from your message.'
      return { text: `Shown on the app: ${what.length === 0 ? 'the app' : what.join('; ')}.${state}${slot}${closed}`, show }
    },
  }
}
