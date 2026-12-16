import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Chains, recommended, stepPrompt, stepsOf } from './chains.ts'
import type { ChatView } from './chats.ts'
import type { ChainRecord } from './store.ts'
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
/** The workflow Claude plans the chain in. */
let planner: ChatView

const STEPS = [
  { title: 'Passkeys', brief: 'Sign in with a passkey: add passkeys.py with sign_in().' },
  { title: 'Passkey settings', brief: 'Let the person name their passkeys, on top of step 1.', issue: 12 },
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
  planner = await r.chats.create({ projectPath: project, title: 'Plan milestone 1' })
})

afterEach(async () => {
  // A work's comparison on the map ends after it was presented.
  await until('the maps', () => r.store.chains().every((found) => found.steps.every((step) => step.workId === null || r.store.work(step.workId)?.map === 'done')))
  await r.done()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const pulls = (list: unknown[]) => writeFile(join(dir, 'pulls.json'), JSON.stringify(list))
const events = (chatId: string, type: string) => r.store.events(chatId).filter((event) => event.type === type)
const chain = (id: string): ChainRecord => r.store.chain(id) as ChainRecord
const draft = (more: Record<string, unknown> = {}) => r.chains.draft(planner.id, { title: 'Milestone 1', goal: 'Passkeys for the shop.', base: 'release/1', steps: STEPS, ...more })

async function until(what: string, done: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error(`waited in vain for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** The chain's id, drafted and started, with its first step's workflow connected (its claude says hello). */
async function started(): Promise<string> {
  await draft()
  const id = r.chains.list(project)[0]?.id as string
  await r.chains.start(id)
  await until('step 1', () => chain(id).steps[0]?.chatId !== null)
  connect(chain(id).steps[0]?.chatId as string)
  return id
}

function connect(chatId: string): void {
  r.chats.receive(chatId, [{ type: 'hello', sessionId: r.chats.get(chatId).sessionId, state: { status: 'idle' } }])
}

/** What was typed into a chat's terminal, in order. */
const typed = (chatId: string) => r.terminal.typed.filter((found) => found.name === `ci-${chatId}`).map((found) => found.text)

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
        { question: 'Any?', multiSelect: true, options: options('X', 'Y') },
      ],
    }),
    ['Two (Recommended)', 'Here', 'A (recommended), C (Recommended)', 'X'],
  )
  assert.match(recommended({ questions: [{ question: 'Free?', options: [] }] })?.[0] ?? '', /Decide on the merits yourself/)
  assert.equal(recommended({}), undefined)
})

test("a step is told where it stands, what the steps before it did, its brief, and what is left to the steps after it", () => {
  const steps = stepsOf([...STEPS, { title: 'Docs', brief: 'Write it up.' }]).map((step) => ({
    ...step,
    state: 'waiting' as const,
    chatId: null,
    workId: null,
    pull: null,
    summary: null,
    checkingSince: null,
    nudges: 0,
    sentBack: 0,
  }))
  const done = { ...steps[0]!, state: 'accepted' as const, pull: { number: 7, url: 'u', title: 't' }, summary: `Adds passkeys.${' Long.'.repeat(400)}` }
  const told = stepPrompt({ title: 'Milestone 1', goal: 'Passkeys for the shop.', base: 'release/1', steps: [done, steps[1]!, steps[2]!] }, 1)
  assert.match(told, /^Step 2 of 3 of the chain "Milestone 1", which builds on release\/1\. It runs unattended/)
  assert.match(told, /The chain as a whole:\nPasskeys for the shop\./)
  assert.match(told, /Done before this step, and merged into release\/1.*\n1\. Passkeys \(pull request #7\)\nAdds passkeys\./)
  assert.ok(told.length < 2500, 'a summary is told cut short')
  assert.match(told, /This step: Passkey settings \(issue #12: read it with `gh issue view 12`\)\nLet the person name/)
  assert.match(told, /Still to come, each a step of its own: leave their work to them\.\n3\. Docs/)
  assert.match(told, /gh pr create --base release\/1.*work_ready/)
})

test("Claude's draft is checked, put to the person on a card, and a new draft takes the place of the one before", async () => {
  await assert.rejects(draft({ steps: [] }), /give the chain a step at least/)
  await assert.rejects(draft({ steps: Array.from({ length: 21 }, () => STEPS[0]) }), /at most 20 steps/)
  await assert.rejects(draft({ steps: [{ title: 'x', brief: '' }] }), /give step 1 a brief/)
  await assert.rejects(draft({ steps: [{ ...STEPS[0], issue: 'soon' }] }), /an issue is its number/)
  await assert.rejects(draft({ goal: ' ' }), /give the goal/)
  await assert.rejects(draft({ base: 'release/9' }), /origin has no branch release\/9/)

  assert.match(await draft(), /chain of 2 steps onto release\/1.*End your turn/)
  const first = r.chains.list(project)[0] as ChainRecord
  assert.equal(first.state, 'draft')
  assert.deepEqual(events(planner.id, 'chain.draft').map((event) => event.data.chainId), [first.id])
  assert.deepEqual(r.chats.get(planner.id).chain, { id: first.id, title: 'Milestone 1', step: null, of: 2, state: 'draft', plannedIn: planner.id, stepState: null })

  await draft({ title: 'Milestone 1, again', steps: [STEPS[0]] })
  const second = r.chains.list(project)
  assert.equal(second.length, 1)
  assert.equal(second[0]?.title, 'Milestone 1, again')
  assert.equal(chain(first.id).state, 'superseded')
  assert.deepEqual(events(planner.id, 'chain.superseded').map((event) => event.data.chainId), [first.id])
  await assert.rejects(r.chains.start(first.id), /drafted this chain again/)
})

test('the person changes a draft whole, and of a running chain only the steps not started', async () => {
  await draft()
  const id = r.chains.list(project)[0]?.id as string
  const edited = r.chains.edit(id, { title: 'M1', steps: [STEPS[1], STEPS[0]] })
  assert.deepEqual(
    edited.steps.map((step) => step.title),
    ['Passkey settings', 'Passkeys'],
  )
  assert.throws(() => r.chains.edit(id, { steps: [] }), /a step at least/)
  await r.chains.start(id)
  await until('step 1', () => chain(id).steps[0]?.chatId !== null)
  const running = r.chains.edit(id, { steps: [{ title: 'Docs', brief: 'Write it up.' }, STEPS[0]] })
  assert.deepEqual(
    running.steps.map((step) => [step.title, step.state]),
    [
      ['Passkey settings', 'working'],
      ['Docs', 'waiting'],
      ['Passkeys', 'waiting'],
    ],
  )
  await r.chains.stop(id)
  assert.throws(() => r.chains.edit(id, { title: 'Later' }), /this chain is over/)
})

test("starting a chain makes its first step on the chain's branch, in auto mode, unattended, and types its brief", async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  const step = r.chats.get(stepId)
  assert.deepEqual(step.chain, { id, title: 'Milestone 1', step: 1, of: 2, state: 'running', plannedIn: planner.id, stepState: 'working' })
  assert.equal(step.base, 'release/1')
  assert.equal(step.title, 'Passkeys')
  assert.equal(git(step.worktree as string, 'rev-parse', 'HEAD'), git(project, 'rev-parse', 'origin/release/1'))
  assert.equal(chain(id).steps[0]?.state, 'working')
  assert.equal(r.chats.get(planner.id).chain?.state, 'running')
  const script = await readFile(join(r.config.dataDir, 'run', `launch-${stepId}.sh`), 'utf8').catch(() => '')
  assert.match(script, /'--permission-mode' 'auto'/)
  assert.match(script, /export CI_CHAIN='1'/)
  assert.match(script, /mcp__hub-link__chain_blocked/)
  assert.deepEqual(events(stepId, 'chain.step').map((event) => event.data), [{ chainId: id, step: 1, of: 2, title: 'Milestone 1', plannedIn: planner.id }])

  const brief = typed(stepId)[0] ?? ''
  assert.match(brief, /^Step 1 of 2 of the chain "Milestone 1"[\s\S]*This step: Passkeys\nSign in with a passkey/)
  // The plugin says the prompt came: the chat shows it as the chain's, not the person's.
  r.chats.receive(stepId, [{ type: 'prompt', text: brief, origin: { kind: 'composer' } }])
  assert.equal(events(stepId, 'prompt').at(-1)?.data.chain, true)
  // The planner hears nothing of it: no step from a planner.
  await assert.rejects(r.chains.draft(stepId, { title: 'x', goal: 'y', steps: STEPS }), /a step of a chain/)
})

test("while the chain runs, a step's questions take the recommended option and its plan is approved; other requests wait for the person", async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  const signal = new AbortController().signal
  const question = { questions: [{ question: 'Which store?', options: [{ label: 'SQLite' }, { label: 'Postgres (Recommended)' }] }] }
  assert.deepEqual(await r.chats.ask(stepId, { tool: 'AskUserQuestion', input: question, canAlways: false }, signal), {
    allow: true,
    always: false,
    answers: ['Postgres (Recommended)'],
  })
  assert.equal(events(stepId, 'permission.answer').at(-1)?.data.auto, true)
  assert.deepEqual(await r.chats.ask(stepId, { tool: 'ExitPlanMode', input: { plan: '1. Do it' }, canAlways: false }, signal), { allow: true, always: false })

  void r.chats.ask(stepId, { tool: 'Bash', input: { command: 'rm -rf build' }, canAlways: true }, signal)
  assert.equal(r.chats.get(stepId).asks.length, 1)
  await until('a notice', () => r.notices.some((notice) => /Step 1 needs you: Claude Code asks to use Bash/.test(notice.body)))
  assert.equal(r.notices.at(-1)?.url, `/c/${stepId}`)

  // Paused, it is the person's again.
  await r.chains.pauseByPerson(id)
  void r.chats.ask(stepId, { tool: 'AskUserQuestion', input: question, canAlways: false }, signal)
  assert.equal(r.chats.get(stepId).asks.length, 2)
})

test("a step's work is accepted into the chain's branch once its checks pass, and the next step starts with what it did", async () => {
  const id = await started()
  const first = chain(id).steps[0]?.chatId as string
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain(id).steps[1]?.chatId !== null)
  assert.equal(chain(id).steps[0]?.state, 'accepted')
  assert.deepEqual(chain(id).steps[0]?.pull, { number: 7, url: 'https://github.com/acme/shop/pull/7', title: 'Add passkeys.py' })
  assert.match(git(project, 'show', 'origin/release/1:passkeys.py'), /passkeys\.py/)
  assert.equal(r.chats.get(first).status, 'stopped')

  const second = chain(id).steps[1]?.chatId as string
  assert.equal(git(r.chats.get(second).worktree as string, 'rev-parse', 'HEAD'), git(project, 'rev-parse', 'origin/release/1'))
  connect(second)
  assert.match(typed(second)[0] ?? '', /1\. Passkeys \(pull request #7\)\nAdds \*\*passkeys\.py\*\*\.[\s\S]*This step: Passkey settings \(issue #12/)

  await finish(second, 8, 'settings.py', 'SUCCESS')
  await until('the chain done', () => chain(id).state === 'done')
  assert.match(events(planner.id, 'notice').at(-1)?.data.text as string, /The chain "Milestone 1" is done: its 2 steps are in release\/1/)
  assert.match(r.notices.at(-1)?.body ?? '', /Done: 2 steps merged into release\/1/)
})

test('failing checks go back to the step, as the chain, a few times; then the chain pauses for the person', async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  for (const round of [1, 2, 3]) {
    await finish(stepId, 7, `try${round}.py`, 'FAILURE')
    await until(`send-back ${round}`, () => events(stepId, 'work.returned').length === round)
    assert.equal(events(stepId, 'work.returned').at(-1)?.data.by, 'chain')
    assert.equal(chain(id).steps[0]?.sentBack, round)
  }
  await until('the message', () => r.chats.get(stepId).queue.some((message) => /^Not accepted yet, says the chain: its checks failed on GitHub\. Read why \(`gh pr checks 7`/.test(message)) || typed(stepId).some((text) => /says the chain: its checks failed/.test(text)))
  await finish(stepId, 7, 'try4.py', 'FAILURE')
  await until('the pause', () => chain(id).state === 'paused')
  assert.match(chain(id).reason ?? '', /step 1 came back 3 times and still: its checks failed on GitHub/)
  assert.match(events(stepId, 'notice').at(-1)?.data.text as string, /The chain paused here for you/)
  assert.match(r.notices.at(-1)?.body ?? '', /^Paused: /)
})

test('a step whose work conflicts with the branch is sent back to merge it in', async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS', 'CONFLICTING')
  await until('send-back', () => events(stepId, 'work.returned').length === 1)
  assert.match(events(stepId, 'work.returned')[0]?.data.note as string, /conflicts with release\/1.*git merge origin\/release\/1/)
  assert.equal(chain(id).steps[0]?.state, 'working')
})

test('a step that ends its turn without its work is nudged to go on, twice; then the chain pauses', async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  const turn = (reason = 'answer') => {
    r.chats.receive(stepId, [
      { type: 'prompt', text: typed(stepId).at(-1) ?? '', origin: { kind: 'composer' } },
      { type: 'turn.end', turnId: `t${Math.random()}`, reason, answer: 'Which colour do you want?' },
    ])
  }
  turn('aborted')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(typed(stepId).length, 1, 'a turn the person interrupted is theirs')
  for (const nudge of [1, 2]) {
    turn()
    await until(`nudge ${nudge}`, () => typed(stepId).length === 1 + nudge)
    assert.match(typed(stepId).at(-1) ?? '', /^Nobody is reading along: this step runs unattended/)
  }
  turn()
  await until('the pause', () => chain(id).state === 'paused')
  assert.match(chain(id).reason ?? '', /step 1 ended its turn 3 times without presenting its work; it said last: “Which colour do you want\?”/)
})

test("a step that is blocked pauses the chain; resumed, the step is told to go on; stopped, it is the person's own", async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  await assert.rejects(r.chains.blocked(planner.id, { why: 'x' }), /no step of a chain/)
  await assert.rejects(r.chains.blocked(stepId, { why: '' }), /give why/)
  assert.match(await r.chains.blocked(stepId, { why: 'The brief wants SQLite, the code uses Postgres.' }), /The chain is paused for the person/)
  assert.equal(chain(id).state, 'paused')
  assert.match(chain(id).reason ?? '', /Step 1 is blocked: The brief wants SQLite/)
  await assert.rejects(r.chains.blocked(stepId, { why: 'again' }), /not running: the person is here/)

  r.chats.receive(stepId, [{ type: 'prompt', text: typed(stepId)[0] ?? '', origin: { kind: 'composer' } }])
  await r.chains.resume(id)
  assert.equal(chain(id).state, 'running')
  await until('told to go on', () => typed(stepId).some((text) => /^The person resumed the chain: go on with your step/.test(text)))

  await r.chains.stop(id)
  assert.equal(chain(id).state, 'stopped')
  assert.deepEqual(
    chain(id).steps.map((step) => step.state),
    ['working', 'dropped'],
  )
  void r.chats.ask(stepId, { tool: 'AskUserQuestion', input: { questions: [{ question: 'Q?', options: [{ label: 'A' }] }] }, canAlways: false }, new AbortController().signal)
  assert.equal(r.chats.get(stepId).asks.length, 1)
})

test('a chain the hub was running goes on after it restarts: work accepted meanwhile moves it on', async () => {
  const id = await started()
  const stepId = chain(id).steps[0]?.chatId as string
  // The hub stops while the work waits on its checks; the person accepts it meanwhile.
  await r.chains.pauseByPerson(id)
  await finish(stepId, 7, 'passkeys.py', 'SUCCESS')
  r.store.updateChain(id, { state: 'running' })
  r.chains.close()
  await r.acceptance.accept(stepId, r.store.openWork(stepId)?.id as string)
  const again = new Chains(r.store, r.chats, r.acceptance, { timing: { checkEveryMs: 20, quietMs: 0, settleMs: 10 } })
  again.open()
  try {
    await until('step 2', () => chain(id).steps[1]?.chatId !== null)
    assert.equal(chain(id).steps[0]?.state, 'accepted')
    assert.equal(chain(id).steps[0]?.summary, 'Adds **passkeys.py**.')
  } finally {
    await again.close()
  }
})
