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

/** What the engine answered: its status and its JSON, as it sent them. */
export type EngineReply = { status: number; body: Buffer }

/**
 * schematic in the hub: one engine answers the sheets of every project, and each project's scan runs as a job.
 *
 * The engine is `schematic engine`, on a Unix socket in the hub's private run folder. It starts when it is first asked
 * and stops with the hub: it ends when its standard input closes. A scan is `schematic scan` in the project's folder;
 * one runs per project at a time, and its output reaches the app as it goes.
 */
export class Maps extends EventEmitter<{ map: [MapEvent] }> {
  private readonly store: Store
  private readonly config: Config
  readonly socketPath: string
  private engine: { child: ChildProcess; ready: Promise<void> } | undefined
  private readonly scans = new Map<string, { child: ChildProcess; run: ScanRun; timer?: ReturnType<typeof setTimeout> }>()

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

  /** Stops the project's running scan, with what it started. */
  stopScan(projectPath: string): void {
    const job = this.scans.get(projectPath)
    if (job === undefined) throw new UserError('no scan of this project is running')
    killGroup(job.child)
  }

  /**
   * Asks the engine for `path` (what `schematic serve` answers below `/api/`) for one project, starting the engine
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

