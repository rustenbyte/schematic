import assert from 'node:assert/strict'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { afterEach, beforeEach, test } from 'node:test'
import { serveLink } from './link.ts'
import type { ShowEvent } from './maps.ts'
import { fakeSchematic, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let web: Server
let link: Server
beforeEach(async () => {
  r = await rig()
  web = await new Web(r.chats, r.store, r.config, r.maps).listen()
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
