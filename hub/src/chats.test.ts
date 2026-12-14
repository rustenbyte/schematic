import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { HubEvent } from './chats.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
beforeEach(async () => {
  r = await rig()
})
afterEach(async () => {
  await r.done()
})

const project = () => join(r.dir, 'projects', 'alpha')
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test('a new chat starts its own claude with a new session id, and its launcher holds the secret', async () => {
  const chat = await r.chats.create({ projectPath: project(), title: 'Fix the toolbar', model: 'sonnet', permissionMode: 'acceptEdits' })
  const other = await r.chats.create({ projectPath: project() })
  assert.notEqual(chat.sessionId, other.sessionId)
  assert.equal(r.terminal.running.size, 2)
  const started = r.terminal.started[0]!
  assert.equal(started.name, `ci-${chat.id}`)
  assert.equal(started.cwd, project())
  const script = await readFile(started.script, 'utf8')
  assert.match(script, /'--session-id' '[0-9a-f-]{36}'/)
  assert.match(script, /'--model' 'sonnet' '--permission-mode' 'acceptEdits'/)
  assert.match(script, /export CI_SECRET='/)
  assert.match(script, /^rm -f -- "\$0"$/m)
  assert.equal(chat.status, 'starting')
  assert.ok(!('secret' in chat))
})

test('with schematic set up, its read-only tools are allowed at launch, and only then', async () => {
  const plain = await r.chats.create({ projectPath: project() })
  assert.doesNotMatch(await readFile(r.terminal.started[0]!.script, 'utf8'), /allowedTools/)
  await r.done()
  r = await rig({ schematicBin: '/opt/schematic' })
  await r.chats.create({ projectPath: project() })
  const script = await readFile(r.terminal.started[0]!.script, 'utf8')
  assert.match(script, /'--allowedTools' 'mcp__hub-link__schematic_routes,mcp__hub-link__schematic_trace,[a-z_,-]+'/)
  assert.match(script, /export CI_SCHEMATIC='\/opt\/schematic'/)
  assert.ok(plain.id)
})

test('a message waits until the plugin says the session is idle, then is typed in', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.send(chat.id, 'hello there')
  assert.equal(r.terminal.typed.length, 0)
  assert.deepEqual(r.chats.get(chat.id).queue, ['hello there'])
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await settle()
  assert.deepEqual(r.terminal.typed, [{ name: `ci-${chat.id}`, text: 'hello there' }])
  // the next one waits for the session to take this one and be idle again
  await r.chats.send(chat.id, 'second')
  await settle()
  assert.equal(r.terminal.typed.length, 1)
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'hello there', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await settle()
  assert.deepEqual(r.terminal.typed.map((typed) => typed.text), ['hello there', 'second'])
})

test('/model is refused: it would change the default for every session', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await assert.rejects(r.chats.send(chat.id, '/model haiku'), /default/)
})

test('what a stopped chat posts on its way out does not bring it back', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await r.chats.stop(chat.id)
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  await r.chats.send(chat.id, 'again')
  assert.equal(r.terminal.started.length, 2) // started again, not typed into the dead terminal
  assert.equal(r.terminal.typed.length, 0)
})

test('a stopped chat resumes its session when a message comes', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.stop(chat.id)
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  await r.chats.send(chat.id, 'are you there')
  const script = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.match(script, new RegExp(`'--resume' '${chat.sessionId}'`))
})

test('a /clear moves the chat to the new session, so a resume continues there', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [
    { type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } },
    { type: 'session.end', reason: 'clear', sessionId: chat.sessionId },
    { type: 'session', sessionId: 'new-session' },
  ])
  assert.equal(r.chats.get(chat.id).sessionId, 'new-session')
  assert.ok(r.chats.events(chat.id).some((event) => event.type === 'cleared'))
})

test('the plugin events are kept, and deltas only passed on', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const heard: HubEvent[] = []
  r.chats.on('hub', (event) => heard.push(event))
  r.chats.receive(chat.id, [
    { type: 'turn.start', turnId: 't1' },
    { type: 'delta', turnId: 't1', step: 0, index: 0, text: 'Hel' },
    { type: 'text', turnId: 't1', step: 0, index: 0, text: 'Hello' },
    { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'Hello', durationMs: 900, usage: { model: 'claude-haiku-5-5', input_tokens: 3, output_tokens: 2 } },
  ])
  const kept = r.chats.events(chat.id).map((event) => event.type)
  assert.deepEqual(kept.slice(-3), ['turn.start', 'text', 'turn.end'])
  assert.ok(heard.some((event) => event.kind === 'delta' && event.text === 'Hel'))
  assert.equal(r.chats.get(chat.id).lastText, 'Hello')
  assert.equal(r.store.usageByDay(0)[0]?.outputTokens, 2)
})

test('a permission request waits for the phone; answering it resolves the plugin', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const pending = r.chats.ask(chat.id, { tool: 'Bash', input: { command: 'touch x' }, canAlways: true }, new AbortController().signal)
  const asked = r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!
  assert.deepEqual(r.chats.get(chat.id).asks, [asked.data.askId])
  r.chats.answer(chat.id, String(asked.data.askId), { allow: true })
  assert.deepEqual(await pending, { allow: true, always: false })
  assert.throws(() => r.chats.answer(chat.id, String(asked.data.askId), { allow: false }), /already answered/)
})

test('a permission request the terminal answered first is closed', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const gone = new AbortController()
  const pending = r.chats.ask(chat.id, { tool: 'Bash', input: {}, canAlways: false }, gone.signal)
  gone.abort()
  assert.deepEqual(await pending, {})
  assert.ok(r.chats.events(chat.id).some((event) => event.type === 'permission.closed'))
  assert.deepEqual(r.chats.get(chat.id).asks, [])
})

test('a chat whose terminal ended is stopped; one idle too long is stopped', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.terminal.running.clear()
  await r.chats.reconcile()
  assert.equal(r.chats.get(chat.id).status, 'stopped')

  const idle = await r.chats.create({ projectPath: project() })
  r.chats.receive(idle.id, [{ type: 'hello', sessionId: idle.sessionId, state: { status: 'idle' } }])
  await r.chats.stopIdle(Date.now() + 61 * 60_000)
  assert.equal(r.chats.get(idle.id).status, 'stopped')
})

test('the console presses only known keys', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.keys(chat.id, ['Down', 'Enter'])
  assert.deepEqual(r.terminal.pressed[0]!.keys, ['Down', 'Enter'])
  await assert.rejects(r.chats.keys(chat.id, ['rm -rf /']), /not allowed/)
})

test('a plugin that polls after a hub restart is asked to sync', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const messages = await r.chats.poll(chat.id, new AbortController().signal)
  assert.deepEqual(messages, [{ type: 'sync' }])
})

test('the permission mode claude reports is the chat’s, and the next start is in it', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' }, mode: 'default' }])
  assert.equal(r.chats.get(chat.id).permissionMode, 'default')
  r.chats.receive(chat.id, [{ type: 'mode', mode: 'plan' }])
  assert.equal(r.chats.get(chat.id).permissionMode, 'plan')
  await r.chats.stop(chat.id)
  await r.chats.start(chat.id)
  assert.match(await readFile(r.terminal.started[1]!.script, 'utf8'), /'--permission-mode' 'plan'/)
})

test('Shift+Tab is pressed for a connected chat, and never into an open question', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await assert.rejects(r.chats.cycleMode(chat.id), /starting/)
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'busy' } }])
  await r.chats.cycleMode(chat.id)
  assert.deepEqual(r.terminal.pressed, [{ name: `ci-${chat.id}`, keys: ['BTab'] }])
  r.chats.receive(chat.id, [{ type: 'state', status: 'waiting', waitingFor: 'permission prompt' }])
  await assert.rejects(r.chats.cycleMode(chat.id), /question/)
  await r.chats.stop(chat.id)
  await assert.rejects(r.chats.cycleMode(chat.id), /stopped/)
  assert.equal(r.terminal.pressed.length, 1)
})
