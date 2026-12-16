import assert from 'node:assert/strict'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { serveLink } from './link.ts'
import { type Rig, rig } from './testing.ts'

// The plugin's link as Windows has it: a port of 127.0.0.1, where the other platforms have a Unix socket (whose tests
// are those of what goes over it: web.test.ts, github.test.ts, accept.test.ts).
const windows = { skip: process.platform !== 'win32' && 'only Windows has the link on a port' }

let r: Rig
let link: Server
beforeEach(async () => {
  r = await rig()
  link = await serveLink(r.chats, r.surfaces, r.acceptance)
})
afterEach(async () => {
  link.closeAllConnections()
  link.close()
  await r.done()
})

function post(path: string, headers: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const { port } = new URL(r.chats.socketPath)
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'content-type': 'application/json', ...headers } }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }))
    })
    sent.on('error', reject)
    sent.end(JSON.stringify([{ type: 'state', status: 'idle' }]))
  })
}

test('the link listens on a port of this machine only, and tells the chats which', windows, async () => {
  assert.match(r.chats.socketPath, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.notEqual(new URL(r.chats.socketPath).port, '0', 'a link told to take any free port says which it took')
  assert.equal((link.address() as { address: string }).address, '127.0.0.1')
})

test('a request with the secret of its chat is taken; one without it is refused', windows, async () => {
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha') })
  const secret = r.store.chat(chat.id)?.secret as string
  assert.equal((await post(`/link/${chat.id}/events`, { 'x-ci-secret': secret })).status, 200)
  assert.deepEqual(await post(`/link/${chat.id}/events`, { 'x-ci-secret': 'nope' }), { status: 403, body: { error: 'unknown chat or wrong secret' } })
  assert.equal((await post(`/link/${chat.id}/events`, {})).status, 403)
})

test('a web page cannot use the link: a request that names its page, or another host, is refused', windows, async () => {
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha') })
  const secret = r.store.chat(chat.id)?.secret as string
  const { port } = new URL(r.chats.socketPath)
  // Even with the secret: a browser names the page a request comes from, and the plugin never does.
  assert.deepEqual(await post(`/link/${chat.id}/events`, { 'x-ci-secret': secret, origin: 'https://evil.example' }), { status: 403, body: { error: 'not the plugin' } })
  // A name that a page made to mean 127.0.0.1.
  assert.equal((await post(`/link/${chat.id}/events`, { 'x-ci-secret': secret, host: `evil.example:${port}` })).status, 403)
  assert.equal((await post(`/link/${chat.id}/events`, { 'x-ci-secret': secret, host: `localhost:${port}` })).status, 403)
})

test('a port that is taken says so, with the setting that moves the link', windows, async () => {
  const { port } = new URL(r.chats.socketPath)
  const second = await rig({ linkPort: Number(port) })
  try {
    await assert.rejects(serveLink(second.chats, second.surfaces, second.acceptance), /127\.0\.0\.1:\d+: the port is in use .*linkPort/)
  } finally {
    await second.done()
  }
})
