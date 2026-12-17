import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { UserError } from './chats.ts'
import { commandOf } from './command.ts'
import type { Config } from './config.ts'
import { repoOfUrl } from './projects.ts'

/** How long a clone may take: a large repository over a slow line. */
const CLONE_MS = 15 * 60_000
/** How long each other step may take: git here, GitHub's answer to a new repository. */
const STEP_MS = 2 * 60_000

/** A GitHub repository the person can reach, as the list to clone from shows it. */
export type Repository = {
  /** `owner/name`. */
  name: string
  description: string
  private: boolean
  archived: boolean
  /** When it was last pushed to (ISO), or null for never. */
  pushedAt: string | null
}

/** A folder new projects may go in: one of the roots, as the person reads it (`~/dev/projects`). */
export type Root = { path: string; label: string }

/**
 * What the person asks for: a clone of a repository on GitHub, or a project of their own from scratch, on GitHub too
 * if they like. `root` is the root it goes in, by its place in the hub's `roots`.
 */
export type ProjectRequest =
  | { from: 'github'; repo: string; root: number }
  | { from: 'new'; name: string; description: string; github: boolean; root: number }

/**
 * A project's folder name, as a new one takes it: GitHub's characters for a repository's name (letters, digits, `.`,
 * `-`, `_`), at most 100. Not starting with a dot (the scan passes those by) or a dash (a command would read it as an
 * option). Null when the name is not one.
 */
export function folderName(text: string): string | null {
  const name = text.trim()
  return /^[A-Za-z0-9_][\w.-]{0,99}$/.test(name) && !name.endsWith('.git') ? name : null
}

/** `owner/name` from what the person gave: `owner/name` itself, or a GitHub address of it (https or ssh, `.git` or not). */
export function repoOf(text: string): string | null {
  const given = text.trim()
  const repo = /^[\w.-]+\/[\w.-]+$/.test(given) ? given.replace(/\.git$/, '') : repoOfUrl(given)
  if (repo === null) return null
  const [owner = '', name = ''] = repo.split('/')
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) && folderName(name) !== null ? `${owner}/${name}` : null
}

/** A request to make a project, as the app sends it: checked, or refused with what is wrong. */
export function readProjectRequest(body: Record<string, unknown>): ProjectRequest {
  const root = body.root ?? 0
  if (typeof root !== 'number' || !Number.isInteger(root) || root < 0) throw new UserError('root must be the place of one of the roots')
  if (body.from === 'github') {
    const repo = typeof body.repo === 'string' ? repoOf(body.repo) : null
    if (repo === null) throw new UserError('repo must be a repository on GitHub, as owner/name or its address')
    return { from: 'github', repo, root }
  }
  if (body.from === 'new') {
    const name = typeof body.name === 'string' ? folderName(body.name) : null
    if (name === null) throw new UserError('a name is letters, digits, . - and _ (at most 100), and starts with a letter or digit')
    const description = typeof body.description === 'string' ? body.description.replaceAll(/\s+/g, ' ').trim() : ''
    if (description.length > 350) throw new UserError('a description is 350 characters at most')
    return { from: 'new', name, description, github: body.github === true, root }
  }
  throw new UserError('from must be github or new')
}

/** What a failed git or gh says, in a line: its first `fatal:` or `error:`, else its last line. */
export function problemOf(said: string): string {
  const lines = said
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const first = lines.find((line) => /^(fatal|error|GraphQL|HTTP \d+):/i.test(line)) ?? lines.at(-1) ?? ''
  return first.replace(/^(fatal|error):\s*/i, '')
}

/** Why git or gh failed, for the person: what it said in a line, or what to do where git does not know them yet. */
export function failureOf(program: string, said: string): string {
  if (/Author identity unknown|tell me who you are/i.test(said)) {
    return 'git does not know who you are yet: set your name and email for it (git config --global user.name and user.email)'
  }
  return `${program}: ${problemOf(said)}`
}

/** A root as the person reads it: their home folder as `~`. */
function labelOf(path: string): string {
  const home = homedir()
  return path === home ? '~' : path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

/** Puts the folder made in its place. On Windows a folder just written may be held a moment (a scanner, git's last process). */
async function moveInto(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error
      await sleep(200)
    }
  }
}

/**
 * New projects, in one of the roots: a repository on GitHub cloned, or a repository made from scratch (a README and
 * its first commit), on GitHub too if asked. Each is made in a hidden folder beside its place and moved there once
 * whole, so the projects never list one half made, and a failure leaves nothing behind.
 */
export class NewProjects {
  private readonly config: Config
  /** The folders being made now: one at a time each. */
  private readonly making = new Set<string>()

  constructor(config: Config) {
    this.config = config
  }

  /** The folders a new project may go in, the first the default. */
  roots(): Root[] {
    return this.config.roots.map((path) => ({ path, label: labelOf(path) }))
  }

  /** Why GitHub cannot be used here, or null when it can (as far as the hub knows before asking it). */
  githubOff(): string | null {
    return this.config.ghBin ? null : 'gh is not set up for the hub: set ghBin in its config.'
  }

  /** The repositories the person can reach on GitHub, pushed to last first: their own, those they work on, their organizations'. */
  async repositories(): Promise<Repository[]> {
    const off = this.githubOff()
    if (off !== null) throw new UserError(off)
    const said = await this.gh(['api', 'user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member'], STEP_MS)
    const found: unknown = JSON.parse(said)
    if (!Array.isArray(found)) throw new Error('gh: GitHub answered no list of repositories')
    return found.flatMap((repo: Record<string, unknown>) =>
      typeof repo.full_name === 'string'
        ? [
            {
              name: repo.full_name,
              description: typeof repo.description === 'string' ? repo.description : '',
              private: repo.private === true,
              archived: repo.archived === true,
              pushedAt: typeof repo.pushed_at === 'string' ? repo.pushed_at : null,
            },
          ]
        : [],
    )
  }

  /** Makes the project asked for: its folder, once it is whole. */
  async make(request: ProjectRequest): Promise<string> {
    const root = this.config.roots[request.root]
    if (root === undefined) {
      throw new UserError(this.config.roots.length === 0 ? "the hub has no folder for projects: add one to roots in its config.json" : 'no such folder for projects')
    }
    if (request.from === 'github' && this.githubOff() !== null) throw new UserError(this.githubOff() as string)
    if (request.from === 'new' && request.github && this.githubOff() !== null) throw new UserError(this.githubOff() as string)
    const name = request.from === 'github' ? (request.repo.split('/')[1] as string) : request.name
    const folder = join(root, name)
    const there = `${labelOf(root)}${sep}${name}`
    if (this.making.has(folder)) throw new UserError(`${there} is being made already`)
    this.making.add(folder)
    const made = join(root, `.${name}.${randomBytes(4).toString('hex')}.new`)
    try {
      if (await exists(folder)) throw new UserError(`there is a folder ${there} already: a project goes in a folder of its own`)
      await mkdir(root, { recursive: true })
      if (request.from === 'github') await this.gh(['repo', 'clone', request.repo, made], CLONE_MS)
      else await this.start(made, request)
      if (await exists(folder)) throw new UserError(`there is a folder ${there} already: a project goes in a folder of its own`)
      await moveInto(made, folder)
      return folder
    } catch (error) {
      await rm(made, { recursive: true, force: true, maxRetries: 5 })
      throw error instanceof UserError ? error : new UserError((error as Error).message)
    } finally {
      this.making.delete(folder)
    }
  }

  /**
   * A repository from scratch: on the person's own first branch (`init.defaultBranch`, else main), a README with the
   * name and description, committed. On GitHub too if asked: a private repository of theirs, pushed to.
   */
  private async start(folder: string, request: Extract<ProjectRequest, { from: 'new' }>): Promise<void> {
    await mkdir(folder)
    const branch = (await this.git(folder, ['config', '--get', 'init.defaultBranch']).catch(() => '')).trim() || 'main'
    await this.git(folder, ['init', '-q', '-b', branch])
    await writeFile(join(folder, 'README.md'), `# ${request.name}\n${request.description ? `\n${request.description}\n` : ''}`)
    await this.git(folder, ['add', 'README.md'])
    await this.git(folder, ['commit', '-q', '-m', `Start ${request.name}`])
    if (!request.github) return
    const args = ['repo', 'create', request.name, '--private', '--source', folder, '--remote', 'origin', '--push']
    if (request.description) args.push('--description', request.description)
    await this.gh(args, STEP_MS)
    // What a clone knows: the remote's default branch, which workflows start from.
    await this.git(folder, ['remote', 'set-head', 'origin', branch]).catch(() => undefined)
  }

  private git(cwd: string, args: readonly string[]): Promise<string> {
    return this.run('git', ['-C', cwd, ...args], STEP_MS, 'git')
  }

  private gh(args: readonly string[], timeout: number): Promise<string> {
    return this.run(...commandOf(this.config.ghBin, args), timeout, 'gh')
  }

  /** Runs a program with no terminal to ask in: what it printed, or a UserError with what went wrong. */
  private run(bin: string, args: readonly string[], timeout: number, said: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
      execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env }, (error, stdout, stderr) => {
        if (error === null) return resolve(stdout)
        if (error.killed) return reject(new UserError(`${said} took longer than ${Math.round(timeout / 60_000)} minutes, and was stopped`))
        reject(new UserError(stderr.trim() ? failureOf(said, stderr) : `${said}: ${error.message}`))
      })
    })
  }
}
