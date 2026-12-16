import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { access, constants, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './chats.ts'
import { commandOf, endTree, OWN_GROUP } from './command.ts'
import type { Config } from './config.ts'
import type { ScanRun, Store } from './store.ts'
import type { Surface } from './surfaces.ts'

const run = promisify(execFile)

/** The lines of a scan's output that are kept, and sent while it runs. */
const OUTPUT_LINES = 300
/** How often a running scan's output reaches the app. */
const OUTPUT_EVERY_MS = 400
/** What the engine may take to build a sheet the first time it is asked for: a large project resolves every call. */
const ASK_TIMEOUT_MS = 5 * 60_000
const ENGINE_START_MS = 30_000
/** The most a scan of one commit may take. */
const COMMIT_SCAN_MS = 15 * 60_000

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
  /** Each element shown, by its id, to name it where the show is told; a planned one too. */
  elements: Element[]
  /** What Claude's plan would add, change and remove, placed on the sheets; null for a plain show. */
  proposal: Proposal | null
  at: number
}

/**
 * A plan placed on the sheets by the engine (`schematic.proposals.Proposal`): the parts it adds, with the ids a scan
 * would give them, the scanned parts it changes and removes, the functions it touches and the calls.
 */
export type Proposal = {
  added: { name: string; id: string; title: string; kind: string; holder: string; path: string }[]
  changed: string[]
  removed: string[]
  members: { part: string; name: string; status: string }[]
  calls: { source: string; source_method: string; target: string; target_method: string; status: string }[]
}

/** Something a plan adds, as Claude names it: its name, and the folder, file or class it goes in. */
export type Addition = { name: string; in: string; kind?: string }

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

/**
 * What Claude asks to show: names as the engine reads them (ids, files, classes, functions). `added`, `changed`,
 * `removed` and a wire's `status` propose what a plan would do: the sheet is drawn with it, as a comparison.
 */
export type ShowRequest = {
  sheet?: string
  level?: string
  parts?: string[]
  wires?: { from: string; to: string; status?: string }[]
  note?: string
  added?: Addition[]
  changed?: string[]
  removed?: string[]
}

type Unknown = { name: string; candidates: string[] }
type Pointing = { sheet: string; level: string; found: (Element & { name: string })[]; unknown: Unknown[] }
type Planning = Pointing & { proposal: Proposal }

const KINDS = ['folder', 'file', 'class', 'function']
const STATUSES = ['added', 'changed', 'removed']
/** How long a show waits for the scan it starts when the code changed since the last one. */
const SCAN_WAIT_MS = 150_000

const SHOWN_NAMES = 40
const SIGHT_PARTS = 120

/** A scan running: its process, its run as the app sees it, and its end. */
type ScanJob = { child: ChildProcess; run: ScanRun; timer?: ReturnType<typeof setTimeout>; done: Promise<ScanRun>; finished: (run: ScanRun) => void; stopped?: true }

/** What the engine answered: its status and its JSON, as it sent them. */
export type EngineReply = { status: number; body: Buffer }

/** A folder's sheet in a comparison of two states: whether it is new, gone or changed, and how many of its parts changed. */
export type SheetChanges = { id: string; title: string; parent: string | null; status: 'same' | 'added' | 'removed' | 'changed'; changes: number }
/** Two states of the code compared, sheet by sheet, as the engine answers `compare/<base>/<head>`. */
export type ComparisonIndex = { base: string; head: string; top: string; sheets: SheetChanges[] }


/**
 * schematic in the hub: one engine answers the sheets of every project, and each project's scan runs as a job.
 *
 * The engine is `schematic engine`, on a Unix socket in the hub's private run folder (on Windows, which has none, on a
 * port of 127.0.0.1, to a token). It starts when it is first asked
 * and stops with the hub: it ends when its standard input closes. A scan is `schematic scan` in the project's folder;
 * one runs per project at a time, and its output reaches the app as it goes.
 */
export class Maps extends EventEmitter<{ map: [MapEvent] }> {
  private readonly store: Store
  private readonly config: Config
  readonly socketPath: string
  /** On Windows, where the engine has no socket: the port it listens on, and the token its requests carry. */
  private loopback: { port: number; token: string } | undefined
  private engine: { child: ChildProcess; ready: Promise<void> } | undefined
  private readonly scans = new Map<string, ScanJob>()
  /** The scans of commits for comparisons, by project: the last one asked for, which runs after those before it. */
  private readonly commitScans = new Map<string, Promise<void>>()
  private readonly commitJobs = new Set<ChildProcess>()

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
    const child = spawn(...commandOf(this.config.schematicBin, args), { cwd: projectPath, env: schematicEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], detached: OWN_GROUP, windowsHide: true })
    const ended = Promise.withResolvers<ScanRun>()
    const job: ScanJob = {
      child,
      run: { startedAt: Date.now(), finishedAt: null, ok: null, output: [] },
      done: ended.promise,
      finished: ended.resolve,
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
      job.finished(job.run)
      void this.announce(projectPath)
    }
    child.on('error', (error) => finish(false, `schematic did not start: ${error.message}`))
    child.on('close', (code, signal) => {
      // Windows ends a scan's programs without a signal to name: one the person stopped is said to be, all the same.
      const by = signal ?? (process.platform === 'win32' && job.stopped ? 'SIGTERM' : null)
      finish(code === 0, by ? `stopped (${by})` : undefined)
    })
    return this.announce(projectPath)
  }

  /**
   * Shows the person what a chat's Claude names, on the project's map: the engine places the names on the sheet that
   * holds them all, the app opens that sheet and lights them. What is said back tells Claude what it showed, and
   * what it named that the schema does not have, and whether the person has it open to see it.
   */
  async show(projectPath: string, chatId: string, asked: ShowRequest, open: boolean): Promise<{ text: string; show: MapShow | null }> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    const parts = names(asked.parts, 'parts')
    const wires = (Array.isArray(asked.wires) ? asked.wires : []).slice(0, SHOWN_NAMES).map((wire) => {
      if (typeof wire?.from !== 'string' || typeof wire.to !== 'string') throw new UserError('each wire is { from, to }')
      if (wire.status !== undefined && !STATUSES.includes(wire.status)) throw new UserError(`a wire's status is one of ${STATUSES.join(', ')}`)
      return wire
    })
    if (asked.level !== undefined && !LEVELS.includes(asked.level as (typeof LEVELS)[number])) {
      throw new UserError(`level is one of ${LEVELS.join(', ')}`)
    }
    const lit = wires.filter((wire) => wire.status === undefined)
    const plan = {
      added: additions(asked.added),
      changed: names(asked.changed, 'changed'),
      removed: names(asked.removed, 'removed'),
      wires: wires.filter((wire) => wire.status !== undefined),
    }
    const proposing = plan.added.length + plan.changed.length + plan.removed.length + plan.wires.length > 0
    if (!proposing && parts.length === 0 && lit.length === 0 && asked.sheet === undefined) {
      throw new UserError('name a sheet, parts or wires to show, or what a plan adds, changes or removes')
    }
    // A proposal is drawn on the code as it is now: on a map scanned since it last changed.
    const fresh = proposing ? await this.fresh(projectPath) : ''
    const state = await this.current(projectPath)
    const where = new URLSearchParams()
    if (typeof asked.sheet === 'string' && asked.sheet !== '') where.set('sheet', asked.sheet)
    if (asked.level !== undefined) where.set('level', asked.level)
    let planning: Planning | null = null
    if (proposing) {
      const query = new URLSearchParams(where)
      query.set(
        'proposal',
        JSON.stringify({
          added: plan.added.map((addition) => ({ name: addition.name, into: addition.in, ...(addition.kind === undefined ? {} : { kind: addition.kind }) })),
          changed: plan.changed,
          removed: plan.removed,
          wires: plan.wires.map((wire) => ({ source: wire.from, target: wire.to, status: wire.status })),
        }),
      )
      planning = await this.engineJson<Planning>(projectPath, `states/${encodeURIComponent(state)}/plan`, query)
      // What is lit is found on the sheet the plan is drawn on.
      where.set('sheet', planning.sheet)
      where.set('level', planning.level)
    }
    const named = [...parts, ...lit.flatMap((wire) => [wire.from, wire.to])]
    const pointing =
      planning !== null && named.length === 0
        ? { sheet: planning.sheet, level: planning.level, found: [], unknown: [] }
        : await this.engineJson<Pointing>(projectPath, `states/${encodeURIComponent(state)}/point`, withNames(where, named))
    const found = new Map(pointing.found.map((element) => [element.name, element]))
    const shownParts = [...new Set(parts.flatMap((name) => found.get(name)?.id ?? []))]
    const shownWires = lit.flatMap((wire): [string, string][] => {
      const from = found.get(wire.from)?.id
      const to = found.get(wire.to)?.id
      return from === undefined || to === undefined ? [] : [[from, to]]
    })
    const unknown = [...(planning?.unknown ?? []), ...pointing.unknown].map(({ name, candidates }) =>
      candidates.length === 0 ? `\`${name}\`` : `\`${name}\` (did you mean ${candidates.map((one) => `\`${one}\``).join(', ')}?)`,
    )
    const missing = unknown.length === 0 ? '' : `\nNot on the schema: ${unknown.join('; ')}.`
    const proposal = planning?.proposal ?? null
    const proposed = proposal !== null && touches(proposal)
    if (!proposed && shownParts.length === 0 && shownWires.length === 0 && asked.sheet === undefined) {
      return { text: `Nothing was ${proposing ? 'proposed' : 'shown'}.${missing}${fresh}`, show: null }
    }
    const planned = (proposal?.added ?? []).map(({ id, title, kind, path }) => ({ id, title, kind, path }))
    const elements = [
      ...new Map([...pointing.found, ...(planning?.found ?? []), ...planned].map(({ id, title, kind, path }) => [id, { id, title, kind, path }])).values(),
    ]
    const show: MapShow = {
      chatId,
      state,
      sheet: pointing.sheet,
      level: pointing.level,
      parts: shownParts,
      wires: shownWires,
      note: typeof asked.note === 'string' ? asked.note.slice(0, 500) : '',
      elements,
      proposal: proposed ? proposal : null,
      at: Date.now(),
    }
    const title = new Map(elements.map((element) => [element.id, element.title]))
    const litText = [
      ...shownParts.map((id) => `${title.get(id)} (\`${id}\`)`),
      ...shownWires.map(([from, to]) => `the wire ${title.get(from)} → ${title.get(to)}`),
    ]
    const closed = open ? '' : '\nThe schema is not open now: the person sees this when they open it from your message.'
    const head = `the sheet \`${pointing.sheet}\` at the ${pointing.level} level${litText.length > 0 ? `, with ${litText.join(', ')} lit` : ''}`
    const said = show.proposal !== null ? `Proposed on the schema: ${head}, as the plan would change it: ${told(show.proposal, title)}.` : `Shown on the schema: ${head}.`
    return { text: `${said}${missing}${fresh}${closed}`, show }
  }

  /**
   * Scans the project again if its code changed since the map was scanned (or it never was), and waits for it a
   * while. What is said back tells Claude what the proposal is drawn on when that did not work.
   */
  private async fresh(projectPath: string): Promise<string> {
    const view = await this.view(projectPath)
    let job = this.scans.get(projectPath)
    if (job === undefined && view.scannedAt !== null && view.changed.count === 0) return ''
    try {
      if (job === undefined) {
        await this.scan(projectPath)
        job = this.scans.get(projectPath)
      }
    } catch (error) {
      return `\nThe code changed since the schema was scanned, and it could not be scanned again (${(error as Error).message}): drawn on the last scan.`
    }
    if (job === undefined) return ''
    const run = await Promise.race([job.done, new Promise<null>((resolve) => setTimeout(() => resolve(null), SCAN_WAIT_MS).unref())])
    if (run === null) return '\nThe schema is being scanned again, as the code changed, and that takes a while: drawn on the last scan. Show it again once the scan is done.'
    if (run.ok !== true) return '\nThe code changed since the schema was scanned, and scanning it again failed: drawn on the last scan.'
    return '\nThe code changed since the last scan: the schema was scanned again first.'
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

  /**
   * Two commits of the project compared on its map, as the gate shows a chat's work: each is scanned first unless the
   * engine has it already (scans of commits stay, so a base is scanned once for every branch made from it).
   */
  async compareCommits(projectPath: string, base: string, head: string): Promise<ComparisonIndex> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    await this.scanCommit(projectPath, base)
    await this.scanCommit(projectPath, head)
    return this.engineJson<ComparisonIndex>(projectPath, `compare/${base}/${head}`, new URLSearchParams())
  }

  /**
   * A commit of the project scanned for its schema unless the engine has it already, as a branch is looked at on the
   * project's page: its sheets are then the engine's state of that commit.
   */
  async scanRevision(projectPath: string, sha: string): Promise<void> {
    const reason = await this.unavailable()
    if (reason !== undefined) throw new UserError(reason)
    await this.scanCommit(projectPath, sha).catch((error: unknown) => {
      throw error instanceof UserError ? error : new UserError((error as Error).message)
    })
  }

  /** Whether the project's working tree is being scanned now. */
  scanning(projectPath: string): boolean {
    return this.scans.has(projectPath)
  }

  /** Scans a commit of the project unless the engine has it: one at a time for each project, after a running scan of its working tree. */
  private scanCommit(projectPath: string, sha: string): Promise<void> {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return Promise.reject(new UserError(`not a commit: ${sha}`))
    const before = this.commitScans.get(projectPath) ?? Promise.resolve()
    const scanned = before
      .catch(() => undefined)
      .then(async () => {
        await this.scans.get(projectPath)?.done
        const known = await this.engineJson<{ states: { id: string }[] }>(projectPath, 'states', new URLSearchParams()).catch(() => ({ states: [] }))
        if (!known.states.some((state) => state.id === sha)) await this.runCommitScan(projectPath, sha)
      })
    this.commitScans.set(projectPath, scanned)
    const forget = () => {
      if (this.commitScans.get(projectPath) === scanned) this.commitScans.delete(projectPath)
    }
    scanned.then(forget, forget)
    return scanned
  }

  /** `schematic scan --revision`: the commit's files as git has them, scanned apart from the working tree. */
  private runCommitScan(projectPath: string, sha: string): Promise<void> {
    const packages = this.store.map(projectPath).packages.flatMap((name) => ['--package', name])
    const args = ['--project', projectPath, 'scan', '--revision', sha, ...packages]
    return new Promise((resolve, reject) => {
      const child = spawn(...commandOf(this.config.schematicBin, args), { cwd: projectPath, env: schematicEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], detached: OWN_GROUP, windowsHide: true })
      this.commitJobs.add(child)
      let said = ''
      const take = (chunk: Buffer) => {
        said = (said + chunk.toString('utf8')).slice(-4000)
      }
      child.stdout?.on('data', take)
      child.stderr?.on('data', take)
      const timer = setTimeout(() => killGroup(child), COMMIT_SCAN_MS)
      child.on('error', (error) => {
        clearTimeout(timer)
        this.commitJobs.delete(child)
        reject(new Error(`schematic did not start: ${error.message}`))
      })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        this.commitJobs.delete(child)
        if (code === 0) return resolve()
        const last = said.trim().split('\n').at(-1) ?? ''
        reject(new Error(`the scan of ${sha.slice(0, 10)} failed${last ? `: ${last}` : signal ? ` (${signal})` : ''}`))
      })
    })
  }

  /** Stops the project's running scan, with what it started. */
  stopScan(projectPath: string): void {
    const job = this.scans.get(projectPath)
    if (job === undefined) throw new UserError('no scan of this project is running')
    job.stopped = true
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
      const sent = request({ ...this.engineAt(), path: target, method: 'GET', timeout: ASK_TIMEOUT_MS }, (response) => {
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

  /**
   * Where the engine is asked: on its Unix socket or, on Windows, which has none, at the port of 127.0.0.1 it said
   * it took, with the token it was started with.
   */
  private engineAt(): { socketPath: string } | { host: string; port: number; headers: Record<string, string> } {
    if (this.loopback === undefined) return { socketPath: this.socketPath }
    return { host: '127.0.0.1', port: this.loopback.port, headers: { 'x-engine-token': this.loopback.token } }
  }

  private startEngine(): Promise<void> {
    if (this.engine !== undefined) return this.engine.ready
    if (process.platform === 'win32') return this.startLoopbackEngine()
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

  /**
   * The engine on Windows: `schematic engine --tcp` takes a free port of 127.0.0.1 and says which in its first line.
   * Its token reaches it in its environment, and each request carries it.
   */
  private startLoopbackEngine(): Promise<void> {
    const token = randomBytes(24).toString('base64url')
    const [command, args] = commandOf(this.config.schematicBin, ['engine', '--tcp', '--until-eof'])
    const child = spawn(command, args, { env: { ...schematicEnvironment(), SCHEMATIC_ENGINE_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let said = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-4000)
      process.stderr.write(`schematic engine: ${chunk.toString('utf8')}`)
    })
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('schematic engine did not start')), ENGINE_START_MS)
      let line = ''
      const hear = (chunk: Buffer) => {
        line += chunk.toString('utf8')
        if (!line.includes('\n')) return
        child.stdout?.off('data', hear)
        clearTimeout(timer)
        const port = /^schematic engine on http:\/\/127\.0\.0\.1:(\d+) /.exec(line)?.[1]
        if (port === undefined) return reject(new Error(`schematic engine did not say where it listens: ${line.trim()}`))
        this.loopback = { port: Number(port), token }
        resolve()
      }
      child.stdout?.on('data', hear)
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
    for (const child of this.commitJobs) killGroup(child)
    this.stopEngine()
  }
}

/** The map as a surface of the workbench: Claude shows the person parts of it, and asks what they have in sight. */
export function mapSurface(maps: Maps): Surface<MapSight, MapShow> {
  return {
    name: 'map',
    title: 'the schema',
    readSight,
    tell: tellSight,
    show: (projectPath, chatId, asked, open) => maps.show(projectPath, chatId, asked as ShowRequest, open),
  }
}

/** What the person has in sight on the map, told for Claude. */
export function tellSight(sight: MapSight): string {
  const element = (found: Element) => `${found.title} (\`${found.id}\`, ${found.kind}${found.path ? `, ${found.path}` : ''})`
  const selected =
    sight.selected.length === 0
      ? 'Nothing is selected.'
      : sight.selected.length === 1
        ? `Selected: ${element(sight.selected[0] as Element)}.`
        : `Selected: the wire ${sight.selected.map(element).join(' → ')}.`
  return [
    `The person is looking at the sheet \`${sight.sheet}\` (${sight.sheetTitle}) at the ${sight.level} level, drawn from ${sight.state}${sight.base === null ? '' : `, compared with ${sight.base}`}.`,
    selected,
    ...(sight.flow === null ? [] : [`The recorded flow of the test ${sight.flow} is drawn on it.`]),
    `On the sheet: ${sight.parts.map((found) => `${found.title} (\`${found.id}\`)`).join(', ')}.`,
  ].join('\n')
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

/** What a plan adds, as Claude asked for it: each with a name and what it goes in. */
function additions(value: unknown): Addition[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new UserError('added is a list of { name, in, kind? }')
  return value.slice(0, SHOWN_NAMES).map((found: Partial<Addition> | null) => {
    if (typeof found?.name !== 'string' || found.name.trim() === '' || typeof found.in !== 'string' || found.in.trim() === '') {
      throw new UserError('each added is { name, in }: what it is called, and the folder, file or class it goes in')
    }
    if (found.kind !== undefined && !KINDS.includes(found.kind)) throw new UserError(`an added kind is one of ${KINDS.join(', ')}`)
    return { name: found.name.trim(), in: found.in.trim(), ...(found.kind === undefined ? {} : { kind: found.kind }) }
  })
}

/** Whether a placed plan touches anything at all. */
function touches(proposal: Proposal): boolean {
  return proposal.added.length + proposal.changed.length + proposal.removed.length + proposal.members.length + proposal.calls.length > 0
}

/** What a placed plan does, for Claude: each part added, changed and removed by name, and the calls counted. */
function told(proposal: Proposal, title: Map<string, string>): string {
  const name = (id: string) => `${title.get(id) ?? id} (\`${id}\`)`
  const members = (status: string) => proposal.members.filter((member) => member.status === status).map((member) => `${title.get(member.part) ?? member.part}.${member.name}()`)
  const groups: [string, string[]][] = [
    ['added', [...proposal.added.map((planned) => name(planned.id)), ...members('added')]],
    ['changed', [...proposal.changed.map(name), ...members('changed')]],
    ['removed', [...proposal.removed.map(name), ...members('removed')]],
  ]
  const calls = STATUSES.map((status) => [status, proposal.calls.filter((call) => call.status === status).length] as const).filter(([, count]) => count > 0)
  return [
    ...groups.filter(([, found]) => found.length > 0).map(([what, found]) => `${what} ${found.join(', ')}`),
    ...(calls.length > 0 ? [`calls ${calls.map(([status, count]) => `${count} ${status}`).join(', ')}`] : []),
  ].join('; ')
}

/** The query with the names to point at added. */
function withNames(query: URLSearchParams, named: string[]): URLSearchParams {
  const found = new URLSearchParams(query)
  for (const name of named) found.append('name', name)
  return found
}

function names(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string')) throw new UserError(`${what} is a list of names`)
  return [...new Set((value as string[]).map((name) => name.trim()).filter((name) => name !== ''))].slice(0, SHOWN_NAMES)
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  if (process.platform === 'win32') return endTree(child.pid)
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

/**
 * What schematic runs with: a scan's environment. On Windows without `PYTHONPATH` and `PYTHONHOME`: where a workplace
 * sets them for the whole machine, their packages come before the engine's own and before the scanned project's, and
 * neither starts.
 */
export function schematicEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const clean = scanEnvironment(env)
  if (platform !== 'win32') return clean
  for (const key of Object.keys(clean)) if (/^PYTHON(PATH|HOME)$/i.test(key)) delete clean[key]
  return clean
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

