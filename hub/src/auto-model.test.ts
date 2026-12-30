import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { engineFor, issuesNamed, readWork } from './auto-model.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
beforeEach(async () => {
  r = await rig()
})
afterEach(async () => {
  await r.done()
})

const project = () => join(r.dir, 'projects', 'alpha')
const settle = () => new Promise((resolve) => setTimeout(resolve, process.platform === 'win32' ? 250 : 20))
const script = (at: number) => readFile(r.terminal.started[at]!.script, 'utf8')
const typed = () => r.terminal.typed.map((one) => one.text)
const lastNotice = (id: string) => String(r.chats.events(id).filter((event) => event.type === 'notice').at(-1)?.data.text)
const notices = (id: string) => r.chats.events(id).filter((event) => event.type === 'notice').map((event) => String(event.data.text))

/** The chat's claude is up and idle, on the person's default model. */
async function hello(id: string, model = 'claude-opus-5-6'): Promise<void> {
  r.chats.receive(id, [{ type: 'hello', sessionId: r.store.chat(id)!.sessionId, state: { status: 'idle' }, model }])
  await settle()
}

/** What the plugin was asked since it asked last, by type. */
async function asked(id: string, type: string): Promise<Record<string, unknown>[]> {
  return (await r.chats.poll(id, AbortSignal.timeout(50))).filter((message) => message.type === type)
}

async function judged(id: string, answer: Record<string, unknown>): Promise<void> {
  const [judge] = await asked(id, 'judge')
  assert.ok(judge !== undefined)
  r.chats.receive(id, [{ type: 'answered', ask: judge.ask, ...answer }])
  await settle()
}

test('each work has its model and effort, whatever the defaults are, and what was chosen is said in words', () => {
  assert.deepEqual(engineFor('small'), { model: 'sonnet', effort: 'medium', said: 'Small, exact work: runs on Sonnet at medium effort. /model and /effort change it.' })
  assert.deepEqual(engineFor('usual'), { model: 'opus', effort: 'medium', said: 'Ordinary work: runs on Opus at medium effort. /model and /effort change it.' })
  assert.deepEqual(engineFor('hard'), { model: 'opus', effort: 'high', said: 'Hard work: runs on Opus at high effort. /model and /effort change it.' })
  assert.deepEqual(engineFor('hardest'), { model: 'opus', effort: 'xhigh', said: 'Hard, long work: runs on Opus at xhigh effort. /model and /effort change it.' })
  // What nothing was chosen for is the person's defaults.
  assert.deepEqual([engineFor('unclear').model, engineFor('unclear').effort], [null, null])
  assert.deepEqual([engineFor(undefined).model, engineFor(undefined).effort], [null, null])
})

test('only the answers asked for count', () => {
  assert.equal(readWork('hard'), 'hard')
  for (const other of ['Hard', 'toString', '', null, 3, undefined]) assert.equal(readWork(other), undefined)
})

test('the first message waits while it is judged, and claude starts again on what was chosen before it is typed', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  assert.equal(chat.auto, true)
  await r.chats.send(chat.id, 'Make the footer say 2027')
  await hello(chat.id)
  assert.deepEqual(typed(), [])
  assert.deepEqual(r.chats.get(chat.id).queue, ['Make the footer say 2027'])
  await judged(chat.id, { work: 'small' })
  assert.equal(r.terminal.started.length, 2)
  assert.match(await script(1), /'--session-id' '[0-9a-f-]{36}' '--model' 'sonnet' '--effort' 'medium'/)
  assert.deepEqual(typed(), [])
  assert.ok(notices(chat.id).includes('Small, exact work: runs on Sonnet at medium effort. /model and /effort change it.'))
  const view = r.chats.get(chat.id)
  assert.deepEqual([view.auto, view.model, view.effort], [false, 'sonnet', 'medium'])
  // The claude that stopped had not named the chat: the new one is asked.
  assert.equal((await asked(chat.id, 'title')).length, 1)
  await hello(chat.id, 'claude-sonnet-5-6')
  assert.deepEqual(typed(), ['Make the footer say 2027'])
  // Chosen once: the next message goes as it is.
  r.chats.receive(chat.id, [{ type: 'turn.start', turnId: 't1' }, { type: 'state', status: 'busy' }, { type: 'state', status: 'idle' }])
  await r.chats.send(chat.id, 'Now rewrite the whole backend')
  await settle()
  assert.deepEqual(typed(), ['Make the footer say 2027', 'Now rewrite the whole backend'])
  assert.equal(r.terminal.started.length, 2)
})

test('a chat named before claude starts again is not named twice', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await r.chats.send(chat.id, 'Make the footer say 2027')
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' }, model: 'claude-opus-5-6' }])
  await settle()
  const messages = await r.chats.poll(chat.id, AbortSignal.timeout(50))
  const [title, judge] = ['title', 'judge'].map((type) => messages.find((message) => message.type === type)!)
  r.chats.receive(chat.id, [{ type: 'title', provisional: title!.provisional, title: 'Footer year' }, { type: 'answered', ask: judge!.ask, work: 'small' }])
  await settle()
  assert.equal(r.terminal.started.length, 2)
  assert.equal((await asked(chat.id, 'title')).length, 0)
  assert.equal(r.chats.get(chat.id).title, 'Footer year')
})

test('work that is not said, and work nobody could judge, goes on the defaults without a restart', async () => {
  for (const [answer, said] of [[{ work: 'unclear' }, /does not say what the work is: runs on your defaults/], [{ work: 'enormous' }, /could not be chosen: runs on your defaults/], [{}, /could not be chosen/]] as const) {
    const chat = await r.chats.create({ projectPath: project(), auto: true })
    const started = r.terminal.started.length
    await hello(chat.id)
    await r.chats.send(chat.id, 'Do #955')
    await judged(chat.id, answer)
    assert.equal(r.terminal.started.length, started)
    assert.equal(typed().at(-1), 'Do #955')
    assert.match(lastNotice(chat.id), said)
    assert.equal(r.chats.get(chat.id).auto, false)
  }
})

test('a model or effort of the person settles it, their defaults too', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, '/model')
  assert.match(lastNotice(chat.id), /^Model: chosen from your first message/)
  await r.chats.send(chat.id, '/model default')
  assert.match(lastNotice(chat.id), /^Runs on your defaults/)
  assert.equal(r.terminal.started.length, 1)
  await r.chats.send(chat.id, 'Make the footer say 2027')
  await settle()
  assert.deepEqual(typed(), ['Make the footer say 2027'])

  const other = await r.chats.create({ projectPath: project(), auto: true })
  await hello(other.id)
  await r.chats.send(other.id, '/effort max')
  assert.deepEqual([r.chats.get(other.id).auto, r.chats.get(other.id).effort], [false, 'max'])
  // Given as it is made, nothing is left to choose.
  assert.equal((await r.chats.create({ projectPath: project(), auto: true, model: 'opus' })).auto, false)
  assert.equal((await r.chats.create({ projectPath: project() })).auto, false)
})

test('auto leaves it to the first message again, until there was one', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, '/model auto')
  assert.match(lastNotice(chat.id), /chooses its model and effort already/)
  await r.chats.send(chat.id, '/model haiku')
  await hello(chat.id, 'claude-haiku-5-5')
  assert.deepEqual([r.chats.get(chat.id).auto, r.chats.get(chat.id).model], [false, 'haiku'])
  // Its claude runs on Haiku: it starts again on the defaults, for a message that does not say what the work is.
  await r.chats.send(chat.id, '/effort auto')
  assert.deepEqual([r.chats.get(chat.id).auto, r.chats.get(chat.id).model], [true, null])
  assert.equal(r.terminal.started.length, 3)
  assert.doesNotMatch(await script(2), /--model/)
  assert.ok(notices(chat.id).includes('Its first message chooses its model and effort. Restarting Claude on your defaults until then.'))
  await hello(chat.id)
  await r.chats.send(chat.id, 'Do #955')
  await judged(chat.id, { work: 'unclear' })
  r.chats.receive(chat.id, [{ type: 'turn.start', turnId: 't1' }, { type: 'state', status: 'busy' }, { type: 'state', status: 'idle' }])
  await r.chats.send(chat.id, '/model auto')
  assert.match(lastNotice(chat.id), /chosen once, from a workflow's first message/)
  assert.equal(r.chats.get(chat.id).auto, false)
  // On the defaults already, there is nothing to start again.
  const other = await r.chats.create({ projectPath: project() })
  await hello(other.id)
  const started = r.terminal.started.length
  await r.chats.send(other.id, '/model auto')
  assert.equal(r.chats.get(other.id).auto, true)
  assert.equal(r.terminal.started.length, started)
})

test('a model the person picks while the first message waits goes before it', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await r.chats.send(chat.id, 'Make the footer say 2027')
  // Claude is still starting; then again while it judges.
  for (const [at, model] of ['haiku', 'opus'].entries()) {
    if (at === 1) {
      await r.chats.send(chat.id, '/model auto')
      assert.equal(r.chats.get(chat.id).queue.length, 2)
      r.chats.unqueue(chat.id, 1)
      r.store.updateChat(chat.id, { auto: true, model: null })
      await hello(chat.id)
      assert.equal((await asked(chat.id, 'judge')).length, 1)
    }
    await r.chats.send(chat.id, `/model ${model}`)
    assert.deepEqual([r.chats.get(chat.id).auto, r.chats.get(chat.id).model], [false, model])
    assert.deepEqual(r.chats.get(chat.id).queue, ['Make the footer say 2027'])
    assert.deepEqual(typed(), [])
  }
  await hello(chat.id)
  assert.deepEqual(typed(), ['Make the footer say 2027'])
  assert.equal(r.chats.get(chat.id).model, 'opus')
})

test('a message that only names an issue is judged by what the issue says', async () => {
  const read: number[] = []
  r.chats.readIssue = async (path, number) => {
    assert.equal(path, project())
    read.push(number)
    return number === 955 ? 'Sessions are lost\nTwo hubs write at the same time.' : Promise.reject(new Error('gh: no such issue'))
  }
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, 'Do #955 and #956')
  await judged(chat.id, { work: 'unclear' })
  assert.deepEqual(read, [955, 956])
  const [again] = await asked(chat.id, 'judge')
  assert.equal(again?.text, 'Do #955 and #956\n\nIssue #955, which it names:\nSessions are lost\nTwo hubs write at the same time.')
  r.chats.receive(chat.id, [{ type: 'answered', ask: again!.ask, work: 'hard' }])
  await settle()
  assert.deepEqual([r.chats.get(chat.id).model, r.chats.get(chat.id).effort], ['opus', 'high'])

  // One that says what the work is needs no issue; one whose issue cannot be read stays on the defaults.
  const clear = await r.chats.create({ projectPath: project(), auto: true })
  await hello(clear.id)
  await r.chats.send(clear.id, 'Make the footer of #955 say 2027')
  await judged(clear.id, { work: 'small' })
  assert.equal(read.length, 2)
  const lost = await r.chats.create({ projectPath: project(), auto: true })
  await hello(lost.id)
  await r.chats.send(lost.id, 'Do #957')
  await judged(lost.id, { work: 'unclear' })
  assert.match(lastNotice(lost.id), /runs on your defaults/)
  assert.equal(typed().at(-1), 'Do #957')
})

test('the issues a message names are told from what only looks like one', () => {
  assert.deepEqual(issuesNamed('Do #12, then (#13), and #12 again'), [12, 13])
  assert.deepEqual(issuesNamed('https://github.com/acme/shop/issues/40#issuecomment-7'), [40])
  assert.deepEqual(issuesNamed('Make it #ff0000 as in C#7, page/#3 and &#39;'), [])
  assert.deepEqual(issuesNamed('#1 #2 #3 #4'), [1, 2, 3])
})

test('a message taken back while it is judged leaves the choice to the next', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, 'Make the footer say 2027')
  const [judge] = await asked(chat.id, 'judge')
  r.chats.unqueue(chat.id, 0)
  r.chats.receive(chat.id, [{ type: 'answered', ask: judge!.ask, work: 'small' }])
  await settle()
  assert.equal(r.chats.get(chat.id).auto, true)
  assert.equal(r.terminal.started.length, 1)
  await r.chats.send(chat.id, 'Add a dark mode')
  await judged(chat.id, { work: 'unclear' })
  assert.deepEqual(typed(), ['Add a dark mode'])
})

test('a turn begun at the terminal while a message is judged is not cut off', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, 'Make the footer say 2027')
  const [judge] = await asked(chat.id, 'judge')
  r.chats.receive(chat.id, [{ type: 'state', status: 'busy' }, { type: 'turn.start', turnId: 't1' }, { type: 'answered', ask: judge!.ask, work: 'small' }])
  await settle()
  assert.equal(r.terminal.started.length, 1)
  assert.equal(r.chats.get(chat.id).model, null)
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await settle()
  assert.deepEqual(typed(), ['Make the footer say 2027'])
})

test('a claude that stops while it judges is asked again at its next start', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, 'Make the footer say 2027')
  await asked(chat.id, 'judge')
  await r.chats.stop(chat.id)
  await settle()
  assert.equal(r.chats.get(chat.id).auto, true)
  await r.chats.start(chat.id)
  await hello(chat.id)
  await judged(chat.id, { work: 'unclear' })
  assert.deepEqual(typed(), ['Make the footer say 2027'])
})

test('a slash command goes as it is, and a turn it starts settles what the chat runs on', async () => {
  const chat = await r.chats.create({ projectPath: project(), auto: true })
  await hello(chat.id)
  await r.chats.send(chat.id, '/code-review')
  await settle()
  assert.deepEqual(typed(), ['/code-review'])
  assert.equal(r.chats.get(chat.id).auto, true)
  r.chats.receive(chat.id, [{ type: 'turn.start', turnId: 't1' }])
  assert.equal(r.chats.get(chat.id).auto, false)
})
