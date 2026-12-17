import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { ChatView } from './chats.ts'
import { keptAlive, Live, type Runner } from './live.ts'
import { type Rig, rig } from './testing.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

let dir: string
/** schematic's own checkout, as the hub runs from it: its web app built and served from web/dist/web. */
let repo: string
let r: Rig
let chat: ChatView
/** What the hub ran, in order: the program, its first arguments, the folder. */
let ran: string[]
let restarts: number
/** What the next build does: write a web app, or fail. */
let building: 'works' | 'fails'

const put = async (path: string, text: string) => {
  await mkdir(dirname(join(repo, path)), { recursive: true })
  await writeFile(join(repo, path), text)
}

/** A commit of the checkout: the files it writes. */
async function commit(files: Record<string, string>): Promise<string> {
  for (const [path, text] of Object.entries(files)) await put(path, text)
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'work')
  return git(repo, 'rev-parse', 'HEAD')
}

const run: Runner = async (program, args, cwd) => {
  ran.push(`${program} ${args.join(' ')} in ${cwd.slice(repo.length + 1)}`)
  if (program === 'npm' && args[0] === 'run') {
    if (building === 'fails') throw new Error('npm run: ✘ [ERROR] TS2322: Type of nothing')
    await put('web/dist/.next/browser/index.html', 'new')
  }
}

const live = (supervised = true) => new Live(r.store, r.chats, { repo, supervised, restart: () => restarts++, run })
const states = () =>
  r.store
    .events(chat.id)
    .filter((event) => event.type === 'work.live')
    .map((event) => event.data)

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ci-live-')))
  repo = join(dir, 'schematic')
  git(dir, 'init', '-q', '-b', 'main', repo)
  await put('.gitignore', 'dist/\nnode_modules/\n')
  await put('web/node_modules/.keep', '')
  await put('web/dist/web/browser/index.html', 'old')
  const first = await commit({ 'web/src/app.ts': 'one', 'web/package-lock.json': '{}', 'hub/src/chats.ts': 'one', 'schematic/src/engine.py': 'one', 'docs/protocol.md': 'one' })
  r = await rig()
  chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha'), title: 'Icons' })
  // The web app served was built from the first commit.
  r.store.set('live.web', first)
  ran = []
  restarts = 0
  building = 'works'
})

afterEach(async () => {
  await r.done()
  await rm(dir, { recursive: true, force: true })
})

test('only the hub that launchd started is started again by it', () => {
  assert.equal(keptAlive('darwin', 1, { XPC_SERVICE_NAME: 'com.schematic.hub' }), true)
  // A hub that a chat or a shell started inherits launchd's name, but not launchd as its parent.
  assert.equal(keptAlive('darwin', 4242, { XPC_SERVICE_NAME: 'com.schematic.hub' }), false)
  assert.equal(keptAlive('darwin', 1, {}), false)
  assert.equal(keptAlive('win32', 1, { XPC_SERVICE_NAME: 'com.schematic.hub' }), false)
})

// On Windows ops\hub.ps1 keeps the hub running (kept-windows.ts): loaded where it runs only, as the hub loads it.
const kept = process.platform === 'win32' ? await import('./kept-windows.ts') : undefined

test(
  'on Windows only the hub that ops\\hub.ps1 runs is started again by it, and nothing the hub starts hears so',
  { skip: kept === undefined ? 'only Windows runs the hub with ops\\hub.ps1' : false },
  () => {
    assert.ok(kept !== undefined)
    const env: NodeJS.ProcessEnv = { Path: 'C:\\bin', CI_KEPT_BY: 'hub.ps1' }
    assert.equal(kept.keptByScript(env), true)
    // Taken out as it is read: a hub started in a workflow's terminal does not inherit it.
    assert.deepEqual(env, { Path: 'C:\\bin' })
    assert.equal(kept.keptByScript(env), false)
    assert.equal(kept.keptByScript({ CI_KEPT_BY: 'someone' }), false)
  },
)

test('only the folder the hub runs from goes live', async () => {
  const hub = live()
  await hub.open()
  assert.equal(hub.owns(repo), true)
  assert.equal(hub.owns(join(r.dir, 'projects', 'alpha')), false)
})

test('a work that changed the web app builds it beside the one served, and puts it in its place', async () => {
  const hub = live()
  await hub.open()
  const head = await commit({ 'web/src/app.ts': 'two' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(ran, ['npm run build -- --output-path=dist/.next in web'])
  assert.equal(await readFile(join(repo, 'web/dist/web/browser/index.html'), 'utf8'), 'new')
  assert.equal(existsSync(join(repo, 'web/dist/.next')), false)
  assert.equal(existsSync(join(repo, 'web/dist/.previous')), false)
  assert.deepEqual(states(), [
    { workId: 'w1', state: 'building' },
    { workId: 'w1', state: 'live', built: true, head },
  ])
  assert.equal(r.store.get('live.web'), head)
  assert.equal(restarts, 0)
})

test('a changed lockfile installs the web app’s packages before it is built', async () => {
  const hub = live()
  await hub.open()
  await commit({ 'web/package-lock.json': '{"lockfileVersion":3}' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(ran, ['npm ci --no-audit --no-fund in web', 'npm run build -- --output-path=dist/.next in web'])
})

test('a build that fails leaves the web app served as it was, and the card says why', async () => {
  const hub = live()
  await hub.open()
  const built = r.store.get('live.web')
  await commit({ 'web/src/app.ts': 'two', 'hub/src/chats.ts': 'two' })
  building = 'fails'
  await hub.follow(chat.id, 'w1')
  assert.equal(await readFile(join(repo, 'web/dist/web/browser/index.html'), 'utf8'), 'old')
  assert.deepEqual(states().at(-1), { workId: 'w1', state: 'failed', error: 'npm run: ✘ [ERROR] TS2322: Type of nothing' })
  assert.equal(r.store.get('live.web'), built)
  // Nothing is restarted on a web app that did not build.
  assert.equal(restarts, 0)
})

test('a work that changed the hub restarts it, and the hub launchd starts again says it runs the work', async () => {
  const hub = live()
  await hub.open()
  const head = await commit({ 'hub/src/chats.ts': 'two' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(states(), [{ workId: 'w1', state: 'restarting', built: false }])
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 1)
  // Work accepted while it stops waits for the next hub.
  await hub.follow(chat.id, 'w2')
  assert.equal(states().length, 1)

  const next = live()
  await next.open()
  for (let tries = 0; tries < 50 && states().length < 2; tries++) await new Promise((done) => setTimeout(done, 20))
  assert.deepEqual(states().at(-1), { workId: 'w1', state: 'live', built: false, head })
  assert.equal(r.store.get('live.restart'), '')
  assert.deepEqual(ran, [])
})

test('the engine’s dependencies changed: they are synced and the hub restarted, for its engine to start again', async () => {
  const hub = live()
  await hub.open()
  await commit({ 'schematic/uv.lock': 'two' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(ran, ['uv sync --no-dev --inexact in schematic'])
  assert.equal(states().at(-1)?.state, 'restarting')
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 1)
})

test('a hub launchd does not keep running is not restarted: the card says to', async () => {
  const hub = live(false)
  await hub.open()
  await commit({ 'schematic/src/engine.py': 'two' })
  await hub.follow(chat.id, 'w1')
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 0)
  assert.equal(states().at(-1)?.state, 'manual')
  assert.match(String(states().at(-1)?.reason), /restart it/)
})

test('tests, docs and the plugin need nothing built or restarted', async () => {
  const hub = live()
  await hub.open()
  const head = await commit({ 'docs/protocol.md': 'two', 'hub/src/chats.test.ts': 'two', 'web/src/app.spec.ts': 'two', 'plugin/hooks/register.ts': 'two' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(ran, [])
  assert.deepEqual(states(), [{ workId: 'w1', state: 'live', built: false, head }])
})

test('a web app never built here is built', async () => {
  r.store.set('live.web', '')
  const hub = live()
  await hub.open()
  await commit({ 'docs/protocol.md': 'two' })
  await hub.follow(chat.id, 'w1')
  assert.deepEqual(ran, ['npm run build -- --output-path=dist/.next in web'])
})

test('Reload newest restarts a hub older than its folder, for no work: no card hears it, and the next hub has none to tell', async () => {
  const hub = live()
  await hub.open()
  await commit({ 'hub/src/chats.ts': 'two' })
  assert.equal(hub.checkout, true)
  assert.deepEqual(await hub.refresh(), { state: 'restarting', built: false })
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 1)
  assert.deepEqual(states(), [])
  assert.equal(r.store.get('live.restart') ?? '', '')
  // Asked again while it stops, it says so and does nothing more.
  assert.deepEqual(await hub.refresh(), { state: 'restarting', built: false })
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 1)
})

test('Reload newest builds a web app older than its folder, and a hub that runs it already stays', async () => {
  const hub = live()
  await hub.open()
  const head = await commit({ 'web/src/app.ts': 'two' })
  assert.deepEqual(await hub.refresh(), { state: 'live', built: true, head })
  assert.equal(await readFile(join(repo, 'web/dist/web/browser/index.html'), 'utf8'), 'new')
  assert.deepEqual(await hub.refresh(), { state: 'live', built: false, head })
  assert.deepEqual(ran, ['npm run build -- --output-path=dist/.next in web'])
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 0)
  assert.deepEqual(states(), [])
})

test('Reload newest on a hub nothing starts again says to restart it, and a failed step says why', async () => {
  const hub = live(false)
  await hub.open()
  await commit({ 'hub/src/chats.ts': 'two' })
  const manual = await hub.refresh()
  assert.equal(manual.state, 'manual')
  assert.equal(restarts, 0)

  const kept = live()
  await kept.open()
  await commit({ 'web/src/app.ts': 'three', 'hub/src/chats.ts': 'three' })
  building = 'fails'
  assert.deepEqual(await kept.refresh(), { state: 'failed', error: 'npm run: ✘ [ERROR] TS2322: Type of nothing' })
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(restarts, 0)
})

test('a work and Reload newest at once go one after the other: the second finds nothing left to do', async () => {
  const hub = live()
  await hub.open()
  const head = await commit({ 'web/src/app.ts': 'two' })
  const [, refreshed] = await Promise.all([hub.follow(chat.id, 'w1'), hub.refresh()])
  assert.deepEqual(refreshed, { state: 'live', built: false, head })
  assert.deepEqual(ran, ['npm run build -- --output-path=dist/.next in web'])
  assert.deepEqual(states().at(-1), { workId: 'w1', state: 'live', built: true, head })
})
