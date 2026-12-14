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
 * Whether a request that changes something comes from the web app itself. A page on another site can make a phone on
 * the tailnet send a form or a simple fetch to the hub, but it cannot add a custom header without CORS, which the hub
 * never grants; the Origin and Fetch Metadata headers say the same where the browser sends them.
 */
export function fromApp(headers: IncomingHttpHeaders): boolean {
  if (header(headers, 'x-ci') !== '1') return false
  const site = header(headers, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  const origin = header(headers, 'origin')
  if (origin === undefined) return true
  const host = header(headers, 'x-forwarded-host') ?? header(headers, 'host')
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}
