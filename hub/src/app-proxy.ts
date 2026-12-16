import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, request as forward, type Server, type ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import type { Duplex } from 'node:stream'
import type { Apps } from './apps.ts'
import { access, fromSlotPage } from './auth.ts'
import type { Config } from './config.ts'
import { readJson } from './link.ts'

/** Where the proxy answers itself, in every app: the overlay script, Mark up's, and the console errors it sends. */
export const OVERLAY_PATH = '/__schematic/overlay.js'
export const MARKUP_PATH = '/__schematic/markup.js'
export const LOG_PATH = '/__schematic/log'
const OWN = '/__schematic/'
/** What a request from a page elsewhere hears. */
const ELSEWHERE = "A request from another site is refused: open the app from its workflow's App surface."
/** A page larger than this goes through as it is, without the overlay. */
const PAGE_LIMIT = 8 * 1024 * 1024

/**
 * The headers left out on the way to the app's server: the person's tailnet identity, which the app has no need of,
 * and what Tailscale Serve says of the hop it made (`X-Forwarded-*`). The slot has checked the person already; with
 * those the app would take the request for one from a proxy it does not know, and schematic's own hub refuses that.
 */
const DROPPED = /^(tailscale-|x-forwarded-|forwarded$|x-real-ip$)/

/** A page's HTML with the overlay script added, before its head ends (else at the top of its body, else first). */
export function inject(html: string): string {
  const tag = `<script type="module" src="${OVERLAY_PATH}"></script>`
  const head = /<\/head\s*>/i.exec(html)
  if (head !== null) return html.slice(0, head.index) + tag + html.slice(head.index)
  const body = /<body\b[^>]*>/i.exec(html)
  if (body !== null) return html.slice(0, body.index + body[0].length) + tag + html.slice(body.index + body[0].length)
  return tag + html
}

/**
 * The pages that may frame an app: the hub's own, on this machine and, for a request that came through Tailscale
 * Serve, on the tailnet name it came by. No other site can put the app in a frame.
 */
export function frameAncestors(headers: IncomingHttpHeaders, hubPort: number): string {
  const origins = [`http://127.0.0.1:${hubPort}`, `http://localhost:${hubPort}`]
  const name = tailnetName(headers)
  if (name !== undefined) origins.push(`https://${name}`)
  return `frame-ancestors ${origins.join(' ')}`
}

/** The name a request asked for, without its port. */
function hostName(headers: IncomingHttpHeaders): string {
  return String(headers.host ?? '').replace(/:\d+$/, '')
}

/** The tailnet name a request through Tailscale Serve came by; undefined for one made on this machine. */
function tailnetName(headers: IncomingHttpHeaders): string | undefined {
  const name = hostName(headers)
  return headers['tailscale-user-login'] !== undefined && /^[a-z0-9.-]+$/i.test(name) ? name : undefined
}

/**
 * The slots' origins as a page of the hub frames them: the other way round from `frameAncestors`. They are on the
 * name the page's own request came by, each slot a port of it, as the web app builds them (`slotOrigin`).
 */
export function slotOrigins(headers: IncomingHttpHeaders, slots: readonly number[]): string[] {
  const name = tailnetName(headers)
  if (name !== undefined) return slots.map((slot) => `https://${name}:${slot}`)
  const asked = hostName(headers)
  const local = asked === 'localhost' || asked === '[::1]' ? asked : '127.0.0.1'
  return slots.map((slot) => `http://${local}:${slot}`)
}

/** A request's headers for the app's server: as if asked on its own address (dev servers check the Host). */
export function upstreamHeaders(headers: IncomingHttpHeaders, port: number): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (DROPPED.test(name)) continue
    out[name] = value
  }
  out.host = `localhost:${port}`
  if (out.origin !== undefined) out.origin = `http://localhost:${port}`
  out['accept-encoding'] = 'identity'
  return out
}

/** A response's headers for the browser: framed only by the hub, and sent back to the slot rather than the server. */
export function downstreamHeaders(headers: IncomingHttpHeaders, port: number, ancestors: string): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (name === 'x-frame-options') continue
    out[name] = value
  }
  const location = out.location
  if (typeof location === 'string') out.location = location.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}(?=/|$)`), '') || '/'
  const policy = out['content-security-policy']
  out['content-security-policy'] = policy === undefined ? ancestors : [...(Array.isArray(policy) ? policy : [policy]), ancestors]
  return out
}

/** Whether a failed request is worth telling Claude of: not a missing icon or source map. */
function telling(path: string): boolean {
  return !/(^\/favicon\.ico|\.map)$/.test(path) && !path.startsWith(OWN)
}

function plain(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  response.end(text)
}

/**
 * The slots: one port of the hub's for each app shown at once, each an origin of its own. A slot passes every request
 * to the server its app shows, as checked as the hub's own (`access`): a page there can reach neither the hub's API
 * (another origin) nor anything framed by another site. Its pages get the overlay; its failed requests are told.
 */
export class AppProxy {
  private readonly config: Config
  private readonly apps: Apps
  private readonly servers: Server[] = []
  /** The WebSockets passing through: the servers do not count them as theirs once upgraded. */
  private readonly sockets = new Set<Duplex>()
  /** The scripts served, their types stripped: read again when their file changes. */
  private readonly scripts = new Map<string, { mtime: number; code: string }>()

  constructor(config: Config, apps: Apps) {
    this.config = config
    this.apps = apps
  }

  /** Listens on every slot it can: answers those it got (a port in use is left out, and said). */
  async listen(): Promise<number[]> {
    const bound: number[] = []
    for (const slot of this.config.appPorts) {
      const server = createServer((request, response) => {
        void this.handle(slot, request, response).catch((error: unknown) => {
          if (!response.headersSent) plain(response, 500, (error as Error).message)
          else response.destroy()
        })
      })
      server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(slot, request, socket, head))
      const ok = await new Promise<boolean>((resolve) => {
        server.once('error', (error) => {
          console.warn(`app proxy: port ${slot} is not free (${(error as NodeJS.ErrnoException).code}): no app is shown on it`)
          resolve(false)
        })
        server.listen(slot, '127.0.0.1', () => resolve(true))
      })
      if (!ok) continue
      this.servers.push(server)
      bound.push(slot)
    }
    return bound
  }

  close(): void {
    for (const server of this.servers) {
      server.close()
      server.closeAllConnections()
    }
    for (const socket of this.sockets) socket.destroy()
  }

  private async handle(slot: number, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const allowed = access(request.headers, this.config.allowedLogins, slot)
    if (!allowed.ok) return plain(response, 403, allowed.reason)
    const method = request.method ?? 'GET'
    if (!fromSlotPage(request.headers, method)) return plain(response, 403, ELSEWHERE)
    const path = new URL(request.url ?? '/', 'http://app').pathname
    if (path === OVERLAY_PATH) return this.script(response, this.config.overlayFile)
    if (path === MARKUP_PATH) return this.script(response, this.config.markupFile)
    if (path === LOG_PATH) return this.log(slot, request, response)
    const target = this.apps.target(slot)
    if (target === null) return plain(response, 503, 'No app is shown on this port. Open it from the App surface of a chat.')
    const ancestors = frameAncestors(request.headers, this.config.port)
    const upstream = forward({ host: 'localhost', port: target.port, method, path: request.url, headers: upstreamHeaders(request.headers, target.port) })
    upstream.on('response', (answer) => {
      const status = answer.statusCode ?? 502
      if (status >= 400 && telling(path)) this.apps.problem(slot, 'request', `${method} ${request.url} → ${status}`)
      const headers = downstreamHeaders(answer.headers, target.port, ancestors)
      const encoded = answer.headers['content-encoding'] !== undefined && answer.headers['content-encoding'] !== 'identity'
      if (method === 'HEAD' || encoded || !/^text\/html\b/i.test(String(answer.headers['content-type'] ?? ''))) {
        response.writeHead(status, headers)
        answer.pipe(response)
        return
      }
      // A page: read whole, the overlay added.
      const chunks: Buffer[] = []
      let length = 0
      answer.on('data', (chunk: Buffer) => {
        length += chunk.length
        chunks.push(chunk)
      })
      answer.on('end', () => {
        const body = length > PAGE_LIMIT ? Buffer.concat(chunks) : Buffer.from(inject(Buffer.concat(chunks).toString('utf8')), 'utf8')
        delete headers['transfer-encoding']
        response.writeHead(status, { ...headers, 'content-length': String(body.length) })
        response.end(body)
      })
      answer.on('error', () => response.destroy())
    })
    upstream.on('error', (error) => {
      if (telling(path)) this.apps.problem(slot, 'request', `${method} ${request.url} → no answer (${(error as NodeJS.ErrnoException).code ?? error.message})`)
      if (response.headersSent) return void response.destroy()
      plain(response, 502, 'The app does not answer: its server is starting, or it stopped. The App surface says which.')
    })
    request.pipe(upstream)
  }

  /** A WebSocket (a dev server's live reload), passed through both ways. */
  private upgrade(slot: number, request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy())
    const allowed = access(request.headers, this.config.allowedLogins, slot)
    const target = this.apps.target(slot)
    // A WebSocket knows no same-origin rule of its own: a page anywhere may open one, so the slot looks at who asks.
    if (!allowed.ok || !fromSlotPage(request.headers, 'GET', true) || target === null) return void socket.destroy()
    const upstream = forward({ host: 'localhost', port: target.port, method: request.method, path: request.url, headers: upstreamHeaders(request.headers, target.port) })
    upstream.on('upgrade', (answer, theirs: Duplex, theirHead: Buffer) => {
      const lines = [`HTTP/1.1 ${answer.statusCode ?? 101} ${answer.statusMessage ?? 'Switching Protocols'}`]
      for (let index = 0; index < answer.rawHeaders.length; index += 2) lines.push(`${answer.rawHeaders[index]}: ${answer.rawHeaders[index + 1]}`)
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (theirHead.length > 0) socket.write(theirHead)
      if (head.length > 0) theirs.write(head)
      // Either end gone, both go: a socket left half open would outlive its page.
      const done = () => {
        socket.destroy()
        theirs.destroy()
        this.sockets.delete(socket)
        this.sockets.delete(theirs)
      }
      for (const one of [socket, theirs]) {
        this.sockets.add(one)
        one.on('error', done)
        one.on('end', done)
        one.on('close', done)
      }
      theirs.pipe(socket)
      socket.pipe(theirs)
    })
    upstream.on('response', (answer) => {
      socket.end(`HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ''}\r\n\r\n`)
      answer.resume()
    })
    upstream.on('error', () => socket.destroy())
    upstream.end()
  }

  /** A script of the overlay's, its types stripped: read again when its file changes. */
  private async script(response: ServerResponse, file: string): Promise<void> {
    const changed = (await stat(file)).mtimeMs
    let script = this.scripts.get(file)
    if (script?.mtime !== changed) {
      script = { mtime: changed, code: stripTypeScriptTypes(await readFile(file, 'utf8')) }
      this.scripts.set(file, script)
    }
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    response.end(script.code)
  }

  /** An error from the page's console, as the overlay sends it: only from the app's own page. */
  private async log(slot: number, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || request.headers['sec-fetch-site'] !== 'same-origin') return plain(response, 403, 'only the app itself sends its console')
    let body: unknown
    try {
      body = await readJson(request, 16 * 1024)
    } catch {
      return plain(response, 400, 'not JSON')
    }
    const text = (body as { text?: unknown } | null)?.text
    if (typeof text === 'string' && text.trim() !== '') this.apps.problem(slot, 'console', text.trim())
    response.writeHead(204, { 'cache-control': 'no-store' })
    response.end()
  }
}
