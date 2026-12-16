import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { UserError } from './chats.ts'
import { cleanPath, fuzzy, ProjectFiles } from './files.ts'

const run = promisify(execFile)

let dir: string
let repo: string
let plain: string
const files = new ProjectFiles()

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ci-files-'))
  repo = join(dir, 'repo')
  plain = join(dir, 'plain')
  const write = async (root: string, path: string, content: string | Uint8Array) => {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), content)
  }
  await write(repo, '.gitignore', 'node_modules/\n*.log\n')
  await write(repo, 'src/app/api.ts', 'export const api = 1\n// TODO: more\n')
  await write(repo, 'src/app/chat-model.ts', 'export class ChatModel {}\n')
  await write(repo, 'src/main.ts', 'import { api } from "./app/api"\n')
  await write(repo, 'README.md', '# Repo\n\nSee the api.\n')
  await write(repo, 'file10.txt', 'ten\n')
  await write(repo, 'file9.txt', 'nine\n')
  await write(repo, 'logo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))
  await write(repo, 'blob.bin', new Uint8Array([1, 2, 0, 3]))
  await write(repo, 'debug.log', 'api noise\n')
  await write(repo, 'node_modules/dep/index.js', 'module.exports = "api"\n')
  await write(dir, 'secret.txt', 'outside\n')
  await symlink(join(dir, 'secret.txt'), join(repo, 'escape.txt'))
  await symlink(join(repo, 'src/app'), join(repo, 'app-link'))
  await run('git', ['init', '-q'], { cwd: repo })
  await run('git', ['add', 'src', 'README.md', '.gitignore'], { cwd: repo })
  await write(plain, 'notes/todo.md', '- write the api\n')
  await write(plain, 'node_modules/x.js', 'api\n')
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('fuzzy matches letters in order, ignoring case, and says where', () => {
  assert.equal(fuzzy('xyz', 'src/app/api.ts'), null)
  assert.deepEqual(fuzzy('API', 'src/app/api.ts')?.positions, [8, 9, 10])
  assert.deepEqual(fuzzy('', 'anything'), { score: 0, positions: [] })
})

test('fuzzy prefers the file name, then letters in a row, then word starts', () => {
  const rank = (query: string, paths: string[]) =>
    paths
      .map((path) => ({ path, score: fuzzy(query, path)?.score ?? -Infinity }))
      .sort((a, b) => b.score - a.score)
      .map((found) => found.path)
  assert.equal(rank('chat', ['src/chat/a.ts', 'web/chat.ts'])[0], 'web/chat.ts')
  assert.equal(rank('cm', ['src/commands.ts', 'src/chat-model.ts'])[0], 'src/chat-model.ts')
  assert.equal(rank('api', ['src/a/p/i.ts', 'src/api.ts'])[0], 'src/api.ts')
})

test('a path is relative to the project, and may not leave it', async () => {
  assert.equal(cleanPath('./src//app/'), 'src/app')
  assert.equal(cleanPath(''), '')
  await assert.rejects(files.resolve(repo, '../secret.txt'), UserError)
  await assert.rejects(files.resolve(repo, '/etc/hosts'), UserError)
  await assert.rejects(files.resolve(repo, 'src/../../secret.txt'), UserError)
  await assert.rejects(files.resolve(repo, 'escape.txt'), /leads outside the project/)
  await assert.rejects(files.resolve(repo, 'missing.ts'), /not there/)
  assert.match(await files.resolve(repo, 'app-link/api.ts'), /src[\\/]app[\\/]api\.ts$/)
})

test('a folder lists its folders first, then its files in natural order, without .git, marking what git ignores', async () => {
  const listing = await files.list(repo, '')
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    ['app-link', 'node_modules', 'src', '.gitignore', 'blob.bin', 'debug.log', 'escape.txt', 'file9.txt', 'file10.txt', 'logo.png', 'README.md'],
  )
  const byName = new Map(listing.entries.map((entry) => [entry.name, entry]))
  assert.equal(byName.get('node_modules')?.ignored, true)
  assert.equal(byName.get('debug.log')?.ignored, true)
  assert.equal(byName.get('src')?.ignored, undefined)
  assert.deepEqual(byName.get('app-link'), { name: 'app-link', kind: 'dir', link: true })
  assert.deepEqual((await files.list(repo, 'src/app')).entries.map((entry) => entry.name), ['api.ts', 'chat-model.ts'])
  await assert.rejects(files.list(repo, 'README.md'), /is a file/)
})

test('a file comes as text, or says it is an image or binary', async () => {
  const text = await files.read(repo, 'src/app/api.ts')
  assert.equal(text.kind, 'text')
  assert.equal(text.text, 'export const api = 1\n// TODO: more\n')
  assert.equal(text.size, 35)
  assert.equal((await files.read(repo, 'logo.png')).kind, 'image')
  assert.equal((await files.read(repo, 'blob.bin')).kind, 'binary')
  assert.equal((await files.read(repo, 'blob.bin')).text, undefined)
  await assert.rejects(files.read(repo, 'src'), /is a folder/)
  const image = await files.raw(repo, 'logo.png')
  assert.equal(image.type, 'image/png')
  await assert.rejects(files.raw(repo, 'src/main.ts'), /not an image/)
})

test('Go to file finds files git does not ignore, the best match first', async () => {
  const found = await files.find(repo, 'api', 10)
  assert.equal(found.files[0]?.path, 'src/app/api.ts')
  assert.ok(!found.files.some((file) => file.path.startsWith('node_modules') || file.path.endsWith('.log')))
  const all = await files.find(repo, '')
  assert.deepEqual(all.files, [])
  assert.ok(all.total >= 8)
})

test('Go to file in a folder that is not a repository walks it, without the heavy folders', async () => {
  assert.deepEqual(await files.files(plain), ['notes/todo.md'])
})

test('search finds lines in files git does not ignore, untracked ones too', async () => {
  const found = await files.grep(repo, 'API')
  const paths = found.matches.map((match) => `${match.path}:${match.line}`).sort()
  assert.deepEqual(paths, ['README.md:3', 'src/app/api.ts:1', 'src/main.ts:1'])
  assert.equal((await files.grep(repo, 'API', { caseSensitive: true })).matches.length, 0)
  assert.deepEqual((await files.grep(repo, 'ten|nine', { regex: true })).matches.map((match) => match.path).sort(), ['file10.txt', 'file9.txt'])
  assert.equal((await files.grep(repo, 'api', { limit: 2 })).truncated, true)
  await assert.rejects(files.grep(repo, '(', { regex: true }), UserError)
})

test('search in a folder that is not a repository reads its files', async () => {
  assert.deepEqual(await files.grep(plain, 'api'), { matches: [{ path: 'notes/todo.md', line: 1, text: '- write the api' }] })
})

test('at a commit, the files are as git has them there, whatever the folder holds now', async () => {
  const root = join(dir, 'history')
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })
  await mkdir(join(root, 'src', 'app'), { recursive: true })
  await writeFile(join(root, 'src', 'app', 'api.ts'), 'export const api = 1\n')
  await writeFile(join(root, 'src', 'main.ts'), 'import "./app/api"\n')
  await writeFile(join(root, 'logo.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))
  await writeFile(join(root, 'blob.bin'), new Uint8Array([1, 2, 0, 3]))
  await git('init', '-q')
  await git('add', '.')
  // A link, as git keeps one (the path it names, mode 120000), put in straight: Windows may not make links on disk.
  await writeFile(join(dir, 'link-target'), 'src/main.ts')
  const target = (await git('hash-object', '-w', join(dir, 'link-target'))).stdout.trim()
  await git('update-index', '--add', '--cacheinfo', `120000,${target},main-link`)
  await git('commit', '-q', '-m', 'one')
  const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
  // The folder moves on: a file changed, one gone, one new.
  await writeFile(join(root, 'src', 'app', 'api.ts'), 'export const api = 2\n')
  await rm(join(root, 'src', 'main.ts'))
  await writeFile(join(root, 'new.ts'), 'export const api = 3\n')

  const top = await files.listAt(root, commit, '')
  assert.deepEqual(top.entries, [
    { name: 'src', kind: 'dir' },
    { name: 'blob.bin', kind: 'file' },
    { name: 'logo.png', kind: 'file' },
    { name: 'main-link', kind: 'file', link: true },
  ])
  assert.deepEqual((await files.listAt(root, commit, 'src/')).entries, [
    { name: 'app', kind: 'dir' },
    { name: 'main.ts', kind: 'file' },
  ])
  await assert.rejects(files.listAt(root, commit, 'src/main.ts'), /is a file/)
  await assert.rejects(files.listAt(root, commit, 'new'), /is not there at/)

  const api = await files.readAt(root, commit, 'src/app/api.ts')
  assert.equal(api.text, 'export const api = 1\n')
  assert.equal(api.size, 21)
  assert.equal((await files.readAt(root, commit, 'src/main.ts')).text, 'import "./app/api"\n')
  assert.equal((await files.readAt(root, commit, 'main-link')).text, 'src/main.ts')
  assert.equal((await files.readAt(root, commit, 'logo.png')).kind, 'image')
  assert.equal((await files.readAt(root, commit, 'blob.bin')).kind, 'binary')
  await assert.rejects(files.readAt(root, commit, 'new.ts'), /is not there at/)
  await assert.rejects(files.readAt(root, commit, 'src'), /is a folder/)
  assert.deepEqual([...(await files.rawAt(root, commit, 'logo.png')).body], [0x89, 0x50, 0x4e, 0x47, 0, 0, 0])

  assert.equal((await files.findAt(root, commit, 'main.ts')).files[0]?.path, 'src/main.ts')
  assert.equal((await files.findAt(root, commit, '')).total, 5)
  const found = await files.grepAt(root, commit, 'api')
  assert.deepEqual(found.matches.map((match) => `${match.path}:${match.line}:${match.text}`).sort(), [
    'src/app/api.ts:1:export const api = 1',
    'src/main.ts:1:import "./app/api"',
  ])

  // Only a whole hash of the project's own commits is read.
  await assert.rejects(files.readAt(root, 'HEAD', 'src/main.ts'), /not a commit/)
  await assert.rejects(files.readAt(root, '0'.repeat(40), 'src/main.ts'), /has no commit/)
  await assert.rejects(files.readAt(root, commit, '../secret.txt'), /outside the project/)
})

test('at a commit, a project in a folder of its repository reads its own folder there', async () => {
  const root = join(dir, 'outer')
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })
  await mkdir(join(root, 'inner', 'src'), { recursive: true })
  await writeFile(join(root, 'inner', 'src', 'a.ts'), 'inner\n')
  await writeFile(join(root, 'top.ts'), 'outer\n')
  await git('init', '-q')
  await git('add', '.')
  await git('commit', '-q', '-m', 'one')
  const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
  const inner = join(root, 'inner')
  assert.deepEqual((await files.listAt(inner, commit, '')).entries, [{ name: 'src', kind: 'dir' }])
  assert.equal((await files.readAt(inner, commit, 'src/a.ts')).text, 'inner\n')
  assert.deepEqual((await files.findAt(inner, commit, 'a')).files.map((file) => file.path), ['src/a.ts'])
  assert.deepEqual((await files.grepAt(inner, commit, 'er')).matches.map((match) => match.path), ['src/a.ts'])
  // Its repository's other files are outside it.
  await assert.rejects(files.readAt(inner, commit, '../top.ts'), /outside the project/)
  await assert.rejects(files.readAt(inner, commit, 'src/../../top.ts'), /outside the project/)
  await assert.rejects(files.listAt(inner, commit, '..'), /outside the project/)
  await assert.rejects(files.rawAt(inner, commit, '../logo.png'), /outside the project/)
})
