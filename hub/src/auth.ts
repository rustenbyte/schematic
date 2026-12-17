import type { IncomingHttpHeaders } from 'node:http'

export type Access = { ok: true; login: string | null } | { ok: false; reason: string }

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

/**
 * Who may use the web app. The hub listens on 127.0.0.1 only, so a request comes either from this machine or through
 * `tailscale serve`, which names the tailnet user in `Tailscale-User-Login`:
 * - through Serve, the login must be in `allowedLogins`;
 * - Funnel (the public internet) and any other proxy are refused;
 * - from this machine, the Host must be the loopback address, so a web page that rebinds its own name to 127.0.0.1
 *   is refused too.
 */
export function access(headers: IncomingHttpHeaders, allowedLogins: readonly string[], port: number): Access {
  if (header(headers, 'tailscale-funnel-request') !== undefined) return { ok: false, reason: 'Funnel requests are refused' }
  const login = header(headers, 'tailscale-user-login')
  if (login !== undefined) {
    return allowedLogins.includes(login) ? { ok: true, login } : { ok: false, reason: `${login} is not in allowedLogins` }
  }
  if (header(headers, 'x-forwarded-for') !== undefined || header(headers, 'forwarded') !== undefined) {
    return { ok: false, reason: 'a proxied request without a Tailscale identity' }
  }
  const host = header(headers, 'host') ?? ''
  const local = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]
  return local.includes(host) ? { ok: true, login: null } : { ok: false, reason: `unexpected host ${host}` }
}

/**
 * Whether the page that asks is on the machine the hub runs on, where what the hub opens shows: a request straight to
 * 127.0.0.1 (which `access` lets through from this machine only), or one Tailscale Serve brought from one of this
 * machine's own addresses (`own`). Serve names where it came from last in `X-Forwarded-For`.
 */
export function onThisMachine(headers: IncomingHttpHeaders, own: ReadonlySet<string>): boolean {
  const forwarded = header(headers, 'x-forwarded-for')
  if (header(headers, 'tailscale-user-login') === undefined) return forwarded === undefined && header(headers, 'forwarded') === undefined
  const from = (forwarded ?? '').split(',').at(-1)!.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d)/, '').replace(/%.*$/, '')
  return from !== '' && own.has(from)
}

/**
 * Whether a request that changes something comes from the web app itself. A page on another site can make a phone on
 * the tailnet send a form or a simple fetch to the hub, but it cannot add a custom header without CORS, which the hub
 * never grants; the Origin and Fetch Metadata headers say the same where the browser sends them.
 */
export function fromApp(headers: IncomingHttpHeaders): boolean {
  if (header(headers, 'x-ci') !== '1') return false
  const site = header(headers, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  return ownOrigin(headers)
}

/**
 * Whether the page that asks is on the address it asks: its `Origin` names the host the request came by (the one
 * Tailscale Serve was asked for, else the Host). A request without an `Origin` is no other page's.
 */
export function ownOrigin(headers: IncomingHttpHeaders): boolean {
  const origin = header(headers, 'origin')
  if (origin === undefined) return true
  const host = header(headers, 'x-forwarded-host') ?? header(headers, 'host')
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * Whether the hub answers a read: not one a page elsewhere asks. Such a page cannot see the answer (the hub grants no
 * CORS), but the read would run, and its timing and its failing tell. The app's own reads are `same-origin`, an
 * address opened or typed is `none`, and what is no browser sends nothing.
 */
export function ownRead(headers: IncomingHttpHeaders): boolean {
  const site = header(headers, 'sec-fetch-site')
  return site === undefined || site === 'same-origin' || site === 'none'
}

/**
 * Whether a slot answers a request: one of its app's own pages, the workbench's frame, or no page at all. A page on
 * another site reaches a slot as the person does (their device carries the login), and the slot hands the app's
 * server its own `Origin`, so what another site asks must stop at the slot:
 * - `Sec-Fetch-Site: cross-site` is refused;
 * - `same-site` (another port of this machine: the hub, another chat's app) passes only as a navigation, which is the
 *   workbench's frame or a tab opened from it;
 * - a request that changes something, and every WebSocket (`upgrade`), needs the slot's own `Origin` where it has one:
 *   browsers send it with both.
 * What sends neither header (curl, a server's own client) is no page and passes, as checked as before.
 */
export function fromSlotPage(headers: IncomingHttpHeaders, method: string, upgrade = false): boolean {
  const site = header(headers, 'sec-fetch-site')
  if (site === 'cross-site') return false
  if (site === 'same-site' && header(headers, 'sec-fetch-mode') !== 'navigate') return false
  if (upgrade || (method !== 'GET' && method !== 'HEAD')) return ownOrigin(headers)
  return true
}
