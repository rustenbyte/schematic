import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

/**
 * Each chat's own git worktree of its project, on a branch of its own: chats then work side by side without changing
 * each other's files or branch, and each one's work goes in through a pull request. They lie where `claude --worktree`
 * puts its own, in the project's `.claude/worktrees/`: Claude's memory of the project covers them, and the map's scans
 * pass over them. Claude Code asks whether to trust each new one all the same, and the hub answers that itself
 * (`trustWorktree` in chats.ts).
 */

const run = promisify(execFile)

/** How long a new chat waits for the remote's default branch to be fetched before it starts from what is known. */
const FETCH_MS = 10_000
/** At most this many files of `.worktreeinclude` are copied into a new worktree. */
const INCLUDE_LIMIT = 2000
/**
 * On Windows a project is often on a network share, where a checkout that writes its files one by one takes seconds:
 * there git writes them with several workers at once (two seconds for a few hundred files, where one worker took five).
 */
const CHECKOUT = process.platform === 'win32' ? ['-c', 'checkout.workers=8'] : []
/** Read in a chat's worktree from the project's own folder, so that every chat keeps what "always allow" adds. */
const SHARED = '.claude/settings.local.json'

async function git(cwd: string, args: readonly string[], timeout = 30_000): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    // Nothing may ask for a password: the hub has no terminal to ask in.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout.trim()
}

const succeeds = (promise: Promise<unknown>): Promise<boolean> =>
  promise.then(
    () => true,
    () => false,
  )

const exists = (path: string): Promise<boolean> => succeeds(lstat(path))

/** Where a chat's worktree goes. */
export function worktreePath(project: string, chatId: string): string {
  return join(project, '.claude', 'worktrees', chatId)
}

/** A branch name from a chat's title: `chat/` and its words, lowercase, joined by dashes. Null when no word is left. */
export function branchFor(title: string): string | null {
  const words = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (words === '') return null
  // Cut at a word: the last one goes unless it ends right at the limit.
  const cut = words.length <= 40 || words[40] === '-' ? words.slice(0, 40) : words.slice(0, 40).replace(/-[^-]*$/, '') || words.slice(0, 40)
  return `chat/${cut}`
}

/** Whether a worktree of `project` can be made: it is the top of a git repository with a commit. */
export async function canBranch(project: string): Promise<boolean> {
  try {
    const top = await git(project, ['rev-parse', '--show-toplevel'])
    if ((await realpath(top)) !== (await realpath(project))) return false
    return await succeeds(git(project, ['rev-parse', '--verify', '-q', 'HEAD']))
  } catch {
    return false
  }
}

const hasBranch = (cwd: string, name: string): Promise<boolean> => succeeds(git(cwd, ['show-ref', '--verify', '-q', `refs/heads/${name}`]))

/** The remote a project's branches go to: `origin`, else the first; null without one. */
export async function remoteOf(cwd: string): Promise<string | null> {
  const remotes = (await git(cwd, ['remote']).catch(() => '')).split('\n').filter(Boolean)
  return remotes.includes('origin') ? 'origin' : (remotes[0] ?? null)
}

/**
 * What a new chat's branch starts from: the remote's default branch, fetched first when the remote answers in time,
 * so that it starts from what was merged last. Without a remote, the commit checked out in the project's folder.
 */
async function baseOf(project: string): Promise<string> {
  const remote = await remoteOf(project)
  if (remote === null) return 'HEAD'
  let head = await git(project, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '')
  for (const name of ['main', 'master']) {
    if (head === '' && (await succeeds(git(project, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${name}`])))) {
      head = `${remote}/${name}`
    }
  }
  if (head === '') return 'HEAD'
  await git(project, ['fetch', '-q', remote, head.slice(remote.length + 1)], FETCH_MS).catch(() => undefined)
  return head
}

/** Keeps the worktrees out of the project's own `git status` (in the repository's info/exclude, not its .gitignore). */
async function exclude(project: string): Promise<void> {
  if (await succeeds(git(project, ['check-ignore', '-q', '.claude/worktrees/x']))) return
  const common = await git(project, ['rev-parse', '--git-common-dir'])
  const file = join(isAbsolute(common) ? common : join(project, common), 'info', 'exclude')
  const kept = await readFile(file, 'utf8').catch(() => '')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${kept}${kept === '' || kept.endsWith('\n') ? '' : '\n'}/.claude/worktrees/\n`)
}

/**
 * What a new worktree needs of the project's folder that git does not carry: the local Claude settings (shared, by
 * a link), and the files `.worktreeinclude` names that git ignores, such as `.env` (copied, as `claude --worktree` does).
 */
async function furnish(project: string, path: string): Promise<void> {
  if ((await exists(join(project, SHARED))) && !(await exists(join(path, SHARED)))) {
    await mkdir(dirname(join(path, SHARED)), { recursive: true })
    await symlink(join(project, SHARED), join(path, SHARED)).catch(async (error: NodeJS.ErrnoException) => {
      // Windows lets only some accounts make a link: the worktree then has the settings as they are now, copied.
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error
      await copyFile(join(project, SHARED), join(path, SHARED))
    })
  }
  if (!(await exists(join(project, '.worktreeinclude')))) return
  const listed = await git(project, ['ls-files', '-z', '--others', '--ignored', '--exclude-from=.worktreeinclude']).catch(() => '')
  for (const file of listed.split('\0').filter(Boolean).slice(0, INCLUDE_LIMIT)) {
    if (await exists(join(path, file))) continue
    await mkdir(dirname(join(path, file)), { recursive: true })
    // A clone where the disk can (APFS): no time and no room taken until one of them changes.
    await copyFile(join(project, file), join(path, file), constants.COPYFILE_FICLONE).catch(() => undefined)
  }
}

export type Worktree = { path: string; branch: string; base: string }

/** Makes a chat's worktree, on a new branch `chat/<chat id>` from the remote's default branch. */
export async function makeWorktree(project: string, chatId: string): Promise<Worktree> {
  const path = worktreePath(project, chatId)
  const branch = `chat/${chatId}`
  const base = await baseOf(project)
  await exclude(project)
  // Not tracking the base: the branch is pushed as itself, for a pull request.
  await git(project, [...CHECKOUT, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, base])
  await furnish(project, path)
  return { path, branch, base }
}

/**
 * Makes a chat's worktree again if it is gone (the chat was archived): from its branch where that is left, or anew
 * from the remote's default branch. Says which, or null when it was there.
 */
export async function restoreWorktree(project: string, path: string, branch: string): Promise<'branch' | 'new' | null> {
  if (await exists(join(path, '.git'))) return null
  await git(project, ['worktree', 'prune'])
  const kept = await hasBranch(project, branch)
  if (kept) await git(project, [...CHECKOUT, 'worktree', 'add', '-q', path, branch])
  else await git(project, [...CHECKOUT, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, await baseOf(project)])
  await furnish(project, path)
  return kept ? 'branch' : 'new'
}

/** The branch checked out in a worktree now, or null (gone, or a detached head). */
export async function currentBranch(path: string): Promise<string | null> {
  return (await git(path, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')) || null
}

/**
 * Renames a chat's branch after its title, while it is still the hub's own: unrenamed, never pushed. A name taken
 * already gets the chat's id. Says the new name, or null when it stays.
 */
export async function nameBranch(path: string, chatId: string, title: string): Promise<string | null> {
  const wanted = branchFor(title)
  const branch = `chat/${chatId}`
  if (wanted === null || (await currentBranch(path)) !== branch) return null
  if (await succeeds(git(path, ['rev-parse', '-q', '--verify', `${branch}@{upstream}`]))) return null
  const name = (await hasBranch(path, wanted)) ? `${wanted}-${chatId}` : wanted
  if (await hasBranch(path, name)) return null
  await git(path, ['branch', '-m', name])
  return name
}

/**
 * Takes away an archived chat's worktree if nothing would be lost: no change in it that is not committed. Its branch
 * goes too when everything on it is in the remote's default branch already; otherwise the branch stays, and the chat
 * can be opened on it again. Says what it did.
 */
export async function removeWorktree(project: string, path: string, branch: string): Promise<'removed' | 'changed' | null> {
  if (!(await exists(join(path, '.git')))) return null
  const changes = (await git(path, ['status', '--porcelain', '--untracked-files=all']))
    .split('\n')
    .filter((line) => line !== '' && line !== `?? ${SHARED}`)
  if (changes.length > 0) return 'changed'
  // --force for the settings link alone: nothing else is left that git does not keep.
  await git(project, ['worktree', 'remove', '--force', path])
  const base = await baseOf(project)
  if (await succeeds(git(project, ['merge-base', '--is-ancestor', branch, base]))) {
    await git(project, ['branch', '-D', branch]).catch(() => undefined)
  }
  return 'removed'
}
