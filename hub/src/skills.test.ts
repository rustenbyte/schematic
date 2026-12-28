import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { Command, LinesRequest } from './chats.ts'
import { firstSentence, readLines, Skills } from './skills.ts'
import { type Rig, rig } from './testing.ts'

let r: Rig
let skills: Skills

beforeEach(async () => {
  r = await rig()
  skills = new Skills(r.store, r.chats, join(r.dir, 'claude'))
  skills.follow()
})
afterEach(async () => {
  await r.done()
})

const REVIEW: Command = { name: 'code-review', description: 'Review the current diff for bugs. Pass --fix to apply.', source: 'builtin' }
const THEME: Command = { name: 'theme', description: 'Change the theme', source: 'builtin' }

/** A workflow whose claude is connected, in a project of the rig's. */
async function connected(project = 'alpha'): Promise<string> {
  const chat = await r.chats.create({ projectPath: join(r.dir, 'projects', project) })
  await r.chats.send(chat.id, 'hello')
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await inbox(chat.id)
  return chat.id
}

/** What the plugin is sent, without what is not the skills'. */
async function inbox(id: string): Promise<(LinesRequest & { type: string })[]> {
  const stop = new AbortController()
  const waiting = r.chats.poll(id, stop.signal)
  stop.abort()
  return ((await waiting) as (LinesRequest & { type: string })[]).filter((message) => message.type === 'skills')
}

function lists(id: string, list: readonly Command[]): void {
  r.chats.receive(id, [{ type: 'commands', list }])
}

type Said = { n: number; group: string; when: string; example?: string }
function says(id: string, ask: string, lines: readonly Said[]): void {
  r.chats.receive(id, [{ type: 'skills', ask, text: JSON.stringify({ lines }) }])
}

function row(name: string) {
  return skills.view().skills.find((skill) => skill.name === name)
}

test('a session’s skills get a line each from its model, which only those new or changed are asked for again', async () => {
  const id = await connected()
  assert.deepEqual(skills.view(), { groups: skills.view().groups, skills: [], listedAt: null, writing: false })
  lists(id, [REVIEW, THEME])
  const [first] = await inbox(id)
  // A command goes with its slash, and the moments with what they mean.
  assert.deepEqual(first?.list.map((entry) => entry.name), ['/code-review', '/theme'])
  assert.ok(first!.groups.some((group) => group.id === 'check' && group.means.includes('review')))
  // Until its line is there, a row says the first sentence of its own description.
  assert.deepEqual([row('code-review')?.when, row('code-review')?.group, skills.view().writing], ['Review the current diff for bugs.', null, true])
  says(id, first!.ask, [
    { n: 1, group: 'check', when: 'Use it when a change is done and you want its bugs found.', example: '/code-review high' },
    { n: 2, group: 'other', when: 'Opens the theme picker.', example: '' },
  ])
  assert.deepEqual([row('code-review')?.when, row('code-review')?.group, row('code-review')?.example], ['A change is done and you want its bugs found.', 'check', '/code-review high'])
  assert.deepEqual([row('theme')?.when, row('theme')?.example, skills.view().writing], ['Opens the theme picker.', null, false])
  // The same list again: nothing to ask. One more: that one alone.
  lists(id, [REVIEW, THEME])
  assert.deepEqual(await inbox(id), [])
  lists(id, [REVIEW, THEME, { name: 'verify', description: 'Runs a change.', source: 'builtin' }])
  assert.deepEqual((await inbox(id))[0]?.list.map((entry) => entry.name), ['/verify'])
})

test('a description that changed is asked about at most once a day, and its line stands meanwhile', async (t) => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const id = await connected()
  lists(id, [{ name: 'model', description: 'Switch model (currently Opus)', source: 'builtin' }])
  says(id, (await inbox(id))[0]!.ask, [{ n: 1, group: 'other', when: 'Switches the model.' }])
  const changed = [{ name: 'model', description: 'Switch model (currently Haiku)', source: 'builtin' }]
  lists(id, changed)
  assert.deepEqual(await inbox(id), [])
  assert.equal(row('model')?.when, 'Switches the model.')
  t.mock.timers.setTime(start + 25 * 60 * 60 * 1000)
  lists(id, changed)
  assert.equal((await inbox(id))[0]?.list[0]?.description, 'Switch model (currently Haiku)')
})

test('lines are asked for a batch at a time, one request at once, and an answer to another is not taken', async () => {
  const id = await connected()
  const many = Array.from({ length: 30 }, (_, index) => ({ name: `skill-${index}`, description: `Does ${index}.`, source: 'builtin' }))
  lists(id, many)
  const [first, ...rest] = await inbox(id)
  assert.equal(first?.list.length, 25)
  assert.deepEqual(rest, [])
  skills.view()
  assert.deepEqual(await inbox(id), [])
  says(id, 'another', [{ n: 1, group: 'build', when: 'You want 0.' }])
  assert.equal(row('skill-0')?.group, null)
  says(id, first!.ask, first!.list.map((_, index) => ({ n: index + 1, group: 'build', when: `You want ${index}.` })))
  assert.equal((await inbox(id))[0]?.list.length, 5)
})

test('a model that gives nothing is left alone for a while; the next session is a new try', async () => {
  const id = await connected()
  lists(id, [REVIEW])
  const [first] = await inbox(id)
  r.chats.receive(id, [{ type: 'skills', ask: first!.ask, text: null }])
  assert.equal(skills.view().writing, false)
  assert.deepEqual(await inbox(id), [])
  lists(id, [REVIEW])
  assert.equal((await inbox(id)).length, 1)
})

test('a session that never answers is passed over: another is asked, and it again only much later', async (t) => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  // From before schematic could ask this: it says its commands, and knows nothing of `skills`.
  const old = await connected()
  lists(old, [REVIEW])
  assert.equal((await inbox(old)).length, 1)
  t.mock.timers.setTime(start + 4 * 60 * 1000)
  lists(old, [REVIEW])
  assert.deepEqual([await inbox(old), skills.view().writing], [[], false])
  const fresh = await connected('beta')
  lists(fresh, [REVIEW])
  const [ask] = await inbox(fresh)
  says(fresh, ask!.ask, [{ n: 1, group: 'check', when: 'Use it when you want bugs found.' }])
  assert.equal(row('code-review')?.group, 'check')
  // The one that was silent says its commands with something new: the other is asked.
  lists(old, [REVIEW, THEME])
  assert.deepEqual([(await inbox(old)).length, (await inbox(fresh)).length], [0, 1])
  t.mock.timers.setTime(start + 90 * 60 * 1000)
  lists(old, [REVIEW, THEME])
  assert.equal((await inbox(old)).length, 1)
})

test('of an answer only what was asked is taken: a group there is, one short line, an example that types the skill', () => {
  const asked = [
    { key: 'pdf', name: 'pdf', description: 'PDF files' },
    { key: 'docs', name: 'docs', description: 'Docs' },
  ]
  const read = (lines: unknown) => readLines(JSON.stringify({ lines }), asked)
  assert.deepEqual([...read([{ n: 1, group: 'make', when: ' "Use it when you\n need a <b>PDF</b>" ', example: '/pdf merge a and b' }])], [['pdf', { group: 'make', when: 'You need a <b>PDF</b>', example: '/pdf merge a and b' }]])
  assert.equal(read([{ n: 3, group: 'make', when: 'Made up.' }]).size, 0)
  assert.equal(read([{ n: 1, group: 'nonsense', when: 'You need a PDF.' }]).size, 0)
  assert.equal(read([{ n: 1, group: 'make', when: 'x'.repeat(200) }]).size, 0)
  assert.equal(read([{ n: 1, group: 'make', when: '' }]).size, 0)
  assert.equal(read([{ n: 1, group: 'make', when: 'You need a PDF.', example: '/logout' }]).get('pdf')?.example, null)
  assert.equal(read([{ n: 1, group: 'make', when: 'You need a PDF.', example: '/pdfs all' }]).get('pdf')?.example, null)
  assert.equal(readLines('no JSON', asked).size, 0)
  assert.equal(readLines('{"lines": 3}', asked).size, 0)
  assert.equal(readLines('```json\n{"lines":[{"n":2,"group":"make","when":"You need a doc."}]}\n```', asked).size, 1)
})

test('where a skill comes from: Claude Code, a plugin, the person, their account or the project it is of', async () => {
  const claude = join(r.dir, 'claude')
  const put = async (folder: string) => {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), '---\nname: x\n---\n')
  }
  await put(join(claude, 'skills', 'mine'))
  await put(join(claude, 'skills', 'synced', 'bucket', 'pdf'))
  await put(join(r.dir, 'projects', 'alpha', '.claude', 'skills', 'restock'))
  await put(join(r.dir, 'projects', 'alpha', '.claude', 'skills', 'mine'))
  await mkdir(join(r.dir, 'projects', 'beta', '.git'), { recursive: true })
  const user = (name: string) => ({ name, description: `Does ${name}.`, source: 'user' })
  const common = [REVIEW, { name: 'brainstorm', description: 'Ideas.', source: 'plugin', plugin: 'superpowers' }, user('mine'), user('anthropic-skills:pdf')]
  const alpha = await connected('alpha')
  lists(alpha, [...common, user('restock'), { name: 'login', description: 'Sign in', source: 'builtin' }, { name: '__internal', description: 'Not for people', source: 'builtin' }])
  const from = () => Object.fromEntries(skills.view().skills.map((skill) => [skill.name, skill.project?.name ?? skill.plugin ?? skill.from]))
  const all = { 'code-review': 'claude', brainstorm: 'superpowers', mine: 'yours', 'anthropic-skills:pdf': 'account', restock: 'alpha' }
  assert.deepEqual(from(), all)
  // A workflow elsewhere lists its own: the project's skill stays the project's.
  const beta = await connected('beta')
  lists(beta, common)
  assert.deepEqual(from(), all)
  // Gone from the project, and one of the person's removed: gone here too.
  lists(alpha, common.slice(0, 2))
  assert.deepEqual(from(), { 'code-review': 'claude', brainstorm: 'superpowers' })
})

test('a skill’s uses are those by Claude and those typed in the app, under either of its names', async () => {
  const id = await connected()
  lists(id, [REVIEW, THEME, { name: 'pdf', description: 'PDF files', source: 'user' }])
  r.chats.receive(id, [
    { type: 'tool', id: 't1', tool: 'Skill', input: { skill: 'anthropic-skills:pdf' } },
    { type: 'tool', id: 't2', tool: 'Skill', input: { skill: 'pdf' } },
    { type: 'tool', id: 't3', tool: 'Skill', input: { skill: 'gone' } },
    { type: 'tool', id: 't4', tool: 'Bash', input: { command: 'echo "tool":"Skill"' } },
  ])
  await r.chats.send(id, '/code-review high')
  await r.chats.send(id, '/Users/me/notes.md says so')
  await r.chats.send(id, 'try /theme')
  assert.deepEqual([row('pdf')?.uses, row('code-review')?.uses, row('theme')?.uses], [2, 1, 0])
  assert.ok((row('pdf')?.lastUsed ?? 0) > 0)
  assert.equal(row('theme')?.lastUsed, null)
})

test('the message box lists skills before the terminal’s commands, used ones first, each with its line', async () => {
  const id = await connected()
  const verify = { name: 'verify', description: 'Runs a change.', source: 'builtin' }
  const list = [THEME, REVIEW, verify, { name: 'new', description: 'No line yet.', source: 'builtin' }]
  lists(id, list.slice(0, 3))
  says(id, (await inbox(id))[0]!.ask, [
    { n: 1, group: 'other', when: 'Opens the theme picker.' },
    { n: 2, group: 'check', when: 'You want bugs found.' },
    { n: 3, group: 'check', when: 'You want it run.' },
  ])
  await r.chats.send(id, '/verify')
  assert.deepEqual(
    skills.describe(list).map((command) => [command.name, command.when ?? null]),
    [['verify', 'You want it run.'], ['code-review', 'You want bugs found.'], ['new', null], ['theme', 'Opens the theme picker.']],
  )
})

test('looking at the page has a running claude list its commands again, not more than now and then', async () => {
  const id = await connected()
  const asked = async () => {
    const stop = new AbortController()
    const waiting = r.chats.poll(id, stop.signal)
    stop.abort()
    return (await waiting).map((message) => message.type)
  }
  skills.view()
  skills.view()
  assert.deepEqual(await asked(), ['commands'])
})

test('a first sentence is cut at a word where it is long', () => {
  assert.equal(firstSentence('Opens v2.1 of it. And more.'), 'Opens v2.1 of it.')
  assert.equal(firstSentence('no full stop'), 'no full stop')
  assert.equal(firstSentence(`${'word '.repeat(60)}.`, 20), 'word word word word…')
})
