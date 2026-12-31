import assert from 'node:assert/strict'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { atWork, Chats, waitsForPerson } from './chats.ts'
import { phaseOf, type Standing } from './phase.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
beforeEach(async () => {
  r = await rig()
})
afterEach(async () => {
  await r.done()
})

const answered: Standing = { status: 'idle', asks: 0, sending: false, waits: false, presented: false, accepted: false, turn: { seq: 1, at: 1, ended: 'answer', waits: [] } }
const phase = (patch: Partial<Standing>) => phaseOf({ ...answered, ...patch })
const ended = (reason: string | null) => ({ seq: 1, at: 1, ended: reason, waits: [] })

test('a stopped claude changes nothing about where the work stands', () => {
  for (const status of ['idle', 'stopped'] as const) {
    assert.equal(phase({ status }), 'answered')
    assert.equal(phase({ status, accepted: true }), 'done')
    assert.equal(phase({ status, presented: true }), 'presented')
    assert.equal(phase({ status, turn: undefined }), 'new')
    assert.equal(phase({ status, turn: ended('aborted') }), 'interrupted')
    assert.equal(phase({ status, turn: ended('error') }), 'failed')
  }
  // Ended in the middle of a turn; at rest, the turn's end is on its way.
  assert.equal(phase({ status: 'stopped', turn: ended(null) }), 'interrupted')
  assert.equal(phase({ status: 'idle', turn: ended(null) }), 'answered')
})

test('what claude does now goes before what became of it, and a request before all', () => {
  assert.equal(phase({ status: 'busy', presented: true }), 'working')
  assert.equal(phase({ status: 'busy', accepted: true }), 'working')
  assert.equal(phase({ status: 'busy', asks: 1 }), 'asking')
  assert.equal(phase({ status: 'waiting' }), 'asking')
  assert.equal(phase({ sending: true }), 'working')
  assert.equal(phase({ waits: true }), 'background')
  assert.equal(phase({ waits: true, accepted: true }), 'done')
})

test('a step its chain paused says so at rest: by itself whatever its last turn came to, by the person where nothing goes on', () => {
  const held = { reason: 'step 2 ended its turn without presenting its work' }
  for (const status of ['idle', 'stopped'] as const) {
    assert.equal(phase({ status, paused: held }), 'paused')
    assert.equal(phase({ status, paused: { reason: null } }), 'paused')
  }
  assert.equal(phase({ paused: held, turn: ended('error') }), 'paused')
  assert.equal(phase({ paused: held, waits: true }), 'paused')
  assert.equal(phase({ paused: { reason: null }, turn: ended('error') }), 'failed')
  assert.equal(phase({ paused: { reason: null }, waits: true }), 'background')
  assert.equal(phase({ paused: held, status: 'busy' }), 'working')
  assert.equal(phase({ paused: held, asks: 1 }), 'asking')
  assert.equal(phase({ paused: held, presented: true }), 'presented')
  assert.equal(phase({ paused: held, accepted: true }), 'done')
})

test('a claude slow to start may wait for the person, or have failed', () => {
  assert.equal(phase({ status: 'starting' }), 'starting')
  assert.equal(phase({ status: 'starting', hint: 'Welcome back' }), 'starting')
  assert.equal(phase({ status: 'starting', hint: '❯ No, exit\nYes, I trust this folder' }), 'asking')
  assert.equal(phase({ status: 'starting', hint: 'Yes, I trust this folder\nclaude exited with code 1' }), 'failed')
})

test('a chat goes from new to done, and a message after that opens it again', async () => {
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha') })
  const now = () => r.chats.get(chat.id).phase
  assert.equal(now(), 'starting')
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  assert.equal(now(), 'new')
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'Fix it', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }, { type: 'turn.start', turnId: 't1' }])
  assert.equal(now(), 'working')
  assert.equal(atWork(r.chats.get(chat.id)), true)
  // A subagent that ends is not the turn's end.
  r.chats.receive(chat.id, [{ type: 'turn.end', turnId: 's1', agentId: 'a1', reason: 'aborted' }, { type: 'state', status: 'idle' }, { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'Fixed.' }])
  assert.equal(now(), 'answered')
  assert.equal(waitsForPerson(r.chats.get(chat.id)), false)

  r.store.addEvent(chat.id, 'work.accepted', { workId: 'w1' })
  assert.equal(now(), 'done')
  // A background task's end is not the person's word.
  r.chats.receive(chat.id, [{ type: 'prompt', text: 'It ended', origin: { kind: 'task-notification' } }])
  assert.equal(now(), 'done')
  await r.chats.stop(chat.id)
  assert.equal(now(), 'done')
  r.store.addEvent(chat.id, 'prompt', { text: 'One more thing', origin: null })
  assert.equal(now(), 'answered')
})

test('background work is known again after a hub restart, unless claude was started again since', async () => {
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha') })
  r.chats.receive(chat.id, [
    { type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } },
    { type: 'turn.start', turnId: 't1' },
    { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'The gate runs.', waits: ['shell: Run the gate'] },
  ])
  assert.deepEqual([r.chats.get(chat.id).phase, r.chats.get(chat.id).background], ['background', ['shell: Run the gate']])
  const restarted = async () => {
    const again = new Chats(r.store, r.terminal, r.config)
    await again.reconcile()
    again.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
    const view = again.get(chat.id)
    await again.close()
    return view.phase
  }
  assert.equal(await restarted(), 'background')
  await r.chats.stop(chat.id)
  assert.equal(r.chats.get(chat.id).phase, 'answered')
  await r.chats.start(chat.id)
  assert.equal(await restarted(), 'answered')
})
