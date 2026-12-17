import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, fromApp, fromSlotPage, onThisMachine, ownRead } from './auth.ts'

const allowed = ['me@example.com']

test('a request through tailscale serve needs an allowed login', () => {
  assert.deepEqual(access({ host: 'mini.tail.ts.net', 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.1.2.3' }, allowed, 4400), {
    ok: true,
    login: 'me@example.com',
  })
  assert.equal(access({ host: 'mini.tail.ts.net', 'tailscale-user-login': 'other@example.com' }, allowed, 4400).ok, false)
})

test('funnel and other proxies are refused', () => {
  assert.equal(access({ host: 'mini.tail.ts.net', 'tailscale-funnel-request': '?1' }, allowed, 4400).ok, false)
  assert.equal(access({ host: '127.0.0.1:4400', 'x-forwarded-for': '1.2.3.4' }, allowed, 4400).ok, false)
})

test('a local request must name the loopback host, so a rebound name is refused', () => {
  assert.equal(access({ host: '127.0.0.1:4400' }, allowed, 4400).ok, true)
  assert.equal(access({ host: 'localhost:4400' }, allowed, 4400).ok, true)
  assert.equal(access({ host: 'evil.example:4400' }, allowed, 4400).ok, false)
})

test('a change must carry the app header and come from the same origin', () => {
  assert.equal(fromApp({ host: '127.0.0.1:4400' }), false)
  assert.equal(fromApp({ host: '127.0.0.1:4400', 'x-ci': '1' }), true)
  assert.equal(fromApp({ host: '127.0.0.1:4400', 'x-ci': '1', origin: 'http://127.0.0.1:4400', 'sec-fetch-site': 'same-origin' }), true)
  assert.equal(fromApp({ host: '127.0.0.1:4400', 'x-ci': '1', origin: 'https://evil.example' }), false)
  assert.equal(fromApp({ host: '127.0.0.1:4400', 'x-ci': '1', 'sec-fetch-site': 'cross-site' }), false)
})

test('a read is answered for the app, an address opened and what is no browser, not for a page elsewhere', () => {
  assert.equal(ownRead({ host: '127.0.0.1:4400' }), true)
  assert.equal(ownRead({ host: '127.0.0.1:4400', 'sec-fetch-site': 'same-origin' }), true)
  assert.equal(ownRead({ host: '127.0.0.1:4400', 'sec-fetch-site': 'none' }), true)
  assert.equal(ownRead({ host: '127.0.0.1:4400', 'sec-fetch-site': 'cross-site' }), false)
  // Another port of this machine: an app the hub shows, which is not the hub.
  assert.equal(ownRead({ host: '127.0.0.1:4400', 'sec-fetch-site': 'same-site' }), false)
})

test("a slot answers its app's own pages and the workbench's frame, not what another site asks", () => {
  const slot = { host: 'mac.tail1.ts.net:4410', 'x-forwarded-host': 'mac.tail1.ts.net:4410' }
  const own = 'https://mac.tail1.ts.net:4410'
  // No page at all: curl, a server's own client.
  assert.equal(fromSlotPage({ host: '127.0.0.1:4410' }, 'GET'), true)
  assert.equal(fromSlotPage({ host: '127.0.0.1:4410' }, 'POST'), true)
  // The app's own pages.
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-origin' }, 'GET'), true)
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-origin', origin: own }, 'POST'), true)
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-origin', origin: own }, 'GET', true), true)
  // The workbench's frame, a tab opened from it, an address typed.
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, 'GET'), true)
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' }, 'GET'), true)
  // Another site, however it asks.
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }, 'GET'), false)
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }, 'GET'), false)
  assert.equal(fromSlotPage({ ...slot, origin: 'https://evil.example' }, 'POST'), false)
  assert.equal(fromSlotPage({ ...slot, origin: 'https://evil.example' }, 'GET', true), false)
  // Another port of this machine may frame or open the app, and no more: the hub's page, another chat's app.
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' }, 'GET'), false)
  assert.equal(fromSlotPage({ ...slot, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', origin: 'https://mac.tail1.ts.net' }, 'POST'), false)
  assert.equal(fromSlotPage({ ...slot, origin: 'https://mac.tail1.ts.net:4411' }, 'GET', true), false)
})

test('a page is on this machine when it asks 127.0.0.1 itself, or Tailscale Serve brings it from an address of ours', () => {
  const own = new Set(['127.0.0.1', '::1', '100.88.1.2', 'fd7a:115c:a1e0::2'])
  const serve = { host: 'mac.tail1.ts.net', 'tailscale-user-login': 'me@example.com' }
  assert.equal(onThisMachine({ host: '127.0.0.1:4400' }, own), true)
  assert.equal(onThisMachine({ ...serve, 'x-forwarded-for': '100.88.1.2' }, own), true)
  assert.equal(onThisMachine({ ...serve, 'x-forwarded-for': 'FD7A:115C:A1E0::2' }, own), true)
  // Another device on the tailnet: a phone, another computer; and what Serve itself names last.
  assert.equal(onThisMachine({ ...serve, 'x-forwarded-for': '100.64.0.9' }, own), false)
  assert.equal(onThisMachine({ ...serve, 'x-forwarded-for': '100.88.1.2, 100.64.0.9' }, own), false)
  assert.equal(onThisMachine(serve, own), false)
  assert.equal(onThisMachine({ host: '127.0.0.1:4400', 'x-forwarded-for': '127.0.0.1' }, own), false)
})
