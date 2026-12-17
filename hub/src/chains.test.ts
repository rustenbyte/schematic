import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Chains, type ChainView, recommended, stepPrompt, stepsOf } from './chains.ts'
import type { ChatView } from './chats.ts'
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
let notices: Notice[]
/** The workflow Claude drafts the chain in. */
let planner: ChatView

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
  notices = []
  chains = new Chains(r.store, r.chats, r.acceptance, { notify: (notice) => notices.push(notice), everyMs: 60_000, quietMs: 0, settleMs: 10 })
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
  const done = { ...one!, accepted: { pull: 7, summary: `Adds passkeys.${' Long.'.repeat(400)}` } }
  const told = stepPrompt({ title: 'Milestone 1', goal: 'Passkeys for the shop.', base: 'release/1', steps: [done, two!, three!] }, 1)
  assert.match(told, /^Step 2 of 3 of the chain "Milestone 1", onto release\/1\. It runs unattended/)
  assert.match(told, /The chain as a whole:\nPasskeys for the shop\./)
  assert.match(told, /merged into release\/1.*\n1\. Passkeys \(pull request #7\)\nAdds passkeys\./)
  assert.ok(told.length < 2500, 'a summary is told cut short')
  assert.match(told, /This step: Passkey settings\nLet the person name their passkeys/)
  assert.match(told, /leave their work to them\.\n3\. Docs/)
  assert.match(told, /gh pr create --base release\/1.*work_ready/)
})

test("Claude's draft is checked and a new one takes its place; the person changes a draft, and nothing once it runs", async () => {
  await assert.rejects(draft({ steps: [] }), /give the chain its steps/)
  await assert.rejects(draft({ steps: Array.from({ length: 21 }, () => STEPS[0]) }), /at most 20 steps/)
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

test("New chain: a workflow of its own plans the steps, told in the person's words; Claude's draft there fills that chain in", async () => {
  await assert.rejects(chains.plan(project, {}), /choose a milestone, or say what the chain should do/)
  await assert.rejects(chains.plan(project, { milestone: { number: 0, title: 'M' } }), /a milestone is known by its number/)
  await assert.rejects(chains.plan(project, { request: 'Passkeys.', base: 'release/9' }), /origin has no branch release\/9/)
  assert.deepEqual(chains.list(project), [])

  const planned = await chains.plan(project, { milestone: { number: 1, title: 'Milestone 1' }, request: 'Passkeys before settings.', base: 'origin/release/1' })
  assert.equal(planned.state, 'planning')
  assert.equal(planned.title, 'Milestone 1')
  assert.equal(planned.goal, 'Passkeys before settings.')
  assert.equal(planned.base, 'release/1')
  assert.deepEqual(planned.steps, [])
  const planning = r.chats.get(planned.chatId)
  assert.equal(planning.title, 'Plan chain: Milestone 1')
  assert.equal(planning.base, 'release/1')
  connect(planned.chatId)
  await until('the ask', () => typed(planned.chatId).length === 1)
  assert.match(
    typed(planned.chatId)[0] ?? '',
    /^Plan the milestone "Milestone 1" \(#1 on GitHub\) as a chain of workflows onto release\/1\.\n\nPasskeys before settings\.\n\nFirst learn what the work is: the milestone and its issues \(gh\), the schema and the code\.[\s\S]*chain_plan \(base release\/1\)\. Change nothing yourself/,
  )
  await assert.rejects(chains.act(planned.id, 'start'), /still planning its steps/)
  await assert.rejects(chains.edit(planned.id, { title: 'M1' }), /only a draft changes/)

  // Drafted there without a branch: the one the person asked for, in the chain planned.
  assert.match(await chains.draft(planned.chatId, { title: 'Milestone 1', goal: 'Passkeys for the shop.', steps: STEPS }), /onto release\/1/)
  assert.equal(chains.list(project).length, 1)
  assert.equal(chain().id, planned.id)
  assert.equal(chain().state, 'draft')
  assert.equal(chain().base, 'release/1')
  assert.equal(chain().goal, 'Passkeys for the shop.')
})

test('a chain not started is discarded, and the workflow it was planned in stays; a running one is stopped instead', async () => {
  const planned = await chains.plan(project, { request: `Passkeys for the shop, ${'and more '.repeat(20)}\nThen settings.` })
  assert.equal(planned.base, '', 'Claude chooses the branch')
  assert.ok(planned.title.length <= 80 && planned.title.startsWith('Passkeys for the shop, and more'))
  connect(planned.chatId)
  await until('the ask', () => typed(planned.chatId).length === 1)
  assert.match(typed(planned.chatId)[0] ?? '', /^Plan a chain of workflows onto the branch its work belongs on\.\n\nPasskeys[\s\S]*Then settings\.\n\nFirst learn what the work is: the schema and the code\.[\s\S]*with chain_plan\. Change nothing/)
  await chains.act(planned.id, 'discard')
  assert.deepEqual(chains.list(project), [])
  assert.equal(r.chats.get(planned.chatId).archived, false)

  await draft()
  await chains.act(chain().id, 'discard')
  assert.deepEqual(chains.list(project), [])
  await draft()
  await chains.act(chain().id, 'start')
  await assert.rejects(chains.act(chain().id, 'discard'), /only a chain not started is discarded: stop this one instead/)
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

test("a step's work is accepted into the chain's branch once its checks pass, and the next step starts with what it did", async () => {
  await started()
  const first = stepChat(0)
  await finish(first, 7, 'passkeys.py', 'SUCCESS')
  await until('step 2', () => chain().steps[1]?.chatId !== null)
  assert.deepEqual(chain().steps[0]?.accepted, { pull: 7, summary: 'Adds **passkeys.py**.' })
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
  assert.match(chain().reason ?? '', /step 1 went back 3 times, and still its checks fail on GitHub/)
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
  assert.match(chain().reason ?? '', /step 1 ended its turn without presenting its work: “Which colour do you want\?”/)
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
  assert.deepEqual(chain().steps[0]?.accepted, { pull: 7, summary: 'Adds **passkeys.py**.' })
})
