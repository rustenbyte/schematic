import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { removeFolder } from './testing.ts'

// The chats' terminals on Windows (conpty.ts, conpty_host.py): real pseudoconsoles, with cmd.exe where a chat has
// claude. Windows only, as the code is: it is loaded here only where it runs.

/** A Python to run the hosts with: the engine's own (`uv sync` in schematic/), else the one on the PATH. */
function python(): string | undefined {
  const engines = resolve(import.meta.dirname, '../../schematic/.venv/Scripts/python.exe')
  if (existsSync(engines)) return engines
  try {
    return execFileSync('where', ['python'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0] || undefined
  } catch {
    return undefined
  }
}

const found = process.platform === 'win32' ? python() : undefined
const windows = { skip: process.platform !== 'win32' ? 'only Windows has pseudoconsoles' : found === undefined ? 'no Python to run a terminal with' : false }
const conpty = process.platform === 'win32' ? await import('./conpty.ts') : undefined

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
let run: string
let terminal: InstanceType<NonNullable<typeof conpty>['ConPty']>
beforeEach(async () => {
  if (conpty === undefined || found === undefined) return
  run = await mkdtemp(join(tmpdir(), 'ci-conpty-'))
  terminal = new conpty.ConPty(found, run)
})
afterEach(async () => {
  if (conpty === undefined || found === undefined) return
  for (const name of await terminal.list()) await terminal.kill(name)
  await removeFolder(run)
})

/** The screen's lines that hold something, once `wanted` shows on it. */
async function shown(name: string, wanted: RegExp): Promise<string[]> {
  let lines: string[] = []
  for (let tries = 0; tries < 100; tries++) {
    lines = (await terminal.capture(name)).split('\n').filter((line) => line.trim() !== '')
    if (lines.some((line) => wanted.test(line))) return lines
    await sleep(100)
  }
  assert.fail(`the screen never showed ${wanted}: ${JSON.stringify(lines.slice(-6))}`)
}

test('a session runs a program in a terminal of its own: what is typed reaches it, and its screen is read', windows, async () => {
  await terminal.launch('ci-one', { cwd: run, argv: ['cmd.exe', '/d'], env: { CI_SECRET: 'kept-off-the-command-line' } })
  assert.deepEqual(await terminal.list(), ['ci-one'])
  await shown('ci-one', />$/)
  // Its own variables reach the program, and a message is typed whole, then entered.
  await terminal.type('ci-one', 'echo the secret is %CI_SECRET%, é too')
  assert.ok((await shown('ci-one', /^the secret is/)).includes('the secret is kept-off-the-command-line, é too'))
  // The keys the app's console has, by tmux's names.
  await terminal.keys('ci-one', ['e', 'c', 'h', 'o', 'Space', 'n', 'o', 'BSpace', 'BSpace', 'y', 'e', 's', 'Enter'])
  assert.ok((await shown('ci-one', /^yes$/)).includes('yes'))
  // The screen is 120 wide and 45 high, as tmux's sessions are.
  const screen = await terminal.capture('ci-one')
  assert.equal(screen.split('\n').length, 46, 'a line for each of the 45 rows, each ended')
})

test('the secret a session is started with is on no command line, and in no file once it runs', windows, async () => {
  await terminal.launch('ci-two', { cwd: run, argv: ['cmd.exe', '/d'], env: { CI_SECRET: 'not-to-be-seen-0193' } })
  await shown('ci-two', />$/)
  const lines = execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'conpty_host' } | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8', windowsHide: true })
  assert.match(lines, /conpty_host\.py/)
  assert.doesNotMatch(lines, /not-to-be-seen-0193/)
  for (const file of await readdir(run)) assert.doesNotMatch(await readFile(join(run, file), 'utf8'), /not-to-be-seen-0193/)
})

test('a session ends when it is killed, with all it started, and its name is free at once', windows, async () => {
  await terminal.launch('ci-three', { cwd: run, argv: ['cmd.exe', '/d'], env: {} })
  await shown('ci-three', />$/)
  await terminal.type('ci-three', 'title ci-three-inner && cmd /d')
  await sleep(500)
  const { pid } = JSON.parse(await readFile(join(run, 'term-ci-three.json'), 'utf8')) as { pid: number }
  await terminal.kill('ci-three')
  assert.deepEqual(await terminal.list(), [])
  // The name can be used again at once: a chat restarts on its own name (/model, /effort).
  await terminal.launch('ci-three', { cwd: run, argv: ['cmd.exe', '/d'], env: {} })
  assert.deepEqual(await terminal.list(), ['ci-three'])
  // The first session's host is gone a moment later, and took its programs with it.
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let tries = 0; tries < 80 && alive(); tries++) await sleep(100)
  assert.equal(alive(), false)
  assert.deepEqual(await terminal.list(), ['ci-three'])
  await assert.rejects(terminal.type('ci-none', 'hello'), /no terminal ci-none/)
  await terminal.kill('ci-none')
})

test('what a session starts ends with it, but for a program that asks to leave its job, as ops\\hub.ps1 starts the hub', windows, async () => {
  // Both out of the session's console, whose close would end them: the job alone decides here.
  const script = [
    'import subprocess, sys',
    "sleep = [getattr(sys, '_base_executable', sys.executable), '-c', 'import time; time.sleep(30)']",
    'kept = subprocess.Popen(sleep, creationflags=subprocess.DETACHED_PROCESS)',
    'left = subprocess.Popen(sleep, creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_BREAKAWAY_FROM_JOB)',
    "print('pids', kept.pid, left.pid, flush=True)",
    'kept.wait()',
  ].join('; ')
  await terminal.launch('ci-six', { cwd: run, argv: [found ?? 'python', '-c', script], env: {} })
  const line = (await shown('ci-six', /^pids \d+ \d+$/)).find((row) => row.startsWith('pids ')) ?? ''
  const [kept = Number.NaN, left = Number.NaN] = line.split(' ').slice(1).map(Number)
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  try {
    await terminal.kill('ci-six')
    for (let tries = 0; tries < 80 && alive(kept); tries++) await sleep(100)
    assert.equal(alive(kept), false, 'a program the session started ends with it')
    assert.equal(alive(left), true, 'a program that left the job runs on')
  } finally {
    if (alive(left)) process.kill(left)
  }
})

test('a program that ends with an error says so, and its screen stays to be read', windows, async () => {
  await terminal.launch('ci-four', { cwd: run, argv: ['cmd.exe', '/d', '/c', 'echo it went wrong & exit 3'], env: {} })
  const lines = await shown('ci-four', /exited with code 3/)
  assert.deepEqual(lines.slice(-2), ['it went wrong', 'claude exited with code 3'])
  assert.deepEqual(await terminal.list(), ['ci-four'])
})

test('a session that cannot start says why', windows, async () => {
  await assert.rejects(terminal.launch('ci-five', { cwd: join(run, 'not-there'), argv: ['cmd.exe'], env: {} }), /the terminal did not start: .*not-there/)
  assert.deepEqual(await terminal.list(), [])
  await assert.rejects(terminal.start(), /started with launch/)
})

test('a session whose host is gone is not listed, and its file is cleared away', windows, async () => {
  await writeFile(join(run, 'term-ci-gone.json'), JSON.stringify({ pid: 4, port: 9, token: 'x' }))
  await writeFile(join(run, 'term-ci-bad.json'), 'not json')
  assert.deepEqual(await terminal.list(), [])
  assert.deepEqual((await readdir(run)).filter((file) => file === 'term-ci-gone.json'), [])
})

test('the keys are what a terminal sends for them, and a session starts without the variables of another claude', windows, () => {
  assert.ok(conpty !== undefined)
  assert.deepEqual(['Enter', 'Escape', 'Up', 'Down', 'Right', 'Left', 'Tab', 'BTab', 'Space', 'BSpace', 'C-c', 'C-x', 'C-s', 'y', '3'].map(conpty.keyBytes), ['\r', '\x1b', '\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\t', '\x1b[Z', ' ', '\x7f', '\x03', '\x18', '\x13', 'y', '3'])
  const kept = conpty.sessionEnvironment({ Path: 'C:\\bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', claude_code_sse_port: '1', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\git\\bash.exe', CLAUDE_CONFIG_DIR: 'H:\\claude', CI_DATA_DIR: 'x', CI_PORT: '4455', CI_KEPT_BY: 'hub.ps1', USERPROFILE: 'C:\\Users\\me' })
  assert.deepEqual(kept, { Path: 'C:\\bin', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\git\\bash.exe', CLAUDE_CONFIG_DIR: 'H:\\claude', USERPROFILE: 'C:\\Users\\me' })
})

test("a Python environment's python.exe stands for its base interpreter, which runs the host", windows, async () => {
  assert.ok(conpty !== undefined)
  const scripts = join(run, 'venv', 'Scripts')
  assert.equal(conpty.basePython('C:\\Python\\python.exe'), 'C:\\Python\\python.exe')
  await mkdir(scripts, { recursive: true })
  await writeFile(join(run, 'venv', 'pyvenv.cfg'), 'home = C:\\Python315\r\nimplementation = CPython\r\n')
  assert.equal(conpty.basePython(join(scripts, 'python.exe')), 'C:\\Python315\\python.exe')
})
