import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { KEPT_BY } from './kept-windows.ts'
import type { Launch, Terminal } from './tmux.ts'

type Host = { pid: number; port: number; token: string }

const START_MS = 30_000
const ASK_MS = 5000
const PING_MS = 1500

/** What tmux's key names are to a terminal: the bytes each key sends. A name not here is typed as it is (`y`, `1`). */
const KEY_BYTES: Record<string, string> = {
  Enter: '\r',
  Escape: '\x1b',
  Up: '\x1b[A',
  Down: '\x1b[B',
  Right: '\x1b[C',
  Left: '\x1b[D',
  Tab: '\t',
  BTab: '\x1b[Z',
  Space: ' ',
  BSpace: '\x7f',
  'C-c': '\x03',
  'C-s': '\x13',
  'C-x': '\x18',
}

export function keyBytes(key: string): string {
  return KEY_BYTES[key] ?? key
}

/**
 * The variables a session starts with: the hub's own, without those of a Claude Code session the hub may have been
 * started from (they would make a chat's claude take itself for a part of that session) and without the hub's own
 * settings, or the word of the script that keeps it running (kept-windows.ts). Windows programs need more of their
 * environment than a short list could name, so this drops, where tmux.ts keeps.
 */
export function sessionEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    const name = key.toUpperCase()
    const ofSession = name === 'CLAUDECODE' || (name.startsWith('CLAUDE_CODE_') && name !== 'CLAUDE_CODE_GIT_BASH_PATH')
    if (!ofSession && name !== 'CI_DATA_DIR' && name !== 'CI_PORT' && name !== KEPT_BY) kept[key] = value
  }
  return kept
}

/**
 * The interpreter itself. The `python.exe` of a Python environment only starts its base interpreter, as a second
 * process, and Windows gives that one a console of its own: a host that has a console cannot read its session's. The
 * host needs the standard library only, so the environment's base interpreter runs it.
 */
export function basePython(python: string): string {
  try {
    const home = /^home\s*=\s*(.+)$/m.exec(readFileSync(join(dirname(dirname(python)), 'pyvenv.cfg'), 'utf8'))?.[1]?.trim()
    return home === undefined ? python : join(home, 'python.exe')
  } catch {
    return python // not in an environment: it is the interpreter
  }
}

/**
 * The chats' terminals on Windows, where there is no tmux: each session is a host of its own (conpty_host.py, run by
 * `python`), which keeps the program in a pseudoconsole and outlives the hub. A host tells where it answers in
 * `term-<name>.json` in the hub's private run folder, with the token each request must carry; the next hub finds the
 * sessions by those files.
 */
export class ConPty implements Terminal {
  private readonly python: string
  private readonly runDir: string
  private readonly script: string
  private readonly starting = new Set<string>()

  constructor(python: string, runDir: string, script = join(import.meta.dirname, 'conpty_host.py')) {
    this.python = basePython(python)
    this.runDir = runDir
    this.script = script
  }

  private file(name: string): string {
    return join(this.runDir, `term-${name}.json`)
  }

  private async read(name: string): Promise<Host | undefined> {
    try {
      const host = JSON.parse(await readFile(this.file(name), 'utf8')) as Partial<Host>
      return typeof host.pid === 'number' && typeof host.port === 'number' && typeof host.token === 'string' ? (host as Host) : undefined
    } catch {
      return undefined
    }
  }

  private async hostOf(name: string): Promise<Host> {
    const host = await this.read(name)
    if (host === undefined) throw new Error(`no terminal ${name}`)
    return host
  }

  private ask(host: Host, method: 'GET' | 'POST', path: string, body?: unknown, timeout = ASK_MS): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const sent = request({ host: '127.0.0.1', port: host.port, path, method, timeout, headers: { 'x-token': host.token, 'content-type': 'application/json' } }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (response.statusCode !== 200) return reject(new Error(`the terminal answered ${response.statusCode}: ${text}`))
          try {
            resolve(JSON.parse(text) as Record<string, unknown>)
          } catch {
            reject(new Error('the terminal did not answer JSON'))
          }
        })
      })
      sent.on('timeout', () => sent.destroy(new Error('the terminal took too long to answer')))
      sent.on('error', reject)
      sent.end(body === undefined ? undefined : JSON.stringify(body))
    })
  }

  async start(): Promise<void> {
    throw new Error('Windows has no /bin/sh for a launcher: a session here is started with launch')
  }

  async launch(name: string, launch: Launch): Promise<void> {
    // A host takes a second to start: until it answers, the session counts as running, or it would pass for ended.
    this.starting.add(name)
    try {
      await this.host(name, launch)
    } finally {
      this.starting.delete(name)
    }
  }

  private async host(name: string, launch: Launch): Promise<void> {
    const file = this.file(name)
    await rm(file, { force: true })
    await rm(`${file}.error`, { force: true })
    // Detached, so that the session outlives the hub; -I keeps the person's Python settings (PYTHONPATH) out of it.
    const child = spawn(this.python, ['-I', this.script, file], { detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: sessionEnvironment() })
    let ended: string | undefined
    child.once('error', (error) => (ended = error.message))
    child.once('exit', (code) => (ended ??= `its host stopped (${code ?? 'signal'})`))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(JSON.stringify({ ...launch, columns: 120, rows: 45 }))
    child.unref()
    const began = Date.now()
    while ((await this.read(name)) === undefined) {
      const said = await readFile(`${file}.error`, 'utf8').catch(() => undefined)
      if (said !== undefined || ended !== undefined) {
        await rm(`${file}.error`, { force: true })
        throw new Error(`the terminal did not start: ${said ?? ended}`)
      }
      if (Date.now() - began > START_MS) throw new Error('the terminal did not start in time')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  async list(): Promise<string[]> {
    const files = await readdir(this.runDir).catch(() => [] as string[])
    const names = files.flatMap((file) => /^term-(.+)\.json$/.exec(file)?.[1] ?? [])
    const running = await Promise.all(
      names.map(async (name) => {
        const host = await this.read(name)
        if (host === undefined) return undefined
        try {
          await this.ask(host, 'GET', '/ping', undefined, PING_MS)
          return name
        } catch {
          // Its host is gone (the machine restarted, or it was ended from outside): nothing runs under the name. Only
          // the file read is removed: a session started again meanwhile has written its own.
          if ((await this.read(name))?.token === host.token) await rm(this.file(name), { force: true })
          return undefined
        }
      }),
    )
    return [...new Set([...running.filter((name) => name !== undefined), ...this.starting])]
  }

  async kill(name: string): Promise<void> {
    const host = await this.read(name)
    if (host === undefined) return
    const told = await this.ask(host, 'POST', '/kill', {}).then(
      () => true,
      () => false,
    )
    // The host forgets its file first, then ends its program; one that did not answer is ended from here.
    for (let waited = 0; told && waited < 2000 && (await this.read(name))?.token === host.token; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if ((await this.read(name))?.token !== host.token) return
    await rm(this.file(name), { force: true })
    await new Promise<void>((resolve) => execFile('taskkill', ['/PID', String(host.pid), '/T', '/F'], { windowsHide: true }, () => resolve()))
  }

  async type(name: string, text: string): Promise<void> {
    const host = await this.hostOf(name)
    await this.ask(host, 'POST', '/write', { text, paste: true })
    await new Promise((resolve) => setTimeout(resolve, 250)) // let the box take the paste before Enter
    await this.ask(host, 'POST', '/write', { text: '\r' })
  }

  async keys(name: string, keys: readonly string[]): Promise<void> {
    const host = await this.hostOf(name)
    for (const key of keys) {
      await this.ask(host, 'POST', '/write', { text: keyBytes(key) })
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }

  async capture(name: string): Promise<string> {
    const { screen } = await this.ask(await this.hostOf(name), 'GET', '/screen')
    return typeof screen === 'string' ? screen : ''
  }
}
