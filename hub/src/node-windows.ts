/**
 * The Node that runs the hub, first on the PATH of what it starts on Windows. There the hub runs on the Node that
 * install.ps1 found (node.txt, read by ops\hub.ps1), which an older one may come before on the PATH (an installer's, in
 * Program Files). An app's npm, the web app's build for accepted work and the workflows' shells then ran on that one,
 * and Angular's CLI refuses Node before 24.15. The hub sets it itself, as it starts: any restart takes it.
 */
import { win32 } from 'node:path'

/** The folder of `node` first on the PATH in `env`, unless it is first already. */
export function nodeFirst(env: NodeJS.ProcessEnv = process.env, node: string = process.execPath): void {
  // A copy of the environment keeps the name's case as Windows has it (Path), where process.env takes any.
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'Path'
  const folder = win32.dirname(node)
  const path = env[key] ?? ''
  const first = path.split(';')[0] ?? ''
  if (first.replace(/\\+$/, '').toLowerCase() === folder.toLowerCase()) return
  env[key] = path === '' ? folder : `${folder};${path}`
}
