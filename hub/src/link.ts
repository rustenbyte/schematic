import { chmod, mkdir, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import type { Acceptance } from './accept.ts'
import type { Chains } from './chains.ts'
import { type Chats, UserError } from './chats.ts'
import { IMAGE_LIMIT } from './images.ts'
import type { Surfaces } from './surfaces.ts'

const MAX_BODY = 8 * 1024 * 1024

export async function readBytes(request: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error('body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function readJson(request: IncomingMessage, limit = MAX_BODY): Promise<unknown> {
  const text = (await readBytes(request, limit)).toString('utf8')
  return text === '' ? {} : (JSON.parse(text) as unknown)
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

/**
 * The plugin's way in: a Unix socket in the hub's private run folder (0700), so only this user's processes reach it,
 * and each chat's secret on every request.
 */
export async function serveLink(chats: Chats, surfaces: Surfaces, acceptance: Acceptance, chains?: Chains): Promise<Server> {
  if (process.platform === 'win32') return serveLoopbackLink(chats, surfaces, acceptance, chains)
  const path = chats.socketPath
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await chmod(dirname(path), 0o700)
  await rm(path, { force: true })
  const server = createServer((request, response) => {
    void handle(chats, surfaces, acceptance, chains, request, response).catch((error: unknown) => {
      if (!response.headersSent) send(response, 500, { error: (error as Error).message })
      else response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  await chmod(path, 0o600)
  return server
}

/**
 * The plugin's way in on Windows, which has no Unix socket a plugin can reach: a port on 127.0.0.1. Any program on
 * this machine can open it, so what keeps the others out is each chat's secret, on every request. A web page cannot
 * send one: a browser names its page in `Origin`, which the plugin never sends, and such a request is refused, as is
 * one for another host (a name rebound to 127.0.0.1).
 */
async function serveLoopbackLink(chats: Chats, surfaces: Surfaces, acceptance: Acceptance, chains: Chains | undefined): Promise<Server> {
  const wanted = Number(new URL(chats.socketPath).port)
  const server = createServer((request, response) => {
    const { port } = server.address() as AddressInfo
    if (request.headers.origin !== undefined || request.headers.host !== `127.0.0.1:${port}`) return send(response, 403, { error: 'not the plugin' })
    void handle(chats, surfaces, acceptance, chains, request, response).catch((error: unknown) => {
      if (!response.headersSent) send(response, 500, { error: (error as Error).message })
      else response.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' ? new Error(`the plugin's link cannot listen on 127.0.0.1:${wanted}: the port is in use (another hub? set linkPort in config.json)`) : error)
    })
    server.listen(wanted, '127.0.0.1', resolve)
  })
  chats.linkAt(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  return server
}

async function handle(
  chats: Chats,
  surfaces: Surfaces,
  acceptance: Acceptance,
  chains: Chains | undefined,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://hub')
  const pathname = url.pathname
  const match = /^\/link\/([\w-]+)\/(?:(\w+)\/(?=show$|sight$))?(events|inbox|permission|images|show|sight|spoken|work|base|chain)$/.exec(pathname)
  if (match === null) return send(response, 404, { error: 'not found' })
  const [, id, named, what] = match as unknown as [string, string, string | undefined, string]
  const secret = request.headers['x-ci-secret']
  const chat = chats.linked(id, Array.isArray(secret) ? secret[0] : secret)
  if (chat === undefined) return send(response, 403, { error: 'unknown chat or wrong secret' })
  // A surface of the chat's project: what Claude shows on it, and what the person has in sight there. Without a
  // surface it is the map, as the plugin a chat started with before the other surfaces may still ask.
  if (what === 'show' || what === 'sight') {
    const surface = named ?? 'map'
    try {
      if (what === 'sight' && request.method === 'GET') return send(response, 200, surfaces.sight(chat.projectPath, surface, id, Object.fromEntries(url.searchParams)))
      if (what === 'show' && request.method === 'POST') {
        const asked = await readJson(request)
        if (typeof asked !== 'object' || asked === null || Array.isArray(asked)) throw new UserError('ask with an object')
        return send(response, 200, await surfaces.show(chat.projectPath, id, surface, asked as Record<string, unknown>))
      }
    } catch (error) {
      if (error instanceof UserError || error instanceof SyntaxError) return send(response, 400, { error: error.message })
      throw error
    }
    return send(response, 405, { error: 'method not allowed' })
  }
  // Whether the prompt being submitted was spoken in voice mode, so that the plugin tells Claude.
  if (what === 'spoken') {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' })
    const asked = (await readJson(request)) as { prompt?: unknown } | null
    return send(response, 200, { spoken: chats.wasSpoken(id, typeof asked?.prompt === 'string' ? asked.prompt : '') })
  }
  const closed = new AbortController()
  response.on('close', () => {
    if (!response.writableFinished) closed.abort()
  })
  if (what === 'inbox' && request.method === 'GET') {
    return send(response, 200, await chats.poll(id, closed.signal))
  }
  if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' })
  if (what === 'images') {
    // The image's bytes as they are; the hub tells what they are from the bytes themselves.
    try {
      return send(response, 200, chats.keepImage(await readBytes(request, IMAGE_LIMIT)))
    } catch (error) {
      if (error instanceof UserError) return send(response, 400, { error: error.message })
      throw error
    }
  }
  const body = await readJson(request)
  // Claude puts its finished work to the person (work_ready): what is not whole yet is refused, saying why.
  if (what === 'work') {
    try {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError('ask with an object')
      return send(response, 200, { text: await acceptance.present(id, body as Record<string, unknown>) })
    } catch (error) {
      if (error instanceof UserError) return send(response, 400, { error: error.message })
      return send(response, 400, { error: `the work could not be put to the person: ${(error as Error).message.trim().split('\n').at(-1)}` })
    }
  }
  // Claude settles the branch the workflow builds on (workflow_base): its worktree moves onto it, or it says why not.
  if (what === 'base') {
    try {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError('ask with an object')
      const text = await chats.chooseBase(id, body as Record<string, unknown>)
      return send(response, 200, { text, base: chats.get(id).base })
    } catch (error) {
      if (error instanceof UserError) return send(response, 400, { error: error.message })
      return send(response, 400, { error: `the worktree could not be moved: ${(error as Error).message.trim().split('\n').at(-1)}` })
    }
  }
  // A chain: Claude drafts one for the person (chain_plan), or a step stops it for them (chain_blocked).
  if (what === 'chain') {
    try {
      if (chains === undefined) throw new UserError('this hub runs no chains')
      const asked = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as { plan?: unknown; blocked?: unknown; toolUseId?: unknown }
      const toolUseId = typeof asked.toolUseId === 'string' ? { toolUseId: asked.toolUseId } : {}
      if (typeof asked.plan === 'object' && asked.plan !== null) return send(response, 200, { text: await chains.draft(id, { ...(asked.plan as Record<string, unknown>), ...toolUseId }) })
      if (typeof asked.blocked === 'object' && asked.blocked !== null) return send(response, 200, { text: await chains.blocked(id, asked.blocked as Record<string, unknown>) })
      throw new UserError('ask with {plan} or {blocked}')
    } catch (error) {
      if (error instanceof UserError) return send(response, 400, { error: error.message })
      return send(response, 400, { error: `the chain could not be put to the person: ${(error as Error).message.trim().split('\n').at(-1)}` })
    }
  }
  if (what === 'events') {
    chats.receive(id, Array.isArray(body) ? (body as Record<string, unknown>[]) : [body as Record<string, unknown>])
    return send(response, 200, {})
  }
  // A permission request, or (`{wait}`) the plugin asking again for one it was told to wait on.
  const asked = body as { tool?: unknown; input?: unknown; canAlways?: unknown; toolUseId?: unknown; wait?: unknown }
  const reply =
    typeof asked.wait === 'string'
      ? await chats.wait(id, asked.wait, closed.signal)
      : await chats.ask(id, { tool: asked.tool, input: asked.input, canAlways: asked.canAlways, toolUseId: asked.toolUseId }, closed.signal)
  if (!closed.signal.aborted) send(response, 200, reply)
}
