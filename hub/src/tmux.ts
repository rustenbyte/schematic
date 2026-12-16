import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** A program for a session to run, where no shell runs a launcher: where, its arguments, and its own variables. */
export type Launch = {
  cwd: string
  argv: string[]
  /** These may hold a chat's secret: they reach the program in its environment, never on a command line. */
  env: Record<string, string>
}

/** The terminals the chats' claude processes run in: one named session each. */
export interface Terminal {
  /** Starts `/bin/sh <script>` detached in `cwd`, in a session called `name`. */
  start(name: string, cwd: string, script: string): Promise<void>
  /**
   * Starts the program itself, detached, in a session called `name`: only a terminal without `/bin/sh` has this
   * (Windows, conpty.ts), and it is then started with this and never with `start`.
   */
  launch?(name: string, launch: Launch): Promise<void>
  /** The names of the sessions that are running. */
  list(): Promise<string[]>
  kill(name: string): Promise<void>
  /** Types `text` into the session as a paste, then presses Enter. */
  type(name: string, text: string): Promise<void>
  /** Presses keys, in tmux's key names (`Enter`, `Escape`, `Down`, `BTab`, `C-c`, `1`). */
  keys(name: string, keys: readonly string[]): Promise<void>
  /** What the session's screen shows now. */
  capture(name: string): Promise<string>
}

/**
 * tmux on a socket of its own (`tmux -L schematic`), so the chats stay apart from the person's own tmux. The
 * server starts with a clean environment: nothing of the process that started the hub (a Claude Code session's
 * variables above all) leaks into the chats.
 */
export class Tmux implements Terminal {
  private readonly env: NodeJS.ProcessEnv
  private readonly bin: string
  private readonly socket: string

  constructor(bin: string, socket = 'schematic') {
    this.bin = bin
    this.socket = socket
    const keep = ['HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'LANG', 'TMPDIR']
    this.env = Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]))
    this.env.TERM = 'xterm-256color'
    this.env.LANG ??= 'en_US.UTF-8'
  }

  private async tmux(...args: string[]): Promise<string> {
    const { stdout } = await run(this.bin, ['-L', this.socket, ...args], { env: this.env, maxBuffer: 8 * 1024 * 1024 })
    return stdout
  }

  async start(name: string, cwd: string, script: string): Promise<void> {
    await this.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '45', '-c', cwd, '/bin/sh', script)
    await this.tmux('set-option', '-t', name, 'history-limit', '5000')
    await this.tmux('set-option', '-g', 'focus-events', 'on')
  }

  async list(): Promise<string[]> {
    try {
      return (await this.tmux('list-sessions', '-F', '#{session_name}')).split('\n').filter(Boolean)
    } catch {
      return [] // no server yet: nothing runs
    }
  }

  async kill(name: string): Promise<void> {
    await this.tmux('kill-session', '-t', name).catch(() => undefined)
  }

  async type(name: string, text: string): Promise<void> {
    const buffer = `ci-${name}`
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.bin, ['-L', this.socket, 'load-buffer', '-b', buffer, '-'], { env: this.env })
      child.on('error', reject)
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tmux load-buffer exited ${code}`))))
      child.stdin.end(text)
    })
    await this.tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', name)
    await new Promise((resolve) => setTimeout(resolve, 250)) // let the box take the paste before Enter
    await this.tmux('send-keys', '-t', name, 'Enter')
  }

  async keys(name: string, keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      await this.tmux('send-keys', '-t', name, key)
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }

  async capture(name: string): Promise<string> {
    return this.tmux('capture-pane', '-p', '-t', name)
  }
}
