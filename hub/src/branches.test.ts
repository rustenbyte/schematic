import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { listBranches, localName, parseBranches, switchBranch, trackOf } from './branches.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

let dir: string
/** A clone on main, with a branch of its own; the remote has a release branch, and main moved on after the clone. */
let project: string
let remote: string
let seed: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ci-branches-')))
  remote = join(dir, 'remote.git')
  seed = join(dir, 'seed')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'README.md'), 'one\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'one')
  git(seed, 'push', '-q', remote, 'main')
  git(seed, 'switch', '-q', '-c', 'release/2.0')
  await writeFile(join(seed, 'RELEASE.md'), '2.0\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'release two')
  git(seed, 'push', '-q', remote, 'release/2.0')
  project = join(dir, 'project')
  git(dir, 'clone', '-q', remote, project)
  git(project, 'branch', '-q', 'feature', 'main')
  git(seed, 'switch', '-q', 'main')
  await writeFile(join(seed, 'README.md'), 'two\n')
  git(seed, 'commit', '-q', '-am', 'two')
  git(seed, 'push', '-q', remote, 'main')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

test("git's tracking of a branch: how far ahead and behind", () => {
  assert.deepEqual(trackOf('ahead 2, behind 3'), { ahead: 2, behind: 3 })
  assert.deepEqual(trackOf('behind 1'), { behind: 1 })
  assert.deepEqual(trackOf('gone'), {})
  assert.deepEqual(trackOf(''), {})
})

test("the branches git prints: the folder's own and the remotes', never a remote's HEAD", () => {
  const printed = [
    ['refs/heads/main', 'a'.repeat(40), '1700000000', 'behind 2', 'Two: a subject'].join('\0'),
    ['refs/remotes/origin/HEAD', 'b'.repeat(40), '1700000000', '', 'two'].join('\0'),
    ['refs/remotes/origin/release/2.0', 'c'.repeat(40), '1600000000', '', 'release two'].join('\0'),
    '',
  ].join('\n')
  assert.deepEqual(parseBranches(printed), [
    { name: 'main', ref: 'refs/heads/main', remote: null, sha: 'a'.repeat(40), date: 1_700_000_000_000, subject: 'Two: a subject', behind: 2 },
    { name: 'origin/release/2.0', ref: 'refs/remotes/origin/release/2.0', remote: 'origin', sha: 'c'.repeat(40), date: 1_600_000_000_000, subject: 'release two' },
  ])
  assert.equal(localName({ name: 'origin/release/2.0', remote: 'origin' }), 'release/2.0')
  assert.equal(localName({ name: 'feature', remote: null }), 'feature')
})

test("the list has the folder's own branches first, then the remotes', with what is checked out", async () => {
  const list = await listBranches(project)
  assert.equal(list.current, 'main')
  assert.equal(list.head, git(project, 'rev-parse', 'HEAD'))
  assert.deepEqual(
    list.branches.map((branch) => branch.remote === null),
    [true, true, false, false],
  )
  assert.deepEqual(list.branches.filter((branch) => branch.remote === null).map((branch) => branch.name).sort(), ['feature', 'main'])
  assert.deepEqual(list.branches.filter((branch) => branch.remote !== null).map((branch) => branch.name).sort(), ['origin/main', 'origin/release/2.0'])
  const release = list.branches.find((branch) => branch.name === 'origin/release/2.0')
  assert.equal(release?.sha, git(project, 'rev-parse', 'origin/release/2.0'))
  assert.equal(release?.subject, 'release two')
  // Not fetched: main is level with origin/main as it was at the clone.
  assert.equal(list.branches.find((branch) => branch.name === 'main')?.behind, undefined)
})

test('fetching first brings what the remote has now, and says why where it cannot', async () => {
  const fetched = await listBranches(project, { fetch: true })
  assert.equal(fetched.fetchError, undefined)
  assert.equal(fetched.branches.find((branch) => branch.name === 'main')?.behind, 1)
  assert.equal(fetched.branches.find((branch) => branch.name === 'origin/main')?.sha, git(seed, 'rev-parse', 'main'))
  git(project, 'remote', 'set-url', 'origin', join(dir, 'gone.git'))
  const offline = await listBranches(project, { fetch: true })
  assert.ok(offline.fetchError !== undefined && offline.fetchError.length > 0)
  assert.ok(offline.branches.some((branch) => branch.name === 'origin/release/2.0'))
})

test("a remote's branch is checked out as the folder's own of that name, which follows it", async () => {
  assert.deepEqual(await switchBranch(project, 'refs/remotes/origin/release/2.0'), { branch: 'release/2.0', created: true })
  assert.equal(git(project, 'symbolic-ref', '--short', 'HEAD'), 'release/2.0')
  assert.equal(git(project, 'rev-parse', '--abbrev-ref', 'release/2.0@{upstream}'), 'origin/release/2.0')
  assert.deepEqual(await switchBranch(project, 'refs/heads/feature'), { branch: 'feature', created: false })
  assert.equal(git(project, 'symbolic-ref', '--short', 'HEAD'), 'feature')
  // A remote's branch whose name the folder has already goes to the folder's own.
  assert.deepEqual(await switchBranch(project, 'refs/remotes/origin/release/2.0'), { branch: 'release/2.0', created: false })
})

test('the folder is not switched with changes not committed, nor to a branch it does not have', async () => {
  await writeFile(join(project, 'README.md'), 'mine\n')
  await assert.rejects(switchBranch(project, 'refs/heads/feature'), /changes not committed \(one file\)/)
  assert.equal(git(project, 'symbolic-ref', '--short', 'HEAD'), 'main')
  git(project, 'checkout', '-q', '--', 'README.md')
  // Files git does not track stay as they are.
  await writeFile(join(project, 'notes.txt'), 'mine\n')
  await switchBranch(project, 'refs/heads/feature')
  assert.equal(git(project, 'symbolic-ref', '--short', 'HEAD'), 'feature')
  await assert.rejects(switchBranch(project, 'refs/heads/nope'), /has no branch nope/)
  await assert.rejects(switchBranch(project, '--orphan'), /has no branch/)
})
