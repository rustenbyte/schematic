import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { UserError } from './chats.ts'

const run = promisify(execFile)

/** How long the list of branches waits for the remotes to be fetched before it gives what is known. */
const FETCH_MS = 20_000

/**
 * A branch of a project, to look at or to switch its folder to: one of the folder's own (`refs/heads/…`), or a
 * remote's as last fetched (`refs/remotes/origin/…`).
 */
export type Branch = {
  /** As people name it: `release/2.0.0` for one of the folder's own, `origin/release/2.0.0` for a remote's. */
  name: string
  /** git's full name of it. */
  ref: string
  /** The remote it is of; null for one of the folder's own. */
  remote: string | null
  /** The commit it is at. */
  sha: string
  /** When that commit was made, in ms. */
  date: number
  subject: string
  /** One of the folder's own that follows a remote's: how many commits it has that one lacks, and lacks of it. */
  ahead?: number
  behind?: number
}

export type BranchList = {
  /** The branch the folder has checked out; null on a detached head or outside git. */
  current: string | null
  /** The commit the folder has checked out. */
  head: string | null
  /** The folder's own first, then the remotes', each the latest first. */
  branches: Branch[]
  /** Why the remotes could not be fetched, when that was asked and failed: the list is as last fetched. */
  fetchError?: string
}

async function git(cwd: string, args: readonly string[], timeout = 30_000): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    // Nothing may ask for a password: the hub has no terminal to ask in.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

/** What git said when it failed, in a line: its last one, without `fatal:`. */
function said(error: unknown): string {
  const stderr = (error as { stderr?: string }).stderr ?? ''
  const killed = (error as { killed?: boolean }).killed === true
  if (killed) return 'it took too long'
  const line = stderr.trim().split('\n').at(-1) ?? ''
  return line.replace(/^(fatal|error): /, '') || (error as Error).message
}

/** `ahead 2, behind 3`, `behind 1`, `gone` or nothing, as git tracks a branch against its upstream. */
export function trackOf(track: string): { ahead?: number; behind?: number } {
  const ahead = /ahead (\d+)/.exec(track)
  const behind = /behind (\d+)/.exec(track)
  return { ...(ahead ? { ahead: Number(ahead[1]) } : {}), ...(behind ? { behind: Number(behind[1]) } : {}) }
}

const FORMAT = ['%(refname)', '%(objectname)', '%(committerdate:unix)', '%(upstream:track,nobracket)', '%(subject)'].join('%00')

/** The branches `git for-each-ref` printed with `FORMAT`: a remote's HEAD, which only names another, left out. */
export function parseBranches(printed: string): Branch[] {
  const branches: Branch[] = []
  for (const line of printed.split('\n')) {
    const [ref, sha, date, track, ...subject] = line.split('\0')
    if (ref === undefined || sha === undefined || date === undefined || !sha) continue
    const own = /^refs\/heads\/(.+)$/.exec(ref)
    const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref)
    if (own === null && (remote === null || remote[2] === 'HEAD')) continue
    branches.push({
      name: own !== null ? (own[1] as string) : `${remote?.[1]}/${remote?.[2]}`,
      ref,
      remote: own !== null ? null : (remote?.[1] as string),
      sha,
      date: Number(date) * 1000,
      subject: subject.join('\0'),
      ...(own !== null ? trackOf(track ?? '') : {}),
    })
  }
  return branches
}

/** Every branch the folder has and its remotes had when last fetched, `fetch` fetching them first. */
export async function listBranches(path: string, options: { fetch?: boolean } = {}): Promise<BranchList> {
  let fetchError: string | undefined
  if (options.fetch === true) {
    await git(path, ['fetch', '--all', '--prune', '--quiet'], FETCH_MS).catch((error: unknown) => {
      fetchError = said(error)
    })
  }
  const printed = await git(path, ['for-each-ref', '--sort=-committerdate', `--format=${FORMAT}`, 'refs/heads', 'refs/remotes']).catch((error: unknown) => {
    throw new UserError(`the branches could not be read: ${said(error)}`)
  })
  const branches = parseBranches(printed)
  const ownFirst = [...branches.filter((branch) => branch.remote === null), ...branches.filter((branch) => branch.remote !== null)]
  const [current, head] = await Promise.all([
    git(path, ['symbolic-ref', '--short', '-q', 'HEAD']).then((out) => out.trim() || null, () => null),
    git(path, ['rev-parse', '-q', '--verify', 'HEAD']).then((out) => out.trim() || null, () => null),
  ])
  return { current, head, branches: ownFirst, ...(fetchError !== undefined ? { fetchError } : {}) }
}

/** The branch of the folder's own a branch is switched to: itself, or the one of the same name a remote's becomes. */
export function localName(branch: Pick<Branch, 'name' | 'remote'>): string {
  return branch.remote === null ? branch.name : branch.name.slice(branch.remote.length + 1)
}

/**
 * Checks out a branch in the project's folder: one of its own, or a remote's, as the branch of its own of that name
 * (made to follow it where there is none yet). It refuses while the folder has changes not committed, which git would
 * carry along or refuse halfway; the files git does not track stay as they are, unless the branch has them too.
 */
export async function switchBranch(path: string, ref: string): Promise<{ branch: string; created: boolean }> {
  const { branches } = await listBranches(path)
  const chosen = branches.find((branch) => branch.ref === ref)
  if (chosen === undefined) throw new UserError(`the folder has no branch ${ref.replace(/^refs\/(heads|remotes)\//, '')}`)
  const name = localName(chosen)
  // A name git takes for an option is never passed on.
  if (name.startsWith('-')) throw new UserError(`${name} cannot be checked out from here`)
  const changes = await git(path, ['status', '--porcelain', '--untracked-files=no']).catch((error: unknown) => {
    throw new UserError(`the folder's changes could not be read: ${said(error)}`)
  })
  if (changes.trim() !== '') {
    const count = changes.trim().split('\n').length
    throw new UserError(`the folder has changes not committed (${count === 1 ? 'one file' : `${count} files`}): commit them or put them away first`)
  }
  const own = branches.some((branch) => branch.remote === null && branch.name === name)
  const args = own ? ['switch', '--quiet', '--no-guess', name] : ['switch', '--quiet', '--track', chosen.name]
  await git(path, args).catch((error: unknown) => {
    throw new UserError(`git did not switch the folder to ${name}: ${said(error)}`)
  })
  return { branch: name, created: !own }
}
