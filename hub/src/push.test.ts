import assert from 'node:assert/strict'
import { createECDH, createPublicKey, verify } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { ChatView } from './chats.ts'
import { encrypt, subscription, summary, turnNotice, vapid, vapidKeys, WATCH_MS } from './push.ts'
import { fakeBrowser, type Rig, rig } from './testing.ts'

let r: Rig
beforeEach(async () => {
  r = await rig()
})
afterEach(async () => {
  await r.done()
})

const b64 = (text: string) => Buffer.from(text, 'base64url')
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test('a message is encrypted as in RFC 8291, appendix A', () => {
  const local = createECDH('prime256v1')
  local.setPrivateKey(b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'))
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }
  const body = encrypt(Buffer.from('When I grow up, I want to be a watermelon'), keys, local, b64('DGv6ra1nlYgDCS1FRnbzlw'))
  assert.equal(
    body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  )
})

test('each message has its own key and salt, and only the browser opens it', () => {
  const browser = fakeBrowser()
  const one = encrypt(Buffer.from('{"a":1}'), browser.subscription.keys)
  const two = encrypt(Buffer.from('{"a":1}'), browser.subscription.keys)
  assert.notDeepEqual(one, two)
  assert.deepEqual(browser.open(one), { a: 1 })
  assert.throws(() => fakeBrowser().open(one))
})

test('the VAPID header is a JWT for the push service, signed with the hub’s key, which is kept', () => {
  const keys = vapidKeys(r.store)
  assert.equal(vapidKeys(r.store).publicKey, keys.publicKey)
  const header = vapid('https://web.push.apple.com/QGuQy', keys, 'mailto:test@example.com', 1_700_000_000_000)
  const [, token = '', k] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? []
  assert.equal(k, keys.publicKey)
  const [head = '', claims = '', signature = ''] = token.split('.')
  assert.deepEqual(JSON.parse(b64(head).toString()), { typ: 'JWT', alg: 'ES256' })
  assert.deepEqual(JSON.parse(b64(claims).toString()), { aud: 'https://web.push.apple.com', exp: 1_700_000_000 + 12 * 3600, sub: 'mailto:test@example.com' })
  const point = b64(keys.publicKey)
  const jwk = { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, b64(signature)))
})

test('a subscription must name a known push service over HTTPS and carry the browser’s keys', () => {
  const { keys } = fakeBrowser().subscription
  assert.equal(subscription({ endpoint: 'https://web.push.apple.com/x', keys }).endpoint, 'https://web.push.apple.com/x')
  assert.ok(subscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys }))
  assert.throws(() => subscription({ endpoint: 'http://web.push.apple.com/x', keys }), /not a push service/)
  assert.throws(() => subscription({ endpoint: 'https://push.apple.com.evil.example/x', keys }), /not a push service/)
  assert.throws(() => subscription({ endpoint: 'https://127.0.0.1:4400/api/chats', keys }), /not a push service/)
  assert.throws(() => subscription({ endpoint: 'nothing', keys }), /must be a URL/)
  assert.throws(() => subscription({ endpoint: 'https://web.push.apple.com/x', keys: { ...keys, auth: 'short' } }), /keys/)
})

test('a notice says the answer in one plain line', () => {
  assert.equal(summary('## Done\n\nI fixed **the bug** in `login.ts`:\n\n```ts\nx()\n```\n- see [the docs](https://x)'), 'Done I fixed the bug in login.ts: x() see the docs')
  assert.equal([...summary('é'.repeat(300))].length, 180)
  assert.ok(summary('a '.repeat(200)).endsWith('…'))
})

test('a main turn that ends tells the devices; a subagent’s, an interrupted one or one with more queued does not', () => {
  const chat = { id: 'c1', title: 'Fix the login', queue: [], review: null } as unknown as ChatView
  assert.deepEqual(turnNotice(chat, { turnId: 't', reason: 'answer', answer: 'It **works** now.' }), {
    title: 'Fix the login',
    body: 'It works now.',
    tag: 'chat-c1',
    url: '/c/c1',
  })
  assert.equal(turnNotice(chat, { turnId: 't', reason: 'answer', answer: '' })?.body, 'Done.')
  assert.equal(turnNotice(chat, { turnId: 't', agentId: 'a1', reason: 'answer', answer: 'x' }), undefined)
  assert.equal(turnNotice(chat, { turnId: 't', reason: 'aborted', answer: 'x' }), undefined)
  assert.equal(turnNotice({ ...chat, queue: ['next'] }, { turnId: 't', reason: 'answer', answer: 'x' }), undefined)
  // A step of a running chain: the chain says what needs the person. Paused, it is any workflow again; its planner too.
  const chain = { id: 'k1', title: 'Milestone 2', step: 2, of: 3, state: 'running', plannedIn: 'p1', stepState: 'working' } as const
  assert.equal(turnNotice({ ...chat, chain }, { turnId: 't', reason: 'answer', answer: 'x' }), undefined)
  assert.equal(turnNotice({ ...chat, chain: { ...chain, state: 'paused' } }, { turnId: 't', reason: 'answer', answer: 'x' })?.body, 'x')
  assert.equal(turnNotice({ ...chat, chain: { ...chain, step: null } }, { turnId: 't', reason: 'answer', answer: 'x' })?.body, 'x')
})

test('a turn that put work to the person says so; work from an earlier turn does not', () => {
  const chat = { id: 'c1', title: 'Fix the login', queue: [], review: { workId: 'w1', title: 'Log in with a passkey', at: 9_000 } } as unknown as ChatView
  const ended = { turnId: 't', reason: 'answer', answer: 'Done: PR #7.', durationMs: 5_000 }
  assert.equal(turnNotice(chat, ended, 10_000)?.body, 'Work to accept: Log in with a passkey')
  assert.equal(turnNotice(chat, ended, 60_000)?.body, 'Done: PR #7.')
})

test('a turn that ends goes to every device, unless someone is using its chat', async () => {
  r.push.listen(r.chats)
  const phone = fakeBrowser()
  r.store.addPushSubscription(phone.subscription)
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha'), title: 'Fix the login' })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])

  r.chats.receive(chat.id, [{ type: 'turn.start', turnId: 't1' }, { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'Fixed.', usage: null }])
  await settle()
  assert.equal(r.pushService.sent.length, 1)
  const sent = r.pushService.sent[0]!
  assert.equal(sent.url, phone.subscription.endpoint)
  const headers = sent.init.headers as Record<string, string>
  assert.equal(headers['content-encoding'], 'aes128gcm')
  assert.match(headers.authorization ?? '', /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/)
  assert.deepEqual(phone.open(sent.init.body as Uint8Array), {
    notification: {
      title: 'Fix the login',
      body: 'Fixed.',
      tag: `chat-${chat.id}`,
      renotify: true,
      icon: '/icons/icon-192x192.png',
      data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: `/c/${chat.id}` } } },
    },
  })

  // Someone has the chat in front of them: nothing goes out. Their word lapses unless the app renews it.
  r.push.watch('mac', chat.id)
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't2', reason: 'answer', answer: 'Again.', usage: null }])
  await settle()
  assert.equal(r.pushService.sent.length, 1)
  assert.equal(r.push.watched(chat.id, Date.now() + WATCH_MS + 1), false)
  r.push.watch('mac', null)
  assert.equal(r.push.watched(chat.id), false)
})

test('a device its push service no longer knows is dropped; another failure keeps it', async () => {
  const phone = fakeBrowser()
  r.store.addPushSubscription(phone.subscription)
  r.pushService.status = 500
  await r.push.notify({ title: 'x', body: 'y', tag: 't', url: '/' })
  assert.equal(r.store.pushSubscriptions().length, 1)
  r.pushService.status = 410
  await r.push.notify({ title: 'x', body: 'y', tag: 't', url: '/' })
  assert.deepEqual(r.store.pushSubscriptions(), [])
})
