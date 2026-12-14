import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chats } from './chats.ts'
import type { Config } from './config.ts'
import { Store } from './store.ts'
import type { Terminal } from './tmux.ts'

/** A terminal that runs nothing: it remembers what it was asked. */
export class FakeTerminal implements Terminal {
  running = new Set<string>()
  started: { name: string; cwd: string; script: string }[] = []
  typed: { name: string; text: string }[] = []
  pressed: { name: string; keys: readonly string[] }[] = []
  screenText = ''

  async start(name: string, cwd: string, script: string): Promise<void> {
    this.running.add(name)
    this.started.push({ name, cwd, script })
  }
  async list(): Promise<string[]> {
    return [...this.running]
  }
  async kill(name: string): Promise<void> {
    this.running.delete(name)
  }
  async type(name: string, text: string): Promise<void> {
    this.typed.push({ name, text })
  }
  async keys(name: string, keys: readonly string[]): Promise<void> {
    this.pressed.push({ name, keys })
  }
  async capture(): Promise<string> {
    return this.screenText
  }
}

export type Rig = { dir: string; config: Config; store: Store; terminal: FakeTerminal; chats: Chats; done: () => Promise<void> }

export async function rig(overrides: Partial<Config> = {}): Promise<Rig> {
  const dir = await mkdtemp(join(tmpdir(), 'ci-hub-'))
  await mkdir(join(dir, 'run'), { mode: 0o700 })
  await mkdir(join(dir, 'projects', 'alpha', '.git'), { recursive: true })
  const config: Config = {
    port: 40000 + Math.floor(Math.random() * 20000),
    dataDir: dir,
    roots: [join(dir, 'projects')],
    pinned: [],
    allowedLogins: ['me@example.com'],
    claudeBin: '/bin/echo',
    tmuxBin: '/usr/bin/false',
    pluginDir: join(dir, 'plugin'),
    webDir: join(dir, 'web'),
    schematicBin: '',
    idleStopMinutes: 60,
    permissionTimeoutSeconds: 540,
    ...overrides,
  }
  const store = new Store(join(dir, 'hub.db'))
  const terminal = new FakeTerminal()
  const chats = new Chats(store, terminal, config)
  return {
    dir,
    config,
    store,
    terminal,
    chats,
    done: async () => {
      chats.close()
      store.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}
