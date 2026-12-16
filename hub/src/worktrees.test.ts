import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { newChat, type Rig, rig } from './testing.ts'
import { branchFor, canBranch, currentBranch, makeWorktree, nameBranch, removeWorktree, restoreWorktree, worktreePath } from './worktrees.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

const exists = (path: string) => lstat(path).then(
  () => true,
  () => false,
)

let dir: string
/** A project cloned from a remote whose main moved on after the clone, as when a pull request was merged. */
let project: string
let remote: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ci-worktrees-')))
  remote = join(dir, 'remote.git')
  const seed = join(dir, 'seed')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'README.md'), 'one\n')
  await writeFile(join(seed, '.gitignore'), '.env\n')
  await writeFile(join(seed, '.worktreeinclude'), '.env\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'one')
  git(seed, 'push', '-q', remote, 'main')
  project = join(dir, 'project')
  git(dir, 'clone', '-q', remote, project)
  await mkdir(join(project, '.claude'))
  await writeFile(join(project, '.claude', 'settings.local.json'), '{"permissions":{"allow":["Bash(ls:*)"]}}\n')
  await writeFile(join(project, '.env'), 'SECRET=1\n')
  await writeFile(join(seed, 'README.md'), 'two\n')
  git(seed, 'commit', '-q', '-am', 'two')
  git(seed, 'push', '-q', remote, 'main')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('a branch name comes from the title: its words, lowercase, at most 40 letters', () => {
  assert.equal(branchFor('Fix the toolbar'), 'chat/fix-the-toolbar')
  assert.equal(branchFor('Café: résumé & "quotes"!'), 'chat/cafe-resume-quotes')
  assert.equal(branchFor('We need right-click functionality in the map, for every part of it'), 'chat/we-need-right-click-functionality-in-the')
  assert.equal(branchFor('Showcase how the interactions between chat and map work'), 'chat/showcase-how-the-interactions-between')
  assert.equal(branchFor('…'), null)
})

test('only the top of a repository with a commit gets worktrees', async () => {
  assert.equal(await canBranch(project), true)
  await mkdir(join(project, 'sub'))
  assert.equal(await canBranch(join(project, 'sub')), false)
  assert.equal(await canBranch(dir), false)
  git(dir, 'init', '-q', join(dir, 'empty'))
  assert.equal(await canBranch(join(dir, 'empty')), false)
})

test("a chat's worktree starts from the remote's main as merged last, on a branch of its own that tracks nothing", async () => {
  const made = await makeWorktree(project, 'abc123')
  assert.equal(made.path, worktreePath(project, 'abc123'))
  assert.equal(made.path, join(project, '.claude', 'worktrees', 'abc123'))
  assert.deepEqual([made.branch, made.base], ['chat/abc123', 'origin/main'])
  assert.equal(await readFile(join(made.path, 'README.md'), 'utf8'), 'two\n')
  assert.equal(await currentBranch(made.path), 'chat/abc123')
  assert.throws(() => git(made.path, 'rev-parse', '--abbrev-ref', '@{upstream}'))
  // The project's own folder is left as it was, and does not list the worktrees as new files.
  assert.equal(await readFile(join(project, 'README.md'), 'utf8'), 'one\n')
  assert.equal(git(project, 'status', '--porcelain', '--', '.claude/worktrees'), '')
  // What git does not carry: the local settings by a link, and what .worktreeinclude names, copied.
  // Windows lets only some accounts make a link: there the settings may be a copy.
  const shared = join(made.path, '.claude', 'settings.local.json')
  if (process.platform === 'win32' && !(await lstat(shared)).isSymbolicLink()) assert.equal(await readFile(shared, 'utf8'), await readFile(join(project, '.claude', 'settings.local.json'), 'utf8'))
  else assert.equal(await readlink(join(made.path, '.claude', 'settings.local.json')), join(project, '.claude', 'settings.local.json'))
  assert.equal(await readFile(join(made.path, '.env'), 'utf8'), 'SECRET=1\n')
})

test('without a remote, the worktree starts from what the project has checked out', async () => {
  const local = join(dir, 'local')
  git(dir, 'init', '-q', '-b', 'trunk', local)
  await writeFile(join(local, 'a.txt'), 'a\n')
  git(local, 'add', '.')
  git(local, 'commit', '-q', '-m', 'a')
  const made = await makeWorktree(local, 'x1')
  assert.equal(made.base, 'HEAD')
  assert.equal(git(made.path, 'rev-parse', 'HEAD'), git(local, 'rev-parse', 'HEAD'))
})

test("the branch takes the chat's title once, while nobody pushed it, and never another chat's name", async () => {
  const one = await makeWorktree(project, 'one')
  const two = await makeWorktree(project, 'two')
  assert.equal(await nameBranch(one.path, 'one', 'Fix the toolbar'), 'chat/fix-the-toolbar')
  assert.equal(await nameBranch(two.path, 'two', 'Fix the toolbar'), 'chat/fix-the-toolbar-two')
  assert.equal(await currentBranch(two.path), 'chat/fix-the-toolbar-two')
  // Named already.
  assert.equal(await nameBranch(one.path, 'one', 'Something else'), null)
  // Pushed before its title came: the name on the remote stays.
  const three = await makeWorktree(project, 'three')
  git(three.path, 'push', '-q', '-u', 'origin', 'chat/three')
  assert.equal(await nameBranch(three.path, 'three', 'Late title'), null)
})

test('an archived chat loses its worktree only when nothing would be lost, and gets it back on its branch', async () => {
  const made = await makeWorktree(project, 'w1')
  await writeFile(join(made.path, 'README.md'), 'changed\n')
  assert.equal(await removeWorktree(project, made.path, made.branch), 'changed')
  assert.equal(await exists(made.path), true)
  git(made.path, 'commit', '-q', '-am', 'work')
  const work = git(made.path, 'rev-parse', 'HEAD')
  assert.equal(await removeWorktree(project, made.path, made.branch), 'removed')
  assert.equal(await exists(made.path), false)
  // Its commit is on no other branch: the branch stays.
  assert.equal(git(project, 'rev-parse', made.branch), work)
  assert.equal(await removeWorktree(project, made.path, made.branch), null)
  assert.equal(await restoreWorktree(project, made.path, made.branch), 'branch')
  assert.equal(await readFile(join(made.path, 'README.md'), 'utf8'), 'changed\n')
  assert.equal(await restoreWorktree(project, made.path, made.branch), null)
})

test('a worktree with nothing of its own goes with its branch, and comes back anew from main', async () => {
  const made = await makeWorktree(project, 'w2')
  assert.equal(await removeWorktree(project, made.path, made.branch), 'removed')
  assert.throws(() => git(project, 'rev-parse', '--verify', '-q', made.branch))
  assert.equal(await restoreWorktree(project, made.path, made.branch), 'new')
  assert.equal(await currentBranch(made.path), made.branch)
})

let r: Rig
const chatsTest = (name: string, body: () => Promise<void>) =>
  test(name, async () => {
    r = await rig({ worktrees: true, roots: [dir] })
    try {
      await body()
    } finally {
      await r.done()
    }
  })

chatsTest("a new chat's claude runs in its own worktree, and Claude hears where the project's folder is", async () => {
  const chat = await newChat(r.chats, { projectPath: project })
  const path = worktreePath(project, chat.id)
  assert.deepEqual([chat.worktree, chat.branch, chat.workdir], [path, `chat/${chat.id}`, path])
  assert.notEqual(chat.workdirId, chat.projectId)
  assert.equal(r.terminal.started[0]!.cwd, path)
  assert.ok((await readFile(r.terminal.started[0]!.script, 'utf8')).includes(`export CI_PROJECT='${project}'`))
  assert.match(JSON.stringify(r.chats.events(chat.id)), /own worktree, on branch chat\//)
})

chatsTest('the few words of its first message name its branch, and archiving puts the worktree away until the chat is opened again', async () => {
  const chat = await newChat(r.chats, { projectPath: project })
  await r.chats.send(chat.id, 'The toolbar wraps on a phone and its buttons overlap the title, can you fix that')
  // The branch waits for the plugin's few words.
  assert.equal(r.chats.get(chat.id).branch, `chat/${chat.id}`)
  r.chats.receive(chat.id, [{ type: 'title', provisional: r.chats.get(chat.id).title, title: 'Fix the toolbar' }])
  for (let i = 0; i < 50 && r.chats.get(chat.id).branch !== 'chat/fix-the-toolbar'; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(r.chats.get(chat.id).branch, 'chat/fix-the-toolbar')
  assert.equal(r.chats.get(chat.id).title, 'Fix the toolbar')
  await r.chats.archive(chat.id)
  assert.equal(await exists(chat.worktree!), false)
  assert.match(JSON.stringify(r.chats.events(chat.id)), /worktree is put away/)
  await r.chats.start(chat.id)
  assert.equal(await currentBranch(chat.worktree!), 'chat/fix-the-toolbar')
  assert.equal(r.terminal.started.at(-1)!.cwd, chat.worktree)
})

chatsTest('a new workflow left with nothing sent goes with its worktree and branch; one whose worktree has changes stays', async () => {
  const left = await newChat(r.chats, { projectPath: project })
  assert.equal(await exists(left.worktree!), true)
  assert.equal(await r.chats.discard(left.id), true)
  assert.equal(await exists(left.worktree!), false)
  assert.throws(() => git(project, 'rev-parse', '--verify', '-q', left.branch!))
  assert.equal(r.store.chat(left.id), undefined)

  const touched = await newChat(r.chats, { projectPath: project })
  await writeFile(join(touched.worktree!, 'README.md'), 'by hand\n')
  assert.equal(await r.chats.discard(touched.id), false)
  assert.equal(await readFile(join(touched.worktree!, 'README.md'), 'utf8'), 'by hand\n')
  assert.match(JSON.stringify(r.chats.events(touched.id)), /worktree has changes: it stays/)
  assert.equal(r.chats.get(touched.id).status, 'stopped')
})

chatsTest('a project folder that is no repository keeps its chats in the folder itself', async () => {
  const plain = join(dir, 'plain')
  await mkdir(plain)
  const chat = await newChat(r.chats, { projectPath: plain })
  assert.deepEqual([chat.worktree, chat.branch, chat.workdir, chat.workdirId], [null, null, plain, chat.projectId])
  assert.equal(r.terminal.started[0]!.cwd, plain)
  assert.doesNotMatch(await readFile(r.terminal.started[0]!.script, 'utf8'), /CI_PROJECT/)
})

// On Windows the hub answers for a new chat before its worktree is made, which takes seconds there (later.ts).
const windows = { skip: process.platform !== 'win32' && 'only Windows answers for a chat before its worktree is made' }
const windowsTest = (name: string, body: () => Promise<void>) =>
  test(name, windows, async () => {
    r = await rig({ worktrees: true, roots: [dir] })
    try {
      await body()
    } finally {
      await r.done()
    }
  })

windowsTest('on Windows a new chat is there before its worktree: it starts, its first message waits, and its claude runs in the worktree', async () => {
  const chat = await r.chats.create({ projectPath: project })
  // Answered for at once: no worktree and no claude yet, and it counts as starting.
  assert.deepEqual([chat.worktree, chat.branch, chat.workdir, chat.status, chat.preparing], [null, null, project, 'starting', true])
  assert.equal(r.terminal.started.length, 0)
  await r.chats.send(chat.id, 'hello there')
  assert.deepEqual(r.chats.get(chat.id).queue, ['hello there'])
  // The hub's look at the terminals finds none for it, and it is not taken for ended.
  await r.chats.reconcile()
  assert.equal(r.chats.get(chat.id).status, 'starting')
  assert.equal(r.terminal.started.length, 0)

  await r.chats.prepared(chat.id)
  const path = worktreePath(project, chat.id)
  const now = r.chats.get(chat.id)
  assert.deepEqual([now.worktree, now.branch, now.workdir, now.status, now.preparing], [path, `chat/${chat.id}`, path, 'starting', undefined])
  assert.deepEqual(r.terminal.started.map((started) => started.cwd), [path])
  assert.ok((await readFile(r.terminal.started[0]!.script, 'utf8')).includes(`export CI_PROJECT='${project}'`))
  assert.match(JSON.stringify(r.chats.events(chat.id)), /own worktree, on branch chat\//)
  // Its claude says hello: the message that waited is typed in.
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: now.sessionId, state: { status: 'idle' } }])
  for (let i = 0; i < 100 && r.terminal.typed.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(r.terminal.typed.map((typed) => typed.text), ['hello there'])
})

windowsTest('on Windows a new chat left while its worktree is made goes with the worktree and its branch, once they are there', async () => {
  const chat = await r.chats.create({ projectPath: project })
  assert.equal(chat.worktree, null)
  assert.equal(await r.chats.discard(chat.id), true)
  assert.equal(await exists(worktreePath(project, chat.id)), false)
  assert.throws(() => git(project, 'rev-parse', '--verify', '-q', `chat/${chat.id}`))
  assert.equal(r.store.chat(chat.id), undefined)
  assert.equal(r.terminal.running.size, 0)
})

windowsTest('on Windows a model set while the worktree is made waits for it: claude restarts with the model, in the worktree', async () => {
  const chat = await r.chats.create({ projectPath: project })
  await r.chats.send(chat.id, '/model sonnet')
  const path = worktreePath(project, chat.id)
  // The start that ended its preparing, then the restart with the model: never one in the project's own folder.
  assert.deepEqual(r.terminal.started.map((started) => started.cwd), [path, path])
  assert.match(await readFile(r.terminal.started[1]!.script, 'utf8'), /'--model' 'sonnet'/)
  assert.equal(r.chats.get(chat.id).model, 'sonnet')
})

windowsTest('on Windows a new chat in a folder that is no repository starts in the folder itself, after it is answered for', async () => {
  const plain = join(dir, 'plain')
  await mkdir(plain)
  const chat = await r.chats.create({ projectPath: plain })
  assert.equal(chat.status, 'starting')
  await r.chats.prepared(chat.id)
  assert.deepEqual([r.chats.get(chat.id).worktree, r.terminal.started.map((started) => started.cwd)], [null, [plain]])
  assert.doesNotMatch(JSON.stringify(r.chats.events(chat.id)), /worktree/)
})
