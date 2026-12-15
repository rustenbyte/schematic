import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { access, constants, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './chats.ts'
import type { Config } from './config.ts'
import type { ScanRun, Store } from './store.ts'

const run = promisify(execFile)

/** The lines of a scan's output that are kept, and sent while it runs. */
const OUTPUT_LINES = 300
/** How often a running scan's output reaches the app. */
const OUTPUT_EVERY_MS = 400
/** What the engine may take to build a sheet the first time it is asked for: a large project resolves every call. */
const ASK_TIMEOUT_MS = 5 * 60_000
const ENGINE_START_MS = 30_000

/** Files whose change can change the map: code, and the manifests that say how it is built. */
const CODE = /\.(py|pyi|ts|tsx|mts|cts|js|mjs|cjs|html|rs)$|(^|\/)(pyproject\.toml|Cargo\.toml|Cargo\.lock|angular\.json|package\.json|tsconfig[\w.-]*\.json)$/
/** How many changed files a map's view names. */
const CHANGED_NAMED = 12

/** A project's map as the app sees it. */
export type MapView = {
  /** Whether schematic is set up in this hub; `reason` says why not. */
  enabled: boolean
  reason?: string
  packages: string[]
  /** The scan running now, or the last one. */
  scan: ScanRun | null
  /** When the map the sheets show was written; null before the first scan. */
  scannedAt: number | null
  /** Code changed since then: how many files, and the first of them. */
  changed: { count: number; files: string[] }
}

export type MapEvent = { kind: 'map'; projectPath: string; map: MapView }

export const LEVELS = ['context', 'container', 'component', 'code'] as const

/** An element of the sheets, as the engine names it. */
export type Element = { id: string; title: string; kind: string; path: string }

/** What a chat's Claude shows the person on a project's map: a sheet, and the parts and wires lit on it. */
export type MapShow = {
  chatId: string
  /** The state of the code the sheet is drawn from. */
  state: string
  sheet: string
  level: string
  parts: string[]
  wires: [string, string][]
  /** What Claude says about it, shown with it. */
  note: string
  /** Each element shown, by its id, to name it where the show is told. */
  elements: Element[]
  at: number
}

export type ShowEvent = { kind: 'show'; projectPath: string; show: MapShow }

/** What the person has in sight on a project's map, as the app last told the hub. */
export type MapSight = {
  state: string
  base: string | null
  sheet: string
  sheetTitle: string
  level: string
  /** The part chosen, or the two ends of the wire chosen. */
  selected: Element[]
  /** The parts the sheet draws, the first of them. */
  parts: Element[]
  flow: string | null
  at: number
}

/** What Claude asks to show: names as the engine reads them (ids, files, classes, functions). */
export type ShowRequest = { sheet?: string; level?: string; parts?: string[]; wires?: { from: string; to: string }[]; note?: string }

type Pointing = { sheet: string; level: string; found: (Element & { name: string })[]; unknown: { name: string; candidates: string[] }[] }

const SHOWN_NAMES = 40
const SIGHT_PARTS = 120

/** What the engine answered: its status and its JSON, as it sent them. */
export type EngineReply = { status: number; body: Buffer }

/**
 * schematic in the hub: one engine answers the sheets of every project, and each project's scan runs as a job.
 *
 * The engine is `schematic engine`, on a Unix socket in the hub's private run folder. It starts when it is first asked
 * and stops with the hub: it ends when its standard input closes. A scan is `schematic scan` in the project's folder;
 * one runs per project at a time, and its output reaches the app as it goes.
 */
export class Maps extends EventEmitter<{ map: [MapEvent]; show: [ShowEvent] }> {
  private readonly store: Store
  private readonly config: Config
  readonly socketPath: string
  private engine: { child: ChildProcess; ready: Promise<void> } | undefined
  private readonly scans = new Map<string, { child: ChildProcess; run: ScanRun; timer?: ReturnType<typeof setTimeout> }>()
  /** What the person has in sight on each project's map, by the project's folder; none while no map is open. */
  private readonly sights = new Map<string, MapSight>()

  constructor(store: Store, config: Config) {
    super()
    this.store = store
    this.config = config
    this.socketPath = join(config.dataDir, 'run', 'schematic.sock')
    store.endInterruptedScans(Date.now())
  }

  /** Why schematic cannot run here, or undefined when it can. */
  async unavailable(): Promise<string | undefined> {
    const bin = this.config.schematicBin
    if (bin === '') return 'schematic is turned off in config.json (schematicBin is empty)'
    try {
      await access(bin, constants.X_OK)
      return undefined
    } catch {
      return `schematic is not installed at ${bin}: run \`uv sync\` in schematic/ of this repository`
    }
  }

  async view(projectPath: string): Promise<MapView> {
    const record = this.store.map(projectPath)
    const running = this.scans.get(projectPath)?.run
    const reason = await this.unavailable()
    const base: MapView = { enabled: reason === undefined, packages: record.packages, scan: running ?? record.lastScan, scannedAt: null, changed: { count: 0, files: [] } }
    if (reason !== undefined) return { ...base, reason }
    const kept = await this.ask(projectPath, 'results').catch(() => undefined)
    const scannedAt = kept?.status === 200 ? (JSON.parse(kept.body.toString('utf8')) as { scanned_at: number | null }).scanned_at : null
    return { ...base, scannedAt, changed: scannedAt === null ? base.changed : await changedSince(projectPath, scannedAt) }
  }

  /** Sets what the project's scans are given as `--package`; an empty list lets schematic find the packages. */
  async setPackages(projectPath: string, packages: string[]): Promise<MapView> {
    const cleaned = packages.map((name) => name.trim()).filter((name) => name !== '')
    for (const name of cleaned) {
      if (name.startsWith('-') || name.includes('\0')) throw new UserError(`not a package: ${name}`)
    }
    this.store.saveMap({ ...this.store.map(projectPath), packages: cleaned })
    return this.announce(projectPath)
  }

  /** Starts a scan of the project; the app hears its output and its end. */
  async scan(projectPath: string): Promise<MapView> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    if (this.scans.has(projectPath)) throw new UserError('a scan of this project is already running')
    const record = this.store.map(projectPath)
    const args = ['--project', projectPath, 'scan', ...record.packages.flatMap((name) => ['--package', name])]
    // In a group of its own, so that stopping it also stops what it started (mypy, node, rust-analyzer).
    const child = spawn(this.config.schematicBin, args, { cwd: projectPath, env: scanEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const job: { child: ChildProcess; run: ScanRun; timer?: ReturnType<typeof setTimeout> } = {
      child,
      run: { startedAt: Date.now(), finishedAt: null, ok: null, output: [] },
    }
    this.scans.set(projectPath, job)
    this.store.saveMap({ ...record, lastScan: job.run })
    let partial = ''
    const take = (chunk: Buffer) => {
      const lines = (partial + chunk.toString('utf8')).split(/\r?\n/)
      partial = lines.pop() ?? ''
      job.run = { ...job.run, output: [...job.run.output, ...lines].slice(-OUTPUT_LINES) }
      job.timer ??= setTimeout(() => {
        job.timer = undefined
        if (this.scans.get(projectPath) === job) void this.announce(projectPath)
      }, OUTPUT_EVERY_MS)
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    const finish = (ok: boolean, last?: string) => {
      if (this.scans.get(projectPath) !== job) return
      clearTimeout(job.timer)
      const output = [...job.run.output, ...(partial ? [partial] : []), ...(last ? [last] : [])].slice(-OUTPUT_LINES)
      job.run = { ...job.run, output, finishedAt: Date.now(), ok }
      this.scans.delete(projectPath)
      this.store.saveMap({ ...this.store.map(projectPath), lastScan: job.run })
      void this.announce(projectPath)
    }
    child.on('error', (error) => finish(false, `schematic did not start: ${error.message}`))
    child.on('close', (code, signal) => finish(code === 0, signal ? `stopped (${signal})` : undefined))
    return this.announce(projectPath)
  }

  /**
   * Shows the person what a chat's Claude names, on the project's map: the engine places the names on the sheet that
   * holds them all, the app opens that sheet and lights them. What is said back tells Claude what it showed, and
   * what it named that the map does not have.
   */
  async show(projectPath: string, chatId: string, asked: ShowRequest): Promise<{ text: string; show: MapShow | null }> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    const parts = names(asked.parts, 'parts')
    const wires = (Array.isArray(asked.wires) ? asked.wires : []).slice(0, SHOWN_NAMES).map((wire) => {
      if (typeof wire?.from !== 'string' || typeof wire.to !== 'string') throw new UserError('each wire is { from, to }')
      return wire
    })
    if (asked.level !== undefined && !LEVELS.includes(asked.level as (typeof LEVELS)[number])) {
      throw new UserError(`level is one of ${LEVELS.join(', ')}`)
    }
    if (parts.length === 0 && wires.length === 0 && asked.sheet === undefined) throw new UserError('name a sheet, parts or wires to show')
    const state = await this.current(projectPath)
    const query = new URLSearchParams()
    for (const name of [...parts, ...wires.flatMap((wire) => [wire.from, wire.to])]) query.append('name', name)
    if (typeof asked.sheet === 'string' && asked.sheet !== '') query.set('sheet', asked.sheet)
    if (asked.level !== undefined) query.set('level', asked.level)
    const pointing = await this.engineJson<Pointing>(projectPath, `states/${encodeURIComponent(state)}/point`, query)
    const named = new Map(pointing.found.map((found) => [found.name, found]))
    const shownParts = [...new Set(parts.flatMap((name) => named.get(name)?.id ?? []))]
    const shownWires = wires.flatMap((wire): [string, string][] => {
      const from = named.get(wire.from)?.id
      const to = named.get(wire.to)?.id
      return from === undefined || to === undefined ? [] : [[from, to]]
    })
    const unknown = pointing.unknown.map(({ name, candidates }) =>
      candidates.length === 0 ? `\`${name}\`` : `\`${name}\` (did you mean ${candidates.map((found) => `\`${found}\``).join(', ')}?)`,
    )
    const missing = unknown.length === 0 ? '' : `\nNot on the map: ${unknown.join('; ')}.`
    if (shownParts.length === 0 && shownWires.length === 0 && asked.sheet === undefined) {
      return { text: `Nothing was shown.${missing}`, show: null }
    }
    const elements = [...new Map(pointing.found.map(({ name: _name, ...element }) => [element.id, element])).values()]
    const show: MapShow = {
      chatId,
      state,
      sheet: pointing.sheet,
      level: pointing.level,
      parts: shownParts,
      wires: shownWires,
      note: typeof asked.note === 'string' ? asked.note.slice(0, 500) : '',
      elements,
      at: Date.now(),
    }
    this.emit('show', { kind: 'show', projectPath, show })
    const title = new Map(elements.map((element) => [element.id, element.title]))
    const lit = [
      ...shownParts.map((id) => `${title.get(id)} (\`${id}\`)`),
      ...shownWires.map(([from, to]) => `the wire ${title.get(from)} → ${title.get(to)}`),
    ]
    const open = this.sights.has(projectPath)
      ? ''
      : '\nThe map is not open now: the person sees this when they open it from your message.'
    return {
      text: `Shown on the map: the sheet \`${pointing.sheet}\` at the ${pointing.level} level${lit.length > 0 ? `, with ${lit.join(', ')} lit` : ''}.${missing}${open}`,
      show,
    }
  }

  /** Keeps what the person has in sight on the project's map; null when they leave it. */
  setSight(projectPath: string, sight: MapSight | null): void {
    if (sight === null) this.sights.delete(projectPath)
    else this.sights.set(projectPath, { ...sight, parts: sight.parts.slice(0, SIGHT_PARTS), at: Date.now() })
  }

  /** What the person has in sight on the project's map, told for Claude. */
  sight(projectPath: string): { text: string; sight: MapSight | null } {
    const sight = this.sights.get(projectPath)
    if (sight === undefined) {
      return { text: 'The person does not have the map open. Show them something on it with map_show.', sight: null }
    }
    const element = (found: Element) => `${found.title} (\`${found.id}\`, ${found.kind}${found.path ? `, ${found.path}` : ''})`
    const selected =
      sight.selected.length === 0
        ? 'Nothing is selected.'
        : sight.selected.length === 1
          ? `Selected: ${element(sight.selected[0] as Element)}.`
          : `Selected: the wire ${sight.selected.map(element).join(' → ')}.`
    const lines = [
      `The person is looking at the sheet \`${sight.sheet}\` (${sight.sheetTitle}) at the ${sight.level} level, drawn from ${sight.state}${sight.base === null ? '' : `, compared with ${sight.base}`}.`,
      selected,
      ...(sight.flow === null ? [] : [`The recorded flow of the test ${sight.flow} is drawn on it.`]),
      `On the sheet: ${sight.parts.map((found) => `${found.title} (\`${found.id}\`)`).join(', ')}.`,
    ]
    return { text: lines.join('\n'), sight }
  }

  /** The state the engine draws by default: the working tree, or the last commit scanned. */
  private async current(projectPath: string): Promise<string> {
    return (await this.engineJson<{ current: string }>(projectPath, 'states', new URLSearchParams())).current
  }

  /** The engine's JSON for a path; what it refuses, with its reason, as the person's error. */
  private async engineJson<T>(projectPath: string, path: string, query: URLSearchParams): Promise<T> {
    const reply = await this.ask(projectPath, path, query.toString())
    const body = JSON.parse(reply.body.toString('utf8') || '{}') as T & { detail?: unknown }
    if (reply.status !== 200) throw new UserError(typeof body.detail === 'string' ? body.detail : `schematic answered ${reply.status}`)
    return body
  }

  /** Stops the project's running scan, with what it started. */
  stopScan(projectPath: string): void {
    const job = this.scans.get(projectPath)
    if (job === undefined) throw new UserError('no scan of this project is running')
    killGroup(job.child)
  }

  /**
   * Asks the engine for `path` (a path `schematic.api` answers) for one project, starting the engine
   * first if it is not running. `search` is passed on, with the project added.
   */
  async ask(projectPath: string, path: string, search = ''): Promise<EngineReply> {
    const query = new URLSearchParams(search)
    query.delete('project')
    query.set('project', projectPath)
    const target = `/${path}?${query.toString()}`
    try {
      return await this.send(target)
    } catch (error) {
      // An engine that ended since it was last asked starts again, once.
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ECONNREFUSED' && code !== 'ENOENT') throw error
      this.stopEngine()
      return this.send(target)
    }
  }

  private async send(target: string): Promise<EngineReply> {
    await this.startEngine()
    return new Promise((resolve, reject) => {
      const sent = request({ socketPath: this.socketPath, path: target, method: 'GET', timeout: ASK_TIMEOUT_MS }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 502, body: Buffer.concat(chunks) }))
        response.on('error', reject)
      })
      sent.on('timeout', () => sent.destroy(new Error('schematic took too long to answer')))
      sent.on('error', reject)
      sent.end()
    })
  }

  private startEngine(): Promise<void> {
    if (this.engine !== undefined) return this.engine.ready
    const child = spawn(this.config.schematicBin, ['engine', '--socket', this.socketPath, '--until-eof'], {
      env: scanEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let said = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-4000)
      process.stderr.write(`schematic engine: ${chunk.toString('utf8')}`)
    })
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('schematic engine did not start')), ENGINE_START_MS)
      child.stdout?.once('data', () => {
        clearTimeout(timer)
        resolve()
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(new Error(`schematic engine did not start: ${error.message}`))
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`schematic engine stopped (${code ?? 'signal'}): ${said.trim().split('\n').at(-1) ?? ''}`))
      })
    })
    child.once('exit', () => {
      if (this.engine?.child === child) this.engine = undefined
    })
    // A failed start is not kept: the next request tries again.
    ready.catch(() => {
      if (this.engine?.child === child) this.engine = undefined
    })
    this.engine = { child, ready }
    return ready
  }

  private stopEngine(): void {
    const engine = this.engine
    this.engine = undefined
    if (engine === undefined) return
    engine.child.stdin?.end()
    engine.child.kill('SIGTERM')
  }

  private async announce(projectPath: string): Promise<MapView> {
    const map = await this.view(projectPath)
    this.emit('map', { kind: 'map', projectPath, map })
    return map
  }

  close(): void {
    for (const job of this.scans.values()) killGroup(job.child)
    this.stopEngine()
  }
}

/** A sight as the app sends it, checked. */
export function readSight(given: Record<string, unknown>): MapSight {
  const line = (key: string, limit = 400): string => {
    const found = given[key]
    if (typeof found !== 'string') throw new UserError(`${key} must be text`)
    return found.slice(0, limit)
  }
  const elements = (key: string, limit: number): Element[] => {
    const found = given[key]
    if (!Array.isArray(found)) throw new UserError(`${key} must be a list`)
    return found.slice(0, limit).map((item: unknown) => {
      const element = (item ?? {}) as Record<string, unknown>
      const field = (name: string) => (typeof element[name] === 'string' ? (element[name] as string).slice(0, 400) : '')
      return { id: field('id'), title: field('title'), kind: field('kind'), path: field('path') }
    })
  }
  return {
    state: line('state'),
    base: typeof given.base === 'string' ? given.base.slice(0, 400) : null,
    sheet: line('sheet'),
    sheetTitle: line('sheetTitle'),
    level: line('level', 20),
    selected: elements('selected', 2),
    parts: elements('parts', SIGHT_PARTS),
    flow: typeof given.flow === 'string' ? given.flow.slice(0, 400) : null,
    at: Date.now(),
  }
}

function names(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string')) throw new UserError(`${what} is a list of names`)
  return [...new Set((value as string[]).map((name) => name.trim()).filter((name) => name !== ''))].slice(0, SHOWN_NAMES)
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
}

/**
 * What a scan runs with: the hub's own environment, with the Node.js that runs the hub and the Rust toolchain on the
 * PATH. Under launchd the PATH is short, and the probes need `node`, and `rustup`'s rust-analyzer for a crate.
 */
export function scanEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const path = (env.PATH ?? '').split(delimiter).filter((part) => part !== '')
  for (const wanted of [dirname(process.execPath), join(homedir(), '.cargo', 'bin')]) {
    if (!path.includes(wanted)) path.push(wanted)
  }
  return { ...env, PATH: path.join(delimiter) }
}

/** The code files of a git project changed since `since` (ms): tracked ones, and new ones git does not ignore. */
export async function changedSince(projectPath: string, since: number): Promise<{ count: number; files: string[] }> {
  let listed: string
  try {
    listed = (await run('git', ['-C', projectPath, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 64 * 1024 * 1024 })).stdout
  } catch {
    return { count: 0, files: [] }
  }
  const code = [...new Set(listed.split('\0'))].filter((file) => file !== '' && CODE.test(file))
  const changed: { file: string; at: number }[] = []
  for (let start = 0; start < code.length; start += 256) {
    const found = await Promise.all(
      code.slice(start, start + 256).map(async (file) => {
        const info = await stat(join(projectPath, file)).catch(() => null)
        return info !== null && info.mtimeMs > since ? { file, at: info.mtimeMs } : null
      }),
    )
    for (const entry of found) if (entry !== null) changed.push(entry)
  }
  changed.sort((a, b) => b.at - a.at)
  return { count: changed.length, files: changed.slice(0, CHANGED_NAMED).map((entry) => entry.file) }
}

