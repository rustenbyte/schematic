import assert from 'node:assert/strict'
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { after, before, test } from 'node:test'
import { AppProxy, downstreamHeaders, frameAncestors, inject, LOG_PATH, MARKUP_PATH, OVERLAY_PATH, slotOrigins, upstreamHeaders } from './app-proxy.ts'
import { type Apps, freePort } from './apps.ts'
import { loadConfig } from './config.ts'

test("the overlay goes into a page's head, else its body, else first", () => {
  const tag = `<script type="module" src="${OVERLAY_PATH}"></script>`
  assert.equal(inject('<html><head><title>x</title></head><body></body></html>'), `<html><head><title>x</title>${tag}</head><body></body></html>`)
  assert.equal(inject('<body class="a"><p>x</p></body>'), `<body class="a">${tag}<p>x</p></body>`)
  assert.equal(inject('<p>x</p>'), `${tag}<p>x</p>`)
})

test('only the hub frames an app: on this machine, and on the tailnet name a request came by', () => {
  assert.equal(frameAncestors({ host: '127.0.0.1:4410' }, 4400), 'frame-ancestors http://127.0.0.1:4400 http://localhost:4400')
  assert.equal(
    frameAncestors({ host: 'mac.tail1.ts.net:4410', 'tailscale-user-login': 'me@example.com' }, 4400),
    'frame-ancestors http://127.0.0.1:4400 http://localhost:4400 https://mac.tail1.ts.net',
  )
  assert.equal(frameAncestors({ host: 'evil host', 'tailscale-user-login': 'me@example.com' }, 4400), 'frame-ancestors http://127.0.0.1:4400 http://localhost:4400')
})

test("the hub's pages frame the slots on the name they were asked by, as the web app builds them", () => {
  assert.deepEqual(slotOrigins({ host: '127.0.0.1:4400' }, [4410, 4411]), ['http://127.0.0.1:4410', 'http://127.0.0.1:4411'])
  assert.deepEqual(slotOrigins({ host: 'localhost:4400' }, [4410]), ['http://localhost:4410'])
  assert.deepEqual(slotOrigins({ host: '[::1]:4400' }, [4410]), ['http://[::1]:4410'])
  assert.deepEqual(slotOrigins({ host: 'mac.tail1.ts.net', 'tailscale-user-login': 'me@example.com' }, [4410]), ['https://mac.tail1.ts.net:4410'])
  // A name that is none: nothing of it reaches the header.
  assert.deepEqual(slotOrigins({ host: 'evil; script-src *', 'tailscale-user-login': 'me@example.com' }, [4410]), ['http://127.0.0.1:4410'])
  assert.deepEqual(slotOrigins({}, []), [])
})

test("a request reaches the app's server as if asked on its own address, without the person's identity or the hop it came by", () => {
  const headers: IncomingHttpHeaders = {
    host: 'mac.tail1.ts.net:4410',
    origin: 'https://mac.tail1.ts.net:4410',
    'accept-encoding': 'gzip, br',
    'tailscale-user-login': 'me@example.com',
    'tailscale-user-name': 'Me',
    'x-forwarded-host': 'mac.tail1.ts.net',
    'x-forwarded-for': '100.64.0.5',
    'x-forwarded-proto': 'https',
    forwarded: 'for=100.64.0.5',
    'x-real-ip': '100.64.0.5',
    cookie: 'a=1',
  }
  assert.deepEqual(upstreamHeaders(headers, 51000), { host: 'localhost:51000', origin: 'http://localhost:51000', 'accept-encoding': 'identity', cookie: 'a=1' })
})

test('an answer may be framed by the hub only, and its redirects stay on the slot', () => {
  const ancestors = 'frame-ancestors http://127.0.0.1:4400'
  assert.deepEqual(downstreamHeaders({ 'x-frame-options': 'DENY', location: 'http://localhost:51000/login?next=/', 'content-type': 'text/html' }, 51000, ancestors), {
    location: '/login?next=/',
    'content-type': 'text/html',
    'content-security-policy': ancestors,
  })
  assert.deepEqual(downstreamHeaders({ location: 'http://127.0.0.1:51000', 'content-security-policy': "default-src 'self'" }, 51000, ancestors), {
    location: '/',
    'content-security-policy': ["default-src 'self'", ancestors],
  })
  assert.deepEqual(downstreamHeaders({ location: 'https://example.com/x' }, 51000, ancestors), { location: 'https://example.com/x', 'content-security-policy': ancestors })
})

/** The app's server: a page, an API that fails, and a WebSocket that answers what it is sent. */
let upstream: Server
let upstreamPort: number
let slot: number
let proxy: AppProxy
let target: { port: number; chatId: string } | null
const problems: { slot: number; kind: string; text: string }[] = []
const seenHosts: string[] = []
const upgraded = new Set<Socket>()

before(async () => {
  upstreamPort = await freePort()
  upstream = createServer((req, res) => {
    seenHosts.push(String(req.headers.host))
    if (req.url === '/api/broken') {
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end('{"error":"boom"}')
    }
    if (req.url === '/favicon.ico') {
      res.writeHead(404)
      return res.end()
    }
    if (req.url === '/script.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end('console.log(1)')
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN' })
    res.end('<html><head><title>Shop</title></head><body>héllo</body></html>')
  })
  upstream.on('upgrade', (req, socket: Socket) => {
    upgraded.add(socket)
    socket.on('close', () => upgraded.delete(socket))
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (data) => socket.write(`echo ${data}`))
  })
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  slot = await freePort()
  target = { port: upstreamPort, chatId: 'c1' }
  const apps = { target: () => target, problem: (at: number, kind: string, text: string) => problems.push({ slot: at, kind, text }) } as unknown as Apps
  const config = { ...loadConfig({ CI_DATA_DIR: '/nonexistent' }), port: 4400, appPorts: [slot], allowedLogins: ['me@example.com'] }
  proxy = new AppProxy(config, apps)
  assert.deepEqual(await proxy.listen(), [slot])
})

after(() => {
  proxy.close()
  for (const socket of upgraded) socket.destroy()
  upstream.closeAllConnections()
  upstream.close()
})

function get(path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: slot, method: options.method ?? 'GET', path, headers: options.headers }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text }))
    })
    sent.on('error', reject)
    sent.end(options.body)
  })
}

test("a slot shows the app's pages with the overlay, framed by the hub only", async () => {
  const page = await get('/cart')
  assert.equal(page.status, 200)
  assert.equal(page.text, `<html><head><title>Shop</title><script type="module" src="${OVERLAY_PATH}"></script></head><body>héllo</body></html>`)
  assert.equal(page.headers['content-length'], String(Buffer.byteLength(page.text)))
  assert.equal(page.headers['x-frame-options'], undefined)
  assert.equal(page.headers['content-security-policy'], 'frame-ancestors http://127.0.0.1:4400 http://localhost:4400')
  assert.equal(seenHosts.at(-1), `localhost:${upstreamPort}`)
  // What is no page goes through untouched.
  assert.equal((await get('/script.js')).text, 'console.log(1)')
})

test("a slot asks as the hub does: this machine's own address, or a tailnet login allowed", async () => {
  assert.equal((await get('/', { headers: { host: `evil.test:${slot}` } })).status, 403)
  assert.equal((await get('/', { headers: { host: 'mac.ts.net', 'tailscale-user-login': 'other@example.com' } })).status, 403)
  assert.equal((await get('/', { headers: { host: 'mac.ts.net', 'tailscale-user-login': 'me@example.com' } })).status, 200)
  assert.equal((await get('/', { headers: { 'tailscale-funnel-request': '?1' } })).status, 403)
})

test('failed requests are told, but not a missing icon', async () => {
  problems.length = 0
  assert.equal((await get('/api/broken')).status, 500)
  assert.equal((await get('/favicon.ico')).status, 404)
  assert.deepEqual(problems, [{ slot, kind: 'request', text: 'GET /api/broken → 500' }])
})

test('the overlay is served without its types; the console it sends is taken from the page only', async () => {
  const script = await get(OVERLAY_PATH)
  assert.equal(script.status, 200)
  assert.match(String(script.headers['content-type']), /^text\/javascript/)
  assert.match(script.text, /export function start\(win {2}/)
  assert.doesNotMatch(script.text, /: Window & typeof globalThis/)
  // Mark up, which the overlay loads the first time it is wanted: served the same way, and importing nothing.
  const markup = await get(MARKUP_PATH)
  assert.equal(markup.status, 200)
  assert.match(String(markup.headers['content-type']), /^text\/javascript/)
  assert.match(markup.text, /export function install\(host +\)/)
  assert.doesNotMatch(markup.text, /^import /m)

  problems.length = 0
  const sent = (headers: Record<string, string>) => get(LOG_PATH, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text: 'TypeError: x' }) })
  assert.equal((await sent({})).status, 403)
  assert.equal((await sent({ 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await sent({ 'sec-fetch-site': 'same-origin' })).status, 204)
  assert.deepEqual(problems, [{ slot, kind: 'console', text: 'TypeError: x' }])
})

test('a WebSocket goes through both ways', async () => {
  const socket = await new Promise<Socket>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: slot, path: '/ws', headers: { connection: 'Upgrade', upgrade: 'websocket' } })
    sent.on('upgrade', (_response, upgraded: Socket) => resolve(upgraded))
    sent.on('error', reject)
    sent.end()
  })
  const reply = new Promise<string>((resolve) => socket.once('data', (data) => resolve(String(data))))
  socket.write('ping')
  assert.equal(await reply, 'echo ping')
  socket.destroy()
})

test('what a page on another site asks of a slot stops there: the app never hears it', async () => {
  const own = `http://127.0.0.1:${slot}`
  const heard = () => seenHosts.length
  const before = heard()
  assert.equal((await get('/cart', { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } })).status, 403)
  assert.equal((await get('/script.js', { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' } })).status, 403)
  assert.equal((await get('/api/orders', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, body: 'x' })).status, 403)
  // Another port of this machine reads nothing either: only a frame or a tab of it opens.
  assert.equal((await get('/script.js', { headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' } })).status, 403)
  assert.equal(heard(), before)
  // The workbench's frame, and the app's own page changing something.
  assert.equal((await get('/cart', { headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' } })).status, 200)
  assert.equal((await get('/api/orders', { method: 'POST', headers: { origin: own, 'sec-fetch-site': 'same-origin' }, body: 'x' })).status, 200)
  assert.equal(heard(), before + 2)
})

test('a WebSocket a page elsewhere opens is closed; the app\'s own goes through', async () => {
  const open = (origin: string) =>
    new Promise<Socket | null>((resolve) => {
      const sent = request({ host: '127.0.0.1', port: slot, path: '/ws', headers: { connection: 'Upgrade', upgrade: 'websocket', origin } })
      sent.on('upgrade', (_response, socket: Socket) => resolve(socket))
      sent.on('error', () => resolve(null))
      sent.on('close', () => resolve(null))
      sent.end()
    })
  assert.equal(await open('https://evil.example'), null)
  assert.equal(await open(`http://127.0.0.1:${slot + 1}`), null)
  const own = await open(`http://127.0.0.1:${slot}`)
  assert.notEqual(own, null)
  own?.destroy()
})

test('with nothing shown, or a server that does not answer, the slot says so', async () => {
  target = null
  const none = await get('/')
  assert.equal(none.status, 503)
  assert.match(none.text, /No app is shown on this port/)
  target = { port: await freePort(), chatId: 'c1' }
  problems.length = 0
  const down = await get('/orders')
  assert.equal(down.status, 502)
  assert.match(problems[0]?.text ?? '', /^GET \/orders → no answer \(ECONNREFUSED\)$/)
  target = { port: upstreamPort, chatId: 'c1' }
})
