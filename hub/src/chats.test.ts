import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { type HubEvent, sendable, shortTitle, trustQuestion, unpasted } from './chats.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
beforeEach(async () => {
  r = await rig()
})
afterEach(async () => {
  await r.done()
})

const project = () => join(r.dir, 'projects', 'alpha')
// Windows writes a file and starts git more slowly, the more so while the other tests run: there a restart gets longer.
const settle = () => new Promise((resolve) => setTimeout(resolve, process.platform === 'win32' ? 250 : 10))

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
  await assert.rejects(r.chats.create({ projectPath: project(), effort: 'huge' }), /effort/)
  assert.match(script, /export CI_SECRET='/)
  assert.match(script, /^rm -f -- "\$0"$/m)
  assert.equal(chat.status, 'starting')
  assert.ok(!('secret' in chat))
})

test("the workbench's tools are allowed at launch, and schematic's with schematic set up", async () => {
  const plain = await r.chats.create({ projectPath: project() })
  assert.match(await readFile(r.terminal.started[0]!.script, 'utf8'), /'--allowedTools' 'mcp__hub-link__files_show,mcp__hub-link__files_view,mcp__hub-link__app_show,mcp__hub-link__app_view,Read\(\/\/[^']+\/shots\/[\w-]+\/\*\*\)'/)
  await r.done()
  r = await rig({ schematicBin: '/opt/schematic' })
  await r.chats.create({ projectPath: project() })
  const script = await readFile(r.terminal.started[0]!.script, 'utf8')
  assert.match(script, /'--allowedTools' 'mcp__hub-link__schematic_routes,mcp__hub-link__schematic_trace,[a-z_,-]+,mcp__hub-link__map_show,mcp__hub-link__map_view,mcp__hub-link__files_show,mcp__hub-link__files_view,mcp__hub-link__app_show,mcp__hub-link__app_view,Read\(\/\/[^']+\/shots\/[\w-]+\/\*\*\)'/)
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

test('Send now hands the queue to Claude Code’s own send now, as one message, up to a slash command', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'busy' } }])
  // Nothing queued: nothing to send.
  await r.chats.sendNow(chat.id)
  assert.equal(r.terminal.pressed.length, 0)
  await r.chats.send(chat.id, 'look at the toolbar instead')
  await r.chats.send(chat.id, 'the one on the map', true)
  await r.chats.send(chat.id, '/compact')
  await r.chats.send(chat.id, 'and then the footer')
  await r.chats.sendNow(chat.id)
  // Typed while claude works, Claude Code queues it; Ctrl+X Ctrl+S stops the turn and sends it. Never Escape, which
  // would leave the stopped turn's prompt in the box.
  const joined = 'look at the toolbar instead\n\nthe one on the map'
  assert.deepEqual(r.terminal.typed, [{ name: `ci-${chat.id}`, text: joined }])
  assert.deepEqual(r.terminal.pressed, [{ name: `ci-${chat.id}`, keys: ['C-x', 'C-s'] }])
  assert.deepEqual(r.chats.get(chat.id).queue, ['/compact', 'and then the footer'])
  // One of them was said: the message is known as spoken.
  assert.equal(r.chats.wasSpoken(chat.id, joined), true)
  // A slash command first: it keeps its turn, so there is nothing to send now.
  await r.chats.sendNow(chat.id)
  assert.equal(r.terminal.pressed.length, 1)
  assert.equal(r.terminal.typed.length, 1)
  // The rest goes in turn, one message a turn as before.
  r.chats.receive(chat.id, [{ type: 'prompt', text: joined, origin: { kind: 'composer' } }, { type: 'turn.end', turnId: 't1', reason: 'aborted' }])
  r.chats.receive(chat.id, [{ type: 'turn.start', turnId: 't2' }, { type: 'turn.end', turnId: 't2', answer: 'Done.' }, { type: 'state', status: 'idle' }])
  await settle()
  r.chats.receive(chat.id, [{ type: 'prompt', text: '/compact', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await settle()
  assert.deepEqual(r.terminal.typed.map((typed) => typed.text), [joined, '/compact', 'and then the footer'])
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'and then the footer', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
})

test('Send now waits for an open question to be answered, and on an idle chat the queue goes as it is', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'waiting', waitingFor: 'permission' } }])
  await r.chats.send(chat.id, 'never mind')
  await assert.rejects(r.chats.sendNow(chat.id), /answer the open question first/)
  assert.equal(r.terminal.pressed.length, 0)
  assert.equal(r.terminal.typed.length, 0)
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await settle()
  await r.chats.sendNow(chat.id)
  assert.deepEqual(r.terminal.typed.map((typed) => typed.text), ['never mind'])
  assert.equal(r.terminal.pressed.length, 0)
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'never mind', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
})

test('a spoken message is known as spoken while its turn runs, through the queue; a typed one is not', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.send(chat.id, 'getypt eerst')
  await r.chats.send(chat.id, 'weg ermee', true)
  await r.chats.send(chat.id, 'Leg   uit hoe de hub werkt', true)
  // A spoken message taken back takes its flag with it.
  r.chats.unqueue(chat.id, 1)
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await settle()
  assert.equal(r.chats.wasSpoken(chat.id, 'getypt eerst'), false)
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'getypt eerst', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't1', answer: 'Klaar.' }, { type: 'state', status: 'idle' }])
  await settle()
  assert.deepEqual(r.terminal.typed.map((typed) => typed.text), ['getypt eerst', 'Leg   uit hoe de hub werkt'])
  // Claude Code may hand the prompt back with its spaces evened out.
  assert.equal(r.chats.wasSpoken(chat.id, 'Leg uit hoe de hub werkt'), true)
  assert.equal(r.chats.wasSpoken(chat.id, 'iets anders'), false)
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'Leg uit hoe de hub werkt', origin: { kind: 'composer' } }])
  const prompts = r.chats.events(chat.id).filter((event) => event.type === 'prompt')
  assert.deepEqual(prompts.map((event) => event.data.spoken ?? false), [false, true])
  // A subagent's turn ending leaves it; the chat's own ends it.
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't2', agentId: 'a1' }])
  assert.equal(r.chats.wasSpoken(chat.id, 'Leg uit hoe de hub werkt'), true)
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't2', answer: 'Zo.' }])
  assert.equal(r.chats.wasSpoken(chat.id, 'Leg uit hoe de hub werkt'), false)
})

test('/model and /effort are the chat’s own: claude restarts with them, resuming its conversation', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [
    { type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' }, model: 'claude-opus-5-5' },
    { type: 'turn.start', turnId: 't1' },
    { type: 'model', model: 'claude-opus-5-5', effort: 'xhigh' },
  ])
  assert.deepEqual(r.chats.get(chat.id).reported, { model: 'claude-opus-5-5', effort: 'xhigh' })
  const replaced = r.store.chat(chat.id)!.secret
  await r.chats.send(chat.id, '/model haiku')
  assert.equal(r.terminal.typed.length, 0) // never typed: claude's own /model would make it every session's default
  assert.equal(r.chats.get(chat.id).model, 'haiku')
  assert.deepEqual(r.chats.get(chat.id).reported, { model: undefined, effort: undefined }) // until the new claude says
  // the replaced claude lives on a moment and says hello again: it must not pass for the new one
  assert.equal(r.chats.linked(chat.id, replaced), undefined)
  const script = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.ok(script.includes(`export CI_SECRET='${r.store.chat(chat.id)!.secret}'`))
  assert.match(script, new RegExp(`'--resume' '${chat.sessionId}' '--model' 'haiku'`))
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await r.chats.send(chat.id, '/effort low')
  assert.match(await readFile(r.terminal.started[2]!.script, 'utf8'), /'--model' 'haiku' '--effort' 'low'/)
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await r.chats.send(chat.id, '/model default')
  assert.equal(r.chats.get(chat.id).model, null)
  assert.doesNotMatch(await readFile(r.terminal.started[3]!.script, 'utf8'), /--model/)
})

test('/model before the first message starts a new session, as there is none to resume', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await r.chats.send(chat.id, '/model sonnet')
  // Not the first one's id: the claude that ran kept a transcript of its start, and `--session-id` refuses an id in use.
  const sessionId = r.store.chat(chat.id)!.sessionId
  assert.notEqual(sessionId, chat.sessionId)
  const script = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.match(script, new RegExp(`'--session-id' '${sessionId}' '--model' 'sonnet'`))
  assert.doesNotMatch(script, /--resume/)
})

test('/model while claude works waits its turn in the queue; on a stopped chat it waits for the next start', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'busy' } }])
  await r.chats.send(chat.id, '/effort max')
  assert.deepEqual(r.chats.get(chat.id).queue, ['/effort max'])
  assert.equal(r.terminal.started.length, 1)
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await settle()
  assert.equal(r.chats.get(chat.id).effort, 'max')
  assert.equal(r.terminal.started.length, 2)
  assert.equal(r.terminal.typed.length, 0)

  await r.chats.stop(chat.id)
  await r.chats.send(chat.id, '/model opus')
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  assert.equal(r.terminal.started.length, 2)
  assert.match(String(r.chats.events(chat.id).at(-1)?.data.text), /applies when the chat starts/)
})

test('/model alone says what the chat runs on; a wrong value is refused', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' }, model: 'claude-opus-5-5' }])
  await r.chats.send(chat.id, '/model')
  assert.match(String(r.chats.events(chat.id).at(-1)?.data.text), /^Model: your default \(claude-opus-5-5\)/)
  await assert.rejects(r.chats.send(chat.id, '/effort extreme'), /low, medium, high, xhigh, max/)
  await assert.rejects(r.chats.send(chat.id, '/model opus; rm -rf ~'), /one name/)
  assert.equal(r.terminal.started.length, 1)
})

test('a new chat is named after its first message, unless it was named already', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  assert.equal(chat.title, 'New workflow')
  await r.chats.send(chat.id, '/clear')
  assert.equal(r.chats.get(chat.id).title, 'New workflow')
  await r.chats.send(chat.id, '\n## when starting a new chat, I don’t want the dialog and make a title and set model etc.\nMore.')
  assert.equal(r.chats.get(chat.id).title, 'When starting a new chat, I don’t want the dialog and make…')
  await r.chats.send(chat.id, 'something else')
  assert.equal(r.chats.get(chat.id).title, 'When starting a new chat, I don’t want the dialog and make…')

  // The plugin says it in a few words, which take the first line's place.
  const asked = (await r.chats.poll(chat.id, new AbortController().signal)).filter((message) => message.type === 'title')
  assert.deepEqual(asked, [
    { type: 'title', text: '## when starting a new chat, I don’t want the dialog and make a title and set model etc.\nMore.', provisional: 'When starting a new chat, I don’t want the dialog and make…' },
  ])
  r.chats.receive(chat.id, [{ type: 'title', provisional: asked[0]!.provisional, title: '"New chat without a dialog."' }])
  assert.equal(r.chats.get(chat.id).title, 'New chat without a dialog')

  const named = await r.chats.create({ projectPath: project(), title: 'Toolbar' })
  await r.chats.send(named.id, 'fix it')
  assert.equal(r.chats.get(named.id).title, 'Toolbar')

  const typed = await r.chats.create({ projectPath: project() })
  r.chats.receive(typed.id, [{ type: 'hello', sessionId: typed.sessionId, state: { status: 'idle' } }, { type: 'prompt', text: 'typed at the terminal' }])
  assert.equal(r.chats.get(typed.id).title, 'Typed at the terminal')

  // Words that come after the person renamed it, or none at all, leave the title as it is.
  const renamed = await r.chats.create({ projectPath: project() })
  await r.chats.send(renamed.id, 'make the sidebar narrower')
  r.chats.rename(renamed.id, 'Sidebar')
  r.chats.receive(renamed.id, [{ type: 'title', provisional: 'Make the sidebar narrower', title: 'Narrower sidebar' }])
  assert.equal(r.chats.get(renamed.id).title, 'Sidebar')
  r.chats.receive(typed.id, [{ type: 'title', provisional: 'Typed at the terminal', title: null }])
  assert.equal(r.chats.get(typed.id).title, 'Typed at the terminal')

  // One left untitled under the name it had before is named all the same.
  const older = await r.chats.create({ projectPath: project(), title: 'New chat' })
  await r.chats.send(older.id, 'rename the views')
  assert.equal(r.chats.get(older.id).title, 'Rename the views')
})

test('Claude Code’s word that a background task ended is kept, but names no chat and is never its last text', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const notification = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>'
  r.chats.receive(chat.id, [
    { type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } },
    { type: 'prompt', text: notification, origin: { kind: 'task-notification' } },
  ])
  assert.equal(r.chats.get(chat.id).title, 'New workflow')
  assert.equal(r.store.chat(chat.id)?.lastText, '')

  r.chats.receive(chat.id, [{ type: 'prompt', text: 'install the dependencies', origin: { kind: 'composer' } }])
  r.chats.receive(chat.id, [{ type: 'prompt', text: notification, origin: { kind: 'task-notification' } }])
  assert.equal(r.chats.get(chat.id).title, 'Install the dependencies')
  assert.equal(r.store.chat(chat.id)?.lastText, 'install the dependencies')
  const prompts = r.chats.events(chat.id).filter((event) => event.type === 'prompt')
  assert.deepEqual(prompts.map((event) => (event.data.origin as { kind: string }).kind), ['task-notification', 'composer', 'task-notification'])
})

test('a longer message, which Claude Code hands back marked as a paste, is kept in the person’s own words', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.send(chat.id, 'Fix the total\n\nIt is off by one.', true)
  const pasted = '\n\n<pasted_content id="a952">\nFix the total\n\nIt is off by one.\n</pasted_content id="a952">\n'
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await settle()
  assert.equal(r.chats.wasSpoken(chat.id, pasted), true)
  r.chats.receive(chat.id, [{ type: 'prompt', text: pasted, origin: { kind: 'composer' } }])
  const prompt = r.chats.events(chat.id).find((event) => event.type === 'prompt')
  assert.deepEqual([prompt?.data.text, prompt?.data.spoken], ['Fix the total\n\nIt is off by one.', true])
  assert.equal(unpasted('see <pasted_content id="1"> there'), 'see <pasted_content id="1"> there')
  assert.equal(unpasted('Look:\n\n<pasted_content id="b">\nit\n</pasted_content id="b">\nWhy?'), 'Look:\n\nit\n\nWhy?')
})

test("the plugin's few words become a title without quotes, a label or a full stop, cut near 48 characters", () => {
  assert.equal(shortTitle('Kortere workflow- en branchnamen'), 'Kortere workflow- en branchnamen')
  assert.equal(shortTitle('\n  Titel: "kortere namen voor workflows."\nDit is waarom.'), 'Kortere namen voor workflows')
  assert.equal(shortTitle('**Title:** `Right-click menu on the map`'), 'Right-click menu on the map')
  assert.equal(shortTitle('iOS zoom on text fields'), 'iOS zoom on text fields')
  assert.equal(shortTitle('A name that goes on much longer than any title in the sidebar should'), 'A name that goes on much longer than any title…')
  assert.equal(shortTitle(' "" '), null)
  assert.equal(shortTitle(null), null)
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
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }, { type: 'turn.start', turnId: 't1' }])
  await r.chats.stop(chat.id)
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  await r.chats.send(chat.id, 'are you there')
  const script = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.match(script, new RegExp(`'--resume' '${chat.sessionId}'`))
})

test('a claude that ends before its first turn (an untrusted folder, an idle stop) starts a new session next time', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  await r.chats.stop(chat.id)
  await r.chats.send(chat.id, 'try again')
  const sessionId = r.store.chat(chat.id)!.sessionId
  assert.notEqual(sessionId, chat.sessionId)
  const script = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.match(script, new RegExp(`'--session-id' '${sessionId}'`))
  assert.doesNotMatch(script, /--resume/)
  // connected, but no turn of its own yet (a subagent's does not count): there is no conversation to resume
  r.chats.receive(chat.id, [{ type: 'hello', sessionId, state: { status: 'idle' } }, { type: 'turn.start', turnId: 's1', agentId: 'a1' }])
  await r.chats.stop(chat.id)
  await r.chats.start(chat.id)
  assert.doesNotMatch(await readFile(r.terminal.started[2]!.script, 'utf8'), /--resume/)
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
  assert.deepEqual(r.chats.get(chat.id).asking, { tool: 'Bash', questions: 0 })
  r.chats.answer(chat.id, String(asked.data.askId), { allow: true })
  assert.deepEqual(await pending, { allow: true, always: false })
  assert.equal(r.chats.get(chat.id).asking, null)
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

test('a request waits until it is answered: the plugin, told to wait, asks again and gets the answer', async () => {
  await r.done()
  r = await rig({ permissionHoldSeconds: 0.02 })
  const chat = await r.chats.create({ projectPath: project() })
  const signal = new AbortController().signal
  const first = await r.chats.ask(chat.id, { tool: 'Bash', input: { command: 'touch x' }, canAlways: true }, signal)
  const askId = String(r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!.data.askId)
  assert.deepEqual(first, { wait: askId })
  assert.deepEqual(r.chats.get(chat.id).asks, [askId])
  assert.deepEqual(await r.chats.wait(chat.id, askId, signal), { wait: askId })
  const third = r.chats.wait(chat.id, askId, signal)
  r.chats.answer(chat.id, askId, { allow: true })
  assert.deepEqual(await third, { allow: true, always: false })
  assert.deepEqual(r.chats.get(chat.id).asks, [])
  assert.deepEqual(await r.chats.wait(chat.id, askId, signal), {})
  assert.ok(!r.chats.events(chat.id).some((event) => event.type === 'permission.closed'))
})

test('an answer given while the plugin was between two requests goes to the next', async () => {
  await r.done()
  r = await rig({ permissionHoldSeconds: 0.02 })
  const chat = await r.chats.create({ projectPath: project() })
  const signal = new AbortController().signal
  const first = (await r.chats.ask(chat.id, { tool: 'Bash', input: {}, canAlways: false }, signal)) as { wait: string }
  r.chats.answer(chat.id, first.wait, { allow: false, message: 'Not now.' })
  assert.deepEqual(await r.chats.wait(chat.id, first.wait, signal), { allow: false, always: false, message: 'Not now.' })
  assert.deepEqual(await r.chats.wait(chat.id, first.wait, signal), {})
})

test('the terminal answering while the plugin waits again closes the request; a plugin that never asks again too', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const asking = r.chats.ask(chat.id, { tool: 'Bash', input: {}, canAlways: false }, new AbortController().signal)
    mock.timers.tick(540_000)
    const { wait } = (await asking) as { wait: string }
    const gone = new AbortController()
    const again = r.chats.wait(chat.id, wait, gone.signal)
    gone.abort()
    assert.deepEqual(await again, {})
    assert.deepEqual(r.chats.get(chat.id).asks, [])
    const left = r.chats.ask(chat.id, { tool: 'Bash', input: {}, canAlways: false }, new AbortController().signal)
    mock.timers.tick(540_000)
    await left
    assert.equal(r.chats.get(chat.id).asks.length, 1)
    mock.timers.tick(30_000)
    assert.deepEqual(r.chats.get(chat.id).asks, [])
    assert.equal(r.chats.events(chat.id).filter((event) => event.type === 'permission.closed').length, 2)
  } finally {
    mock.timers.reset()
  }
})

test('a refusal carries the person’s note to the plugin, an allow never does', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const refused = r.chats.ask(chat.id, { tool: 'Bash', input: { command: 'rm x' }, canAlways: true }, new AbortController().signal)
  const first = String(r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!.data.askId)
  r.chats.answer(chat.id, first, { allow: false, message: '  Not that folder.  ' })
  assert.deepEqual(await refused, { allow: false, always: false, message: 'Not that folder.' })
  const allowed = r.chats.ask(chat.id, { tool: 'Bash', input: { command: 'ls' }, canAlways: true }, new AbortController().signal)
  const second = String(r.chats.events(chat.id).filter((event) => event.type === 'permission.ask')[1]!.data.askId)
  r.chats.answer(chat.id, second, { allow: true, message: 'ignored' })
  assert.deepEqual(await allowed, { allow: true, always: false })
})

test('Claude’s plan is asked with the plan whole, never with Always', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const plan = `# Plan\n\n${'A step. '.repeat(500)}`
  const pending = r.chats.ask(chat.id, { tool: 'ExitPlanMode', input: { plan }, canAlways: true }, new AbortController().signal)
  const asked = r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!
  assert.deepEqual(asked.data.input, { plan })
  assert.equal(asked.data.canAlways, false)
  r.chats.answer(chat.id, String(asked.data.askId), { allow: true, always: true })
  assert.deepEqual(await pending, { allow: true, always: false })
})

test('requests left open by an earlier hub are closed when the next one opens', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.store.addEvent(chat.id, 'permission.ask', { askId: 'left', tool: 'Bash', input: {}, canAlways: false })
  r.store.addEvent(chat.id, 'permission.ask', { askId: 'done', tool: 'Bash', input: {}, canAlways: false })
  r.store.addEvent(chat.id, 'permission.answer', { askId: 'done', allow: true, always: false })
  await r.chats.open()
  const closed = r.chats.events(chat.id).filter((event) => event.type === 'permission.closed').map((event) => event.data)
  assert.deepEqual(closed, [{ askId: 'left', reason: 'restart' }])
})

test('a request nobody can answer any more is closed as ended: Claude stopped, or its turn ended', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const ended = () => r.chats.events(chat.id).filter((event) => event.type === 'permission.closed').map((event) => event.data.reason)
  const cut = r.chats.ask(chat.id, { tool: 'Bash', input: {}, canAlways: false }, new AbortController().signal)
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't1', reason: 'interrupted' }])
  assert.deepEqual(await cut, {})
  const stopped = r.chats.ask(chat.id, { tool: 'ExitPlanMode', input: { plan: '# Plan' }, canAlways: false }, new AbortController().signal)
  await r.chats.stop(chat.id)
  assert.deepEqual(await stopped, {})
  assert.deepEqual(ended(), ['ended', 'ended'])
  assert.deepEqual(r.chats.get(chat.id).asks, [])
})

const QUESTIONS = {
  questions: [
    { question: 'Which database?', header: 'Database', options: [{ label: 'SQLite' }, { label: 'Postgres' }], multiSelect: false },
    { question: 'Which checks?', header: 'Checks', options: [{ label: 'Lint' }, { label: 'Tests' }], multiSelect: true },
  ],
}

test('Claude’s questions are answered with one answer each, never with a bare allow', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const pending = r.chats.ask(chat.id, { tool: 'AskUserQuestion', input: QUESTIONS, canAlways: true, toolUseId: 'toolu_1' }, new AbortController().signal)
  const asked = r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!
  assert.equal(asked.data.toolUseId, 'toolu_1')
  assert.equal(asked.data.canAlways, false)
  const askId = String(asked.data.askId)
  assert.deepEqual(r.chats.get(chat.id).asking, { tool: 'AskUserQuestion', questions: 2 })
  assert.throws(() => r.chats.answer(chat.id, askId, { allow: true }), /answer each of the 2 questions/)
  assert.throws(() => r.chats.answer(chat.id, askId, { allow: true, answers: ['SQLite', ' '] }), /answer each question/)
  r.chats.answer(chat.id, askId, { allow: true, always: true, answers: ['SQLite', 'Lint, Tests'] })
  assert.deepEqual(await pending, { allow: true, always: false, answers: ['SQLite', 'Lint, Tests'] })
  const answered = r.chats.events(chat.id).find((event) => event.type === 'permission.answer')!
  assert.deepEqual(answered.data, { askId, allow: true, always: false, answers: ['SQLite', 'Lint, Tests'] })
})

test('declining Claude’s questions needs no answers', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  const pending = r.chats.ask(chat.id, { tool: 'AskUserQuestion', input: QUESTIONS, canAlways: false }, new AbortController().signal)
  const asked = r.chats.events(chat.id).find((event) => event.type === 'permission.ask')!
  r.chats.answer(chat.id, String(asked.data.askId), { allow: false })
  assert.deepEqual(await pending, { allow: false, always: false })
})

test('a request whose call ran, or whose turn ended, is closed: it was answered in the terminal', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'busy' } }])
  const question = r.chats.ask(chat.id, { tool: 'AskUserQuestion', input: QUESTIONS, canAlways: false, toolUseId: 'toolu_1' }, new AbortController().signal)
  const other = r.chats.ask(chat.id, { tool: 'Bash', input: { command: 'ls' }, canAlways: true }, new AbortController().signal)
  r.chats.receive(chat.id, [{ type: 'tool.result', id: 'toolu_2', tool: 'Bash', ok: true, text: '' }])
  assert.equal(r.chats.get(chat.id).asks.length, 2)
  r.chats.receive(chat.id, [{ type: 'tool.result', id: 'toolu_1', tool: 'AskUserQuestion', ok: true, text: 'answered' }])
  assert.deepEqual(await question, {})
  assert.equal(r.chats.get(chat.id).asks.length, 1)
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't1', agentId: 'a1', reason: 'answer' }])
  assert.equal(r.chats.get(chat.id).asks.length, 1)
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 't1', reason: 'aborted' }])
  assert.deepEqual(await other, {})
  const types = r.chats.events(chat.id).map((event) => event.type)
  assert.equal(types.filter((type) => type === 'permission.closed').length, 2)
  // Closed before the result is stored: the chat shows the request settled as the call's result comes in.
  assert.ok(types.indexOf('permission.closed') < types.lastIndexOf('tool.result'))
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

test('what a turn left running is known until the next turn starts; a chain step waiting on it is not stopped as idle', async () => {
  const kept = await r.chats.create({ projectPath: project() })
  const other = await r.chats.create({ projectPath: project() })
  for (const chat of [kept, other]) {
    r.chats.receive(chat.id, [
      { type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } },
      { type: 'turn.start', turnId: 't1' },
      { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'The gate runs.', waits: ['shell: Run the gate', 7] },
    ])
  }
  assert.deepEqual(r.chats.waiting(kept.id)?.on, ['shell: Run the gate'])
  assert.equal(r.store.events(kept.id).findLast((event) => event.type === 'turn.end')?.data.waits?.toString(), 'shell: Run the gate,7')
  r.chats.keepWaiting = (id) => id === kept.id
  await r.chats.stopIdle(Date.now() + 61 * 60_000)
  assert.equal(r.chats.get(kept.id).status, 'idle')
  assert.equal(r.chats.get(other.id).status, 'stopped')
  assert.equal(r.chats.waiting(other.id), undefined)

  // A subagent's turn is not the session's.
  r.chats.receive(kept.id, [{ type: 'turn.start', turnId: 's1', agentId: 'a1' }])
  assert.notEqual(r.chats.waiting(kept.id), undefined)
  r.chats.receive(kept.id, [{ type: 'turn.start', turnId: 't2' }])
  assert.equal(r.chats.waiting(kept.id), undefined)
  await r.chats.stopIdle(Date.now() + 61 * 60_000)
  assert.equal(r.chats.get(kept.id).status, 'stopped')
})

/** Claude Code's folder trust question as its terminal shows it, the cursor on No (as it starts) or on Yes. */
const trustScreen = (cursorOnYes: boolean) =>
  [
    ' Accessing workspace:',
    ' /dev/projects/alpha/.claude/worktrees/x',
    ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
    ' This folder is part of the repository at:',
    ' │ /dev/projects/alpha',
    ' Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.',
    cursorOnYes ? '   No, exit' : ' ❯ No, exit',
    cursorOnYes ? ' ❯ Yes, I trust this folder and its repository' : '   Yes, I trust this folder and its repository',
    ' enter to confirm · esc to cancel',
  ].join('\n')

test('the trust question is read with the answer its cursor is on, and not once claude exited after it', () => {
  assert.deepEqual(trustQuestion(trustScreen(false)), { choice: 'no' })
  assert.deepEqual(trustQuestion(trustScreen(true)), { choice: 'yes' })
  assert.equal(trustQuestion(' Welcome to Claude Code\n ❯ '), null)
  assert.equal(trustQuestion(`${trustScreen(false)}\n\n claude exited with code 1\n`), null)
})

test("Claude Code's trust question is answered Yes in a chat's own worktree, once; in a project's folder it is the person's", async () => {
  const folder = await r.chats.create({ projectPath: project() })
  const own = await r.chats.create({ projectPath: project() })
  r.store.updateChat(own.id, { worktree: join(project(), '.claude', 'worktrees', own.id), branch: `chat/${own.id}` })
  r.terminal.screenText = trustScreen(false)
  // Down moves the cursor to Yes, as in Claude Code's terminal.
  const press = r.terminal.keys.bind(r.terminal)
  r.terminal.keys = async (name, keys) => {
    await press(name, keys)
    if (keys.includes('Down')) r.terminal.screenText = trustScreen(true)
  }
  await r.chats.reconcile()
  assert.deepEqual(r.terminal.pressed, [
    { name: `ci-${own.id}`, keys: ['Down'] },
    { name: `ci-${own.id}`, keys: ['Enter'] },
  ])
  const notices = r.chats.events(own.id).flatMap((event) => (event.type === 'notice' ? [event.data['text']] : []))
  assert.match(String(notices.at(-1)), /answered Yes/)

  // Still asked a moment later: the person's to answer, on the app's card, in both.
  r.terminal.screenText = trustScreen(false)
  const now = Date.now()
  mock.method(Date, 'now', () => now + 5000)
  try {
    await r.chats.reconcile()
  } finally {
    mock.restoreAll()
  }
  assert.equal(r.terminal.pressed.length, 2)
  assert.match(r.chats.get(folder.id).hint ?? '', /trust this folder/)
  assert.match(r.chats.get(own.id).hint ?? '', /trust this folder/)
})

test('a new chat left with nothing sent goes, with all that was kept of it', async () => {
  const heard: HubEvent[] = []
  r.chats.on('hub', (event) => heard.push(event))
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  const secret = r.store.chat(chat.id)!.secret
  assert.ok(r.chats.linked(chat.id, secret))
  assert.equal(await r.chats.discard(chat.id), true)
  assert.equal(r.store.chat(chat.id), undefined)
  assert.deepEqual(r.store.events(chat.id), [])
  assert.equal(r.terminal.running.size, 0)
  assert.deepEqual(heard.at(-1), { kind: 'gone', chatId: chat.id })
  assert.deepEqual(r.chats.list(), [])
  assert.throws(() => r.chats.get(chat.id), /no chat/)
  // Its claude, gone, can no longer reach the hub.
  assert.equal(r.chats.linked(chat.id, secret), undefined)
})

test('a chat used in any way stays when left: a message, one waiting, one typed at the terminal, a name, a model', async () => {
  const sent = await r.chats.create({ projectPath: project() })
  r.chats.receive(sent.id, [{ type: 'hello', sessionId: sent.sessionId, state: { status: 'idle' } }])
  await r.chats.send(sent.id, 'hello there')
  r.chats.receive(sent.id, [{ type: 'prompt', text: 'hello there', origin: { kind: 'composer' } }])
  const waiting = await r.chats.create({ projectPath: project() })
  await r.chats.send(waiting.id, '/compact')
  const typed = await r.chats.create({ projectPath: project() })
  r.chats.receive(typed.id, [
    { type: 'hello', sessionId: typed.sessionId, state: { status: 'idle' } },
    { type: 'prompt', text: '/help', origin: { kind: 'terminal' } },
  ])
  const named = await r.chats.create({ projectPath: project() })
  r.chats.rename(named.id, 'Later: the toolbar')
  const model = await r.chats.create({ projectPath: project() })
  await r.chats.send(model.id, '/model haiku')
  for (const chat of [sent, waiting, typed, named, model]) {
    assert.equal(await r.chats.discard(chat.id), false, chat.id)
    assert.ok(r.store.chat(chat.id))
  }
  // Their claude runs on.
  assert.equal(r.chats.get(sent.id).status, 'idle')
})

test('a chat the hub stopped stays stopped when its dying plugin polls once more, with no second notice', async () => {
  const chat = await r.chats.create({ projectPath: project() })
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await r.chats.stopIdle(Date.now() + 61 * 60_000)
  const last = new AbortController()
  const polled = r.chats.poll(chat.id, last.signal)
  last.abort()
  assert.deepEqual(await polled, [])
  await r.chats.reconcile()
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  const notices = r.chats.events(chat.id).flatMap((event) => (event.type === 'notice' ? [event.data['text']] : []))
  assert.deepEqual(notices.slice(1), ['Stopped after 60 minutes without use. Your next message resumes it.'])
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

test('Send now takes the queued messages before the first slash command', () => {
  assert.equal(sendable([]), 0)
  assert.equal(sendable(['a', 'b']), 2)
  assert.equal(sendable(['a', '/compact', 'b']), 1)
  assert.equal(sendable(['/effort max', 'a']), 0)
})
