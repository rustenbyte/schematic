import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import type { Acceptance } from './accept.ts'
import type { AppEvent, Apps } from './apps.ts'
import { slotOrigins } from './app-proxy.ts'
import { ATTACHMENT_LIMIT, Attachments, givenName } from './attachments.ts'
import { access, fromApp, onThisMachine, ownRead } from './auth.ts'
import { listBranches, switchBranch } from './branches.ts'
import type { Chains, ChainView } from './chains.ts'
import { atWork, type Chats, type ChatView, type HubEvent, UserError, waitsForPerson } from './chats.ts'
import type { Config } from './config.ts'
import { type DesktopCommand, desktopCommand, fileManager, launch, ownAddresses, runsWhenOpened, type Way } from './desktop.ts'
import { ProjectFiles } from './files.ts'
import { type GitHub, type GitHubEvent, readGitHubEdit } from './github.ts'
import { IMAGE_LIMIT } from './images.ts'
import { readBytes, readJson } from './link.ts'
import type { Live } from './live.ts'
import { readMarkup, tellMarkup } from './markup.ts'
import type { MapEvent, Maps } from './maps.ts'
import { Plugins } from './plugins.ts'
import { Popular } from './popular.ts'
import { NewProjects, readProjectRequest } from './new-project.ts'
import { type Project, scanProjects } from './projects.ts'
import type { Push } from './push.ts'
import type { Sides } from './sides.ts'
import type { ChatEvent, Store } from './store.ts'
import { SPEECH_LIMIT, type Speech } from './speech.ts'
import type { ShowEvent, Surfaces } from './surfaces.ts'
import { Skills } from './skills.ts'
import { usageReport } from './usage.ts'

/** When this hub started: Reload newest knows the hub launchd starts again by another. */
const STARTED = Math.round(performance.timeOrigin)
/** A message of marks may bring the picture of a drawing (or a screenshot), in base 64: an image's limit and a third more. */
const MARKUP_BODY = Math.ceil((IMAGE_LIMIT * 4) / 3) + 1024 * 1024

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/** How often the stream says it is there; the web app's `live.ts` takes a longer silence for a lost connection. */
const PING_MS = 20_000
/** The chats one page follows at once: the one open, and a side chat beside it. */
const CHATS_AT_ONCE = 2

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'SAMEORIGIN',
  // No page elsewhere loads anything of the hub's, not even as a picture it cannot read.
  'cross-origin-resource-policy': 'same-origin',
}

/**
 * What the app's own pages may load and run: the hub's own files, and nothing written into a page. Script that ran on
 * this origin could send prompts, which is a shell on this Mac. The markdown's escaping and Angular's sanitizer keep
 * it out; this stops it running if they ever fail. Styles may be inline (Angular writes each component's as a
 * `<style>`), pictures may be `data:` (the icons in the stylesheets), and the only frames are the apps' slots.
 */
export function contentPolicy(frames: readonly string[]): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    `frame-src ${frames.length === 0 ? "'none'" : frames.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ')
}

type Context = {
  request: IncomingMessage
  response: ServerResponse
  url: URL
  params: string[]
  login: string | null
}

type Handler = (context: Context) => Promise<unknown>

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY_HEADERS })
  response.end(JSON.stringify(body ?? null))
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new UserError(`${name} must be text`)
  return value
}

/** The order the person put the projects in, by id, first to last (`projects.order` in the store): any other after. */
const PROJECT_ORDER = 'projects.order'
/** At most so many projects are kept in an order. */
const ORDERED = 500
/** At most so many workflows are archived in one go. */
const ARCHIVED_AT_ONCE = 500

/** Why schematic's own folder is not switched to another branch from the app. */
const HUB_FOLDER = 'schematic runs from this folder, so it stays on its branch: look at other branches here, and work on them in a workflow'

/** The web app's API, its live stream and its files. */
export class Web {
  private readonly routes: { method: string; pattern: RegExp; handler: Handler }[] = []
  private projects: Project[] = []
  private readonly chats: Chats
  private readonly store: Store
  private readonly config: Config
  private readonly push: Push
  private readonly files = new ProjectFiles()
  private readonly newProjects: NewProjects
  /** The files the person attaches to a chat's messages (`attachments.ts`). */
  private readonly attachments: Attachments
  private readonly maps: Maps
  private readonly surfaces: Surfaces
  private readonly github: GitHub
  private readonly speech: Speech
  private readonly apps: Apps
  private readonly acceptance: Acceptance
  private readonly chains: Chains | undefined
  /** schematic going live with its folder (Reload newest); none where the hub runs from no checkout of its own. */
  private readonly live: Live | undefined
  private readonly sides: Sides | undefined
  /** What to use when: the skills, and a plain line for each. */
  private readonly skills: Skills
  /** The plugins the person could add, and has: Claude Code's own, changed by the person alone. */
  private readonly plugins: Plugins
  /** What is popular on GitHub, for the person to add as a source. */
  private readonly popular: Popular
  /** Starts what opens a file on this machine (`desktop.ts`); the tests keep what it is given. */
  launch: (command: DesktopCommand) => Promise<void> = launch
  /** The app's streams open now: none, and nobody is looking at anything. */
  private streams = 0

  constructor(chats: Chats, store: Store, config: Config, push: Push, maps: Maps, surfaces: Surfaces, github: GitHub, speech: Speech, apps: Apps, acceptance: Acceptance, chains?: Chains, live?: Live, sides?: Sides, skills = new Skills(store, chats)) {
    this.chats = chats
    this.store = store
    this.config = config
    this.push = push
    this.maps = maps
    this.surfaces = surfaces
    this.github = github
    this.speech = speech
    this.apps = apps
    this.acceptance = acceptance
    this.chains = chains
    this.live = live
    this.sides = sides
    this.skills = skills
    this.plugins = new Plugins(config, store, skills)
    this.popular = new Popular(config, store, skills, this.plugins)
    this.newProjects = new NewProjects(config)
    this.attachments = new Attachments(config.dataDir)
    // A chat gone: the files attached to it with it.
    chats.on('hub', (event) => {
      if (event.kind === 'gone') void this.attachments.forget(event.chatId).catch(() => undefined)
    })
    this.define()
  }

  /** An archived chat's files go with it, and its side chats': the pictures its markup came with, and what was attached to it. */
  private async forgetFiles(chatId: string): Promise<void> {
    for (const id of [chatId, ...this.chats.get(chatId).sides.map((side) => side.id)]) {
      await this.apps.markups?.forget(id)
      await this.attachments.forget(id)
    }
  }

  private route(method: string, path: string, handler: Handler): void {
    const pattern = new RegExp(`^${path.replaceAll(/:\w+/g, '([\\w-]+)')}$`)
    this.routes.push({ method, pattern, handler })
  }

  private async body(context: Context): Promise<Record<string, unknown>> {
    const body = await readJson(context.request, 1024 * 1024)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError('the body must be an object')
    return body as Record<string, unknown>
  }

  private async scan(): Promise<Project[]> {
    this.projects = await scanProjects(this.config.roots, this.config.pinned)
    return this.projects
  }

  private async project(id: string): Promise<Project> {
    const found = this.projects.find((project) => project.id === id) ?? (await this.scan()).find((project) => project.id === id)
    if (found === undefined) throw new UserError(`no project ${id}`)
    return found
  }

  /** The chat whose own worktree a `workdirId` names, if it names one. */
  private worktreeOf(id: string): ChatView | undefined {
    return [...this.chats.list(), ...this.chats.list(undefined, true)].find((found) => found.worktree !== null && found.workdirId === id)
  }

  /** The folder whose files are read: a project's, or a chat's own worktree of one (its `workdirId`). */
  private async folder(id: string): Promise<string> {
    const chat = this.worktreeOf(id)
    if (chat !== undefined) {
      await this.project(chat.projectId)
      return chat.workdir
    }
    return (await this.project(id)).path
  }

  private define(): void {
    const chats = this.chats
    const param = (context: Context, index: number) => context.params[index] as string
    // `fileManager`: where the page is on the machine the hub runs on, what shows its files there (Open, Show in Finder).
    this.route('GET', '/api/me', async ({ login, request }) => ({
      login,
      limits: chats.limits(),
      speech: (await this.speech.unavailable()) === undefined,
      fileManager: onThisMachine(request.headers, ownAddresses()) ? fileManager() : null,
    }))
    // Speech to text, on this Mac: a recording in, what was said out. Off, it says why.
    this.route('POST', '/api/speech', async (context) => {
      const reason = await this.speech.unavailable()
      if (reason !== undefined) return json(context.response, 409, { error: reason, kind: 'off' })
      if (!(context.request.headers['content-type'] ?? '').startsWith('audio/wav')) throw new UserError('the recording must be sent as audio/wav')
      const recording = await readBytes(context.request, SPEECH_LIMIT).catch(() => {
        throw new UserError('the recording is too long: five minutes at most')
      })
      const project = context.url.searchParams.get('project')
      return { text: await this.speech.transcribe(recording, project ? (await this.project(project)).name : undefined) }
    })
    this.route('POST', '/api/speech/warm', async (context) => {
      const reason = await this.speech.unavailable()
      if (reason !== undefined) return json(context.response, 409, { error: reason, kind: 'off' })
      await this.speech.warm()
      return {}
    })
    this.route('GET', '/api/projects', async () => {
      const projects = await this.scan()
      const all = chats.list()
      const order = this.projectOrder()
      return projects.map((project) => {
        const own = all.filter((chat) => chat.projectPath === project.path)
        const place = order.indexOf(project.id)
        return {
          ...project,
          // Where the person put it among the projects, or null where they have not.
          place: place === -1 ? null : place,
          chats: own.length,
          running: own.filter(atWork).length,
          waiting: own.filter(waitsForPerson).length,
          updatedAt: Math.max(0, ...own.map((chat) => chat.updatedAt)),
        }
      })
    })
    // A new project: where it may go, the GitHub repositories to clone, and the project made (cloned, or from scratch).
    this.route('GET', '/api/projects/new', async () => ({ roots: this.newProjects.roots(), github: this.newProjects.githubOff() }))
    this.route('GET', '/api/projects/new/repos', async () => {
      const repos = await this.newProjects.repositories()
      const projects = await this.scan()
      // Those cloned here already open their project instead.
      const here = new Map(projects.flatMap((project) => (project.github === null ? [] : [[project.github.toLowerCase(), project.id] as const])))
      return { repos: repos.map((repo) => ({ ...repo, project: here.get(repo.name.toLowerCase()) ?? null })) }
    })
    this.route('POST', '/api/projects', async (context) => {
      const path = await this.newProjects.make(readProjectRequest(await this.body(context)))
      const made = (await this.scan()).find((project) => project.path === path)
      if (made === undefined) throw new UserError(`${path} was made, but is not among the projects`)
      return made
    })
    this.route('PUT', '/api/projects/order', async (context) => {
      const body = await this.body(context)
      if (!Array.isArray(body.ids) || body.ids.length > ORDERED) throw new UserError(`ids must be a list of at most ${ORDERED} projects`)
      const ids = [...new Set(body.ids.map((id) => text(id, 'a project id')))]
      if (ids.some((id) => !/^[\w-]{1,64}$/.test(id))) throw new UserError('a project id is letters, digits, - and _')
      this.store.set(PROJECT_ORDER, JSON.stringify(ids))
      return { ids }
    })
    this.route('GET', '/api/projects/:id', async (context) => this.project(param(context, 0)))
    const path = (context: Context) => context.url.searchParams.get('path') ?? ''
    // `at`: a commit, whose files are read as git has them (a branch looked at), rather than the folder's.
    const at = (context: Context) => context.url.searchParams.get('at') || null
    this.route('GET', '/api/projects/:id/tree', async (context) => {
      const folder = await this.folder(param(context, 0))
      const commit = at(context)
      return commit === null ? this.files.list(folder, path(context)) : this.files.listAt(folder, commit, path(context))
    })
    this.route('GET', '/api/projects/:id/file', async (context) => {
      const folder = await this.folder(param(context, 0))
      const commit = at(context)
      return commit === null ? this.files.read(folder, path(context)) : this.files.readAt(folder, commit, path(context))
    })
    this.route('GET', '/api/projects/:id/raw', async (context) => {
      const folder = await this.folder(param(context, 0))
      const commit = at(context)
      const image = commit === null ? await this.files.raw(folder, path(context)) : await this.files.rawAt(folder, commit, path(context))
      // An SVG opened on its own runs no script and gets no origin of its own: sandboxed.
      context.response.writeHead(200, {
        'content-type': image.type,
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        ...SECURITY_HEADERS,
      })
      context.response.end(image.body)
    })
    // A file opened as a double-click would, or a file or folder shown in Finder or Explorer: on the machine the hub
    // runs on, so only for a page there. Opening never runs anything: what would run opens as text.
    this.route('POST', '/api/projects/:id/open', async (context) => {
      if (fileManager() === null || !onThisMachine(context.request.headers, ownAddresses())) {
        return json(context.response, 403, { error: 'files open on the machine schematic runs on, from the app there' })
      }
      const body = await this.body(context)
      const reveal = body.reveal === true
      const found = await this.files.resolve(await this.folder(param(context, 0)), text(body.path ?? '', 'a path'))
      const info = await stat(found)
      if (!reveal && !info.isFile()) throw new UserError('only a file opens: a folder is shown in its folder')
      const way: Way = reveal ? 'reveal' : runsWhenOpened(found, info.mode) ? 'text' : 'open'
      await this.launch(desktopCommand(found, way))
      return { way }
    })
    this.route('GET', '/api/images/:id', async (context) => {
      const image = this.store.image(param(context, 0))
      if (image === undefined) return json(context.response, 404, { error: 'no such image' })
      // Named by its own hash: the same address is always the same picture.
      context.response.writeHead(200, {
        'content-type': image.type,
        'content-length': image.bytes.length,
        'cache-control': 'private, max-age=31536000, immutable',
        'content-security-policy': "default-src 'none'; sandbox",
        ...SECURITY_HEADERS,
      })
      context.response.end(image.bytes)
    })
    this.route('GET', '/api/projects/:id/find', async (context) => {
      const limit = Math.min(200, Math.max(1, Number(context.url.searchParams.get('limit') ?? 50) || 50))
      const folder = await this.folder(param(context, 0))
      const query = context.url.searchParams.get('q') ?? ''
      const commit = at(context)
      return commit === null ? this.files.find(folder, query, limit) : this.files.findAt(folder, commit, query, limit)
    })
    this.route('GET', '/api/projects/:id/grep', async (context) => {
      const folder = await this.folder(param(context, 0))
      const query = context.url.searchParams
      // A search the app gave up on (a newer one replaced it) stops git too.
      const abort = new AbortController()
      context.response.on('close', () => abort.abort())
      const options = { regex: query.get('regex') === '1', caseSensitive: query.get('case') === '1', signal: abort.signal }
      const commit = at(context)
      return commit === null ? this.files.grep(folder, query.get('q') ?? '', options) : this.files.grepAt(folder, commit, query.get('q') ?? '', options)
    })
    // The project's branches, to look at one on its page; `fetch=1` fetches its remotes first.
    this.route('GET', '/api/projects/:id/branches', async (context) => {
      const project = await this.project(param(context, 0))
      const list = await listBranches(project.path, { fetch: context.url.searchParams.get('fetch') === '1' })
      return this.acceptance.runsHub(project.path) ? { ...list, fixed: HUB_FOLDER } : list
    })
    // The project's folder switched to another branch: never schematic's own, and not under anything working in it.
    this.route('POST', '/api/projects/:id/switch', async (context) => {
      const project = await this.project(param(context, 0))
      const ref = text((await this.body(context)).ref, 'a branch')
      if (this.acceptance.runsHub(project.path)) throw new UserError(HUB_FOLDER)
      const inFolder = chats.list(project.path).find((chat) => chat.worktree === null && (chat.status !== 'stopped' || chat.sides.some((side) => side.status !== 'stopped')))
      if (inFolder !== undefined) throw new UserError(`“${inFolder.title || 'A workflow'}” works in this folder itself: stop it first`)
      if (this.maps.scanning(project.path)) throw new UserError('the schema is being scanned from this folder: switch once the scan is done')
      const switched = await switchBranch(project.path, ref)
      await this.scan()
      return { ...switched, project: await this.project(project.id) }
    })
    this.route('GET', '/api/projects/:id/chats', async (context) => {
      const project = await this.project(param(context, 0))
      return chats.list(project.path, context.url.searchParams.get('archived') === '1')
    })
    this.route('POST', '/api/projects/:id/chats', async (context) => {
      const project = await this.project(param(context, 0))
      const body = await this.body(context)
      // On a branch of the project's own app: the workflow starts from it, settled, and its changes can be in that app.
      const base = typeof body.base === 'string' ? body.base : undefined
      if (base !== undefined && (await this.apps.together?.has(project.path, base)) !== true) throw new UserError(`the project's app cannot be on ${base}`)
      return chats.create({
        projectPath: project.path,
        base,
        title: typeof body.title === 'string' ? body.title : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        effort: typeof body.effort === 'string' ? body.effort : undefined,
        // Its first message chooses what it runs on, unless that is said here.
        auto: body.auto !== false,
        permissionMode: typeof body.permissionMode === 'string' ? body.permissionMode : undefined,
      })
    })
    this.route('GET', '/api/projects/:id/map', async (context) => this.maps.view((await this.project(param(context, 0))).path))
    this.route('PATCH', '/api/projects/:id/map', async (context) => {
      const project = await this.project(param(context, 0))
      const body = await this.body(context)
      if (!Array.isArray(body.packages)) throw new UserError('packages must be a list')
      return this.maps.setPackages(project.path, body.packages.map((name) => text(name, 'a package')))
    })
    this.route('POST', '/api/projects/:id/map/scan', async (context) => this.maps.scan((await this.project(param(context, 0))).path))
    // A branch's commit, scanned for its schema unless it was: its state is then drawn on the project's page.
    this.route('POST', '/api/projects/:id/map/commit', async (context) => {
      const project = await this.project(param(context, 0))
      const sha = text((await this.body(context)).sha, 'a commit')
      await this.maps.scanRevision(project.path, sha)
      return { sha }
    })
    this.route('POST', '/api/projects/:id/map/scan/stop', async (context) => {
      const project = await this.project(param(context, 0))
      this.maps.stopScan(project.path)
      return this.maps.view(project.path)
    })
    // The project's GitHub, as gh last read it; `fresh=1` (the surface opening) reads it again when it is a while old.
    this.route('GET', '/api/projects/:id/github', async (context) =>
      this.github.view((await this.project(param(context, 0))).path, context.url.searchParams.get('fresh') === '1'),
    )
    this.route('POST', '/api/projects/:id/github/refresh', async (context) => this.github.refresh((await this.project(param(context, 0))).path))
    this.route('GET', '/api/projects/:id/github/items/:number', async (context) => {
      const number = Number(param(context, 1))
      if (!Number.isInteger(number) || number < 1) throw new UserError('an issue or pull request is a number')
      return this.github.detail((await this.project(param(context, 0))).path, number)
    })
    // The person changes an item on the surface: its Status on a board, its milestone, open or closed.
    this.route('POST', '/api/projects/:id/github/items/:number', async (context) => {
      const number = Number(param(context, 1))
      if (!Number.isInteger(number) || number < 1) throw new UserError('an issue or pull request is a number')
      const project = await this.project(param(context, 0))
      return this.github.edit(project.path, number, readGitHubEdit(await this.body(context)))
    })
    // A chat's app, or without `chat` the project's own, which runs its workflows' changes together: what its launch file
    // names and how its servers are doing; started, stopped, another server shown.
    // `print` names the launch commands the page showed the person, where they start ones they have not started before.
    const ownOr = (chat: unknown) => (chat === undefined || chat === null ? null : text(chat, 'chat'))
    const chatOf = async (context: Context) => {
      const project = await this.project(param(context, 0))
      const body = context.request.method === 'GET' ? { chat: context.url.searchParams.get('chat') } : await this.body(context)
      return { project, chat: ownOr(body.chat), print: 'print' in body && typeof body.print === 'string' ? body.print : undefined }
    }
    this.route('GET', '/api/projects/:id/app', async (context) => {
      const { project, chat } = await chatOf(context)
      return chat === null ? this.apps.open(project.path) : this.apps.view(project.path, chat)
    })
    // The workflows whose changes the project's own app runs, in their order, and the branch it is on.
    this.route('PUT', '/api/projects/:id/app/workflows', async (context) => {
      const project = await this.project(param(context, 0))
      const body = await this.body(context)
      if (body.workflows !== undefined && !Array.isArray(body.workflows)) throw new UserError('workflows must be a list')
      if (this.apps.together === null) throw new UserError('this hub runs no app of a project')
      await this.apps.together.choose(project.path, {
        ...(body.base === undefined ? {} : { base: text(body.base, 'base') }),
        ...(body.workflows === undefined ? {} : { chats: body.workflows.map((id: unknown) => text(id, 'a workflow')) }),
      })
      return this.apps.view(project.path, null)
    })
    this.route('POST', '/api/projects/:id/app/start', async (context) => {
      const { project, chat, print } = await chatOf(context)
      return this.apps.start(project.path, chat, print)
    })
    this.route('POST', '/api/projects/:id/app/restart', async (context) => {
      const { project, chat, print } = await chatOf(context)
      return this.apps.restart(project.path, chat, print)
    })
    this.route('POST', '/api/projects/:id/app/stop', async (context) => {
      const { project, chat } = await chatOf(context)
      await this.apps.view(project.path, chat)
      this.apps.stop(chat, project.path)
      return this.apps.view(project.path, chat)
    })
    this.route('POST', '/api/projects/:id/app/server', async (context) => {
      const project = await this.project(param(context, 0))
      const body = await this.body(context)
      return this.apps.choose(project.path, ownOr(body.chat), text(body.server, 'server'))
    })
    // What the person has in sight on a surface (the map, the files), for Claude to ask about; none once they leave it.
    // A workflow's files are seen by its worktree's id: the sight is its project's.
    const seenIn = (id: string) => this.project(this.worktreeOf(id)?.projectId ?? id)
    this.route('PUT', '/api/projects/:id/:surface/sight', async (context) => {
      const project = await seenIn(param(context, 0))
      this.surfaces.setSight(project.path, param(context, 1), await this.body(context))
      return {}
    })
    this.route('DELETE', '/api/projects/:id/:surface/sight', async (context) => {
      this.surfaces.setSight((await seenIn(param(context, 0))).path, param(context, 1), null)
      return {}
    })
    this.route('GET', '/api/chats', async (context) => chats.list(undefined, context.url.searchParams.get('archived') === '1'))
    this.route('GET', '/api/chats/:id', async (context) => chats.get(param(context, 0)))
    this.route('PATCH', '/api/chats/:id', async (context) => {
      const body = await this.body(context)
      if (body.title === undefined && body.verbose === undefined) throw new UserError('nothing to change: give a title or verbose')
      if (body.verbose !== undefined && typeof body.verbose !== 'boolean') throw new UserError('verbose must be true or false')
      if (body.title !== undefined) chats.rename(param(context, 0), text(body.title, 'title'))
      if (typeof body.verbose === 'boolean') chats.setVerbose(param(context, 0), body.verbose)
      return chats.get(param(context, 0))
    })
    this.route('GET', '/api/chats/:id/events', async (context) => {
      const after = Number(context.url.searchParams.get('after') ?? 0)
      const last = context.url.searchParams.get('last')
      return chats.events(param(context, 0), after, last === null ? undefined : Number(last))
    })
    this.route('GET', '/api/chats/:id/commands', async (context) => this.skills.describe(chats.commands(param(context, 0))))
    // What to use when: every skill the workflows' claudes said they have, each with a plain line.
    this.route('GET', '/api/skills', async () => this.skills.view())
    // What the person could add: plugins of the marketplaces they have. What is in one is shown before Install, which
    // names what was shown. Only the person changes these, from the app: Claude has no tool for it.
    this.route('GET', '/api/skills/more', async () => this.plugins.view())
    this.route('GET', '/api/skills/more/look', async (context) => this.plugins.look(context.url.searchParams.get('id') ?? ''))
    this.route('GET', '/api/skills/popular', async () => this.popular.view())
    this.route('POST', '/api/skills/more/install', async (context) => {
      const body = await this.body(context)
      return this.plugins.install(text(body.id, 'id'), text(body.print, 'print'))
    })
    this.route('POST', '/api/skills/more/remove', async (context) => this.plugins.remove(text((await this.body(context)).id, 'id')))
    this.route('POST', '/api/skills/more/update', async (context) => this.plugins.update(text((await this.body(context)).id, 'id')))
    this.route('POST', '/api/skills/more/sources', async (context) => this.plugins.addSource(text((await this.body(context)).repo, 'repo')))
    this.route('POST', '/api/skills/more/sources/remove', async (context) => this.plugins.removeSource(text((await this.body(context)).name, 'name')))
    this.route('GET', '/api/chats/:id/screen', async (context) => ({ text: await chats.screen(param(context, 0)) }))
    // `files`: the names of files attached to the chat before (`attached`), which the message names for Claude to read.
    this.route('POST', '/api/chats/:id/send', async (context) => {
      const id = param(context, 0)
      chats.get(id)
      const body = await this.body(context)
      const files = await this.attachments.files(id, body.files)
      await chats.send(id, text(body.text, 'text'), body.spoken === true, files)
      return chats.get(id)
    })
    // A file the person attaches to a message (a screenshot, a log, a photo), its bytes as the body and its own name in
    // `name`: kept in the chat's folder, which its claude may read, until the message that names it is sent.
    this.route('POST', '/api/chats/:id/attached', async (context) => {
      const id = param(context, 0)
      chats.get(id)
      const bytes = await readBytes(context.request, ATTACHMENT_LIMIT).catch(() => {
        throw new UserError(`the file is too large: ${ATTACHMENT_LIMIT / 1024 / 1024} MiB at most`)
      })
      return this.attachments.keep(id, context.url.searchParams.get('name') ?? '', bytes)
    })
    // A file attached to the chat, by its name: a picture (by its bytes) to show, anything else to download, never to run.
    this.route('GET', '/api/chats/:id/attached', async (context) => {
      const id = param(context, 0)
      chats.get(id)
      const name = context.url.searchParams.get('name') ?? ''
      const found = await this.attachments.read(id, name)
      if (found === null) return json(context.response, 404, { error: 'no such file' })
      context.response.writeHead(200, {
        'content-type': found.type ?? 'application/octet-stream',
        'content-length': found.bytes.length,
        ...(found.type === null ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(givenName(name))}` } : {}),
        'cache-control': 'private, max-age=31536000, immutable',
        'content-security-policy': "default-src 'none'; sandbox",
        ...SECURITY_HEADERS,
      })
      context.response.end(found.bytes)
    })
    // The person's marks on the app, sent: kept (with the picture of a drawing) and typed into the chat as their message.
    this.route('POST', '/api/chats/:id/markup', async (context) => {
      const id = param(context, 0)
      chats.get(id)
      const markups = this.apps.markups
      if (markups === null) throw new UserError('this hub keeps no markup')
      const body = await readJson(context.request, MARKUP_BODY)
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError('the body must be an object')
      const given = body as Record<string, unknown>
      const markup = readMarkup(given)
      // A picture of the frame, as the browser took it; or where it takes none, a screenshot the person took.
      const bytes = (value: unknown) => (typeof value === 'string' && value !== '' ? Buffer.from(value, 'base64') : null)
      const picture = bytes(given.picture)
      const screenshot = bytes(given.screenshot)
      if (picture !== null && screenshot !== null) throw new UserError('a picture of the page or a screenshot, not both')
      const image = picture ?? screenshot
      if (image !== null && image.length > IMAGE_LIMIT) throw new UserError(`the ${picture === null ? 'screenshot' : 'picture'} is too large`)
      // They are kept with the workflow, whose app it is; a side chat docked beside the app may be who they are told.
      const to = typeof given.to === 'string' ? given.to : id
      if (to !== id && chats.get(to).parent !== id) throw new UserError('the marks go to this workflow, or to a side chat of it')
      const sent = await markups.keep(id, markup, image, Date.now(), screenshot !== null)
      // Marked on the project's own app: Claude hears whose changes ran in it beside its own.
      await chats.send(to, tellMarkup(sent, given.shared === true ? this.apps.others(chats.get(id).projectPath, id) : null))
      return chats.get(id)
    })
    this.route('POST', '/api/chats/:id/unqueue', async (context) => {
      const body = await this.body(context)
      chats.unqueue(param(context, 0), Number(body.index))
      return chats.get(param(context, 0))
    })
    this.route('POST', '/api/chats/:id/send-now', async (context) => {
      await chats.sendNow(param(context, 0))
      return chats.get(param(context, 0))
    })
    this.route('POST', '/api/chats/:id/interrupt', async (context) => chats.interrupt(param(context, 0)))
    this.route('POST', '/api/chats/:id/keys', async (context) => {
      const body = await this.body(context)
      if (!Array.isArray(body.keys)) throw new UserError('keys must be a list')
      await chats.keys(param(context, 0), body.keys.map((key) => text(key, 'key')))
      return null
    })
    this.route('POST', '/api/chats/:id/mode', async (context) => {
      await chats.cycleMode(param(context, 0))
      return null
    })
    this.route('POST', '/api/chats/:id/start', async (context) => {
      await chats.start(param(context, 0))
      return chats.get(param(context, 0))
    })
    this.route('POST', '/api/chats/:id/stop', async (context) => {
      await chats.stop(param(context, 0))
      return chats.get(param(context, 0))
    })
    this.route('POST', '/api/chats/:id/archive', async (context) => {
      await chats.archive(param(context, 0))
      await this.forgetFiles(param(context, 0))
      return chats.get(param(context, 0))
    })
    // Many at once: answered once they are out of the lists; their worktrees are put away after.
    this.route('POST', '/api/chats/archive', async (context) => {
      const body = await this.body(context)
      if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > ARCHIVED_AT_ONCE) throw new UserError(`ids must be a list of 1 to ${ARCHIVED_AT_ONCE} workflows`)
      const { archived, failed, away } = await chats.archiveAll(body.ids.map((id) => text(id, 'a workflow id')))
      void away.catch((error: Error) => console.error(`putting worktrees away: ${error.message}`))
      for (const id of archived) await this.forgetFiles(id)
      return { archived: archived.map((id) => chats.get(id)), failed }
    })
    // Side chats (sides.ts): one branched off at the end of a turn (`turn`, its event) or from now; or, with `move`, what
    // followed that turn moved out of the main chat. Its conclusion drafted by its Claude, and the side chat closed,
    // with the conclusion for the main chat or without one (its workflow is answered). A start opens it again.
    const sides = this.sides
    if (sides !== undefined) {
      this.route('POST', '/api/chats/:id/sides', async (context) => {
        const body = await this.body(context)
        if (body.turn !== undefined && !Number.isInteger(body.turn)) throw new UserError('a turn is known by the number of its last event')
        const turn = body.turn as number | undefined
        if (body.move !== true) return sides.branchOff(param(context, 0), turn)
        if (turn === undefined) throw new UserError('say after which turn to move out what follows')
        return sides.moveOut(param(context, 0), turn)
      })
      this.route('POST', '/api/chats/:id/conclusion', async (context) => sides.draft(param(context, 0)))
      this.route('POST', '/api/chats/:id/close', async (context) => sides.close(param(context, 0), (await this.body(context)).conclusion))
    }
    // A new workflow the person left with nothing sent in it goes; one used in any way stays.
    this.route('POST', '/api/chats/:id/discard', async (context) => ({ discarded: await chats.discard(param(context, 0)) }))
    this.route('POST', '/api/chats/:id/asks/:ask', async (context) => {
      const body = await this.body(context)
      chats.answer(param(context, 0), param(context, 1), {
        allow: body.allow === true,
        always: body.always === true,
        ...(body.answers === undefined ? {} : { answers: body.answers as string[] }),
        ...(typeof body.message === 'string' ? { message: body.message } : {}),
      })
      return null
    })
    // Work Claude put to the person: where its pull request stands now, and their answer to it.
    this.route('GET', '/api/chats/:id/works/:work', async (context) => this.acceptance.status(param(context, 0), param(context, 1)))
    this.route('POST', '/api/chats/:id/works/:work/accept', async (context) => {
      await this.acceptance.accept(param(context, 0), param(context, 1))
      return chats.get(param(context, 0))
    })
    this.route('POST', '/api/chats/:id/works/:work/return', async (context) => {
      const body = await this.body(context)
      await this.acceptance.sendBack(param(context, 0), param(context, 1), body.note)
      return chats.get(param(context, 0))
    })
    // Chains of workflows (chains.ts): a project's, and the person's changes to one.
    const chains = this.chains
    if (chains !== undefined) {
      this.route('GET', '/api/projects/:id/chains', async (context) => chains.list((await this.project(param(context, 0))).path, context.url.searchParams.get('archived') === '1'))
      // New chain: a milestone's open issues as its packages, in order; the ones chosen run, starting now.
      this.route('GET', '/api/projects/:id/chains/milestones/:number', async (context) => {
        const number = Number(param(context, 1))
        if (!Number.isInteger(number) || number < 1) throw new UserError('a milestone is known by its number')
        return chains.packages((await this.project(param(context, 0))).path, number)
      })
      this.route('POST', '/api/projects/:id/chains', async (context) => chains.run((await this.project(param(context, 0))).path, await this.body(context)))
      this.route('PATCH', '/api/chains/:id', async (context) => chains.edit(param(context, 0), await this.body(context)))
      this.route('POST', '/api/chains/:id/:action', async (context) => chains.act(param(context, 0), param(context, 1)))
    }
    this.route('GET', '/api/push', async () => ({ publicKey: this.push.publicKey }))
    this.route('POST', '/api/push/subscribe', async (context) => {
      await this.push.subscribe(await this.body(context))
      return null
    })
    this.route('POST', '/api/push/unsubscribe', async (context) => {
      this.push.unsubscribe((await this.body(context)).endpoint)
      return null
    })
    this.route('POST', '/api/presence', async (context) => {
      const body = await this.body(context)
      const client = text(body.client, 'client')
      if (client.length > 64) throw new UserError('client must be at most 64 characters')
      if (body.chat !== null && typeof body.chat !== 'string') throw new UserError('chat must be text or null')
      this.push.watch(client, body.chat)
      return null
    })
    // Reload newest: the hub brought up to its folder first (live.ts), its web app built and the hub restarted where they
    // changed, for launchd to start it again. `started` tells the hub that answers from the next one.
    this.route('GET', '/api/live', async () => ({ started: STARTED }))
    this.route('POST', '/api/live', async () => {
      if (this.live?.checkout !== true) throw new UserError('this hub runs from no checkout of schematic')
      return { ...(await this.live.refresh()), started: STARTED }
    })
    this.route('GET', '/api/usage', async (context) => {
      const asked = Math.round(Number(context.url.searchParams.get('days') ?? 14))
      const days = Math.min(90, Math.max(1, Number.isNaN(asked) ? 14 : asked))
      const project = context.url.searchParams.get('project') || null
      return { limits: chats.limits(), ...usageReport(this.store, days, project) }
    })
  }

  listen(): Promise<Server> {
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        if (!response.headersSent) json(response, 500, { error: (error as Error).message })
        else response.end()
      })
    })
    return new Promise((resolve) => server.listen(this.config.port, '127.0.0.1', () => resolve(server)))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const allowed = access(request.headers, this.config.allowedLogins, this.config.port)
    if (!allowed.ok) return json(response, 403, { error: allowed.reason })
    const url = new URL(request.url ?? '/', 'http://hub')
    const method = request.method ?? 'GET'
    if (url.pathname.startsWith('/api/') && !ownRead(request.headers)) return json(response, 403, { error: 'a page elsewhere cannot ask the hub' })
    if (url.pathname === '/api/stream') return this.stream(request, response, url)
    const sheets = /^\/api\/projects\/([\w-]+)\/map\/((?:states|compare)(?:\/.*)?)$/.exec(url.pathname)
    if (sheets !== null && method === 'GET') return this.sheets(response, sheets[1] as string, sheets[2] as string, url.search)
    if (url.pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD' && !fromApp(request.headers)) {
        return json(response, 403, { error: 'requests that change something must come from the app' })
      }
      for (const route of this.routes) {
        const match = route.pattern.exec(url.pathname)
        if (match === null || route.method !== method) continue
        try {
          const result = await route.handler({ request, response, url, params: match.slice(1), login: allowed.login })
          if (response.headersSent) return // the handler answered itself
          return json(response, 200, result)
        } catch (error) {
          if (error instanceof UserError || error instanceof SyntaxError) return json(response, 400, { error: error.message })
          throw error
        }
      }
      return json(response, 404, { error: 'not found' })
    }
    return this.file(url.pathname, request, response)
  }

  /** The order the person put the projects in; none where they have not, or what is kept is not a list of ids. */
  private projectOrder(): string[] {
    try {
      const kept: unknown = JSON.parse(this.store.get(PROJECT_ORDER) ?? '[]')
      return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }

  /**
   * A project's sheets, from schematic's engine: what `schematic.api` answers, passed on as it is.
   * The project is one the hub knows, so only its folders reach the engine.
   */
  private async sheets(response: ServerResponse, projectId: string, path: string, search: string): Promise<void> {
    let projectPath: string
    try {
      projectPath = (await this.project(projectId)).path
    } catch (error) {
      return json(response, 404, { error: (error as Error).message })
    }
    const reason = await this.maps.unavailable()
    if (reason !== undefined) return json(response, 409, { error: reason, kind: 'off' })
    let reply: Awaited<ReturnType<Maps['ask']>>
    try {
      reply = await this.maps.ask(projectPath, path, search)
    } catch (error) {
      return json(response, 502, { error: (error as Error).message, kind: 'failed' })
    }
    if (reply.status !== 200) {
      let said: { detail?: unknown; kind?: unknown } = {}
      try {
        said = JSON.parse(reply.body.toString('utf8')) as typeof said
      } catch {
        // The engine answers JSON; anything else is told by its status alone.
      }
      return json(response, reply.status, { error: typeof said.detail === 'string' ? said.detail : `schematic answered ${reply.status}`, kind: said.kind ?? 'failed' })
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY_HEADERS })
    response.end(reply.body)
  }

  /**
   * Whether the app is open anywhere, its stream connected. A sight outlives a window closed without a word (a phone
   * asleep, a tab killed): what keeps a surface fresh asks this too.
   */
  watched(): boolean {
    return this.streams > 0
  }

  /**
   * Server-sent events: every chat's changes and the account's limits, and the events of the chats that `chat` names: the
   * one open, and the side chat open beside it, each after its own `after` (in the same order). One that comes back
   * goes on after the last event it had, whichever chat's: they are numbered together.
   * Each stream opens with where everything stands: what changed while a page had lost its stream is not told again.
   */
  private stream(request: IncomingMessage, response: ServerResponse, url: URL): void {
    const lastId = request.headers['last-event-id']
    const resumed = Array.isArray(lastId) ? lastId[0] : lastId
    const afters = url.searchParams.getAll('after')
    /** The last event sent of each chat the page has open. */
    const sent = new Map(url.searchParams.getAll('chat').slice(0, CHATS_AT_ONCE).map((id, index) => [id, Number(resumed ?? afters[index] ?? 0)]))
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...SECURITY_HEADERS,
    })
    response.write('retry: 2000\n\n')
    const write = (event: string, data: unknown, id?: number) => {
      response.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    const held: HubEvent[] = []
    let caughtUp = false
    const deliver = (hub: HubEvent) => {
      if (hub.kind === 'event') {
        const last = sent.get(hub.event.chatId)
        if (last === undefined || hub.event.seq <= last) return
        sent.set(hub.event.chatId, hub.event.seq)
        write('event', hub.event, hub.event.seq)
      } else if (hub.kind === 'delta') {
        if (sent.has(hub.chatId)) write('delta', hub)
      } else {
        write(hub.kind, hub)
      }
    }
    const listener = (hub: HubEvent) => (caughtUp ? deliver(hub) : held.push(hub))
    this.chats.on('hub', listener)
    const mapped = (event: MapEvent) => write('map', event)
    this.maps.on('map', mapped)
    const shown = (event: ShowEvent) => write('show', event)
    this.surfaces.on('show', shown)
    const github = (event: GitHubEvent) => write('github', event)
    this.github.on('github', github)
    const app = (event: AppEvent) => write('app', event)
    this.apps.on('app', app)
    const chained = (chain: ChainView) => write('chain', { chain })
    this.chains?.on('chain', chained)
    // The apps running already: the sidebar marks their workflows.
    for (const running of this.apps.runningEvents()) app(running)
    const limits = this.chats.limits()
    if (limits !== null) write('limits', limits)
    const chats = this.chats.list()
    const missed: ChatEvent[] = []
    const failures: string[] = []
    for (const [id, after] of sent) {
      try {
        const open = this.chats.get(id)
        // The lists hold neither one archived nor a side chat.
        if (open.archived || open.parent !== null) chats.push(open)
        missed.push(...this.chats.events(id, after))
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    write('chats', { chats })
    // In the order they happened, so that the last one's number stands for all of them.
    for (const event of missed.sort((a, b) => a.seq - b.seq)) deliver({ kind: 'event', event })
    for (const error of failures) write('failure', { error })
    caughtUp = true
    for (const hub of held.splice(0)) deliver(hub)
    write('ready', { chats: [...sent.keys()] })
    // An event, not a comment: the page hears it, and takes a long silence for a connection lost without a word.
    const ping = setInterval(() => write('ping', {}), PING_MS)
    this.streams++
    request.on('close', () => {
      this.streams--
      clearInterval(ping)
      this.chats.off('hub', listener)
      this.maps.off('map', mapped)
      this.surfaces.off('show', shown)
      this.github.off('github', github)
      this.apps.off('app', app)
      this.chains?.off('chain', chained)
    })
  }

  private async file(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const root = this.config.webDir
    const wanted = normalize(join(root, decodeURIComponent(pathname)))
    if (wanted !== root && !wanted.startsWith(root + sep)) return json(response, 404, { error: 'not found' })
    let path = wanted
    const found = await stat(path).catch(() => null)
    if (found === null || found.isDirectory()) {
      if (extname(pathname) !== '') return json(response, 404, { error: 'not found' })
      path = join(root, 'index.html') // the app's own routes
    }
    const body = await readFile(path).catch(() => null)
    if (body === null) {
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('The web app is not built: run `npm run build` in web/.')
      return
    }
    const name = path.slice(root.length)
    const hashed = /-[A-Z0-9]{8,}\.(js|css|woff2)$/.test(name)
    response.writeHead(200, {
      'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-security-policy': contentPolicy(slotOrigins(request.headers, this.config.appPorts)),
      // A tab the app opens, or one that opened the app, keeps no handle on it.
      'cross-origin-opener-policy': 'same-origin',
      ...SECURITY_HEADERS,
    })
    response.end(body)
  }
}
