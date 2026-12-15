import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { serveLink } from './link.ts'
import type { ShowEvent } from './maps.ts'
import { fakeBrowser, fakeSchematic, png, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let web: Server
let link: Server
beforeEach(async () => {
  r = await rig()
  web = await new Web(r.chats, r.store, r.config, r.push, r.maps).listen()
  link = await serveLink(r.chats, r.maps)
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

test('a change without the app header is refused, so another site cannot send prompts', async () => {
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string }[]
  const refused = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, body: {} })
  assert.equal(refused.status, 403)
  const foreign = await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: { ...app, origin: 'https://evil.example' }, body: {} })
  assert.equal(foreign.status, 403)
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
      { host: '127.0.0.1', port: options.socketPath === undefined ? r.config.port : undefined, socketPath: options.socketPath, method: options.method ?? 'GET', path: options.path, headers: options.headers },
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

test('Claude shows the person parts of the map, and asks what they have in sight', async () => {
  r.config.schematicBin = await fakeSchematic(r.dir)
  const [alpha] = (await call({ path: '/api/projects' })).body as { id: string; path: string }[]
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha!.id}/chats`, headers: app, body: {} })).body as { id: string; projectPath: string }
  const link = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  const none = await call({ ...link, path: `/link/${chat.id}/sight` })
  assert.match((none.body as { text: string }).text, /does not have the map open/)

  const shown: ShowEvent[] = []
  r.maps.on('show', (event) => shown.push(event))
  const show = await call({
    ...link,
    method: 'POST',
    path: `/link/${chat.id}/show`,
    body: { parts: ['orders', 'nope'], wires: [{ from: 'orders', to: 'store' }], note: 'Where an order goes' },
  })
  assert.equal(show.status, 200)
  const said = (show.body as { text: string }).text
  assert.match(said, /the sheet `shop` at the container level, with orders \(`shop.orders`\), the wire orders → store lit/)
  assert.match(said, /Not on the map: `nope` \(did you mean `shop.hope`\?\)/)
  assert.match(said, /The map is not open now/)
  assert.equal(shown.length, 1)
  assert.equal(shown[0]!.projectPath, chat.projectPath)
  assert.deepEqual(
    { chatId: shown[0]!.show.chatId, sheet: shown[0]!.show.sheet, parts: shown[0]!.show.parts, wires: shown[0]!.show.wires, note: shown[0]!.show.note },
    { chatId: chat.id, sheet: 'shop', parts: ['shop.orders'], wires: [['shop.orders', 'shop.store']], note: 'Where an order goes' },
  )

  const nothing = await call({ ...link, method: 'POST', path: `/link/${chat.id}/show`, body: { parts: ['nothing'] } })
  assert.match((nothing.body as { text: string }).text, /^Nothing was shown\.\nNot on the map: `nothing`\.$/)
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
  assert.match(((await call({ ...link, path: `/link/${chat.id}/sight` })).body as { text: string }).text, /does not have the map open/)
})
