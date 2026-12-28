import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { Chats, ChatView } from './chats.ts'
import { removeFolder, temporary } from './testing.ts'
import { Together, type TogetherView } from './together.ts'
import { exists, makeWorktree, SHARED } from './worktrees.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

let dir: string
let project: string
let seed: string
let remote: string
let chats: ChatView[]
let kept: Map<string, string>
let together: Together

/** Ten lines, so that changes of the first and the last do not touch. */
const CART = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`)
const cart = (changes: Record<number, string> = {}) => `${CART.map((line, index) => changes[index + 1] ?? line).join('\n')}\n`

async function workflow(id: string, base: string | null = null): Promise<string> {
  const made = await makeWorktree(project, id, base)
  chats.push({ id, projectPath: project, worktree: made.path, branch: made.branch, base: made.baseName } as ChatView)
  return made.path
}

const states = (view: TogetherView) => Object.fromEntries(view.members.map((member) => [member.chatId, member.state]))
const read = (...path: string[]) => readFile(join(together.folder(project), ...path), 'utf8')

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(temporary(), 'ci-together-')))
  remote = join(dir, 'remote.git')
  seed = join(dir, 'seed')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'cart.ts'), cart())
  await writeFile(join(seed, 'old.ts'), 'old\n')
  await writeFile(join(seed, '.gitignore'), '.env\nnode_modules/\n')
  await writeFile(join(seed, '.worktreeinclude'), '.env\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'one')
  git(seed, 'push', '-q', remote, 'main', 'main:release/2.0.0')
  project = join(dir, 'project')
  git(dir, 'clone', '-q', remote, project)
  await writeFile(join(project, '.env'), 'SECRET=1\n')
  await mkdir(join(project, '.claude'))
  await writeFile(join(project, SHARED), '{}\n')
  chats = []
  kept = new Map()
  together = new Together({ list: (path?: string) => chats.filter((chat) => path === undefined || chat.projectPath === path) }, { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, value) })
})

afterEach(async () => {
  together.close()
  await removeFolder(dir)
})

test("with no workflow in it, a project's app is its branch, with what a worktree needs beside git", async () => {
  await workflow('one')
  const view = await together.look(project)
  assert.deepEqual(view, { base: 'main', remote: 'origin', members: [{ chatId: 'one', state: 'out', chosen: false, base: 'main', files: [], with: null }] })
  assert.equal(await read('cart.ts'), cart())
  assert.equal(await read('.env'), 'SECRET=1\n')
  assert.equal(git(project, 'status', '--porcelain', '--untracked-files=no'), '')
})

test("workflows' changes come together, committed or not, new files and deleted ones too, and their worktrees stay as they are", async () => {
  const one = await workflow('one')
  const two = await workflow('two')
  await writeFile(join(one, 'cart.ts'), cart({ 1: 'one was here' }))
  git(one, 'commit', '-q', '-am', 'one')
  await writeFile(join(one, 'new.ts'), 'new\n')
  await writeFile(join(two, 'cart.ts'), cart({ 10: 'two was here' }))
  await rm(join(two, 'old.ts'))
  await writeFile(join(two, 'staged.ts'), 'staged\n')
  git(two, 'add', 'staged.ts')
  const before = [git(one, 'status', '--porcelain'), git(two, 'status', '--porcelain'), git(one, 'rev-parse', 'HEAD'), git(two, 'rev-parse', 'HEAD')]

  const view = await together.choose(project, { chats: ['one', 'two'] })
  assert.deepEqual(states(view), { one: 'in', two: 'in' })
  assert.deepEqual(together.members(project), ['one', 'two'])
  assert.equal(await read('cart.ts'), cart({ 1: 'one was here', 10: 'two was here' }))
  assert.equal(await read('new.ts'), 'new\n')
  assert.equal(await read('staged.ts'), 'staged\n')
  assert.equal(await exists(join(together.folder(project), 'old.ts')), false)
  assert.deepEqual([git(one, 'status', '--porcelain'), git(two, 'status', '--porcelain'), git(one, 'rev-parse', 'HEAD'), git(two, 'rev-parse', 'HEAD')], before)
  // The settings linked into each worktree are nobody's work.
  assert.equal(git(together.folder(project), 'ls-files', '.claude'), '')
})

test('a look writes only the files that differ, and one that finds nothing new moves nothing', async () => {
  const one = await workflow('one')
  await together.choose(project, { chats: ['one'] })
  const moved: string[][] = []
  together.on('moved', ({ files }) => moved.push(files))
  const app = together.folder(project)
  await mkdir(join(app, 'node_modules'))
  const untouched = (await stat(join(app, 'old.ts'))).mtimeMs
  await writeFile(join(one, 'cart.ts'), cart({ 3: 'three' }))
  await together.look(project)
  assert.deepEqual(moved, [['cart.ts']])
  assert.equal((await stat(join(app, 'old.ts'))).mtimeMs, untouched)
  const at = git(app, 'rev-parse', 'HEAD')
  await together.look(project)
  assert.equal(git(app, 'rev-parse', 'HEAD'), at)
  assert.equal(moved.length, 1)
  assert.equal(await exists(join(app, 'node_modules')), true)
  // Taken back in the workflow, it goes from the app.
  await writeFile(join(one, 'cart.ts'), cart())
  await together.look(project)
  assert.equal(await read('cart.ts'), cart())
})

test('a change of the same length, in the second git last looked at the file, is not missed', async () => {
  const one = await workflow('one')
  git(project, 'config', 'core.trustctime', 'false')
  // A minute ago git looked at it, wrote its index, and it changed: all in that second.
  const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
  await utimes(join(one, 'cart.ts'), mtime, mtime)
  git(one, 'update-index', '--refresh')
  await writeFile(join(one, 'cart.ts'), cart({ 1: 'LINE 1' }))
  await utimes(join(one, 'cart.ts'), mtime, mtime)
  await utimes(git(one, 'rev-parse', '--path-format=absolute', '--git-path', 'index'), mtime, mtime)
  await together.choose(project, { chats: ['one'] })
  assert.equal(await read('cart.ts'), cart({ 1: 'LINE 1' }))
})

test('a workflow that conflicts with another stays out and says with which; put before it, the other gives way', async () => {
  const one = await workflow('one')
  const two = await workflow('two')
  const three = await workflow('three')
  await writeFile(join(one, 'cart.ts'), cart({ 5: 'five, says one' }))
  await writeFile(join(two, 'cart.ts'), cart({ 5: 'five, says two' }))
  await writeFile(join(three, 'cart.ts'), cart({ 10: 'ten' }))
  const view = await together.choose(project, { chats: ['one', 'two', 'three'] })
  assert.deepEqual(states(view), { one: 'in', two: 'conflicts', three: 'in' })
  assert.deepEqual(view.members[1], { chatId: 'two', state: 'conflicts', chosen: true, base: 'main', files: ['cart.ts'], with: 'one' })
  assert.equal(await read('cart.ts'), cart({ 5: 'five, says one', 10: 'ten' }))
  assert.deepEqual(states(await together.choose(project, { chats: ['two', 'one', 'three'] })), { one: 'conflicts', two: 'in', three: 'in' })
  assert.equal(await read('cart.ts'), cart({ 5: 'five, says two', 10: 'ten' }))
})

test('the branch moves on: a workflow that conflicts with it says so, and what was merged is in the app', async () => {
  const one = await workflow('one')
  await writeFile(join(one, 'cart.ts'), cart({ 5: 'five, says one' }))
  await together.choose(project, { chats: ['one'] })
  await writeFile(join(seed, 'cart.ts'), cart({ 5: 'five, says main' }))
  git(seed, 'commit', '-q', '-am', 'main moved')
  git(seed, 'push', '-q', remote, 'main')
  const seen = new Promise<void>((resolve) => together.on('view', () => resolve()))
  await together.look(project, true)
  await seen // fetched behind the look, and taken in once it came
  assert.deepEqual(together.view(project)?.members, [{ chatId: 'one', state: 'conflicts', chosen: true, base: 'main', files: ['cart.ts'], with: null }])
  assert.equal(await read('cart.ts'), cart({ 5: 'five, says main' }))
})

test('in the middle of a merge a workflow stays in the app as it was before it', async () => {
  const one = await workflow('one')
  await writeFile(join(one, 'cart.ts'), cart({ 5: 'five, says one' }))
  git(one, 'commit', '-q', '-am', 'one')
  await together.choose(project, { chats: ['one'] })
  git(project, 'checkout', '-q', '-b', 'other')
  await writeFile(join(project, 'cart.ts'), cart({ 5: 'five, says other' }))
  git(project, 'commit', '-q', '-am', 'other')
  assert.throws(() => git(one, 'merge', 'other'))
  assert.match(await readFile(join(one, 'cart.ts'), 'utf8'), /<<<<<<</)
  assert.deepEqual(states(await together.look(project)), { one: 'in' })
  assert.equal(await read('cart.ts'), cart({ 5: 'five, says one' }))
})

test('the app is on one branch: a workflow on another is told apart, and the app can go to its branch', async () => {
  await workflow('one')
  const two = await workflow('two', 'release/2.0.0')
  chats.push({ id: 'old', projectPath: project, worktree: null, branch: null, base: null } as ChatView)
  await writeFile(join(two, 'cart.ts'), cart({ 1: 'released' }))
  const view = await together.choose(project, { chats: ['two'] })
  assert.deepEqual(states(view), { one: 'out', two: 'elsewhere', old: 'folder' })
  assert.equal(await read('cart.ts'), cart())
  assert.deepEqual(states(await together.choose(project, { base: 'release/2.0.0' })), { one: 'elsewhere', two: 'in', old: 'folder' })
  assert.equal(await read('cart.ts'), cart({ 1: 'released' }))
  for (const base of ['nope', 'HEAD', '-q', 'main~1', '../../heads/main']) await assert.rejects(together.choose(project, { base }), /the project's remote has no branch/)
  await assert.rejects(together.choose(project, { chats: ['nope'] }), /has no workflow nope/)
})

test('the app can be on any branch of the remote, one no workflow builds on too, and it is kept', async () => {
  git(project, 'checkout', '-q', '-b', 'release/3.0.0')
  await writeFile(join(project, 'cart.ts'), cart({ 2: 'three' }))
  git(project, 'commit', '-q', '-am', 'three')
  // The folder's own until it is pushed: a workflow could not build on it.
  await assert.rejects(together.choose(project, { base: 'release/3.0.0' }), /the project's remote has no branch release\/3.0.0/)
  git(project, 'push', '-q', 'origin', 'release/3.0.0')
  git(project, 'checkout', '-q', 'main')
  await workflow('one')
  const view = await together.choose(project, { base: 'release/3.0.0', chats: ['one'] })
  assert.deepEqual([view.base, view.remote, states(view)], ['release/3.0.0', 'origin', { one: 'elsewhere' }])
  assert.equal(await read('cart.ts'), cart({ 2: 'three' }))
  assert.equal((await together.look(project)).base, 'release/3.0.0')
})

test('an archived workflow goes from the app, and one whose worktree is put away has nothing in it', async () => {
  const one = await workflow('one')
  await writeFile(join(one, 'new.ts'), 'new\n')
  await together.choose(project, { chats: ['one'] })
  assert.equal(await exists(join(together.folder(project), 'new.ts')), true)
  git(project, 'worktree', 'remove', '--force', one)
  assert.deepEqual(states(await together.look(project)), { one: 'away' })
  assert.equal(await exists(join(together.folder(project), 'new.ts')), false)
  chats = []
  assert.deepEqual((await together.look(project)).members, [])
})

test("a project without a remote is on its folder's own commit; a folder that is no repository has no such app", async () => {
  git(project, 'remote', 'remove', 'origin')
  const one = await workflow('one')
  await writeFile(join(one, 'new.ts'), 'new\n')
  const view = await together.choose(project, { chats: ['one'] })
  assert.deepEqual([view.base, view.remote, states(view)], [null, null, { one: 'in' }])
  assert.equal(await read('new.ts'), 'new\n')
  await assert.rejects(together.look(dir), /not a git repository of its own/)
})

test('looks asked for at once are few, and each has every change made before it was asked', async () => {
  const one = await workflow('one')
  await together.choose(project, { chats: ['one'] })
  const looks: Promise<unknown>[] = []
  for (let index = 1; index <= 5; index++) {
    await writeFile(join(one, 'cart.ts'), cart({ 1: `take ${index}` }))
    looks.push(together.look(project))
  }
  await looks.at(-1)
  assert.equal(await read('cart.ts'), cart({ 1: 'take 5' }))
  await Promise.all(looks)
})

test("what a side chat changes in its workflow's worktree is in the app too", async () => {
  const one = await workflow('one')
  await together.choose(project, { chats: ['one'] })
  const heard = Object.assign(new EventEmitter(), { workflowOf: (id: string) => (id === 'side' ? 'one' : id) }) as unknown as Chats
  together.follow(heard, () => true, () => false)
  await writeFile(join(one, 'cart.ts'), cart({ 1: 'from the side chat' }))
  heard.emit('hub', { kind: 'event', event: { seq: 1, chatId: 'side', type: 'tool.result', at: 0, data: {} } })
  for (const end = Date.now() + 10_000; Date.now() < end && !(await read('cart.ts')).includes('from the side chat'); ) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(await read('cart.ts'), cart({ 1: 'from the side chat' }))
})
