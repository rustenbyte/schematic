import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { loadConfig, useClaudeConfigDir } from './config.ts'

const repo = resolve(import.meta.dirname, '../..')
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ci-config-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test('on the Mac the settings are what they were before the hub also ran on Windows', () => {
  assert.deepEqual(loadConfig({ CI_DATA_DIR: dir }, 'darwin'), {
    port: 4400,
    dataDir: dir,
    roots: [join(homedir(), 'dev/projects')],
    pinned: [],
    allowedLogins: [],
    claudeBin: join(homedir(), '.local/bin/claude'),
    tmuxBin: '/opt/homebrew/bin/tmux',
    pluginDir: join(repo, 'plugin'),
    webDir: join(repo, 'web/dist/web/browser'),
    schematicBin: join(repo, 'schematic/.venv/bin/schematic'),
    ghBin: '/opt/homebrew/bin/gh',
    idleStopMinutes: 60,
    permissionHoldSeconds: 540,
    pushSubject: 'mailto:schematic@example.com',
    worktrees: true,
    whisperServer: '/opt/homebrew/bin/whisper-server',
    whisperModel: join(homedir(), '.schematic/models/ggml-large-v3-turbo.bin'),
    whisperVadModel: join(homedir(), '.schematic/models/ggml-silero-v5.1.2.bin'),
    speechLanguage: 'nl',
    speechPrompt: 'Claude, schematic, hub, tmux, composer, chat, branch, commit, pull request, worktree, Angular, TypeScript.',
    speechIdleMinutes: 10,
    appPorts: [4410, 4411, 4412, 4413, 4414, 4415, 4416, 4417, 4418, 4419],
    overlayFile: join(repo, 'web/src/overlay/overlay.ts'),
    markupFile: join(repo, 'web/src/overlay/markup.ts'),
    // Read on Windows only.
    linkPort: 4399,
    pythonBin: '',
    claudeConfigDir: '',
  })
})

test('on Windows there is no tmux, Homebrew or speech: programs are in Scripts, and on the PATH', async () => {
  await writeFile(join(dir, 'gh.exe'), '')
  const config = loadConfig({ CI_DATA_DIR: dir, PATH: dir }, 'win32')
  assert.equal(config.tmuxBin, '')
  assert.equal(config.whisperServer, '')
  assert.equal(config.schematicBin, join(repo, 'schematic/.venv/Scripts/schematic.exe'))
  assert.equal(config.pythonBin, join(repo, 'schematic/.venv/Scripts/python.exe'))
  assert.equal(config.ghBin, join(dir, 'gh.exe'))
  assert.match(config.claudeBin, /claude\.exe$/)
  assert.equal(config.linkPort, 4399)
  // Without gh on the PATH the GitHub surface is off, as with an empty ghBin anywhere.
  assert.equal(loadConfig({ CI_DATA_DIR: dir, PATH: join(dir, 'empty') }, 'win32').ghBin, '')
})

test('what config.json says stands over the defaults, on each platform', async () => {
  await writeFile(join(dir, 'config.json'), JSON.stringify({ port: 4500, claudeBin: '~/tools/claude', ghBin: '', linkPort: 4390 }))
  for (const platform of ['darwin', 'win32'] as const) {
    const config = loadConfig({ CI_DATA_DIR: dir }, platform)
    assert.deepEqual([config.port, config.claudeBin, config.ghBin, config.linkPort], [4500, join(homedir(), 'tools/claude'), '', 4390])
  }
  assert.equal(loadConfig({ CI_DATA_DIR: dir, CI_PORT: '4455' }, 'darwin').port, 4455)
})

test('on Windows claude gets the folder config.json names, whatever the variable says or lacks', async () => {
  await writeFile(join(dir, 'config.json'), JSON.stringify({ claudeConfigDir: '~/tools/.claude' }))
  const config = loadConfig({ CI_DATA_DIR: dir }, 'win32')
  const named = join(homedir(), 'tools/.claude')
  for (const env of [{}, { CLAUDE_CONFIG_DIR: 'C:\\other' }] as NodeJS.ProcessEnv[]) {
    useClaudeConfigDir(config, env, 'win32')
    assert.equal(env.CLAUDE_CONFIG_DIR, named)
  }
  // Not named, the variable stays as it is; on the Mac it is never touched.
  const kept: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: 'C:\\other' }
  useClaudeConfigDir({ claudeConfigDir: '' }, kept, 'win32')
  useClaudeConfigDir(config, kept, 'darwin')
  assert.deepEqual(kept, { CLAUDE_CONFIG_DIR: 'C:\\other' })
})
