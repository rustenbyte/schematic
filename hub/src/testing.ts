import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chats } from './chats.ts'
import type { Config } from './config.ts'
import { Maps } from './maps.ts'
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

export type Rig = { dir: string; config: Config; store: Store; terminal: FakeTerminal; chats: Chats; maps: Maps; done: () => Promise<void> }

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
  const maps = new Maps(store, config)
  return {
    dir,
    config,
    store,
    terminal,
    chats,
    maps,
    done: async () => {
      chats.close()
      maps.close()
      store.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

/**
 * A stand-in for schematic's CLI, written into `dir`. As `engine` it serves on its socket what it was asked, with the
 * project; `results` says the scan was written at 1000 ms, and a state named `missing` has no scan. As `scan` it says
 * what it was given; the package `broken` fails it, and `slow` keeps it running until it is stopped.
 */
export async function fakeSchematic(dir: string): Promise<string> {
  const path = join(dir, 'schematic')
  await writeFile(
    path,
    `#!${process.execPath}
const http = require('node:http')
const args = process.argv.slice(2)
if (args[0] === 'engine') {
  const socket = args[args.indexOf('--socket') + 1]
  require('node:fs').rmSync(socket, { force: true })
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://engine')
    const project = url.searchParams.get('project')
    response.setHeader('content-type', 'application/json')
    if (url.pathname === '/results') return response.end(JSON.stringify({ scanned_at: 1000, recorded_at: null }))
    if (url.pathname === '/states') return response.end(JSON.stringify({ current: 'working', states: [{ id: 'working' }] }))
    if (url.pathname === '/states/working/point') {
      // Names that begin with "no" are not on the map; the rest are modules of shop.
      const names = url.searchParams.getAll('name')
      return response.end(JSON.stringify({
        sheet: url.searchParams.get('sheet') ?? 'shop',
        level: url.searchParams.get('level') ?? 'container',
        found: names.filter((name) => !name.startsWith('no')).map((name) => ({ name, id: 'shop.' + name, title: name, kind: 'module', path: project + '/shop/' + name + '.py' })),
        unknown: names.filter((name) => name.startsWith('no')).map((name) => ({ name, candidates: name === 'nope' ? ['shop.hope'] : [] })),
      }))
    }
    if (url.pathname.startsWith('/states/missing')) {
      response.statusCode = 404
      return response.end(JSON.stringify({ detail: 'no scan yet: run \`schematic scan\`', kind: 'missing' }))
    }
    response.end(JSON.stringify({ path: url.pathname, query: [...url.searchParams], project }))
  })
  server.listen(socket, () => console.log('schematic engine on ' + socket))
  process.stdin.on('data', () => {})
  process.stdin.on('end', () => process.exit(0))
} else {
  const packages = args.filter((arg, index) => args[index - 1] === '--package')
  console.log('scanning ' + args[args.indexOf('--project') + 1] + ' in ' + process.cwd())
  console.log('packages ' + (packages.join(',') || 'found'))
  if (packages.includes('broken')) {
    console.error('schematic: no package broken')
    process.exit(2)
  }
  if (packages.includes('slow')) setInterval(() => {}, 1000)
}
`,
  )
  await chmod(path, 0o755)
  return path
}
