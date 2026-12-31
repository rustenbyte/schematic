import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { UserError } from './chats.ts'
import { commandOf } from './command.ts'
import type { Config } from './config.ts'
import { repoOf } from './new-project.ts'
import { repoOfUrl } from './projects.ts'
import { firstSentence, type SkillGroup, type Skills } from './skills.ts'
import type { Store } from './store.ts'

/** A marketplace the person's Claude Code uses: a repository with a list of plugins. `own` where it is not Anthropic's. */
export type PluginSource = { name: string; repo: string | null; own: boolean; plugins: number }

/** A plugin the person could add. */
export type Addable = {
  id: string
  name: string
  /** When to use it, and the moment it is for: the model's line, else its description's first sentence and no moment. */
  when: string
  group: SkillGroup | null
  description: string
  source: string
  installs: number | null
}

/** A plugin they added; `newer` is the version its source has now, where that is another. */
export type Added = { id: string; name: string; source: string; version: string | null; newer: string | null; enabled: boolean }

export type AddView = { sources: PluginSource[]; plugins: Addable[]; installed: Added[]; writing: boolean }

type Named = { name: string; what: string }

/** What is in a plugin, told before it is installed: what it adds, and what of it runs on this machine as the person. */
export type PluginContents = {
  id: string
  version: string | null
  /** Where these files are read from: a repository at a commit (none where it is not pinned to one). */
  repo: string | null
  commit: string | null
  url: string | null
  skills: Named[]
  commands: Named[]
  agents: Named[]
  /** The moments its hooks run at, by Claude Code's names for them; null without hooks. */
  hooks: string[] | null
  /** Its MCP servers: each a program started here, or an address it connects to. */
  servers: Named[]
  languages: string[]
  scripts: number
  /** What was shown, for Install to name: only a plugin looked into is installed, and only as it was shown. */
  print: string
}

type Market = { name: string; repo: string | null; folder: string }
type Entry = { id: string; name: string; description: string; market: string; source: unknown; installs: number | null }
type Installed = { id: string; version: string | null; enabled: boolean }
type Catalogue = { at: number; markets: Market[]; available: Entry[]; installed: Installed[] }

/** A plugin's files, wherever they are: their paths in it, and the text of some. */
type Files = { paths: string[]; read: (paths: readonly string[]) => Promise<Map<string, string>>; repo: string | null; commit: string | null; path: string }

const REFRESHED = 'skills.refreshed'
const REFRESH_MS = 24 * 60 * 60 * 1000
/** The lists are read again after this long, and after each change made here. */
const FRESH_MS = 60 * 1000
const OFFICIAL = 'anthropics/'
const LIST_LIMIT = 64 * 1024 * 1024
const FILE_LIMIT = 200 * 1024
/** At most so many files of a plugin are read to say what is in it. */
const READ_LIMIT = 80
const PATHS_LIMIT = 20_000
/** A plugin's id: its name and its source's. Neither starts with a dash, which a command would read as an option. */
const ID = /^[A-Za-z0-9_][\w.-]*@[A-Za-z0-9_][\w.-]*$/
const SCRIPT = /\.(sh|bash|zsh|py|rb|pl|js|cjs|mjs|ts|cts|mts|ps1|bat|cmd|php|exe)$/i

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function parsed(text: string | undefined): Record<string, unknown> {
  try {
    return record(JSON.parse(text ?? 'null'))
  } catch {
    return {}
  }
}

/** A path inside a plugin as its manifest writes it (`./skills/x/`), without what leads out of it. */
function inside(path: string): string | null {
  const parts = path.replaceAll('\\', '/').split('/').filter((part) => part !== '' && part !== '.')
  return parts.includes('..') || path.startsWith('/') ? null : parts.join('/')
}

function list(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((path) => (typeof path === 'string' ? (inside(path) ?? []) : []))
}

/** The `description` in a skill's or command's front matter: on one line, quoted or not, or folded over several. */
export function describedAs(text: string): string {
  const front = /^---\r?\n(.*?)\r?\n---/s.exec(text)?.[1]
  if (front === undefined) return ''
  const lines = front.split(/\r?\n/)
  const at = lines.findIndex((line) => /^description\s*:/.test(line))
  if (at === -1) return ''
  const first = lines[at]!.replace(/^description\s*:\s*/, '').trim()
  const more: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(line) && line.trim() !== '') break
    more.push(line.trim())
  }
  const all = [/^[|>][+-]?$/.test(first) ? '' : first, ...more].join(' ').replaceAll(/\s+/g, ' ').trim()
  return all.replace(/^(["'])(.*)\1$/, '$2')
}

/** Each entry of what a plugin's servers are named by, in a few words: what is started here, or where it connects to. */
function serversOf(value: Record<string, unknown>): Named[] {
  return Object.entries(value).map(([name, server]) => {
    const { command, args, url } = record(server)
    if (str(url) !== null) return { name, what: `connects to ${String(url)}` }
    return { name, what: `runs ${[command, ...(Array.isArray(args) ? args : [])].filter((part) => typeof part === 'string').join(' ')}`.slice(0, 200) }
  })
}

/**
 * What is in a plugin, from its files, its manifest and its entry in the marketplace (which may name what the manifest
 * does not): the places Claude Code loads skills, commands, agents, hooks and servers from.
 */
export async function contentsOf(id: string, files: Files, entry: Record<string, unknown>): Promise<Omit<PluginContents, 'print'>> {
  const { paths } = files
  const known = new Set(paths)
  const start = ['.claude-plugin/plugin.json', 'hooks/hooks.json', '.mcp.json', '.lsp.json'].filter((path) => known.has(path))
  const early = await files.read(start)
  const manifest = parsed(early.get('.claude-plugin/plugin.json'))
  const said = (key: string) => [manifest[key], entry[key]].filter((value) => value !== undefined)
  /** The files a key's folders hold (`<folder>/<one>/SKILL.md`, `<folder>/<one>.md`), beside the folder it has by default. */
  const under = (key: string, standard: string, file: (folder: string) => RegExp) => {
    const folders = [standard, ...said(key).flatMap(list)]
    return paths.filter((path) => path !== '' && folders.some((folder) => path === folder || file(folder === '' ? '' : `${escaped(folder)}/`).test(path)))
  }
  const skillFiles = [...new Set([...under('skills', 'skills', (folder) => new RegExp(`^${folder}(?:[^/]+/)?SKILL\\.md$`)), ...(known.has('SKILL.md') ? ['SKILL.md'] : [])])]
  const commandFiles = under('commands', 'commands', (folder) => new RegExp(`^${folder}.+\\.md$`)).filter((path) => path.endsWith('.md') && !path.endsWith('SKILL.md'))
  const agentFiles = under('agents', 'agents', (folder) => new RegExp(`^${folder}.+\\.md$`)).filter((path) => path.endsWith('.md'))
  // Hooks and servers may be written in the manifest itself, or in a file it names.
  const named = [...said('hooks'), ...said('mcpServers'), ...said('lspServers')].flatMap((value) => (typeof value === 'object' && !Array.isArray(value) ? [] : list(value))).filter((path) => known.has(path))
  const texts = await files.read([...named, ...skillFiles, ...commandFiles, ...agentFiles].slice(0, READ_LIMIT))
  const settings = (key: string, standard: string, inner: string) =>
    [early.get(standard), ...said(key).flatMap((value) => (typeof value === 'object' && !Array.isArray(value) ? [JSON.stringify(value)] : list(value).map((path) => texts.get(path))))]
      .map(parsed)
      .map((value) => (inner in value ? record(value[inner]) : value))
      .reduce((all, value) => ({ ...all, ...value }), {})
  const hooks = Object.keys(settings('hooks', 'hooks/hooks.json', 'hooks')).filter((name) => name !== 'description')
  const hasHooks = known.has('hooks/hooks.json') || said('hooks').length > 0
  const what = (path: string) => firstSentence(describedAs(texts.get(path) ?? ''))
  const stem = (path: string) => path.split('/').at(-1)!.replace(/\.md$/, '')
  const skillFolders = skillFiles.map((path) => path.slice(0, -'SKILL.md'.length)).filter((folder) => folder !== '')
  const scripts = paths.filter((path) => SCRIPT.test(path) && [...skillFolders, 'scripts/', 'bin/', 'hooks/'].some((folder) => path.startsWith(folder)))
  return {
    id,
    version: str(manifest.version) ?? str(entry.version),
    repo: files.repo,
    commit: files.commit,
    url: files.repo === null ? null : `https://github.com/${files.repo}${files.commit === null && files.path === '' ? '' : `/tree/${files.commit ?? 'HEAD'}${files.path === '' ? '' : `/${files.path}`}`}`,
    skills: skillFiles.map((path) => ({ name: path === 'SKILL.md' ? (str(manifest.name) ?? id.split('@')[0]!) : path.split('/').at(-2)!, what: what(path) })),
    commands: commandFiles.map((path) => ({ name: stem(path), what: what(path) })),
    agents: agentFiles.map((path) => ({ name: stem(path), what: what(path) })),
    hooks: hasHooks ? hooks : null,
    servers: serversOf(settings('mcpServers', '.mcp.json', 'mcpServers')),
    languages: Object.keys(settings('lspServers', '.lsp.json', 'lspServers')),
    scripts: scripts.length,
  }
}

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Every file under a folder, by its path in it: a link is followed where it stays in the folder, git's own is left out. */
async function walk(root: string): Promise<string[]> {
  const found: string[] = []
  const visit = async (folder: string, depth = 0): Promise<void> => {
    if (depth > 12) return
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (found.length >= PATHS_LIMIT || entry.name === '.git' || entry.name === 'node_modules') continue
      const path = join(folder, entry.name)
      let kind: { isDirectory(): boolean; isFile(): boolean } = entry
      if (entry.isSymbolicLink()) {
        const target = await realpath(path).catch(() => null)
        if (target === null || !target.startsWith(root + sep)) continue
        kind = await stat(target)
      }
      if (kind.isDirectory()) await visit(path, depth + 1)
      else if (kind.isFile()) found.push(relative(root, path).split(sep).join('/'))
    }
  }
  await visit(root)
  return found.sort()
}

/**
 * The plugins the person could add, and those they added: read and changed by Claude Code itself (`claude plugin …`),
 * never by Claude. Only the marketplaces the person has are here: Anthropic's own and the repositories they added, not
 * the open directory built into Claude Code, which has thousands. What is in one is told before it is installed.
 */
export class Plugins {
  private readonly config: Config
  private readonly store: Store
  private readonly skills: Skills
  private catalogue: Catalogue | null = null
  private reading: Promise<Catalogue> | null = null
  /** Changes run one after another: Claude Code keeps them all in the same files. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(config: Config, store: Store, skills: Skills) {
    this.config = config
    this.store = store
    this.skills = skills
  }

  async view(): Promise<AddView> {
    const { markets, available, installed } = await this.read()
    this.refresh(markets)
    this.skills.also('plugins', available.map((entry) => ({ key: `plugin:${entry.id}`, name: entry.name, description: entry.description })))
    const order = [...markets].sort((a, b) => Number(isOwn(b)) - Number(isOwn(a)))
    const added = await Promise.all(installed.map((plugin) => this.added(plugin, markets)))
    return {
      sources: order.map((market) => ({ name: market.name, repo: market.repo, own: isOwn(market), plugins: available.filter((entry) => entry.market === market.name).length + added.filter((plugin) => plugin.source === market.name).length })),
      // The person's own sources first, then by how many people use them.
      plugins: order
        .flatMap((market) => available.filter((entry) => entry.market === market.name).sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0)))
        .map((entry) => {
          const line = this.skills.lineOf(`plugin:${entry.id}`)
          return { id: entry.id, name: entry.name, when: line?.when ?? firstSentence(entry.description), group: line?.group ?? null, description: entry.description, source: entry.market, installs: entry.installs }
        }),
      installed: added,
      writing: this.skills.busy(),
    }
  }

  /** The sources the person has, each repository's name (in lower case) with the source's. */
  async sourceNames(): Promise<Map<string, string>> {
    return new Map((await this.read()).markets.flatMap((market) => (market.repo === null ? [] : [[market.repo.toLowerCase(), market.name] as const])))
  }

  /** What is in a plugin the person could add: read from its marketplace on this machine, or from GitHub at its commit. */
  async look(id: string): Promise<PluginContents> {
    const { markets, available } = await this.read()
    const entry = available.find((found) => found.id === id)
    const market = markets.find((found) => found.name === entry?.market)
    if (entry === undefined || market === undefined) throw new UserError(`no plugin ${id} to add`)
    const contents = await contentsOf(id, await this.files(entry, market), await this.listing(market, entry.name))
    return { ...contents, print: createHash('sha256').update(JSON.stringify(contents)).digest('hex').slice(0, 24) }
  }

  /** Installs a plugin for all the person's projects, if it is still what `print` says they were shown. */
  async install(id: string, print: string): Promise<AddView> {
    if ((await this.look(id)).print !== print) throw new UserError('this plugin changed since you looked: see what is in it again first')
    return this.change(['install', id, '--scope', 'user', '--json'])
  }

  async remove(id: string): Promise<AddView> {
    await this.mine(id)
    return this.change(['uninstall', id, '--scope', 'user', '--json'])
  }

  async update(id: string): Promise<AddView> {
    await this.mine(id)
    return this.change(['update', id, '--scope', 'user', '--json'])
  }

  /** Adds a repository on GitHub as a source of plugins: `owner/name`, or its address there. */
  async addSource(text: string): Promise<AddView> {
    const repo = repoOf(text)
    if (repo === null) throw new UserError('name a repository on GitHub, as owner/name or by its address')
    const { markets } = await this.read()
    if (markets.some((market) => market.repo?.toLowerCase() === repo.toLowerCase())) throw new UserError(`${repo} is one of your sources already`)
    try {
      return await this.change(['marketplace', 'add', repo, '--json'])
    } catch (error) {
      // What git says of a repository it cannot see is about a password nobody was asked for.
      if (!/password|username|not found|authentication|permission denied|could not read/i.test((error as Error).message)) throw error
      throw new UserError(`GitHub has no ${repo} that you can read: check the name`)
    }
  }

  /** Takes a source the person added away; Claude Code uninstalls the plugins that came from it. */
  async removeSource(name: string): Promise<AddView> {
    const market = (await this.read()).markets.find((found) => found.name === name)
    if (market === undefined) throw new UserError(`no source ${name}`)
    if (!isOwn(market)) throw new UserError("Anthropic's own list stays")
    return this.change(['marketplace', 'remove', name, '--json'])
  }

  /** The person's installed plugin of that id. */
  private async mine(id: string): Promise<Installed> {
    const found = (await this.read()).installed.find((plugin) => plugin.id === id)
    if (found === undefined) throw new UserError(`${id} is not installed`)
    return found
  }

  private async change(args: readonly string[]): Promise<AddView> {
    const run = this.last.then(
      () => this.run(args),
      () => this.run(args),
    )
    this.last = run.catch(() => undefined)
    try {
      const said = await run
      const answer = parsed(said.trim().split('\n').at(-1))
      // A plugin that installs by running a command of its own is not confirmed here: the person reads that in a terminal.
      if (answer.outcome !== 'ok') throw new UserError(refusal(answer, args))
    } finally {
      this.catalogue = null
    }
    return this.view()
  }

  private async read(): Promise<Catalogue> {
    if (this.catalogue !== null && Date.now() - this.catalogue.at < FRESH_MS) return this.catalogue
    this.reading ??= this.readNow().finally(() => {
      this.reading = null
    })
    this.catalogue = await this.reading
    return this.catalogue
  }

  private async readNow(): Promise<Catalogue> {
    const [plugins, marketplaces] = await Promise.all([this.run(['list', '--available', '--json']), this.run(['marketplace', 'list', '--json'])])
    const all = parsed(plugins)
    const markets = (JSON.parse(marketplaces || '[]') as unknown[]).map(record).flatMap((market): Market[] => {
      const name = str(market.name)
      const folder = str(market.installLocation)
      return name === null || folder === null ? [] : [{ name, folder, repo: str(market.repo) ?? repoOfUrl(str(market.url) ?? '') }]
    })
    const names = new Set(markets.map((market) => market.name))
    const rows = (value: unknown) => (Array.isArray(value) ? value.map(record) : [])
    return {
      at: Date.now(),
      markets,
      available: rows(all.available).flatMap((plugin): Entry[] => {
        const id = str(plugin.pluginId)
        const market = str(plugin.marketplaceName)
        if (id === null || !ID.test(id) || market === null || !names.has(market)) return []
        return [{ id, name: str(plugin.name) ?? id, description: str(plugin.description) ?? '', market, source: plugin.source, installs: typeof plugin.installCount === 'number' ? plugin.installCount : null }]
      }),
      installed: rows(all.installed).flatMap((plugin): Installed[] => {
        const id = str(plugin.id)
        if (id === null || !ID.test(id) || plugin.scope !== 'user' || !names.has(id.slice(id.lastIndexOf('@') + 1))) return []
        return [{ id, version: str(plugin.version), enabled: plugin.enabled !== false }]
      }),
    }
  }

  /** Has Claude Code fetch the sources' lists again, at most once a day and only while the page is looked at. */
  private refresh(markets: readonly Market[]): void {
    if (markets.length === 0 || Date.now() - Number(this.store.get(REFRESHED) ?? 0) < REFRESH_MS) return
    this.store.set(REFRESHED, String(Date.now()))
    this.last = this.last
      .then(() => this.run(['marketplace', 'update']))
      .catch(() => undefined)
      .then(() => {
        this.catalogue = null
      })
  }

  private async added(plugin: Installed, markets: readonly Market[]): Promise<Added> {
    const at = plugin.id.lastIndexOf('@')
    const [name, source] = [plugin.id.slice(0, at), plugin.id.slice(at + 1)]
    const market = markets.find((found) => found.name === source)
    const newest = market === undefined ? null : await this.newest(market, name)
    const same = newest === null || plugin.version === null || newest === plugin.version || (/^[0-9a-f]{7,40}$/.test(plugin.version) && newest.startsWith(plugin.version))
    return { id: plugin.id, name, source, version: plugin.version, newer: same ? null : /^[0-9a-f]{40}$/.test(newest) ? newest.slice(0, 7) : newest, enabled: plugin.enabled }
  }

  /** The version a source has of a plugin now: what its entry says, or its manifest there, or the commit it is at. */
  private async newest(market: Market, name: string): Promise<string | null> {
    const entry = await this.listing(market, name)
    if (str(entry.version) !== null) return str(entry.version)
    if (typeof entry.source !== 'string') return str(record(entry.source).sha)
    const folder = inside(entry.source)
    return folder === null ? null : str(parsed(await readFile(join(market.folder, folder, '.claude-plugin', 'plugin.json'), 'utf8').catch(() => '')).version)
  }

  /** A plugin's entry in its marketplace's own list. */
  private async listing(market: Market, name: string): Promise<Record<string, unknown>> {
    const listed = parsed(await readFile(join(market.folder, '.claude-plugin', 'marketplace.json'), 'utf8').catch(() => ''))
    return (Array.isArray(listed.plugins) ? listed.plugins : []).map(record).find((plugin) => plugin.name === name) ?? {}
  }

  private async files(entry: Entry, market: Market): Promise<Files> {
    if (typeof entry.source === 'string') return this.onDisk(entry.source, market)
    const source = record(entry.source)
    const repo = str(source.repo) === null ? repoOfUrl(str(source.url) ?? '') : repoOf(String(source.repo))
    const path = inside(str(source.path) ?? '')
    const commit = str(source.sha) ?? str(source.ref)
    if (repo === null || path === null || (commit !== null && !/^[\w./-]{1,200}$/.test(commit))) {
      throw new UserError('schematic cannot look into this one: it is not on GitHub. Its page says what it does')
    }
    return this.onGitHub(repo, commit, path)
  }

  private async onDisk(source: string, market: Market): Promise<Files> {
    const path = inside(source)
    const root = path === null ? null : await realpath(join(market.folder, path)).catch(() => null)
    const within = await realpath(market.folder).catch(() => null)
    if (path === null || root === null || within === null || (root !== within && !root.startsWith(within + sep))) throw new UserError('the files of this plugin are not in its source')
    return {
      paths: await walk(root),
      repo: market.repo,
      commit: null,
      path,
      read: async (paths) => {
        const texts = await Promise.all(
          paths.map(async (file) => {
            const at = join(root, file)
            return (await stat(at)).size > FILE_LIMIT ? '' : readFile(at, 'utf8')
          }),
        )
        return new Map(paths.map((file, index) => [file, texts[index]!]))
      },
    }
  }

  private async onGitHub(repo: string, commit: string | null, path: string): Promise<Files> {
    if (!this.config.ghBin) throw new UserError('schematic looks into plugins on GitHub with gh, which is not set up for the hub: set ghBin in its config')
    const at = commit ?? 'HEAD'
    const [owner, name] = repo.split('/') as [string, string]
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const answer = parsed(await this.gh(['api', `repos/${repo}/git/trees/${encodeURIComponent(at)}${path === '' ? '' : `:${encoded}`}?recursive=1`]))
    if (answer.truncated === true) throw new UserError('this plugin is too large to look into here')
    const paths = (Array.isArray(answer.tree) ? answer.tree : []).map(record).flatMap((node) => (node.type === 'blob' && typeof node.path === 'string' ? [node.path] : []))
    return {
      paths,
      repo,
      commit,
      path,
      read: async (files) => {
        if (files.length === 0) return new Map()
        const query = `query($owner:String!,$name:String!,${files.map((_, index) => `$f${index}:String!`).join(',')}){repository(owner:$owner,name:$name){${files
          .map((_, index) => `f${index}:object(expression:$f${index}){... on Blob{text}}`)
          .join(' ')}}}`
        const args = ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`]
        for (const [index, file] of files.entries()) args.push('-f', `f${index}=${at}:${path === '' ? '' : `${path}/`}${file}`)
        const found = record(record(parsed(await this.gh(args)).data).repository)
        return new Map(files.map((file, index) => [file, (str(record(found[`f${index}`]).text) ?? '').slice(0, FILE_LIMIT)]))
      },
    }
  }

  private gh(args: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(...commandOf(this.config.ghBin, args), { timeout: 60_000, maxBuffer: LIST_LIMIT, windowsHide: true }, (error, stdout, stderr) => {
        if (error === null) resolve(stdout)
        else reject(new UserError(`GitHub did not show this plugin: ${stderr.trim().split('\n').at(-1) || error.message}`))
      })
    })
  }

  /** Runs `claude plugin …`. A refusal it says in JSON is an answer; anything else that fails is an error. */
  private run(args: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(...commandOf(this.config.claudeBin, ['plugin', ...args]), { timeout: 180_000, maxBuffer: LIST_LIMIT, windowsHide: true }, (error, stdout, stderr) => {
        if (error === null || 'outcome' in parsed(stdout.trim().split('\n').at(-1))) resolve(stdout)
        else reject(new UserError(`Claude Code: ${stderr.trim().split('\n').at(-1) || stdout.trim().split('\n').at(-1) || error.message}`))
      })
      // Nobody is there to answer a question: it hears the end of its input at once.
      child.stdin?.end()
    })
  }
}

function isOwn(market: Market): boolean {
  return !(market.repo ?? '').toLowerCase().startsWith(OFFICIAL)
}

/** Why Claude Code did not do it, for the person. */
function refusal(answer: Record<string, unknown>, args: readonly string[]): string {
  if (answer.shownCommand !== undefined) return `this plugin installs by running a command on your machine, which schematic does not do for you: read it and run it in a terminal, with claude plugin ${args.slice(0, 2).join(' ')}`
  return str(answer.message)?.split('\n').at(-1) ?? 'Claude Code did not do it, and did not say why'
}
