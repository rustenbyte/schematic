import { chmod, mkdir, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { type Chats, UserError } from './chats.ts'
import { IMAGE_LIMIT } from './images.ts'
import type { Maps, ShowRequest } from './maps.ts'

const MAX_BODY = 8 * 1024 * 1024

async function readBytes(request: IncomingMessage, limit: number): Promise<Buffer> {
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
export async function serveLink(chats: Chats, maps: Maps): Promise<Server> {
  const path = chats.socketPath
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await chmod(dirname(path), 0o700)
  await rm(path, { force: true })
  const server = createServer((request, response) => {
    void handle(chats, maps, request, response).catch((error: unknown) => {
      if (!response.headersSent) send(response, 500, { error: (error as Error).message })
      else response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  await chmod(path, 0o600)
  return server
}

async function handle(chats: Chats, maps: Maps, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const match = /^\/link\/([\w-]+)\/(events|inbox|permission|images|show|sight)$/.exec(new URL(request.url ?? '/', 'http://hub').pathname)
  if (match === null) return send(response, 404, { error: 'not found' })
  const [, id, what] = match as unknown as [string, string, string]
  const secret = request.headers['x-ci-secret']
  const chat = chats.linked(id, Array.isArray(secret) ? secret[0] : secret)
  if (chat === undefined) return send(response, 403, { error: 'unknown chat or wrong secret' })
  // The map of the chat's project: what Claude shows on it, and what the person has in sight there.
  if (what === 'sight' && request.method === 'GET') return send(response, 200, maps.sight(chat.projectPath))
  if (what === 'show' && request.method === 'POST') {
    try {
      return send(response, 200, await maps.show(chat.projectPath, id, (await readJson(request)) as ShowRequest))
    } catch (error) {
      if (error instanceof UserError || error instanceof SyntaxError) return send(response, 400, { error: error.message })
      throw error
    }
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
  if (what === 'events') {
    chats.receive(id, Array.isArray(body) ? (body as Record<string, unknown>[]) : [body as Record<string, unknown>])
    return send(response, 200, {})
  }
  const asked = body as { tool?: unknown; input?: unknown; canAlways?: unknown; toolUseId?: unknown }
  const answer = await chats.ask(id, { tool: asked.tool, input: asked.input, canAlways: asked.canAlways, toolUseId: asked.toolUseId }, closed.signal)
  if (!closed.signal.aborted) send(response, 200, answer)
}
