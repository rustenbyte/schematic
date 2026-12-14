import assert from 'node:assert/strict'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { afterEach, beforeEach, test } from 'node:test'
import { serveLink } from './link.ts'
import { type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let web: Server
let link: Server
beforeEach(async () => {
  r = await rig()
  web = await new Web(r.chats, r.store, r.config, r.maps).listen()
  link = await serveLink(r.chats)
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
