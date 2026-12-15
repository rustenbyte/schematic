import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type Project = {
  /** Stable, from the path. */
  id: string
  name: string
  path: string
  /** The checked-out branch, or null outside git or on a detached head. */
  branch: string | null
  /** Its GitHub repository (`owner/name`), from its git remotes; null when none is on GitHub. */
  github: string | null
}

export function projectId(path: string): string {
  return createHash('sha256').update(path).digest('base64url').slice(0, 12)
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  )
}

async function branchOf(path: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-C', path, 'symbolic-ref', '--short', '-q', 'HEAD'])
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** The git repositories one level under each root, and the pinned folders, by name. */
export async function scanProjects(roots: readonly string[], pinned: readonly string[]): Promise<Project[]> {
  const paths = new Set<string>()
  for (const root of roots) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && (await isDirectory(join(root, entry.name, '.git')))) {
        paths.add(join(root, entry.name))
      }
    }
  }
  for (const path of pinned) {
    if (await isDirectory(path)) paths.add(path)
  }
  const projects = await Promise.all(
    [...paths].map(async (path) => ({ id: projectId(path), name: basename(path), path, branch: await branchOf(path), github: await githubRepo(path) })),
  )
  return projects.sort((a, b) => a.name.localeCompare(b.name))
}

/** A GitHub remote's `owner/name`, from the URLs git keeps: `git@github.com:o/n.git`, `https://github.com/o/n`. */
export function repoOfUrl(url: string): string | null {
  const match = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match === null ? null : `${match[1]}/${match[2]}`
}

/** The remotes in a git config file, by name. */
export function remotesOf(config: string): Map<string, string> {
  const remotes = new Map<string, string>()
  let section: string | null = null
  for (const raw of config.split('\n')) {
    const line = raw.trim()
    const header = /^\[remote\s+"([^"]+)"\]$/.exec(line)
    if (header !== null) {
      section = header[1] as string
      continue
    }
    if (line.startsWith('[')) section = null
    const url = /^url\s*=\s*(.+)$/.exec(line)
    if (section !== null && url !== null && !remotes.has(section)) remotes.set(section, url[1] as string)
  }
  return remotes
}

/**
 * The GitHub repository of a project, from its git config: `origin` if it is on GitHub, else the first remote that
 * is. A worktree's `.git` is a file naming its folder in the main repository, whose config it shares.
 */
export async function githubRepo(projectPath: string): Promise<string | null> {
  try {
    const dotGit = join(projectPath, '.git')
    let gitDir = dotGit
    if (!(await stat(dotGit)).isDirectory()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))
      if (pointer === null) return null
      const worktree = resolve(projectPath, (pointer[1] as string).trim())
      const common = await readFile(join(worktree, 'commondir'), 'utf8').catch(() => '.')
      gitDir = isAbsolute(common.trim()) ? common.trim() : resolve(worktree, common.trim())
    }
    const remotes = remotesOf(await readFile(join(gitDir, 'config'), 'utf8'))
    const origin = remotes.get('origin')
    const first = origin === undefined ? null : repoOfUrl(origin)
    if (first !== null) return first
    for (const url of remotes.values()) {
      const found = repoOfUrl(url)
      if (found !== null) return found
    }
    return null
  } catch {
    return null
  }
}
