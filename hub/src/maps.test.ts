import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { delimiter, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { promisify } from 'node:util'
import { changedSince, type MapEvent, type MapView, scanEnvironment } from './maps.ts'
import { fakeSchematic, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

const run = promisify(execFile)

let r: Rig
let web: Server
let alpha: string
beforeEach(async () => {
  r = await rig()
  r.config.schematicBin = await fakeSchematic(r.dir)
  web = await new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance).listen()
  alpha = join(r.dir, 'projects', 'alpha')
})
afterEach(async () => {
  web.closeAllConnections()
  web.close()
  await r.done()
})

function call(method: string, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: r.config.port, method, path, headers: { 'x-ci': '1', 'content-type': 'application/json' } }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }))
    })
    sent.on('error', reject)
    sent.end()
  })
}

async function alphaId(): Promise<string> {
  const projects = (await call('GET', '/api/projects')).body as unknown as { id: string; name: string }[]
  return projects.find((project) => project.name === 'alpha')!.id
}

/** The next map event of the project that `done` accepts. */
function nextMap(projectPath: string, done: (map: MapView) => boolean): Promise<MapView> {
  return new Promise((resolve) => {
    const listener = (event: MapEvent) => {
      if (event.projectPath !== projectPath || !done(event.map)) return
      r.maps.off('map', listener)
      resolve(event.map)
    }
    r.maps.on('map', listener)
  })
}

test('a project\'s sheets come from the engine, for that project only', async () => {
  const id = await alphaId()
  const sheet = await call('GET', `/api/projects/${id}/map/states/working/sheets/shop.orders?level=code&project=/etc`)
  assert.equal(sheet.status, 200)
  assert.equal(sheet.body.path, '/states/working/sheets/shop.orders')
  assert.equal(sheet.body.project, alpha)
  assert.deepEqual(sheet.body.query, [['level', 'code'], ['project', alpha]])
})

test('what the engine refuses reaches the app with its reason and kind', async () => {
  const id = await alphaId()
  const missing = await call('GET', `/api/projects/${id}/map/states/missing/sheets`)
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { error: 'no scan yet: run `schematic scan`', kind: 'missing' })
  const unknown = await call('GET', '/api/projects/nothere/map/states')
  assert.equal(unknown.status, 404)
})

test('without schematic the map says why, and its sheets are refused', async () => {
  r.config.schematicBin = ''
  const id = await alphaId()
  const map = await call('GET', `/api/projects/${id}/map`)
  assert.equal(map.body.enabled, false)
  assert.match(String(map.body.reason), /turned off/)
  assert.equal((await call('GET', `/api/projects/${id}/map/states`)).status, 409)
  r.config.schematicBin = join(r.dir, 'nowhere', 'schematic')
  assert.match(String((await call('GET', `/api/projects/${id}/map`)).body.reason), /uv sync/)
})

test('a scan runs in the project with its packages, and its output and end reach the app', async () => {
  const id = await alphaId()
  await r.maps.setPackages(alpha, ['server', ' web=frontend/src ', ''])
  const ended = nextMap(alpha, (map) => map.scan?.finishedAt !== null)
  const started = await call('POST', `/api/projects/${id}/map/scan`)
  assert.equal(started.status, 200)
  assert.equal((started.body.scan as { ok: unknown }).ok, null)
  const map = await ended
  assert.equal(map.scan?.ok, true)
  assert.deepEqual(map.scan?.output, [`scanning ${alpha} in ${await realpath(alpha)}`, 'packages server,web=frontend/src'])
  assert.equal(map.scannedAt, 1000)
  assert.deepEqual(r.store.map(alpha).lastScan, map.scan)
})

test('a failed scan says so, and keeps what it said', async () => {
  await r.maps.setPackages(alpha, ['broken'])
  const ended = nextMap(alpha, (map) => map.scan?.finishedAt !== null)
  await r.maps.scan(alpha)
  const map = await ended
  assert.equal(map.scan?.ok, false)
  assert.equal(map.scan?.output.at(-1), 'schematic: no package broken')
})

test('one scan runs per project, and a running one can be stopped', async () => {
  const id = await alphaId()
  await r.maps.setPackages(alpha, ['slow'])
  const ended = nextMap(alpha, (map) => map.scan?.finishedAt !== null)
  await r.maps.scan(alpha)
  assert.equal((await call('POST', `/api/projects/${id}/map/scan`)).status, 400)
  assert.equal((await call('POST', `/api/projects/${id}/map/scan/stop`)).status, 200)
  const map = await ended
  assert.equal(map.scan?.ok, false)
  assert.equal(map.scan?.output.at(-1), 'stopped (SIGTERM)')
})

test('a package that looks like an option is refused', async () => {
  await assert.rejects(r.maps.setPackages(alpha, ['--revision=main']), /not a package/)
})

test('a scan the hub was running when it stopped counts as failed', async () => {
  r.store.saveMap({ projectPath: alpha, packages: [], lastScan: { startedAt: 1, finishedAt: null, ok: null, output: ['half'] } })
  r.store.endInterruptedScans(5)
  assert.deepEqual(r.store.map(alpha).lastScan, { startedAt: 1, finishedAt: 5, ok: false, output: ['half', 'stopped: the hub restarted'] })
})

test('the code changed since a scan is what git tracks or would track, newest first', async () => {
  const project = join(r.dir, 'real')
  await mkdir(join(project, 'src'), { recursive: true })
  await run('git', ['init', '-q', project])
  await writeFile(join(project, '.gitignore'), 'dist/\n')
  await mkdir(join(project, 'dist'))
  const files = { 'src/old.py': 1_000, 'src/new.ts': 3_000, 'src/newer.rs': 4_000, 'README.md': 5_000, 'dist/built.js': 5_000, 'pyproject.toml': 2_500 }
  for (const [file, at] of Object.entries(files)) {
    await writeFile(join(project, file), '')
    await utimes(join(project, file), at, at)
  }
  await run('git', ['-C', project, 'add', 'src/old.py'])
  assert.deepEqual(await changedSince(project, 2_000_000), { count: 3, files: ['src/newer.rs', 'src/new.ts', 'pyproject.toml'] })
  assert.deepEqual(await changedSince(join(r.dir, 'not-git'), 0), { count: 0, files: [] })
})

test('a scan finds node and the Rust toolchain, even under launchd\'s short PATH', () => {
  // With each platform's own separators: `/usr/bin:/bin`, node's folder and `/.cargo/bin` where they are `:` and `/`.
  const path = scanEnvironment({ PATH: ['/usr/bin', '/bin'].join(delimiter) }).PATH!.split(delimiter)
  assert.equal(path[0], '/usr/bin')
  assert.ok(path.includes(dirname(process.execPath)))
  assert.ok(path.some((part) => part.endsWith(`${sep}${join('.cargo', 'bin')}`)))
})

test('two commits are compared on the map, each scanned once and one scan at a time, after a scan of the working tree', async () => {
  const [one, two, three] = ['1', '2', '3'].map((digit) => digit.repeat(40)) as [string, string, string]
  const scanned = async () => (await readFile(join(r.dir, 'scans.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
  // A scan of the working tree runs: the commits wait for it.
  await r.maps.setPackages(alpha, ['slow'])
  await r.maps.scan(alpha)
  await r.maps.setPackages(alpha, [])
  const compared = r.maps.compareCommits(alpha, one, two)
  await new Promise((done) => setTimeout(done, 300))
  assert.deepEqual(await scanned(), [])
  r.maps.stopScan(alpha)
  const index = await compared
  assert.deepEqual(await scanned(), [one, two])
  assert.equal(index.base, one)
  assert.deepEqual(index.sheets.map((sheet) => sheet.id), ['shop', 'shop.cart', 'shop.pay'])
  // A commit scanned before is not scanned again.
  await r.maps.compareCommits(alpha, one, three)
  assert.deepEqual(await scanned(), [one, two, three])
  await assert.rejects(r.maps.compareCommits(alpha, 'bad'.padEnd(40, '0'), one), /the scan of bad0000000 failed: schematic: no package in that commit/)
  await assert.rejects(r.maps.compareCommits(alpha, 'main', one), /not a commit/)
})
