import { execFile, spawn } from 'node:child_process'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './chats.ts'
import type { Surface } from './surfaces.ts'
import { worktreePath } from './worktrees.ts'

const run = promisify(execFile)

/** Never listed: git's own folder and Finder's litter. */
const HIDDEN = new Set(['.git', '.DS_Store'])
/** Skipped by the walk of a folder that is not a git repository, where nothing says what is ignored. */
const HEAVY = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.angular', '.cache'])
/** The most of a file sent as text. */
const MAX_TEXT = 1024 * 1024
/** The most of an image sent as it is. */
const MAX_RAW = 20 * 1024 * 1024
const MAX_ENTRIES = 5000
const MAX_WALK = 50_000
/** How long a project's list of files is reused by Go to file. */
const LIST_TTL = 15_000
/** How many commits' lists of files are kept for Go to file. */
const KEPT_COMMITS = 8

/** What the hub sends of an image, by extension. SVG is text, but it is sent as an image too, for a preview. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
}

export type Entry = { name: string; kind: 'dir' | 'file'; link?: true; ignored?: true }
export type Listing = { path: string; entries: Entry[]; truncated?: true }
export type FileText = {
  path: string
  size: number
  modifiedAt: number
  /** An image shows as one (through `raw`), a binary file only as its size. */
  kind: 'text' | 'binary' | 'image'
  text?: string
  /** Only the first MiB came. */
  truncated?: true
}
export type Found = { path: string; positions: number[] }
export type GrepMatch = { path: string; line: number; text: string }
export type GrepOptions = { regex?: boolean; caseSensitive?: boolean; limit?: number; signal?: AbortSignal }

function inside(root: string, path: string): boolean {
  return path === root || path.startsWith(root + sep)
}

/** A path as the web app sends it: relative to the project, `/` between folders, `''` for the project itself. */
export function cleanPath(path: string): string {
  if (path.includes('\0')) throw new UserError('a path cannot hold a NUL character')
  return path
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .join('/')
}

/** Git's own test: a NUL in the first 8000 bytes makes a file binary. */
function binary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0)
}

/** A file read as far as `bytes` go: its text, ending on a whole line where not all of it came, or that it is binary. */
function textOf(base: Pick<FileText, 'path' | 'size' | 'modifiedAt'>, read: Buffer): FileText {
  let bytes = read
  if (binary(bytes)) return { ...base, kind: 'binary' }
  const truncated = base.size > bytes.length
  if (truncated) {
    // End on a whole line, so no character is cut in half.
    const end = bytes.lastIndexOf(10)
    if (end > 0) bytes = bytes.subarray(0, end + 1)
  }
  const text = new TextDecoder('utf-8').decode(bytes)
  return { ...base, kind: 'text', text, ...(truncated ? { truncated: true as const } : {}) }
}

/** What a search looks for, as a pattern to mark the match with; null for an empty one. */
function searchOf(query: string, options: GrepOptions): { pattern: RegExp; limit: number } | null {
  if (query === '') return null
  if (query.includes('\n')) throw new UserError('search for one line at a time')
  try {
    const flags = options.caseSensitive ? '' : 'i'
    return { pattern: new RegExp(options.regex ? query : query.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags), limit: options.limit ?? 500 }
  } catch (error) {
    throw new UserError(`not a regular expression: ${(error as Error).message}`)
  }
}

const SCORE_GAP_LEADING = -0.005
const SCORE_GAP_TRAILING = -0.005
const SCORE_GAP_INNER = -0.01
const SCORE_MATCH_CONSECUTIVE = 1
const SCORE_MATCH_SLASH = 0.9
const SCORE_MATCH_WORD = 0.8
const SCORE_MATCH_CAPITAL = 0.7
const SCORE_MATCH_DOT = 0.6
const SCORE_BASENAME = 0.5

/**
 * How well `query` matches `path` as a fuzzy file name, and where: fzy's scoring (letters in a row, at the start of a
 * folder, a word or a capital count most), with a bonus when every letter lands in the file's own name. Null when the
 * letters are not all there in order. Case is ignored.
 */
export function fuzzy(query: string, path: string): { score: number; positions: number[] } | null {
  const needle = query.toLowerCase().replaceAll(/\s+/g, '')
  const haystack = path.toLowerCase()
  const n = needle.length
  const m = haystack.length
  if (n === 0) return { score: 0, positions: [] }
  let from = 0
  for (const char of needle) {
    from = haystack.indexOf(char, from) + 1
    if (from === 0) return null
  }
  if (n === m) return { score: Number.MAX_SAFE_INTEGER, positions: [...needle].map((_, index) => index) }
  if (m > 1024 || n > 128) return { score: -Infinity, positions: [] }
  const bonus = new Float64Array(m)
  for (let j = 0; j < m; j++) {
    const previous = j === 0 ? '/' : path[j - 1]!
    const current = path[j]!
    if (previous === '/') bonus[j] = SCORE_MATCH_SLASH
    else if (previous === '-' || previous === '_' || previous === ' ') bonus[j] = SCORE_MATCH_WORD
    else if (previous === '.') bonus[j] = SCORE_MATCH_DOT
    else if (previous >= 'a' && previous <= 'z' && current >= 'A' && current <= 'Z') bonus[j] = SCORE_MATCH_CAPITAL
  }
  // D: the best score with needle[i] matched at haystack[j]; M: the best with needle[..i] somewhere in haystack[..j].
  const D = new Float64Array(n * m)
  const M = new Float64Array(n * m)
  for (let i = 0; i < n; i++) {
    let previous = -Infinity
    const gap = i === n - 1 ? SCORE_GAP_TRAILING : SCORE_GAP_INNER
    for (let j = 0; j < m; j++) {
      const at = i * m + j
      if (needle[i] === haystack[j]) {
        let score = -Infinity
        if (i === 0) score = j * SCORE_GAP_LEADING + bonus[j]!
        else if (j > 0) score = Math.max(M[at - m - 1]! + bonus[j]!, D[at - m - 1]! + SCORE_MATCH_CONSECUTIVE)
        D[at] = score
        M[at] = previous = Math.max(score, previous + gap)
      } else {
        D[at] = -Infinity
        M[at] = previous = previous + gap
      }
    }
  }
  const positions = new Array<number>(n)
  let required = false
  let j = m - 1
  for (let i = n - 1; i >= 0; i--) {
    for (; j >= 0; j--) {
      const at = i * m + j
      if (D[at] !== -Infinity && (required || D[at] === M[at])) {
        required = i > 0 && j > 0 && M[at] === D[at - m - 1]! + SCORE_MATCH_CONSECUTIVE
        positions[i] = j--
        break
      }
    }
  }
  const base = path.lastIndexOf('/') + 1
  const score = M[n * m - 1]! + (positions[0]! >= base ? SCORE_BASENAME : 0)
  return { score, positions }
}

/** Runs git in `root`; null when it fails (not a repository, or no git). */
async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-C', root, ...args], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' })
    return stdout
  } catch {
    return null
  }
}

/** Which of `paths` (relative to `root`) git ignores; none outside a repository. */
function ignoredOf(root: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return Promise.resolve(new Set())
  return new Promise((done) => {
    const child = spawn('git', ['-C', root, 'check-ignore', '-z', '--stdin'], { stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk))
    child.on('error', () => done(new Set()))
    child.on('close', () => done(new Set(out.split('\0').filter(Boolean))))
    child.stdin.on('error', () => undefined)
    child.stdin.end(`${paths.join('\0')}\0`)
  })
}

/** A commit as the app names one: its whole hash (SHA-1, or SHA-256). */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** An entry of a tree as `git ls-tree -l` prints it: mode, type, object, size, then its path after a tab. */
const TREE_ENTRY = /^(\d+) (\w+) ([0-9a-f]+)(?: +(-|\d+))?\t(.*)$/s

/** The first `limit` bytes of a blob, and no more read: a file of a commit may be large. */
function blobHead(root: string, object: string, limit: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn('git', ['-C', root, 'cat-file', 'blob', object], { stdio: ['ignore', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    let length = 0
    child.stdout.on('data', (chunk: Buffer) => {
      if (length >= limit) return
      chunks.push(chunk)
      length += chunk.length
      if (length >= limit) child.kill()
    })
    child.on('error', fail)
    child.on('close', (code) => {
      if (code !== 0 && length < limit) return fail(new UserError(`git could not read ${object.slice(0, 10)}`))
      done(Buffer.concat(chunks).subarray(0, limit))
    })
  })
}

/** A folder that is not a git repository: every file, breadth first, without the usual heavy folders. */
async function walk(root: string): Promise<string[]> {
  const files: string[] = []
  const queue = ['']
  while (queue.length > 0 && files.length < MAX_WALK) {
    const folder = queue.shift()!
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (HIDDEN.has(entry.name)) continue
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      if (entry.isDirectory()) {
        if (!HEAVY.has(entry.name) && !entry.name.startsWith('.')) queue.push(path)
      } else if (entry.isFile()) {
        files.push(path)
      }
    }
  }
  return files.sort()
}

/** The text of a line from search, cut to a window around its match when it is very long (minified code). */
function clip(text: string, at: number): string {
  if (text.length <= 400) return text
  const start = Math.max(0, at - 120)
  return `${start > 0 ? '…' : ''}${text.slice(start, start + 360)}…`
}

/**
 * A project's files, read only: its folders, a file's text, Go to file and search. Every path is relative to the
 * project, and none may leave it, by `..` or through a link.
 */
export class ProjectFiles {
  private readonly lists = new Map<string, { at: number; files: Promise<string[]> }>()
  private readonly commitLists = new Map<string, Promise<string[]>>()

  /** The real path of `path` in `root`, which must stay inside it. */
  async resolve(root: string, path: string): Promise<string> {
    const clean = cleanPath(path)
    const wanted = resolve(root, clean)
    if (!inside(resolve(root), wanted)) throw new UserError(`${path} is outside the project`)
    const [realRoot, real] = await Promise.all([
      realpath(root),
      realpath(wanted).catch(() => {
        throw new UserError(`${clean || 'the project'} is not there`)
      }),
    ])
    if (!inside(realRoot, real)) throw new UserError(`${clean} leads outside the project`)
    return real
  }

  /** A folder's entries: folders first, then files, by name as people sort them; ignored ones are marked. */
  async list(root: string, path: string): Promise<Listing> {
    const clean = cleanPath(path)
    const folder = await this.resolve(root, clean)
    const dirents = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      throw new UserError(error.code === 'ENOTDIR' ? `${clean} is a file` : `cannot read ${clean || 'the project'}: ${error.code}`)
    })
    const entries: Entry[] = []
    for (const dirent of dirents) {
      if (HIDDEN.has(dirent.name)) continue
      if (dirent.isDirectory()) entries.push({ name: dirent.name, kind: 'dir' })
      else if (dirent.isFile()) entries.push({ name: dirent.name, kind: 'file' })
      else if (dirent.isSymbolicLink()) {
        const target = await stat(join(folder, dirent.name)).catch(() => null)
        entries.push({ name: dirent.name, kind: target?.isDirectory() ? 'dir' : 'file', link: true })
      }
    }
    const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    entries.sort((a, b) => (a.kind === b.kind ? names.compare(a.name, b.name) : a.kind === 'dir' ? -1 : 1))
    const shown = entries.slice(0, MAX_ENTRIES)
    // Asked by the real path, which is what git knows when a link led here.
    const prefix = relative(await realpath(root), folder).split(sep).join('/')
    const pathOf = (entry: Entry) => (prefix === '' ? entry.name : `${prefix}/${entry.name}`)
    const ignored = await ignoredOf(root, shown.map(pathOf))
    for (const entry of shown) if (ignored.has(pathOf(entry))) entry.ignored = true
    return { path: clean, entries: shown, ...(entries.length > MAX_ENTRIES ? { truncated: true as const } : {}) }
  }

  /** A file: its text when it has some (the first MiB of it), else what kind it is. */
  async read(root: string, path: string): Promise<FileText> {
    const clean = cleanPath(path)
    const file = await this.resolve(root, clean)
    const info = await stat(file)
    if (info.isDirectory()) throw new UserError(`${clean || 'the project'} is a folder`)
    if (!info.isFile()) throw new UserError(`${clean} is not a file`)
    const base = { path: clean, size: info.size, modifiedAt: Math.round(info.mtimeMs) }
    const extension = extname(file).toLowerCase()
    if (extension !== '.svg' && IMAGE_TYPES[extension] !== undefined) return { ...base, kind: 'image' }
    const handle = await open(file, 'r')
    try {
      const length = Math.min(info.size, MAX_TEXT)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      return textOf(base, buffer.subarray(0, bytesRead))
    } finally {
      await handle.close()
    }
  }

  /**
   * A path read at a commit: git takes `..` there as a way out of the folder, so it may hold none; a project in a
   * folder of its repository would otherwise read the rest of it.
   */
  private inCommit(path: string): string {
    const clean = cleanPath(path)
    if (clean.split('/').includes('..')) throw new UserError(`${path} is outside the project`)
    return clean
  }

  /** The commit `at`, checked to be one of the project's. */
  private async commit(root: string, at: string): Promise<string> {
    if (!COMMIT.test(at)) throw new UserError(`not a commit: ${at}`)
    if ((await git(root, ['cat-file', '-t', at]))?.trim() !== 'commit') throw new UserError(`the project has no commit ${at.slice(0, 10)}`)
    return at
  }

  /** What a path of the project is at a commit: its entry there, or null where it has none. */
  private async entryAt(root: string, at: string, clean: string): Promise<{ mode: string; type: string; object: string; size: number } | null> {
    const listed = await git(root, ['--literal-pathspecs', 'ls-tree', '-l', '-z', at, '--', clean])
    const match = TREE_ENTRY.exec((listed ?? '').split('\0')[0] ?? '')
    if (match === null || match[5] !== clean) return null
    const size = match[4] ?? '-'
    return { mode: match[1] as string, type: match[2] as string, object: match[3] as string, size: size === '-' ? 0 : Number(size) }
  }

  /** A file of the commit, as git has it there; its time is the commit's. */
  private async blobAt(root: string, at: string, path: string): Promise<{ clean: string; object: string; size: number; modifiedAt: number }> {
    const clean = this.inCommit(path)
    if (clean === '') throw new UserError('the project is a folder')
    const commit = await this.commit(root, at)
    const entry = await this.entryAt(root, commit, clean)
    if (entry === null) throw new UserError(`${clean} is not there at ${commit.slice(0, 10)}`)
    if (entry.type === 'tree') throw new UserError(`${clean} is a folder`)
    if (entry.type !== 'blob') throw new UserError(`${clean} is not a file`)
    const date = Number((await git(root, ['show', '-s', '--format=%ct', commit]))?.trim())
    return { clean, object: entry.object, size: entry.size, modifiedAt: Number.isFinite(date) ? date * 1000 : 0 }
  }

  /** A folder's entries at a commit, as `list` gives the folder's own; nothing is ignored, as git has every one. */
  async listAt(root: string, at: string, path: string): Promise<Listing> {
    const clean = this.inCommit(path)
    const commit = await this.commit(root, at)
    if (clean !== '') {
      const entry = await this.entryAt(root, commit, clean)
      if (entry === null) throw new UserError(`${clean} is not there at ${commit.slice(0, 10)}`)
      if (entry.type === 'commit') throw new UserError(`${clean} is a submodule, a repository of its own`)
      if (entry.type !== 'tree') throw new UserError(`${clean} is a file`)
    }
    // In the project's folder, git lists the folder asked for in it, by paths relative to it.
    const listed = await git(root, ['--literal-pathspecs', 'ls-tree', '-z', commit, ...(clean === '' ? [] : ['--', `${clean}/`])])
    if (listed === null) throw new UserError(`cannot read ${clean || 'the project'} at ${commit.slice(0, 10)}`)
    const entries: Entry[] = []
    for (const record of listed.split('\0')) {
      const match = TREE_ENTRY.exec(record)
      if (match === null) continue
      const name = (match[5] as string).split('/').at(-1) as string
      if (HIDDEN.has(name)) continue
      if (match[2] === 'tree' || match[2] === 'commit') entries.push({ name, kind: 'dir' })
      else entries.push({ name, kind: 'file', ...(match[1] === '120000' ? { link: true as const } : {}) })
    }
    const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    entries.sort((a, b) => (a.kind === b.kind ? names.compare(a.name, b.name) : a.kind === 'dir' ? -1 : 1))
    return { path: clean, entries: entries.slice(0, MAX_ENTRIES), ...(entries.length > MAX_ENTRIES ? { truncated: true as const } : {}) }
  }

  /** A file at a commit, as `read` gives the folder's own: a link is the path it names. */
  async readAt(root: string, at: string, path: string): Promise<FileText> {
    const blob = await this.blobAt(root, at, path)
    const base = { path: blob.clean, size: blob.size, modifiedAt: blob.modifiedAt }
    const extension = extname(blob.clean).toLowerCase()
    if (extension !== '.svg' && IMAGE_TYPES[extension] !== undefined) return { ...base, kind: 'image' }
    return textOf(base, await blobHead(root, blob.object, MAX_TEXT))
  }

  /** An image's bytes and type at a commit, to show it. */
  async rawAt(root: string, at: string, path: string): Promise<{ type: string; body: Buffer }> {
    const type = IMAGE_TYPES[extname(cleanPath(path)).toLowerCase()]
    if (type === undefined) throw new UserError(`${cleanPath(path)} is not an image`)
    const blob = await this.blobAt(root, at, path)
    if (blob.size > MAX_RAW) throw new UserError(`${blob.clean} is larger than 20 MiB`)
    return { type, body: await blobHead(root, blob.object, MAX_RAW) }
  }

  /** Go to file at a commit. */
  async findAt(root: string, at: string, query: string, limit = 50): Promise<{ files: Found[]; total: number }> {
    return this.match(await this.filesAt(root, await this.commit(root, at)), query, limit)
  }

  /** Every file of a commit, relative to the project; a commit never changes, so the last few are kept. */
  private filesAt(root: string, commit: string): Promise<string[]> {
    const key = `${root}\0${commit}`
    const kept = this.commitLists.get(key)
    if (kept !== undefined) return kept
    const files = git(root, ['ls-tree', '-r', '-z', '--name-only', commit]).then((listed) => {
      if (listed === null) throw new UserError(`cannot list the files of ${commit.slice(0, 10)}`)
      return listed.split('\0').filter((path) => path !== '').sort()
    })
    files.catch(() => this.commitLists.delete(key))
    this.commitLists.set(key, files)
    for (const old of [...this.commitLists.keys()].slice(0, -KEPT_COMMITS)) this.commitLists.delete(old)
    return files
  }

  /** Search at a commit: as `grep`, in the files git has there. */
  async grepAt(root: string, at: string, query: string, options: GrepOptions = {}): Promise<{ matches: GrepMatch[]; truncated?: true }> {
    const commit = await this.commit(root, at)
    const search = searchOf(query, options)
    if (search === null) return { matches: [] }
    const found = await this.gitGrep(root, query, search.pattern, search.limit, options, commit)
    if (found === null) throw new UserError(`cannot search ${commit.slice(0, 10)}`)
    return found
  }

  /** An image's bytes and type, to show it. */
  async raw(root: string, path: string): Promise<{ type: string; body: Buffer }> {
    const clean = cleanPath(path)
    const type = IMAGE_TYPES[extname(clean).toLowerCase()]
    if (type === undefined) throw new UserError(`${clean} is not an image`)
    const file = await this.resolve(root, clean)
    const info = await stat(file)
    if (!info.isFile()) throw new UserError(`${clean} is not a file`)
    if (info.size > MAX_RAW) throw new UserError(`${clean} is larger than 20 MiB`)
    return { type, body: await readFile(file) }
  }

  /** Go to file: the files whose path fuzzily matches `query`, the best first. */
  async find(root: string, query: string, limit = 50): Promise<{ files: Found[]; total: number }> {
    return this.match(await this.files(root), query, limit)
  }

  /** The files whose path fuzzily matches `query`, the best first, and how many there are. */
  private match(files: readonly string[], query: string, limit: number): { files: Found[]; total: number } {
    if (query.trim() === '') return { files: [], total: files.length }
    const found: (Found & { score: number })[] = []
    for (const path of files) {
      const match = fuzzy(query, path)
      if (match !== null) found.push({ path, ...match })
    }
    found.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    return { files: found.slice(0, limit).map(({ path, positions }) => ({ path, positions })), total: files.length }
  }

  /** Every file of the project that git does not ignore, relative to it; reused for a few seconds. */
  files(root: string): Promise<string[]> {
    const cached = this.lists.get(root)
    if (cached !== undefined && Date.now() - cached.at < LIST_TTL) return cached.files
    const files = this.collect(root)
    files.catch(() => this.lists.delete(root))
    this.lists.set(root, { at: Date.now(), files })
    return files
  }

  private async collect(root: string): Promise<string[]> {
    const [listed, deleted] = await Promise.all([
      git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
      git(root, ['ls-files', '-z', '--deleted']),
    ])
    if (listed === null) return walk(root)
    const gone = new Set((deleted ?? '').split('\0'))
    return [...new Set(listed.split('\0'))].filter((path) => path !== '' && !gone.has(path)).sort()
  }

  /**
   * Search: the lines with `query` in them, in files git does not ignore (`git grep`), or in every text file of a folder
   * that is not a repository. A plain string unless `regex` (extended regular expressions); case is ignored unless
   * `caseSensitive`. Stops at `limit` lines.
   */
  async grep(root: string, query: string, options: GrepOptions = {}): Promise<{ matches: GrepMatch[]; truncated?: true }> {
    const search = searchOf(query, options)
    if (search === null) return { matches: [] }
    const fromGit = await this.gitGrep(root, query, search.pattern, search.limit, options)
    if (fromGit !== null) return fromGit
    return this.walkGrep(root, search.pattern, search.limit, options.signal)
  }

  /** `git grep` in the folder, files not tracked too; or at `commit`, in what git has there. Null outside a repository. */
  private gitGrep(root: string, query: string, pattern: RegExp, limit: number, options: GrepOptions, commit?: string): Promise<{ matches: GrepMatch[]; truncated?: true } | null> {
    const args = ['-C', root, 'grep', ...(commit === undefined ? ['--untracked'] : []), '-I', '-n', '-z', '--no-color', options.regex ? '-E' : '-F']
    if (!options.caseSensitive) args.push('-i')
    args.push('-e', query)
    // At a commit, git names each file after it: `<commit>:<path>`.
    if (commit !== undefined) args.push(commit, '--')
    const prefix = commit === undefined ? '' : `${commit}:`
    return new Promise((done, fail) => {
      const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'], signal: options.signal })
      const matches: GrepMatch[] = []
      let truncated = false
      let rest = ''
      let errors = ''
      const timer = setTimeout(() => child.kill(), 15_000)
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (truncated) return
        const lines = (rest + chunk).split('\n')
        rest = lines.pop() ?? ''
        for (const line of lines) {
          const [named, number, ...text] = line.split('\0')
          if (named === undefined || number === undefined) continue
          const path = named.startsWith(prefix) ? named.slice(prefix.length) : named
          const content = text.join('\0')
          matches.push({ path, line: Number(number), text: clip(content, content.search(pattern)) })
          if (matches.length >= limit) {
            truncated = true
            child.kill()
            break
          }
        }
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk))
      child.on('error', (error) => {
        clearTimeout(timer)
        if (error.name === 'AbortError') done({ matches })
        else done(null)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (truncated) return done({ matches, truncated: true })
        if (code === 0 || code === 1) return done({ matches })
        if (/not a git repository/i.test(errors)) return done(null)
        if (code === null) return done({ matches, truncated: true }) // killed by the timer
        fail(new UserError(errors.replace(/^fatal: /, '').trim() || `git grep failed (${code})`))
      })
    })
  }

  private async walkGrep(root: string, pattern: RegExp, limit: number, signal?: AbortSignal): Promise<{ matches: GrepMatch[]; truncated?: true }> {
    const matches: GrepMatch[] = []
    for (const path of await this.files(root)) {
      if (signal?.aborted) break
      const read = await this.read(root, path).catch(() => null)
      if (read?.text === undefined) continue
      for (const [index, line] of read.text.split('\n').entries()) {
        const at = line.search(pattern)
        if (at < 0) continue
        matches.push({ path, line: index + 1, text: clip(line, at) })
        if (matches.length >= limit) return { matches, truncated: true }
      }
    }
    return { matches }
  }
}

/** What the person has in sight in a project's files, as the app last told the hub. */
export type FilesSight = {
  /** The file open, relative to the project; null with none open. */
  path: string | null
  /** The line marked, and with a range marked, its last line. */
  line: number | null
  end: number | null
  /** The first and the last line in sight. */
  visible: [number, number] | null
  at: number
}

/** What a chat's Claude showed the person in the project's files: a file, and the lines it marked there. */
export type FilesShow = { chatId: string; path: string; line: number | null; end: number | null; note: string; at: number }

/** The project's files as a surface of the workbench: Claude opens a file at the lines it means, and asks what is open. */
export function filesSurface(files: ProjectFiles): Surface<FilesSight, FilesShow> {
  return {
    name: 'files',
    title: "the project's files",
    readSight: readFilesSight,
    tell: tellFilesSight,
    async show(projectPath, chatId, asked, open) {
      if (typeof asked.path !== 'string' || asked.path.trim() === '') throw new UserError('path names the file to show')
      // A chat in a worktree of its own names its files there, and they are read there: its lines, as it changed
      // them. Its workflow's Files shows that worktree. Without one (it was put away), the project's.
      const own = worktreePath(projectPath, chatId)
      const given = asked.path.trim()
      const path = given.startsWith(own + sep) ? relative(own, given).split(sep).join('/') : given
      const root = (await stat(own).catch(() => null))?.isDirectory() === true ? own : projectPath
      const file = await files.read(root, inProject(projectPath, path))
      let line = lineNumber(asked.line, 'line')
      let end = lineNumber(asked.end, 'end')
      if (file.kind === 'text') {
        const count = lines(file.text ?? '')
        if (line === null && end !== null) [line, end] = [end, null]
        if (line !== null && line > count) throw new UserError(`${file.path} has ${count} lines`)
        end = line === null || end === null || end <= line ? null : Math.min(end, count)
      } else {
        line = end = null
      }
      const show: FilesShow = { chatId, path: file.path, line, end, note: typeof asked.note === 'string' ? asked.note.slice(0, 500) : '', at: Date.now() }
      const marked = line === null ? '' : end === null ? `, line ${line} marked` : `, lines ${line}–${end} marked`
      const closed = open ? '' : "\nThe files are not open now: the person sees this when they open it from your message."
      return { text: `Shown in the files: \`${file.path}\`${marked}.${closed}`, show }
    },
  }
}

/** What the person has in sight in the files, told for Claude. */
export function tellFilesSight(sight: FilesSight): string {
  if (sight.path === null) return "The person has the project's files open, with no file open in them."
  const visible = sight.visible === null ? '' : `, lines ${sight.visible[0]}–${sight.visible[1]} in sight`
  const marked = sight.line === null ? '' : sight.end === null ? ` Line ${sight.line} is marked.` : ` Lines ${sight.line}–${sight.end} are marked.`
  return `The person has \`${sight.path}\` open in the files${visible}.${marked}`
}

/** A sight of the files as the app sends it, checked. */
export function readFilesSight(given: Record<string, unknown>): FilesSight {
  const path = given.path === null || given.path === undefined ? null : given.path
  if (path !== null && typeof path !== 'string') throw new UserError('path must be text, or null')
  const visible = given.visible
  const range =
    Array.isArray(visible) && visible.length === 2 && visible.every((line) => Number.isInteger(line) && (line as number) > 0)
      ? ([visible[0], visible[1]] as [number, number])
      : null
  return { path: path === null ? null : cleanPath(path.slice(0, 1000)) || null, line: lineNumber(given.line, 'line'), end: lineNumber(given.end, 'end'), visible: range, at: Date.now() }
}

/** A path as Claude gives it, absolute or relative to the project, made relative to the project. */
function inProject(projectPath: string, path: string): string {
  // On Windows Claude may name a file as Windows does (`src\app.ts`): the files are named with `/` here.
  if (!isAbsolute(path)) return process.platform === 'win32' ? path.replaceAll('\\', '/') : path
  const inside = relative(projectPath, path)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new UserError(`${path} is not in this project`)
  return inside.split(sep).join('/')
}

function lineNumber(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || (value as number) < 1) throw new UserError(`${what} is a line number, from 1`)
  return value as number
}

function lines(text: string): number {
  const count = text.split('\n').length
  return text.endsWith('\n') ? count - 1 : count
}
