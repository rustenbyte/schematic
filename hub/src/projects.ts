import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type Project = {
  /** Stable, from the path. */
  id: string
  name: string
  path: string
  /** The checked-out branch, or null outside git or on a detached head. */
  branch: string | null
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
    [...paths].map(async (path) => ({ id: projectId(path), name: basename(path), path, branch: await branchOf(path) })),
  )
  return projects.sort((a, b) => a.name.localeCompare(b.name))
}
