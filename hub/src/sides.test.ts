import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { ChatView, HubEvent } from './chats.ts'
import { Chats, UNTITLED_SIDE } from './chats.ts'
import { askConclusion, changedFiles, exchange, placeOf, Sides, tellConclusion } from './sides.ts'
import type { ChatEvent } from './store.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
/** The plugins that answer, ended with the test. */
let ended: AbortController
beforeEach(async () => {
  r = await rig()
  ended = new AbortController()
})
afterEach(async () => {
  ended.abort()
  await r.done()
})

const project = () => join(r.dir, 'projects', 'alpha')
const settle = () => new Promise((resolve) => setTimeout(resolve, process.platform === 'win32' ? 250 : 10))
const types = (id: string) => r.chats.events(id).map((event) => event.type)
const prompts = (id: string) => r.chats.events(id).filter((event) => event.type === 'prompt').map((event) => event.data.text)
const launcher = async (id: string) => readFile(r.terminal.started.findLast((started) => started.name === `ci-${id}`)!.script, 'utf8')

/** A chat's plugin: it says hello and answers what the hub asks as `answers` says; what it was asked is returned. */
function plugin(id: string, answers: (message: Record<string, unknown>) => Record<string, unknown> | undefined = () => undefined, chats = r.chats): Record<string, unknown>[] {
  const asked: Record<string, unknown>[] = []
  const listen = async () => {
    while (!ended.signal.aborted) {
      for (const message of await chats.poll(id, ended.signal)) {
        asked.push(message)
        const answer = answers(message)
        if (answer !== undefined) chats.receive(id, [{ type: 'answered', ask: message.ask, ...answer }])
      }
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
  }
  void listen().catch(() => undefined)
  chats.receive(id, [{ type: 'hello', sessionId: chats.get(id).sessionId, state: { status: 'idle' }, goesBack: true }])
  return asked
}

/** One turn of a chat: what was said, what Claude answered, and the row its conversation ends at. Its end's `seq`. */
function turn(id: string, said: string, answered: string, more: Record<string, unknown>[] = [], row: string | null = `row-${said}`): number {
  r.chats.receive(id, [
    { type: 'prompt', text: said, origin: { kind: 'composer' } },
    { type: 'state', status: 'busy' },
    { type: 'turn.start', turnId: said },
    ...more,
    { type: 'turn.end', turnId: said, answer: answered, ...(row === null ? {} : { row }) },
    { type: 'state', status: 'idle' },
  ])
  return r.chats.events(id).findLast((event) => event.type === 'turn.end')!.seq
}

const edited = (path: string) => ({ type: 'tool.result', id: path, tool: 'Edit', ok: true, filePath: join(project(), path), kind: 'edit', patch: [] })

async function workflow(title = 'Shop'): Promise<ChatView> {
  return r.chats.create({ projectPath: project(), title, model: 'opus', effort: 'high', permissionMode: 'acceptEdits' })
}

test('a side chat forks the main chat’s session, with its settings, and goes back to the turn it branched off before anything is typed', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  turn(main.id, 'two', 'Second.')
  const heard: HubEvent[] = []
  r.chats.on('hub', (event) => heard.push(event))
  const side = await r.sides.branchOff(main.id, first)
  assert.equal(side.parent, main.id)
  assert.equal(side.title, UNTITLED_SIDE)
  assert.deepEqual([side.model, side.effort, side.permissionMode, side.workdir], ['opus', 'high', 'acceptEdits', main.workdir])
  const script = await launcher(side.id)
  assert.match(script, new RegExp(`'--resume' '${main.sessionId}' '--fork-session' '--session-id' '${side.sessionId}'`))
  assert.match(script, /export CI_SIDE='1'/)
  // It reads the pictures the main chat was sent, too.
  assert.match(script, new RegExp(`shots/${side.id}/\\*\\*\\),Read\\(/.*shots/${main.id}/\\*\\*\\)`))
  // The main chat goes on as it was; it says where the side chat branched off, and lists it.
  assert.equal(r.chats.get(main.id).sessionId, main.sessionId)
  assert.deepEqual(r.chats.events(main.id).at(-1)?.data, { side: side.id, turn: first, how: 'branched' })
  assert.deepEqual(r.chats.get(main.id).sides.map(({ id, closed, waiting }) => ({ id, closed, waiting })), [{ id: side.id, closed: false, waiting: false }])
  assert.match(String(r.chats.events(side.id)[0]?.data.text), /Branched off the main chat after “One”/)
  // The lists hold workflows only.
  assert.deepEqual(r.chats.list().map((chat) => chat.id), [main.id])

  await r.chats.send(side.id, 'what about this?')
  let loaded = false
  const asked = plugin(side.id, (message) => {
    if (message.type !== 'branch') return undefined
    assert.equal(r.terminal.typed.some((typed) => typed.name === `ci-${side.id}`), false, 'nothing is typed before it is back at the turn')
    loaded = true
    return { sessionId: side.sessionId }
  })
  await settle()
  assert.ok(loaded)
  assert.deepEqual(asked.filter((message) => message.type === 'branch').map(({ row, here }) => ({ row, here })), [{ row: 'row-one', here: true }])
  assert.deepEqual(r.terminal.typed.filter((typed) => typed.name === `ci-${side.id}`).map((typed) => typed.text), ['what about this?'])
  // Named by its first message, as any chat; its workflow hears it.
  assert.equal(r.chats.get(main.id).sides[0]?.title, 'what about this?'.replace('w', 'W'))
  assert.ok(heard.some((event) => event.kind === 'chat' && event.chat.id === main.id && event.chat.sides[0]?.title === 'What about this?'))
  // Once it had a turn it has a conversation of its own, which the next start resumes.
  turn(side.id, 'what about this?', 'That.')
  await r.chats.stop(side.id)
  await r.chats.start(side.id)
  const again = await launcher(side.id)
  assert.match(again, new RegExp(`'--resume' '${side.sessionId}'`))
  assert.doesNotMatch(again, /fork-session/)
})

test('a side chat nothing was said in forks again at each start, from the same turn', async () => {
  const main = await workflow()
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const side = await r.sides.branchOff(main.id)
  await r.chats.stop(side.id)
  turn(main.id, 'two', 'Second.')
  await r.chats.start(side.id)
  assert.match(await launcher(side.id), new RegExp(`'--resume' '${main.sessionId}' '--fork-session'`))
  const asked = plugin(side.id, (message) => (message.type === 'branch' ? { error: 'Claude does not have that turn as it was any more' } : undefined))
  await settle()
  assert.equal(asked.find((message) => message.type === 'branch')?.row, 'row-one')
  // It could not go back: it says so, and goes on.
  assert.match(String(r.chats.events(side.id).at(-1)?.data.text), /Could not go back .*any more\): it knows all the main chat does/)
  await r.chats.send(side.id, 'go on')
  await settle()
  assert.equal(r.terminal.typed.at(-1)?.text, 'go on')
})

test('from now, a side chat branches off the last turn that ended, also while Claude works', async () => {
  const main = await workflow()
  await assert.rejects(r.sides.branchOff(main.id), /nothing was said here yet/)
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  r.chats.receive(main.id, [{ type: 'prompt', text: 'two', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }, { type: 'turn.start', turnId: 't2' }])
  const side = await r.sides.branchOff(main.id)
  assert.equal(r.chats.events(main.id).at(-1)?.data.turn, first)
  await assert.rejects(r.sides.branchOff(side.id), /a side chat has no side chats of its own/)
  // Where the plugin did not say where the last turn ended, and nothing follows it yet: once Claude is done.
  r.chats.receive(main.id, [{ type: 'turn.end', turnId: 't2', answer: 'Second.' }, { type: 'state', status: 'busy' }])
  await assert.rejects(r.sides.branchOff(main.id), /wait until Claude finished this turn/)
  r.chats.receive(main.id, [{ type: 'state', status: 'idle' }])
  assert.equal((await r.sides.branchOff(main.id)).forkPoint, null)
  // Once a message does, that tells where.
  r.chats.receive(main.id, [{ type: 'prompt', text: 'three', origin: { kind: 'composer' } }, { type: 'state', status: 'busy' }])
  assert.deepEqual(JSON.parse(String((await r.sides.branchOff(main.id)).forkPoint)), { answer: 'Second.', said: 'three', later: 0 })
})

test('a turn from before side chats is told to the plugin by what stands around it: its answer, and the message that followed', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'OK', [], null)
  turn(main.id, 'go on', 'OK', [], null)
  const third = turn(main.id, 'go  on', 'OK', [], null)
  const stopped = turn(main.id, 'and this?', '', [], null)
  const last = turn(main.id, 'go on', 'Done.', [], null)
  const events = r.chats.events(main.id)
  assert.deepEqual(placeOf(events, first), { answer: 'OK', said: 'go on', later: 1 })
  assert.deepEqual(placeOf(events, third), { answer: 'OK', said: 'and this?', later: 0 })
  assert.deepEqual(placeOf(events, stopped), { answer: '', said: 'go on', later: 0 })
  assert.deepEqual(placeOf(events, last), { answer: 'Done.', later: 0 })

  // A longer message was kept with Claude Code's marks of a paste then: they are not what was said.
  const long = 'the plan, '.repeat(60).trim()
  const pasted = turn(main.id, `<pasted_content id="a1">\n${long}\n</pasted_content id="a1">`, 'Read it.', [], null)
  assert.equal(placeOf(r.chats.events(main.id), last)?.said, long.slice(0, 300))
  await r.sides.branchOff(main.id, pasted)
  assert.doesNotMatch(JSON.stringify(r.chats.get(main.id).sides?.map((one) => r.chats.events(one.id))), /pasted_content/)

  const side = await r.sides.branchOff(main.id, first)
  const asked = plugin(side.id, (message) => (message.type === 'branch' ? { sessionId: side.sessionId } : undefined))
  await settle()
  assert.deepEqual(asked.filter((message) => message.type === 'branch').map(({ place, row, here }) => ({ place, row, here })), [{ place: { answer: 'OK', said: 'go on', later: 1 }, row: undefined, here: true }])
})

test('a detour moves out of a chat that still runs with an older plugin: its claude starts again first', async () => {
  const main = await workflow()
  // It says hello, and nothing of going back.
  r.chats.receive(main.id, [{ type: 'hello', sessionId: main.sessionId, state: { status: 'idle' } }])
  const first = turn(main.id, 'one', 'First.', [], null)
  turn(main.id, 'my cat', 'Nice.', [], null)
  const before = r.terminal.started.length
  const moving = r.sides.moveOut(main.id, first)
  await settle()
  assert.equal(r.terminal.started.length, before + 1)
  const asked = plugin(main.id, (message) => (message.type === 'branch' ? { sessionId: 'session-new' } : undefined))
  const side = await moving
  assert.deepEqual(asked.find((message) => message.type === 'branch')?.place, { answer: 'First.', said: 'my cat', later: 0 })
  assert.deepEqual([prompts(main.id), prompts(side.id), r.chats.get(main.id).sessionId], [['one'], ['my cat'], 'session-new'])
})

test('nothing branches off from before a /clear or a summary', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  r.chats.receive(main.id, [{ type: 'compacted' }])
  await assert.rejects(r.sides.branchOff(main.id, first), /summarized the conversation since/)
  await assert.rejects(r.sides.moveOut(main.id, first), /summarized the conversation since/)
  // From now it can: the summary is what Claude has.
  assert.equal((await r.sides.branchOff(main.id)).forkPoint, null)
  const second = turn(main.id, 'two', 'Second.')
  r.chats.receive(main.id, [{ type: 'session.end', reason: 'clear', sessionId: 's' }, { type: 'session', sessionId: 'cleared-1' }])
  await assert.rejects(r.sides.branchOff(main.id, second), /before the \/clear/)
  await assert.rejects(r.sides.branchOff(main.id), /nothing was said here since the \/clear/)
})

test('a detour moves out: the main chat goes on in a new session before it, the side chat in the old one with what followed', async () => {
  const main = await workflow()
  const first = turn((plugin(main.id, (message) => {
    if (message.type !== 'branch') return undefined
    // The claude leaves its session for the new one, and says so before it answers or after.
    r.chats.receive(main.id, [{ type: 'session.end', reason: 'resume', sessionId: main.sessionId }])
    asked.push(message)
    return { sessionId: 'main-2' }
  }), main.id), 'one', 'First.')
  const asked: Record<string, unknown>[] = []
  const early = await r.sides.branchOff(main.id, first)
  turn(main.id, 'and Postgres?', 'Postgres it is.', [edited('db/schema.sql')])
  turn(main.id, 'prefixes?', 'No prefixes.')
  const late = await r.sides.branchOff(main.id)
  const context = { tokens: 60_000, window: 200_000, percent: 30 }
  r.chats.receive(main.id, [{ type: 'usage', usage: { context, cost: { usd: 1 } } }])
  const side = await r.sides.moveOut(main.id, first)
  // The session it took over is as full as it was.
  assert.deepEqual(side.usage, { context })

  assert.deepEqual(asked.map(({ row, here }) => ({ row, here })), [{ row: 'row-one', here: undefined }])
  // Only the files it changed are told: the main chat's Claude would not know of them.
  assert.match(String(asked[0]?.note), /1 file in this folder, which are as it left them: db\/schema\.sql\. /)
  assert.deepEqual([r.chats.get(main.id).sessionId, r.chats.get(main.id).lastText, r.chats.get(main.id).status], ['main-2', 'First.', 'idle'])
  assert.deepEqual([side.sessionId, side.launched, side.lastText, side.status], [main.sessionId, true, 'No prefixes.', 'stopped'])
  assert.equal(side.title, 'And Postgres?')
  assert.deepEqual(prompts(main.id), ['one'])
  assert.deepEqual(prompts(side.id), ['and Postgres?', 'prefixes?'])
  const seqs = r.chats.events(side.id).map((event) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  // The main chat keeps where it moved out, and the side chat branched off the turn that stays; the other went along.
  const marks = (id: string) => r.chats.events(id).filter((event) => event.type === 'side').map((event) => event.data.side)
  assert.deepEqual(marks(main.id), [early.id, side.id])
  assert.deepEqual(marks(side.id), [late.id])
  assert.deepEqual(r.chats.events(main.id).at(-1)?.data, { side: side.id, turn: first, how: 'moved', turns: 2 })
  // It goes on in the session that holds it.
  await r.chats.send(side.id, 'and indexes?')
  const script = await launcher(side.id)
  assert.match(script, new RegExp(`'--resume' '${main.sessionId}'`))
  assert.doesNotMatch(script, /fork-session/)
  // The main chat's plugin names it, a few words from its first message.
  r.chats.receive(main.id, [{ type: 'title', provisional: 'And Postgres?', title: 'Which database', for: side.id }])
  assert.equal(r.chats.get(side.id).title, 'Which database')
  assert.equal(r.chats.get(main.id).title, 'Shop')
})

test('a detour that cannot be moved out leaves the main chat as it was', async () => {
  const main = await workflow()
  plugin(main.id, (message) => (message.type === 'branch' ? { error: 'a dialog is open' } : undefined))
  const first = turn(main.id, 'one', 'First.')
  turn(main.id, 'two', 'Second.')
  await assert.rejects(r.sides.moveOut(main.id, first), /as it was: a dialog is open/)
  assert.deepEqual([r.chats.get(main.id).sessionId, prompts(main.id), r.chats.get(main.id).sides], [main.sessionId, ['one', 'two'], []])
  // What is sent goes on as before.
  await r.chats.send(main.id, 'three')
  await settle()
  assert.equal(r.terminal.typed.at(-1)?.text, 'three')
})

test('moving out is refused where it would take work along or cut into what is under way', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  await assert.rejects(r.sides.moveOut(main.id, first), /nothing was said after that turn/)
  const second = turn(main.id, 'two', 'Second.')
  r.chats.receive(main.id, [{ type: 'state', status: 'busy' }])
  await r.chats.send(main.id, 'three')
  await assert.rejects(r.sides.moveOut(main.id, first), /wait until Claude is done/)
  r.chats.unqueue(main.id, 0)
  r.chats.receive(main.id, [{ type: 'state', status: 'idle' }])
  r.chats.addEvent(main.id, 'work.ready', { workId: 'w1' })
  await assert.rejects(r.sides.moveOut(main.id, first), /work to you to accept/)
  await assert.rejects(r.sides.moveOut(main.id, second + 1000), /no turn of this chat ended there/)
})

test('a move the hub did not hear of before it restarted is finished once the main chat says which session it is in', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  turn(main.id, 'two', 'Second.')
  // What `moveOut` keeps while it asks; then the hub goes away, and another takes its place.
  r.store.set(`side.move:${main.id}`, JSON.stringify({ side: 'side1', session: main.sessionId, turn: first }))
  const again = new Chats(r.store, r.terminal, r.config)
  new Sides(r.store, again)
  await again.reconcile()
  again.receive(main.id, [{ type: 'hello', sessionId: 'main-2', state: { status: 'idle' } }])
  assert.equal(again.get(main.id).sessionId, 'main-2')
  assert.deepEqual([again.get('side1').sessionId, again.get('side1').parent], [main.sessionId, main.id])
  assert.equal(r.store.get(`side.move:${main.id}`), undefined)
  // One that never happened is forgotten: the chat is still in the session it was in.
  r.store.set(`side.move:${main.id}`, JSON.stringify({ side: 'side2', session: 'main-2', turn: first }))
  again.receive(main.id, [{ type: 'hello', sessionId: 'main-2', state: { status: 'idle' } }])
  assert.equal(r.store.get(`side.move:${main.id}`), undefined)
  assert.equal(again.get(main.id).sides.length, 1)
  await again.close()
})

test('a side chat closes with its conclusion, which the main chat gets as a message; it stays to be read and opens again', async () => {
  const main = await workflow()
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const side = await r.sides.branchOff(main.id)
  const asked = plugin(side.id, (message) => (message.type === 'branch' ? { sessionId: side.sessionId } : message.type === 'conclude' ? { text: ' We take Postgres. ' } : undefined))
  await assert.rejects(r.sides.draft(side.id), /nothing was said in this side chat yet/)
  await settle()
  turn(side.id, 'Postgres or SQLite?', 'Postgres.', [edited('db/schema.sql'), edited('db/schema.sql'), { type: 'tool.result', id: 'x', tool: 'Edit', ok: false, filePath: join(project(), 'no.ts'), kind: 'edit' }])
  assert.deepEqual(await r.sides.draft(side.id), { text: 'We take Postgres.', files: ['db/schema.sql'] })
  const conclude = asked.find((message) => message.type === 'conclude')!
  assert.match(String(conclude.prompt), /db\/schema\.sql/)
  assert.equal(conclude.exchange, '<person>\nPostgres or SQLite?\n</person>\n\n<claude>\nPostgres.\n</claude>')
  // While Claude works in the main chat it waits in the queue, as any message.
  r.chats.receive(main.id, [{ type: 'state', status: 'busy' }])
  const closed = await r.sides.close(side.id, 'We take Postgres, for its JSON.')
  assert.equal(closed.id, main.id)
  assert.deepEqual(closed.queue, [`Conclusion of the side chat “Postgres or SQLite?” (${side.id}):\n\nWe take Postgres, for its JSON.\n\nFiles it changed: \`db/schema.sql\``])
  assert.deepEqual(closed.sides.map(({ closed: shut, status }) => ({ shut, status })), [{ shut: true, status: 'stopped' }])
  assert.ok(types(side.id).includes('prompt'))
  await r.chats.start(side.id)
  assert.equal(r.chats.get(main.id).sides[0]?.closed, false)
})

test('a workflow has as many side chats open at once as the person makes, each on its own, and each closes with its own conclusion', async () => {
  const main = await workflow()
  plugin(main.id)
  const first = turn(main.id, 'one', 'First.')
  turn(main.id, 'two', 'Second.')
  const sides = [await r.sides.branchOff(main.id, first), await r.sides.branchOff(main.id, first), await r.sides.branchOff(main.id), await r.sides.branchOff(main.id)]
  for (const side of sides) plugin(side.id, (message) => (message.type === 'branch' ? { sessionId: side.sessionId } : undefined))
  await settle()
  assert.equal(new Set(sides.map((side) => side.sessionId)).size, 4)
  for (const [index, side] of sides.entries()) turn(side.id, `question ${index}`, `Answer ${index}.`)
  assert.deepEqual(r.chats.get(main.id).sides.map((side) => [side.title, side.status, side.closed]), sides.map((_, index) => [`Question ${index}`, 'idle', false]))
  assert.deepEqual(prompts(sides[1]!.id), ['question 1'])
  assert.equal(r.chats.events(main.id).filter((event) => event.type === 'side').length, 4)
  r.chats.receive(main.id, [{ type: 'state', status: 'busy' }])
  await r.sides.close(sides[2]!.id, 'The third.')
  const after = await r.sides.close(sides[0]!.id, 'The first.')
  assert.deepEqual(after.sides.map((side) => side.closed), [true, false, true, false])
  assert.deepEqual(after.queue.map((message) => message.split('\n')[2]), ['The third.', 'The first.'])
})

test('a side chat nothing was said in goes altogether when it is closed, and one may close without a conclusion', async () => {
  const main = await workflow()
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const unused = await r.sides.branchOff(main.id)
  assert.deepEqual((await r.sides.close(unused.id)).sides, [])
  assert.throws(() => r.chats.get(unused.id), /no chat/)
  const side = await r.sides.branchOff(main.id)
  turn(side.id, 'never mind', 'Fine.')
  const closed = await r.sides.close(side.id)
  assert.deepEqual([closed.queue, closed.sides[0]?.closed], [[], true])
  await assert.rejects(r.sides.close(main.id), /not a side chat/)
})

test('a side chat that waits for the person says so in its workflow, and is known after the hub restarts', async () => {
  const main = await workflow()
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const side = await r.sides.branchOff(main.id)
  plugin(side.id, (message) => (message.type === 'branch' ? { sessionId: side.sessionId } : undefined))
  void r.chats.ask(side.id, { tool: 'Bash', input: { command: 'ls' }, canAlways: false }, ended.signal)
  assert.deepEqual([r.chats.get(main.id).sides[0]?.waiting, r.chats.get(main.id).sides[0]?.asking], [true, { tool: 'Bash', questions: 0 }])
  const again = new Chats(r.store, r.terminal, r.config)
  await again.reconcile()
  assert.equal(again.get(main.id).sides[0]?.status, 'starting')
  await again.close()
})

test('a workflow used in a side chat is not stopped as idle; archived, its side chats stop with it and stay open', async () => {
  const main = await workflow()
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const side = await r.sides.branchOff(main.id)
  r.chats.receive(side.id, [{ type: 'state', status: 'busy' }])
  await r.chats.stopIdle(Date.now() + 1000 * 60_000)
  assert.deepEqual([r.chats.get(main.id).status, r.chats.get(side.id).status], ['idle', 'busy'])
  await r.chats.archive(main.id)
  assert.deepEqual([r.chats.get(main.id).status, r.chats.get(side.id).status, r.chats.get(side.id).archived], ['stopped', 'stopped', false])
  // A message to the side chat brings the workflow back with it.
  await r.chats.send(side.id, 'one more thing')
  assert.equal(r.chats.get(main.id).archived, false)
})

test('the worktree is the workflow’s: a side chat works in it, follows its branch, and never puts it away', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', project(), '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' }).toString().trim()
  execFileSync('git', ['init', '-q', '-b', 'main', project()])
  git('commit', '-q', '--allow-empty', '-m', 'Start')
  r.config.worktrees = true
  const main = await r.chats.create({ projectPath: project() })
  assert.ok(main.worktree)
  plugin(main.id)
  turn(main.id, 'one', 'First.')
  const side = await r.sides.branchOff(main.id)
  assert.deepEqual([side.worktree, side.branch], [main.worktree, main.branch])
  assert.equal(r.terminal.started.at(-1)?.cwd, main.worktree)
  // Its first message names it, not the branch; the branch Claude switched to is both chats'.
  r.chats.receive(side.id, [{ type: 'title', provisional: UNTITLED_SIDE, title: 'Another name' }])
  execFileSync('git', ['-C', main.worktree, 'checkout', '-q', '-b', 'fix/login'])
  turn(side.id, 'never mind', 'Fine.')
  for (let tries = 0; r.chats.get(main.id).branch !== 'fix/login' && tries < 200; tries++) await settle()
  assert.deepEqual([r.chats.get(main.id).branch, r.chats.get(side.id).branch], ['fix/login', 'fix/login'])
  await r.sides.close(side.id)
  assert.ok(existsSync(main.worktree))
  await r.chats.archive(main.id)
  assert.equal(existsSync(main.worktree), false)
})

test('the conclusion names the files, the newest of a long exchange is kept, and paths outside stay whole', () => {
  const event = (type: string, data: Record<string, unknown>) => ({ seq: 1, chatId: 'c', at: 0, type, data }) as ChatEvent
  const folder = project()
  assert.deepEqual(changedFiles([event('tool.result', { ok: true, kind: 'edit', filePath: join(folder, 'a', 'b.ts') }), event('tool.result', { ok: true, kind: 'create', filePath: '/etc/hosts' }), event('tool.result', { ok: true, text: 'read' })], folder), ['a/b.ts', '/etc/hosts'])
  const many = Array.from({ length: 23 }, (_, index) => `f${index}`)
  assert.match(tellConclusion({ id: 's1', title: 'A  title' }, ' Done. ', many), /^Conclusion of the side chat “A title” \(s1\):\n\nDone\.\n\nFiles it changed: `f0`, .*`f19`, and 3 more$/)
  assert.doesNotMatch(askConclusion([]), /listed under it/)
  const long = ['old', 'new'].flatMap((word) => [event('prompt', { text: word }), event('turn.end', { answer: `${word} answer` })])
  assert.equal(exchange([...long, event('prompt', { text: 'a job ended', origin: { kind: 'task-notification' } })], 60), '<person>\nnew\n</person>\n\n<claude>\nnew answer\n</claude>')
})
