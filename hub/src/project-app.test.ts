import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { type AppShow, type AppView, freePort, NO_LAUNCH_TOGETHER } from './apps.ts'
import type { ChatView } from './chats.ts'
import { projectId } from './projects.ts'
import type { ShowEvent } from './surfaces.ts'
import { type Rig, rig } from './testing.ts'
import { exists } from './worktrees.ts'
import { Web } from './web.ts'

/** The project's own app: the changes of its workflows run together, for the person and for each workflow's Claude. */

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

/** A server that answers with the page as it is on disk now, as a dev server does. */
const SERVER = `
const http = require('node:http')
const fs = require('node:fs')
http.createServer((request, response) => response.end(fs.readFileSync('page.txt', 'utf8'))).listen(Number(process.env.PORT), '127.0.0.1')
`
const LAUNCH = { configurations: [{ name: 'web', program: 'server.js' }] }
const PAGE = Array.from({ length: 9 }, (_, index) => `line ${index + 1}`)
const page = (changes: Record<number, string> = {}) => `${PAGE.map((line, index) => changes[index + 1] ?? line).join('\n')}\n`

let r: Rig
let path: string
let web: Server | undefined
let cart: ChatView
let checkout: ChatView

beforeEach(async () => {
  r = await rig({ worktrees: true })
  path = join(r.dir, 'projects', 'alpha')
  await rm(path, { recursive: true })
  const remote = join(r.dir, 'remote.git')
  git(r.dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(r.dir, 'init', '-q', '-b', 'main', path)
  await writeFile(join(path, 'page.txt'), page())
  await writeFile(join(path, 'server.js'), SERVER)
  await mkdir(join(path, '.claude'))
  await writeFile(join(path, '.claude', 'launch.json'), JSON.stringify(LAUNCH))
  git(path, 'add', '.')
  git(path, 'commit', '-q', '-m', 'one')
  git(path, 'remote', 'add', 'origin', remote)
  git(path, 'push', '-q', '-u', 'origin', 'main')
  git(path, 'remote', 'set-head', 'origin', 'main')
  cart = await r.chats.create({ projectPath: path, title: 'Cart', base: 'main' })
  checkout = await r.chats.create({ projectPath: path, title: 'Checkout', base: 'main' })
})

afterEach(async () => {
  web?.closeAllConnections()
  web?.close()
  web = undefined
  await r.done()
})

async function until<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, limit = 10_000): Promise<T> {
  const end = Date.now() + limit
  for (;;) {
    const found = await check()
    if (found) return found
    if (Date.now() > end) throw new Error(`waited in vain for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

/** The project's own app started as the person starts it, and what it answers once it runs. */
async function started(): Promise<() => Promise<string>> {
  await r.apps.start(path, null, (await r.apps.open(path)).print ?? undefined)
  const run = await until(() => r.apps.running(null, path)?.servers[0]?.state === 'running' && r.apps.running(null, path), 'the app to run')
  return () => fetch(`http://127.0.0.1:${run.servers[0]!.port}/`).then((answer) => answer.text())
}

/** What the person has in sight: the project's own app, a workflow's chat beside it. */
const inSight = (beside: string | null, more: Record<string, unknown> = {}) =>
  r.surfaces.setSight(path, 'app', { chatId: null, beside, server: 'web', path: '/', title: '', selection: null, ...more })

test("the project's own app runs its workflows' changes together, and takes each in as its Claude makes it", async () => {
  await writeFile(join(cart.workdir, 'page.txt'), page({ 1: 'cart' }))
  await r.together.choose(path, { chats: [cart.id, checkout.id] })
  const told: { chatId: string | null; app: AppView }[] = []
  r.apps.on('app', (event) => told.push(event))
  const first = await r.apps.open(path)
  assert.deepEqual([first.chatId, first.servers, first.unconfirmed, first.run], [null, ['web'], ['node server.js'], null])
  assert.deepEqual(first.together?.members.map((member) => [member.chatId, member.state]), [[cart.id, 'in'], [checkout.id, 'in']])
  // Its commands wait for the person, as a workflow's do.
  assert.equal((await r.apps.start(path, null)).run, null)
  const answer = await started()
  assert.equal(await answer(), page({ 1: 'cart' }))
  assert.equal(r.apps.running(cart.id), null)

  // A tool of a workflow in it ran: what it wrote is in the app a moment later, the same server still running.
  const startedAt = r.apps.running(null, path)!.startedAt
  await writeFile(join(checkout.workdir, 'page.txt'), page({ 9: 'checkout' }))
  r.chats.receive(checkout.id, [{ type: 'tool.result', id: 't1', name: 'Write' }])
  await until(async () => (await answer()) === page({ 1: 'cart', 9: 'checkout' }), "the workflow's change to be in the app")
  assert.equal(r.apps.running(null, path)!.startedAt, startedAt)
  assert.deepEqual(told.at(-1)?.chatId, null)

  // A workflow of it that stops leaves the app running, and one archived takes its changes with it.
  await r.chats.stop(cart.id)
  assert.equal(r.apps.runsOwn(path), true)
  await r.chats.archive(cart.id)
  await until(async () => (await answer()) === page({ 9: 'checkout' }), 'the archived one to go')
  await until(() => r.together.view(path)?.members.length === 1, 'the app to say so')
  r.apps.stop(null, path)
  assert.equal(r.apps.running(null, path), null)
  assert.equal(told.at(-1)?.app.run, null)
  assert.deepEqual(told.at(-1)?.app.together?.members.map((member) => member.chatId), [checkout.id])
})

test("a server its launch file keeps on a port runs on a free one in the project's own app, beside a workflow's on that port", async () => {
  const port = await freePort()
  await writeFile(join(cart.workdir, 'page.txt'), page({ 1: 'cart' }))
  await writeFile(join(cart.workdir, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', program: 'server.js', args: ['--port', String(port)], port, autoPort: false }] }))
  await writeFile(join(checkout.workdir, 'page.txt'), page({ 9: 'checkout' }))
  await r.together.choose(path, { chats: [cart.id, checkout.id] })
  assert.deepEqual((await r.apps.open(path)).unconfirmed, ['node server.js --port <a free port>'])
  assert.deepEqual((await r.apps.view(path, cart.id)).unconfirmed, [`node server.js --port ${port}`])
  const answer = await started()
  await r.apps.start(path, cart.id, (await r.apps.view(path, cart.id)).print ?? undefined)
  await until(() => r.apps.running(cart.id)?.servers[0]?.state === 'running', "the workflow's app to run")
  assert.equal(r.apps.running(cart.id)!.servers[0]!.port, port)
  const own = r.apps.running(null, path)!.servers[0]!
  assert.notEqual(own.port, port)
  assert.match(own.output[0] ?? '', new RegExp(`keeps web on port ${port} .* runs it on ${own.port}`))
  assert.equal(await answer(), page({ 1: 'cart', 9: 'checkout' }))
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), page({ 1: 'cart' }))
})

test('a launch file that changed is started again only with commands the person knows; the app runs on till then', async () => {
  await r.together.choose(path, { chats: [cart.id] })
  await started()
  const startedAt = r.apps.running(null, path)!.startedAt
  const events: AppView[] = []
  r.apps.on('app', (event) => events.push(event.app))
  await writeFile(join(cart.workdir, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', program: 'server.js', args: ['--new'] }] }))
  await r.together.look(path)
  const held = await until(() => events.find((app) => app.unconfirmed !== null), 'the page to hear which commands wait')
  assert.deepEqual(held.unconfirmed, ['node server.js --new'])
  assert.equal(r.apps.running(null, path)!.startedAt, startedAt)
  await r.apps.restart(path, null, held.print!)
  assert.notEqual(r.apps.running(null, path)!.startedAt, startedAt)
})

test('a lockfile a workflow changed is installed again before the app starts again', async () => {
  // Stands in for npm: it notes each install, as `npm ci` would make node_modules.
  const bin = join(r.dir, 'bin')
  const log = join(r.dir, 'installs.log')
  await mkdir(bin)
  await writeFile(join(bin, 'npm'), `#!/bin/sh\nmkdir -p node_modules && cat package-lock.json >> ${log}\n`, { mode: 0o755 })
  const before = process.env.PATH
  process.env.PATH = `${bin}:${before}`
  try {
    await writeFile(join(cart.workdir, 'package-lock.json'), '{"v":1}\n')
    await r.together.choose(path, { chats: [cart.id] })
    await started()
    assert.equal(await readFile(log, 'utf8'), '{"v":1}\n')
    await r.apps.restart(path, null)
    await until(() => r.apps.running(null, path)?.servers[0]?.state === 'running', 'the app to run again')
    assert.equal(await readFile(log, 'utf8'), '{"v":1}\n', 'what is installed is not installed again')
    await writeFile(join(cart.workdir, 'package-lock.json'), '{"v":2}\n')
    await r.together.look(path)
    await until(async () => (await readFile(log, 'utf8')) === '{"v":1}\n{"v":2}\n', 'the new lockfile to be installed')
    await until(() => r.apps.running(null, path)?.servers[0]?.state === 'running', 'the app to run with it')
  } finally {
    process.env.PATH = before
  }
})

test("a Claude's show goes to the project's own app while the person has it in sight with its changes in it, else to its own", async () => {
  r.apps.useSlots([await freePort(), await freePort()])
  await r.together.choose(path, { chats: [cart.id] })
  await started()
  const shown: ShowEvent[] = []
  r.surfaces.on('show', (event) => shown.push(event))
  const last = () => shown.at(-1)!.show as AppShow

  inSight(cart.id)
  await writeFile(join(cart.workdir, 'page.txt'), page({ 1: 'just written' }))
  const own = await r.surfaces.show(path, cart.id, 'app', { path: '/cart' })
  assert.equal(own.text, "Shown on the project's own app, which your changes run in with other workflows': the page /cart.")
  assert.deepEqual([last().chatId, last().shared], [cart.id, true])
  assert.equal(r.apps.running(cart.id), null, 'its own app is not started for it')
  // What it shows is there: its changes were taken in first.
  assert.equal(await readFile(join(r.together.folder(path), 'page.txt'), 'utf8'), page({ 1: 'just written' }))

  // Beside another workflow's chat it is offered, and Claude knows.
  inSight(checkout.id)
  assert.match((await r.surfaces.show(path, cart.id, 'app', {})).text, /Another workflow's chat is open beside it: the person is offered this there/)

  // One not in it shows on its own app, and hears why the person does not see it.
  const other = await r.surfaces.show(path, checkout.id, 'app', { path: '/pay' })
  assert.match(other.text, /^Shown on the app: the page \/pay\..*\nThe person has the project's own app open, but the person did not put your workflow in it/s)
  assert.equal(last().shared, undefined)
  assert.notEqual(r.apps.running(checkout.id), null)
  // A workflow's own app in sight is where its shows go, as ever.
  r.surfaces.setSight(path, 'app', { chatId: cart.id, server: 'web', path: '/', title: '', selection: null })
  assert.equal((await r.surfaces.show(path, cart.id, 'app', {})).text.split('\n')[0], 'Shown on the app: the app.')
  assert.equal(last().shared, undefined)
})

test("each Claude hears whose changes the project's own app runs, whether its own are in it, and the marks meant for it", async () => {
  await r.together.choose(path, { chats: [cart.id, checkout.id] })
  const mark = (n: number, note: string, to?: string) => ({ id: `m${n}`, n, kind: 'element', note, targets: [], changes: {}, anchor: '', points: [], box: null, shape: null, path: '/', to })
  inSight(cart.id, { marks: [mark(1, 'rounder'), mark(2, 'for checkout', checkout.id)] })
  const names = [`"Cart" (${cart.branch})`, `"Checkout" (${checkout.branch})`]
  assert.equal(
    r.surfaces.sight(path, 'app', cart.id).text,
    [
      "The person has the project's own app open on the workbench, the server web at /.",
      `It is the project's own app: the changes of these workflows run in it together on main: ${names[0]}, yours; ${names[1]}.`,
      "Yours are in it, as they stand now. An element or a file there that your worktree does not have is another workflow's: leave that to it.",
      `The chat open beside it is that of ${names[0]}, yours.`,
      'Nothing is selected: they select an element with Alt+click, or with Select in Mark up.',
      'Marked up on the page, not sent yet (they come to you as a message when the person sends them):',
      '  1. the page: rounder',
      'Its servers are not running.',
    ].join('\n'),
  )
  assert.match(r.surfaces.sight(path, 'app', checkout.id).text, / {2}2\. the page: for checkout/)
  assert.doesNotMatch(r.surfaces.sight(path, 'app', checkout.id).text, /rounder/)

  await writeFile(join(cart.workdir, 'page.txt'), page({ 5: 'cart' }))
  await writeFile(join(checkout.workdir, 'page.txt'), page({ 5: 'checkout' }))
  await r.together.look(path)
  assert.match(r.surfaces.sight(path, 'app', checkout.id).text, /Yours are not in it: your changes conflict with another workflow's, in page\.txt, so they were left out\. app_show shows them on your own app\./)
})

test("the project's own app stops once nobody has it in sight and its workflows are all stopped, for ten minutes", async () => {
  await r.together.choose(path, { chats: [cart.id] })
  await started()
  const minutes = (count: number) => 1_000_000 + count * 60_000
  r.apps.stopUnused(() => false, minutes(0))
  r.apps.stopUnused(() => false, minutes(30))
  assert.equal(r.apps.runsOwn(path), true, 'a workflow in it still runs')
  await r.chats.stop(cart.id)
  r.apps.stopUnused(() => false, minutes(31))
  r.apps.stopUnused(() => true, minutes(40))
  r.apps.stopUnused(() => false, minutes(42))
  r.apps.stopUnused(() => false, minutes(51))
  assert.equal(r.apps.runsOwn(path), true)
  r.apps.stopUnused(() => false, minutes(52))
  assert.equal(r.apps.runsOwn(path), false)
})

function call(method: string, url: string, body?: unknown): Promise<{ status: number; body: never }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: r.config.port, method, path: url, headers: { 'content-type': 'application/json', 'x-ci': '1' } }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: (text ? JSON.parse(text) : null) as never }))
    })
    sent.on('error', reject)
    sent.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test("the web app reads, fills and runs the project's own app, starts a workflow on its branch, and sends marks from it", async () => {
  web = await new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance).listen()
  const base = `/api/projects/${projectId(path)}`
  const view = async (method: string, url: string, body?: unknown) => (await call(method, `${base}${url}`, body)) as { status: number; body: AppView & { error: string } }
  const first = await view('GET', '/app')
  assert.deepEqual([first.body.chatId, first.body.together?.base, first.body.together?.members.map((member) => member.state)], [null, 'main', ['out', 'out']])
  const filled = await view('PUT', '/app/workflows', { workflows: [cart.id, checkout.id] })
  assert.deepEqual(filled.body.together?.members.map((member) => member.state), ['in', 'in'])
  assert.equal((await view('PUT', '/app/workflows', { workflows: 'all' })).status, 400)
  assert.equal((await view('PUT', '/app/workflows', { workflows: ['nobody'] })).status, 400)
  assert.notEqual((await view('POST', '/app/start', { print: filled.body.print })).body.run, null)
  assert.notEqual(r.apps.running(null, path), null)
  assert.equal((await view('POST', '/app/stop', {})).body.run, null)

  const made = (await call('POST', `${base}/chats`, { base: 'main' })) as { status: number; body: ChatView }
  assert.deepEqual([made.body.base, made.body.baseChosen], ['main', true])
  assert.equal(await exists(made.body.workdir), true)
  assert.equal((await call('POST', `${base}/chats`, { base: 'nope' })).status, 400)

  const marks = [{ id: 'm1', n: 1, kind: 'element', note: 'rounder', targets: [], changes: {}, anchor: '', points: [], box: null, shape: null, path: '/' }]
  await call('POST', `/api/chats/${cart.id}/markup`, { path: '/', title: '', frame: null, marks, shared: true })
  assert.match(r.chats.get(cart.id).queue[0] ?? '', /\(Marked on the project's own app, which also ran the changes of "Checkout" \(chat\/\w+\): what your worktree does not have is theirs\.\)/)
  await call('POST', `/api/chats/${checkout.id}/markup`, { path: '/', title: '', frame: null, marks })
  assert.doesNotMatch(r.chats.get(checkout.id).queue[0] ?? '', /project's own app/)
})

test("without a launch file in what it runs, the project's own app says where one can come from", async () => {
  git(path, 'rm', '-q', '.claude/launch.json')
  git(path, 'commit', '-q', '-m', 'no launch file')
  git(path, 'push', '-q')
  assert.equal((await r.apps.open(path)).error, NO_LAUNCH_TOGETHER)
})
