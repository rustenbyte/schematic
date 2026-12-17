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
 * What a chat's branch starts from: the branch on the remote its work builds on (`base`, as `release/2.0.0`), or the
 * remote's default branch for a new chat that has not chosen one yet; fetched first when the remote answers in time, so
 * that it starts from what was merged last, unless `fetch` is false (as fetched before). Without a remote, the commit
 * checked out in the project's folder. `name` is the branch as the remote has it, null for that commit.
 */
async function baseFor(project: string, base: string | null = null, fetch = true): Promise<{ ref: string; name: string | null }> {
  const remote = await remoteOf(project)
  if (remote === null) return { ref: 'HEAD', name: null }
  let head = base === null ? '' : `${remote}/${base}`
  if (head === '') head = await git(project, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '')
  for (const name of ['main', 'master']) {
    if (head === '' && (await succeeds(git(project, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${name}`])))) {
      head = `${remote}/${name}`
    }
  }
  if (head === '') return { ref: 'HEAD', name: null }
  const name = head.slice(remote.length + 1)
  if (fetch) await git(project, ['fetch', '-q', remote, name], FETCH_MS).catch(() => undefined)
  return { ref: head, name }
}

const baseOf = async (project: string, base: string | null = null): Promise<string> => (await baseFor(project, base)).ref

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

/**
 * A chat's new worktree: its folder, its branch, what that started from (`origin/main`, or `HEAD` without a remote) and
 * the commit it started on.
 */
export type Worktree = { path: string; branch: string; base: string; baseName: string | null; at: string }

/**
 * Makes a chat's worktree, on a new branch `chat/<chat id>` from the remote's default branch: a place to start in, until
 * the chat says which branch its work builds on (`moveWorktree`). The person does not wait for the remote: it starts
 * from that branch as fetched before, and `catchUp` brings it to what was merged last. A chain's step starts from its
 * branch (`on`) at once, fetched first: what the step before it merged.
 */
export async function makeWorktree(project: string, chatId: string, on: string | null = null): Promise<Worktree> {
  const path = worktreePath(project, chatId)
  const branch = `chat/${chatId}`
  const base = await baseFor(project, on, on !== null)
  await exclude(project)
  // Not tracking the base: the branch is pushed as itself, for a pull request.
  await git(project, [...CHECKOUT, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, base.ref])
  await furnish(project, path)
  return { path, branch, base: base.ref, baseName: base.name, at: await git(path, ['rev-parse', 'HEAD']) }
}

/**
 * Brings a new worktree up to the remote's branch it started from, fetched now, while nothing was done in it: on the
 * commit it was made on, with no changes, and `untouched()` (nothing sent to its chat yet). Forward only. Says whether
 * it moved.
 */
export async function catchUp(project: string, made: Worktree, untouched: () => boolean = () => true): Promise<boolean> {
  if (made.baseName === null) return false
  const remote = made.base.slice(0, -(made.baseName.length + 1))
  await git(project, ['fetch', '-q', remote, made.baseName], FETCH_MS).catch(() => undefined)
  if (!untouched() || (await git(made.path, ['rev-parse', 'HEAD'])) !== made.at) return false
  if ((await git(made.path, ['rev-parse', '--verify', '-q', `${made.base}^{commit}`])) === made.at) return false
  if ((await git(made.path, ['status', '--porcelain', '--untracked-files=no'])) !== '' || !untouched()) return false
  return succeeds(git(made.path, ['merge', '-q', '--ff-only', made.base]))
}

/**
 * Makes a chat's worktree again if it is gone (the chat was archived): from its branch where that is left, or anew
 * from the branch it builds on (`base`; null: the remote's default branch). Says which, or null when it was there.
 */
export async function restoreWorktree(project: string, path: string, branch: string, base: string | null = null): Promise<'branch' | 'new' | null> {
  if (await exists(join(path, '.git'))) return null
  await git(project, ['worktree', 'prune'])
  const kept = await hasBranch(project, branch)
  if (kept) await git(project, [...CHECKOUT, 'worktree', 'add', '-q', path, branch])
  else await git(project, [...CHECKOUT, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, await baseOf(project, base)])
  await furnish(project, path)
  return kept ? 'branch' : 'new'
}

/**
 * How a chat's worktree came onto the branch its work builds on: already there (`there`), started again from it
 * (`reset`: it had no commit of its own; its changes not committed came along), or with its own commits put on it
 * (`rebased`). `at` is the commit it is on now.
 */
export type Moved = { base: string; ref: string; how: 'there' | 'reset' | 'rebased'; commits: number; at: string; subject: string }

/**
 * Moves a chat's worktree onto the branch its work builds on (`base`, a branch on the remote, as `release/2.0.0`), in
 * place: the same folder and branch, started again from that branch as fetched just then. What it holds of its own on
 * the branch it built on so far (`from`; null: the remote's default branch) comes along: its changes not committed,
 * where git can carry them over, and its commits, put on the new base while nobody has pushed them. A worktree already
 * on that branch with nothing but its own on top is left as it is. Says what it did, or why it cannot.
 */
export async function moveWorktree(project: string, path: string, from: string | null, base: string): Promise<{ moved: Moved } | { refused: string }> {
  const remote = await remoteOf(project)
  if (remote === null) return { refused: 'the project has no remote: its workflows build on what its own folder has checked out' }
  const name = base.trim().startsWith(`${remote}/`) ? base.trim().slice(remote.length + 1) : base.trim()
  if (name === '' || name.startsWith('-') || !(await succeeds(git(project, ['check-ref-format', '--branch', name])))) {
    return { refused: `${JSON.stringify(base)} is not a branch name: name one of ${remote}'s branches, as \`git branch -r\` lists them (without \`${remote}/\`)` }
  }
  const ref = `${remote}/${name}`
  await git(project, ['fetch', '-q', remote, name], FETCH_MS).catch(() => undefined)
  if (!(await succeeds(git(project, ['rev-parse', '--verify', '-q', `refs/remotes/${ref}^{commit}`])))) {
    return { refused: `${remote} has no branch ${name}: name one of its branches, as \`git branch -r\` lists them` }
  }
  const branch = await currentBranch(path)
  if (branch === null) return { refused: 'the worktree is not on a branch: check out its branch first' }
  const done = async (how: Moved['how'], commits: number): Promise<{ moved: Moved }> => {
    const [at = '', subject = ''] = (await git(path, ['log', '-1', '--format=%H%x1f%s'])).split('\x1f')
    return { moved: { base: name, ref, how, commits, at, subject } }
  }
  // On it already, with only its own on top: commits no other branch of the remote has (moved there by hand).
  if (await succeeds(git(path, ['merge-base', '--is-ancestor', ref, 'HEAD']))) {
    const ahead = Number(await git(path, ['rev-list', '--count', `${ref}..HEAD`]))
    const own = Number(await git(path, ['rev-list', '--count', `${ref}..HEAD`, '--not', `--exclude=${remote}/${branch}`, '--remotes']))
    if (own === ahead) return done('there', own)
  }
  const old = from === null ? await baseOf(project) : `${remote}/${from}`
  if (!(await succeeds(git(path, ['rev-parse', '--verify', '-q', `refs/remotes/${old}^{commit}`])))) {
    return { refused: `the branch it built on so far, ${old}, is gone: move its commits onto ${ref} yourself (\`git rebase --onto ${ref} <where they start>\`), then call this again` }
  }
  const own = Number(await git(path, ['rev-list', '--count', `${old}..HEAD`]))
  if (own === 0) {
    // Its changes not committed come along, unless the new base changes those files too.
    const failed = await git(path, ['reset', '-q', '--keep', ref]).then(
      () => null,
      (error: Error) => error.message,
    )
    if (failed !== null) {
      return { refused: `its changes not committed cannot come along onto ${ref} (${gitSaid(failed)}): commit them or put them aside, then call this again` }
    }
    return done('reset', 0)
  }
  const plural = own === 1 ? 'commit' : 'commits'
  if (await succeeds(git(path, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`]))) {
    return {
      refused:
        `${branch} is pushed already, with ${own} ${plural} of its own on ${old}: moving them rewrites what is pushed. Ask the person first; then ` +
        `move them yourself (\`git rebase --onto ${ref} ${old}\`), push with \`--force-with-lease\`, point its pull request at ${name} ` +
        `(\`gh pr edit --base ${name}\`), and call this again`,
    }
  }
  const dirty = (await git(path, ['status', '--porcelain', '--untracked-files=no'])) !== ''
  if (dirty) return { refused: `it has ${own} ${plural} of its own and changes not committed: commit those or put them aside, then call this again` }
  const failed = await git(path, ['rebase', '-q', '--onto', ref, old]).then(
    () => null,
    (error: Error) => error.message,
  )
  if (failed !== null) {
    const conflicts = (await git(path, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean)
    await git(path, ['rebase', '--abort']).catch(() => undefined)
    if (conflicts.length === 0) return { refused: `its ${own} ${plural} could not be put on ${ref} (${gitSaid(failed)}): it stays on ${old}` }
    const named = conflicts.slice(0, 5).join(', ') + (conflicts.length > 5 ? ', …' : '')
    return {
      refused:
        `its ${own} ${plural} conflict with ${ref} (${named}): it stays on ${old}. Ask the person whether to move them by hand ` +
        `(\`git rebase --onto ${ref} ${old}\`), then call this again`,
    }
  }
  return done('rebased', own)
}

/** What a failed git command said: its error, without the command line and hints around it. */
function gitSaid(message: string): string {
  const lines = message.split('\n').map((line) => line.trim())
  return lines.find((line) => /^(error|fatal):/.test(line)) ?? lines.filter((line) => line !== '' && !line.startsWith('hint:')).pop() ?? 'git failed'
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
 * goes too when everything on it is in the branch it builds on already (`base`; null: the remote's default branch);
 * otherwise the branch stays, and the chat can be opened on it again. Says what it did.
 */
export async function removeWorktree(project: string, path: string, branch: string, base: string | null = null): Promise<'removed' | 'changed' | null> {
  if (!(await exists(join(path, '.git')))) return null
  const changes = (await git(path, ['status', '--porcelain', '--untracked-files=all']))
    .split('\n')
    .filter((line) => line !== '' && line !== `?? ${SHARED}`)
  if (changes.length > 0) return 'changed'
  // --force for the settings link alone: nothing else is left that git does not keep.
  await git(project, ['worktree', 'remove', '--force', path])
  if (await succeeds(git(project, ['merge-base', '--is-ancestor', branch, await baseOf(project, base)]))) {
    await git(project, ['branch', '-D', branch]).catch(() => undefined)
  }
  return 'removed'
}
