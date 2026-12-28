import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { mergeOf } from './accept.ts'
import { type Chats, type ChatView, UserError } from './chats.ts'
import { baseFor, canBranch, currentBranch, exclude, exists, FETCH_MS, furnish, remoteOf, SHARED, worktreePath } from './worktrees.ts'

/**
 * What a project's own app runs: the changes of several of its workflows together, in a worktree of the project's own
 * (`.claude/worktrees/project-app`), on no branch. Nobody works in it, and the workflows' own worktrees are only read.
 *
 * Each workflow in it is taken as it stands, its changes not committed too: a commit made in git's own store from a
 * copy of its index. They are merged there, one after the other, onto the branch they build on; one that conflicts with
 * what is in already stays out, and it says with which. The worktree then moves to what they make: only the files that
 * differ are written, so a dev server reloads just those.
 */

const run = promisify(execFile)

/** The worktree's folder, among the chats' own (which have an id for a name). */
export const PROJECT_APP = 'project-app'
/** A workflow's changes come in this long after the last of a run of them. */
const SETTLE_MS = 400
/** How often the changes nothing told of are looked for, while the app is in sight: a file a background task wrote. */
const LOOK_MS = 5_000
/** How many of the files that conflict are told. */
const FILES_TOLD = 20

/**
 * Who makes the commits of the store: nobody's, and always at the same time, so that the same changes make the same
 * commit and a look that finds nothing new moves nothing.
 */
const NOBODY = {
  GIT_AUTHOR_NAME: 'schematic',
  GIT_AUTHOR_EMAIL: 'schematic@localhost',
  GIT_AUTHOR_DATE: '1000000000 +0000',
  GIT_COMMITTER_NAME: 'schematic',
  GIT_COMMITTER_EMAIL: 'schematic@localhost',
  GIT_COMMITTER_DATE: '1000000000 +0000',
}

async function git(cwd: string, args: readonly string[], env: Record<string, string> = {}, timeout = 60_000): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    // Nothing may ask for a password: the hub has no terminal to ask in.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  })
  return stdout.trim()
}

/** The last line git said of a failure. */
function said(error: unknown): string {
  const { stderr, message } = error as { stderr?: unknown; message?: unknown }
  const text = typeof stderr === 'string' && stderr.trim() !== '' ? stderr : String(message ?? error)
  return text.trim().split('\n').at(-1)?.replace(/^(fatal|error): /, '') ?? ''
}

/**
 * How a workflow is in the project's app: its changes are `in` it; it is `out`, not chosen; it is chosen and
 * `conflicts`, so it stays out; it builds `elsewhere`, on another branch; its worktree is `away`, put away or not to be
 * read now; or it has no worktree of its own (`folder`).
 */
export type Member = {
  chatId: string
  state: 'in' | 'out' | 'conflicts' | 'elsewhere' | 'away' | 'folder'
  /** Whether the person chose it. */
  chosen: boolean
  /** The branch it builds on. */
  base: string | null
  /** Where it conflicts: the files, and the workflow it conflicts with, or null: the branch itself. */
  files: string[]
  with: string | null
  /** It conflicts with none of those in the app by itself, only with what they make together. */
  several?: true
}

/** A project's app as its workflows make it: the branch it is on, those it could be on, and each workflow. */
export type TogetherView = {
  /** The branch the app is on, as the remote names it; null for the folder's own commit, where there is no remote. */
  base: string | null
  /** The remote whose branches it can be on; null without one. */
  remote: string | null
  members: Member[]
}

/** What is kept of a project's app: the branch chosen (null follows the project's folder), and the workflows in order. */
type Kept = { base: string | null; chats: string[] }

/** Where what is kept is kept: the hub's store. */
type Store = { get(key: string): string | undefined; set(key: string, value: string): void }

/** A workflow's changes as they were last taken whole. */
type Snapshot = { head: string; tree: string; commit: string }

type Source = Pick<ChatView, 'id' | 'worktree' | 'branch' | 'base'>

/** A look at a project: the one that runs, and the one asked for meanwhile, which starts after it. */
type Look = { now: Promise<TogetherView>; next?: Promise<TogetherView> }

/** A path git keeps for a worktree (its index, a merge under way), whole. */
async function gitPath(worktree: string, name: string): Promise<string> {
  const path = await git(worktree, ['rev-parse', '--git-path', name])
  return isAbsolute(path) ? path : join(worktree, path)
}

/** Whether a worktree is in the middle of a merge or a rebase: its files may hold conflicts, and are nobody's work yet. */
async function underWay(worktree: string): Promise<boolean> {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    if (await exists(await gitPath(worktree, name))) return true
  }
  return false
}

/**
 * A worktree as it stands, as a commit in git's own store: what is committed, with its changes and new files on top.
 * Its own index is copied and never written, so its Claude's `git status` and what it staged stay as they are.
 */
export async function takeSnapshot(worktree: string, last?: Snapshot): Promise<Snapshot> {
  const [head = '', committed = ''] = (await git(worktree, ['rev-parse', 'HEAD', 'HEAD^{tree}'])).split('\n')
  const index = join(tmpdir(), `schematic-${randomBytes(8).toString('hex')}.index`)
  try {
    const own = await gitPath(worktree, 'index')
    await copyFile(own, index)
    // As old as the one it is of: git reads a file again that changed in the second its index was written, and goes by
    // the index's own time for that. A copy that looks newer would hide such a change.
    const { atime, mtime } = await stat(own)
    await utimes(index, atime, mtime)
    await git(worktree, ['add', '-A'], { GIT_INDEX_FILE: index })
    // The settings are the project folder's own, linked: not the workflow's work. (Left out here, not in the add, which
    // fails on a path named to it that git ignores.)
    await git(worktree, ['reset', '-q', 'HEAD', '--', SHARED], { GIT_INDEX_FILE: index })
    const tree = await git(worktree, ['write-tree'], { GIT_INDEX_FILE: index })
    if (tree === committed) return { head, tree, commit: head }
    if (last?.head === head && last.tree === tree) return last
    return { head, tree, commit: await git(worktree, ['commit-tree', tree, '-p', head, '-m', 'As it stands'], NOBODY) }
  } finally {
    await rm(index, { force: true })
    await rm(`${index}.lock`, { force: true })
  }
}

export class Together extends EventEmitter<{ moved: [{ projectPath: string; files: string[] }]; view: [{ projectPath: string }] }> {
  private readonly chats: Pick<Chats, 'list'>
  private readonly store: Store
  private readonly looks = new Map<string, Look>()
  private readonly views = new Map<string, TogetherView>()
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>()
  private timer?: ReturnType<typeof setInterval>
  private closed = false

  constructor(chats: Pick<Chats, 'list'>, store: Store) {
    super()
    this.chats = chats
    this.store = store
  }

  /**
   * Keeps the apps that run up to their workflows: a tool of one of them ran, its turn ended, or it changed itself
   * (archived, on another branch). `running` says whether a project's app runs, `seen` whether it is in sight too.
   */
  follow(chats: Chats, running: (projectPath: string) => boolean, seen: (projectPath: string) => boolean, every = LOOK_MS): void {
    const places = new Map<string, string>()
    chats.on('hub', (event) => {
      if (event.kind === 'event') {
        if (event.event.type !== 'tool.result' && event.event.type !== 'turn.end') return
        // A side chat changes its workflow's worktree.
        const workflow = chats.workflowOf(event.event.chatId)
        const path = this.projectOf(workflow)
        if (path !== null && running(path) && this.chosen(path).includes(workflow)) this.settle(path)
      } else if (event.kind === 'chat') {
        // Told at every change of a chat: only where its work is, and what it builds on, matter here.
        const { id, projectPath, archived, worktree, branch, base } = event.chat
        const place = JSON.stringify([archived, worktree, branch, base])
        if (places.get(id) === place) return
        places.set(id, place)
        if (running(projectPath)) this.settle(projectPath)
      } else if (event.kind === 'gone') places.delete(event.chatId)
    })
    this.timer = setInterval(() => {
      for (const path of this.views.keys()) if (running(path) && seen(path)) void this.look(path).catch(() => undefined)
    }, every)
    this.timer.unref()
  }

  close(): void {
    this.closed = true
    clearInterval(this.timer)
    for (const timer of this.settling.values()) clearTimeout(timer)
    this.settling.clear()
  }

  /** The folder a project's app runs in. */
  folder(projectPath: string): string {
    return worktreePath(projectPath, PROJECT_APP)
  }

  /** The workflows the person chose for a project's app, in the order they go in. */
  chosen(projectPath: string): string[] {
    return this.kept(projectPath).chats
  }

  /** The workflows whose changes are in a project's app now, as last looked. */
  members(projectPath: string): string[] {
    return (this.views.get(projectPath)?.members ?? []).filter((member) => member.state === 'in').map((member) => member.chatId)
  }

  /** A project's app as last looked at: null before the first look. */
  view(projectPath: string): TogetherView | null {
    return this.views.get(projectPath) ?? null
  }

  /**
   * The person's choice: the branch the app is on, and the workflows in it, the first in first. One that conflicts
   * with another gives way to it when it comes after it.
   */
  async choose(projectPath: string, asked: { base?: string; chats?: readonly string[] }): Promise<TogetherView> {
    const kept = this.kept(projectPath)
    const own = this.list(projectPath)
    if (asked.chats !== undefined) {
      const unknown = asked.chats.find((id) => !own.some((chat) => chat.id === id))
      if (unknown !== undefined) throw new UserError(`the project has no workflow ${unknown}`)
      kept.chats = [...new Set(asked.chats)]
    }
    if (asked.base !== undefined) {
      if (!(await this.has(projectPath, asked.base))) throw new UserError(`the project's remote has no branch ${asked.base}`)
      kept.base = asked.base
    }
    this.store.set(`together:${projectPath}`, JSON.stringify(kept))
    return this.look(projectPath)
  }

  /** Takes a workflow in after those in it already; one in it stays where it is. */
  async take(projectPath: string, chatId: string): Promise<TogetherView> {
    const { chats } = this.kept(projectPath)
    return chats.includes(chatId) ? this.look(projectPath) : this.choose(projectPath, { chats: [...chats, chatId] })
  }

  /**
   * Brings a project's app up to its workflows and its branch as they are now: every change made before this was asked
   * is in it once it answers. The branch is as fetched last; `fetch` has it fetched behind, and taken in when it came.
   */
  async look(projectPath: string, fetch = false): Promise<TogetherView> {
    const running = this.looks.get(projectPath)
    let view: Promise<TogetherView>
    if (running === undefined) {
      view = this.gather(projectPath)
      const look: Look = { now: view }
      this.looks.set(projectPath, look)
      const after = (): void => {
        const next = look.next
        if (next === undefined) this.looks.delete(projectPath)
      }
      view.then(after, after)
    } else if (running.next === undefined) {
      // What runs may have read a workflow already: the next look starts once it is done.
      view = running.now.then(
        () => this.again(projectPath),
        () => this.again(projectPath),
      )
      running.next = view
    } else {
      view = running.next
    }
    if (fetch) void this.fetched(projectPath).catch(() => undefined)
    return view
  }

  private again(projectPath: string): Promise<TogetherView> {
    this.looks.delete(projectPath)
    return this.look(projectPath)
  }

  private async fetched(projectPath: string): Promise<void> {
    const [remote, base] = [await remoteOf(projectPath), await this.baseOf(projectPath)]
    if (remote === null || base === null) return
    const ref = `refs/remotes/${remote}/${base}`
    const at = () => git(projectPath, ['rev-parse', '--verify', '-q', ref]).catch(() => '')
    const before = await at()
    await git(projectPath, ['fetch', '-q', remote, base], {}, FETCH_MS)
    if (!this.closed && (await at()) !== before) await this.look(projectPath)
  }

  /** A look a moment from now, once for a run of changes. */
  private settle(projectPath: string): void {
    if (this.closed) return
    clearTimeout(this.settling.get(projectPath))
    this.settling.set(
      projectPath,
      setTimeout(() => {
        this.settling.delete(projectPath)
        this.look(projectPath).catch((error: unknown) => console.warn(`the app of ${projectPath} could not take its workflows' changes in: ${said(error)}`))
      }, SETTLE_MS),
    )
  }

  private kept(projectPath: string): Kept {
    try {
      const { base, chats } = JSON.parse(this.store.get(`together:${projectPath}`) ?? '{}') as { base?: unknown; chats?: unknown }
      return {
        base: typeof base === 'string' ? base : null,
        chats: Array.isArray(chats) ? chats.filter((id): id is string => typeof id === 'string') : [],
      }
    } catch {
      return { base: null, chats: [] }
    }
  }

  /** The project's workflows, those archived left out. */
  private list(projectPath: string): ChatView[] {
    return this.chats.list(projectPath)
  }

  private projectOf(chatId: string): string | null {
    return this.chats.list().find((chat) => chat.id === chatId)?.projectPath ?? null
  }

  /** The branch a project's app is on: the one chosen, else its folder's where the remote has it, else the remote's default. */
  private async baseOf(projectPath: string): Promise<string | null> {
    const remote = await remoteOf(projectPath)
    if (remote === null) return null
    const { base } = this.kept(projectPath)
    if (base !== null && (await this.has(projectPath, base))) return base
    const folder = await currentBranch(projectPath)
    if (folder !== null && (await this.has(projectPath, folder))) return folder
    return (await baseFor(projectPath, null, false)).name
  }

  /** Whether a project's app can be on a branch: any its remote has, as fetched last, by the name it has there. */
  async has(projectPath: string, base: string): Promise<boolean> {
    const remote = await remoteOf(projectPath)
    // HEAD only names another, and git takes a name with a dash in front for an option.
    if (remote === null || base === 'HEAD' || base.startsWith('-')) return false
    return git(projectPath, ['show-ref', '--verify', '-q', `refs/remotes/${remote}/${base}`]).then(
      () => true,
      () => false,
    )
  }

  private async gather(projectPath: string): Promise<TogetherView> {
    if (!(await canBranch(projectPath))) {
      throw new UserError("this project is not a git repository of its own, so its workflows' changes cannot be put together: they work in its folder, and each workflow's App shows that")
    }
    const base = await this.baseOf(projectPath)
    const own = this.list(projectPath)
    const { chats } = this.kept(projectPath)
    const start = (await baseFor(projectPath, base, false)).ref
    let commit = await git(projectPath, ['rev-parse', `${start}^{commit}`])
    const branch = commit
    const standard = base === null ? null : (await baseFor(projectPath, null, false)).name
    const found = new Map<string, Member>()
    const taken: { chatId: string; commit: string }[] = []
    for (const id of chats) {
      const chat = own.find((one) => one.id === id)
      if (chat === undefined) continue
      const member = memberOf(chat, base, standard, true)
      found.set(id, member)
      if (member.state !== 'out') continue
      const theirs = await this.snapshotOf(chat)
      if (theirs === null) {
        found.set(id, { ...member, state: 'away' })
        continue
      }
      const merged = await mergeOf(projectPath, commit, theirs)
      if (merged.tree === null) {
        const against = await this.against(projectPath, theirs, branch, taken)
        found.set(id, { ...member, state: 'conflicts', files: (against?.files ?? merged.files ?? []).slice(0, FILES_TOLD), with: against?.chatId ?? null, ...(against === null ? { several: true as const } : {}) })
        continue
      }
      commit = await git(projectPath, ['commit-tree', merged.tree, '-p', commit, '-p', theirs, '-m', 'Together'], NOBODY)
      taken.push({ chatId: id, commit: theirs })
      found.set(id, { ...member, state: 'in' })
    }
    const files = await this.move(projectPath, commit)
    const view: TogetherView = {
      base,
      remote: await remoteOf(projectPath),
      members: [...[...found.values()], ...own.filter((chat) => !found.has(chat.id)).map((chat) => memberOf(chat, base, standard, false))],
    }
    const was = JSON.stringify(this.views.get(projectPath) ?? null)
    this.views.set(projectPath, view)
    if (this.closed) return view
    if (files.length > 0) this.emit('moved', { projectPath, files })
    if (was !== JSON.stringify(view)) this.emit('view', { projectPath })
    return view
  }

  /** The first that a workflow conflicts with by itself: the branch (chatId null), or a workflow in the app already. */
  private async against(projectPath: string, theirs: string, branch: string, taken: readonly { chatId: string; commit: string }[]): Promise<{ chatId: string | null; files: string[] } | null> {
    for (const other of [{ chatId: null, commit: branch }, ...taken]) {
      const { files } = await mergeOf(projectPath, other.commit, theirs)
      if (files !== null && files.length > 0) return { chatId: other.chatId, files }
    }
    return null
  }

  /**
   * A workflow's changes, as a commit; null where there are none to read. In the middle of a merge or a rebase its
   * files may hold conflicts: it stays as it was before that.
   */
  private async snapshotOf(chat: Source): Promise<string | null> {
    if (chat.worktree === null || !(await exists(join(chat.worktree, '.git')))) return null
    const last = this.snapshots.get(chat.id)
    try {
      if (await underWay(chat.worktree)) {
        return last?.commit ?? (chat.branch === null ? null : await git(chat.worktree, ['rev-parse', '--verify', '-q', `refs/heads/${chat.branch}`]))
      }
      const taken = await takeSnapshot(chat.worktree, last)
      this.snapshots.set(chat.id, taken)
      return taken.commit
    } catch (error) {
      // A file that went while it was read, say: the next look has it.
      console.warn(`the changes of workflow ${chat.id} could not be read: ${said(error)}`)
      return last?.commit ?? null
    }
  }

  /** Puts the project's app at a commit, its worktree made first where there is none; says which files that changed. */
  private async move(projectPath: string, commit: string): Promise<string[]> {
    const path = this.folder(projectPath)
    if (!(await exists(join(path, '.git')))) {
      await exclude(projectPath)
      await git(projectPath, ['worktree', 'prune'])
      await git(projectPath, ['worktree', 'add', '-q', '--detach', path, commit])
      await furnish(projectPath, path)
      return []
    }
    const at = await git(path, ['rev-parse', 'HEAD'])
    if (at === commit) return []
    const files = (await git(path, ['diff', '--name-only', '--no-renames', '-z', at, commit])).split('\0').filter(Boolean)
    // What a server wrote over a file git keeps (a formatted config, say) gives way; what git does not keep stays.
    const reset = () => git(path, ['-c', 'core.logAllRefUpdates=false', 'reset', '-q', '--hard', commit])
    await reset().catch(async () => {
      // A hub that was killed here left git's lock behind: nobody else works in this worktree.
      await rm(await gitPath(path, 'index.lock'), { force: true })
      return reset()
    })
    return files
  }
}

/** A workflow before its changes are looked at: whether it could be in an app on `base` at all. */
function memberOf(chat: Source, base: string | null, standard: string | null, chosen: boolean): Member {
  const on = chat.base ?? standard
  const state = chat.worktree === null ? 'folder' : on !== base ? 'elsewhere' : 'out'
  return { chatId: chat.id, state, chosen, base: on, files: [], with: null }
}
