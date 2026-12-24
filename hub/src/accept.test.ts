import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Acceptance, conflictsWith, focusOf, parseNameStatus, parseNumstat } from './accept.ts'
import type { ChatView } from './chats.ts'
import { serveLink } from './link.ts'
import { Live } from './live.ts'
import { fakePullGh, fakeSchematic, linkOf, type Rig, rig } from './testing.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

let dir: string
let remote: string
/** The project's own folder, on main: a clone whose origin is "on GitHub" and is the bare remote on disk. */
let project: string
let r: Rig
let chat: ChatView
let worktree: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ci-accept-')))
  remote = join(dir, 'remote.git')
  const seed = join(dir, 'seed')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'README.md'), 'shop\n')
  await writeFile(join(seed, 'cart.py'), 'def total():\n    return 0\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'one')
  git(seed, 'push', '-q', remote, 'main')
  const roots = join(dir, 'projects')
  project = join(roots, 'shop')
  git(dir, 'clone', '-q', remote, project)
  // GitHub's address, which git reads as the remote on disk.
  git(project, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git')
  git(project, 'config', `url.${remote}.insteadOf`, 'https://github.com/acme/shop.git')
  r = await rig({ worktrees: true, roots: [roots], ghBin: await fakePullGh(dir, remote) })
  chat = await r.chats.create({ projectPath: project, title: 'Passkeys' })
  worktree = chat.worktree as string
  // Claude's work: a commit, pushed, and its pull request.
  await writeFile(join(worktree, 'passkeys.py'), 'def sign_in():\n    return True\n')
  await writeFile(join(worktree, 'cart.py'), 'def total():\n    return 1\n')
  git(worktree, 'add', '.')
  git(worktree, 'commit', '-q', '-m', 'Sign in with a passkey')
  git(worktree, 'push', '-q', '-u', 'origin', chat.branch as string)
  await pulls([{ number: 7, branch: chat.branch, into: 'main', title: 'Sign in with a passkey', checks: 'SUCCESS' }])
})

afterEach(async () => {
  await r.done()
  // A merge reads GitHub again in the background: the stand-in may still be writing its log.
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const pulls = (list: unknown[]) => writeFile(join(dir, 'pulls.json'), JSON.stringify(list))
const events = (type: string) => r.store.events(chat.id).filter((event) => event.type === type)
const present = (more: Record<string, unknown> = {}) => r.acceptance.present(chat.id, { title: 'Sign in with a passkey', summary: 'Adds **passkeys**.', ...more })

/** The work's map is drawn once its comparison is done: here at once, with schematic off. */
async function mapped(): Promise<Record<string, unknown>> {
  for (let tries = 0; tries < 50 && events('work.map').length === 0; tries++) await new Promise((done) => setTimeout(done, 20))
  return events('work.map').at(-1)?.data ?? {}
}

test('git says which files a branch changed, and by how many lines', () => {
  assert.deepEqual(parseNameStatus('M\0cart.py\0A\0passkeys.py\0R087\0old.py\0new.py\0D\0gone.py\0'), [
    { path: 'cart.py', status: 'modified' },
    { path: 'passkeys.py', status: 'added' },
    { path: 'new.py', from: 'old.py', status: 'renamed' },
    { path: 'gone.py', status: 'deleted' },
  ])
  const counts = parseNumstat('1\t1\tcart.py\0' + '2\t0\tpasskeys.py\0' + '3\t1\t\0old.py\0new.py\0' + '-\t-\tlogo.png\0')
  assert.deepEqual(counts.get('cart.py'), { added: 1, removed: 1 })
  assert.deepEqual(counts.get('new.py'), { added: 3, removed: 1 })
  assert.deepEqual(counts.get('logo.png'), { added: null, removed: null })
})

test('a work is first shown on the deepest sheet that holds all of its changes', () => {
  const sheet = (id: string, parent: string | null, status: 'same' | 'changed' | 'added' = 'same', changes = 0) => ({ id, title: id, parent, status, changes })
  const all = [sheet('*', null, 'changed', 1), sheet('hub', '*', 'changed', 2), sheet('hub.src', 'hub', 'changed', 2), sheet('web', '*'), sheet('web.app', 'web')]
  assert.equal(focusOf({ top: '*', sheets: all }), 'hub.src')
  const apart = all.map((found) => (found.id === 'web.app' ? sheet('web.app', 'web', 'added', 1) : found))
  assert.equal(focusOf({ top: '*', sheets: apart }), '*')
  assert.equal(focusOf({ top: '*', sheets: all.map((found) => ({ ...found, status: 'same' as const, changes: 0 })) }), '*')
  // A sheet whose folder stayed the same holds a changed one: the path goes through it.
  const quiet = [sheet('*', null), sheet('hub', '*'), sheet('hub.src', 'hub', 'changed', 1), sheet('hub.tests', 'hub', 'changed', 1)]
  assert.equal(focusOf({ top: '*', sheets: quiet }), 'hub')
})

test('work that is not whole is refused, saying what to do first', async () => {
  await assert.rejects(present({ title: ' ' }), /give the work a title/)
  await assert.rejects(present({ summary: '' }), /give a summary/)

  await writeFile(join(worktree, 'notes.txt'), 'draft\n')
  await assert.rejects(present(), /changes that are not committed \(notes\.txt\)/)
  git(worktree, 'add', '.')
  git(worktree, 'commit', '-q', '-m', 'Notes')
  await assert.rejects(present(), /is not at the commit checked out here.*push it/)
  git(worktree, 'push', '-q', 'origin', chat.branch as string)

  await pulls([])
  await assert.rejects(present(), /has no open pull request: open one into main \(`gh pr create --base main`\)/)
  await pulls([{ number: 7, branch: chat.branch, into: 'release/1', title: 'Passkeys' }])
  await assert.rejects(present(), /#7 goes into release\/1, but this workflow builds on main: point it there \(`gh pr edit 7 --base main`\)/)
  await pulls([{ number: 7, branch: chat.branch, into: 'main', title: 'Passkeys' }])
  assert.match(await present(), /pull request #7/)

  git(worktree, 'checkout', '-q', '-b', 'chat/empty', 'origin/main')
  git(worktree, 'push', '-q', 'origin', 'chat/empty')
  await pulls([{ number: 8, branch: 'chat/empty', into: 'main', title: 'Nothing' }])
  await assert.rejects(present(), /nothing to accept/)
  git(worktree, 'checkout', '-q', '-b', 'chat/unpushed')
  await assert.rejects(present(), /chat\/unpushed is not pushed/)

  const plain = await r.chats.create({ projectPath: join(r.dir, 'projects', 'alpha') })
  await assert.rejects(r.acceptance.present(plain.id, { title: 'x', summary: 'y' }), /no branch of its own to accept/)
})

test('presented work is a card in the chat, which waits for the person', async () => {
  const told = await r.acceptance.present(chat.id, { title: 'Sign in with a passkey', summary: 'Adds **passkeys**.', toolUseId: 'toolu_1' })
  assert.match(told, /Put to the person as pull request #7 \(https:\/\/github\.com\/acme\/shop\/pull\/7\): 1 commit, 2 files/)
  assert.match(told, /Never merge it yourself/)
  const [ready] = events('work.ready')
  const data = ready?.data as Record<string, unknown>
  assert.equal(data.toolUseId, 'toolu_1')
  assert.equal(data.summary, 'Adds **passkeys**.')
  assert.equal(data.branch, chat.branch)
  assert.equal(data.into, 'main')
  assert.equal(data.head, git(worktree, 'rev-parse', 'HEAD'))
  assert.equal(data.base, git(project, 'rev-parse', 'origin/main'))
  assert.deepEqual(data.pull, { number: 7, url: 'https://github.com/acme/shop/pull/7', title: 'Sign in with a passkey' })
  assert.deepEqual((data.commits as { subject: string }[]).map((commit) => commit.subject), ['Sign in with a passkey'])
  assert.deepEqual(data.files, [
    { path: 'cart.py', status: 'modified', added: 1, removed: 1 },
    { path: 'passkeys.py', status: 'added', added: 2, removed: 0 },
  ])
  const review = r.chats.get(chat.id).review
  assert.equal(review?.title, 'Sign in with a passkey')
  assert.equal(review?.workId, data.workId)
  // schematic is off in the rig: the card says why there is no map.
  assert.match(String((await mapped()).error), /schematic is turned off/)

  // Presented again: the card before stands aside.
  const again = await present()
  assert.match(again, /#7/)
  assert.deepEqual(events('work.superseded').map((event) => event.data.workId), [data.workId])
  assert.notEqual(r.chats.get(chat.id).review?.workId, data.workId)
  await assert.rejects(r.acceptance.accept(chat.id, String(data.workId)), /presented this work again/)
})

test('the map compares main with the branch, and opens where the change is', async () => {
  r.config.schematicBin = await fakeSchematic(dir)
  await present()
  const workId = r.chats.get(chat.id).review?.workId
  const head = git(worktree, 'rev-parse', 'HEAD')
  const base = git(project, 'rev-parse', 'origin/main')
  assert.deepEqual(await mapped(), {
    workId,
    base,
    head,
    top: 'shop',
    focus: 'shop.cart',
    sheets: [
      { id: 'shop', title: 'shop', parent: null, status: 'changed', changes: 1 },
      { id: 'shop.cart', title: 'cart', parent: 'shop', status: 'changed', changes: 2 },
    ],
  })
  assert.deepEqual((await readFile(join(dir, 'scans.log'), 'utf8')).trim().split('\n'), [base, head])
  assert.equal(r.store.work(workId as string)?.map, 'done')
})

test('accepting merges the pull request at the commit presented, and brings the project folder up to it', async () => {
  await present()
  const workId = r.chats.get(chat.id).review?.workId as string
  const status = await r.acceptance.status(chat.id, workId)
  assert.deepEqual(status, { state: 'open', checks: 'passing', mergeable: 'yes', draft: false, moved: false })

  await r.acceptance.accept(chat.id, workId)
  const merged = git(remote, 'rev-parse', 'refs/heads/main')
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'Merge pull request #7')
  const [accepted] = events('work.accepted')
  assert.deepEqual(accepted?.data, { workId, merged, deleted: true, checkout: { updated: true, head: merged } })
  // The branch is off the remote; the project's own folder is at the merge.
  assert.equal(git(remote, 'branch', '--list', chat.branch as string), '')
  assert.equal(git(project, 'rev-parse', 'HEAD'), merged)
  assert.equal(await readFile(join(project, 'passkeys.py'), 'utf8'), 'def sign_in():\n    return True\n')
  assert.equal(r.chats.get(chat.id).review, null)
  await assert.rejects(r.acceptance.accept(chat.id, workId), /accepted already/)
  const log = (await readFile(join(dir, 'gh.log'), 'utf8')).trim().split('\n').map((entry) => JSON.parse(entry) as Record<string, unknown>)
  assert.deepEqual(log.find((entry) => entry.kind === 'rest'), { kind: 'rest', method: 'PUT', path: 'repos/acme/shop/pulls/7/merge', sha: git(worktree, 'rev-parse', 'HEAD'), merge_method: 'merge' })
})

test('accepting schematic’s own work brings what the hub runs up to it; another project’s stops at its folder', async () => {
  const ran: string[] = []
  const live = new Live(r.store, r.chats, { repo: project, supervised: false, restart: () => undefined, run: async (program, args) => void ran.push(`${program} ${args.join(' ')}`) })
  await live.open()
  // Its web app was built from main as it was; the work changes no part of it.
  r.store.set('live.web', git(project, 'rev-parse', 'HEAD'))
  const acceptance = new Acceptance(r.store, r.chats, r.github, r.maps, live)
  await present()
  const workId = r.chats.get(chat.id).review?.workId as string
  await acceptance.accept(chat.id, workId)
  for (let tries = 0; tries < 50 && events('work.live').length === 0; tries++) await new Promise((done) => setTimeout(done, 20))
  const merged = git(remote, 'rev-parse', 'refs/heads/main')
  assert.deepEqual(events('work.live').map((event) => event.data), [{ workId, state: 'live', built: false, head: merged }])
  assert.deepEqual(ran, [])

  // The same work of a folder the hub does not run from: nothing more than the folder.
  assert.equal(new Live(r.store, r.chats, { repo: dir, supervised: false, restart: () => undefined }).owns(project), false)
})

test('a branch that moved after it was presented is not merged', async () => {
  await present()
  const workId = r.chats.get(chat.id).review?.workId as string
  await writeFile(join(worktree, 'later.py'), 'x = 1\n')
  git(worktree, 'add', '.')
  git(worktree, 'commit', '-q', '-m', 'Later')
  git(worktree, 'push', '-q', 'origin', chat.branch as string)
  assert.equal((await r.acceptance.status(chat.id, workId)).moved, true)
  const before = git(remote, 'rev-parse', 'refs/heads/main')
  await assert.rejects(r.acceptance.accept(chat.id, workId), /moved since it was presented/)
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), before)
  assert.match(String(events('work.failed')[0]?.data.error), /moved/)
  assert.equal(r.chats.get(chat.id).review?.workId, workId)
})

test('a draft is marked ready, and a project folder on another branch is left as it is', async () => {
  await pulls([{ number: 7, branch: chat.branch, into: 'main', title: 'Passkeys', draft: true }])
  git(project, 'checkout', '-q', '-b', 'experiment')
  await present()
  const workId = r.chats.get(chat.id).review?.workId as string
  await r.acceptance.accept(chat.id, workId)
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'Merge pull request #7')
  assert.deepEqual(events('work.accepted')[0]?.data.checkout, { updated: false, reason: 'it is on experiment, not main' })
  assert.match(await readFile(join(dir, 'gh.log'), 'utf8'), /"kind":"ready","id":"PR_7"/)
})

/** Another's work goes into main on GitHub: the cart as they changed it. */
async function mainMoves(cart: string): Promise<void> {
  const other = await mkdtemp(join(dir, 'other-'))
  git(dir, 'clone', '-q', remote, other)
  await writeFile(join(other, 'cart.py'), cart)
  git(other, 'commit', '-q', '-am', 'The cart, by another')
  git(other, 'push', '-q', 'origin', 'main')
}

const connect = (id: string) => r.chats.receive(id, [{ type: 'hello', sessionId: r.chats.get(id).sessionId, state: { status: 'idle' } }])
const conflicting = () => pulls([{ number: 7, branch: chat.branch, into: 'main', title: 'Passkeys', checks: 'SUCCESS', mergeable: 'CONFLICTING' }])

test('git says in which files a commit conflicts with a branch, and nothing where it cannot tell', async () => {
  const head = git(worktree, 'rev-parse', 'HEAD')
  assert.deepEqual(await conflictsWith(project, 'origin/main', head), [])
  await mainMoves('def total():\n    return 2\n')
  git(project, 'fetch', '-q', 'origin')
  assert.deepEqual(await conflictsWith(project, 'origin/main', head), ['cart.py'])
  assert.equal(await conflictsWith(project, 'origin/none', head), null)
})

test('work that conflicts with main is not put to the person: Claude hears to merge main in first', async () => {
  await mainMoves('def total():\n    return 2\n')
  await assert.rejects(present(), /conflicts with main, which moved on \(cart\.py\)\. Merge main in \(`git fetch origin main && git merge origin\/main`\).*without asking the person/)
  assert.equal(r.chats.get(chat.id).review, null)

  assert.throws(() => git(worktree, 'merge', '-q', 'origin/main'))
  await writeFile(join(worktree, 'cart.py'), 'def total():\n    return 3\n')
  git(worktree, 'commit', '-q', '-am', 'Merge main')
  git(worktree, 'push', '-q', 'origin', chat.branch as string)
  assert.match(await present(), /pull request #7/)
})

test('accepting one work sends back another that conflicts with it now, to its Claude, without the person', async () => {
  connect(chat.id)
  await present()
  const workId = r.chats.get(chat.id).review?.workId
  const other = await r.chats.create({ projectPath: project, title: 'The cart' })
  const cart = other.worktree as string
  await writeFile(join(cart, 'cart.py'), 'def total():\n    return 2\n')
  git(cart, 'commit', '-q', '-am', 'Count the cart')
  git(cart, 'push', '-q', '-u', 'origin', other.branch as string)
  await pulls([
    { number: 7, branch: chat.branch, into: 'main', title: 'Passkeys', mergeable: 'CONFLICTING' },
    { number: 8, branch: other.branch, into: 'main', title: 'Count the cart' },
  ])
  await r.acceptance.present(other.id, { title: 'Count the cart', summary: 'Counts it.' })
  await r.acceptance.look()
  assert.equal(r.chats.get(chat.id).review?.workId, workId, 'nothing conflicts before the other goes in')

  await r.acceptance.accept(other.id, r.chats.get(other.id).review?.workId as string)
  for (let tries = 0; tries < 100 && r.terminal.typed.length === 0; tries++) await new Promise((done) => setTimeout(done, 20))
  assert.equal(r.chats.get(chat.id).review, null)
  const [returned] = events('work.returned')
  assert.equal(returned?.data.workId, workId)
  assert.deepEqual(returned?.data.conflicts, ['cart.py'])
  const { name, text } = r.terminal.typed.at(-1) as { name: string; text: string }
  assert.equal(name, `ci-${chat.id}`)
  assert.match(text, /^From schematic, not the person, who has not answered yet: pull request #7 conflicts with main, which moved on since you presented it \(cart\.py\)\. Merge main in/)
  // Once: the next look finds nothing waiting.
  await r.acceptance.look()
  assert.equal(events('work.returned').length, 1)
})

test('work that conflicts stays as it is while its workflow is at work, a chain sees to it, or GitHub says otherwise', async () => {
  connect(chat.id)
  await present()
  await mainMoves('def total():\n    return 2\n')
  const waits = async (why: string) => {
    await r.acceptance.look()
    assert.equal(events('work.returned').length, 0, why)
    assert.notEqual(r.chats.get(chat.id).review, null, why)
  }
  await waits('GitHub can merge it')
  await pulls([{ number: 7, branch: chat.branch, into: 'main', title: 'Passkeys', state: 'CLOSED', mergeable: 'CONFLICTING' }])
  await waits('it was closed on GitHub')
  await conflicting()
  r.acceptance.seenTo = () => true
  await waits('a chain sees to it')
  r.acceptance.seenTo = () => false
  r.chats.receive(chat.id, [{ type: 'state', status: 'busy' }])
  assert.equal(r.chats.get(chat.id).status, 'busy')
  await waits('Claude is at work')
  r.chats.receive(chat.id, [{ type: 'state', status: 'idle' }])
  await r.acceptance.look()
  assert.deepEqual(events('work.returned').map((event) => event.data.conflicts), [['cart.py']])
})

test('a stopped workflow is started again to resolve its conflicts; an archived one is left', async () => {
  await present()
  await conflicting()
  await mainMoves('def total():\n    return 2\n')
  await r.chats.archive(chat.id)
  await r.acceptance.look()
  assert.equal(events('work.returned').length, 0)
  r.store.updateChat(chat.id, { archived: false })
  assert.equal(r.chats.get(chat.id).status, 'stopped')
  await r.acceptance.look()
  assert.equal(events('work.returned').length, 1)
  assert.equal(r.chats.get(chat.id).status, 'starting')
  assert.match(r.chats.get(chat.id).queue[0] ?? '', /pull request #7 conflicts with main/)
})

test('sending work back types the note into the chat, as the person’s message', async () => {
  r.chats.receive(chat.id, [{ type: 'hello', sessionId: chat.sessionId, state: { status: 'idle' } }])
  await present()
  const workId = r.chats.get(chat.id).review?.workId as string
  await assert.rejects(r.acceptance.sendBack(chat.id, workId, '  '), /what to change/)
  await r.acceptance.sendBack(chat.id, workId, 'Keep the password sign-in too.')
  assert.deepEqual(r.terminal.typed.at(-1), { name: `ci-${chat.id}`, text: 'Not accepted yet: Keep the password sign-in too.' })
  assert.deepEqual(events('work.returned')[0]?.data, { workId, note: 'Keep the password sign-in too.' })
  assert.equal(r.chats.get(chat.id).review, null)
  await assert.rejects(r.acceptance.accept(chat.id, workId), /sent back/)
})

test('the plugin puts work to the person over the link, and hears why it was refused', async () => {
  const link: Server = await serveLink(r.chats, r.surfaces, r.acceptance)
  try {
    const secret = r.store.chat(chat.id)?.secret as string
    const post = (body: unknown) =>
      new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
        const sent = request(
          { ...linkOf(r.chats.socketPath), method: 'POST', path: `/link/${chat.id}/work`, headers: { 'content-type': 'application/json', 'x-ci-secret': secret } },
          (response) => {
            let text = ''
            response.on('data', (chunk) => (text += chunk))
            response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }))
          },
        )
        sent.on('error', reject)
        sent.end(JSON.stringify(body))
      })
    const refused = await post({ title: 'Passkeys' })
    assert.equal(refused.status, 400)
    assert.match(String(refused.body.error), /give a summary/)
    const put = await post({ title: 'Passkeys', summary: 'Adds passkeys.', toolUseId: 'toolu_9' })
    assert.equal(put.status, 200)
    assert.match(String(put.body.text), /pull request #7/)
  } finally {
    link.closeAllConnections()
    link.close()
  }
})
