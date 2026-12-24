import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Chats } from './chats.ts'
import type { Store } from './store.ts'

/**
 * schematic going live with its own accepted work. Accepting brings a project's folder up to the merge (accept.ts); where
 * that folder is the one this hub runs from, the hub then brings itself up to it as well: it builds the web app it
 * serves where the merge changed it (installing first where its lockfile changed), and restarts itself where the merge
 * changed its own code or the engine, for launchd to start it again (`ops/com.schematic.hub.plist`; on Windows
 * `ops\hub.ps1 run`, kept-windows.ts). A hub nothing keeps running is not restarted: the work's card says so. The plugin
 * needs neither: each chat loads it as it starts. Reload newest does the same for no work in particular (`refresh`):
 * what a hub that missed a work never took live (one older than this, one stopped meanwhile, a folder brought up to
 * date by hand) goes live with it.
 *
 * What runs is compared with the folder, not with the one merge: the commit the web app was built from (kept), and the
 * one this hub started at. So work merged meanwhile, or on GitHub, goes live with the next accepted work.
 */

const exec = promisify(execFile)

/** The commit the web app the hub serves was built from. */
const BUILT = 'live.web'
/** The work a restart was for, for the next hub to say it runs it. */
const RESTARTED = 'live.restart'
/** The launchd job the hub runs as (`ops/com.schematic.hub.plist`). */
const LABEL = 'com.schematic.hub'

/** How one step is run: the program, its arguments, the folder; it fails with what the program said. */
export type Runner = (program: string, args: readonly string[], cwd: string) => Promise<void>

/** How far schematic came with an accepted work: `work.live{workId, …}`. */
export type LiveState =
  | { state: 'building' }
  | { state: 'restarting'; built: boolean }
  | { state: 'live'; built: boolean; head: string }
  | { state: 'manual'; built: boolean; reason: string }
  | { state: 'failed'; error: string }

/** An accepted work going live: the chat whose card hears how far it came. */
type Work = { chatId: string; workId: string }

/** Whether launchd starts this hub again when it exits: its agent started it, not a shell or a chat. */
export function keptAlive(platform: NodeJS.Platform = process.platform, parent: number = process.ppid, env: NodeJS.ProcessEnv = process.env): boolean {
  // Whatever the hub starts inherits launchd's name for it: only the hub itself has launchd as its parent.
  return platform === 'darwin' && parent === 1 && env.XPC_SERVICE_NAME === LABEL
}

/** The last thing a program said when it failed, for the person. */
function said(error: unknown): string {
  const failed = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
  const text = [failed.stderr, failed.stdout].find((out) => typeof out === 'string' && out.trim() !== '') ?? String(failed.message ?? error)
  const lines = String(text)
    .split('\n')
    .map((found) => found.trim())
    .filter((found) => found !== '')
  return (lines.find((found) => /^(✘ )?\[?error\]?/i.test(found)) ?? lines.at(-1) ?? 'it failed').slice(0, 300)
}

const runProgram: Runner = async (program, args, cwd) => {
  // npm is a script on Windows, which only a shell starts; its arguments here are the hub's own.
  const windows = process.platform === 'win32' && program === 'npm'
  await exec(windows ? 'npm.cmd' : program, args, { cwd, timeout: 15 * 60_000, maxBuffer: 32 * 1024 * 1024, shell: windows, windowsHide: true, env: { ...process.env, CI: '1' } }).catch(
    (error: unknown) => {
      throw new Error(`${program} ${args[0] ?? ''}: ${said(error)}`)
    },
  )
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

export type LiveOptions = {
  /** The folder the hub runs from: schematic's own checkout. */
  repo: string
  /** Whether launchd starts the hub again when it exits (`keptAlive`), or on Windows `ops\hub.ps1` (`keptByScript`). */
  supervised: boolean
  /** Stops the hub, as a SIGTERM does. */
  restart: () => void
  run?: Runner
}

export class Live {
  private readonly store: Store
  private readonly chats: Chats
  private readonly repo: string
  private readonly supervised: boolean
  private readonly restart: () => void
  private readonly run: Runner
  /** The commit this hub started at; null where the folder is no git checkout. */
  private running: string | null = null
  /** One work goes live at a time. */
  private queue: Promise<void> = Promise.resolve()
  private stopping = false
  /** How many wait for what runs to be brought up, or have it brought up now. */
  private going = 0

  constructor(store: Store, chats: Chats, options: LiveOptions) {
    this.store = store
    this.chats = chats
    this.repo = real(options.repo)
    this.supervised = options.supervised
    this.restart = options.restart
    this.run = options.run ?? runProgram
  }

  /**
   * Notes the commit the hub started at. Started again for a work, it goes on with it: what was merged while it
   * restarted is built too, and the work's card hears that schematic runs it.
   */
  async open(): Promise<void> {
    this.running = await this.head().catch(() => null)
    const restarted = this.store.get(RESTARTED) ?? ''
    if (restarted === '') return
    this.store.set(RESTARTED, '')
    let work: { chatId?: unknown; workId?: unknown }
    try {
      work = JSON.parse(restarted) as typeof work
    } catch {
      return
    }
    if (typeof work.chatId === 'string' && typeof work.workId === 'string') void this.follow(work.chatId, work.workId)
  }

  /** Whether the hub runs from a git checkout, which it can be brought up to. */
  get checkout(): boolean {
    return this.running !== null
  }

  /** Whether what runs is being brought up to the folder now, which may restart the hub, or the hub is stopping for it. */
  get busy(): boolean {
    return this.going > 0 || this.stopping
  }

  /** Whether a project is the folder this hub runs from. */
  owns(projectPath: string): boolean {
    return this.running !== null && real(projectPath) === this.repo
  }

  /** Brings what runs up to the folder after a work of it was accepted; its card hears how far it came. */
  async follow(chatId: string, workId: string): Promise<void> {
    await this.bringUp({ chatId, workId })
  }

  /**
   * Reload newest: brings what runs up to the folder, for no work in particular. It answers once the web app is built:
   * `restarting` where the hub stops for launchd (ops\hub.ps1) to start it again, `live` where nothing of it changed,
   * `manual` where nothing starts it again, `failed` where a step failed.
   */
  refresh(): Promise<LiveState> {
    return this.bringUp(undefined)
  }

  /** One at a time: a work and Reload newest at once wait for each other, and the second finds nothing left to do. */
  private bringUp(work: Work | undefined): Promise<LiveState> {
    this.going++
    const next = this.queue.then(() => this.update(work)).finally(() => this.going--)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async update(work: Work | undefined): Promise<LiveState> {
    // A work's card hears each step; Reload newest hears the last, as the answer.
    const report = (state: LiveState): LiveState => {
      if (work !== undefined) this.report(work.chatId, work.workId, state)
      return state
    }
    // The hub is stopping for launchd to start it again: a work accepted meanwhile goes live with the next one.
    if (this.stopping) return { state: 'restarting', built: false }
    try {
      const head = await this.head()
      const sinceBuilt = await this.changed(this.store.get(BUILT))
      const sinceStart = await this.changed(this.running)
      const web = join(this.repo, 'web')
      // A folder never built here, or one whose web app changed: everything under web/ but its tests.
      const build = sinceBuilt === null || sinceBuilt.some((path) => path.startsWith('web/') && !path.endsWith('.spec.ts'))
      const install = build && (!existsSync(join(web, 'node_modules')) || (sinceBuilt ?? []).includes('web/package-lock.json'))
      const sync = (sinceStart ?? []).some((path) => path === 'schematic/pyproject.toml' || path === 'schematic/uv.lock')
      // The engine is the hub's own child: it starts again with it.
      const restart = sync || sinceStart === null || sinceStart.some((path) => (path.startsWith('hub/src/') && !path.endsWith('.test.ts')) || path.startsWith('schematic/src/'))

      if (build) {
        report({ state: 'building' })
        if (install) await this.run('npm', ['ci', '--no-audit', '--no-fund'], web)
        await this.buildWeb(web)
        this.store.set(BUILT, head)
      }
      if (sync) await this.run('uv', ['sync', '--no-dev', '--inexact'], join(this.repo, 'schematic'))
      if (!restart) {
        this.running = head
        return report({ state: 'live', built: build, head })
      }
      if (!this.supervised) {
        const reason =
          process.platform === 'win32'
            ? 'ops\\hub.ps1 does not keep this hub running, so restart it with ops\\hub.ps1 restart'
            : 'the hub runs without launchd here, so restart it yourself'
        return report({ state: 'manual', built: build, reason })
      }
      this.stopping = true
      // The next hub tells the work's card it runs it; Reload newest waits for that hub itself.
      if (work !== undefined) this.store.set(RESTARTED, JSON.stringify(work))
      const restarting = report({ state: 'restarting', built: build })
      // The card, or Reload newest, hears it first; launchd (ops\hub.ps1) starts the hub again.
      setTimeout(() => this.restart(), 300).unref()
      return restarting
    } catch (error) {
      return report({ state: 'failed', error: (error as Error).message })
    }
  }

  /**
   * Builds the web app beside the one served, and puts it in its place once whole: a build that fails leaves the app
   * served as it was (Angular empties its output folder first).
   */
  private async buildWeb(web: string): Promise<void> {
    const dist = join(web, 'dist')
    const next = join(dist, '.next')
    const old = join(dist, '.previous')
    await rm(next, { recursive: true, force: true })
    await this.run('npm', ['run', 'build', '--', '--output-path=dist/.next'], web)
    if (!existsSync(join(next, 'browser', 'index.html'))) throw new Error('the web app built no index.html')
    await rm(old, { recursive: true, force: true })
    const served = join(dist, 'web')
    if (existsSync(served)) await rename(served, old)
    await rename(next, served)
    await rm(old, { recursive: true, force: true })
  }

  private async head(): Promise<string> {
    return (await this.git(['rev-parse', 'HEAD'])).trim()
  }

  /** The files changed between a commit and the folder's; null where the commit is not known there. */
  private async changed(from: string | null | undefined): Promise<string[] | null> {
    if (from === null || from === undefined || from === '') return null
    try {
      return (await this.git(['diff', '--name-only', '-z', from, 'HEAD'])).split('\0').filter(Boolean)
    } catch {
      return null
    }
  }

  private async git(args: readonly string[]): Promise<string> {
    const { stdout } = await exec('git', ['-C', this.repo, ...args], { timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    return stdout
  }

  private report(chatId: string, workId: string, state: LiveState): void {
    try {
      this.chats.addEvent(chatId, 'work.live', { workId, ...state })
      this.chats.touch(chatId)
    } catch {
      // The chat is gone.
    }
  }
}
