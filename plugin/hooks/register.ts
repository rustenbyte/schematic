import type { EngineInterface, Register } from 'claude-code'

/**
 * claude-interface's link from a chat's claude session to the hub.
 *
 * The hub starts each chat's claude in tmux with `CI_SOCKET`, `CI_CHAT` and `CI_SECRET` set; without them this plugin
 * does nothing. What it does:
 * - posts what the session does (its state, prompts, the turn's text as it streams, tool calls with their diffs, the
 *   turn's end and usage) to the hub over the Unix socket;
 * - long-polls the hub for requests (usage, commands, a sync after the hub restarts);
 * - puts permission requests to the phone, while the terminal dialog stays open: whichever answers first wins;
 * - with `CI_SCHEMATIC` set, gives Claude schematic's read-only queries as tools, and the project's map in the app
 *   beside the chat: `map_show` shows the person parts of it, `map_view` tells what they have in sight there.
 *
 * Prompts and slash commands do not come through here: the hub types them into the terminal, so they are the
 * person's own input, as at the keyboard.
 */

type Event = Record<string, unknown> & { type: string }

let socket: string | undefined
let chat: string | undefined
let secret: string | undefined
let polling = false

const TEXT_LIMIT = 4000
const PATCH_LINES = 800
const DELTA_MS = 120

const SCHEMATIC_LIMIT = 60_000

/** schematic's queries, as tools: each runs `schematic --project <cwd> <verb> [argument]`. */
const SCHEMATIC_TOOLS = [
  {
    name: 'schematic_routes',
    verb: 'routes',
    description: "List the project's API routes and frontend pages with their handlers, from schematic's last scan.",
  },
  {
    name: 'schematic_trace',
    verb: 'trace',
    argument: 'start',
    argumentDescription: 'A route such as "GET /api/items", or a function name',
    description: 'Every path a route or a function may take through the code, as schematic resolved it: the calls, in order, down to the database and outside services.',
  },
  {
    name: 'schematic_chip',
    verb: 'chip',
    argument: 'component',
    argumentDescription: 'A class name, or a unique end of one',
    description: 'One component as schematic sees it: its wires (what it calls), pins (what it offers), holders and callers.',
  },
  {
    name: 'schematic_flows',
    verb: 'flows',
    description: "List the flows schematic recorded from the project's tests.",
  },
  {
    name: 'schematic_flow',
    verb: 'flow',
    argument: 'name',
    argumentDescription: "The flow's name, or its test id",
    description: 'The path one recorded flow took, against the paths it may take.',
  },
] as const

/** The map beside the chat, as tools: the hub places what Claude names and the app shows it. */
const MAP_TOOLS = [
  {
    name: 'map_show',
    description:
      "Shows the person what you are talking about on this project's architecture map, which claude-interface draws beside this chat: schematic's sheets, each folder drawn as a C4 diagram of its parts and the calls between them. It opens the sheet of the nearest folder that holds everything you name and lights those parts and calls. Use it whenever you explain how the code is built, where a change goes or went, or how a call travels: point at the parts instead of only naming them, one sheet for each point you make. Name a part by its element id (as map_view and schematic's tools give them, such as `hub.chats`), its file or folder path, or a class or function name. It answers with what it showed and what it could not find.",
    inputSchema: {
      type: 'object',
      properties: {
        parts: {
          type: 'array',
          items: { type: 'string' },
          description: 'The parts to light: element ids, file or folder paths, class or function names.',
        },
        wires: {
          type: 'array',
          items: {
            type: 'object',
            properties: { from: { type: 'string' }, to: { type: 'string' } },
            required: ['from', 'to'],
            additionalProperties: false,
          },
          description: 'Calls to light, each from the part that calls to the part it calls.',
        },
        sheet: {
          type: 'string',
          description: 'The folder whose sheet to open, by element id (`*` for the top). By default, the nearest folder that holds everything named.',
        },
        level: {
          type: 'string',
          enum: ['context', 'container', 'component', 'code'],
          description: "container draws a folder's subfolders and files, component its classes and modules, code their methods too. By default component when a class is named, else container.",
        },
        note: { type: 'string', description: 'One sentence the person reads with it: what to look at.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'map_view',
    description:
      "What the person has in sight on this project's architecture map beside the chat: the sheet and its level, the part or call they selected, and every part on the sheet with its element id. Call it before you answer when they refer to the map: \"this\", \"here\", \"the selected part\", \"what I'm looking at\".",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const

let schematicBin: string | undefined
let mapping = false
/** What each map_show call showed, by its tool call: it goes to the hub with the call's result, for the chat. */
const shownBy = new Map<string, unknown>()

function linked(): boolean {
  return socket !== undefined && chat !== undefined && secret !== undefined
}

/** A copy of `value` small enough to send: long strings cut, long lists cut. */
function trim(value: unknown, limit = 2000, depth = 0): unknown {
  if (typeof value === 'string') return value.length > limit ? `${value.slice(0, limit)}… (${value.length - limit} more characters)` : value
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const kept = value.slice(0, 200).map((item) => trim(item, limit, depth + 1))
    return value.length > 200 ? [...kept, `… ${value.length - 200} more`] : kept
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, trim(item, limit, depth + 1)]))
}

async function post($: EngineInterface, events: Event | Event[]): Promise<void> {
  if (!linked()) return
  try {
    await $.http.fetch(`http://hub/link/${chat}/events`, {
      method: 'POST',
      socketPath: socket,
      headers: { 'content-type': 'application/json', 'x-ci-secret': secret as string },
      body: JSON.stringify(Array.isArray(events) ? events : [events]),
      timeoutMs: 10_000,
    })
  } catch {
    // The hub is away (restarting): the chat goes on, and the next sync tells the hub where it stands.
  }
}

/** The permission mode (`default`, `acceptEdits`, `plan`, …), which Shift+Tab cycles; undefined where none is served. */
async function mode($: EngineInterface): Promise<string | undefined> {
  const { value } = await $.state.get({ plugin: 'engine', key: 'mode' })
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The main loop's model and effort as its last request named them, and as last posted. */
let ran: { model?: string; effort?: string } = {}

/** The main loop's model, as `/model` shows it; undefined where the engine does not say. */
async function model($: EngineInterface): Promise<string | undefined> {
  try {
    return (await $.session.model()) || undefined
  } catch {
    return undefined
  }
}

async function hello($: EngineInterface): Promise<void> {
  const info = await $.session.info()
  await post($, {
    type: 'hello',
    sessionId: await $.session.id(),
    state: info.state ?? { status: 'idle' },
    mode: await mode($),
    model: ran.model ?? (await model($)),
    effort: ran.effort,
  })
}

/** Posts the model and effort a main-loop request names, when they are not the ones the last named. */
async function requested($: EngineInterface, step: { model: string; effort?: string | number }): Promise<void> {
  const effort = step.effort === undefined ? undefined : String(step.effort)
  if (step.model === ran.model && effort === ran.effort) return
  ran = { model: step.model, effort }
  await post($, { type: 'model', model: step.model, effort })
}

async function usage($: EngineInterface): Promise<void> {
  const { startedAt, context, rateLimits, cost } = await $.session.usage()
  await post($, { type: 'usage', usage: { startedAt, context, rateLimits, cost } })
}

async function answer($: EngineInterface, message: Record<string, unknown>): Promise<void> {
  switch (message.type) {
    case 'sync':
      await hello($)
      await usage($)
      return
    case 'usage':
      await usage($)
      return
    case 'commands': {
      const list = await $.command.list()
      await post($, { type: 'commands', list: list.map(({ name, description, source }) => ({ name, description, source })) })
      return
    }
    default:
      return
  }
}

/** Asks the hub for messages, again and again, for as long as the session lives. */
function poll($: EngineInterface): void {
  $.clock.after(0, async () => {
    try {
      const began = await $.clock.now()
      const response = await $.http.fetch(`http://hub/link/${chat}/inbox`, {
        socketPath: socket,
        headers: { 'x-ci-secret': secret as string },
        timeoutMs: 40_000,
      })
      if (response.ok) {
        const messages = JSON.parse(response.text || '[]') as Record<string, unknown>[]
        for (const message of messages) {
          $.clock.after(0, () => answer($, message))
        }
        // The hub holds an empty answer for a while; one that comes back at once is not to be asked again at once.
        if (messages.length === 0 && (await $.clock.now()) - began < 1000) await $.clock.sleep(1000)
      } else {
        await $.clock.sleep(5000)
      }
    } catch {
      await $.clock.sleep(2000)
    }
    poll($)
  })
}

/** What a tool's result says, and for a file edit its diff, small enough to send. */
async function registerSchematic($: EngineInterface, bin: string): Promise<void> {
  // schematic is not on the PATH: it lives in claude-interface's own folder.
  const rescan = `If it says the project has no scan, or the code changed since, the user scans it from the project's Map, or scan it with Bash: \`'${bin}' --project . scan\` (with \`--package <folder>\` for each package it cannot find).`
  for (const spec of SCHEMATIC_TOOLS) {
    const argument = 'argument' in spec ? spec.argument : undefined
    await $.tool.register({
      name: spec.name,
      description: `${spec.description} Read-only; much faster than reading the files to find the same. ${rescan}`,
      inputSchema: {
        type: 'object',
        properties: argument === undefined ? {} : { [argument]: { type: 'string', description: 'argumentDescription' in spec ? spec.argumentDescription : '' } },
        required: argument === undefined ? [] : [argument],
        additionalProperties: false,
      },
      isReadOnly: true,
      isConcurrencySafe: true,
      searchHint: 'architecture routes call paths components schematic',
    })
  }
}

async function registerMap($: EngineInterface): Promise<void> {
  for (const spec of MAP_TOOLS) {
    await $.tool.register({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      isReadOnly: true,
      isConcurrencySafe: true,
      searchHint: 'architecture map sheet show highlight point',
    })
  }
}

/** Shows the person parts of the map, or tells what they have in sight on it: the hub answers both. */
async function map($: EngineInterface, name: string, input: Record<string, unknown>) {
  if (!linked()) return { deny: 'the map is in claude-interface, which this session is not linked to' }
  const show = name.endsWith('map_show')
  const asked = Object.fromEntries(['parts', 'wires', 'sheet', 'level', 'note'].filter((key) => input[key] !== undefined).map((key) => [key, input[key]]))
  let response: { ok: boolean; status: number; text: string }
  try {
    response = await $.http.fetch(`http://hub/link/${chat}/${show ? 'show' : 'sight'}`, {
      method: show ? 'POST' : 'GET',
      socketPath: socket,
      headers: { 'content-type': 'application/json', 'x-ci-secret': secret as string },
      body: show ? JSON.stringify(asked) : undefined,
      timeoutMs: 300_000,
    })
  } catch (error) {
    return { deny: `claude-interface did not answer: ${(error as Error).message}` }
  }
  const answered = JSON.parse(response.text || '{}') as { text?: string; error?: string; show?: unknown; sight?: unknown }
  if (!response.ok) return { deny: answered.error ?? `claude-interface answered ${response.status}` }
  const text = answered.text ?? ''
  const id = input.tool_use_id
  if (show && typeof id === 'string' && answered.show !== null && typeof answered.show === 'object') shownBy.set(id, answered.show)
  // A tool's result is text: what it showed goes to the hub beside it, from tool.call.
  return { result: text, content: [{ type: 'text' as const, text }] }
}

/** Runs one schematic query for the model. */
async function schematic($: EngineInterface, name: string, input: Record<string, unknown>) {
  const spec = SCHEMATIC_TOOLS.find((tool) => name === tool.name || name.endsWith(`__${tool.name}`))
  if (spec === undefined || schematicBin === undefined) return { deny: 'schematic is not set up for this chat' }
  const argument = 'argument' in spec ? input[spec.argument] : undefined
  if ('argument' in spec && (typeof argument !== 'string' || argument === '')) return { deny: `${spec.argument} is required` }
  const argv = [schematicBin, '--project', await $.session.cwd(), spec.verb, ...(typeof argument === 'string' ? [argument] : [])]
  const run = await $.process.run(argv, { timeoutMs: 180_000 })
  const output = (run.stdout + (run.stderr ? `\n${run.stderr}` : '')).trim() || '(no output)'
  const text = (run.exitCode === 0 ? '' : `schematic exited with ${run.exitCode}\n`) + trim(output, SCHEMATIC_LIMIT)
  return { result: text, content: [{ type: 'text' as const, text }] }
}

function outcome(tool: string, result: unknown): Record<string, unknown> {
  const answered = (result ?? {}) as { text?: unknown; isError?: unknown; result?: unknown }
  const out: Record<string, unknown> = {
    ok: answered.isError !== true,
    text: typeof answered.text === 'string' ? trim(answered.text, TEXT_LIMIT) : '',
  }
  const detail = answered.result as Record<string, unknown> | undefined
  if (detail !== undefined && typeof detail === 'object' && typeof detail.filePath === 'string') {
    out.filePath = detail.filePath
    let lines = 0
    const patch = Array.isArray(detail.structuredPatch)
      ? (detail.structuredPatch as { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[]).flatMap((hunk) => {
          if (lines >= PATCH_LINES) return []
          const kept = hunk.lines.slice(0, PATCH_LINES - lines).map((line) => trim(line, 400) as string)
          lines += kept.length
          return [{ ...hunk, lines: kept }]
        })
      : []
    out.patch = patch
    out.truncated = lines >= PATCH_LINES
    if (detail.type === 'create' && typeof detail.content === 'string') {
      out.kind = 'create'
      out.content = trim(detail.content.split('\n').slice(0, PATCH_LINES).join('\n'), 60_000)
    } else {
      out.kind = tool === 'Write' ? 'overwrite' : 'edit'
    }
  }
  return out
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    ran = {}
    socket = await $.env.get('CI_SOCKET')
    chat = await $.env.get('CI_CHAT')
    secret = await $.env.get('CI_SECRET')
    const bin = await $.env.get('CI_SCHEMATIC')
    if (bin !== undefined && bin !== '' && schematicBin === undefined) {
      schematicBin = bin
      await registerSchematic($, bin)
    }
    if (!linked()) return result
    if (schematicBin !== undefined && !mapping) {
      mapping = true
      await registerMap($)
    }
    await hello($)
    if (!polling) {
      polling = true
      poll($)
    }
    return result
  })

  // The tools registered above, once a call is allowed; the name may come with the plugin's prefix or without it.
  on('tool.run', { tool: /^(mcp__hub-link__)?schematic_(routes|trace|chip|flows|flow)$/ }, async ($, e) =>
    schematic($, e.tool, e as Record<string, unknown>),
  ).catch(($, e, next) => next(e))
  on('tool.run', { tool: /^(mcp__hub-link__)?map_(show|view)$/ }, async ($, e) => map($, e.tool, e as Record<string, unknown>)).catch(
    ($, e, next) => next(e),
  )

  on('session.state', async ($, e, next) => {
    await post($, { type: 'state', status: e.status, waitingFor: e.waitingFor })
    return next(e)
  })

  // Shift+Tab at the terminal (the hub presses it for the web app), plan mode ending, and the like.
  on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
    const result = await next(e)
    if (typeof e.value === 'string' && e.value !== '') await post($, { type: 'mode', mode: e.value })
    return result
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    await post($, { type: 'session.end', reason: e.reason, sessionId: e.sessionId })
    if (e.reason === 'clear') {
      // A /clear goes on in this process under a new id, with no session.start: tell the hub which.
      $.clock.after(300, async () => {
        await post($, { type: 'session', sessionId: await $.session.id() })
        await usage($)
      })
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await post($, { type: 'prompt', text: trim(e.text, 20_000), origin: e.origin })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    await post($, { type: 'turn.start', turnId: e.turnId, agentId: e.agentId })
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    // What the request runs on, past `--model`, `--effort` and the user's defaults: the chat's header shows it.
    if (e.agentId === undefined && linked()) await requested($, e)
    // The block streaming now, and the part of its text not yet sent as a delta.
    let block: { index: number; kind: 'text' | 'thinking'; text: string } | undefined
    let unsent = ''
    let flushed = Date.now()
    const send = async () => {
      if (block === undefined || unsent === '') return
      const text = unsent
      unsent = ''
      flushed = Date.now()
      await post($, { type: 'delta', turnId: e.turnId, step: e.index, index: block.index, text, agentId: e.agentId })
    }
    // A block is posted whole the moment it ends, so it lands before the tool calls that follow it.
    const finish = async () => {
      if (block === undefined) return
      await send()
      const done = block
      block = undefined
      if (done.text.trim() !== '') {
        await post($, { type: done.kind, turnId: e.turnId, step: e.index, index: done.index, text: done.text, agentId: e.agentId })
      }
    }
    for await (const chunk of stream) {
      yield chunk
      if (!linked()) continue
      if (chunk.kind === 'text' || chunk.kind === 'thinking') {
        if (block !== undefined && (block.index !== chunk.index || block.kind !== chunk.kind)) await finish()
        block ??= { index: chunk.index, kind: chunk.kind, text: '' }
        block.text += chunk.text
        if (chunk.kind === 'text') {
          unsent += chunk.text
          if (Date.now() - flushed >= DELTA_MS) await send()
        }
      } else if (chunk.kind === 'tool' || chunk.kind === 'stop') {
        await finish()
      }
    }
    await finish()
    return await stream.result
  })

  on('tool.call', async ($, e, next) => {
    const { tool, tool_use_id: id, agentId: _agentId, ...input } = e as typeof e & { agentId?: string }
    const agentId = (e as { agentId?: string }).agentId
    await post($, { type: 'tool', id, tool, input: trim(input), agentId })
    const result = await next(e)
    // What map_show showed, for the chat to show it again.
    const shown = id === undefined ? undefined : shownBy.get(id)
    if (id !== undefined) shownBy.delete(id)
    await post($, { type: 'tool.result', id, tool, agentId, ...outcome(tool, result), ...(shown === undefined ? {} : { show: shown }) })
    return result
  }).catch(($, e, next) => next(e))

  on('classic.PermissionRequest', async ($, e, next) => {
    if (!linked()) return next(e)
    const suggestions = e.permission_suggestions ?? []
    const response = await $.http.fetch(`http://hub/link/${chat}/permission`, {
      method: 'POST',
      socketPath: socket,
      headers: { 'content-type': 'application/json', 'x-ci-secret': secret as string },
      body: JSON.stringify({ tool: e.tool_name, input: trim(e.tool_input), canAlways: suggestions.length > 0 }),
      timeoutMs: 600_000,
    })
    const answered = JSON.parse(response.text || '{}') as { allow?: boolean; always?: boolean }
    if (answered.allow === true) {
      return { decision: { behavior: 'allow', ...(answered.always && suggestions.length > 0 ? { updatedPermissions: suggestions } : {}) } }
    }
    if (answered.allow === false) return { decision: { behavior: 'deny', message: 'Denied from claude-interface.' } }
    return next(e) // no answer from the phone: the terminal dialog decides
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await post($, {
      type: 'turn.end',
      turnId: e.turnId,
      agentId: e.agentId,
      reason: e.reason,
      durationMs: e.durationMs,
      answer: trim(e.answer, 20_000),
      usage: result.usage ?? null,
    })
    if (e.agentId === undefined) await usage($)
    return result
  })
}
