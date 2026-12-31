import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Chains, type ChainView, packageName, packagesOf, recommended, stepPrompt, stepsOf } from './chains.ts'
import { type ChatView, UserError, waitsForPerson } from './chats.ts'
import type { GitHub, MilestoneIssue, MilestoneIssues } from './github.ts'
import type { Notice } from './push.ts'
import { fakePullGh, type Rig, rig } from './testing.ts'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

let dir: string
let remote: string
/** The project's own folder, on main; its remote has a release branch the chain builds on. */
let project: string
let r: Rig
let chains: Chains
/** What the steps' claudes were asked to judge, and what they answer. */
let judged: string[]
let judgement: string
let notices: Notice[]
/** The workflow Claude drafts the chain in. */
let planner: ChatView

/** An issue of a milestone as GitHub has it: open, unless said. */
const issue = (number: number, title: string, body = '', more: Partial<MilestoneIssue> = {}): MilestoneIssue => ({
  number,
  title,
  state: 'open',
  url: `https://github.com/acme/shop/issues/${number}`,
  labels: [],
  body,
  blockedBy: [],
  ...more,
})

/** The milestone New chain reads: its packages planned already, each saying what it comes after. */
let milestone: MilestoneIssues
/** The issues closed on GitHub, in order; and those it refuses to close. */
let closed: number[]
let refused: Set<number>
let github: Pick<GitHub, 'milestoneIssues' | 'closeIssue' | 'runsChecks'>

const STEPS = [
  { title: 'Passkeys', brief: 'Sign in with a passkey: add passkeys.py with sign_in().' },
  { title: 'Passkey settings', brief: 'Let the person name their passkeys (issue #12), on top of step 1.' },
]

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ci-chains-')))
  remote = join(dir, 'remote.git')
  const seed = join(dir, 'seed')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'init', '-q', '-b', 'main', seed)
  await writeFile(join(seed, 'README.md'), 'shop\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'one')
  git(seed, 'push', '-q', remote, 'main')
  await writeFile(join(seed, 'release.txt'), '1\n')
  git(seed, 'checkout', '-q', '-b', 'release/1')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'release 1')
  git(seed, 'push', '-q', remote, 'release/1')
  const roots = join(dir, 'projects')
  project = join(roots, 'shop')
  git(dir, 'clone', '-q', remote, project)
  git(project, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git')
  git(project, 'config', `url.${remote}.insteadOf`, 'https://github.com/acme/shop.git')
  r = await rig({ worktrees: true, roots: [roots], ghBin: await fakePullGh(dir, remote) })
  // Each step's claude says how demanding its work is: nothing to say, unless a test has it say more.
  judged = []
  judgement = 'unclear'
  const request = r.chats.request.bind(r.chats)
  r.chats.request = async (id, message, ms) => {
    if (message.type !== 'judge') return request(id, message, ms)
    judged.push(String(message.text))
    return { work: judgement }
  }
  notices = []
  milestone = {
    number: 1,
    title: 'Milestone 1',
    description: 'Passkeys for the shop.',
    state: 'open',
    issues: [
      issue(10, 'm1-d1 Design round: passkeys', '', { state: 'closed' }),
      issue(12, 'm1-b2 Passkey settings', '- **After:** m1-b1.'),
      issue(11, 'm1-b1 Passkeys', '- **After:** m1-d1 (#10).'),
      issue(13, 'Which passkey provider?', '', { labels: ['question'] }),
    ],
  }
  closed = []
  refused = new Set()
  github = {
    milestoneIssues: async (_path, number) => (number === milestone.number ? milestone : Promise.reject(new Error(`gh: no milestone ${number}`))),
    closeIssue: async (_path, number) => {
      if (refused.has(number)) throw new UserError('GitHub refused it: Resource not accessible by integration')
      closed.push(number)
    },
    runsChecks: (path, head, into) => r.github.runsChecks(path, head, into),
  }
  chains = new Chains(r.store, r.chats, r.acceptance, { github, notify: (notice) => notices.push(notice), everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  planner = await r.chats.create({ projectPath: project, title: 'Plan milestone 1' })
})

afterEach(async () => {
  // A work's comparison on the map ends after it was presented.
  await until('the maps', () => r.store.openWorks().every((work) => work.map === 'done'))
  await chains.close()
  await r.done()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const pulls = (list: unknown[]) => writeFile(join(dir, 'pulls.json'), JSON.stringify(list))
const events = (chatId: string, type: string) => r.store.events(chatId).filter((event) => event.type === type)
const chain = (): ChainView => chains.list(project)[0] as ChainView
const stepChat = (index: number): string => chain().steps[index]?.chatId as string
/** What a step's work came to, but for the commit that merged it. */
const accepted = (index: number) => {
  const { pull, summary } = chain().steps[index]?.accepted ?? {}
  return { pull, summary }
}
const draft = (more: Record<string, unknown> = {}) => chains.draft(planner.id, { title: 'Milestone 1', goal: 'Passkeys for the shop.', base: 'release/1', steps: STEPS, ...more })
/** What was typed into a chat's terminal, in order. */
const typed = (chatId: string) => r.terminal.typed.filter((found) => found.name === `ci-${chatId}`).map((found) => found.text)

async function until(what: string, done: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error(`waited in vain for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** The chain drafted and started, with its first step's workflow connected (its claude says hello). */
async function started(): Promise<string> {
  await draft()
  await chains.act(chain().id, 'start')
  await until('step 1', () => chain().steps[0]?.chatId !== null)
  connect(stepChat(0))
  return chain().id
}

function connect(chatId: string): void {
  r.chats.receive(chatId, [{ type: 'hello', sessionId: r.chats.get(chatId).sessionId, state: { status: 'idle' } }])
}

/** Claude's side of a step: a commit, pushed, its pull request with these checks, presented. */
async function finish(chatId: string, number: number, file: string, checks: string, mergeable = 'MERGEABLE'): Promise<void> {
  const step = r.chats.get(chatId)
  await writeFile(join(step.worktree as string, file), `${file}\n`)
  git(step.worktree as string, 'add', '.')
  git(step.worktree as string, 'commit', '-q', '-m', `Add ${file}`)
  git(step.worktree as string, 'push', '-q', '-u', 'origin', step.branch as string)
  const before = JSON.parse(await readFile(join(dir, 'pulls.json'), 'utf8').catch(() => '[]')) as { number: number }[]
  await pulls([...before.filter((pull) => pull.number !== number), { number, branch: step.branch, into: 'release/1', title: `Add ${file}`, checks, mergeable }])
  await r.acceptance.present(chatId, { title: `Add ${file}`, summary: `Adds **${file}**.` })
}

test("the chain's answers: the option Claude marked, or the first; every marked one where several are taken", () => {
  const options = (...labels: string[]) => labels.map((label) => ({ label, description: '+ x' }))
  assert.deepEqual(
    recommended({
      questions: [
        { question: 'Which?', options: options('One', 'Two (Recommended)') },
        { question: 'Where?', options: options('Here', 'There') },
        { question: 'What else?', multiSelect: true, options: options('A (recommended)', 'B', 'C (Recommended)') },
      ],
    }),
    ['Two (Recommended)', 'Here', 'A (recommended), C (Recommended)'],
  )
  assert.match(recommended({ questions: [{ question: 'Free?', options: [] }] })?.[0] ?? '', /decide on the merits yourself/)
  assert.equal(recommended({}), undefined)
})

test('a step is told it runs unattended, the goal, what the steps before it did, its brief, and what is left to the steps after it', () => {
  const [one, two, three] = stepsOf([...STEPS, { title: 'Docs', brief: 'Write it up.' }])
  const done = { ...one!, accepted: { pull: 7, summary: `Adds passkeys.${' Long.'.repeat(400)}`, merged: null } }
  const told = stepPrompt({ title: 'Milestone 1', goal: 'Passkeys for the shop.', base: 'release/1', steps: [done, two!, three!] }, 1)
  assert.match(told, /^Step 2 of 3 of the chain "Milestone 1", onto release\/1\. It runs unattended/)
  assert.match(told, /The chain as a whole:\nPasskeys for the shop\./)
  assert.match(told, /merged into release\/1.*\n1\. Passkeys \(pull request #7\)\nAdds passkeys\./)
  assert.ok(told.length < 2500, 'a summary is told cut short')
  assert.match(told, /This step: Passkey settings\nLet the person name their passkeys/)
  assert.match(told, /leave their work to them\.\n3\. Docs/)
  assert.match(told, /gh pr create --base release\/1.*work_ready/)
  assert.match(told, /run it in the background: its end wakes you, and the chain waits for it/)
})

test('a chain has as many steps as its work needs', () => {
  const steps = stepsOf(Array.from({ length: 60 }, (_, at) => ({ title: `Step ${at + 1}`, brief: 'Do it.' })))
  assert.equal(steps.length, 60)
  assert.deepEqual(steps[59]?.after, [59])
})

test("Claude's draft is checked and a new one takes its place; the person changes a draft, and nothing once it runs", async () => {
  await assert.rejects(draft({ steps: [] }), /give the chain its steps/)
  await assert.rejects(draft({ steps: [{ title: 'x', brief: '' }] }), /give step 1 a brief/)
  await assert.rejects(draft({ goal: ' ' }), /give the goal/)
  await assert.rejects(draft({ base: 'release/9' }), /origin has no branch release\/9/)

  assert.match(await draft(), /chain of 2 steps onto release\/1.*project's Workflows.*End your turn/)
  const first = chain().id
  await draft({ title: 'Milestone 1, again' })
  assert.equal(chains.list(project).length, 1)
  assert.notEqual(chain().id, first)
  assert.equal(chain().title, 'Milestone 1, again')
  assert.deepEqual(
    chain().steps.map((step) => step.state),
    ['waiting', 'waiting'],
  )

  const edited = await chains.edit(chain().id, { title: 'M1', steps: [STEPS[1], STEPS[0]] })
  assert.deepEqual(
    edited.steps.map((step) => step.title),
    ['Passkey settings', 'Passkeys'],
  )
  await assert.rejects(chains.edit(chain().id, { steps: [] }), /give the chain its steps/)
  await chains.act(chain().id, 'start')
  await assert.rejects(chains.edit(chain().id, { title: 'Later' }), /only a draft changes/)
  await assert.rejects(chains.act(chain().id, 'start'), /started already/)
})

test("a package goes by the first word of its title where that is a name, else by its number", () => {
  assert.equal(packageName(issue(1, 'm3.2-b3 Roles from alignment')), 'm3.2-b3')
  assert.equal(packageName(issue(1, 'WP-12: Sign in')), 'WP-12')
  assert.equal(packageName(issue(1, 'B1 Sign in')), 'B1')
  assert.equal(packageName(issue(7, 'Sign in with a passkey')), '#7')
  assert.equal(packageName(issue(7, '0.3.2 release notes')), '#7', 'a version is no name')
  assert.equal(packageName(issue(7, 'm3.2-b3')), '#7', 'a title of one word is no name')
})

test("a milestone's open issues come in the order they say they come after each other; questions are not offered", () => {
  const issues = [
    issue(649, 'm3.2-d1 Design round: importing instance data', '', { state: 'closed', labels: ['design'] }),
    issue(653, 'm3.2-p1 Imports of 60,000 entities', '', { state: 'closed' }),
    issue(654, 'm3.2-a1 The acceptance of 0.3.2', '- **After:** m3.2-p1 and m3.2-u1.'),
    issue(765, 'm3.2-u1 Import wizard', '', { state: 'closed' }),
    issue(781, 'm3.2-d2 Design round: an ontology from standard files', '- After the answers: the bodies of the build packages and of m3.2-a1 (#654) name ADR 0025.', { labels: ['design'] }),
    issue(782, 'm3.2-o2 The outcome tests of the ontology import', '- **After:** m3.2-d2 (ADR 0025 accepted, its question issue answered).'),
    issue(783, 'm3.2-b3 Roles from alignment', '- **Goal:** …\n- **After:** m3.2-o2.\n- **Branch:** `wp/m3.2-b3` from `release/0.3.2`.'),
    issue(784, 'm3.2-b4 Ontology imports as jobs', '- **After:** m3.2-b3.'),
    issue(785, 'm3.2-u4 The ontology import wizard', '**After:** m3.2-b4.'),
    issue(768, 'Does a link keep the graph it was stated in?', '', { labels: ['question'] }),
  ]
  const packages = packagesOf(issues)
  assert.deepEqual(
    packages.map((found) => [packageName(found), found.picked]),
    [
      ['m3.2-d2', true],
      ['m3.2-o2', true],
      ['m3.2-b3', true],
      ['m3.2-b4', true],
      ['m3.2-u4', true],
      ['m3.2-a1', true],
      ['#768', false],
    ],
    'the longest line first, kept together; "After the answers" is no package',
  )
  assert.deepEqual(packages.find((found) => found.number === 654)?.after, [
    { number: 653, name: 'm3.2-p1', open: false },
    { number: 765, name: 'm3.2-u1', open: false },
  ])
  assert.deepEqual(packages.find((found) => found.number === 783)?.after, [{ number: 782, name: 'm3.2-o2', open: true }])

  // Numbers, GitHub's own "blocked by", names in order (b2 before b10), and a circle by name.
  assert.deepEqual(
    packagesOf([
      issue(5, 'Settings page', 'Depends on #4'),
      issue(4, 'Settings API', '', { blockedBy: [3] }),
      issue(3, 'Settings store'),
      issue(6, 'Docs'),
    ]).map((found) => [found.number, found.picked]),
    [
      [3, true],
      [4, true],
      [5, true],
      [6, true],
    ],
  )
  assert.deepEqual(
    packagesOf([issue(1, 'B10 Ten'), issue(2, 'B2 Two'), issue(3, 'B1 One', 'After: B3'), issue(4, 'B3 Three', 'After: B1')]).map((found) => packageName(found)),
    ['B2', 'B10', 'B1', 'B3'],
  )
})

test("New chain: the milestone's packages chosen run in their order onto the branch chosen, starting now", async () => {
  assert.deepEqual(
    (await chains.packages(project, 1)).packages.map((found) => [found.number, found.picked]),
    [
      [11, true],
      [12, true],
      [13, false],
    ],
  )
  await assert.rejects(chains.run(project, { milestone: 0, steps: [{ issue: 11 }], base: 'release/1' }), /a milestone is known by its number/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [], base: 'release/1' }), /choose the milestone's issues/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 11 }, { issue: 11 }], base: 'release/1' }), /choose it once/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 11 }] }), /choose the branch/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 11 }], base: 'release/9' }), /origin has no branch release\/9/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 99 }], base: 'release/1' }), /#99 is not an issue of the milestone Milestone 1/)
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 10 }, { issue: 11 }], base: 'release/1' }), /#10 is closed: it is done already/)
  assert.deepEqual(chains.list(project), [])

  const ran = await chains.run(project, { milestone: 1, steps: [{ issue: 11 }, { issue: 12, after: [11] }], base: 'origin/release/1' })
  assert.equal(ran.state, 'running')
  assert.equal(ran.chatId, null)
  assert.equal(ran.title, 'Milestone 1')
  assert.equal(ran.base, 'release/1')
  assert.equal(ran.goal, 'The milestone Milestone 1 on GitHub:\nPasskeys for the shop.')
  assert.deepEqual(
    ran.steps.map((step) => [step.title, step.issue]),
    [
      ['m1-b1 Passkeys', 11],
      ['m1-b2 Passkey settings', 12],
    ],
  )
  await until('step 1', () => chain().steps[0]?.chatId !== null)
  const first = stepChat(0)
  assert.equal(r.chats.get(first).title, 'm1-b1 Passkeys')
  assert.equal(r.chats.get(first).base, 'release/1')
  connect(first)
  await until('its brief', () => typed(first).length === 1)
  assert.match(
    typed(first)[0] ?? '',
    /^Step 1 of 2 of the chain "Milestone 1", onto release\/1\.[\s\S]*Passkeys for the shop\.[\s\S]*This step: m1-b1 Passkeys\nDo issue #11 on GitHub\. It is planned already and is this step's brief: read it \(`gh issue view 11`\)[\s\S]*2\. m1-b2 Passkey settings/,
  )
  await assert.rejects(chains.run(project, { milestone: 1, steps: [{ issue: 12 }], base: 'release/1' }), /a chain runs onto release\/1 already: let it finish, or stop it first/)
  await assert.rejects(chains.act(ran.id, 'discard'), /stop this one instead/)
  await chains.act(ran.id, 'stop')
})

/** A chain of the milestone's two packages, one after the other, with its first step's workflow connected. */
async function packagesStarted(): Promise<string> {
  await chains.run(project, { milestone: 1, steps: [{ issue: 11 }, { issue: 12 }], base: 'release/1' })
  await until('step 1', () => chain().steps[0]?.chatId !== null)
  connect(stepChat(0))
  return chain().id
}

test("a package runs on what its issue asks for: the plugin is asked by its number, and told what the issue says", async () => {
  r.chats.readIssue = async (_path, number) => `m1-b${number} Passkeys\nSign in with a passkey.`
  await chains.run(project, { milestone: 1, steps: [{ issue: 11 }], base: 'release/1' })
  await until('its workflow', () => chain().steps[0]?.chatId !== null)
  connect(stepChat(0))
  await until('its brief', () => typed(stepChat(0)).length === 1)
  assert.deepEqual(judged, ['Do #11', 'Do #11\n\nIssue #11, which it names:\nm1-b11 Passkeys\nSign in with a passkey.'])
  assert.match(typed(stepChat(0))[0] ?? '', /Do issue #11 on GitHub/)
})

test("a package's issue closes once its work is merged into the chain's branch, before what waits for it starts", async () => {
  await packagesStarted()
  assert.deepEqual(closed, [])
  await finish(stepChat(0), 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(closed, [11])
  connect(stepChat(1))
  await finish(stepChat(1), 8, 'settings.py', 'SUCCESS')
  await until('the chain done', () => chain().state === 'done')
  assert.deepEqual(closed, [11, 12])
})

test('an issue GitHub refuses to close holds nothing up: the person is told which is still open', async () => {
  refused.add(11)
  await packagesStarted()
  const first = stepChat(0)
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.equal(chain().steps[0]?.state, 'accepted')
  const told = 'Issue #11 is still open, though its work is in release/1: GitHub refused it: Resource not accessible by integration'
  assert.deepEqual(
    notices.filter((notice) => notice.body.startsWith('Issue')).map((notice) => [notice.body, notice.url]),
    [[told, `/c/${first}`]],
  )
  assert.ok(events(first, 'notice').some((event) => event.data.text === told && event.data.level === 'error'))
})

test("a step left at work by a chain that was stopped closes its issue too, once the person accepts its work", async () => {
  const id = await packagesStarted()
  const first = stepChat(0)
  await chains.act(id, 'stop')
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.deepEqual(closed, [], 'presented is not merged')
  await r.acceptance.accept(first, r.store.openWork(first)?.id as string)
  await until('the issue closed', () => closed.length > 0)
  assert.deepEqual(closed, [11])
  assert.equal(chain().state, 'stopped')
  assert.equal(chain().steps[1]?.chatId, null)
})

test('work accepted while the hub was not listening closes its issue as the chain takes it in; a step without an issue closes none', async () => {
  await packagesStarted()
  const first = stepChat(0)
  await chains.close()
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await r.acceptance.accept(first, r.store.openWork(first)?.id as string)
  assert.deepEqual(closed, [])
  chains = new Chains(r.store, r.chats, r.acceptance, { github, everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(closed, [11])
  await chains.act(chain().id, 'stop')

  await started()
  await finish(stepChat(0), 9, 'drafted.py', 'SUCCESS')
  await until('the drafted step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(closed, [11])
})

test('a draft is discarded and the workflow it was drafted in stays; one kept from when New chain planned is a draft without steps', async () => {
  await draft()
  await chains.act(chain().id, 'discard')
  assert.deepEqual(chains.list(project), [])
  assert.equal(r.chats.get(planner.id).archived, false)

  await chains.close()
  r.store.set('chains', JSON.stringify([{ id: 'old', projectPath: project, chatId: planner.id, title: '0.3.2', goal: '', base: 'release/1', state: 'planning', reason: null, steps: [], at: 1 }]))
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  assert.equal(chain().state, 'draft')
  await assert.rejects(chains.act('old', 'start'), /no steps: give it some, or discard it/)
  await chains.act('old', 'discard')
  assert.deepEqual(chains.list(project), [])
})

test('a chain that does not run is archived and restored; one that runs is stopped first', async () => {
  await draft()
  const { id, at } = chain()
  await assert.rejects(chains.act(id, 'restore'), /not archived/)
  assert.equal((await chains.act(id, 'archive')).archived, true)
  assert.deepEqual(chains.list(project), [])
  assert.deepEqual(
    chains.list(project, true).map((found) => [found.id, found.state]),
    [[id, 'draft']],
  )

  // Archived to keep it: another draft of the same workflow does not take its place.
  await draft({ title: 'Another' })
  assert.deepEqual(
    chains.list(project, true).map((found) => found.id),
    [id],
  )
  await chains.act(chain().id, 'discard')

  await chains.act(id, 'restore')
  assert.equal(chain().id, id)
  assert.equal(chain().at, at, 'back in its place')
  await chains.act(id, 'archive')
  await chains.act(id, 'start')
  assert.equal(chain().id, id, 'started, it is in sight again')
  await assert.rejects(chains.act(id, 'archive'), /stop it first/)
  await chains.act(id, 'pause')
  await assert.rejects(chains.act(id, 'archive'), /stop it first/)
  await chains.act(id, 'stop')
  await chains.act(id, 'archive')
  assert.deepEqual(chains.list(project), [])

  // Kept so past a restart.
  await chains.close()
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  assert.deepEqual(
    chains.list(project, true).map((found) => [found.id, found.state]),
    [[id, 'stopped']],
  )
})

test("a step left at work by a chain that was stopped and archived closes its issue too", async () => {
  const id = await packagesStarted()
  const first = stepChat(0)
  await chains.act(id, 'stop')
  await chains.act(id, 'archive')
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await until('its work presented', () => r.store.openWork(first) !== undefined)
  await r.acceptance.accept(first, r.store.openWork(first)?.id as string)
  await until('the issue closed', () => closed.length > 0)
  assert.deepEqual(closed, [11])
})

test("a step is a workflow on the chain's branch, in auto mode, told its brief; its questions take the recommended option, the rest wait", async () => {
  const id = await started()
  const stepId = stepChat(0)
  const step = r.chats.get(stepId)
  assert.equal(step.base, 'release/1')
  assert.equal(step.baseChosen, true)
  assert.equal(step.title, 'Passkeys')
  assert.equal(git(step.worktree as string, 'rev-parse', 'HEAD'), git(project, 'rev-parse', 'origin/release/1'))
  assert.match(await readFile(join(r.config.dataDir, 'run', `launch-${stepId}.sh`), 'utf8'), /'--permission-mode' 'auto'/)
  await until('its brief', () => typed(stepId).length === 1)
  assert.match(typed(stepId)[0] ?? '', /^Step 1 of 2 of the chain "Milestone 1"[\s\S]*This step: Passkeys\nSign in with a passkey/)
  assert.equal(chain().state, 'running')
  assert.equal(chains.unattended(stepId), true)
  assert.equal(chains.unattended(planner.id), false)

  const signal = new AbortController().signal
  const question = { questions: [{ question: 'Which store?', options: [{ label: 'SQLite' }, { label: 'Postgres (Recommended)' }] }] }
  assert.deepEqual(await r.chats.ask(stepId, { tool: 'AskUserQuestion', input: question, canAlways: false }, signal), {
    allow: true,
    always: false,
    answers: ['Postgres (Recommended)'],
  })
  assert.deepEqual(await r.chats.ask(stepId, { tool: 'ExitPlanMode', input: { plan: '1. Do it' }, canAlways: false }, signal), { allow: true, always: false })

  void r.chats.ask(stepId, { tool: 'Bash', input: { command: 'rm -rf build' }, canAlways: true }, signal)
  assert.equal(r.chats.get(stepId).asks.length, 1)
  assert.equal(chain().steps[0]?.state, 'asking')
  assert.match(notices.at(-1)?.body ?? '', /Step 1 needs you: Claude Code asks to use Bash/)
  assert.equal(notices.at(-1)?.url, `/c/${stepId}`)

  // Paused, the step is the person's again.
  await chains.act(id, 'pause')
  void r.chats.ask(stepId, { tool: 'AskUserQuestion', input: question, canAlways: false }, signal)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(r.chats.get(stepId).asks.length, 2)
})

test("a step runs on what its own work asks for, not the chain's, and is told its brief once claude runs on that", async () => {
  judgement = 'hard'
  await started()
  const stepId = stepChat(0)
  await until('its model', () => r.chats.get(stepId).model !== null && r.chats.get(stepId).status === 'starting')
  assert.deepEqual([r.chats.get(stepId).model, r.chats.get(stepId).effort], ['opus', 'high'])
  assert.deepEqual(judged, [`${STEPS[0]!.title}\n\n${STEPS[0]!.brief}`])
  assert.deepEqual(typed(stepId), [])
  connect(stepId)
  await until('its brief', () => typed(stepId).length === 1)
  assert.equal(chain().steps[0]?.state, 'working')
  assert.equal(chain().state, 'running')
})

test("a step's work is accepted into the chain's branch once its checks pass, and the next step starts with what it did", async () => {
  await started()
  const first = stepChat(0)
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
  assert.equal(chain().steps[0]?.state, 'accepted')
  assert.match(git(project, 'show', 'origin/release/1:passkeys.py'), /passkeys\.py/)
  assert.equal(r.chats.get(first).status, 'stopped')

  const second = stepChat(1)
  assert.equal(git(r.chats.get(second).worktree as string, 'rev-parse', 'HEAD'), git(project, 'rev-parse', 'origin/release/1'))
  connect(second)
  await until('its brief', () => typed(second).length === 1)
  assert.match(typed(second)[0] ?? '', /1\. Passkeys \(pull request #7\)\nAdds \*\*passkeys\.py\*\*\.[\s\S]*This step: Passkey settings/)

  await finish(second, 8, 'settings.py', 'SUCCESS')
  await until('the chain done', () => chain().state === 'done')
  assert.match(notices.at(-1)?.body ?? '', /Done: its 2 steps are merged into release\/1/)
})

/** The chain with the wait for checks to start that it has in the app, looking often. */
async function patient(): Promise<void> {
  await chains.close()
  chains = new Chains(r.store, r.chats, r.acceptance, { github, everyMs: 20, quietMs: 60_000, settleMs: 10 })
  chains.open()
}

/** A step's turn, as its claude starts it, and as it ends once the work is presented. */
const turnStart = (chatId: string) => r.chats.receive(chatId, [{ type: 'state', status: 'busy' }, { type: 'turn.start', turnId: 'present' }])
const turnEnd = (chatId: string) =>
  r.chats.receive(chatId, [
    { type: 'turn.end', turnId: 'present', reason: 'answer', answer: 'Ready to accept.' },
    { type: 'state', status: 'idle' },
  ])

test('where the repository runs no checks, work is accepted as its turn ends, without waiting for some to start', async () => {
  await patient()
  await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  turnStart(stepId)
  await finish(stepId, 7, 'passkeys.py', '')
  await until('said to be accepted shortly', () => chain().steps[0]?.state === 'due')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(chain().steps[0]?.state, 'due', 'its claude still says its last words')
  turnEnd(stepId)
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
})

test('where the repository has workflows, work without checks waits for them to start, and then for them to pass', async () => {
  const seed = join(dir, 'seed')
  await mkdir(join(seed, '.github', 'workflows'), { recursive: true })
  await writeFile(join(seed, '.github', 'workflows', 'ci.yml'), 'on: pull_request\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'CI')
  git(seed, 'push', '-q', remote, 'release/1')
  await patient()
  await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  turnStart(stepId)
  await finish(stepId, 7, 'passkeys.py', '')
  turnEnd(stepId)
  await until('said to be accepted shortly', () => chain().steps[0]?.state === 'due')
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(chain().steps[0]?.state, 'due', 'its checks may still start')

  const checked = async (checks: string) => pulls((JSON.parse(await readFile(join(dir, 'pulls.json'), 'utf8')) as object[]).map((pull) => ({ ...pull, checks })))
  await checked('PENDING')
  await until('waiting on its checks', () => chain().steps[0]?.state === 'presented')
  await checked('SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.equal(accepted(0).pull, 7)
})

test('a repository runs checks where it has workflows, an app took the commit up, or its last work had some; one GitHub does not know may', async () => {
  const head = git(project, 'rev-parse', 'origin/release/1')
  const listed = { number: 7, branch: 'release/1', into: 'main', title: 'Release 1' }
  const runs = (into = 'main') => r.github.runsChecks(project, head, into)
  await pulls([listed])
  assert.equal(await runs(), false)
  assert.equal(await runs('gone'), true, 'a branch GitHub does not have says nothing')
  await pulls([{ ...listed, suites: 1 }])
  assert.equal(await runs(), true)
  await pulls([listed, { number: 6, branch: 'before', into: 'main', title: 'Before', state: 'MERGED', checks: 'SUCCESS' }])
  assert.equal(await runs(), true)
  assert.equal(await runs('release/1'), false, 'checks of what went into another branch')
})

test('failing checks go back to the step a few times; then the chain pauses for the person', async () => {
  await started()
  const stepId = stepChat(0)
  for (const round of [1, 2, 3]) {
    await finish(stepId, 7, `try${round}.py`, 'FAILURE')
    await until(`send-back ${round}`, () => events(stepId, 'work.returned').length === round)
    assert.match(events(stepId, 'work.returned').at(-1)?.data.note as string, /^its checks fail on GitHub\. Read why \(`gh pr checks 7`/)
  }
  await finish(stepId, 7, 'try4.py', 'FAILURE')
  await until('the pause', () => chain().state === 'paused')
  assert.match(chain().steps[0]?.reason ?? '', /step 1 went back 3 times, and still its checks fail on GitHub/)
  assert.match(events(stepId, 'notice').at(-1)?.data.text as string, /The chain paused here for you/)
  assert.match(notices.at(-1)?.body ?? '', /^Paused: /)
})

test('a step whose work conflicts with the branch is sent back to merge it in', async () => {
  await started()
  const stepId = stepChat(0)
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS', 'CONFLICTING')
  await until('send-back', () => events(stepId, 'work.returned').length === 1)
  assert.match(events(stepId, 'work.returned')[0]?.data.note as string, /conflicts with release\/1.*git merge origin\/release\/1/)
})

test('a step that ends its turn without its work pauses the chain; resumed, it is told to go on; stopped, it is a workflow as any', async () => {
  const id = await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  const turn = (reason = 'answer') =>
    r.chats.receive(stepId, [
      { type: 'prompt', text: typed(stepId).at(-1) ?? '', origin: { kind: 'composer' } },
      { type: 'turn.end', turnId: `t${Math.random()}`, reason, answer: 'Which colour do you want?' },
    ])
  turn('aborted')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(chain().state, 'running', 'a turn the person interrupted is theirs')
  turn()
  await until('the pause', () => chain().state === 'paused')
  assert.match(chain().steps[0]?.reason ?? '', /step 1 ended its turn without presenting its work: “Which colour do you want\?”/)
  assert.equal(chains.unattended(stepId), false)

  await chains.act(id, 'resume')
  assert.equal(chain().state, 'running')
  await until('told to go on', () => typed(stepId).some((text) => /^The person resumed the chain: go on with your step/.test(text)))

  await chains.act(id, 'stop')
  assert.deepEqual(
    chain().steps.map((step) => step.state),
    ['working', 'dropped'],
  )
  await assert.rejects(chains.act(id, 'resume'), /not paused/)
})

test('a chain the hub was running goes on after it restarts: work accepted meanwhile moves it on', async () => {
  const id = await started()
  const stepId = stepChat(0)
  // The hub stops while the work waits; the person accepts it meanwhile.
  await chains.act(id, 'pause')
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS')
  await chains.close()
  await r.acceptance.accept(stepId, r.store.openWork(stepId)?.id as string)
  r.store.set('chains', (r.store.get('chains') as string).replace('"state":"paused"', '"state":"running"'))
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
})

test('a step whose turn ends on work it left running is woken by it: the chain waits, and pauses when nothing woke it for long', async () => {
  const id = await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  r.chats.receive(stepId, [
    { type: 'prompt', text: typed(stepId)[0] ?? '', origin: { kind: 'composer' } },
    { type: 'turn.start', turnId: 't1' },
    { type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'The gate runs; I present the work once it passes.', waits: ['shell: Run the quick gate'] },
  ])
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(chain().state, 'running', 'its gate wakes it')
  assert.equal(chain().steps[0]?.state, 'working')
  assert.deepEqual(r.chats.waiting(stepId)?.on, ['shell: Run the quick gate'])

  // The gate's end wakes it; this turn ends on nothing left running, and without its work.
  r.chats.receive(stepId, [
    { type: 'prompt', text: '<task-notification>…</task-notification>', origin: { kind: 'task-notification' } },
    { type: 'turn.start', turnId: 't2' },
  ])
  assert.equal(r.chats.waiting(stepId), undefined)
  r.chats.receive(stepId, [
    { type: 'turn.start', turnId: 't3' },
    { type: 'turn.end', turnId: 't3', reason: 'answer', answer: 'Waiting on the gate.', waits: ['shell: Run the quick gate'] },
  ])
  // Nothing woke it for longer than the chain waits.
  await chains.close()
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 20, quietMs: 0, settleMs: 10, waitMs: 40 })
  chains.open()
  await until('the pause', () => chain().state === 'paused')
  assert.match(chain().steps[0]?.reason ?? '', /^step 1 waited \d+ minutes on what it left running \(shell: Run the quick gate\), and nothing woke it$/)
  assert.equal(chain().id, id)
})

test('a chain paused by itself goes on as its step does: answered in its workflow, or its work presented', async () => {
  await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  const ends = (turnId: string) => r.chats.receive(stepId, [{ type: 'turn.end', turnId, reason: 'answer', answer: 'Which colour do you want?' }])
  ends('t1')
  await until('the pause', () => chain().state === 'paused')

  // The person answers in its workflow: a turn of its own.
  r.chats.receive(stepId, [{ type: 'turn.start', turnId: 'sub', agentId: 'a1' }])
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(chain().state, 'paused', "a subagent's turn is no step of its own")
  r.chats.receive(stepId, [
    { type: 'prompt', text: 'Blue.', origin: { kind: 'composer' } },
    { type: 'turn.start', turnId: 't2' },
  ])
  await until('it goes on', () => chain().state === 'running')
  assert.equal(chain().steps[0]?.reason, null)
  assert.equal(events(stepId, 'notice').at(-1)?.data.text, 'The chain goes on with this step.')

  // It pauses again, and its work presented takes it on: accepted once its checks pass.
  ends('t2')
  await until('the pause', () => chain().state === 'paused')
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.equal(chain().state, 'running')
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
})

test('work accepted in the app counts while the chain is paused: paused by the person, it stays so', async () => {
  const id = await started()
  const stepId = stepChat(0)
  await chains.act(id, 'pause')
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(chain().state, 'paused', 'paused by the person, its work presented waits for them')
  await r.acceptance.accept(stepId, r.store.openWork(stepId)?.id as string)
  await until('step 1 accepted', () => chain().steps[0]?.state === 'accepted')
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
  assert.equal(chain().state, 'paused')
  assert.equal(chain().steps[1]?.chatId, null)
  await until('its claude stopped', () => r.chats.get(stepId).status === 'stopped')
  assert.match(events(stepId, 'notice').at(-1)?.data.text as string, /^Its work is in release\/1\.$/)

  await chains.act(id, 'resume')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
})

test('a chain paused by itself whose work was accepted in the app before the hub looked goes on with the next step', async () => {
  await started()
  const stepId = stepChat(0)
  await until('its brief', () => typed(stepId).length === 1)
  r.chats.receive(stepId, [{ type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'The quick gate runs; I open the pull request once it passes.' }])
  await until('the pause', () => chain().state === 'paused')
  // The hub was not listening when its work came, and the person accepted it.
  await chains.close()
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS')
  await r.acceptance.accept(stepId, r.store.openWork(stepId)?.id as string)
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.equal(chain().state, 'running')
  assert.equal(chain().steps[0]?.reason, null)
  assert.deepEqual(accepted(0), { pull: 7, summary: 'Adds **passkeys.py**.' })
})

// Steps side by side.

/** B and C both build on A; D on B and C. */
const DIAMOND = [
  { title: 'A', brief: 'The store.', after: [] },
  { title: 'B', brief: 'The page, on the store.', after: [1] },
  { title: 'C', brief: 'The export, on the store.', after: [1] },
  { title: 'D', brief: 'The page offers the export.', after: [2, 3] },
]
const states = () => chain().steps.map((step) => step.state)

/** The diamond with A merged, and B and C at work, connected. */
async function sideBySide(more: { atOnce?: number } = {}): Promise<{ id: string; b: string; c: string }> {
  await draft({ steps: DIAMOND })
  if (more.atOnce !== undefined) await chains.edit(chain().id, more)
  await chains.act(chain().id, 'start')
  await until('A', () => chain().steps[0]?.chatId !== null)
  await finish(stepChat(0), 1, 'a.py', 'SUCCESS')
  await until('B', () => chain().steps[1]?.chatId !== null)
  if (more.atOnce !== 1) await until('C', () => chain().steps[2]?.chatId !== null)
  for (const index of [1, 2]) if (chain().steps[index]?.chatId) connect(stepChat(index))
  return { id: chain().id, b: stepChat(1), c: stepChat(2) }
}

/** Claude's side of a send-back: the chain's branch merged into its own, pushed, and presented again. */
async function mergeIn(chatId: string, file: string): Promise<void> {
  const step = r.chats.get(chatId)
  git(step.worktree as string, 'fetch', '-q', 'origin', 'release/1')
  git(step.worktree as string, 'merge', '-q', '--no-edit', 'origin/release/1')
  git(step.worktree as string, 'push', '-q', 'origin', step.branch as string)
  await r.acceptance.present(chatId, { title: `Add ${file}`, summary: `Adds **${file}**.` })
}

test('what a package comes after: not what it goes before, every other package, nothing, or it does not say', () => {
  const said = (issues: MilestoneIssue[]) => Object.fromEntries(packagesOf(issues).map((found) => [packageName(found), { after: found.after.map((before) => before.name), says: found.says }]))
  assert.deepEqual(
    said([
      issue(1, 'm4-v1 Toolchain proof', '- **After:** nothing. It starts now, beside 0.3.1.'),
      issue(2, 'm4-g1 Gates', '- **After:** m4-v1 answered; `release/0.4.0` exists. It merges before m4-c1.'),
      issue(3, 'm4-c1 Contracts', '- **After:** m4-g1.'),
      issue(4, 'm4-x3 Library', '- **After:** m4-g1; #7 and #6 wait for m4-g1. It merges before m4-u4, which adds to the same catalogue.'),
      issue(5, 'm4-u4 Components', '- **After:** m4-c1, m4-x3.'),
      issue(6, 'm4-x1 Review', '- **After:** `release/0.4.0` exists.'),
      issue(7, 'm4-x4 Leftovers', 'No order here.'),
      issue(8, 'm4-a1 Acceptance', '- **After:** every other package of 0.4.0; the milestone has no other open issue.'),
      issue(9, 'm4-z1 The tag', '**After**: m4-a1'),
      issue(10, 'm4-d1 Design', '- **After:** nothing.', { state: 'closed' }),
      issue(11, 'Which viewer?', '', { labels: ['question'] }),
    ]),
    {
      'm4-v1': { after: [], says: true },
      'm4-g1': { after: ['m4-v1'], says: true },
      'm4-c1': { after: ['m4-g1'], says: true },
      'm4-x3': { after: ['m4-g1'], says: true },
      'm4-u4': { after: ['m4-c1', 'm4-x3'], says: true },
      'm4-x1': { after: [], says: false },
      'm4-x4': { after: [], says: false },
      'm4-a1': { after: ['m4-v1', 'm4-g1', 'm4-c1', 'm4-x3', 'm4-u4', 'm4-x1', 'm4-x4'], says: true },
      'm4-z1': { after: ['m4-a1'], says: true },
      '#11': { after: [], says: false },
    },
    'the last one waits for all but those after it, those done and the questions',
  )
})

test('a step comes after the steps it names, all before it; one that does not say, after the one before it', () => {
  assert.deepEqual(
    stepsOf([...STEPS, { title: 'Docs', brief: 'Write it up.' }]).map((step) => step.after),
    [[], [1], [2]],
  )
  assert.deepEqual(
    stepsOf([...DIAMOND.slice(0, 3), { ...DIAMOND[3], after: [3, 2, 3] }]).map((step) => step.after),
    [[], [1], [1], [2, 3]],
  )
  assert.throws(() => stepsOf([{ ...DIAMOND[0], after: [1] }]), /step 1 comes first/)
  assert.throws(() => stepsOf([DIAMOND[0], { ...DIAMOND[1], after: [2] }]), /step 2 can come after the steps before it only \(1\), not 2/)
  assert.throws(() => stepsOf([DIAMOND[0], DIAMOND[1], { ...DIAMOND[2], after: ['A'] }]), /\(1 to 2\), not "A"/)
  assert.throws(() => stepsOf([DIAMOND[0], { ...DIAMOND[1], after: 1 }]), /as a list of step numbers/)
})

test('a step is told which steps may run beside it, and to merge in what they did before it checks its own', () => {
  const steps = stepsOf(DIAMOND)
  steps[0] = { ...steps[0]!, accepted: { pull: 1, summary: 'Adds the store.', merged: null } }
  const told = stepPrompt({ title: 'M1', goal: 'The shop.', base: 'release/1', steps }, 1)
  assert.match(told, /^Step 2 of 4 [\s\S]*starts from:\n1\. A \(pull request #1\)\nAdds the store\.\n\nThis step: B\n/)
  assert.match(told, /Beside this step.*leave their work to them\.\n3\. C\n\nStill to come.*\n4\. D\n/)
  assert.match(told, /Before your last check, merge it in \(`git fetch origin release\/1 && git merge origin\/release\/1`\)/)
  assert.doesNotMatch(stepPrompt({ title: 'M1', goal: 'The shop.', base: 'release/1', steps }, 0), /Beside this step/, 'all come after the first')
})

test('steps that do not need each other run at the same time; the second to finish merges the first in before it is accepted, and what needs both starts then', async () => {
  const { b, c } = await sideBySide()
  assert.deepEqual(states(), ['accepted', 'working', 'working', 'waiting'])
  assert.equal(chains.unattended(b) && chains.unattended(c), true)
  assert.notEqual(r.chats.get(b).worktree, r.chats.get(c).worktree)

  // C, the later one in the list, is done first.
  await finish(c, 3, 'c.py', 'SUCCESS')
  await until('C accepted', () => states()[2] === 'accepted')
  assert.deepEqual(states(), ['accepted', 'working', 'accepted', 'waiting'], 'D waits for B too')

  // B was made before C went in: checked without it, it goes back, and that is no failure of its own.
  await finish(b, 2, 'b.py', 'SUCCESS')
  await until('B sent back', () => events(b, 'work.returned').length === 1)
  assert.match(events(b, 'work.returned')[0]?.data.note as string, /^step 3 \(#3\) of the chain went into release\/1 beside yours.*never checked together\. Merge it in/)
  assert.equal(chain().steps[1]?.returned, 0)
  assert.equal(chain().steps[3]?.chatId, null)

  await mergeIn(b, 'b.py')
  await until('D', () => chain().steps[3]?.chatId !== null)
  const d = stepChat(3)
  for (const file of ['a.py', 'b.py', 'c.py']) assert.equal(await readFile(join(r.chats.get(d).worktree as string, file), 'utf8'), `${file}\n`)
  connect(d)
  await until('its brief', () => typed(d).length === 1)
  assert.match(typed(d)[0] ?? '', /1\. A \(pull request #1\)[\s\S]*2\. B \(pull request #2\)[\s\S]*3\. C \(pull request #3\)[\s\S]*This step: D/)
  await finish(d, 4, 'd.py', 'SUCCESS')
  await until('the chain done', () => chain().state === 'done')
})

test('work presented again without what went in beside it goes back a few times, then the step pauses', async () => {
  const { b, c } = await sideBySide()
  await finish(c, 3, 'c.py', 'SUCCESS')
  await until('C accepted', () => states()[2] === 'accepted')
  for (const round of [1, 2, 3, 4]) {
    await finish(b, 2, `b${round}.py`, 'SUCCESS')
    await until(`send-back ${round}`, () => events(b, 'work.returned').length === round)
  }
  assert.match(events(b, 'work.returned').at(-1)?.data.note as string, /^it lacks what step 3 \(#3\) of the chain merged into release\/1, as you were told/)
  await finish(b, 2, 'b5.py', 'SUCCESS')
  await until('the pause', () => states()[1] === 'paused')
  assert.match(chain().steps[1]?.reason ?? '', /step 2 went back 3 times, and still it lacks what step 3/)
})

test('a step that stops waits for the person alone: the rest goes on, and the chain is paused once nothing else can', async () => {
  const { id, b, c } = await sideBySide()
  r.chats.receive(b, [{ type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'Which colour do you want?' }])
  await until('B paused', () => states()[1] === 'paused')
  assert.equal(chain().state, 'running')
  assert.equal(chains.unattended(b), false)
  assert.equal(chains.unattended(c), true)
  assert.match(events(b, 'notice').at(-1)?.data.text as string, /^This step paused for you, and the rest of the chain goes on: step 2 ended its turn/)
  assert.match(notices.at(-1)?.body ?? '', /^Step 2 ended its turn.*; the rest goes on\.$/)

  await finish(c, 3, 'c.py', 'SUCCESS')
  await until('C accepted', () => states()[2] === 'accepted')
  assert.equal(chain().state, 'paused', 'only D is left, which needs B')

  // Resumed, only the step that stopped is told to go on.
  await chains.act(id, 'resume')
  assert.equal(chain().state, 'running')
  await until('told to go on', () => typed(b).some((text) => /^The person resumed the chain/.test(text)))
  await assert.rejects(chains.act(id, 'resume'), /not paused/)
})

test('the workflows of paused steps read as paused, and the app hears it: for the person where a step paused by itself, not where they paused the chain', async () => {
  const { id, b, c } = await sideBySide()
  const told: string[] = []
  r.chats.on('hub', (hub) => {
    if (hub.kind === 'chat' && hub.chat.id === b) told.push(hub.chat.phase)
  })
  r.chats.receive(b, [{ type: 'turn.end', turnId: 't1', reason: 'answer', answer: 'Which colour do you want?' }])
  await until('B paused', () => told.at(-1) === 'paused')
  assert.match(r.chats.get(b).paused?.reason ?? '', /without presenting its work/)
  assert.equal(waitsForPerson(r.chats.get(b)), true)
  assert.equal(r.chats.get(c).paused, null)

  await chains.act(id, 'resume')
  await until('B told to go on', () => typed(b).some((text) => /^The person resumed the chain/.test(text)))
  assert.equal(r.chats.get(b).paused, null)
  assert.notEqual(told.at(-1), 'paused')

  await chains.act(id, 'pause')
  assert.deepEqual(r.chats.get(b).paused, { reason: null })
  assert.equal(waitsForPerson(r.chats.get(b)), false)
  await chains.act(id, 'stop')
  assert.equal(r.chats.get(b).paused, null)
})

test('as many steps run at the same time as the person says, the first in the list first; changed while it runs', async () => {
  const { id } = await sideBySide({ atOnce: 1 })
  assert.deepEqual(states(), ['accepted', 'working', 'waiting', 'waiting'])
  await assert.rejects(chains.edit(id, { atOnce: 0 }), /1 to 6 steps at the same time/)
  await assert.rejects(chains.edit(id, { atOnce: 2, title: 'M2' }), /only a draft changes/)
  await chains.edit(id, { atOnce: 2 })
  await until('C', () => chain().steps[2]?.chatId !== null)
  assert.deepEqual(states(), ['accepted', 'working', 'working', 'waiting'])
  await chains.act(id, 'stop')
  assert.deepEqual(states(), ['accepted', 'working', 'working', 'dropped'])
  await assert.rejects(chains.edit(id, { atOnce: 3 }), /over already/)
})

test("New chain: packages come after those the person left them after, by their issues, and never after one that is not before them", async () => {
  milestone.issues.push(issue(14, 'm1-b3 Export', '- **After:** m1-b1.'))
  const run = (steps: unknown) => chains.run(project, { milestone: 1, steps, base: 'release/1', atOnce: 2 })
  await assert.rejects(run([{ issue: 12, after: [11] }, { issue: 11 }]), /#12 comes after #11, which is not before it in the chain/)
  await assert.rejects(run([{ issue: 11 }, { issue: 12, after: [14] }]), /#12 comes after #14, which is not before it/)
  const ran = await run([{ issue: 11, after: [] }, { issue: 12, after: [11] }, { issue: 14, after: [11] }])
  assert.deepEqual(
    ran.steps.map((step) => [step.issue, step.after]),
    [
      [11, []],
      [12, [1]],
      [14, [1]],
    ],
  )
  assert.equal(ran.atOnce, 2)
  await chains.act(ran.id, 'stop')
})

test('a chain an older schematic kept, paused by itself, reads as one step after another with that step waiting for the person', async () => {
  const id = await started()
  await chains.act(id, 'pause')
  await chains.close()
  const kept = JSON.parse(r.store.get('chains') as string) as Record<string, unknown>[]
  const old = kept.map(({ atOnce: _, ...found }) => ({
    ...found,
    reason: 'step 1 ended its turn without presenting its work',
    steps: (found.steps as Record<string, unknown>[]).map(({ title, brief, chatId, accepted: done, returned }) => ({ title, brief, chatId, accepted: done, returned })),
  }))
  r.store.set('chains', JSON.stringify(old))
  chains = new Chains(r.store, r.chats, r.acceptance, { everyMs: 60_000, quietMs: 0, settleMs: 10 })
  chains.open()
  assert.equal(chain().state, 'paused')
  assert.deepEqual(states(), ['paused', 'waiting'])
  assert.deepEqual(
    chain().steps.map((step) => step.after),
    [[], [1]],
  )
  await finish(stepChat(0), 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.equal(chain().state, 'running')
})
