import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { GitHubDetail, GitHubShow, GitHubView } from './github.ts'
import { serveLink } from './link.ts'
import { githubRepo, remotesOf, repoOfUrl } from './projects.ts'
import type { ShowEvent } from './surfaces.ts'
import { fakeGh, linkOf, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let site: Web
let web: Server
let link: Server
let alpha: { id: string; path: string; github: string | null }

beforeEach(async () => {
  r = await rig()
  r.config.ghBin = await fakeGh(r.dir)
  await writeFile(join(r.dir, 'projects', 'alpha', '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:acme/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n')
  site = new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance)
  web = await site.listen()
  link = await serveLink(r.chats, r.surfaces, r.acceptance)
  alpha = ((await call({ path: '/api/projects' })).body as (typeof alpha)[])[0]!
})
afterEach(async () => {
  for (const server of [web, link]) {
    server.closeAllConnections()
    server.close()
  }
  await r.done()
})

type Reply = { status: number; body: unknown }

function call(options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; socketPath?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port: options.socketPath === undefined ? r.config.port : undefined,
        socketPath: options.socketPath,
        ...(options.socketPath === undefined ? {} : linkOf(options.socketPath)),
        method: options.method ?? 'GET',
        path: options.path,
        headers: { 'content-type': 'application/json', ...options.headers },
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
      },
    )
    sent.on('error', reject)
    sent.end(options.body === undefined ? undefined : JSON.stringify(options.body))
  })
}

const app = { 'x-ci': '1' }

async function calls(): Promise<Record<string, unknown>[]> {
  const log = await readFile(join(r.dir, 'gh.log'), 'utf8').catch(() => '')
  return log
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

test("a project's GitHub repository comes from its git remotes, a worktree's from its main repository", async () => {
  assert.equal(repoOfUrl('git@github.com:acme/shop.git'), 'acme/shop')
  assert.equal(repoOfUrl('https://github.com/acme/shop'), 'acme/shop')
  assert.equal(repoOfUrl('https://token@github.com/acme/shop.git/'), 'acme/shop')
  assert.equal(repoOfUrl('ssh://git@github.com/acme/shop.js.git'), 'acme/shop.js')
  assert.equal(repoOfUrl('git@gitlab.com:acme/shop.git'), null)
  assert.deepEqual(
    [...remotesOf('[remote "upstream"]\n url = https://github.com/up/shop\n[branch "main"]\n url = nope\n[remote "origin"]\n\turl=git@example.com:x/y\n')],
    [
      ['upstream', 'https://github.com/up/shop'],
      ['origin', 'git@example.com:x/y'],
    ],
  )
  assert.equal(alpha.github, 'acme/shop')
  // origin is not on GitHub: the first remote that is.
  const beta = join(r.dir, 'projects', 'beta')
  await mkdir(join(beta, '.git'), { recursive: true })
  await writeFile(join(beta, '.git', 'config'), '[remote "origin"]\n url = git@example.com:x/y\n[remote "hub"]\n url = https://github.com/acme/beta.git\n')
  assert.equal(await githubRepo(beta), 'acme/beta')
  // A worktree: .git is a file naming its folder in the main repository.
  const worktree = join(r.dir, 'wt')
  await mkdir(join(beta, '.git', 'worktrees', 'wt'), { recursive: true })
  await writeFile(join(beta, '.git', 'worktrees', 'wt', 'commondir'), '../..\n')
  await mkdir(worktree)
  await writeFile(join(worktree, '.git'), `gitdir: ${join(beta, '.git', 'worktrees', 'wt')}\n`)
  assert.equal(await githubRepo(worktree), 'acme/beta')
  assert.equal(await githubRepo(join(r.dir, 'nowhere')), null)
})

test('the GitHub surface reads milestones, every page of open items, the recently closed and the Projects they are on', async () => {
  const told: GitHubView[] = []
  r.github.on('github', (event) => told.push(event.github))
  const view = (await call({ path: `/api/projects/${alpha.id}/github` })).body as GitHubView
  assert.equal(view.enabled, true)
  assert.equal(view.repo, 'acme/shop')
  assert.deepEqual(
    view.milestones.map((milestone) => [milestone.number, milestone.title, milestone.state, milestone.open, milestone.closed]),
    [
      [1, 'Checkout', 'open', 4, 2],
      [2, 'Later', 'open', 0, 0],
      [3, 'Launch', 'closed', 0, 4],
    ],
  )
  assert.deepEqual(
    view.items.map((item) => `${item.kind} #${item.number} ${item.state}${item.draft ? ' draft' : ''}`).sort(),
    ['issue #1 open', 'issue #2 open', 'issue #3 open', 'issue #4 closed', 'pr #5 open draft', 'pr #6 merged'],
  )
  const two = view.items.find((item) => item.number === 2)!
  assert.deepEqual(two.projects, [{ project: 3, item: 'I2', status: 'In progress' }])
  assert.deepEqual(two.labels, [])
  assert.deepEqual(view.items.find((item) => item.number === 1)!.assignees, ['bob'])
  // The repository's own Project, and one an item is on.
  assert.deepEqual(
    view.projects.map((project) => [project.number, project.title, project.statuses.map((status) => status.name)]),
    [
      [3, 'Shop', ['Todo', 'In progress', 'Done']],
      [7, 'Roadmap', ['Later']],
    ],
  )
  // The second page asks after the first, for the open issues only.
  assert.deepEqual(
    (await calls()).map((made) => [made.kind, made.issues ?? null, made.more ?? null]),
    [
      ['repository', null, null],
      ['items', null, false],
      ['items', 'i2', true],
    ],
  )
  assert.deepEqual(
    told.map((view) => view.refreshing),
    [true, false],
  )
  // What was read is kept: reading it again asks gh nothing, until a refresh.
  await call({ path: `/api/projects/${alpha.id}/github` })
  assert.equal((await calls()).length, 3)
  await call({ method: 'POST', path: `/api/projects/${alpha.id}/github/refresh`, headers: app })
  assert.equal((await calls()).length, 6)
})

test('an issue or pull request in full: what it says, its comments, what it links', async () => {
  const pull = (await call({ path: `/api/projects/${alpha.id}/github/items/5` })).body as GitHubDetail
  assert.deepEqual(
    { kind: pull.kind, body: pull.body, head: pull.head, comments: pull.comments.map((comment) => comment.body), linked: pull.linked.map((found) => [found.number, found.state]) },
    { kind: 'pr', body: 'Adds **cards**.', head: 'cards', comments: ['Looks right.'], linked: [[1, 'open']] },
  )
  const issue = (await call({ path: `/api/projects/${alpha.id}/github/items/1` })).body as GitHubDetail
  assert.deepEqual([issue.kind, issue.linked.map((found) => found.number)], ['issue', [5]])
  // What the list would know of it too: for one that is not among those read, as a link to it opens it.
  assert.deepEqual([pull.item.kind, pull.item.state, pull.item.draft, pull.item.url], ['pr', 'open', true, 'https://github.com/acme/shop/issues/5'])
  const old = (await call({ path: `/api/projects/${alpha.id}/github/items/40` })).body as GitHubDetail
  assert.deepEqual(
    { title: old.item.title, state: old.item.state, milestone: old.item.milestone, labels: old.item.labels.map((label) => label.name), assignees: old.item.assignees },
    { title: 'Old receipts', state: 'closed', milestone: 3, labels: ['bug'], assignees: ['bob'] },
  )
  assert.deepEqual(await call({ path: `/api/projects/${alpha.id}/github/items/999` }), { status: 400, body: { error: '#999 is not in acme/shop' } })
  assert.deepEqual(await call({ path: `/api/projects/${alpha.id}/github/items/x` }), { status: 400, body: { error: 'an issue or pull request is a number' } })
})

test('without gh, or for a project not on GitHub, there is no GitHub surface, and a failing read keeps what was read', async () => {
  await writeFile(join(r.dir, 'projects', 'alpha', '.git', 'config'), '[remote "origin"]\n url = git@example.com:acme/shop.git\n')
  const none = (await call({ path: `/api/projects/${alpha.id}/github` })).body as GitHubView
  assert.deepEqual([none.enabled, none.reason], [false, 'This project has no GitHub repository among its git remotes.'])
  r.config.ghBin = ''
  assert.match(((await call({ path: `/api/projects/${alpha.id}/github` })).body as GitHubView).reason ?? '', /set ghBin/)

  r.config.ghBin = await fakeGh(r.dir)
  await writeFile(join(r.dir, 'projects', 'alpha', '.git', 'config'), '[remote "origin"]\n url = https://github.com/broken/shop\n')
  const failed = (await call({ path: `/api/projects/${alpha.id}/github` })).body as GitHubView
  assert.deepEqual([failed.enabled, failed.error, failed.items], [true, 'gh: Could not resolve to a Repository', []])
})

test('Claude shows the person issues on the GitHub surface, and asks what they have in sight there', async () => {
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha.id}/chats`, headers: app, body: {} })).body as { id: string; projectPath: string }
  const linked = { socketPath: r.chats.socketPath, headers: { 'x-ci-secret': r.store.chat(chat.id)!.secret } }
  const show = (body: unknown) => call({ ...linked, method: 'POST', path: `/link/${chat.id}/github/show`, body })
  const shown: ShowEvent[] = []
  r.surfaces.on('show', (event) => shown.push(event))

  const board = await show({ items: [1, 2, 40], view: 'board', note: 'These two block checkout' })
  assert.equal(
    (board.body as { text: string }).text,
    [
      'Shown on GitHub: the board of “Shop”, with #1 “Checkout fails”, #2 “Totals round wrong” lit.',
      'Its columns: Todo 1, In progress 1, Done 1.',
      'Not among the open or recently closed items, so not shown: #40.',
      'The GitHub surface is not open now: the person sees this when they open it from your message.',
    ].join('\n'),
  )
  assert.deepEqual(
    { ...(shown[0]!.show as GitHubShow), at: 0 },
    {
      chatId: chat.id,
      view: 'board',
      milestone: null,
      project: 3,
      lit: [
        { number: 1, title: 'Checkout fails' },
        { number: 2, title: 'Totals round wrong' },
      ],
      where: 'the board of “Shop”',
      note: 'These two block checkout',
      at: 0,
    },
  )
  assert.equal(shown[0]!.surface, 'github')

  // A milestone by its title opens the milestones; items alone, the list.
  const milestone = (await show({ milestone: 'checkout' })).body as { text: string; show: GitHubShow }
  assert.deepEqual([milestone.text.split('\n').slice(0, 2), milestone.show.view, milestone.show.milestone], [
    [
      'Shown on GitHub: the milestone “Checkout”.',
      'It holds 4 open and 2 closed: #5 “Pay with a card” (pull request, open), #2 “Totals round wrong” (open), #1 “Checkout fails” (open), #6 “Faster cart” (pull request, merged), #4 “Old cart” (closed).',
    ],
    'milestones',
    1,
  ])
  assert.equal(((await show({ items: [5] })).body as { show: GitHubShow }).show.view, 'issues')
  // The board of the Project an item is on.
  assert.equal(((await show({ items: [3], view: 'board' })).body as { show: GitHubShow }).show.project, 7)
  assert.deepEqual((await show({ items: [40] })).body, { error: '#40: not among the open or recently closed items' })
  assert.deepEqual((await show({ milestone: 'Mars' })).body, { error: 'no milestone "Mars": 1 “Checkout”, 2 “Later”, 3 “Launch”' })
  assert.deepEqual((await show({ items: ['1'] })).body, { error: 'items is a list of issue and pull request numbers' })
  assert.deepEqual((await show({ view: 'table' })).body, { error: 'view is one of milestones, board, issues' })

  // What the person has in sight.
  assert.match(((await call({ ...linked, path: `/link/${chat.id}/github/sight` })).body as { text: string }).text, /does not have the project's GitHub/)
  const sight = {
    view: 'board',
    project: { number: 3, title: 'Shop' },
    milestone: null,
    query: 'cart',
    selected: { number: 2, title: 'Totals round wrong', kind: 'issue', state: 'open' },
    visible: [
      { number: 1, title: 'Checkout fails', state: 'open' },
      { number: 2, title: 'Totals round wrong' },
      { number: 4, title: 'Old cart', state: 'closed' },
    ],
  }
  assert.equal((await call({ method: 'PUT', path: `/api/projects/${alpha.id}/github/sight`, headers: app, body: sight })).status, 200)
  assert.equal(
    ((await call({ ...linked, path: `/link/${chat.id}/github/sight` })).body as { text: string }).text,
    [
      'The person is looking at the board of the project “Shop” (number 3) on the GitHub surface, filtered by “cart”.',
      'Selected: #2 “Totals round wrong” (issue, open).',
      'In sight: #1 “Checkout fails”, #2 “Totals round wrong”, #4 “Old cart” (closed).',
    ].join('\n'),
  )
  assert.doesNotMatch(((await show({ items: [1] })).body as { text: string }).text, /not open/)
  assert.equal((await call({ method: 'PUT', path: `/api/projects/${alpha.id}/github/sight`, headers: app, body: { view: 'cards' } })).status, 400)
})

test('while the surface is in sight, a chat of the project ending a turn reads GitHub again', async () => {
  const chat = (await call({ method: 'POST', path: `/api/projects/${alpha.id}/chats`, headers: app, body: {} })).body as { id: string }
  await call({ path: `/api/projects/${alpha.id}/github` })
  const ended = async () => {
    r.chats.emit('hub', { kind: 'event', event: { seq: 1, chatId: chat.id, at: 0, type: 'turn.end', data: {} } })
    // On Windows the stand-in for gh is started by Node each time, which takes longer.
    await new Promise((resolve) => setTimeout(resolve, process.platform === 'win32' ? 2000 : 300))
  }
  await ended()
  assert.equal((await calls()).length, 3, 'not in sight: nothing read')
  await call({ method: 'PUT', path: `/api/projects/${alpha.id}/github/sight`, headers: app, body: { view: 'issues' } })
  await ended()
  assert.equal((await calls()).length, 6)
})

test('the app is watched while a stream of it is open: a sight left by a closed window keeps nothing polling', async () => {
  assert.equal(site.watched(), false)
  const opened = await new Promise<import('node:http').ClientRequest>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: r.config.port, path: '/api/stream' }, (response) => {
      response.once('data', () => resolve(sent))
    })
    sent.on('error', reject)
    sent.end()
  })
  assert.equal(site.watched(), true)
  opened.destroy()
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(site.watched(), false)
})

test('the person moves an item on the board, sets its milestone and closes it: checked, written with gh, shown at once', async () => {
  await call({ path: `/api/projects/${alpha.id}/github` })
  const change = (number: number | string, body: unknown) => call({ method: 'POST', path: `/api/projects/${alpha.id}/github/items/${number}`, headers: app, body })
  const told: GitHubView[] = []
  r.github.on('github', (event) => told.push(event.github))
  const written = async () => (await calls()).filter((made) => made.kind === 'set' || made.kind === 'clear' || made.kind === 'rest').map(({ kind, ...rest }) => ({ kind, ...rest }))

  const moved = await change(2, { project: 3, status: 'Done' })
  assert.equal(moved.status, 200)
  assert.deepEqual((moved.body as GitHubView).items.find((item) => item.number === 2)!.projects, [{ project: 3, item: 'I2', status: 'Done' }])
  assert.deepEqual(told.at(-1)!.items.find((item) => item.number === 2)!.projects[0]!.status, 'Done')
  await change(2, { project: 3, status: null })
  const before = (moved.body as GitHubView).milestones.map((milestone) => [milestone.number, milestone.open, milestone.closed])
  assert.deepEqual(before, [
    [1, 4, 2],
    [2, 0, 0],
    [3, 0, 4],
  ])
  const into = (await change(1, { milestone: 2 })).body as GitHubView
  assert.equal(into.items.find((item) => item.number === 1)!.milestone, 2)
  assert.deepEqual(
    into.milestones.map((milestone) => [milestone.number, milestone.open, milestone.closed]),
    [
      [1, 3, 2],
      [2, 1, 0],
      [3, 0, 4],
    ],
  )
  await change(1, { milestone: null })
  const closed = (await change(5, { state: 'closed' })).body as GitHubView
  assert.equal(closed.items.find((item) => item.number === 5)!.state, 'closed')
  assert.deepEqual(await written(), [
    { kind: 'set', project: 'P1', item: 'I2', field: 'F1', option: 'o3' },
    { kind: 'clear', project: 'P1', item: 'I2', field: 'F1' },
    { kind: 'rest', method: 'PATCH', path: 'repos/acme/shop/issues/1', milestone: 2 },
    { kind: 'rest', method: 'PATCH', path: 'repos/acme/shop/issues/1', milestone: null },
    { kind: 'rest', method: 'PATCH', path: 'repos/acme/shop/pulls/5', state: 'closed' },
  ])

  // Nothing else is written, and only what was read: each of these is refused before gh is asked.
  for (const [number, body, error] of [
    [2, { project: 3, status: 'Shipped' }, '“Shop” has no status “Shipped”: Todo, In progress, Done'],
    [3, { project: 3, status: 'Done' }, '#3 is not on the board “Shop”'],
    [2, { project: 9, status: 'Done' }, 'there is no board 9 with a Status'],
    [1, { milestone: 9 }, 'there is no milestone 9'],
    [6, { state: 'open' }, '#6 is merged, and stays so'],
    [99, { state: 'closed' }, '#99 is not among the open or recently closed items'],
    [1, { title: 'Renamed' }, 'a change is {project, status}, {milestone} or {state}'],
    [1, { state: 'deleted' }, 'state is open or closed'],
  ] as const) {
    assert.deepEqual(await change(number, body), { status: 400, body: { error } })
  }
  assert.equal((await written()).length, 5)
  // What is already so asks GitHub nothing.
  assert.equal((await change(2, { project: 3, status: null })).status, 200)
  assert.equal((await written()).length, 5)

  // What GitHub refuses comes back as it says it, and nothing changes.
  assert.deepEqual(await change(3, { state: 'closed' }), { status: 400, body: { error: 'GitHub refused it: Resource not accessible by integration' } })
  assert.equal(r.github.cached(alpha.path)!.items.find((item) => item.number === 3)!.state, 'open')
})

test('an issue is closed as completed; one closed already stays as it was closed', async () => {
  const written = async () => (await calls()).filter((made) => made.kind === 'rest').map(({ kind, ...rest }) => ({ kind, ...rest }))
  await r.github.closeIssue(alpha.path, 1)
  const once = [{ kind: 'rest', method: 'PATCH', path: 'repos/acme/shop/issues/1', state: 'closed', state_reason: 'completed' }]
  assert.deepEqual(await written(), once)
  await r.github.closeIssue(alpha.path, 1)
  await r.github.closeIssue(alpha.path, 4)
  assert.deepEqual(await written(), once)
  await assert.rejects(r.github.closeIssue(alpha.path, 999), /#999 is not an issue of acme\/shop/)
  await assert.rejects(r.github.closeIssue(alpha.path, 3), /GitHub refused it: Resource not accessible by integration/)
})

test('GitHub is read again after a change, and a read that began before it never undoes it', async () => {
  await call({ path: `/api/projects/${alpha.id}/github` })
  const told: GitHubView[] = []
  r.github.on('github', (event) => told.push(event.github))
  const statusOf = (view: GitHubView) => view.items.find((item) => item.number === 2)!.projects[0]!.status
  await writeFile(join(r.dir, 'gh-slow'), '')
  const reading = call({ method: 'POST', path: `/api/projects/${alpha.id}/github/refresh`, headers: app })
  await new Promise((resolve) => setTimeout(resolve, 150))
  await call({ method: 'POST', path: `/api/projects/${alpha.id}/github/items/2`, headers: app, body: { project: 3, status: 'Done' } })
  await reading
  await new Promise((resolve) => setTimeout(resolve, 4500))
  // Every view told after the change has it: the read begun before it was dropped, and read again.
  const after = told.slice(told.findIndex((view) => statusOf(view) === 'Done'))
  assert.ok(after.length >= 2, `told ${told.length}`)
  assert.deepEqual([...new Set(after.map(statusOf))], ['Done'])
  assert.equal(after.at(-1)!.refreshing, false)
  assert.equal(statusOf(r.github.cached(alpha.path)!), 'Done')
})

test('a chat of a project on GitHub gets the GitHub tools, allowed, with gh set up', async () => {
  await call({ method: 'POST', path: `/api/projects/${alpha.id}/chats`, headers: app, body: {} })
  const script = await readFile(r.terminal.started[0]!.script, 'utf8')
  assert.match(script, /export CI_GITHUB='acme\/shop'/)
  assert.match(script, /mcp__hub-link__github_show,mcp__hub-link__github_view,Read\(\/\/[^']+\/shots\/[\w-]+\/\*\*\)'/)
  r.config.ghBin = ''
  await call({ method: 'POST', path: `/api/projects/${alpha.id}/chats`, headers: app, body: {} })
  const plain = await readFile(r.terminal.started[1]!.script, 'utf8')
  assert.match(plain, /export CI_GITHUB=''/)
  assert.doesNotMatch(plain, /github_show/)
})
