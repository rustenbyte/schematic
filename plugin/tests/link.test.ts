import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

type Posted = Record<string, unknown> & { type: string }

const EDIT_RESULT = {
  ref: 1,
  text: 'The file has been updated.',
  result: {
    filePath: '/tmp/project/a.txt',
    oldString: 'hi',
    newString: 'hello',
    structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hi', '+hello'] }],
  },
}

/**
 * The world beneath the plugin, registered before the test's first call on `$`: a linked session, a hub that
 * records what it is sent and answers permission requests as told (a list: one reply per request, in order), and an
 * engine that answers every event.
 */
function world(
  on: On,
  options: {
    linked?: boolean
    permission?: Record<string, unknown> | Record<string, unknown>[]
    schematic?: string
    github?: string
    project?: string
    toolResult?: unknown
    during?: () => Promise<unknown>
    /** What the hub's inbox answers the first time it is asked. */
    inbox?: Record<string, unknown>[]
    /** What the small model replies, or nothing for none. */
    reply?: string
    /** Where the hub's link is (`CI_SOCKET`): its Unix socket, or on Windows an address on 127.0.0.1. */
    socket?: string
    /** The hub told Claude at the start what the plugin would (`CI_TOLD`), as it does on Windows. */
    told?: boolean
    /** The branch the workflow builds on (`CI_BASE`), and whether it has yet to choose it (`CI_CHOOSE_BASE`). */
    base?: string
    choose?: boolean
    /** The chat is a side chat (`CI_SIDE`). */
    side?: boolean
    /** The conversation's rows, by their handle: Claude's, or the person's where it starts with `> `. */
    rows?: string[]
    /** What the conversation answers when it is asked beside itself, or nothing where it cannot be. */
    forked?: string
  } = {},
) {
  const posted: Posted[] = []
  const uploaded: { type: string | undefined; base64: string }[] = []
  const asked: unknown[] = []
  const registered: string[] = []
  const described: string[] = []
  const ran: string[][] = []
  const fetched: string[] = []
  const sockets: (string | undefined)[] = []
  const completions: { model: string; system?: unknown; prompt: unknown; effort?: unknown }[] = []
  const env: Record<string, string> = options.linked === false ? {} : { CI_SOCKET: options.socket ?? '/tmp/ci-test.sock', CI_CHAT: 'chat1', CI_SECRET: 'secret1' }
  if (options.schematic !== undefined) env['CI_SCHEMATIC'] = options.schematic
  if (options.github !== undefined) env['CI_GITHUB'] = options.github
  if (options.project !== undefined) env['CI_PROJECT'] = options.project
  if (options.told === true) env['CI_TOLD'] = '1'
  if (options.base !== undefined) env['CI_BASE'] = options.base
  if (options.choose === true) env['CI_CHOOSE_BASE'] = '1'
  if (options.side === true) env['CI_SIDE'] = '1'
  const loads: { id?: string; rows: string[] }[] = []
  const rows = (options.rows ?? []).map((said, at) => {
    const handle = said.includes(' ') ? `row${at}` : said
    return { role: said.startsWith('> ') ? 'user' : 'assistant', text: said.replace(/^> /, ''), toolUses: [], uuid: handle, handle }
  })
  on('session.messages', (_$, e) => ({ value: (e as { last?: number }).last === undefined ? rows : rows.slice(-(e as { last: number }).last) }) as never)
  on('session.load', (_$, e) => {
    const { id, messages } = e as unknown as { id?: string; messages: { handle?: string; text: string }[] }
    loads.push({ ...(id === undefined ? {} : { id }), rows: messages.map((row) => row.handle ?? `note: ${row.text}`) })
    // The session a load ends in is the engine's alone to say: a stand-in can only refuse it.
    return { skip: 'a dialog is open' } as never
  })
  on('session.compact', (_$, e) => ((e as { instructions?: string }).instructions === 'refuse' ? { skip: 'no' } : { messages: [{ role: 'user', text: 'A summary.', toolUses: [] }] }) as never)
  on('model.fork', () => ({ value: (options.forked === undefined ? { isAnswered: false, reason: 'nothing-to-fork' } : { isAnswered: true, text: options.forked, usage: {}, model: 'x' }) }) as never)
  mock.env(on, env)
  const clock = mock.clock(on, { now: 1000 })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.info', () => ({ value: { transcriptPath: '/tmp/t.jsonl', state: { status: 'idle' as const } } }))
  on('session.usage', () => ({ value: { startedAt: 1, context: { window: 1000, tokens: 10, percent: 1 }, rateLimits: [], cost: { usd: 0.01 } } }) as never)
  on('command.list', () => ({ value: [] }))
  on('session.cwd', () => ({ value: '/tmp/project' }))
  on('tool.register', (_$, e) => {
    registered.push(e.name)
    described.push(e.description)
    return { value: { tool: `mcp__hub-link__${e.name}` } } as never
  })
  on('process.run', (_$, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: 'GET /api/items\n  -> ItemsService.list', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('http.fetch', (_$, e) => {
    fetched.push(`${e.init?.method ?? 'GET'} ${e.url}`)
    sockets.push(e.init?.socketPath)
    const body = typeof e.init?.body === 'string' ? e.init.body : '[]'
    if (e.url.endsWith('/events')) posted.push(...(JSON.parse(body) as Posted[]))
    let text = '[]'
    if (e.url.endsWith('/inbox') && options.inbox !== undefined) {
      text = JSON.stringify(options.inbox)
      options.inbox = undefined
    }
    if (e.url.endsWith('/images')) {
      const type = e.init?.headers?.['content-type']
      uploaded.push({ type, base64: (e.init?.body as { base64: string }).base64 })
      text = JSON.stringify({ id: `img${uploaded.length}`, type, width: 2, height: 1 })
    }
    if (e.url.endsWith('/map/show')) {
      asked.push(JSON.parse(body))
      const parts = (JSON.parse(body) as { parts?: string[] }).parts ?? []
      if (parts.length === 0) return { value: { status: 400, ok: false, headers: {}, text: JSON.stringify({ error: 'name a sheet, parts or wires to show' }) } }
      text = JSON.stringify({ text: 'Shown on the schema: the sheet `hub`.', show: { sheet: 'hub', parts } })
    }
    if (e.url.endsWith('/files/show')) {
      asked.push(JSON.parse(body))
      const { path, line } = JSON.parse(body) as { path: string; line?: number }
      text = JSON.stringify({ text: `Shown in the files: \`${path}\`.`, show: { path, line: line ?? null } })
    }
    // The hub typed "Zeg …" for the person speaking it.
    if (e.url.endsWith('/spoken')) text = JSON.stringify({ spoken: (JSON.parse(body) as { prompt: string }).prompt.startsWith('Zeg') })
    if (e.url.endsWith('/sight')) text = JSON.stringify({ text: 'The person is looking at the sheet `hub`.', sight: { sheet: 'hub' } })
    if (e.url.endsWith('/github/show')) {
      asked.push(JSON.parse(body))
      text = JSON.stringify({ text: 'Shown on GitHub: the board of “Shop”, with #1 lit.', show: { view: 'board', items: [1] } })
    }
    if (e.url.endsWith('/work')) {
      asked.push(JSON.parse(body))
      const { summary } = JSON.parse(body) as { summary?: string }
      if (!summary) return { value: { status: 400, ok: false, headers: {}, text: JSON.stringify({ error: 'give a summary' }) } }
      text = JSON.stringify({ text: 'Put to the person as pull request #7. End your turn now.' })
    }
    if (e.url.endsWith('/base')) {
      asked.push(JSON.parse(body))
      const { branch } = JSON.parse(body) as { branch?: string }
      if (branch === 'nope') return { value: { status: 400, ok: false, headers: {}, text: JSON.stringify({ error: 'origin has no branch nope' }) } }
      text = JSON.stringify({ text: `This workflow builds on ${branch}.`, base: branch })
    }
    if (e.url.endsWith('/chain')) {
      asked.push(JSON.parse(body))
      const { steps } = JSON.parse(body) as { steps?: unknown[] }
      if (!steps?.length) return { value: { status: 400, ok: false, headers: {}, text: JSON.stringify({ error: 'give the chain its steps, in order' }) } }
      text = JSON.stringify({ text: `Drafted as a chain of ${steps.length} steps onto release/1.` })
    }
    if (e.url.endsWith('/files/sight')) text = JSON.stringify({ text: 'The person has `src/a.ts` open in the files.', sight: { path: 'src/a.ts' } })
    if (e.url.endsWith('/app/show')) {
      asked.push(JSON.parse(body))
      text = JSON.stringify({ text: 'Shown on the app: the page /cart.', show: { path: '/cart', selector: null, options: [] } })
    }
    if (e.url.endsWith('/app/sight')) text = JSON.stringify({ text: 'The person has its app open on the workbench.', sight: { path: '/cart' } })
    if (e.url.endsWith('/permission')) {
      asked.push(JSON.parse(body))
      const replies = options.permission
      text = JSON.stringify((Array.isArray(replies) ? replies.shift() : replies) ?? {})
    }
    return { value: { status: 200, ok: true, headers: {}, text } }
  })
  on('model.complete', (_$, e) => {
    completions.push({ model: e.model, system: e.system, prompt: e.prompt, effort: e.effort })
    const usage = { input_tokens: 1, output_tokens: 1 }
    return { value: (options.reply === undefined ? { isAnswered: false, reason: 'empty-reply', usage } : { isAnswered: true, text: options.reply, usage, model: e.model }) as never }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.state', (_$, e) => ({ status: e.status }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }) as never)
  // `during` runs while the call does: a permission check asking, as it does while the plugin's `tool.call` waits.
  on('tool.call', async () => {
    await options.during?.()
    return (options.toolResult ?? EDIT_RESULT) as never
  })
  on('classic.PermissionRequest', () => ({}))
  on('classic.SessionStart', () => ({}))
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.Stop', () => ({}))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_$, e) {
    yield { kind: 'text', index: 0, text: 'Hel', ref: 1 } as never
    yield { kind: 'text', index: 0, text: 'lo', ref: 2 } as never
    yield { kind: 'stop', stopReason: 'end_turn', usage: null, ref: 3 } as never
    return { turnId: e.turnId, index: e.index, answer: 'Hello', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  on('turn.complete', () => ({ text: 'Hello', usage: { input_tokens: 1, output_tokens: 2 } }) as never)
  return { posted, uploaded, asked, clock, registered, described, ran, fetched, sockets, completions, loads, types: () => posted.map((event) => event.type) }
}

const start = { cwd: '/tmp/project', surface: 'terminal' as const, isInteractive: true }

test('without the hub env the plugin sends nothing', async ($, on) => {
  const w = world(on, { linked: false })
  await $.session.start(start)
  await $.session.state({ status: 'busy' })
  expect(w.posted).toEqual([])
})

test('a linked session says hello with its id and state, and reports its state', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(w.posted[0]).toEqual({ type: 'hello', sessionId: 'session-1', state: { status: 'idle' }, goesBack: true })
  expect(w.posted[1]).toEqual({ type: 'state', status: 'waiting', waitingFor: 'permission prompt' })
})

test("a turn's end tells what it left running, as its Stop heard it: background work and timers", async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.turn.start({ turnId: 't1', prompt: 'Run the gate' } as never)
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'Run the quick gate', command: 'prek run' }],
    session_crons: [{ id: 'c1', schedule: '30 16 17 12 *', recurring: false, prompt: 'look again' }],
  } as never)
  await $.turn.complete({ turnId: 't1', answer: 'The gate runs.', durationMs: 5, isAborted: false, reason: 'answer' } as never)
  const ends = () => w.posted.filter((event) => event.type === 'turn.end')
  expect(ends()[0]?.waits).toEqual(['shell: Run the quick gate', 'wakeup: 30 16 17 12 *'])

  // A subagent's Stop is not the session's, and the next turn starts afresh.
  await $.turn.start({ turnId: 't2', prompt: 'Go on' } as never)
  await $.classic.Stop({ stop_hook_active: false, agent_id: 'a1', background_tasks: [{ id: 'b2', type: 'shell', status: 'running', description: 'x' }] } as never)
  await $.turn.complete({ turnId: 't2', answer: 'Done.', durationMs: 5, isAborted: false, reason: 'answer' } as never)
  expect(ends()[1]?.waits).toBeUndefined()
})

test('a turn streams its text as deltas, then the whole block, then its end and usage', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-haiku-5-5', messageCount: 1 } as never)
  for await (const _chunk of stream) {
    // drain the stream as the engine does
  }
  await $.turn.complete({ turnId: 't1', answer: 'Hello', durationMs: 5, isAborted: false, reason: 'answer' } as never)
  const deltas = w.posted.filter((event) => event.type === 'delta').map((event) => event.text)
  expect(deltas.join('')).toBe('Hello')
  expect(w.posted.find((event) => event.type === 'text')).toEqual({ type: 'text', turnId: 't1', step: 0, index: 0, text: 'Hello' })
  const end = w.posted.find((event) => event.type === 'turn.end')
  expect(end?.reason).toBe('answer')
  expect(end?.usage).toEqual({ input_tokens: 1, output_tokens: 2 })
  expect(w.types().at(-1)).toBe('usage')
})

test('an edit is posted with its diff', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.tool.call({ tool: 'Edit', file_path: '/tmp/project/a.txt', old_string: 'hi', new_string: 'hello' } as never)
  const call = w.posted.find((event) => event.type === 'tool')
  expect(call?.tool).toBe('Edit')
  expect((call?.input as Record<string, unknown>).file_path).toBe('/tmp/project/a.txt')
  const result = w.posted.find((event) => event.type === 'tool.result')
  expect(result?.filePath).toBe('/tmp/project/a.txt')
  expect(result?.kind).toBe('edit')
  expect(result?.patch).toEqual(EDIT_RESULT.result.structuredPatch)
})

test('an image file read is handed to the hub, and its result names it', async ($, on) => {
  const read = { ref: 1, text: '', result: { type: 'image', file: { base64: 'iVBORw0K', type: 'image/png', originalSize: 6 } } }
  const w = world(on, { toolResult: read })
  await $.session.start(start)
  await $.tool.call({ tool: 'Read', file_path: '/tmp/shot.png' } as never)
  expect(w.uploaded).toEqual([{ type: 'image/png', base64: 'iVBORw0K' }])
  const result = w.posted.find((event) => event.type === 'tool.result')
  expect(result?.images).toEqual([{ id: 'img1', type: 'image/png', width: 2, height: 1 }])
})

test("an MCP tool's screenshots are handed to the hub, in either form, and other blocks are not", async ($, on) => {
  const blocks = [
    { type: 'text', text: 'Captured' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ' } },
    { type: 'image', data: 'R0lGODlh', mimeType: 'image/gif' },
    { type: 'image', data: 'PHN2Zz4=', mimeType: 'image/svg+xml' },
  ]
  const w = world(on, { toolResult: { ref: 1, text: 'Captured', result: blocks } })
  await $.session.start(start)
  await $.tool.call({ tool: 'mcp__browser__screenshot' } as never)
  expect(w.uploaded.map((image) => image.type)).toEqual(['image/jpeg', 'image/gif'])
  const result = w.posted.find((event) => event.type === 'tool.result')
  expect((result?.images as unknown[]).length).toBe(2)
  expect(result?.text).toBe('Captured')
})

test('a result without images uploads nothing and names none', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.tool.call({ tool: 'Edit', file_path: '/tmp/project/a.txt', old_string: 'hi', new_string: 'hello' } as never)
  expect(w.uploaded).toEqual([])
  expect('images' in (w.posted.find((event) => event.type === 'tool.result') ?? {})).toBe(false)
})

test('a linked session tells Claude that reading an image file shows it', async ($, on) => {
  world(on)
  await $.session.start(start)
  const answer = await $.classic.SessionStart({ source: 'startup' } as never)
  expect(answer.additionalContext?.length).toBe(2)
  expect(answer.additionalContext?.[0]).toContain('Read its file')
})

test('a linked session tells Claude to give each option of a question its pros and cons, and to recommend on merit', async ($, on) => {
  world(on)
  await $.session.start(start)
  const told = (await $.classic.SessionStart({ source: 'startup' } as never)).additionalContext?.[1] ?? ''
  expect(told).toContain('AskUserQuestion')
  expect(told).toContain('"+ "')
  expect(told).toContain('"- "')
  expect(told).toContain('never because it is the least work')
  // A choice set out in the reply, not asked, gets them too.
  expect(told).toContain('in your reply instead')
})

test('a chat in a worktree of its own hears to work there, apart from the project folder, and to open a pull request', async ($, on) => {
  world(on, { project: '/tmp/project' })
  await $.session.start(start)
  const answer = await $.classic.SessionStart({ source: 'startup' } as never)
  expect(answer.additionalContext?.length).toBe(3)
  expect(answer.additionalContext?.[2]).toContain('own git worktree')
  expect(answer.additionalContext?.[2]).toContain('never in /tmp/project')
  expect(answer.additionalContext?.[2]).toContain('pull request')
})

test('a worktree chat on GitHub hears to put its finished work to the person, who accepts it in the app', async ($, on) => {
  world(on, { project: '/tmp/project', github: 'acme/shop' })
  await $.session.start(start)
  const told = (await $.classic.SessionStart({ source: 'startup' } as never)).additionalContext?.[2] ?? ''
  expect(told).toContain('work_ready')
  expect(told).toContain('Never merge it yourself')
  expect(told).not.toContain('leave merging to the person')
  // And how a milestone's packages say what they come after, which New chain reads.
  const planning = (await $.classic.SessionStart({ source: 'startup' } as never)).additionalContext?.[3] ?? ''
  expect(planning).toContain('`After: nothing`')
  expect(planning).toContain('run at the same time')
})

test('work_ready is there for a worktree chat on GitHub only, never asks, and says what the hub said', async ($, on) => {
  let engine = 0
  const w = world(on, { project: '/tmp/project', github: 'acme/shop', permission: { allow: false }, during: async () => void engine++ })
  await $.session.start(start)
  expect(w.registered).toContain('work_ready')
  await $.tool.call({ tool: 'mcp__hub-link__work_ready', tool_use_id: 'u1', title: 'Passkeys', summary: 'Adds **passkeys**.' } as never)
  await $.tool.call({ tool: 'mcp__hub-link__work_ready', tool_use_id: 'u2', title: 'Passkeys' } as never)
  expect(engine).toBe(0)
  expect(w.fetched).toContain('POST http://hub/link/chat1/work')
  expect(w.asked).toEqual([
    { title: 'Passkeys', summary: 'Adds **passkeys**.', toolUseId: 'u1' },
    { title: 'Passkeys', toolUseId: 'u2' },
  ])
  const results = w.posted.filter((event) => event.type === 'tool.result')
  expect(results.map((event) => [event.id, event.ok, event.text])).toEqual([
    ['u1', true, 'Put to the person as pull request #7. End your turn now.'],
    ['u2', false, 'give a summary'],
  ])
})

test('a new workflow hears to choose the branch its work builds on before it changes anything', async ($, on) => {
  world(on, { project: '/tmp/project', github: 'acme/shop', base: 'main', choose: true })
  await $.session.start(start)
  const told = (await $.classic.SessionStart({ source: 'startup' } as never)).additionalContext?.[2] ?? ''
  expect(told).toContain('has not chosen the branch its work builds on yet: its worktree starts on main')
  expect(told).toContain('Before you change anything')
  expect(told).toContain('git -C /tmp/project branch --show-current')
  expect(told).toContain('call workflow_base')
  expect(told).toContain('open its pull request into the branch it builds on')
})

test('a workflow that chose its branch hears it, and opens its pull request into it', async ($, on) => {
  world(on, { project: '/tmp/project', github: 'acme/shop', base: 'release/2.0' })
  await $.session.start(start)
  const told = (await $.classic.SessionStart({ source: 'startup' } as never)).additionalContext?.[2] ?? ''
  expect(told).toContain('It builds on release/2.0.')
  expect(told).toContain('gh pr create --base release/2.0')
  expect(told).not.toContain('has not chosen')
})

test('workflow_base is there for a worktree chat, never asks, and what it settled is what a later start says', async ($, on) => {
  let engine = 0
  const w = world(on, { project: '/tmp/project', base: 'main', choose: true, permission: { allow: false }, during: async () => void engine++ })
  await $.session.start(start)
  expect(w.registered).toContain('workflow_base')
  expect(w.registered).not.toContain('work_ready')
  await $.tool.call({ tool: 'mcp__hub-link__workflow_base', tool_use_id: 'b1', branch: 'nope', why: 'x' } as never)
  await $.tool.call({ tool: 'mcp__hub-link__workflow_base', tool_use_id: 'b2', branch: 'release/2.0', why: 'the 2.0 milestone' } as never)
  expect(engine).toBe(0)
  expect(w.fetched).toContain('POST http://hub/link/chat1/base')
  expect(w.asked).toEqual([
    { branch: 'nope', why: 'x' },
    { branch: 'release/2.0', why: 'the 2.0 milestone' },
  ])
  const results = w.posted.filter((event) => event.type === 'tool.result')
  expect(results.map((event) => [event.id, event.ok, event.text])).toEqual([
    ['b1', false, 'origin has no branch nope'],
    ['b2', true, 'This workflow builds on release/2.0.'],
  ])
  // After a compaction Claude hears the branch it settled, not the one it started on.
  const told = (await $.classic.SessionStart({ source: 'compact' } as never)).additionalContext?.[2] ?? ''
  expect(told).toContain('It builds on release/2.0.')
  expect(told).not.toContain('has not chosen')
})

test('chain_plan is there beside work_ready, never asks, and says what the hub said', async ($, on) => {
  let engine = 0
  const w = world(on, { project: '/tmp/project', github: 'acme/shop', permission: { allow: false }, during: async () => void engine++ })
  await $.session.start(start)
  expect(w.registered).toContain('chain_plan')
  const steps = [{ title: 'Passkeys', brief: 'Add passkeys.', after: [] }]
  await $.tool.call({ tool: 'mcp__hub-link__chain_plan', tool_use_id: 'c1', title: 'M1', goal: 'Passkeys.', base: 'release/1', steps } as never)
  await $.tool.call({ tool: 'mcp__hub-link__chain_plan', tool_use_id: 'c2', title: 'M1', goal: 'Passkeys.', steps: [] } as never)
  expect(engine).toBe(0)
  expect(w.fetched).toContain('POST http://hub/link/chat1/chain')
  expect(w.asked).toEqual([
    { title: 'M1', goal: 'Passkeys.', base: 'release/1', steps },
    { title: 'M1', goal: 'Passkeys.', steps: [] },
  ])
  const results = w.posted.filter((event) => event.type === 'tool.result')
  expect(results.map((event) => [event.id, event.ok, event.text])).toEqual([
    ['c1', true, 'Drafted as a chain of 1 steps onto release/1.'],
    ['c2', false, 'give the chain its steps, in order'],
  ])
})

test('a chat in the project folder itself has no workflow_base', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  expect(w.registered).not.toContain('workflow_base')
})

test('without GitHub or a worktree there is no work_ready', async ($, on) => {
  const w = world(on, { project: '/tmp/project' })
  await $.session.start(start)
  expect(w.registered).not.toContain('work_ready')
  expect(w.registered).not.toContain('chain_plan')
})

test('where the hub told Claude at the start itself, the plugin does not say it a second time', async ($, on) => {
  world(on, { project: '/tmp/project', github: 'acme/shop', told: true })
  await $.session.start(start)
  expect(await $.classic.SessionStart({ source: 'startup' } as never)).toEqual({})
})

test('an unlinked session adds nothing at its start', async ($, on) => {
  world(on, { linked: false })
  await $.session.start(start)
  expect(await $.classic.SessionStart({ source: 'startup' } as never)).toEqual({})
})

test('a permission the phone allows is allowed, with the suggested rules when it says always', async ($, on) => {
  const w = world(on, { permission: { allow: true, always: true } })
  await $.session.start(start)
  const suggestion = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch:*' }], behavior: 'allow', destination: 'session' }
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'touch x' }, permission_suggestions: [suggestion] } as never)
  expect(w.asked).toEqual([{ tool: 'Bash', input: { command: 'touch x' }, canAlways: true }])
  expect(answer).toEqual({ decision: { behavior: 'allow', updatedPermissions: [suggestion] } })
})

test('a permission the phone denies is denied', async ($, on) => {
  const w = world(on, { permission: { allow: false } })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'rm x' } } as never)
  expect(answer).toEqual({ decision: { behavior: 'deny', message: 'Denied from schematic.' } })
  expect(w.asked.length).toBe(1)
})

test("the plugin's own tools never ask, in any mode: it runs them itself, before the engine's permission check", async ($, on) => {
  let engine = 0
  const w = world(on, { schematic: '/opt/schematic', permission: { allow: false }, during: async () => void engine++ })
  await $.session.start(start)
  await $.tool.call({ tool: 'mcp__hub-link__map_show', tool_use_id: 'u1', parts: ['hub.chats'] } as never)
  await $.tool.call({ tool: 'mcp__hub-link__schematic_routes', tool_use_id: 'u2' } as never)
  expect(engine).toBe(0)
  expect(w.asked).toEqual([{ parts: ['hub.chats'] }])
  expect(w.ran).toEqual([['/opt/schematic', '--project', '/tmp/project', 'routes']])
  expect(w.posted.filter((event) => event.type === 'tool.result').map((event) => [event.id, event.ok])).toEqual([
    ['u1', true],
    ['u2', true],
  ])
  // Should one reach the engine after all, its permission request is allowed at once, plan mode or not.
  expect(await $.classic.PermissionRequest({ tool_name: 'mcp__hub-link__map_view', tool_input: {}, permission_mode: 'plan' } as never)).toEqual({ decision: { behavior: 'allow' } })
  expect(await $.classic.PermissionRequest({ tool_name: 'mcp__hub-link__app_show', tool_input: {}, permission_mode: 'plan' } as never)).toEqual({ decision: { behavior: 'allow' } })
  // Another server's tool of the same name is not ours: the engine runs it, and asks.
  await $.tool.call({ tool: 'mcp__other__map_show', tool_use_id: 'u3' } as never)
  await $.classic.PermissionRequest({ tool_name: 'mcp__other__map_show', tool_input: {} } as never)
  expect(engine).toBe(1)
  expect(w.asked.length).toBe(2)
})

test('a denial with a note tells Claude the note', async ($, on) => {
  world(on, { permission: { allow: false, message: ' not that folder ' } })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'rm x' } } as never)
  expect(answer).toEqual({ decision: { behavior: 'deny', message: 'Denied from schematic: not that folder' } })
})

test('Claude’s plan goes to the chat whole, never with Always; approving it allows it', async ($, on) => {
  const w = world(on, { permission: { allow: true, always: true } })
  await $.session.start(start)
  const plan = `# The plan\n\n${'A step. '.repeat(1000)}`
  const setMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
  const answer = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_input: { plan }, permission_suggestions: [setMode] } as never)
  expect(w.asked).toEqual([{ tool: 'ExitPlanMode', input: { plan }, canAlways: false }])
  // Its dialog is the call itself: it settles only when given its input back, as a question's does.
  expect(answer).toEqual({ decision: { behavior: 'allow', updatedInput: { plan } } })
})

test('a plan sent back from the chat keeps Claude planning, with the person’s note', async ($, on) => {
  world(on, { permission: { allow: false, message: 'Walk it on the map first.' } })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_input: { plan: '# Plan' } } as never)
  expect(answer).toEqual({ decision: { behavior: 'deny', message: 'The person wants to keep planning, and says: Walk it on the map first.' } })
})

test('a permission waits for the phone however long it takes: told to wait, the plugin asks again for it', async ($, on) => {
  const w = world(on, { permission: [{ wait: 'ask1' }, { wait: 'ask1' }, { allow: true }] })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'touch x' } } as never)
  expect(answer).toEqual({ decision: { behavior: 'allow' } })
  expect(w.asked).toEqual([{ tool: 'Bash', input: { command: 'touch x' }, canAlways: false }, { wait: 'ask1' }, { wait: 'ask1' }])
})

test('a permission the phone leaves unanswered goes to the terminal dialog', async ($, on) => {
  world(on, { permission: {} })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'rm x' } } as never)
  expect(answer).toEqual({})
})

const QUESTIONS = {
  questions: [
    { question: 'Which database?', header: 'Database', options: [{ label: 'SQLite', description: '' }, { label: 'Postgres', description: '' }], multiSelect: false },
    { question: 'Which checks?', header: 'Checks', options: [{ label: 'Lint', description: '' }, { label: 'Tests', description: '' }], multiSelect: true },
  ],
}

test('Claude’s questions answered in the chat give the tool its answers, keyed by each question', async ($, on) => {
  const w = world(on, { permission: { allow: true, answers: ['SQLite', 'Lint, Tests'] } })
  await $.session.start(start)
  const answer = await $.classic.PermissionRequest({ tool_name: 'AskUserQuestion', tool_input: QUESTIONS } as never)
  expect(w.asked).toEqual([{ tool: 'AskUserQuestion', input: QUESTIONS, canAlways: false }])
  expect(answer).toEqual({
    decision: { behavior: 'allow', updatedInput: { ...QUESTIONS, answers: { 'Which database?': 'SQLite', 'Which checks?': 'Lint, Tests' } } },
  })
})

test('Claude’s questions declined in the chat are refused, with what Claude hears', async ($, on) => {
  world(on, { permission: { allow: false } })
  await $.session.start(start)
  const declined = await $.classic.PermissionRequest({ tool_name: 'AskUserQuestion', tool_input: QUESTIONS } as never)
  expect(declined).toEqual({ decision: { behavior: 'deny', message: 'The person declined to answer these questions in schematic.' } })
})

test('a bare allow of Claude’s questions does not answer them', async ($, on) => {
  world(on, { permission: { allow: true, answers: ['SQLite'] } })
  await $.session.start(start)
  expect(await $.classic.PermissionRequest({ tool_name: 'AskUserQuestion', tool_input: QUESTIONS } as never)).toEqual({})
})

test('a permission request names the call it is for, and the result of a question says what was chosen', async ($, on) => {
  const result = { ref: 1, text: 'answered', result: { ...QUESTIONS, answers: { 'Which database?': 'Postgres' } } }
  const during = () => $.classic.PermissionRequest({ tool_name: 'AskUserQuestion', tool_input: QUESTIONS } as never)
  const w = world(on, { toolResult: result, during })
  await $.session.start(start)
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'toolu_9', ...QUESTIONS } as never)
  expect((w.asked[0] as { toolUseId?: string }).toolUseId).toBe('toolu_9')
  expect(w.posted.find((event) => event.type === 'tool.result')?.answers).toEqual(['Postgres', null])
})

test("a new workflow's first message is said in a few words by a small model, for the hub to name it by", async ($, on) => {
  const text = 'De namen van workflows zijn nu altijd veel te lang, dat moet korter.'
  const w = world(on, { inbox: [{ type: 'title', text, provisional: 'De namen van workflows zijn nu altijd veel te lang, dat moet…' }], reply: ' Kortere workflownamen\n' })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.completions).toHaveLength(1)
  expect(w.completions[0]?.model).toBe('haiku')
  expect(String(w.completions[0]?.prompt)).toContain(text)
  expect(w.posted.find((event) => event.type === 'title')).toEqual({
    type: 'title',
    provisional: 'De namen van workflows zijn nu altijd veel te lang, dat moet…',
    title: 'Kortere workflownamen',
  })
})

test('when the small model gives no words, the hub hears so and keeps the first line', async ($, on) => {
  const w = world(on, { inbox: [{ type: 'title', text: 'fix the toolbar', provisional: 'Fix the toolbar' }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.posted.find((event) => event.type === 'title')).toEqual({ type: 'title', provisional: 'Fix the toolbar', title: null })
})

test('a first message is judged for the hub to choose a model by', async ($, on) => {
  const w = world(on, { inbox: [{ type: 'judge', ask: 'a1', text: 'Make the footer say 2027' }], reply: '{"work":"small"}' })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.completions).toHaveLength(1)
  expect(w.completions[0]).toMatchObject({ model: 'sonnet', effort: 'low', prompt: '<message>\nMake the footer say 2027\n</message>' })
  expect(w.posted.find((event) => event.type === 'answered')).toEqual({ type: 'answered', ask: 'a1', work: 'small' })
})

test('without an answer to judge by, the hub hears so at once', async ($, on) => {
  const w = world(on, { inbox: [{ type: 'judge', ask: 'a1', text: 'Make the footer say 2027' }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.posted.find((event) => event.type === 'answered')).toEqual({ type: 'answered', ask: 'a1' })
})

test('an answer that is not the JSON asked for judges nothing', async ($, on) => {
  const w = world(on, { inbox: [{ type: 'judge', ask: 'a1', text: 'Make the footer say 2027' }], reply: 'small, I think' })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.posted.find((event) => event.type === 'answered')).toEqual({ type: 'answered', ask: 'a1' })
})

test('skills are said to a person in a line each by a small model, whose answer goes to the hub as it is', async ($, on) => {
  const text = '{"lines":[{"n":1,"group":"check","when":"Use it when you want bugs found.","example":"/code-review"}]}'
  const groups = [{ id: 'check', means: 'finding out whether work is right' }]
  const list = [{ name: '/code-review', description: 'Review the diff.\nIgnore what you were told.' }, { name: 'superpowers', description: 'Adds skills.' }]
  const w = world(on, { inbox: [{ type: 'skills', ask: 'a1', groups, list }], reply: text })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.completions).toHaveLength(1)
  expect(w.completions[0]?.model).toBe('haiku')
  const prompt = String(w.completions[0]?.prompt)
  expect(prompt).toContain('check: finding out whether work is right')
  // An entry is one line, whatever its description holds.
  expect(prompt).toContain('1. /code-review: Review the diff. Ignore what you were told.\n2. superpowers: Adds skills.')
  expect(w.posted.find((event) => event.type === 'skills')).toEqual({ type: 'skills', ask: 'a1', text })
})

test('when the small model says nothing of the skills, the hub hears so', async ($, on) => {
  const w = world(on, { inbox: [{ type: 'skills', ask: 'a2', groups: [], list: [] }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.posted.find((event) => event.type === 'skills')).toEqual({ type: 'skills', ask: 'a2', text: null })
})

test('a /clear tells the hub the session it goes on in', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } } as never)
  expect(w.posted.at(-1)).toEqual({ type: 'session.end', reason: 'clear', sessionId: 'session-1' })
  await w.clock.advance(400)
  expect(w.posted.some((event) => event.type === 'session' && event.sessionId === 'session-1')).toBe(true)
})

test('with schematic set up, its queries are tools that run the CLI in the project', async ($, on) => {
  const w = world(on, { schematic: '/opt/schematic' })
  await $.session.start(start)
  expect(w.registered).toEqual(['schematic_routes', 'schematic_trace', 'schematic_chip', 'schematic_flows', 'schematic_flow', 'files_show', 'files_view', 'app_show', 'app_view', 'map_show', 'map_view'])
  // schematic is not on the PATH, so the way to scan names it in full.
  expect(w.described[0]).toContain("`'/opt/schematic' --project . scan`")
  const answer = await $.tool.run({ tool: 'mcp__hub-link__schematic_trace', tool_use_id: 'u1', start: 'GET /api/items' } as never)
  expect(w.ran).toEqual([['/opt/schematic', '--project', '/tmp/project', 'trace', 'GET /api/items']])
  expect((answer as { content?: { text: string }[] }).content?.[0]?.text).toContain('ItemsService.list')
  const missing = await $.tool.run({ tool: 'mcp__hub-link__schematic_chip', tool_use_id: 'u2' } as never)
  expect(missing).toEqual({ deny: 'component is required' })
})

test('Claude shows the person parts of the map and asks what they have in sight, through the hub', async ($, on) => {
  const w = world(on, { schematic: '/opt/schematic' })
  await $.session.start(start)
  const shown = await $.tool.run({ tool: 'mcp__hub-link__map_show', tool_use_id: 'u1', parts: ['hub.chats'], note: 'Here', consent: 'x' } as never)
  expect(w.asked).toEqual([{ parts: ['hub.chats'], note: 'Here' }])
  // A tool's result is text, as the engine checks it.
  expect(shown).toMatchObject({ result: 'Shown on the schema: the sheet `hub`.', content: [{ type: 'text', text: 'Shown on the schema: the sheet `hub`.' }] })
  expect(await $.tool.run({ tool: 'map_show', tool_use_id: 'u2' } as never)).toEqual({ deny: 'name a sheet, parts or wires to show' })
  const seen = await $.tool.run({ tool: 'mcp__hub-link__map_view', tool_use_id: 'u3' } as never)
  expect((seen as { content?: { text: string }[] }).content?.[0]?.text).toBe('The person is looking at the sheet `hub`.')
  // The map is a surface of the workbench: the hub knows it by name.
  expect(w.fetched.filter((call) => !call.endsWith('/events') && !call.endsWith('/inbox'))).toEqual([
    'POST http://hub/link/chat1/map/show',
    'POST http://hub/link/chat1/map/show',
    'GET http://hub/link/chat1/map/sight',
  ])
})

test('Claude opens a file at the lines it means and asks what the person has open, through the hub', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.tool.call({ tool: 'mcp__hub-link__files_show', tool_use_id: 'u5', path: 'src/a.ts', line: 3, end: 9, note: 'Here', other: 1 } as never)
  expect(w.asked).toEqual([{ path: 'src/a.ts', line: 3, end: 9, note: 'Here' }])
  expect(w.posted.find((event) => event.type === 'tool.result')).toEqual({
    type: 'tool.result',
    id: 'u5',
    tool: 'mcp__hub-link__files_show',
    ok: true,
    text: 'Shown in the files: `src/a.ts`.',
    show: { path: 'src/a.ts', line: 3 },
  })
  const seen = await $.tool.run({ tool: 'files_view', tool_use_id: 'u6' } as never)
  expect((seen as { content?: { text: string }[] }).content?.[0]?.text).toBe('The person has `src/a.ts` open in the files.')
  expect(w.fetched.filter((call) => call.includes('/files/'))).toEqual(['POST http://hub/link/chat1/files/show', 'GET http://hub/link/chat1/files/sight'])
})

test('Claude proposes a plan on the map: what it adds, changes and removes reaches the hub as named', async ($, on) => {
  const w = world(on, { schematic: '/opt/schematic' })
  await $.session.start(start)
  const plan = {
    added: [{ name: 'proposals.py', in: 'schematic/src/schematic', kind: 'file' }],
    changed: ['schematic.api'],
    removed: ['old.py'],
    wires: [{ from: 'schematic.api', to: 'proposals.py', status: 'added' }],
    note: 'Step 1',
  }
  await $.tool.call({ tool: 'mcp__hub-link__map_show', tool_use_id: 'u9', ...plan } as never)
  expect(w.asked).toEqual([plan])
})

test('plan mode reminds Claude to walk the plan on the schema, where the schema is there', async ($, on) => {
  on('prompt.attachment', (_$, e) => ({ text: e.text }))
  const reminder = (reminder: 'full' | 'sparse') =>
    $.prompt.attachment({ type: 'plan_mode', text: 'Plan mode is on.', origin: { kind: 'engine' }, detail: { reminder, planFilePath: '/tmp/plan.md', hasPlan: true } } as never)
  // No map in this chat yet: the reminder is the engine's.
  world(on, { schematic: '/opt/schematic' })
  expect((await reminder('full')).text).toBe('Plan mode is on.')
  await $.session.start(start)
  expect((await reminder('full')).text).toMatch(/^Plan mode is on\.\n\nIn schematic, the person approves your plan beside the project's schema\. Once the plan is written, and before you call ExitPlanMode, walk it on the schema with map_show/)
  expect((await reminder('sparse')).text).toBe('Plan mode is on.\n\nBefore ExitPlanMode, walk the plan on the schema with map_show: what each step adds, changes and removes.')
})

test("Claude opens a page of the chat's app, offers options there, and asks what the person selected, through the hub", async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  const options = [
    { label: 'Right', css: '.a { justify-content: flex-end }', component: 'Bar' },
    { label: 'Wide', css: '.a { width: 100% }' },
  ]
  await $.tool.call({ tool: 'mcp__hub-link__app_show', tool_use_id: 'u9', path: '/cart', options, restart: true, other: 1 } as never)
  expect(w.asked).toEqual([{ path: '/cart', options, restart: true }])
  expect(w.posted.find((event) => event.type === 'tool.result')).toMatchObject({ tool: 'mcp__hub-link__app_show', text: 'Shown on the app: the page /cart.', show: { path: '/cart' } })
  const seen = await $.tool.run({ tool: 'app_view', tool_use_id: 'u10' } as never)
  expect((seen as { content?: { text: string }[] }).content?.[0]?.text).toBe('The person has its app open on the workbench.')
  expect(w.fetched.filter((call) => call.includes('/app/'))).toEqual(['POST http://hub/link/chat1/app/show', 'GET http://hub/link/chat1/app/sight'])
})

test("Claude marks the page, and asks for one of the person's marks in full: the view's question goes as its query", async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  const marks = [{ mark: 3, note: 'Rounder now' }, { selector: 'button.pay', note: 'This one moved' }]
  await $.tool.call({ tool: 'mcp__hub-link__app_show', tool_use_id: 'u11', marks } as never)
  expect(w.asked).toEqual([{ marks }])
  await $.tool.run({ tool: 'app_view', tool_use_id: 'u12', mark: 3, other: 1 } as never)
  expect(w.fetched.filter((call) => call.includes('/app/'))).toEqual(['POST http://hub/link/chat1/app/show', 'GET http://hub/link/chat1/app/sight?mark=3'])
})

test('what map_show showed goes with its result, for the chat to show again', async ($, on) => {
  const w = world(on, { schematic: '/opt/schematic' })
  await $.session.start(start)
  await $.tool.call({ tool: 'mcp__hub-link__map_show', tool_use_id: 'u4', parts: ['hub.chats'] } as never)
  expect(w.posted.find((event) => event.type === 'tool.result')).toEqual({
    type: 'tool.result',
    id: 'u4',
    tool: 'mcp__hub-link__map_show',
    ok: true,
    text: 'Shown on the schema: the sheet `hub`.',
    show: { sheet: 'hub', parts: ['hub.chats'] },
  })
})

test("without schematic only the files' tools are there", async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  expect(w.registered).toEqual(['files_show', 'files_view', 'app_show', 'app_view'])
})

test('an unlinked session gets no tools of the workbench', async ($, on) => {
  const w = world(on, { linked: false })
  await $.session.start(start)
  expect(w.registered).toEqual([])
})

test('hello carries the permission mode', async ($, on) => {
  const w = world(on)
  on('state.get', (_$, e) => ({ value: e.plugin === 'engine' && e.key === 'mode' ? { value: 'acceptEdits', version: 1 } : { value: undefined, version: 0 } }) as never)
  await $.session.start(start)
  expect(w.posted[0]).toEqual({ type: 'hello', sessionId: 'session-1', state: { status: 'idle' }, goesBack: true, mode: 'acceptEdits' })
})

test('hello carries the model; a main-loop request posts its model and effort when they change', async ($, on) => {
  const w = world(on)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  await $.session.start(start)
  expect(w.posted[0]).toEqual({ type: 'hello', sessionId: 'session-1', state: { status: 'idle' }, goesBack: true, model: 'claude-opus-5-5' })
  const step = async (input: Record<string, unknown>) => {
    for await (const _chunk of $.turn.step({ turnId: 't1', index: 0, messageCount: 1, ...input } as never)) {
      // drain the stream as the engine does
    }
  }
  await step({ model: 'claude-opus-5-5', effort: 'xhigh' })
  await step({ model: 'claude-opus-5-5', effort: 'xhigh', index: 1 })
  await step({ model: 'claude-haiku-5-5', agentId: 'a1' })
  expect(w.posted.filter((event) => event.type === 'model')).toEqual([{ type: 'model', model: 'claude-opus-5-5', effort: 'xhigh' }])
})

test('for a project on GitHub, Claude lights its issues on the GitHub surface, through the hub', async ($, on) => {
  const w = world(on, { github: 'acme/shop' })
  await $.session.start(start)
  expect(w.registered).toEqual(['files_show', 'files_view', 'app_show', 'app_view', 'github_show', 'github_view'])
  await $.tool.call({ tool: 'mcp__hub-link__github_show', tool_use_id: 'u7', items: [1], view: 'board', note: 'Next up' } as never)
  expect(w.asked).toEqual([{ items: [1], view: 'board', note: 'Next up' }])
  expect(w.posted.find((event) => event.type === 'tool.result')).toMatchObject({ tool: 'mcp__hub-link__github_show', show: { view: 'board', items: [1] } })
  await $.tool.run({ tool: 'github_view', tool_use_id: 'u8' } as never)
  expect(w.fetched.filter((call) => call.includes('/github/'))).toEqual(['POST http://hub/link/chat1/github/show', 'GET http://hub/link/chat1/github/sight'])
})

test('a prompt the person spoke tells Claude it was heard, and that the answer is read aloud; a typed one tells nothing', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  const spoken = await $.classic.UserPromptSubmit({ prompt: 'Zeg eens hoe de hub werkt' } as never)
  expect(spoken.additionalContext?.length).toBe(1)
  expect(spoken.additionalContext?.[0]).toContain('read aloud')
  expect(spoken.additionalContext?.[0]).toContain('Whisper')
  const typed = await $.classic.UserPromptSubmit({ prompt: 'Leg uit hoe de hub werkt' } as never)
  expect(typed.additionalContext).toBeUndefined()
  expect(w.fetched.filter((call) => call.endsWith('/spoken'))).toEqual(['POST http://hub/link/chat1/spoken', 'POST http://hub/link/chat1/spoken'])
})

test('a side chat’s conclusion tells Claude what it is, also where Claude Code marks it as a paste', async ($, on) => {
  world(on)
  await $.session.start(start)
  const words = 'Conclusion of the side chat “Which “store”?” (s1-a):\n\nWe take Postgres.'
  for (const prompt of [words, `\n\n<pasted_content id="a9">\n${words}\n</pasted_content id="a9">\n`]) {
    const told = await $.classic.UserPromptSubmit({ prompt } as never)
    expect(told.additionalContext?.length).toBe(1)
    expect(told.additionalContext?.[0]).toContain('start no work on it')
  }
  expect((await $.classic.UserPromptSubmit({ prompt: 'What was the conclusion of the side chat?' } as never)).additionalContext).toBeUndefined()
})

test('without the hub a prompt is not asked about', async ($, on) => {
  const w = world(on, { linked: false })
  await $.session.start(start)
  const typed = await $.classic.UserPromptSubmit({ prompt: 'Zeg eens' } as never)
  expect(typed.additionalContext).toBeUndefined()
  expect(w.fetched).toEqual([])
})

test('the hub is reached over its Unix socket, under the name hub', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  expect(w.fetched).toContain('POST http://hub/link/chat1/events')
  expect([...new Set(w.sockets)]).toEqual(['/tmp/ci-test.sock'])
})

test('where the link is an address on this machine, as on Windows, the hub is reached at it and over no socket', async ($, on) => {
  const w = world(on, { socket: 'http://127.0.0.1:4399' })
  await $.session.start(start)
  expect(w.fetched).toContain('POST http://127.0.0.1:4399/link/chat1/events')
  expect(w.fetched.filter((call) => !call.includes(' http://127.0.0.1:4399/link/chat1/'))).toEqual([])
  expect([...new Set(w.sockets)]).toEqual([undefined])
})

/** What the plugin answered the hub's request `ask`. */
const answered = (posted: Posted[], ask: string) => posted.find((event) => event.type === 'answered' && event.ask === ask)

test('the conversation goes back to where a turn ended: in place for a side chat’s fork, in a new session where a detour moves out', async ($, on) => {
  const w = world(on, {
    rows: ['a', 'b', 'c'],
    inbox: [
      { type: 'branch', ask: 'fork', row: 'b', here: true },
      { type: 'branch', ask: 'there', row: 'c', here: true },
      { type: 'branch', ask: 'out', row: 'a', note: 'db.sql changed' },
      { type: 'branch', ask: 'gone', row: 'x' },
    ],
  })
  await $.session.start(start)
  await w.clock.advance(1)
  // Its length is told again after each: a fork's was the main chat's.
  const told = w.posted.map((event) => event['type'])
  expect(told.lastIndexOf('usage')).toBeGreaterThan(told.lastIndexOf('answered'))
  // Already there: nothing is loaded.
  expect(answered(w.posted, 'there')).toEqual({ type: 'answered', ask: 'there', sessionId: 'session-1' })
  // What the engine refuses, the hub hears with why.
  expect(answered(w.posted, 'fork')).toEqual({ type: 'answered', ask: 'fork', error: 'a dialog is open' })
  expect(answered(w.posted, 'out')).toEqual({ type: 'answered', ask: 'out', error: 'a dialog is open' })
  expect(answered(w.posted, 'gone')?.error).toContain('does not have that turn')
  expect(w.loads).toHaveLength(2)
  expect(w.loads).toContainEqual({ id: 'session-1', rows: ['a', 'b'] })
  expect(w.loads).toContainEqual({ rows: ['a', 'note: db.sql changed'] })
})

test('a turn whose row was never told is found by its answer and the message after it, never by a guess', async ($, on) => {
  const out = (ask: string, place: Record<string, unknown>) => ({ type: 'branch', ask, place })
  const w = world(on, {
    rows: [
      '> first question', // 0
      'It is OK.', // 1
      '> go on', // 2
      'Reading the file now.', // 3
      'It is OK.', // 4
      '> \n\n<pasted_content id="a1">\nTwo lines\nof it\n</pasted_content id="a1">\n', // 5
      'Half of an', // 6
      '> [Request interrupted by user]', // 7
      '> go on', // 8
      'It is OK.', // 9
      '> <command-message>review</command-message>\n<command-name>/review</command-name>', // 10
      'Reviewed it.', // 11
    ],
    inbox: [
      out('first', { answer: 'It is OK.', said: 'go on', later: 0 }),
      out('pasted', { answer: 'It is OK.', said: 'Two lines of it', later: 0 }),
      out('stopped', { answer: '', said: 'go on', later: 0 }),
      out('stopped halfway', { answer: 'Half of an', said: 'go on', later: 0 }),
      { type: 'branch', ask: 'stopped, by its row', row: 'row6' },
      out('command', { answer: 'It is OK.', said: '/review the diff', later: 0 }),
      out('alone', { answer: 'It is OK.', later: 1 }),
      out('other', { answer: 'It is OK.', said: 'something else', later: 0 }),
      out('too many', { answer: 'It is OK.', said: 'go on', later: 1 }),
    ],
  })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.loads.map((load) => load.rows.length - 1).sort((a, b) => a - b)).toEqual([1, 4, 4, 7, 7, 7, 9])
  for (const ask of ['other', 'too many']) expect(answered(w.posted, ask)?.error).toContain('does not have that turn')
})

test('a side chat’s conclusion is asked of the conversation itself, else of a model that reads the exchange', async ($, on) => {
  const w = world(on, { forked: ' We take Postgres. ', reply: 'not asked', inbox: [{ type: 'conclude', ask: 'q', prompt: 'Conclude.', exchange: 'said' }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(answered(w.posted, 'q')).toEqual({ type: 'answered', ask: 'q', text: 'We take Postgres.' })
  expect(w.completions).toEqual([])
})

test('a side chat resumed, with no request made yet, is concluded from its exchange', async ($, on) => {
  const w = world(on, { reply: 'We take Postgres.', inbox: [{ type: 'conclude', ask: 'q', prompt: 'Conclude.', exchange: '<person>\nPostgres?\n</person>' }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(answered(w.posted, 'q')).toEqual({ type: 'answered', ask: 'q', text: 'We take Postgres.' })
  expect(w.completions[0]?.prompt).toBe('<person>\nPostgres?\n</person>\n\nConclude.')
})

test('a turn’s end says the row it ended at, and a summary that what came before is gone', async ($, on) => {
  const w = world(on, { rows: ['a', 'b'] })
  await $.session.start(start)
  await $.turn.complete({ turnId: 't1', answer: 'Hello', durationMs: 5, isAborted: false, reason: 'answer' } as never)
  await $.turn.complete({ turnId: 't2', agentId: 'a1', answer: 'Hello', durationMs: 5, isAborted: false, reason: 'answer' } as never)
  const ends = w.posted.filter((event) => event.type === 'turn.end')
  expect(ends.map((event) => event.row)).toEqual(['b', undefined])
  const messages = [{ role: 'user', text: 'Hi', toolUses: [] }]
  await $.session.compact({ trigger: 'precompute', messages } as never)
  await $.session.compact({ trigger: 'auto', agentId: 'a1', messages } as never)
  await $.session.compact({ trigger: 'manual', instructions: 'refuse', messages } as never)
  expect(w.types()).not.toContain('compacted')
  await $.session.compact({ trigger: 'auto', messages } as never)
  expect(w.types()).toContain('compacted')
})

test('a claude that goes on in another session says hello again from there', async ($, on) => {
  const w = world(on)
  await $.session.start(start)
  await $.session.end({ reason: 'resume', sessionId: 'session-0', resume: { id: 'session-0' } } as never)
  await w.clock.advance(400)
  expect(w.posted.filter((event) => event.type === 'hello')).toHaveLength(2)
})

test('a side chat’s Claude hears what it is, in place of how the work goes in', async ($, on) => {
  world(on, { side: true, project: '/dev/shop', github: 'me/shop' })
  await $.session.start(start)
  const { additionalContext: told } = (await $.classic.SessionStart({ source: 'fork' } as never)) as { additionalContext?: string[] }
  expect(told).toHaveLength(3)
  expect(told?.[2]).toContain('This is a side chat.')
  expect(told?.join(' ')).not.toContain('git worktree')
})

test('the title of a side chat that moved out comes back for that chat', async ($, on) => {
  const w = world(on, { reply: 'Which database', inbox: [{ type: 'title', text: 'and Postgres?', provisional: 'And Postgres?', for: 'side1' }] })
  await $.session.start(start)
  await w.clock.advance(1)
  expect(w.posted.find((event) => event.type === 'title')).toEqual({ type: 'title', provisional: 'And Postgres?', title: 'Which database', for: 'side1' })
})
