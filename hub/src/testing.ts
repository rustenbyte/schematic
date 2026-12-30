import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Apps, appSurface, freePort, ownInSight } from './apps.ts'
import { Markups } from './markup.ts'
import { Acceptance } from './accept.ts'
import { Chats } from './chats.ts'
import type { Config } from './config.ts'
import { filesSurface, ProjectFiles } from './files.ts'
import { GitHub, githubSurface } from './github.ts'
import { Maps, mapSurface } from './maps.ts'
import { Surfaces } from './surfaces.ts'
import { Together } from './together.ts'
import { Push } from './push.ts'
import { Sides } from './sides.ts'
import { Speech } from './speech.ts'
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

/** A browser's side of a push subscription: its keys, and how it opens a message (RFC 8291). */
export function fakeBrowser(endpoint = `https://web.push.apple.com/${randomBytes(9).toString('base64url')}`) {
  const key = createECDH('prime256v1')
  key.generateKeys()
  const auth = randomBytes(16)
  const subscription = { endpoint, keys: { p256dh: key.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }
  const derive = (ikm: Buffer, salt: Buffer, info: string | Buffer, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length))
  const open = (sent: Uint8Array): unknown => {
    const body = Buffer.from(sent)
    const salt = body.subarray(0, 16)
    const server = body.subarray(21, 21 + body.readUInt8(20))
    const sealed = body.subarray(21 + server.length)
    const ikm = derive(key.computeSecret(server), auth, Buffer.concat([Buffer.from('WebPush: info\0'), key.getPublicKey(), server]), 32)
    const decipher = createDecipheriv('aes-128-gcm', derive(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), derive(ikm, salt, 'Content-Encoding: nonce\0', 12))
    decipher.setAuthTag(sealed.subarray(-16))
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])
    if (plain.at(-1) !== 2) throw new Error('not the last record')
    return JSON.parse(plain.subarray(0, -1).toString())
  }
  return { subscription, open }
}

/** A push service that keeps what it was sent and answers `status`. */
export class FakePushService {
  sent: { url: string; init: RequestInit }[] = []
  status = 201
  readonly send = async (url: string, init: RequestInit): Promise<Response> => {
    this.sent.push({ url, init })
    return new Response(this.status === 201 ? null : 'refused', { status: this.status })
  }
}

export type Rig = {
  dir: string
  config: Config
  store: Store
  terminal: FakeTerminal
  chats: Chats
  sides: Sides
  push: Push
  pushService: FakePushService
  maps: Maps
  surfaces: Surfaces
  github: GitHub
  speech: Speech
  apps: Apps
  together: Together
  acceptance: Acceptance
  done: () => Promise<void>
}

export async function rig(overrides: Partial<Config> = {}): Promise<Rig> {
  const dir = await mkdtemp(join(temporary(), 'ci-hub-'))
  await mkdir(join(dir, 'run'), { mode: 0o700 })
  await mkdir(join(dir, 'projects', 'alpha', '.git'), { recursive: true })
  const config: Config = {
    // Windows keeps ranges of ports from every program (for Hyper-V), many of them on a machine that runs the checks:
    // a hub told to listen on one never does, and its test would wait for ever. There the system names a free port.
    port: process.platform === 'win32' ? await freePort() : 40000 + Math.floor(Math.random() * 20000),
    dataDir: dir,
    roots: [join(dir, 'projects')],
    pinned: [],
    allowedLogins: ['me@example.com'],
    claudeBin: '/bin/echo',
    tmuxBin: '/usr/bin/false',
    pluginDir: join(dir, 'plugin'),
    webDir: join(dir, 'web'),
    schematicBin: '',
    ghBin: '',
    idleStopMinutes: 60,
    permissionHoldSeconds: 540,
    pushSubject: 'mailto:test@example.com',
    worktrees: false,
    whisperServer: '',
    whisperModel: join(dir, 'model.bin'),
    whisperVadModel: '',
    speechLanguage: 'nl',
    speechPrompt: 'Claude, tmux.',
    speechIdleMinutes: 10,
    appPorts: [],
    overlayFile: resolve(import.meta.dirname, '../../web/src/overlay/overlay.ts'),
    markupFile: resolve(import.meta.dirname, '../../web/src/overlay/markup.ts'),
    linkPort: 0,
    pythonBin: '',
    claudeConfigDir: '',
    ...overrides,
  }
  const store = new Store(join(dir, 'hub.db'))
  const terminal = new FakeTerminal()
  const chats = new Chats(store, terminal, config)
  const sides = new Sides(store, chats)
  const pushService = new FakePushService()
  const push = new Push(store, config.pushSubject, pushService.send)
  const maps = new Maps(store, config)
  const surfaces = new Surfaces()
  surfaces.register(mapSurface(maps))
  surfaces.register(filesSurface(new ProjectFiles()))
  const github = new GitHub(config)
  surfaces.register(githubSurface(github))
  github.follow(chats, (path) => surfaces.open(path, 'github'), 60_000)
  const speech = new Speech(config)
  const together = new Together(chats, store)
  const apps = new Apps((id) => chats.get(id), store, new Markups(dir), together)
  apps.follow(chats)
  together.follow(chats, (path) => apps.runsOwn(path), (path) => ownInSight(surfaces.seen(path, 'app')))
  surfaces.register(appSurface(apps))
  const acceptance = new Acceptance(store, chats, github, maps)
  return {
    dir,
    config,
    store,
    terminal,
    chats,
    sides,
    push,
    pushService,
    maps,
    surfaces,
    github,
    speech,
    apps,
    together,
    acceptance,
    done: async () => {
      speech.close()
      together.close()
      apps.close()
      await chats.close()
      github.close()
      maps.close()
      store.close()
      await removeFolder(dir)
    },
  }
}

/**
 * Removes a test's folder. Windows keeps a folder while a program still has it as its own, and an app's servers take a
 * moment to end: there it is tried again for five seconds, and then the test fails with why. (Not `rm`'s own
 * `maxRetries`: it tries each folder that many times inside each try of the folder above it.)
 */
export async function removeFolder(dir: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await rm(dir, { recursive: true, force: true })
    } catch (error) {
      if (process.platform !== 'win32' || tries >= 50) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

/**
 * The file a stand-in for a program is written to. It is a script of Node's, started by its first line; Windows
 * starts no file that way, so there it has the name `commandOf` runs with Node (command.ts).
 */
export function standIn(name: string): string {
  return process.platform === 'win32' ? `${name}.cjs` : name
}

/**
 * How a test reaches the plugin's link, as the plugin does: over the hub's socket or, on Windows, where the link is
 * an address on 127.0.0.1, at its port.
 */
export function linkOf(address: string): { socketPath: string | undefined; host?: string; port?: number } {
  return address.startsWith('http://') ? { socketPath: undefined, host: '127.0.0.1', port: Number(new URL(address).port) } : { socketPath: address }
}

// The tests write files with `\n` and read them back as git checks them out. Git for Windows is often set to check
// out `\r\n` (core.autocrlf): for the tests and the git that the hub under test runs, it is not.
if (process.platform === 'win32') Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' })
// The hub's git puts a workflow's commits on another branch (`moveWorktree`), which needs a committer: a machine that
// has none set (CI) gets one for the tests.
process.env.GIT_COMMITTER_NAME ??= 'Test'
process.env.GIT_COMMITTER_EMAIL ??= 'test@example.com'

/**
 * The folder for a test's files. On Windows the temporary folder's name may be a short one (`RUSTEN~1`), which a
 * program started in it reads back so and `realpath` reads back long: the tests compare the two, so it is made long.
 */
export function temporary(): string {
  return process.platform === 'win32' ? realpathSync.native(tmpdir()) : tmpdir()
}

/** The start of a PNG: its signature and IHDR chunk, all `imageOf` reads. */
export function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'latin1')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  header.writeUInt8(8, 24)
  header.writeUInt8(6, 25)
  return header
}

/**
 * A stand-in for schematic's CLI, written into `dir`. As `engine` it serves on its socket what it was asked, with the
 * project; `results` says the scan was written at 1000 ms, and a state named `missing` has no scan. As `scan` it says
 * what it was given; the package `broken` fails it, and `slow` keeps it running until it is stopped. A scan of a
 * commit (`--revision`) is noted in `scans.log`, one line each, and the engine lists it among its states after; it
 * compares two states as one changed sheet, `shop.cart`. The commit `bad…` fails to scan.
 */
export async function fakeSchematic(dir: string): Promise<string> {
  const path = join(dir, standIn('schematic'))
  const scans = join(dir, 'scans.log')
  await writeFile(
    path,
    `#!${process.execPath}
const http = require('node:http')
const fs = require('node:fs')
const args = process.argv.slice(2)
const scans = ${JSON.stringify(scans)}
const scanned = () => (fs.existsSync(scans) ? fs.readFileSync(scans, 'utf8').split('\\n').filter(Boolean) : [])
if (args[0] === 'engine') {
  const socket = args[args.indexOf('--socket') + 1]
  // On Windows the hub asks for a port of 127.0.0.1 (--tcp), and its requests carry the token it started this with.
  const tcp = args.includes('--tcp')
  if (!tcp) require('node:fs').rmSync(socket, { force: true })
  const server = http.createServer((request, response) => {
    if (tcp && request.headers['x-engine-token'] !== process.env.SCHEMATIC_ENGINE_TOKEN) {
      response.statusCode = 403
      return response.end(JSON.stringify({ detail: 'not the hub', kind: 'forbidden' }))
    }
    const url = new URL(request.url, 'http://engine')
    const project = url.searchParams.get('project')
    response.setHeader('content-type', 'application/json')
    if (url.pathname === '/results') return response.end(JSON.stringify({ scanned_at: 1000, recorded_at: null }))
    if (url.pathname === '/states') return response.end(JSON.stringify({ current: 'working', states: [{ id: 'working' }, ...scanned().map((id) => ({ id }))] }))
    if (url.pathname.startsWith('/compare/')) {
      const [, , base, head] = url.pathname.split('/')
      return response.end(JSON.stringify({ base, head, top: 'shop', sheets: [
        { id: 'shop', title: 'shop', parent: null, status: 'changed', changes: 1 },
        { id: 'shop.cart', title: 'cart', parent: 'shop', status: 'changed', changes: 2 },
        { id: 'shop.pay', title: 'pay', parent: 'shop', status: 'same', changes: 0 },
      ] }))
    }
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
    if (url.pathname === '/states/working/plan') {
      // A plan placed in shop: what it adds is a file of shop, what it names starting with "no" is not on the map.
      const asked = JSON.parse(url.searchParams.get('proposal'))
      const stem = (name) => name.replace(/\.[a-z]+$/, '')
      const known = asked.changed.filter((name) => !name.startsWith('no'))
      return response.end(JSON.stringify({
        sheet: url.searchParams.get('sheet') ?? 'shop',
        level: url.searchParams.get('level') ?? 'container',
        proposal: {
          added: asked.added.map((added) => ({ name: added.name, id: 'shop.' + stem(added.name), title: stem(added.name), kind: 'module', holder: 'shop', path: project + '/shop/' + added.name })),
          changed: known.map((name) => 'shop.' + name),
          removed: asked.removed.map((name) => 'shop.' + name),
          members: [],
          calls: asked.wires.map((wire) => ({ source: 'shop.' + stem(wire.source), source_method: '', target: 'shop.' + stem(wire.target), target_method: '', status: wire.status })),
        },
        found: known.map((name) => ({ name, id: 'shop.' + name, title: name, kind: 'module', path: project + '/shop/' + name + '.py' })),
        unknown: asked.changed.filter((name) => name.startsWith('no')).map((name) => ({ name, candidates: [] })),
      }))
    }
    if (url.pathname.startsWith('/states/missing')) {
      response.statusCode = 404
      return response.end(JSON.stringify({ detail: 'no scan yet: run \`schematic scan\`', kind: 'missing' }))
    }
    response.end(JSON.stringify({ path: url.pathname, query: [...url.searchParams], project }))
  })
  if (tcp) server.listen(0, '127.0.0.1', () => console.log('schematic engine on http://127.0.0.1:' + server.address().port + ' (pid ' + process.pid + ')'))
  else server.listen(socket, () => console.log('schematic engine on ' + socket))
  process.stdin.on('data', () => {})
  process.stdin.on('end', () => process.exit(0))
} else {
  const packages = args.filter((arg, index) => args[index - 1] === '--package')
  console.log('scanning ' + args[args.indexOf('--project') + 1] + ' in ' + process.cwd())
  console.log('packages ' + (packages.join(',') || 'found'))
  if (packages.includes('broken')) {
    // Windows hands over what two pipes hold in no order: what was said so far arrives before the error is said.
    if (process.platform === 'win32') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    console.error('schematic: no package broken')
    process.exit(2)
  }
  if (packages.includes('slow')) setInterval(() => {}, 1000)
  const revision = args.includes('--revision') ? args[args.indexOf('--revision') + 1] : null
  if (revision !== null && revision.startsWith('bad')) {
    if (process.platform === 'win32') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    console.error('schematic: no package in that commit')
    process.exit(2)
  }
  if (revision !== null) fs.appendFileSync(scans, revision + '\\n')
}
`,
  )
  await chmod(path, 0o755)
  return path
}

/**
 * A stand-in for gh's pull requests, over a git remote on disk (`remote`, a bare repository): the pull requests are
 * those `pulls.json` in `dir` lists (`[{number, branch, into, title, draft?, mergeable?, checks?}]`), their branch's
 * head read from the remote. Merging (`api -X PUT …/pulls/N/merge`) merges for real: a merge commit pushed to the
 * remote's `into`, refused when `sha` is not the branch's head. Whether checks may come is read from the remote too: its
 * `.github/workflows`, the check `suites` a listed pull request has, and the checks of those merged. Each call goes to
 * `gh.log` in `dir`, one JSON line.
 */
export async function fakePullGh(dir: string, remote: string): Promise<string> {
  const path = join(dir, standIn('gh'))
  await writeFile(
    path,
    `#!${process.execPath}
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const args = process.argv.slice(2)
const remote = ${JSON.stringify(remote)}
const listed = ${JSON.stringify(join(dir, 'pulls.json'))}
const pulls = fs.existsSync(listed) ? JSON.parse(fs.readFileSync(listed, 'utf8')) : []
const save = () => fs.writeFileSync(listed, JSON.stringify(pulls))
const log = (entry) => fs.appendFileSync(${JSON.stringify(join(dir, 'gh.log'))}, JSON.stringify(entry) + '\\n')
const git = (...rest) => execFileSync('git', ['-c', 'user.name=GitHub', '-c', 'user.email=gh@example.com', '-c', 'commit.gpgsign=false', ...rest], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const headOf = (branch) => { try { return git('-C', remote, 'rev-parse', 'refs/heads/' + branch) } catch { return '' } }
const fieldsOf = (list) => {
  const fields = {}
  for (let i = 0; i < list.length; i += 2) {
    const [key, ...rest] = list[i + 1].split('=')
    fields[key] = list[i] === '-F' ? JSON.parse(rest.join('=')) : rest.join('=')
  }
  return fields
}
const raw = (pull) => ({
  id: 'PR_' + pull.number, number: pull.number, title: pull.title, url: 'https://github.com/acme/shop/pull/' + pull.number,
  headRefOid: pull.state === 'MERGED' ? pull.head : headOf(pull.branch), baseRefName: pull.into, isDraft: pull.draft === true,
  state: pull.state ?? 'OPEN', mergeable: pull.mergeable ?? 'MERGEABLE', mergeCommit: pull.merged ? { oid: pull.merged } : null,
  commits: { nodes: [{ commit: { statusCheckRollup: pull.checks ? { state: pull.checks } : null } }] },
})
if (args[1] === '-X') {
  const [, , method, path, ...rest] = args
  const fields = fieldsOf(rest)
  log({ kind: 'rest', method, path, ...fields })
  const pull = pulls.find((found) => found.number === Number(path.split('/').at(-2)))
  const fail = (message) => {
    process.stdout.write(JSON.stringify({ message }))
    process.stderr.write('gh: ' + message + '\\n')
    process.exit(1)
  }
  if (pull === undefined || (pull.state ?? 'OPEN') !== 'OPEN') fail('Pull Request is not mergeable')
  if (pull.draft) fail('Pull Request is still a draft')
  if (fields.sha !== headOf(pull.branch)) fail('Head branch was modified. Review and try the merge again.')
  const work = fs.mkdtempSync(${JSON.stringify(join(dir, 'merge-'))})
  git('clone', '-q', remote, work)
  git('-C', work, 'checkout', '-q', pull.into)
  git('-C', work, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #' + pull.number, 'origin/' + pull.branch)
  git('-C', work, 'push', '-q', 'origin', 'HEAD:refs/heads/' + pull.into)
  Object.assign(pull, { state: 'MERGED', head: fields.sha, merged: git('-C', work, 'rev-parse', 'HEAD') })
  save()
  process.stdout.write(JSON.stringify({ sha: pull.merged, merged: true, message: 'Pull Request successfully merged' }))
  process.exit(0)
}
const vars = fieldsOf(args.slice(2))
const query = vars.query
delete vars.query
if (/markPullRequestReadyForReview/.test(query)) {
  log({ kind: 'ready', ...vars })
  for (const pull of pulls) if ('PR_' + pull.number === vars.id) pull.draft = false
  save()
  process.stdout.write(JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { id: vars.id } } } }))
} else if (/checkSuites/.test(query)) {
  log({ kind: 'runsChecks', ...vars })
  const at = (expression) => { try { git('-C', remote, 'rev-parse', '--verify', '-q', expression); return { __typename: 'Tree' } } catch { return null } }
  const nodes = pulls.filter((pull) => pull.state === 'MERGED' && 'refs/heads/' + pull.into === vars.into).map((pull) => ({ statusCheckRollup: pull.checks ? { state: pull.checks } : null }))
  const suites = pulls.find((pull) => headOf(pull.branch) === vars.head)?.suites ?? 0
  process.stdout.write(JSON.stringify({ data: { repository: {
    head: { checkSuites: { totalCount: suites } }, into: at(vars.into) && { target: { history: { nodes } } }, headFlows: at(vars.headFlows), intoFlows: at(vars.intoFlows),
  } } }))
} else if (/pullRequests\\(headRefName/.test(query)) {
  log({ kind: 'pullFor', ...vars })
  const nodes = pulls.filter((pull) => pull.branch === vars.branch && (pull.state ?? 'OPEN') === 'OPEN').map(raw)
  process.stdout.write(JSON.stringify({ data: { repository: { pullRequests: { nodes } } } }))
} else {
  log({ kind: 'pull', ...vars })
  const pull = pulls.find((found) => found.number === vars.number)
  process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: pull === undefined ? null : raw(pull) } } }))
}
`,
    { mode: 0o755 },
  )
  return path
}

/**
 * A stand-in for gh: `api graphql` answers the GitHub surface's queries for the repository `acme/shop` (two pages of
 * open issues, a pull request, the recently closed, milestones and a Project), and writes each call's variables to
 * `gh.log`, one JSON line each. The owner `broken` fails as GitHub would.
 *
 * For new projects, GitHub is the folder `github/` beside it, a bare repository for each (`github/<owner>/<name>.git`)
 * and the person is `me`: `api user/repos` lists three repositories, `repo clone` clones one there, and `repo create`
 * makes one of `me`'s and pushes to it.
 */
export async function fakeGh(dir: string): Promise<string> {
  const path = join(dir, standIn('gh'))
  await writeFile(
    path,
    `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const log = (entry) => fs.appendFileSync(${JSON.stringify(join(dir, 'gh.log'))}, JSON.stringify(entry) + '\\n')
const hub = ${JSON.stringify(join(dir, 'github'))}
const git = (...rest) => require('node:child_process').execFileSync('git', rest, { stdio: ['ignore', 'pipe', 'pipe'] })
const fail = (said) => {
  process.stderr.write(said + '\\n')
  process.exit(1)
}
if (args[0] === 'api' && args[1].startsWith('user/repos')) {
  log({ kind: 'repos', path: args[1] })
  process.stdout.write(JSON.stringify([
    { full_name: 'acme/shop', description: 'The shop', private: true, archived: false, pushed_at: '2026-12-01T10:00:00Z', size: 120 },
    { full_name: 'me/notes', description: null, private: false, archived: true, pushed_at: null, size: 0 },
    { id: 3 },
  ]))
  process.exit(0)
}
// The files of a plugin at a commit, as plugins.ts looks into one.
if (args[0] === 'api' && args[1].startsWith('repos/acme/away/git/trees/')) {
  log({ kind: 'tree', path: args[1] })
  process.stdout.write(JSON.stringify({ truncated: false, tree: [{ path: 'skills', type: 'tree' }, { path: 'skills/far/SKILL.md', type: 'blob' }, { path: 'README.md', type: 'blob' }] }))
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'graphql' && args.includes('name=away')) {
  const files = args.filter((arg) => /^f\\d+=/.test(arg)).map((arg) => arg.slice(arg.indexOf('=') + 1))
  log({ kind: 'blobs', files })
  process.stdout.write(JSON.stringify({ data: { repository: Object.fromEntries(files.map((name, index) => ['f' + index, { text: '---\\ndescription: Goes far.\\n---' }])) } }))
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'clone') {
  log({ kind: 'clone', repo: args[2], to: args[3] })
  const remote = require('node:path').join(hub, ...args[2].split('/')) + '.git'
  if (!fs.existsSync(remote)) fail("GraphQL: Could not resolve to a Repository with the name '" + args[2] + "'. (repository)")
  git('clone', '-q', remote, args[3])
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'create') {
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
  log({ kind: 'create', name: args[2], private: args.includes('--private'), source: option('--source'), remote: option('--remote'), push: args.includes('--push'), description: option('--description') })
  const remote = require('node:path').join(hub, 'me', args[2] + '.git')
  if (fs.existsSync(remote)) fail('GraphQL: Name already exists on this account (createRepository)')
  git('init', '-q', '--bare', remote)
  git('-C', option('--source'), 'remote', 'add', option('--remote'), remote)
  git('-C', option('--source'), 'push', '-q', '-u', option('--remote'), 'HEAD')
  process.exit(0)
}
// What was changed, as GitHub would keep it: Status by Project item, milestone and state by number.
const statePath = ${JSON.stringify(join(dir, 'gh-state.json'))}
const saved = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { status: {}, milestone: {}, state: {} }
const save = () => fs.writeFileSync(statePath, JSON.stringify(saved))
const fieldsOf = (list) => {
  const fields = {}
  for (let i = 0; i < list.length; i += 2) {
    const [key, ...rest] = list[i + 1].split('=')
    fields[key] = list[i] === '-F' ? JSON.parse(rest.join('=')) : rest.join('=')
  }
  return fields
}
if (args[1] === '-X') {
  // REST: an issue's or pull request's milestone or state. #3 is not ours to change.
  const [, , method, path, ...rest] = args
  const fields = fieldsOf(rest)
  log({ kind: 'rest', method, path, ...fields })
  const number = Number(path.split('/').pop())
  if (number === 3) {
    process.stdout.write(JSON.stringify({ message: 'Resource not accessible by integration' }))
    process.stderr.write('gh: Resource not accessible by integration (HTTP 403)\\n')
    process.exit(1)
  }
  if ('milestone' in fields) saved.milestone[number] = fields.milestone
  if ('state' in fields) saved.state[number] = fields.state.toUpperCase()
  save()
  process.stdout.write('{}')
  process.exit(0)
}
const vars = fieldsOf(args.slice(2))
const query = vars.query
delete vars.query
const kind = /updateProjectV2ItemFieldValue/.test(query) ? 'set' : /clearProjectV2ItemFieldValue/.test(query) ? 'clear' : /issueOrPullRequest/.test(query) ? 'detail' : / issue\\(number/.test(query) ? 'issue' : /milestones\\(/.test(query) ? 'repository' : 'items'
log({ kind, ...vars })
if (kind === 'set' || kind === 'clear') {
  const names = { o1: 'Todo', o2: 'In progress', o3: 'Done', r1: 'Later' }
  saved.status[vars.item] = kind === 'set' ? names[vars.option] : null
  save()
  process.stdout.write(JSON.stringify({ data: { [kind === 'set' ? 'updateProjectV2ItemFieldValue' : 'clearProjectV2ItemFieldValue']: { projectV2Item: { id: vars.item } } } }))
  process.exit(0)
}
// gh-slow makes a read take a while, as GitHub's can: what it read is from when it began.
if (fs.existsSync(${JSON.stringify(join(dir, 'gh-slow'))}) && (kind === 'items' || kind === 'repository')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700)
if (vars.owner === 'broken') {
  process.stdout.write(JSON.stringify({ data: null, errors: [{ message: 'Could not resolve to a Repository' }] }))
  process.exit(1)
}
const board = { id: 'P1', number: 3, title: 'Shop', url: 'https://github.com/orgs/acme/projects/3', closed: false, field: { id: 'F1', options: [{ id: 'o1', name: 'Todo', color: 'GREEN' }, { id: 'o2', name: 'In progress', color: 'YELLOW' }, { id: 'o3', name: 'Done', color: 'PURPLE' }] } }
const other = { id: 'P2', number: 7, title: 'Roadmap', url: 'https://github.com/users/me/projects/7', closed: false, field: { id: 'F2', options: [{ id: 'r1', name: 'Later', color: 'GRAY' }] } }
const issue = (number, title, extra = {}) => {
  const made = {
    number, title, state: 'OPEN', url: 'https://github.com/acme/shop/issues/' + number, updatedAt: '2026-12-0' + (number % 9 + 1) + 'T10:00:00Z',
    author: { login: 'ann' }, labels: { nodes: [{ name: 'bug', color: 'd73a4a' }] }, assignees: { nodes: [{ login: 'bob' }] },
    milestone: { number: 1 }, projectItems: { nodes: [{ id: 'I' + number, project: board, status: { name: 'Todo' } }] }, ...extra,
  }
  if (number in saved.milestone) made.milestone = saved.milestone[number] === null ? null : { number: saved.milestone[number] }
  if (number in saved.state) made.state = saved.state[number]
  made.projectItems = { nodes: made.projectItems.nodes.map((node) => (node.id in saved.status ? { ...node, status: saved.status[node.id] === null ? null : { name: saved.status[node.id] } } : node)) }
  return made
}
let data
if (/issueOrPullRequest/.test(query)) {
  const found = vars.number === 999 ? null : vars.number === 5
    ? { ...issue(5, 'Pay with a card', { isDraft: true, projectItems: { nodes: [] } }), __typename: 'PullRequest', body: 'Adds **cards**.', createdAt: '2026-12-01T09:00:00Z', author: { login: 'ann' }, headRefName: 'cards', baseRefName: 'main', additions: 40, deletions: 2, changedFiles: 3, reviewDecision: 'APPROVED', comments: { totalCount: 1, nodes: [{ author: { login: 'bob' }, body: 'Looks right.', createdAt: '2026-12-02T09:00:00Z', url: 'https://github.com/acme/shop/pull/5#c1' }] }, closingIssuesReferences: { nodes: [{ number: 1, title: 'Checkout fails', state: 'OPEN', url: 'https://github.com/acme/shop/issues/1' }] } }
    : { ...issue(vars.number, vars.number === 40 ? 'Old receipts' : 'Checkout fails', vars.number === 40 ? { state: 'CLOSED', milestone: { number: 3 }, projectItems: { nodes: [] } } : {}), __typename: 'Issue', body: 'It fails <b>here</b>.', createdAt: '2026-12-01T08:00:00Z', stateReason: null, author: { login: 'ann' }, comments: { totalCount: 0, nodes: [] }, closedByPullRequestsReferences: { nodes: [{ number: 5, title: 'Pay with a card', state: 'OPEN', url: 'https://github.com/acme/shop/pull/5' }] } }
  data = { repository: { issueOrPullRequest: found } }
} else if (kind === 'issue') {
  data = { repository: { issue: vars.number === 999 ? null : issue(vars.number, 'Checkout fails', vars.number === 4 ? { state: 'CLOSED' } : {}) } }
} else if (/milestones\\(/.test(query)) {
  const count = (n) => ({ totalCount: n })
  data = { repository: { nameWithOwner: 'acme/shop', url: 'https://github.com/acme/shop', projectsV2: { nodes: [board] }, milestones: { nodes: [
    { number: 2, title: 'Later', state: 'OPEN', dueOn: null, description: '', url: 'https://github.com/acme/shop/milestone/2', openIssues: count(0), closedIssues: count(0), openPulls: count(0), closedPulls: count(0) },
    { number: 1, title: 'Checkout', state: 'OPEN', dueOn: '2027-01-15T00:00:00Z', description: 'Pay and ship.', url: 'https://github.com/acme/shop/milestone/1', openIssues: count(3), closedIssues: count(1), openPulls: count(1), closedPulls: count(1) },
    { number: 3, title: 'Launch', state: 'CLOSED', dueOn: '2026-11-01T00:00:00Z', description: '', url: 'https://github.com/acme/shop/milestone/3', openIssues: count(0), closedIssues: count(4), openPulls: count(0), closedPulls: count(0) },
  ] } } }
} else {
  const second = vars.issues === 'i2'
  data = { repository: {
    openIssues: second
      ? { pageInfo: { hasNextPage: false, endCursor: 'i3' }, nodes: [issue(3, 'Ship to Mars', { milestone: null, projectItems: { nodes: [{ id: 'I3', project: other, status: null }] } })] }
      : { pageInfo: { hasNextPage: true, endCursor: 'i2' }, nodes: [issue(1, 'Checkout fails'), issue(2, 'Totals round wrong', { labels: { nodes: [] }, projectItems: { nodes: [{ id: 'I2', project: board, status: { name: 'In progress' } }] } })] },
    openPulls: { pageInfo: { hasNextPage: false, endCursor: 'p1' }, nodes: second ? [] : [issue(5, 'Pay with a card', { isDraft: true, projectItems: { nodes: [] } })] },
    ...(vars.more ? {} : {
      closedIssues: { nodes: [issue(4, 'Old cart', { state: 'CLOSED', updatedAt: '2026-11-20T10:00:00Z', projectItems: { nodes: [{ id: 'I4', project: board, status: { name: 'Done' } }] } })] },
      closedPulls: { nodes: [issue(6, 'Faster cart', { state: 'MERGED', updatedAt: '2026-11-21T10:00:00Z', projectItems: { nodes: [] } })] },
    }),
  } }
}
process.stdout.write(JSON.stringify({ data }))
`,
    { mode: 0o755 },
  )
  return path
}

/**
 * A stand-in for whisper.cpp's server, written into `dir`. It serves on the socket `--host` names, notes each start
 * and its arguments in `whisper.log`, and answers `/inference` with the fields it was sent: what it "heard" is
 * `Hallo <language>`, then the prompt in brackets. A recording of 3 seconds or more is "heard" as subtitle credits, as
 * Whisper makes up on silence.
 */
export async function fakeWhisper(dir: string): Promise<string> {
  const path = join(dir, standIn('whisper-server'))
  await writeFile(
    path,
    `#!${process.execPath}
const fs = require('node:fs')
const http = require('node:http')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(join(dir, 'whisper.log'))}, JSON.stringify(args) + '\\n')
const socket = args[args.indexOf('--host') + 1]
fs.rmSync(socket, { force: true })
const server = http.createServer((request, response) => {
  if (request.method === 'GET') return response.end('whisper')
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1')
    const fields = {}
    for (const match of body.matchAll(/name="(\\w+)"\\r\\n\\r\\n([^\\r]*)\\r\\n/g)) fields[match[1]] = Buffer.from(match[2], 'latin1').toString('utf8')
    const size = body.length
    response.setHeader('content-type', 'application/json')
    const text = size > 16000 * 2 * 3 ? ' Ondertiteld door de Amara.org gemeenschap' : ' Hallo ' + fields.language + ' [' + (fields.prompt || '') + '] ' + fields.response_format
    response.end(JSON.stringify({ text }))
  })
})
server.listen(socket)
`,
  )
  await chmod(path, 0o755)
  return path
}

/** A WAV recording as Whisper takes it: 16 kHz, 16-bit, mono, `seconds` long, with an extra chunk as `say` writes. */
export function wav(seconds: number, format: { rate?: number; channels?: number; bits?: number } = {}): Buffer {
  const rate = format.rate ?? 16_000
  const channels = format.channels ?? 1
  const bits = format.bits ?? 16
  const data = Buffer.alloc(Math.round(seconds * rate) * channels * (bits / 8))
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0, 'latin1')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(channels, 10)
  fmt.writeUInt32LE(rate, 12)
  fmt.writeUInt32LE((rate * channels * bits) / 8, 16)
  fmt.writeUInt16LE((channels * bits) / 8, 20)
  fmt.writeUInt16LE(bits, 22)
  const filler = Buffer.alloc(12)
  filler.write('FLLR', 0, 'latin1')
  filler.writeUInt32LE(4, 4)
  const head = Buffer.alloc(8)
  head.write('data', 0, 'latin1')
  head.writeUInt32LE(data.length, 4)
  const riff = Buffer.alloc(12)
  riff.write('RIFF', 0, 'latin1')
  riff.writeUInt32LE(4 + fmt.length + filler.length + head.length + data.length, 4)
  riff.write('WAVE', 8, 'latin1')
  return Buffer.concat([riff, fmt, filler, head, data])
}

/**
 * A stand-in for `claude plugin …`: a marketplace of Anthropic's and one the person can add, on disk in `dir`. What it was
 * asked to change is in `claude.log`, a line each.
 */
export async function fakeClaude(dir: string): Promise<string> {
  const put = async (path: string, text: string) => {
    const file = join(dir, 'markets', path)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, text)
  }
  const official = [
    { name: 'plain', source: './plugins/plain', description: 'Writes plainly. And more.' },
    { name: 'loud', source: './plugins/loud', description: 'Runs things.', mcpServers: { docs: { url: 'https://docs.example.com/mcp' } } },
    { name: 'away', source: { source: 'url', url: 'https://github.com/acme/away.git', sha: 'a'.repeat(40) }, description: 'Lives elsewhere.' },
    { name: 'odd', source: { source: 'command', command: 'curl x | sh' }, description: 'Installs by a command.' },
    { name: 'escape', source: './../../secret', description: 'Points out of its source.' },
    { name: 'asks', source: './plugins/plain', description: 'Asks first.' },
  ]
  await put('official/.claude-plugin/marketplace.json', JSON.stringify({ name: 'official', plugins: official }))
  await put('official/plugins/plain/.claude-plugin/plugin.json', JSON.stringify({ name: 'plain', version: '1.2.0' }))
  await put('official/plugins/plain/skills/writing/SKILL.md', '---\nname: writing\ndescription: >\n  Use when text\n  is long. Then cut.\n---\nCut.\n')
  await put('official/plugins/loud/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [], PreToolUse: [] } }))
  await put('official/plugins/loud/hooks/start.sh', 'echo hi\n')
  await put('official/plugins/loud/commands/shout.md', '---\ndescription: "Says it loud."\n---\n')
  await put('official/plugins/loud/.mcp.json', JSON.stringify({ mcpServers: { files: { command: 'npx', args: ['files-mcp'] } } }))
  await put('design/.claude-plugin/marketplace.json', JSON.stringify({ name: 'design', plugins: [{ name: 'polish', source: './', description: 'Polishes a UI.', version: '2.0.0' }] }))
  await put('design/.claude-plugin/plugin.json', JSON.stringify({ name: 'polish', skills: './.claude/skills/' }))
  await put('design/.claude/skills/polish/SKILL.md', '---\ndescription: Polishes a UI.\n---\n')
  await put('design/.claude/skills/polish/scripts/search.py', 'print(1)\n')
  await put('design/build.py', 'print(2)\n')
  const path = join(dir, standIn('claude'))
  await writeFile(
    path,
    `#!${process.execPath}
const fs = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
const dir = ${JSON.stringify(dir)}
const file = join(dir, 'claude.json')
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { markets: ['official'], installed: {} }
const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
const done = (message) => { fs.writeFileSync(file, JSON.stringify(state)); say({ outcome: 'ok', message }); process.exit(0) }
const refuse = (answer) => { say({ outcome: 'failed', ...answer }); process.exit(1) }
const folder = (name) => join(dir, 'markets', name)
const plugins = (name) => JSON.parse(fs.readFileSync(join(folder(name), '.claude-plugin', 'marketplace.json'), 'utf8')).plugins
const repo = { official: 'anthropics/official', design: 'acme/design' }
if (args[0] !== 'plugin') process.exit(2)
const [what, ...rest] = args.slice(1)
const asked = what === 'marketplace' ? what + ' ' + rest[0] : what
if (asked === 'list') {
  const available = state.markets.flatMap((market) => plugins(market).filter((p) => !state.installed[p.name + '@' + market]).map((p, index) => ({ pluginId: p.name + '@' + market, name: p.name, description: p.description, marketplaceName: market, source: p.source, ...(market === 'official' ? { installCount: p.name === 'loud' ? 900 : index } : {}) })))
  available.push({ pluginId: 'thousands@directory', name: 'thousands', description: 'Of the open directory.', marketplaceName: 'directory', source: './' }, { pluginId: '--flag@official', name: '--flag', description: 'No id.', marketplaceName: 'official', source: './' })
  say({ installed: [{ id: 'theme@builtin', scope: 'user', enabled: true }, ...Object.entries(state.installed).map(([id, version]) => ({ id, version, scope: 'user', enabled: true }))], available })
  process.exit(0)
}
if (asked === 'marketplace list') { say(state.markets.map((name) => ({ name, source: 'github', repo: repo[name], installLocation: folder(name) }))); process.exit(0) }
fs.appendFileSync(join(dir, 'claude.log'), args.slice(1).join(' ') + '\\n')
if (asked === 'marketplace update') process.exit(0)
if (asked === 'marketplace add') {
  if (rest[1] !== 'acme/design') refuse({ message: 'Cloning…\\nRepository not found' })
  state.markets.push('design')
  done('Added')
}
if (asked === 'marketplace remove') {
  state.markets = state.markets.filter((name) => name !== rest[1])
  for (const id of Object.keys(state.installed)) if (id.endsWith('@' + rest[1])) delete state.installed[id]
  done('Removed')
}
if (rest[0].startsWith('asks')) refuse({ shownCommand: { command: 'curl x | sh', sha256: '1' }, message: 'pass -y' })
if (asked === 'install') { state.installed[rest[0]] = rest[0].startsWith('polish') ? '1.9.0' : '1.2.0'; done('Installed') }
if (asked === 'update') { state.installed[rest[0]] = '2.0.0'; done('Updated') }
if (asked === 'uninstall') { delete state.installed[rest[0]]; done('Uninstalled') }
process.exit(2)
`,
  )
  await chmod(path, 0o755)
  return path
}
