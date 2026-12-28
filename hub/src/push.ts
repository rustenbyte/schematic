import { createCipheriv, createECDH, createPrivateKey, type ECDH, generateKeyPairSync, hkdfSync, type JsonWebKey, type KeyObject, randomBytes, sign } from 'node:crypto'
import { type Chats, type ChatView, UserError } from './chats.ts'
import type { Store } from './store.ts'

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. */
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }

/** What a device shows, and the page a tap on it opens. */
export type Notice = { title: string; body: string; tag: string; url: string }

/** The push services the hub posts to: Apple's (Safari, the iPhone), Google's (Chrome), Mozilla's and Microsoft's. */
const SERVICES = ['push.apple.com', 'googleapis.com', 'mozilla.com', 'notify.windows.com']

/** How long a push service keeps a notice for a device that is off or out of reach. */
const TTL_SECONDS = 6 * 3600

/** How long an app's word that someone is looking at a chat holds. The app renews it every 20 s while they are. */
export const WATCH_MS = 45_000

function hkdf(ikm: Buffer, salt: Buffer, info: string | Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, length))
}

function ephemeral(): ECDH {
  const key = createECDH('prime256v1')
  key.generateKeys()
  return key
}

/**
 * A push message for one subscription (RFC 8291, aes128gcm): only that browser can read it, not the push service it
 * passes through. Tests fix `local` and `salt`; otherwise each message has its own.
 */
export function encrypt(payload: Buffer, keys: Subscription['keys'], local: ECDH = ephemeral(), salt: Buffer = randomBytes(16)): Buffer {
  const client = Buffer.from(keys.p256dh, 'base64url')
  const server = local.getPublicKey()
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), client, server])
  const ikm = hkdf(local.computeSecret(client), Buffer.from(keys.auth, 'base64url'), info, 32)
  const cipher = createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12))
  // One record: the payload, then 2, which marks the last record.
  const sealed = Buffer.concat([cipher.update(payload), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(21)
  salt.copy(header)
  header.writeUInt32BE(4096, 16)
  header.writeUInt8(server.length, 20)
  return Buffer.concat([header, server, sealed])
}

/** The hub's key pair for VAPID (RFC 8292): the browser takes pushes signed with it alone. */
export type Vapid = { publicKey: string; privateKey: KeyObject }

/** The hub's VAPID keys, made at the first start and kept in the database: a new pair would void every subscription. */
export function vapidKeys(store: Store): Vapid {
  let kept = store.get('vapid')
  if (kept === undefined) {
    kept = JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }))
    store.set('vapid', kept)
  }
  const jwk = JSON.parse(kept) as JsonWebKey
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(String(jwk.x), 'base64url'), Buffer.from(String(jwk.y), 'base64url')])
  return { publicKey: point.toString('base64url'), privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) }
}

/** The Authorization header for one push service: a JWT, good for 12 hours, signed with the hub's key. */
export function vapid(endpoint: string, keys: Vapid, subject: string, now = Date.now()): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`
  const signature = sign('sha256', Buffer.from(unsigned), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${keys.publicKey}`
}

/** A subscription the app sent, checked: the hub posts only to a known push service, over HTTPS. */
export function subscription(value: unknown): Subscription {
  const given = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null
  let url: URL
  try {
    url = new URL(typeof given?.endpoint === 'string' ? given.endpoint : '')
  } catch {
    throw new UserError('endpoint must be a URL')
  }
  const host = url.hostname
  if (url.protocol !== 'https:' || !SERVICES.some((service) => host === service || host.endsWith(`.${service}`))) {
    throw new UserError(`${url.host} is not a push service the hub knows`)
  }
  const p256dh = typeof given?.keys?.p256dh === 'string' ? given.keys.p256dh : ''
  const auth = typeof given?.keys?.auth === 'string' ? given.keys.auth : ''
  const point = Buffer.from(p256dh, 'base64url')
  if (point.length !== 65 || point[0] !== 4 || Buffer.from(auth, 'base64url').length !== 16) {
    throw new UserError('keys must hold the browser’s p256dh and auth')
  }
  return { endpoint: url.href, keys: { p256dh, auth } }
}

/** Markdown as one plain line of at most `length` characters, for a notice. */
export function summary(markdown: string, length = 180): string {
  const text = markdown
    .replace(/^\s*```.*$/gm, '')
    .replace(/`+|\*\*|__|~~/g, '')
    .replace(/^\s{0,3}(?:#+|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const characters = [...text]
  return characters.length > length ? `${characters.slice(0, length - 1).join('').trimEnd()}…` : text
}

/**
 * What a turn's end tells the devices: nothing for a subagent's turn, a turn you interrupted, or a chat with more
 * messages queued (the next turn starts at once); otherwise the chat and the start of the answer.
 */
export function turnNotice(chat: ChatView, data: Record<string, unknown>, at = Date.now()): Notice | undefined {
  if (data.agentId !== undefined || data.reason === 'aborted' || chat.queue.length > 0) return undefined
  // A side chat opens in its workflow, beside the main chat.
  const notice = { title: chat.title, tag: `chat-${chat.id}`, url: chat.parent === null ? `/c/${chat.id}` : `/c/${chat.parent}?side=${chat.id}` }
  // The turn put work to the person: that is what they are told, not its last words.
  const began = at - (typeof data.durationMs === 'number' ? data.durationMs : 0) - 1000
  if (chat.review !== null && chat.review.at >= began) return { ...notice, body: `Work to accept: ${summary(chat.review.title)}` }
  const answer = typeof data.answer === 'string' ? summary(data.answer) : ''
  return { ...notice, body: answer || 'Done.' }
}

/** The push message as Angular's service worker reads it: it shows `notification`, and a tap opens `url` in the app. */
function message(notice: Notice): Buffer {
  const notification = {
    title: notice.title,
    body: notice.body,
    tag: notice.tag,
    renotify: true,
    icon: '/icons/icon-192x192.png',
    data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: notice.url } } },
  }
  return Buffer.from(JSON.stringify({ notification }))
}

type Send = (url: string, init: RequestInit) => Promise<Response>

type Delivery = { ok: true } | { ok: false; gone: boolean; error: string }

/**
 * Notifications on the user's devices (Web Push) when a turn ends while nobody is looking at its chat. The hub signs
 * and encrypts each message itself; the browser's push service (Apple's for the iPhone) carries it unread.
 */
export class Push {
  private readonly store: Store
  private readonly subject: string
  private readonly send: Send
  private readonly keys: Vapid
  /** Which chat each open app shows to someone using it, and until when that holds. */
  private readonly watching = new Map<string, { chatId: string; until: number }>()

  constructor(store: Store, subject: string, send: Send = fetch) {
    this.store = store
    this.subject = subject
    this.send = send
    this.keys = vapidKeys(store)
  }

  /** The key the browser subscribes with (`applicationServerKey`). */
  get publicKey(): string {
    return this.keys.publicKey
  }

  /** Keeps a device's subscription. A new one gets a notification at once, so a push service that refuses says so now. */
  async subscribe(value: unknown): Promise<void> {
    const device = subscription(value)
    const known = this.store.pushSubscriptions().some((kept) => kept.endpoint === device.endpoint && kept.keys.auth === device.keys.auth)
    this.store.addPushSubscription(device)
    if (known) return
    const sent = await this.deliver(device, { title: 'Notifications are on', body: 'This device hears when Claude finishes a turn.', tag: 'push-on', url: '/' })
    if (!sent.ok) {
      this.store.removePushSubscription(device.endpoint)
      throw new UserError(`The push service refused the test notification: ${sent.error}`)
    }
  }

  unsubscribe(endpoint: unknown): void {
    if (typeof endpoint === 'string') this.store.removePushSubscription(endpoint)
  }

  /** An open app says which chat someone is using in it, or `null` for none. */
  watch(client: string, chatId: string | null, now = Date.now()): void {
    for (const [key, seen] of this.watching) if (seen.until <= now) this.watching.delete(key)
    if (chatId === null) this.watching.delete(client)
    else this.watching.set(client, { chatId, until: now + WATCH_MS })
  }

  /** Whether someone is using the chat in an open app. */
  watched(chatId: string, now = Date.now()): boolean {
    return [...this.watching.values()].some((seen) => seen.chatId === chatId && seen.until > now)
  }

  /** Hears every chat: a turn that ends while nobody is looking goes to each device, but a `quiet` chat's (a chain's step). */
  listen(chats: Chats, quiet: (chatId: string) => boolean = () => false): void {
    chats.on('hub', (hub) => {
      if (hub.kind !== 'event' || hub.event.type !== 'turn.end' || quiet(hub.event.chatId)) return
      const chat = chats.get(hub.event.chatId)
      const notice = turnNotice(chat, hub.event.data, hub.event.at)
      // Someone in the workflow has its side chats beside them.
      if (notice !== undefined && !this.watched(chat.id) && !(chat.parent !== null && this.watched(chat.parent))) void this.notify(notice)
    })
  }

  /** Sends a notice to every device. A subscription its push service no longer knows (the app unsubscribed) is dropped. */
  async notify(notice: Notice): Promise<void> {
    await Promise.all(
      this.store.pushSubscriptions().map(async (device) => {
        const sent = await this.deliver(device, notice)
        if (sent.ok) return
        if (sent.gone) this.store.removePushSubscription(device.endpoint)
        else console.error(`push to ${new URL(device.endpoint).host} failed: ${sent.error}`)
      }),
    )
  }

  private async deliver(device: Subscription, notice: Notice): Promise<Delivery> {
    try {
      const response = await this.send(device.endpoint, {
        method: 'POST',
        headers: {
          authorization: vapid(device.endpoint, this.keys, this.subject),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(TTL_SECONDS),
          urgency: 'high',
        },
        body: new Uint8Array(encrypt(message(notice), device.keys)),
        signal: AbortSignal.timeout(15_000),
      })
      if (response.ok) return { ok: true }
      const reason = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)
      return { ok: false, gone: response.status === 404 || response.status === 410, error: `${response.status} ${reason}`.trim() }
    } catch (error) {
      return { ok: false, gone: false, error: (error as Error).message }
    }
  }
}
