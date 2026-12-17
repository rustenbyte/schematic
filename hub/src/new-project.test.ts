import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { UserError } from './chats.ts'
import { failureOf, folderName, NewProjects, problemOf, readProjectRequest, repoOf } from './new-project.ts'
import { scanProjects } from './projects.ts'
import { fakeGh, type Rig, rig } from './testing.ts'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

let r: Rig
let projects: NewProjects
let root: string
/** git's own settings for the test, in place of the person's: who commits, and no signing. */
let gitConfig: string

beforeEach(async () => {
  r = await rig()
  root = r.config.roots[0] as string
  r.config.ghBin = await fakeGh(r.dir)
  projects = new NewProjects(r.config)
  gitConfig = join(r.dir, 'gitconfig')
  await writeFile(gitConfig, '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n')
  process.env.GIT_CONFIG_GLOBAL = gitConfig
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  // GitHub's acme/shop, with a commit.
  const remote = join(r.dir, 'github', 'acme', 'shop.git')
  await mkdir(join(r.dir, 'github', 'acme'), { recursive: true })
  git(r.dir, 'init', '-q', '--bare', '-b', 'main', remote)
  const seed = join(r.dir, 'seed')
  git(r.dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'shop.txt'), 'open\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'Open the shop')
  git(seed, 'push', '-q', remote, 'main')
})

afterEach(async () => {
  delete process.env.GIT_CONFIG_GLOBAL
  delete process.env.GIT_CONFIG_NOSYSTEM
  await r.done()
})

/** What gh was asked, as the stand-in logged it. */
async function ghLog(): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(r.dir, 'gh.log'), 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** The root's folders, hidden ones too: a project half made would show here. */
async function rootFolders(): Promise<string[]> {
  return (await readdir(root)).sort()
}

test("a project's folder name: GitHub's characters, no dot or dash first", () => {
  assert.equal(folderName(' shop '), 'shop')
  assert.equal(folderName('my_app.v2-beta'), 'my_app.v2-beta')
  assert.equal(folderName('.github'), null)
  assert.equal(folderName('-rf'), null)
  assert.equal(folderName('a/b'), null)
  assert.equal(folderName('two words'), null)
  assert.equal(folderName('shop.git'), null)
  assert.equal(folderName(''), null)
  assert.equal(folderName('x'.repeat(101)), null)
})

test('a repository from what the person typed: owner/name or its address', () => {
  assert.equal(repoOf('acme/shop'), 'acme/shop')
  assert.equal(repoOf(' acme/shop.git '), 'acme/shop')
  assert.equal(repoOf('https://github.com/acme/shop'), 'acme/shop')
  assert.equal(repoOf('https://github.com/acme/shop.git'), 'acme/shop')
  assert.equal(repoOf('git@github.com:acme/shop.git'), 'acme/shop')
  assert.equal(repoOf('https://gitlab.com/acme/shop'), null)
  assert.equal(repoOf('acme'), null)
  assert.equal(repoOf('-acme/shop'), null)
  assert.equal(repoOf('acme/.github'), null)
  assert.equal(repoOf('acme/shop/issues'), null)
})

test('a request to make a project is checked', () => {
  assert.deepEqual(readProjectRequest({ from: 'github', repo: 'https://github.com/acme/shop' }), { from: 'github', repo: 'acme/shop', root: 0 })
  assert.deepEqual(readProjectRequest({ from: 'new', name: 'notes', description: ' My\n  notes ', github: true, root: 1 }), {
    from: 'new',
    name: 'notes',
    description: 'My notes',
    github: true,
    root: 1,
  })
  assert.deepEqual(readProjectRequest({ from: 'new', name: 'notes' }), { from: 'new', name: 'notes', description: '', github: false, root: 0 })
  assert.throws(() => readProjectRequest({ from: 'new', name: '../up' }), UserError)
  assert.throws(() => readProjectRequest({ from: 'new', name: 'notes', description: 'x'.repeat(351) }), /350/)
  assert.throws(() => readProjectRequest({ from: 'github', repo: 'nope' }), /owner\/name/)
  assert.throws(() => readProjectRequest({ from: 'github', repo: 'acme/shop', root: -1 }), /root/)
  assert.throws(() => readProjectRequest({ from: 'gitlab' }), /github or new/)
})

test('what git and gh say, in a line', () => {
  assert.equal(problemOf("Cloning into 'x'...\nfatal: repository not found\n"), 'repository not found')
  assert.equal(problemOf("GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)\n"), "GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)")
  assert.equal(problemOf('something\nwent wrong\n'), 'went wrong')
  assert.equal(failureOf('gh', 'HTTP 401: Bad credentials\n'), 'gh: HTTP 401: Bad credentials')
  assert.match(failureOf('git', 'Author identity unknown\n\n*** Please tell me who you are.\nfatal: unable to auto-detect email address\n'), /git config --global user.name/)
})

test('the roots a project may go in, home as ~', () => {
  r.config.roots = [join(homedir(), 'dev', 'projects'), join(homedir(), 'devices'), homedir()]
  assert.deepEqual(
    projects.roots().map((place) => place.label),
    [join('~', 'dev', 'projects'), `~${join(homedir(), 'devices').slice(homedir().length)}`, '~'],
  )
  r.config.roots = [`${homedir()}2`]
  assert.deepEqual(projects.roots(), [{ path: `${homedir()}2`, label: `${homedir()}2` }])
})

test("the person's repositories on GitHub, pushed to last first", async () => {
  assert.deepEqual(await projects.repositories(), [
    { name: 'acme/shop', description: 'The shop', private: true, archived: false, pushedAt: '2026-12-01T10:00:00Z' },
    { name: 'me/notes', description: '', private: false, archived: true, pushedAt: null },
  ])
  assert.match(String((await ghLog())[0]?.path), /sort=pushed/)
})

test('a repository on GitHub is cloned into the root, whole, under its own name', async () => {
  const path = await projects.make({ from: 'github', repo: 'acme/shop', root: 0 })
  assert.equal(path, join(root, 'shop'))
  assert.equal(await readFile(join(path, 'shop.txt'), 'utf8'), 'open\n')
  assert.deepEqual(await rootFolders(), ['alpha', 'shop'])
  const found = await scanProjects(r.config.roots, [])
  assert.deepEqual(
    found.map((project) => [project.name, project.branch]),
    [
      ['alpha', null],
      ['shop', 'main'],
    ],
  )
  // It was cloned into a hidden folder beside its place, which the projects pass by.
  const clone = (await ghLog()).find((entry) => entry.kind === 'clone')
  assert.match(String(clone?.to), /[/\\]\.shop\.[0-9a-f]{8}\.new$/)
})

test('a clone that fails leaves nothing behind, and says why', async () => {
  await assert.rejects(projects.make({ from: 'github', repo: 'acme/nothing', root: 0 }), /gh: GraphQL: Could not resolve to a Repository with the name 'acme\/nothing'/)
  assert.deepEqual(await rootFolders(), ['alpha'])
})

test('a folder there already is refused before anything is asked of GitHub', async () => {
  await mkdir(join(root, 'shop'))
  await assert.rejects(projects.make({ from: 'github', repo: 'acme/shop', root: 0 }), /there is a folder .*shop already/)
  assert.deepEqual(await ghLog(), [])
  await assert.rejects(projects.make({ from: 'new', name: 'alpha', description: '', github: false, root: 0 }), /alpha already/)
  await assert.rejects(projects.make({ from: 'new', name: 'beta', description: '', github: false, root: 3 }), /no such folder/)
})

test('a project from scratch: a README committed on main, on GitHub only when asked', async () => {
  const path = await projects.make({ from: 'new', name: 'notes', description: 'Things to remember', github: false, root: 0 })
  assert.equal(path, join(root, 'notes'))
  assert.equal(await readFile(join(path, 'README.md'), 'utf8'), '# notes\n\nThings to remember\n')
  assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'main')
  assert.equal(git(path, 'log', '--format=%s'), 'Start notes')
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.equal(git(path, 'remote'), '')
  assert.deepEqual(await ghLog(), [])
  assert.deepEqual(await rootFolders(), ['alpha', 'notes'])
})

test("a project from scratch starts on the person's own first branch", async () => {
  await writeFile(gitConfig, '[init]\n\tdefaultBranch = trunk\n', { flag: 'a' })
  const path = await projects.make({ from: 'new', name: 'notes', description: '', github: false, root: 0 })
  assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'trunk')
  assert.equal(await readFile(join(path, 'README.md'), 'utf8'), '# notes\n')
})

test('a project from scratch on GitHub: a private repository, pushed to, its default branch known', async () => {
  const path = await projects.make({ from: 'new', name: 'notes', description: 'Things to remember', github: true, root: 0 })
  const create = (await ghLog()).find((entry) => entry.kind === 'create')
  assert.deepEqual({ ...create, source: undefined }, { kind: 'create', name: 'notes', private: true, source: undefined, remote: 'origin', push: true, description: 'Things to remember' })
  assert.equal(git(path, 'rev-parse', 'HEAD'), git(join(r.dir, 'github', 'me', 'notes.git'), 'rev-parse', 'main'))
  assert.equal(git(path, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'), 'origin/main')
  assert.equal(git(path, 'rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main')
})

test('a project from scratch that GitHub refuses leaves nothing behind', async () => {
  await mkdir(join(r.dir, 'github', 'me', 'notes.git'), { recursive: true })
  await assert.rejects(projects.make({ from: 'new', name: 'notes', description: '', github: true, root: 0 }), /gh: GraphQL: Name already exists on this account/)
  assert.deepEqual(await rootFolders(), ['alpha'])
})

test('without gh, GitHub is off: no list, no clone, no repository made there', async () => {
  r.config.ghBin = ''
  assert.match(projects.githubOff() ?? '', /set ghBin/)
  await assert.rejects(projects.repositories(), /set ghBin/)
  await assert.rejects(projects.make({ from: 'github', repo: 'acme/shop', root: 0 }), /set ghBin/)
  await assert.rejects(projects.make({ from: 'new', name: 'notes', description: '', github: true, root: 0 }), /set ghBin/)
  await projects.make({ from: 'new', name: 'notes', description: '', github: false, root: 0 })
  assert.deepEqual(await rootFolders(), ['alpha', 'notes'])
})

test('one folder is made once at a time', async () => {
  const first = projects.make({ from: 'github', repo: 'acme/shop', root: 0 })
  await assert.rejects(projects.make({ from: 'github', repo: 'acme/shop', root: 0 }), /being made already/)
  await first
})

test('with no roots, the person is told where projects go', async () => {
  r.config.roots = []
  await assert.rejects(projects.make({ from: 'new', name: 'notes', description: '', github: false, root: 0 }), /add one to roots/)
})
