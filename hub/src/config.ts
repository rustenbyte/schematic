import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

/** Settings of the hub, from `<dataDir>/config.json` over these defaults. */
export type Config = {
  /** The web app's port, on 127.0.0.1 only (`tailscale serve` puts it on the tailnet). */
  port: number
  /** Where the database, the link socket and the launchers live (0700). */
  dataDir: string
  /** Folders whose git repositories (one level down) are projects. */
  roots: string[]
  /** More project folders, anywhere. */
  pinned: string[]
  /** Tailscale logins (`Tailscale-User-Login`) allowed through `tailscale serve`; empty refuses every tailnet request. */
  allowedLogins: string[]
  claudeBin: string
  tmuxBin: string
  /** The plugin folder each chat's claude loads with `--plugin-dir`. */
  pluginDir: string
  /** The built web app. */
  webDir: string
  /** schematic's CLI, by default this repository's own (`uv sync` in schematic/); an empty string turns maps off. */
  schematicBin: string
  /** GitHub's CLI, logged in as the person: the GitHub surface reads with it. An empty string turns that surface off. */
  ghBin: string
  /** A chat idle this long is stopped (its claude exits); the next message resumes it. 0 never stops. */
  idleStopMinutes: number
  /**
   * How long the hub holds one of the plugin's requests for a permission before it tells it to ask again: under the ten
   * minutes a plugin's request may last. The permission itself stays open until it is answered.
   */
  permissionHoldSeconds: number
  /** The contact the push services see in each notification's signature (VAPID `sub`): a `mailto:` or `https:` URL. */
  pushSubject: string
  /** Whether each new chat in a git project works in a worktree of its own, on its own branch (worktrees.ts). */
  worktrees: boolean
  /** whisper.cpp's server, which turns speech into text on this Mac (speech.ts). An empty string turns speech off. */
  whisperServer: string
  /** The Whisper model it loads (`ggml-large-v3-turbo.bin`). */
  whisperModel: string
  /** The voice-detection model that skips silence (`ggml-silero-v5.1.2.bin`); an empty string goes without. */
  whisperVadModel: string
  /** The language spoken, as Whisper names it (`nl`), or `auto` to detect it each time. */
  speechLanguage: string
  /** Words Whisper is told to expect, so code words come out as written; the project's name is added. */
  speechPrompt: string
  /** whisper.cpp unused this long is stopped, to give its memory back; the next recording starts it. 0 never stops. */
  speechIdleMinutes: number
  /**
   * The ports a chat's app is shown on, on 127.0.0.1 only: each an origin of its own, apart from the hub's
   * (app-proxy.ts). `ops/tailscale-serve.sh` puts them on the tailnet too, for the phone.
   */
  appPorts: number[]
  /** The script the app proxy adds to an app's pages, for pointing at its elements (TypeScript, its types stripped). */
  overlayFile: string
  /** Mark up, which the overlay loads the first time it is wanted (TypeScript, its types stripped). */
  markupFile: string
  /**
   * Windows only, where the plugin's link is no Unix socket: the port it listens on, on 127.0.0.1 only (link.ts).
   * 0 takes a free one at each start, which the chats that run then lose.
   */
  linkPort: number
  /** Windows only, where there is no tmux: the Python that runs each chat's terminal (conpty.ts). Any Python 3.11 or later. */
  pythonBin: string
  /**
   * Windows only: Claude Code's own folder (its login, its conversations), where it is not `~/.claude`. Said here
   * rather than by CLAUDE_CONFIG_DIR alone: a managed desktop drops the person's variables at each sign-in, and claude
   * then starts in an empty folder, not logged in. An empty string leaves it to the variable.
   */
  claudeConfigDir: string
}

export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (process.platform === 'win32' && path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

const repo = resolve(import.meta.dirname, '../..')

/** A program on the PATH, by its file's name; an empty string when it is not there. */
function onPath(name: string, env: NodeJS.ProcessEnv): string {
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (folder !== '' && existsSync(join(folder, name))) return join(folder, name)
  }
  return ''
}

/**
 * What differs on Windows: there is no tmux and no Homebrew, a Python environment keeps its programs in `Scripts`,
 * claude and gh are where the person put them (the PATH), and speech is off (whisper.cpp is set up for the Mac).
 */
function windowsDefaults(env: NodeJS.ProcessEnv): Partial<Config> {
  const claude = '~/.local/bin/claude.exe'
  return {
    claudeBin: existsSync(expandHome(claude)) ? claude : onPath('claude.exe', env) || claude,
    tmuxBin: '',
    schematicBin: join(repo, 'schematic/.venv/Scripts/schematic.exe'),
    pythonBin: join(repo, 'schematic/.venv/Scripts/python.exe'),
    ghBin: onPath('gh.exe', env),
    whisperServer: '',
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Config {
  const dataDir = expandHome(env.CI_DATA_DIR ?? '~/.schematic')
  let file: Partial<Config> = {}
  try {
    file = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) as Partial<Config>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const config: Config = {
    port: 4400,
    dataDir,
    roots: ['~/dev/projects'],
    pinned: [],
    allowedLogins: [],
    claudeBin: '~/.local/bin/claude',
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
    whisperModel: '~/.schematic/models/ggml-large-v3-turbo.bin',
    whisperVadModel: '~/.schematic/models/ggml-silero-v5.1.2.bin',
    speechLanguage: 'nl',
    speechPrompt: 'Claude, schematic, hub, tmux, composer, chat, branch, commit, pull request, worktree, Angular, TypeScript.',
    speechIdleMinutes: 10,
    appPorts: [4410, 4411, 4412, 4413, 4414, 4415, 4416, 4417, 4418, 4419],
    overlayFile: join(repo, 'web/src/overlay/overlay.ts'),
    markupFile: join(repo, 'web/src/overlay/markup.ts'),
    linkPort: 4399,
    pythonBin: '',
    claudeConfigDir: '',
    ...(platform === 'win32' ? windowsDefaults(env) : {}),
    ...file,
  }
  if (env.CI_PORT !== undefined) config.port = Number(env.CI_PORT)
  return {
    ...config,
    roots: config.roots.map(expandHome),
    pinned: config.pinned.map(expandHome),
    claudeBin: expandHome(config.claudeBin),
    tmuxBin: expandHome(config.tmuxBin),
    pluginDir: expandHome(config.pluginDir),
    webDir: expandHome(config.webDir),
    schematicBin: config.schematicBin === '' ? '' : expandHome(config.schematicBin),
    ghBin: config.ghBin === '' ? '' : expandHome(config.ghBin),
    whisperServer: config.whisperServer === '' ? '' : expandHome(config.whisperServer),
    whisperModel: expandHome(config.whisperModel),
    whisperVadModel: config.whisperVadModel === '' ? '' : expandHome(config.whisperVadModel),
    overlayFile: expandHome(config.overlayFile),
    markupFile: expandHome(config.markupFile),
    pythonBin: config.pythonBin === '' ? '' : expandHome(config.pythonBin),
    claudeConfigDir: config.claudeConfigDir === '' ? '' : expandHome(config.claudeConfigDir),
  }
}

/** Puts the settings' `claudeConfigDir` in the hub's environment, which each claude it starts on Windows gets. */
export function useClaudeConfigDir(config: Pick<Config, 'claudeConfigDir'>, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32' && config.claudeConfigDir !== '') env.CLAUDE_CONFIG_DIR = config.claudeConfigDir
}

/**
 * The folder of a chat's pictures: those the person's markup of its app came with (markup.ts). Its claude may read
 * them without asking (`--add-dir`); they go with the chat.
 */
export function shotsFolder(dataDir: string, chatId: string): string {
  return join(dataDir, 'shots', chatId)
}
