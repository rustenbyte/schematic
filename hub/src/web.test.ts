import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { serveLink } from './link.ts'
import type { FilesShow } from './files.ts'
import type { MapShow } from './maps.ts'
import type { ShowEvent } from './surfaces.ts'
import { fakeBrowser, fakeGh, fakeSchematic, fakeWhisper, linkOf, png, type Rig, rig, wav } from './testing.ts'
import type { DesktopCommand } from './desktop.ts'
import { contentPolicy, Web } from './web.ts'

let r: Rig
let hub: Web
let web: Server
let link: Server
beforeEach(async () => {
  r = await rig()
  hub = new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance, undefined, undefined, r.sides)
  web = await hub.listen()
  link = await serveLink(r.chats, r.surfaces, r.acceptance)
})
afterEach(async () => {
  web.closeAllConnections()
  web.close()
  link.closeAllConnections()
  link.close()
  await r.done()
})

type Reply = { status: number; body: unknown }

function call(options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; socketPath?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port: options.socketPath === undefined ? r.config.port : undefined,
        socketPath: options.socketPath,
        ...(options.socketPath === undefined ? {} : linkOf(options.socketPath)),
        method: options.method ?? 'GET',
        path: options.path,
        headers: { 'content-type': 'application/json', ...options.headers },
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
      },
    )
    sent.on('error', reject)
    sent.end(options.body === undefined ? undefined : JSON.stringify(options.body))
  })
}

const app = { 'x-ci': '1' }

test('the api lists projects and makes a chat from the app', async () => {
  const projects = await call({ path: '/api/projects' })
  assert.equal(projects.status, 200)
  const [alpha] = projects.body as { id: string; name: string }[]
  assert.equal(alpha?.name, 'alpha')
  const made = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: { title: 'One' } })
  assert.equal(made.status, 200)
  assert.equal((made.body as { title: string }).title, 'One')
})

test('the person puts the projects in an order of their own: kept, from the app only, and checked', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; place: number | null }[]
  assert.equal(alpha?.place, null)
  assert.equal((await call({ method: 'PUT', path: '/api/projects/order', body: { ids: [alpha!.id] } })).status, 403)
  assert.equal((await call({ method: 'PUT', path: '/api/projects/order', headers: app, body: { ids: 'all' } })).status, 400)
  assert.equal((await call({ method: 'PUT', path: '/api/projects/order', headers: app, body: { ids: ['../x'] } })).status, 400)
  const put = await call({ method: 'PUT', path: '/api/projects/order', headers: app, body: { ids: ['gone1', alpha!.id, alpha!.id] } })
  assert.deepEqual(put, { status: 200, body: { ids: ['gone1', alpha!.id] } })
  const [again] = (await call({ path: '/api/projects' })).body as { place: number | null }[]
  assert.equal(again?.place, 1)
  await call({ method: 'PUT', path: '/api/projects/order', headers: app, body: { ids: [] } })
})

test('a new project: where it goes, the repositories to clone (those here open), made from the app only', async () => {
  // alpha is acme/shop's clone.
  await writeFile(join(r.dir, 'projects', 'alpha', '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/shop.git\n')
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  // The label has ~ for the home folder, which holds the test's folder on Windows.
  const places = (await call({ path: '/api/projects/new' })).body as { roots: { path: string; label: string }[]; github: string | null }
  assert.deepEqual(places.roots.map((place) => place.path), [join(r.dir, 'projects')])
  assert.ok(places.roots[0]?.label.endsWith(join(r.dir, 'projects').slice(-30)))
  assert.equal(places.github, 'gh is not set up for the hub: set ghBin in its config.')
  assert.deepEqual(await call({ path: '/api/projects/new/repos' }), { status: 400, body: { error: 'gh is not set up for the hub: set ghBin in its config.' } })
  r.config.ghBin = await fakeGh(r.dir)
  assert.equal(((await call({ path: '/api/projects/new' })).body as { github: unknown }).github, null)
  const { repos } = (await call({ path: '/api/projects/new/repos' })).body as { repos: { name: string; project: string | null }[] }
  assert.deepEqual(
    repos.map((repo) => [repo.name, repo.project]),
    [
      ['acme/shop', alpha!.id],
      ['me/notes', null],
    ],
  )
  // Made from the app only, and checked.
  assert.equal((await call({ method: 'POST', path: '/api/projects', body: { from: 'new', name: 'notes' } })).status, 403)
  assert.equal((await call({ method: 'POST', path: '/api/projects', headers: app, body: { from: 'new', name: '../notes' } })).status, 400)
  const config = join(r.dir, 'gitconfig')
  await writeFile(config, '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n')
  process.env.GIT_CONFIG_GLOBAL = config
  // Git for Windows names a first branch of its own (`init.defaultBranch`) in the system's config: the test has none.
  if (process.platform === 'win32') process.env.GIT_CONFIG_NOSYSTEM = '1'
  const made = await call({ method: 'POST', path: '/api/projects', headers: app, body: { from: 'new', name: 'notes', description: 'Things' } }).finally(() => {
    delete process.env.GIT_CONFIG_GLOBAL
    if (process.platform === 'win32') delete process.env.GIT_CONFIG_NOSYSTEM
  })
  assert.equal(made.status, 200)
  const notes = made.body as { id: string; name: string; path: string; branch: string; github: string | null }
  assert.deepEqual({ name: notes.name, path: notes.path, branch: notes.branch, github: notes.github }, { name: 'notes', path: join(r.dir, 'projects', 'notes'), branch: 'main', github: null })
  assert.deepEqual(
    ((await call({ path: '/api/projects' })).body as { id: string }[]).map((project) => project.id),
    [alpha!.id, notes.id],
  )
  const again = await call({ method: 'POST', path: '/api/projects', headers: app, body: { from: 'new', name: 'notes' } })
  assert.equal(again.status, 400)
  assert.match((again.body as { error: string }).error, /there is a folder .*notes already/)
})

test('the app discards a new chat it left with nothing sent; one with a message stays', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const made = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  const kept = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  await call({ method: 'POST', path: `/api/chats/${kept.id}/send`, headers: app, body: { text: 'hello' } })
  assert.equal((await call({ method: 'POST', path: `/api/chats/${made.id}/discard`, body: {} })).status, 403)
  assert.deepEqual(await call({ method: 'POST', path: `/api/chats/${made.id}/discard`, headers: app, body: {} }), { status: 200, body: { discarded: true } })
  assert.equal((await call({ path: `/api/chats/${made.id}` })).status, 400)
  assert.deepEqual(await call({ method: 'POST', path: `/api/chats/${kept.id}/discard`, headers: app, body: {} }), { status: 200, body: { discarded: false } })
  assert.deepEqual(((await call({ path: '/api/chats' })).body as { id: string }[]).map((chat) => chat.id), [kept.id])
})

test('the app archives many chats at once: which went, and which could not and why', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const make = async () => ((await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }).id
  const [first, second, kept] = [await make(), await make(), await make()]
  const archive = (body: unknown, headers: Record<string, string> = app) => call({ method: 'POST', path: '/api/chats/archive', headers, body })
  assert.equal((await archive({ ids: [first] }, {})).status, 403)
  for (const ids of [undefined, 'all', [], [1]]) assert.equal((await archive({ ids })).status, 400)

  const answer = await archive({ ids: [first, second, 'nope'] })
  assert.equal(answer.status, 200)
  const { archived, failed } = answer.body as { archived: { id: string; archived: boolean; status: string }[]; failed: { id: string; error: string }[] }
  assert.deepEqual(archived.map((chat) => [chat.id, chat.archived, chat.status]), [[first, true, 'stopped'], [second, true, 'stopped']])
  assert.deepEqual(failed.map((one) => one.id), ['nope'])
  assert.notEqual(failed[0]!.error, '')
  assert.deepEqual(((await call({ path: '/api/chats' })).body as { id: string }[]).map((chat) => chat.id), [kept])
})

test('a change without the app header is refused, so another site cannot send prompts', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const refused = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, body: {} })
  assert.equal(refused.status, 403)
  const foreign = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: { ...app, origin: 'https://evil.example' }, body: {} })
  assert.equal(foreign.status, 403)
})

test('Reload newest asks the hub when it started, and only the app has it brought up to its folder', async () => {
  const asked = await call({ path: '/api/live' })
  assert.equal(asked.status, 200)
  assert.equal(typeof (asked.body as { started: unknown }).started, 'number')
  assert.equal((await call({ method: 'POST', path: '/api/live', body: {} })).status, 403)
  // A hub that runs from no checkout of its own has nothing to bring up: the app reloads all the same.
  assert.deepEqual(await call({ method: 'POST', path: '/api/live', headers: app, body: {} }), { status: 400, body: { error: 'this hub runs from no checkout of schematic' } })
})

test('a page elsewhere cannot make the hub read: not another site, not an app on another port of this machine', async () => {
  assert.equal((await call({ path: '/api/chats', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await call({ path: '/api/chats', headers: { 'sec-fetch-site': 'same-site' } })).status, 403)
  assert.equal((await call({ path: '/api/stream', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  assert.equal((await call({ path: `/api/projects/${alpha!.id}/map/states`, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  // The app's own reads, and an address opened in a tab.
  assert.equal((await call({ path: '/api/chats', headers: { 'sec-fetch-site': 'same-origin' } })).status, 200)
  assert.equal((await call({ path: '/api/chats', headers: { 'sec-fetch-site': 'none' } })).status, 200)
})

test("the app's pages run the hub's own files only, and frame the slots on the name they were asked by", async () => {
  assert.equal(
    contentPolicy(['http://127.0.0.1:4410']),
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-src http://127.0.0.1:4410; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'",
  )
  assert.match(contentPolicy([]), /frame-src 'none'/)
  await mkdir(r.config.webDir, { recursive: true })
  await writeFile(join(r.config.webDir, 'index.html'), '<!doctype html><app-root></app-root>')
  const page = (headers: Record<string, string>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      request({ host: '127.0.0.1', port: r.config.port, path: '/c/abc', headers }, (response) => {
        response.resume()
        resolve({ status: response.statusCode, ...response.headers })
      })
        .on('error', reject)
        .end()
    })
  // No slot, no frame; with slots, theirs alone.
  assert.match(String((await page({}))['content-security-policy']), /frame-src 'none';/)
  const slots = (r.config.appPorts = [4410, 4411])
  const local = await page({})
  assert.equal(local.status, 200)
  assert.match(String(local['content-security-policy']), /script-src 'self';/)
  assert.ok(String(local['content-security-policy']).includes(`frame-src ${slots.map((slot) => `http://127.0.0.1:${slot}`).join(' ')};`))
  assert.equal(local['cross-origin-opener-policy'], 'same-origin')
  assert.equal(local['cross-origin-resource-policy'], 'same-origin')
  const named = await page({ host: `localhost:${r.config.port}` })
  assert.ok(String(named['content-security-policy']).includes(`frame-src ${slots.map((slot) => `http://localhost:${slot}`).join(' ')};`))
  const tailnet = await page({ host: 'mac.tail1.ts.net', 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.9' })
  assert.ok(String(tailnet['content-security-policy']).includes(`frame-src ${slots.map((slot) => `https://mac.tail1.ts.net:${slot}`).join(' ')};`))
})

test('a tailnet request needs an allowed login', async () => {
  const stranger = await call({ path: '/api/me', headers: { 'tailscale-user-login': 'x@example.com', 'x-forwarded-for': '100.64.0.9' } })
  assert.equal(stranger.status, 403)
  const me = await call({ path: '/api/me', headers: { 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.9' } })
  assert.deepEqual((me.body as { login: string }).login, 'me@example.com')
})

test('a user mistake is a 400 with its reason', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  const refused = await call({ method: 'POST', path: `/api/chats/${chat.id}/send`, headers: app, body: { text: '/effort extreme' } })
  assert.equal(refused.status, 400)
  assert.match((refused.body as { error: string }).error, /low, medium, high/)
})

test('verbose is a setting of each chat: quiet at first, kept once changed, and the title stays', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const made = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: { title: 'One' } })).body as { id: string; verbose: boolean }
  const other = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  assert.equal(made.verbose, false)
  const patched = await call({ method: 'PATCH', path: `/api/chats/${made.id}`, headers: app, body: { verbose: true } })
  assert.equal(patched.status, 200)
  assert.deepEqual([(patched.body as { verbose: boolean }).verbose, (patched.body as { title: string }).title], [true, 'One'])
  assert.equal(r.store.chat(made.id)!.verbose, true)
  assert.equal(r.store.chat(other.id)!.verbose, false)
  const wrong = await call({ method: 'PATCH', path: `/api/chats/${made.id}`, headers: app, body: { verbose: 'yes' } })
  assert.equal(wrong.status, 400)
  const empty = await call({ method: 'PATCH', path: `/api/chats/${made.id}`, headers: app, body: {} })
  assert.equal(empty.status, 400)
})

test('the plugin link needs the chat secret, and its events reach the chat', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string; sessionId: string }
  const socketPath = r.chats.socketPath
  const wrong = await call({ socketPath, method: 'POST', path: `/link/${chat.id}/events`, headers: { 'x-ci-secret': 'nope' }, body: { type: 'hello' } })
  assert.equal(wrong.status, 403)
  const secret = r.store.chat(chat.id)!.secret
  const ok = await call({
    socketPath,
    method: 'POST',
    path: `/link/${chat.id}/events`,
    headers: { 'x-ci-secret': secret },
    body: [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }],
  })
  assert.equal(ok.status, 200)
  assert.equal(r.chats.get(chat.id).status, 'idle')
  const inbox = await call({ socketPath, path: `/link/${chat.id}/inbox`, headers: { 'x-ci-secret': secret } })
  assert.deepEqual(inbox.body, [{ type: 'commands' }, { type: 'usage' }])
})

/** A request with bytes for a body, answered with bytes and headers. */
function bytes(options: { method?: string; path: string; headers?: Record<string, string>; body?: Buffer; socketPath?: string }) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port: options.socketPath === undefined ? r.config.port : undefined, socketPath: options.socketPath, ...(options.socketPath === undefined ? {} : linkOf(options.socketPath)), method: options.method ?? 'GET', path: options.path, headers: options.headers },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }))
      },
    )
    sent.on('error', reject)
    sent.end(options.body)
  })
}

test("the plugin hands the hub a tool result's image, and the app gets it by its id", async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  const socketPath = r.chats.socketPath
  const secret = r.store.chat(chat.id)!.secret
  const shot = png(1280, 800)
  const upload = (body: Buffer, key = secret) =>
    bytes({ socketPath, method: 'POST', path: `/link/${chat.id}/images`, headers: { 'content-type': 'image/png', 'x-ci-secret': key }, body })
  assert.equal((await upload(shot, 'nope')).status, 403)
  const refused = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))
  assert.equal(refused.status, 400, 'only PNG, JPEG, GIF and WebP, whatever the sender calls it')
  const kept = await upload(shot)
  assert.equal(kept.status, 200)
  const ref = JSON.parse(kept.body.toString()) as { id: string; type: string; width: number; height: number }
  assert.deepEqual({ ...ref, id: undefined }, { id: undefined, type: 'image/png', width: 1280, height: 800 })
  assert.equal(JSON.parse((await upload(shot)).body.toString()).id, ref.id, 'the same picture again is the same image')

  const served = await bytes({ path: `/api/images/${ref.id}` })
  assert.equal(served.status, 200)
  assert.equal(served.headers['content-type'], 'image/png')
  assert.match(String(served.headers['content-security-policy']), /sandbox/)
  assert.match(String(served.headers['cache-control']), /immutable/)
  assert.deepEqual(served.body, shot)
  assert.equal((await bytes({ path: `/api/images/${'0'.repeat(64)}` })).status, 404)
})

test("a project's files are read through the api, never outside the project", async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const root = join(r.dir, 'projects', 'alpha')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'main.ts'), 'console.log("hi")\n')
  const tree = await call({ path: `/api/projects/${alpha!.id}/tree?path=` })
  assert.deepEqual((tree.body as { entries: { name: string }[] }).entries.map((entry) => entry.name), ['src'])
  const file = await call({ path: `/api/projects/${alpha!.id}/file?path=src/main.ts` })
  assert.equal((file.body as { text: string }).text, 'console.log("hi")\n')
  const found = await call({ path: `/api/projects/${alpha!.id}/find?q=main` })
  assert.deepEqual((found.body as { files: { path: string }[] }).files.map((each) => each.path), ['src/main.ts'])
  const grep = await call({ path: `/api/projects/${alpha!.id}/grep?q=console` })
  assert.deepEqual((grep.body as { matches: unknown[] }).matches, [{ path: 'src/main.ts', line: 1, text: 'console.log("hi")' }])
  const outside = await call({ path: `/api/projects/${alpha!.id}/file?path=${encodeURIComponent('../../hub.db')}` })
  assert.equal(outside.status, 400)
})

test("a project's branches are listed, read at their commit without a switch, and its folder switched from the app only", async () => {
  const root = join(r.dir, 'projects', 'alpha')
  await rm(join(root, '.git'), { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  await writeFile(join(root, 'main.ts'), 'on main\n')
  git('add', '.')
  git('commit', '-q', '-m', 'one')
  git('switch', '-q', '-c', 'release')
  await writeFile(join(root, 'main.ts'), 'on release\n')
  git('commit', '-q', '-am', 'two')
  const release = git('rev-parse', 'HEAD')
  git('switch', '-q', 'main')
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; branch: string }[]
  assert.equal(alpha?.branch, 'main')
  const listed = (await call({ path: `/api/projects/${alpha!.id}/branches` })).body as { current: string; branches: { name: string; ref: string; sha: string }[] }
  assert.equal(listed.current, 'main')
  assert.deepEqual(listed.branches.map((branch) => branch.name).sort(), ['main', 'release'])
  assert.equal(listed.branches.find((branch) => branch.name === 'release')?.sha, release)
  // The release branch, read where the folder is on main.
  const file = await call({ path: `/api/projects/${alpha!.id}/file?path=main.ts&at=${release}` })
  assert.equal((file.body as { text: string }).text, 'on release\n')
  const tree = await call({ path: `/api/projects/${alpha!.id}/tree?path=&at=${release}` })
  assert.deepEqual((tree.body as { entries: { name: string }[] }).entries.map((entry) => entry.name), ['main.ts'])
  const grep = await call({ path: `/api/projects/${alpha!.id}/grep?q=release&at=${release}` })
  assert.deepEqual((grep.body as { matches: unknown[] }).matches, [{ path: 'main.ts', line: 1, text: 'on release' }])
  assert.equal(((await call({ path: `/api/projects/${alpha!.id}/file?path=main.ts` })).body as { text: string }).text, 'on main\n')
  assert.equal((await call({ path: `/api/projects/${alpha!.id}/file?path=main.ts&at=main` })).status, 400)
  // Switching the folder: only from the app, and only to a branch it has.
  assert.equal((await call({ method: 'POST', path: `/api/projects/${alpha!.id}/switch`, body: { ref: 'refs/heads/release' } })).status, 403)
  assert.equal((await call({ method: 'POST', path: `/api/projects/${alpha!.id}/switch`, headers: app, body: { ref: 'refs/heads/nope' } })).status, 400)
  const switched = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/switch`, headers: app, body: { ref: 'refs/heads/release' } })
  assert.equal(switched.status, 200)
  assert.deepEqual(switched.body, { branch: 'release', created: false, project: { ...(switched.body as { project: object }).project, branch: 'release' } })
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'release')
  assert.equal(((await call({ path: '/api/projects' })).body as { branch: string }[])[0]?.branch, 'release')
})

test('a file opens, or shows in Finder or Explorer, for a page on this machine only, and never runs', { skip: !['darwin', 'win32'].includes(process.platform) && 'no file manager here' }, async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const root = join(r.dir, 'projects', 'alpha')
  await mkdir(join(root, 'bin'), { recursive: true })
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  await writeFile(join(root, 'bin', 'deploy'), '#!/bin/sh\n')
  await chmod(join(root, 'bin', 'deploy'), 0o755)
  const launched: DesktopCommand[] = []
  hub.launch = async (command) => void launched.push(command)
  const real = await realpath(root)
  const tailnet = { 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.9' }
  const windows = process.platform === 'win32'
  // A page here is told what shows the files; one on a phone is not, and cannot have them opened.
  assert.equal(((await call({ path: '/api/me' })).body as { fileManager: string }).fileManager, windows ? 'Explorer' : 'Finder')
  assert.equal(((await call({ path: '/api/me', headers: tailnet })).body as { fileManager: string | null }).fileManager, null)
  const open = (body: unknown, headers: Record<string, string> = {}) => call({ method: 'POST', path: `/api/projects/${alpha!.id}/open`, headers: { ...app, ...headers }, body })
  assert.equal((await open({ path: 'notes.md' }, tailnet)).status, 403)
  assert.equal((await call({ method: 'POST', path: `/api/projects/${alpha!.id}/open`, body: { path: 'notes.md' } })).status, 403)
  assert.deepEqual(launched, [])
  assert.deepEqual(await open({ path: 'notes.md' }), { status: 200, body: { way: 'open' } })
  assert.deepEqual(await open({ path: 'bin', reveal: true }), { status: 200, body: { way: 'reveal' } })
  assert.deepEqual(await open({ path: '', reveal: true }), { status: 200, body: { way: 'reveal' } })
  // A folder is shown, not opened; nothing outside the project.
  assert.equal((await open({ path: 'bin' })).status, 400)
  assert.equal((await open({ path: '../../hub.db', reveal: true })).status, 400)
  if (windows) {
    assert.deepEqual(launched, [
      { bin: 'explorer.exe', args: [`"${join(real, 'notes.md')}"`], verbatim: true },
      { bin: 'explorer.exe', args: [`/select,"${join(real, 'bin')}"`], verbatim: true },
      { bin: 'explorer.exe', args: [`/select,"${real}"`], verbatim: true },
    ])
  } else {
    // What Terminal would run opens as text.
    assert.deepEqual(await open({ path: 'bin/deploy' }), { status: 200, body: { way: 'text' } })
    assert.deepEqual(launched, [
      { bin: 'open', args: [join(real, 'notes.md')] },
      { bin: 'open', args: ['-R', join(real, 'bin')] },
      { bin: 'open', args: ['-R', real] },
      { bin: 'open', args: ['-t', join(real, 'bin', 'deploy')] },
    ])
  }
})

test("a chat in its own worktree has its files read from there, by the worktree's id", async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string }
  const worktree = join(r.dir, 'projects', 'alpha', '.claude', 'worktrees', chat.id)
  await mkdir(worktree, { recursive: true })
  await writeFile(join(worktree, 'notes.md'), 'on the branch\n')
  r.store.updateChat(chat.id, { worktree, branch: `chat/${chat.id}` })
  const seen = (await call({ path: `/api/chats/${chat.id}` })).body as { workdir: string; workdirId: string; projectId: string }
  assert.equal(seen.workdir, worktree)
  assert.notEqual(seen.workdirId, seen.projectId)
  const file = await call({ path: `/api/projects/${seen.workdirId}/file?path=notes.md` })
  assert.equal((file.body as { text: string }).text, 'on the branch\n')
  assert.equal((await call({ path: `/api/projects/${alpha!.id}/file?path=notes.md` })).status, 400)
  assert.equal((await call({ path: '/api/projects/nothing/tree?path=' })).status, 400)
  // What the person has open in those files is in sight in the project, for the chat's Claude.
  const put = await call({ method: 'PUT', path: `/api/projects/${seen.workdirId}/files/sight`, headers: app, body: { path: 'notes.md', line: 1, end: null, visible: [1, 1] } })
  assert.equal(put.status, 200)
  assert.match(r.surfaces.sight(((await call({ path: `/api/projects/${alpha!.id}` })).body as { path: string }).path, 'files', chat.id).text, /`notes\.md` open/)
})

test('an image is sent sandboxed, so an SVG opened on its own runs nothing', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  await writeFile(join(r.dir, 'projects', 'alpha', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const headers = await new Promise<Record<string, unknown>>((resolve, reject) => {
    request({ host: '127.0.0.1', port: r.config.port, path: `/api/projects/${alpha!.id}/raw?path=icon.svg` }, (response) => {
      response.resume()
      resolve({ status: response.statusCode, ...response.headers })
    })
      .on('error', reject)
      .end()
  })
  assert.equal(headers.status, 200)
  assert.equal(headers['content-type'], 'image/svg+xml')
  assert.match(String(headers['content-security-policy']), /sandbox/)
  assert.equal(headers['x-content-type-options'], 'nosniff')
})

test('a device subscribes for notifications: a first one goes out at once, and a refusal is said', async () => {
  const key = (await call({ path: '/api/push' })).body as { publicKey: string }
  assert.equal(Buffer.from(key.publicKey, 'base64url').length, 65)
  const phone = fakeBrowser()
  const made = await call({ method: 'POST', path: '/api/push/subscribe', headers: app, body: { ...phone.subscription, expirationTime: null } })
  assert.equal(made.status, 200)
  assert.equal(r.store.pushSubscriptions().length, 1)
  const first = phone.open(r.pushService.sent[0]!.init.body as Uint8Array) as { notification: { title: string } }
  assert.equal(first.notification.title, 'Notifications are on')
  // The app says it again at each start: that sends nothing.
  await call({ method: 'POST', path: '/api/push/subscribe', headers: app, body: phone.subscription })
  assert.equal(r.pushService.sent.length, 1)
  await call({ method: 'POST', path: '/api/push/unsubscribe', headers: app, body: { endpoint: phone.subscription.endpoint } })
  assert.deepEqual(r.store.pushSubscriptions(), [])

  r.pushService.status = 403
  const refused = await call({ method: 'POST', path: '/api/push/subscribe', headers: app, body: fakeBrowser().subscription })
  assert.equal(refused.status, 400)
  assert.match((refused.body as { error: string }).error, /refused the test notification: 403/)
  assert.deepEqual(r.store.pushSubscriptions(), [])
  const elsewhere = await call({ method: 'POST', path: '/api/push/subscribe', headers: app, body: fakeBrowser('https://example.com/x').subscription })
  assert.equal(elsewhere.status, 400)
})

test('the app says which chat someone is using, and when nobody is', async () => {
  assert.equal((await call({ method: 'POST', path: '/api/presence', headers: app, body: { client: 'w1', chat: 'c1' } })).status, 200)
  assert.equal(r.push.watched('c1'), true)
  await call({ method: 'POST', path: '/api/presence', headers: app, body: { client: 'w1', chat: null } })
  assert.equal(r.push.watched('c1'), false)
  assert.equal((await call({ method: 'POST', path: '/api/presence', headers: app, body: { client: 'w1', chat: 3 } })).status, 400)
  assert.equal((await call({ method: 'POST', path: '/api/presence', body: { client: 'w1', chat: 'c1' } })).status, 403)
})

// The paths without a surface are the map's, as the plugin of a chat started before the other surfaces asks.
test('Claude shows the person parts of the map, and asks what they have in sight', async () => {
  r.config.schematicBin = await fakeSchematic(r.dir)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; path: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string; projectPath: string }
  const link = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  const none = await call({ ...link, path: `/link/${chat.id}/sight` })
  assert.match((none.body as { text: string }).text, /does not have the schema open/)

  const shown: ShowEvent[] = []
  r.surfaces.on('show', (event) => shown.push(event))
  const show = await call({
    ...link,
    method: 'POST',
    path: `/link/${chat.id}/show`,
    body: { parts: ['orders', 'nope'], wires: [{ from: 'orders', to: 'store' }], note: 'Where an order goes' },
  })
  assert.equal(show.status, 200)
  const said = (show.body as { text: string }).text
  assert.match(said, /the sheet `shop` at the container level, with orders \(`shop.orders`\), the wire orders → store lit/)
  assert.match(said, /Not on the schema: `nope` \(did you mean `shop.hope`\?\)/)
  assert.match(said, /The schema is not open now/)
  assert.equal(shown.length, 1)
  assert.equal(shown[0]!.projectPath, chat.projectPath)
  assert.equal(shown[0]!.surface, 'map')
  const first = shown[0]!.show as MapShow
  assert.deepEqual(
    { chatId: first.chatId, sheet: first.sheet, parts: first.parts, wires: first.wires, note: first.note },
    { chatId: chat.id, sheet: 'shop', parts: ['shop.orders'], wires: [['shop.orders', 'shop.store']], note: 'Where an order goes' },
  )

  const nothing = await call({ ...link, method: 'POST', path: `/link/${chat.id}/show`, body: { parts: ['nothing'] } })
  assert.match((nothing.body as { text: string }).text, /^Nothing was shown\.\nNot on the schema: `nothing`\.$/)
  assert.equal(shown.length, 1)
  const wrong = await call({ ...link, method: 'POST', path: `/link/${chat.id}/show`, body: { parts: 'orders' } })
  assert.deepEqual([wrong.status, wrong.body], [400, { error: 'parts is a list of names' }])

  const sight = {
    state: 'working',
    base: null,
    sheet: 'shop',
    sheetTitle: 'shop',
    level: 'container',
    selected: [{ id: 'shop.orders', title: 'orders', kind: 'module', path: 'shop/orders.py' }],
    parts: [
      { id: 'shop.orders', title: 'orders', kind: 'module', path: 'shop/orders.py' },
      { id: 'shop.store', title: 'store', kind: 'module', path: 'shop/store.py' },
    ],
    flow: null,
  }
  assert.equal((await call({ method: 'PUT', path: `/api/projects/${alpha!.id}/map/sight`, headers: app, body: sight })).status, 200)
  const seen = (await call({ ...link, path: `/link/${chat.id}/sight` })).body as { text: string }
  assert.equal(
    seen.text,
    [
      'The person is looking at the sheet `shop` (shop) at the container level, drawn from working.',
      'Selected: orders (`shop.orders`, module, shop/orders.py).',
      'On the sheet: orders (`shop.orders`), store (`shop.store`).',
    ].join('\n'),
  )
  const again = await call({ ...link, method: 'POST', path: `/link/${chat.id}/show`, body: { parts: ['store'] } })
  assert.doesNotMatch((again.body as { text: string }).text, /not open/)
  assert.equal((await call({ method: 'DELETE', path: `/api/projects/${alpha!.id}/map/sight`, headers: app })).status, 200)
  assert.match(((await call({ ...link, path: `/link/${chat.id}/sight` })).body as { text: string }).text, /does not have the schema open/)
})

test('Claude proposes what a plan would add, change and remove, drawn on the map scanned since the code changed', async () => {
  r.config.schematicBin = await fakeSchematic(r.dir)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; path: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string; projectPath: string }
  const link = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  const shown: ShowEvent[] = []
  r.surfaces.on('show', (event) => shown.push(event))
  // A file written after the scan (at 1000 ms): the map is scanned again before the plan is drawn on it.
  execFileSync('git', ['-C', alpha!.path, 'init', '-q'])
  await writeFile(join(alpha!.path, 'changed.py'), 'x = 1\n')
  const proposed = await call({
    ...link,
    method: 'POST',
    path: `/link/${chat.id}/map/show`,
    body: {
      added: [{ name: 'notes.py', in: 'shop' }],
      changed: ['orders', 'nothing'],
      wires: [{ from: 'notes.py', to: 'orders', status: 'added' }],
      parts: ['store'],
      note: 'The plan',
    },
  })
  assert.equal(proposed.status, 200)
  assert.equal(
    (proposed.body as { text: string }).text,
    [
      'Proposed on the schema: the sheet `shop` at the container level, with store (`shop.store`) lit, as the plan would change it: added notes (`shop.notes`); changed orders (`shop.orders`); calls 1 added.',
      'Not on the schema: `nothing`.',
      'The code changed since the last scan: the schema was scanned again first.',
      'The schema is not open now: the person sees this when they open it from your message.',
    ].join('\n'),
  )
  const show = shown.at(-1)!.show as MapShow
  assert.deepEqual(show.proposal?.added.map((planned) => planned.id), ['shop.notes'])
  assert.deepEqual(show.parts, ['shop.store'])
  assert.ok(show.elements.some((element) => element.id === 'shop.notes'))
  const bad = async (body: unknown) => (await call({ ...link, method: 'POST', path: `/link/${chat.id}/map/show`, body })).body
  assert.deepEqual(await bad({ added: [{ name: 'notes.py' }] }), { error: 'each added is { name, in }: what it is called, and the folder, file or class it goes in' })
  assert.deepEqual(await bad({ added: [{ name: 'x', in: 'shop', kind: 'table' }] }), { error: 'an added kind is one of folder, file, class, function' })
  assert.deepEqual(await bad({ wires: [{ from: 'a', to: 'b', status: 'moved' }] }), { error: "a wire's status is one of added, changed, removed" })
  // A plain show carries no proposal.
  await call({ ...link, method: 'POST', path: `/link/${chat.id}/map/show`, body: { parts: ['orders'] } })
  assert.equal((shown.at(-1)!.show as MapShow).proposal, null)
})

test('each surface has its own show and sight: the map by name, and the files', async () => {
  r.config.schematicBin = await fakeSchematic(r.dir)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; path: string }[]
  await mkdir(join(alpha!.path, 'src'), { recursive: true })
  await writeFile(join(alpha!.path, 'src', 'orders.ts'), Array.from({ length: 20 }, (_, index) => `// line ${index + 1}`).join('\n') + '\n')
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string; projectPath: string }
  const link = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  const shown: ShowEvent[] = []
  r.surfaces.on('show', (event) => shown.push(event))

  // The map, named.
  const map = await call({ ...link, method: 'POST', path: `/link/${chat.id}/map/show`, body: { parts: ['orders'] } })
  assert.match((map.body as { text: string }).text, /^Shown on the schema: the sheet `shop`/)
  assert.match(((await call({ ...link, path: `/link/${chat.id}/map/sight` })).body as { text: string }).text, /does not have the schema open/)

  // The files: nothing open, then a file open with lines in sight and one marked.
  assert.equal(
    ((await call({ ...link, path: `/link/${chat.id}/files/sight` })).body as { text: string }).text,
    "The person does not have the project's files open. Show them something there with files_show.",
  )
  const sight = (body: unknown) => call({ method: 'PUT', path: `/api/projects/${alpha!.id}/files/sight`, headers: app, body })
  assert.equal((await sight({ path: null })).status, 200)
  assert.equal(((await call({ ...link, path: `/link/${chat.id}/files/sight` })).body as { text: string }).text, "The person has the project's files open, with no file open in them.")
  await sight({ path: 'src/orders.ts', line: 4, end: null, visible: [1, 18] })
  assert.equal(
    ((await call({ ...link, path: `/link/${chat.id}/files/sight` })).body as { text: string }).text,
    'The person has `src/orders.ts` open in the files, lines 1–18 in sight. Line 4 is marked.',
  )
  assert.deepEqual(await sight({ path: 3 }), { status: 400, body: { error: 'path must be text, or null' } })

  // Claude shows lines of a file, by its path in the project or in full; what is past the end is not there.
  const lines = await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/show`, body: { path: join(alpha!.path, 'src/orders.ts'), line: 7, end: 40, note: 'The total' } })
  assert.equal((lines.body as { text: string }).text, 'Shown in the files: `src/orders.ts`, lines 7–20 marked.')
  assert.equal(shown.at(-1)!.surface, 'files')
  const told = shown.at(-1)!.show as FilesShow
  assert.deepEqual({ chatId: told.chatId, path: told.path, line: told.line, end: told.end, note: told.note }, { chatId: chat.id, path: 'src/orders.ts', line: 7, end: 20, note: 'The total' })
  // A chat in a worktree of its own names the file there: the same path in the project, read where the chat has it.
  const own = await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/show`, body: { path: join(alpha!.path, '.claude', 'worktrees', chat.id, 'src/orders.ts'), line: 2 } })
  assert.equal((own.body as { text: string }).text, 'Shown in the files: `src/orders.ts`, line 2 marked.')
  const worktree = join(alpha!.path, '.claude', 'worktrees', chat.id)
  await mkdir(join(worktree, 'src'), { recursive: true })
  await writeFile(join(worktree, 'src/orders.ts'), 'a\nb\nc\nd\nwith more lines on the branch\n'.repeat(5))
  const branch = await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/show`, body: { path: join(worktree, 'src/orders.ts'), line: 24 } })
  assert.equal((branch.body as { text: string }).text, 'Shown in the files: `src/orders.ts`, line 24 marked.')
  await rm(worktree, { recursive: true })
  const bad = async (body: unknown) => (await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/show`, body })).body
  assert.deepEqual(await bad({ path: 'src/orders.ts', line: 21 }), { error: 'src/orders.ts has 20 lines' })
  assert.deepEqual(await bad({ path: 'src/nope.ts' }), { error: 'src/nope.ts is not there' })
  assert.deepEqual(await bad({ path: '/etc/hosts' }), { error: '/etc/hosts is not in this project' })
  assert.deepEqual(await bad({ path: '../outside' }), { error: '../outside is outside the project' })
  assert.deepEqual(await bad({ path: 'src', line: 1 }), { error: 'src is a folder' })
  assert.deepEqual(await bad({ line: 1 }), { error: 'path names the file to show' })

  // Once the person leaves the files, Claude hears that its show waits for them.
  assert.equal((await call({ method: 'DELETE', path: `/api/projects/${alpha!.id}/files/sight`, headers: app })).status, 200)
  const later = await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/show`, body: { path: 'src/orders.ts' } })
  assert.equal((later.body as { text: string }).text, 'Shown in the files: `src/orders.ts`.\nThe files are not open now: the person sees this when they open it from your message.')

  // A surface there is not, and paths that are not a surface's.
  assert.deepEqual(await call({ ...link, path: `/link/${chat.id}/nowhere/sight` }), { status: 400, body: { error: 'no surface nowhere' } })
  assert.equal((await call({ method: 'PUT', path: `/api/projects/${alpha!.id}/nowhere/sight`, headers: app, body: {} })).status, 400)
  assert.equal((await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/events`, body: [] })).status, 404)
  assert.equal((await call({ ...link, method: 'POST', path: `/link/${chat.id}/files/sight` })).status, 405)
})

test('speech off says so: the app hides the mic, and a recording is refused with the reason', async () => {
  assert.equal(((await call({ path: '/api/me' })).body as { speech: boolean }).speech, false)
  const sent = await bytes({ method: 'POST', path: '/api/speech', headers: { ...app, 'content-type': 'audio/wav' }, body: wav(1) })
  assert.equal(sent.status, 409)
  assert.deepEqual(JSON.parse(sent.body.toString()), { error: 'speech is turned off in config.json (whisperServer is empty)', kind: 'off' })
  assert.equal((await call({ method: 'POST', path: '/api/speech/warm', headers: app })).status, 409)
})

test('a recording from the app comes back as what was said, told the project; another site cannot send one', { skip: process.platform === 'win32' && 'speech is not on Windows yet' }, async () => {
  // The hub's speech reads the config it was given when asked: whisper.cpp is there from now on.
  r.config.whisperServer = await fakeWhisper(r.dir)
  await writeFile(join(r.dir, 'model.bin'), 'weights')
  assert.equal(((await call({ path: '/api/me' })).body as { speech: boolean }).speech, true)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const recording = { method: 'POST', path: `/api/speech?project=${alpha!.id}`, headers: { ...app, 'content-type': 'audio/wav' }, body: wav(1) }
  assert.equal((await bytes({ ...recording, headers: { 'content-type': 'audio/wav' } })).status, 403)
  const said = await bytes(recording)
  assert.equal(said.status, 200)
  assert.deepEqual(JSON.parse(said.body.toString()), { text: 'Hallo nl [alpha, Claude, tmux.] json' })
  assert.deepEqual(await call({ method: 'POST', path: '/api/speech/warm', headers: app }), { status: 200, body: {} })
  const json = await bytes({ ...recording, headers: { ...app, 'content-type': 'application/json' }, body: Buffer.from('{}') })
  assert.equal(json.status, 400)
  const noise = await bytes({ ...recording, body: Buffer.from('noise') })
  assert.deepEqual(JSON.parse(noise.body.toString()), { error: 'the recording must be a WAV file' })
  const long = await bytes({ ...recording, body: wav(330) })
  assert.deepEqual(JSON.parse(long.body.toString()), { error: 'the recording is too long: five minutes at most' })
})

test('a new workflow has its model and effort chosen from its first message, unless it is made with its own or on the defaults', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const made = async (body: Record<string, unknown>) => ((await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body })).body as { auto: boolean }).auto
  assert.equal(await made({}), true)
  assert.equal(await made({ model: 'opus' }), false)
  assert.equal(await made({ effort: 'high' }), false)
  assert.equal(await made({ auto: false }), false)
})

test('the app sends a spoken message as spoken, and the plugin asks whether the prompt it submits was', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: { auto: false } })).body as { id: string; sessionId: string }
  const link = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  assert.equal((await call({ method: 'POST', path: `/api/chats/${chat.id}/send`, headers: app, body: { text: 'Wat doet de hub?', spoken: true } })).status, 200)
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(await call({ ...link, method: 'POST', path: `/link/${chat.id}/spoken`, body: { prompt: 'Wat doet de hub?' } }), { status: 200, body: { spoken: true } })
  assert.deepEqual(await call({ ...link, method: 'POST', path: `/link/${chat.id}/spoken`, body: { prompt: 'iets anders' } }), { status: 200, body: { spoken: false } })
  assert.equal((await call({ ...link, path: `/link/${chat.id}/spoken` })).status, 405)
  assert.equal((await call({ socketPath: r.chats.socketPath, method: 'POST', path: `/link/${chat.id}/spoken`, body: {} })).status, 403)
})

test('a stream opens with every current chat as it stands, and the one it names if that is archived', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const make = async (title: string) => (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: { title } })).body as { id: string }
  const [first, second, third] = [await make('One'), await make('Two'), await make('Three')]
  await call({ method: 'POST', path: '/api/chats/archive', headers: app, body: { ids: [second.id, third.id] } })
  /** What a stream says until it has caught up. */
  const opened = (path: string) =>
    new Promise<{ event: string; data: { chats?: { id: string; archived: boolean }[] } }[]>((resolve, reject) => {
      const sent = request({ host: '127.0.0.1', port: r.config.port, path }, (response) => {
        let text = ''
        response.on('data', (chunk) => {
          text += chunk
          if (!text.includes('event: ready')) return
          sent.destroy()
          resolve([...text.matchAll(/event: (.*)\ndata: (.*)\n\n/g)].map(([, event, data]) => ({ event: event!, data: JSON.parse(data!) })))
        })
        response.on('error', () => undefined)
      })
      sent.on('error', reject)
      sent.end()
    })
  const told = async (path: string) => (await opened(path)).find((message) => message.event === 'chats')!.data.chats!.map((chat) => [chat.id, chat.archived])
  assert.deepEqual(await told('/api/stream?ngsw-bypass=1'), [[first.id, false]])
  assert.deepEqual(await told(`/api/stream?ngsw-bypass=1&chat=${second.id}&after=0`), [[first.id, false], [second.id, true]])
  // A chat it does not know is a failure said on the stream, which still tells the rest.
  const unknown = await opened('/api/stream?chat=nope&after=0')
  assert.deepEqual(unknown.map((message) => message.event).filter((event) => event !== 'limits'), ['chats', 'failure', 'ready'])
})

test('a side chat is branched off and closed over the API, its stream carried beside its workflow’s, and its tools are the workflow’s', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  type Told = { id: string; parent: string | null; workdirId: string; queue: string[]; sides: { id: string; closed: boolean }[] }
  const main = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: { title: 'Shop' } })).body as Told
  const post = (path: string, body: object = {}) => call({ method: 'POST', path, headers: app, body })
  const say = (id: string, text: string) =>
    r.chats.receive(id, [{ type: 'hello', sessionId: r.chats.get(id).sessionId, state: { status: 'idle' } }, { type: 'prompt', text }, { type: 'turn.start', turnId: text }, { type: 'turn.end', turnId: text, answer: `${text}!`, row: text }])
  say(main.id, 'one')
  assert.equal((await post(`/api/chats/${main.id}/sides`, { turn: 'x' })).status, 400)
  assert.match(JSON.stringify((await post(`/api/chats/${main.id}/sides`, { move: true })).body), /after which turn/)
  const side = (await post(`/api/chats/${main.id}/sides`)).body as Told
  assert.equal(side.parent, main.id)
  // It is in no list of its own: its workflow carries it, and the projects count the workflow.
  assert.deepEqual(((await call({ path: '/api/chats' })).body as Told[]).map((chat) => [chat.id, chat.sides.map((each) => each.id)]), [[main.id, [side.id]]])
  assert.equal(((await call({ path: '/api/projects' })).body as { chats: number }[])[0]!.chats, 1)
  say(side.id, 'two')
  say(main.id, 'three')

  // Both chats' events on one stream, in the order they happened, each after its own last; and what comes after.
  const heard: { event: string; id: number; data: { chatId: string; type: string; data: { text?: string }; chats?: Told[] } }[] = []
  const after = r.chats.events(main.id).find((event) => event.type === 'turn.end')!.seq
  const stream = (path: string, headers: Record<string, string>, enough: string) =>
    new Promise<void>((resolve, reject) => {
      const sent = request({ host: '127.0.0.1', port: r.config.port, path, headers }, (response) => {
        let text = ''
        response.on('data', (chunk) => {
          text += chunk
          if (text.includes('event: ready') && !text.includes(enough)) say(side.id, 'four')
          if (!text.includes(enough)) return
          sent.destroy()
          heard.splice(0, heard.length, ...[...text.matchAll(/(?:id: (\d+)\n)?event: (.*)\ndata: (.*)\n\n/g)].map(([, id, event, data]) => ({ event: event!, id: Number(id), data: JSON.parse(data!) })))
          resolve()
        })
        response.on('error', () => undefined)
      })
      sent.on('error', reject)
      sent.end()
    })
  const said = () => heard.filter((message) => message.event === 'event' && message.data.type === 'prompt').map((message) => [message.data.chatId, message.data.data.text])
  await stream(`/api/stream?chat=${main.id}&after=${after}&chat=${side.id}&after=0`, {}, 'four!')
  assert.deepEqual(said(), [[side.id, 'two'], [main.id, 'three'], [side.id, 'four']])
  assert.ok(heard.find((message) => message.event === 'chats')!.data.chats!.some((chat) => chat.id === side.id), 'the stream says how the side chat stands')
  // Come back after the last it had: what either missed, and nothing twice.
  const last = heard.filter((message) => message.event === 'event').at(-1)!.id
  say(main.id, 'five')
  await stream(`/api/stream?chat=${main.id}&after=${after}&chat=${side.id}&after=0`, { 'last-event-id': String(last) }, 'five!')
  assert.deepEqual(said(), [[main.id, 'five']])

  // Its Claude shows on the workflow's own surfaces, and leaves the workflow's work to the main chat.
  const secret = (id: string) => ({ ...linkOf(r.chats.socketPath), headers: { 'x-ci-secret': r.store.chat(id)!.secret } })
  await writeFile(join(r.dir, 'projects', 'alpha', 'a.txt'), 'one\n')
  const shows: ShowEvent[] = []
  r.surfaces.on('show', (event) => shows.push(event))
  assert.equal((await call({ ...secret(side.id), method: 'POST', path: `/link/${side.id}/files/show`, body: { path: 'a.txt' } })).status, 200)
  assert.equal((shows[0]?.show as { chatId: string }).chatId, main.id)
  for (const what of ['work', 'base', 'chain']) {
    const refused = await call({ ...secret(side.id), method: 'POST', path: `/link/${side.id}/${what}`, body: { title: 'x', summary: 'y', branch: 'main' } })
    assert.deepEqual([refused.status, /this is a side chat/.test(JSON.stringify(refused.body))], [400, true])
  }

  const closed = (await post(`/api/chats/${side.id}/close`, { conclusion: 'We take two.' })).body as Told
  assert.deepEqual([closed.id, closed.sides.map((each) => each.closed)], [main.id, [true]])
})
