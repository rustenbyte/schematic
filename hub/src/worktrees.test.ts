import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { LAUNCH_ELSEWHERE } from './apps.ts'
import { type Rig, rig } from './testing.ts'
import { branchFor, canBranch, catchUp, currentBranch, makeWorktree, moveWorktree, nameBranch, removeWorktree, restoreWorktree, worktreePath } from './worktrees.ts'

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

test("a chat's worktree starts at once from the remote's main as fetched before, on a branch of its own that tracks nothing, and catches up with what was merged last", async () => {
  const made = await makeWorktree(project, 'abc123')
  assert.equal(made.path, worktreePath(project, 'abc123'))
  assert.equal(made.path, join(project, '.claude', 'worktrees', 'abc123'))
  assert.deepEqual([made.branch, made.base, made.at], ['chat/abc123', 'origin/main', git(project, 'rev-parse', 'HEAD')])
  assert.equal(await readFile(join(made.path, 'README.md'), 'utf8'), 'one\n')
  assert.equal(await catchUp(project, made), true)
  assert.equal(await readFile(join(made.path, 'README.md'), 'utf8'), 'two\n')
  assert.equal(await catchUp(project, made), false)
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

test('a new worktree catches up only while nothing was done in it', async () => {
  const changed = await makeWorktree(project, 'c1')
  await writeFile(join(changed.path, 'README.md'), 'mine\n')
  assert.equal(await catchUp(project, changed), false)
  assert.equal(await readFile(join(changed.path, 'README.md'), 'utf8'), 'mine\n')

  const committed = await makeWorktree(project, 'c2')
  await writeFile(join(committed.path, 'work.txt'), 'work\n')
  git(committed.path, 'add', '.')
  git(committed.path, 'commit', '-q', '-m', 'Work')
  const work = git(committed.path, 'rev-parse', 'HEAD')
  assert.equal(await catchUp(project, committed), false)
  assert.equal(git(committed.path, 'rev-parse', 'HEAD'), work)

  // Its chat sent something meanwhile: Claude may be at work in it.
  const sent = await makeWorktree(project, 'c3')
  assert.equal(await catchUp(project, sent, () => false), false)
  assert.equal(git(sent.path, 'rev-parse', 'HEAD'), sent.at)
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
  assert.equal(await catchUp(local, made), false)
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

/** A branch on the remote a commit past main, as a release branch is: it adds `release.txt`, and its own README if given. */
async function release(name = 'release/2.0', readme?: string): Promise<string> {
  const other = join(dir, `other-${name.replaceAll('/', '-')}`)
  git(dir, 'clone', '-q', remote, other)
  git(other, 'checkout', '-q', '-b', name)
  await writeFile(join(other, 'release.txt'), `${name}\n`)
  if (readme !== undefined) await writeFile(join(other, 'README.md'), readme)
  git(other, 'add', '.')
  git(other, 'commit', '-q', '-m', `Start ${name}`)
  git(other, 'push', '-q', 'origin', name)
  return git(other, 'rev-parse', 'HEAD')
}

test('a workflow moves onto the branch its work builds on, in place, with its changes not committed', async () => {
  const tip = await release()
  const made = await makeWorktree(project, 'm1')
  assert.equal(made.baseName, 'main')
  await catchUp(project, made)
  await writeFile(join(made.path, 'README.md'), 'mine\n')
  await writeFile(join(made.path, 'notes.txt'), 'draft\n')
  const moved = await moveWorktree(project, made.path, 'main', 'release/2.0')
  assert.ok('moved' in moved)
  assert.deepEqual([moved.moved.base, moved.moved.ref, moved.moved.how, moved.moved.at, moved.moved.subject], ['release/2.0', 'origin/release/2.0', 'reset', tip, 'Start release/2.0'])
  assert.equal(await currentBranch(made.path), 'chat/m1')
  assert.equal(await readFile(join(made.path, 'release.txt'), 'utf8'), 'release/2.0\n')
  assert.equal(await readFile(join(made.path, 'README.md'), 'utf8'), 'mine\n')
  assert.equal(await readFile(join(made.path, 'notes.txt'), 'utf8'), 'draft\n')
  // Named again, with the remote before it: it is there already.
  const again = await moveWorktree(project, made.path, 'release/2.0', 'origin/release/2.0')
  assert.ok('moved' in again)
  assert.deepEqual([again.moved.how, again.moved.commits], ['there', 0])
})

test("a workflow's own commits move with it while nothing is pushed; once pushed, it says how to move them by hand", async () => {
  await release()
  const made = await makeWorktree(project, 'm2')
  await writeFile(join(made.path, 'work.txt'), 'work\n')
  git(made.path, 'add', '.')
  git(made.path, 'commit', '-q', '-m', 'Work')
  const moved = await moveWorktree(project, made.path, null, 'release/2.0')
  assert.ok('moved' in moved)
  assert.deepEqual([moved.moved.how, moved.moved.commits, moved.moved.subject], ['rebased', 1, 'Work'])
  assert.equal(git(made.path, 'rev-parse', 'HEAD^'), git(project, 'rev-parse', 'origin/release/2.0'))

  git(made.path, 'push', '-q', '-u', 'origin', 'chat/m2')
  const refused = await moveWorktree(project, made.path, 'release/2.0', 'main')
  assert.ok('refused' in refused)
  assert.match(refused.refused, /pushed already, with 1 commit of its own on origin\/release\/2\.0.*git rebase --onto origin\/main origin\/release\/2\.0/)
  // Moved by hand: on main with only its own commit on top, it is there.
  git(made.path, 'rebase', '-q', '--onto', 'origin/main', 'origin/release/2.0')
  git(made.path, 'push', '-q', '--force-with-lease', 'origin', 'chat/m2')
  const there = await moveWorktree(project, made.path, 'release/2.0', 'main')
  assert.ok('moved' in there)
  assert.deepEqual([there.moved.how, there.moved.commits], ['there', 1])
  // What only release/2.0 has is gone: the worktree is on main.
  assert.equal(await exists(join(made.path, 'release.txt')), false)
})

test('a move that cannot be made is refused, and leaves the worktree as it was', async () => {
  await release('release/2.0', 'theirs\n')
  const made = await makeWorktree(project, 'm3')
  const refusal = async (from: string | null, base: string): Promise<string> => {
    const answered = await moveWorktree(project, made.path, from, base)
    assert.ok('refused' in answered)
    return answered.refused
  }
  assert.match(await refusal(null, 'release/9'), /origin has no branch release\/9/)
  assert.match(await refusal(null, '-x'), /is not a branch name/)
  assert.match(await refusal(null, 'a..b'), /is not a branch name/)
  await writeFile(join(made.path, 'README.md'), 'mine\n')
  assert.match(await refusal(null, 'release/2.0'), /changes not committed cannot come along onto origin\/release\/2\.0 \(error: .*README\.md/)
  git(made.path, 'commit', '-q', '-am', 'Mine')
  const head = git(made.path, 'rev-parse', 'HEAD')
  assert.match(await refusal(null, 'release/2.0'), /its 1 commit conflict with origin\/release\/2\.0 \(README\.md\): it stays on origin\/main/)
  assert.equal(git(made.path, 'rev-parse', 'HEAD'), head)
  // Its files as they were: the shared settings it is furnished with are no change of its own, and untracked where the
  // person's git does not ignore them.
  assert.equal(git(made.path, 'status', '--porcelain', '--untracked-files=no'), '')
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
  const chat = await r.chats.create({ projectPath: project })
  const path = worktreePath(project, chat.id)
  assert.deepEqual([chat.worktree, chat.branch, chat.workdir], [path, `chat/${chat.id}`, path])
  assert.notEqual(chat.workdirId, chat.projectId)
  assert.equal(r.terminal.started[0]!.cwd, path)
  assert.ok((await readFile(r.terminal.started[0]!.script, 'utf8')).includes(`export CI_PROJECT='${project}'`))
  assert.match(JSON.stringify(r.chats.events(chat.id)), /own worktree, on branch chat\//)
})

chatsTest('the few words of its first message name its branch, and archiving puts the worktree away until the chat is opened again', async () => {
  const chat = await r.chats.create({ projectPath: project })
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

chatsTest('many are archived at once: all leave the lists first, their worktrees go after, and one opened again meanwhile keeps its own', async () => {
  const [first, second, changed] = [await r.chats.create({ projectPath: project }), await r.chats.create({ projectPath: project }), await r.chats.create({ projectPath: project })]
  await writeFile(join(changed.worktree!, 'notes.txt'), 'not committed\n')
  const { archived, failed, away } = await r.chats.archiveAll([first.id, 'nope', changed.id, second.id, first.id])
  assert.deepEqual(archived, [first.id, changed.id, second.id])
  assert.deepEqual(failed.map(({ id }) => id), ['nope'])
  assert.deepEqual(r.chats.list(project), [])
  assert.deepEqual(archived.map((id) => r.chats.get(id).status), ['stopped', 'stopped', 'stopped'])
  // Opened again before its turn: its claude has its worktree.
  await r.chats.start(second.id)
  await away
  assert.deepEqual([await exists(first.worktree!), await exists(changed.worktree!), await exists(second.worktree!)], [false, true, true])
  assert.match(JSON.stringify(r.chats.events(first.id)), /worktree is put away/)
  assert.match(JSON.stringify(r.chats.events(changed.id)), /worktree stays: it has changes that are not committed/)
  assert.deepEqual(r.chats.list(project).map(({ id }) => id), [second.id])

  // Opened again while its worktree is being put away: it waits for that, and gets it back.
  const again = await r.chats.archiveAll([second.id])
  await r.chats.start(second.id)
  await again.away
  assert.equal(await currentBranch(second.worktree!), second.branch)
})

chatsTest("a new workflow does not wait for the remote: its worktree catches up after, while nothing was sent in it", async () => {
  const quiet = await r.chats.create({ projectPath: project })
  assert.equal(git(quiet.worktree!, 'log', '-1', '--format=%s'), 'one')
  // Choosing what it builds on waits for the catch-up.
  assert.match(await r.chats.chooseBase(quiet.id, { branch: 'main', why: '' }), /its worktree is on origin\/main already \(\S+ "two"\)/)
  assert.equal(await readFile(join(quiet.worktree!, 'README.md'), 'utf8'), 'two\n')

  const seed = join(dir, 'seed')
  await writeFile(join(seed, 'README.md'), 'three\n')
  git(seed, 'commit', '-q', '-am', 'three')
  git(seed, 'push', '-q', remote, 'main')
  const sent = await r.chats.create({ projectPath: project })
  await r.chats.send(sent.id, 'Fix the toolbar')
  assert.match(await r.chats.chooseBase(sent.id, { branch: 'main', why: '' }), /its worktree now starts from origin\/main as fetched just now \(\S+ "three"\)/)
})

chatsTest('a new workflow left with nothing sent goes with its worktree and branch; one whose worktree has changes stays', async () => {
  const left = await r.chats.create({ projectPath: project })
  assert.equal(await exists(left.worktree!), true)
  assert.equal(await r.chats.discard(left.id), true)
  assert.equal(await exists(left.worktree!), false)
  assert.throws(() => git(project, 'rev-parse', '--verify', '-q', left.branch!))
  assert.equal(r.store.chat(left.id), undefined)

  const touched = await r.chats.create({ projectPath: project })
  await writeFile(join(touched.worktree!, 'README.md'), 'by hand\n')
  assert.equal(await r.chats.discard(touched.id), false)
  assert.equal(await readFile(join(touched.worktree!, 'README.md'), 'utf8'), 'by hand\n')
  assert.match(JSON.stringify(r.chats.events(touched.id)), /worktree has changes: it stays/)
  assert.equal(r.chats.get(touched.id).status, 'stopped')
})

chatsTest('a new workflow hears to choose what it builds on first, and moves its worktree there when it does', async () => {
  await release()
  const chat = await r.chats.create({ projectPath: project })
  assert.deepEqual([chat.base, chat.baseChosen], ['main', false])
  const script = await readFile(r.terminal.started[0]!.script, 'utf8')
  assert.ok(script.includes(`export CI_BASE='main'`))
  assert.ok(script.includes(`export CI_CHOOSE_BASE='1'`))
  assert.match(script, /mcp__hub-link__workflow_base/)
  // The project folder says how to run its app, on a branch the worktree is not on: the app says so.
  await writeFile(join(project, '.claude', 'launch.json'), '{"configurations": []}')
  assert.equal((await r.apps.view(project, chat.id)).error, LAUNCH_ELSEWHERE)

  const told = await r.chats.chooseBase(chat.id, { branch: 'release/2.0', why: 'the 2.0 milestone' })
  assert.match(told, /^This workflow builds on release\/2\.0: its worktree now starts from origin\/release\/2\.0/)
  assert.match(told, /gh pr create --base release\/2\.0/)
  assert.deepEqual([r.chats.get(chat.id).base, r.chats.get(chat.id).baseChosen], ['release/2.0', true])
  assert.equal(await readFile(join(chat.worktree!, 'release.txt'), 'utf8'), 'release/2.0\n')
  assert.match(JSON.stringify(r.chats.events(chat.id)), /Builds on release\/2\.0: the 2\.0 milestone/)
  await assert.rejects(r.chats.chooseBase(chat.id, { branch: 'nope', why: '' }), /origin has no branch nope/)
  await assert.rejects(r.chats.chooseBase(chat.id, { why: 'x' }), /name the branch/)
  // Chosen again, the person hears it changed.
  await r.chats.chooseBase(chat.id, { branch: 'main', why: 'a fix for main' })
  assert.match(JSON.stringify(r.chats.events(chat.id)), /Builds on main, not release\/2\.0: a fix for main/)
  await r.chats.chooseBase(chat.id, { branch: 'release/2.0', why: '' })

  // Put away with nothing of its own, its branch goes too; opened again, it comes back from the branch it builds on,
  // and Claude hears which.
  await r.chats.archive(chat.id)
  assert.throws(() => git(project, 'rev-parse', '--verify', '-q', chat.branch!))
  await r.chats.start(chat.id)
  assert.match(JSON.stringify(r.chats.events(chat.id)), /made anew from release\/2\.0/)
  assert.equal(await readFile(join(chat.worktree!, 'release.txt'), 'utf8'), 'release/2.0\n')
  const again = await readFile(r.terminal.started.at(-1)!.script, 'utf8')
  assert.ok(again.includes(`export CI_BASE='release/2.0'`))
  assert.ok(!again.includes('CI_CHOOSE_BASE'))
})

chatsTest('a project folder that is no repository keeps its chats in the folder itself', async () => {
  const plain = join(dir, 'plain')
  await mkdir(plain)
  const chat = await r.chats.create({ projectPath: plain })
  assert.deepEqual([chat.worktree, chat.branch, chat.workdir, chat.workdirId], [null, null, plain, chat.projectId])
  assert.equal(r.terminal.started[0]!.cwd, plain)
  assert.doesNotMatch(await readFile(r.terminal.started[0]!.script, 'utf8'), /CI_PROJECT|CI_BASE|workflow_base/)
  await assert.rejects(r.chats.chooseBase(chat.id, { branch: 'main', why: '' }), /no worktree of its own to move/)
})
