import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { type Chats, UserError } from './chats.ts'
import type { GitHub } from './github.ts'
import type { Live } from './live.ts'
import type { ComparisonIndex, Maps, SheetChanges } from './maps.ts'
import type { Store, WorkRecord } from './store.ts'
import { currentBranch, remoteOf } from './worktrees.ts'

/**
 * The gate a chat's finished work passes: Claude puts it to the person (`work_ready`), who accepts it or sends it back.
 *
 * Presenting checks that the work is whole (committed, pushed, its pull request open at the same commit, into the
 * branch the workflow builds on), keeps the commit it was presented at, and shows the person a card: Claude's summary,
 * the commits and files, the change drawn on the map (the branch it goes into and the work's branch scanned and
 * compared) and what Claude showed while presenting. Accepting merges the pull request, only at that commit, and
 * brings the project's own folder up to it; where that folder is schematic's own, schematic goes live with it
 * (live.ts). Sending back types the person's note into the chat, for Claude to go on. Claude never merges.
 *
 * Conflicts are Claude's to resolve, without the person asking. Work that conflicts with the branch it goes into is not
 * presented: Claude hears to merge that in first. Work presented already is looked at again after each accept, and every
 * minute (that branch moves on GitHub too): once it conflicts, it goes back to its Claude, which merges the branch in and
 * presents it again. A step of a running chain is the chain's to send back (chains.ts).
 */

const run = promisify(execFile)

/** The most commits and files a card lists; it counts the rest. */
const COMMITS_LISTED = 50
const FILES_LISTED = 300
const TITLE_LIMIT = 200
const SUMMARY_LIMIT = 20_000
const NOTE_LIMIT = 10_000
/** How many files that conflict Claude is told by name; it hears of them all as it merges. */
const CONFLICTS_NAMED = 10
/** Between two looks at whether the works still waiting can be merged. */
const LOOK_MS = 60_000
/** Read in a chat's worktree from the project's own folder: not the chat's work (worktrees.ts). */
const SHARED = '.claude/settings.local.json'

async function git(cwd: string, args: readonly string[], timeout = 60_000): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    // Nothing may ask for a password: the hub has no terminal to ask in.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

/** The last line git said of a failure, for the person. */
function said(error: unknown): string {
  const failed = error as { stderr?: unknown; message?: unknown }
  const text = typeof failed.stderr === 'string' && failed.stderr.trim() !== '' ? failed.stderr : String(failed.message ?? error)
  return text.trim().split('\n').at(-1)?.replace(/^(fatal|error): /, '') ?? ''
}

/**
 * Two commits merged in git's own store, nothing checked out: the tree they make, or the files they conflict in; both
 * null where git cannot say (one older than 2.38, or a commit it does not know).
 */
export async function mergeOf(folder: string, onto: string, head: string): Promise<{ tree: string | null; files: string[] | null }> {
  try {
    const out = await git(folder, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', onto, head])
    return { tree: out.split('\0')[0]?.trim() || null, files: [] }
  } catch (error) {
    const { code, stdout } = error as { code?: unknown; stdout?: unknown }
    // 1 with files says they conflict: the tree it made, then the files. A branch git does not know is a 1 without any.
    const files = code === 1 && typeof stdout === 'string' ? stdout.split('\0').slice(1).filter(Boolean) : []
    return { tree: null, files: files.length > 0 ? files : null }
  }
}

/**
 * The files in which a commit conflicts with a remote's branch, as fetched last: none where it merges, null where git
 * cannot say.
 */
export async function conflictsWith(folder: string, onto: string, head: string): Promise<string[] | null> {
  return (await mergeOf(folder, onto, head)).files
}

/** The files named in a sentence, in brackets with a space before; '' where none are known. */
function named(files: readonly string[]): string {
  return files.length === 0 ? '' : ` (${files.slice(0, CONFLICTS_NAMED).join(', ')}${files.length > CONFLICTS_NAMED ? ', …' : ''})`
}

/** What Claude does about work that conflicts with the branch it goes into. */
function mergeIn(remote: string, into: string): string {
  return (
    `Merge ${into} in (\`git fetch ${remote} ${into} && git merge ${remote}/${into}\`), resolve the conflicts so that what both sides meant still holds, ` +
    'check your work with it, commit, push, and present it again with work_ready, its summary saying what conflicted and how you resolved it. ' +
    'Do this without asking the person, unless the two sides want different things and nothing says which goes.'
  )
}

export type WorkCommit = { sha: string; subject: string }
export type WorkFile = { path: string; from?: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; added: number | null; removed: number | null }
/** What the map shows of a work: its sheets that changed, and the one to open first; or why it cannot. */
export type WorkMap = { base: string; head: string; top: string; focus: string; sheets: SheetChanges[] } | { error: string }
/** Where a work's pull request stands on GitHub now, for the card: its checks, conflicts, and whether its branch moved. */
export type WorkStatus = {
  state: 'open' | 'closed' | 'merged'
  checks: 'passing' | 'failing' | 'running' | 'none'
  mergeable: 'yes' | 'conflicts' | 'unknown'
  draft: boolean
  moved: boolean
}
/** Where the project's own folder stands after a work was accepted: brought up to the merge, or why not. */
export type Checkout = { updated: true; head: string } | { updated: false; reason: string }

/** The files of `git diff --name-status -z -M`, in order: renames with the path they came from. */
export function parseNameStatus(out: string): Pick<WorkFile, 'path' | 'from' | 'status'>[] {
  const parts = out.split('\0')
  const files: Pick<WorkFile, 'path' | 'from' | 'status'>[] = []
  for (let at = 0; at < parts.length; at++) {
    const code = parts[at] ?? ''
    if (code === '') continue
    if (code.startsWith('R') || code.startsWith('C')) {
      const from = parts[++at] ?? ''
      const path = parts[++at] ?? ''
      files.push(code.startsWith('R') ? { path, from, status: 'renamed' } : { path, status: 'added' })
    } else {
      const path = parts[++at] ?? ''
      files.push({ path, status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified' })
    }
  }
  return files
}

/** The lines each file gained and lost, from `git diff --numstat -z -M`, by path; null for a binary file. */
export function parseNumstat(out: string): Map<string, { added: number | null; removed: number | null }> {
  const parts = out.split('\0')
  const counts = new Map<string, { added: number | null; removed: number | null }>()
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at] ?? ''
    if (part === '') continue
    const first = part.indexOf('\t')
    const second = part.indexOf('\t', first + 1)
    if (first === -1 || second === -1) continue
    const [added, removed] = [part.slice(0, first), part.slice(first + 1, second)]
    let path = part.slice(second + 1)
    // A rename: the paths follow, from and to.
    if (path === '') {
      at += 2
      path = parts[at] ?? ''
    }
    counts.set(path, { added: added === '-' ? null : Number(added), removed: removed === '-' ? null : Number(removed) })
  }
  return counts
}

/**
 * The sheet a work is first shown on: the deepest folder that holds every sheet it changed, the top one when its
 * changes lie far apart. `sheets` is every sheet of the comparison, for the folders between.
 */
export function focusOf(index: Pick<ComparisonIndex, 'top' | 'sheets'>): string {
  const changed = index.sheets.filter((sheet) => sheet.status !== 'same' || sheet.changes > 0)
  if (changed.length === 0) return index.top
  const parent = new Map(index.sheets.map((sheet) => [sheet.id, sheet.parent]))
  const above = new Set(changed.flatMap((sheet) => (sheet.parent === null ? [] : [sheet.parent])))
  const chain = (id: string): string[] => {
    const ids: string[] = []
    for (let at: string | null | undefined = id; at !== null && at !== undefined && !ids.includes(at); at = parent.get(at)) ids.unshift(at)
    return ids
  }
  const chains = changed.filter((sheet) => !above.has(sheet.id)).map((sheet) => chain(sheet.id))
  let shared = chains[0] ?? []
  for (const other of chains.slice(1)) {
    let length = 0
    while (length < shared.length && length < other.length && shared[length] === other[length]) length++
    shared = shared.slice(0, length)
  }
  return shared.at(-1) ?? index.top
}

/** What the card shows of a comparison: the sheets that changed, and the one to open first. */
export function mapOf(index: ComparisonIndex): WorkMap {
  const sheets = index.sheets.filter((sheet) => sheet.status !== 'same' || sheet.changes > 0)
  return { base: index.base, head: index.head, top: index.top, focus: focusOf(index), sheets }
}

function line(value: unknown, what: string, limit: number): string {
  if (typeof value !== 'string' || value.trim() === '') throw new UserError(`give ${what}`)
  return value.trim().slice(0, limit)
}

export class Acceptance {
  private readonly store: Store
  private readonly chats: Chats
  private readonly github: GitHub
  private readonly maps: Maps
  /** schematic going live with its own accepted work; none where the hub runs from no checkout of its own. */
  private readonly live: Live | undefined
  /** The works being accepted now: one click is one merge. */
  private readonly accepting = new Set<string>()
  /** Whether a chat's work is seen to by another: a step of a running chain, whose conflicts the chain sends back. */
  seenTo: (chatId: string) => boolean = () => false
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(store: Store, chats: Chats, github: GitHub, maps: Maps, live?: Live) {
    this.store = store
    this.chats = chats
    this.github = github
    this.maps = maps
    this.live = live
  }

  /**
   * Draws on the map the works still waiting whose comparison the hub stopped before it was done, and looks, now and
   * every so often, whether those waiting can still be merged.
   */
  open(everyMs = LOOK_MS): void {
    for (const work of this.store.openWorks()) if (work.map === 'pending') void this.compare(work).catch(() => undefined)
    const again = (): void => {
      void this.look().then(() => {
        if (!this.closed) this.timer = setTimeout(again, everyMs).unref()
      })
    }
    again()
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
  }

  /**
   * Puts a chat's work to the person: the branch checked out in its worktree, as pushed and as its pull request has
   * it. What is not whole yet is refused, saying what Claude should do first. Answers what Claude is told.
   */
  async present(chatId: string, asked: { title?: unknown; summary?: unknown; toolUseId?: unknown }): Promise<string> {
    const chat = this.chats.get(chatId)
    const title = line(asked.title, 'the work a title', TITLE_LIMIT)
    const summary = line(asked.summary, 'a summary: what changed and why, for the person deciding', SUMMARY_LIMIT)
    const cwd = chat.worktree
    if (cwd === null) {
      throw new UserError("this chat works in the project's own folder, not a worktree of its own, so it has no branch of its own to accept: tell the person where the work is")
    }
    const dirty = (await git(cwd, ['status', '--porcelain', '--untracked-files=all']))
      .split('\n')
      .filter((found) => found !== '' && found !== `?? ${SHARED}`)
    if (dirty.length > 0) {
      const named = dirty.slice(0, 5).map((found) => found.slice(3)).join(', ')
      throw new UserError(`the worktree has changes that are not committed (${named}${dirty.length > 5 ? ', …' : ''}): commit them or take out what does not belong, push, and present it again`)
    }
    const branch = await currentBranch(cwd)
    if (branch === null) throw new UserError('the worktree is not on a branch: check out the branch of the work, and present it again')
    const head = (await git(cwd, ['rev-parse', 'HEAD'])).trim()
    const remote = await remoteOf(cwd)
    if (remote === null) throw new UserError('the project has no remote to push the branch to')
    const pushed = (await git(cwd, ['ls-remote', '--heads', remote, `refs/heads/${branch}`])).trim().split(/\s+/)[0] ?? ''
    // Where its pull request goes: the branch the workflow builds on, or the default branch where none is known.
    const into = chat.base === null ? { name: 'the default branch', create: 'gh pr create' } : { name: chat.base, create: `gh pr create --base ${chat.base}` }
    if (pushed === '') {
      throw new UserError(`${branch} is not pushed: push it (\`git push -u ${remote} ${branch}\`), open its pull request into ${into.name} (\`${into.create}\`), and present it again`)
    }
    if (pushed !== head) throw new UserError(`${branch} on ${remote} is not at the commit checked out here (${head.slice(0, 10)}): push it, and present it again`)
    const pull = await this.github.pullFor(chat.projectPath, branch)
    if (pull === null) throw new UserError(`${branch} has no open pull request: open one into ${into.name} (\`${into.create}\`), and present it again`)
    if (chat.base !== null && pull.into !== chat.base) {
      throw new UserError(
        `pull request #${pull.number} goes into ${pull.into}, but this workflow builds on ${chat.base}: point it there (\`gh pr edit ${pull.number} --base ${chat.base}\`), ` +
          `or, if the work belongs on ${pull.into}, move the workflow there first (workflow_base); then present it again`,
      )
    }
    if (pull.head !== head) {
      throw new UserError(`pull request #${pull.number} is at ${pull.head.slice(0, 10)}, not ${head.slice(0, 10)}: GitHub may not have the push yet; present it again in a moment`)
    }
    await git(cwd, ['fetch', '-q', remote, pull.into]).catch(() => '')
    const base = (await git(cwd, ['merge-base', head, `${remote}/${pull.into}`]).catch(() => '')).trim()
    if (base === '') throw new UserError(`${branch} has no commit in common with ${remote}/${pull.into}`)
    if (base === head) throw new UserError(`there is nothing to accept: ${branch} has no commit that ${pull.into} does not have`)
    const conflicts = (await conflictsWith(cwd, `${remote}/${pull.into}`, head)) ?? []
    if (conflicts.length > 0) throw new UserError(`${branch} conflicts with ${pull.into}, which moved on${named(conflicts)}. ${mergeIn(remote, pull.into)}`)

    const count = Number((await git(cwd, ['rev-list', '--count', `${base}..${head}`])).trim())
    const commits = (await git(cwd, ['log', '--reverse', '--format=%H%x1f%s', `${base}..${head}`]))
      .split('\n')
      .filter(Boolean)
      .slice(0, COMMITS_LISTED)
      .map((found): WorkCommit => {
        const [sha = '', subject = ''] = found.split('\x1f')
        return { sha, subject }
      })
    const counts = parseNumstat(await git(cwd, ['diff', '--numstat', '-z', '-M', base, head]))
    const changed = parseNameStatus(await git(cwd, ['diff', '--name-status', '-z', '-M', base, head]))
    const files = changed.slice(0, FILES_LISTED).map((file): WorkFile => ({ ...file, ...(counts.get(file.path) ?? { added: null, removed: null }) }))

    const work: WorkRecord = {
      id: randomBytes(6).toString('base64url').replaceAll(/[-_]/g, 'x'),
      chatId,
      projectPath: chat.projectPath,
      state: 'open',
      title,
      branch,
      into: pull.into,
      remote,
      base,
      head,
      pull: { number: pull.number, url: pull.url, title: pull.title },
      map: 'pending',
      merged: null,
      at: Date.now(),
    }
    // Presented again: the card before stands aside for this one.
    const before = this.store.openWork(chatId)
    if (before !== undefined) {
      this.store.updateWork(before.id, { state: 'superseded' })
      this.chats.addEvent(chatId, 'work.superseded', { workId: before.id, by: work.id })
    }
    this.store.addWork(work)
    this.chats.addEvent(chatId, 'work.ready', {
      workId: work.id,
      ...(typeof asked.toolUseId === 'string' ? { toolUseId: asked.toolUseId } : {}),
      title,
      summary,
      branch,
      into: pull.into,
      base,
      head,
      pull: work.pull,
      commits,
      files,
      more: { commits: Math.max(0, count - commits.length), files: Math.max(0, changed.length - files.length) },
    })
    this.chats.touch(chatId)
    void this.compare(work).catch(() => undefined)
    const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
    return (
      `Put to the person as pull request #${pull.number} (${pull.url}): ${plural(count, 'commit')}, ${plural(changed.length, 'file')}, ${branch} into ${pull.into}. ` +
      'They accept it in schematic, which merges it, or send it back with what to change, which reaches you as their message. ' +
      'End your turn now, with one short line at most: the card shows your summary, the commits and files and the change on the schema, so do not repeat any of it. Never merge it yourself.'
    )
  }

  /** Compares the work's base and head on the project's map, and tells the card what changed there, or why it cannot. */
  private async compare(work: WorkRecord): Promise<void> {
    let map: WorkMap
    try {
      const view = await this.maps.view(work.projectPath)
      if (!view.enabled) throw new Error(view.reason ?? 'the map is off')
      if (view.scannedAt === null) throw new Error('this project has no map yet: scan it from its Map, and the next work is drawn on it')
      map = mapOf(await this.maps.compareCommits(work.projectPath, work.base, work.head))
    } catch (error) {
      map = { error: (error as Error).message }
    }
    if (this.store.work(work.id) === undefined) return
    this.store.updateWork(work.id, { map: 'done' })
    this.chats.addEvent(work.chatId, 'work.map', { workId: work.id, ...map })
  }

  /** A work of the chat, in whatever state. */
  private workOf(chatId: string, workId: string): WorkRecord {
    const work = this.store.work(workId)
    if (work === undefined || work.chatId !== chatId) throw new UserError('there is no such work in this chat')
    return work
  }

  /** A work of the chat that waits for the person; one answered already says how. */
  private openOf(chatId: string, workId: string): WorkRecord {
    const work = this.workOf(chatId, workId)
    if (work.state === 'accepted') throw new UserError('this work is accepted already')
    if (work.state === 'returned') throw new UserError('this work was sent back')
    if (work.state === 'superseded') throw new UserError('Claude presented this work again: answer the newest card')
    return work
  }

  /** Whether the hub runs from a project's folder: schematic's own, which stays on the branch it runs. */
  runsHub(projectPath: string): boolean {
    return this.live?.owns(projectPath) === true
  }

  /** Where a work's pull request stands now: its checks, whether it conflicts, whether its branch moved since. */
  async status(chatId: string, workId: string): Promise<WorkStatus> {
    const work = this.workOf(chatId, workId)
    const pull = await this.github.pull(work.projectPath, work.pull.number).catch((error: Error) => {
      throw error instanceof UserError ? error : new UserError(`GitHub did not answer: ${error.message.replace(/^gh: /, '')}`)
    })
    return { state: pull.state, checks: pull.checks, mergeable: pull.mergeable, draft: pull.draft, moved: pull.state === 'open' && pull.head !== work.head }
  }

  /**
   * Accepts a work: merges its pull request (a merge commit), only while its branch is at the commit presented, takes
   * the branch off the remote, and brings the project's own folder up to the merge where nothing is in the way. A pull
   * request merged on GitHub meanwhile counts as accepted. Where that folder is the one the hub runs from, schematic
   * then goes live with it, after the answer: the card hears how far it came (`work.live`).
   */
  async accept(chatId: string, workId: string): Promise<void> {
    const work = this.openOf(chatId, workId)
    if (this.accepting.has(workId)) throw new UserError('it is being accepted already')
    this.accepting.add(workId)
    try {
      const pull = await this.github.pull(work.projectPath, work.pull.number)
      let merged: string
      if (pull.state === 'merged') {
        merged = pull.merged ?? ''
      } else if (pull.state === 'closed') {
        throw new UserError(`pull request #${pull.number} was closed on GitHub: reopen it there, or ask Claude to present the work again`)
      } else if (pull.head !== work.head) {
        throw new UserError('the branch moved since it was presented: ask Claude to present it again')
      } else {
        merged = await this.github.merge(work.projectPath, pull, work.head)
      }
      this.store.updateWork(workId, { state: 'accepted', merged })
      const deleted = await git(work.projectPath, ['push', '-q', work.remote, '--delete', work.branch]).then(
        () => true,
        () => false,
      )
      const checkout = await this.update(work)
      this.chats.addEvent(chatId, 'work.accepted', { workId, merged, deleted, checkout })
      this.chats.touch(chatId)
      // The works still waiting may conflict with this one now. Where the hub restarts for it, the next one looks.
      if (checkout.updated && this.live?.owns(work.projectPath) === true) void this.live.follow(chatId, workId).then(() => this.look())
      else void this.look()
    } catch (error) {
      const message = error instanceof UserError ? error.message : said(error)
      this.chats.addEvent(chatId, 'work.failed', { workId, error: message })
      throw error instanceof UserError ? error : new UserError(message)
    } finally {
      this.accepting.delete(workId)
    }
  }

  /** Brings the project's own folder up to the merge: only on the branch merged into, with nothing of its own in the way. */
  private async update(work: WorkRecord): Promise<Checkout> {
    const folder = work.projectPath
    const on = await currentBranch(folder)
    if (on !== work.into) return { updated: false, reason: on === null ? 'it is not on a branch' : `it is on ${on}, not ${work.into}` }
    if ((await git(folder, ['status', '--porcelain', '--untracked-files=no'])).trim() !== '') {
      return { updated: false, reason: 'it has changes that are not committed' }
    }
    try {
      await git(folder, ['fetch', '-q', work.remote, work.into])
      await git(folder, ['merge', '-q', '--ff-only', `${work.remote}/${work.into}`])
    } catch (error) {
      return { updated: false, reason: said(error) }
    }
    return { updated: true, head: (await git(folder, ['rev-parse', 'HEAD'])).trim() }
  }

  /**
   * Looks whether the works still waiting can be merged into their branches as those are on the remote now, and sends
   * back to its Claude each that conflicts. What cannot be told now (no network, say) the next look sees.
   */
  async look(): Promise<void> {
    try {
      const fetched = new Set<string>()
      for (const { id } of this.store.openWorks()) {
        const work = this.free(id)
        if (work === undefined) continue
        const branch = [work.projectPath, work.remote, work.into].join('\0')
        if (!fetched.has(branch)) await git(work.projectPath, ['fetch', '-q', work.remote, work.into]).catch(() => '')
        fetched.add(branch)
        await this.resolve(work).catch(() => undefined)
      }
    } catch {
      // The hub is stopping: its store is closed.
    }
  }

  /**
   * A work that can go back to its Claude now: still waiting, in a workflow at rest, not archived, that no chain sees
   * to. Not while schematic goes live: a hub that restarts forgets the messages it has not typed yet.
   */
  private free(workId: string): WorkRecord | undefined {
    const work = this.store.work(workId)
    if (this.closed || this.live?.busy === true || work?.state !== 'open' || this.accepting.has(workId) || this.seenTo(work.chatId)) return undefined
    const chat = this.chats.get(work.chatId)
    const rests = (chat.status === 'idle' || chat.status === 'stopped') && chat.queue.length === 0 && chat.asks.length === 0
    return rests && !chat.archived ? work : undefined
  }

  /** Sends a work back to its Claude where it conflicts with the branch it goes into, as fetched last: to merge that in. */
  private async resolve({ id, projectPath, remote, into, head, pull }: WorkRecord): Promise<void> {
    const files = await conflictsWith(projectPath, `${remote}/${into}`, head)
    if (files?.length === 0) return
    // GitHub merges it, so its word goes; and one merged or closed there has nothing left to resolve.
    const { state, mergeable } = await this.github.pull(projectPath, pull.number)
    if (state !== 'open' || mergeable === 'yes' || (files === null && mergeable !== 'conflicts')) return
    // The person may have answered it meanwhile, or written in the chat.
    const work = this.free(id)
    if (work === undefined) return
    const conflicts = files ?? []
    const note = `pull request #${pull.number} conflicts with ${into}, which moved on since you presented it${named(conflicts)}. ${mergeIn(remote, into)}`
    this.store.updateWork(id, { state: 'returned' })
    this.chats.addEvent(work.chatId, 'work.returned', { workId: id, note, conflicts })
    this.chats.touch(work.chatId)
    await this.chats.send(work.chatId, `From schematic, not the person, who has not answered yet: ${note}`).catch((error: unknown) => {
      this.chats.addEvent(work.chatId, 'notice', { text: `Claude could not be told to resolve the conflicts with ${into}: ${said(error)}`, level: 'error' })
    })
  }

  /** Sends a work back: the person's note goes to Claude as their message, typed into the chat. */
  async sendBack(chatId: string, workId: string, note: unknown): Promise<void> {
    const work = this.openOf(chatId, workId)
    if (this.accepting.has(workId)) throw new UserError('it is being accepted')
    const text = line(note, 'what to change: it goes to Claude as your message', NOTE_LIMIT)
    this.store.updateWork(work.id, { state: 'returned' })
    this.chats.addEvent(chatId, 'work.returned', { workId, note: text })
    this.chats.touch(chatId)
    await this.chats.send(chatId, `Not accepted yet: ${text}`)
  }
}
