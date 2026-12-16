/**
 * A hub for working on schematic itself, as the App surface runs it (`.claude/launch.json`): on the port it is
 * given (`--port`, else `PORT`), with data of its own in `.dev/hub/` of this checkout, apart from the hub you use.
 *
 * Its chats are real ones, in the same tmux, and it never touches the other hub's: a hub only looks after the chats
 * in its own store. It shows no apps of its own (its `appPorts` are empty): those ports are the other hub's.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '../..')
const at = process.argv.indexOf('--port')
const port = at === -1 ? process.env.PORT : process.argv[at + 1]
const dataDir = process.env.CI_DATA_DIR ?? join(repo, '.dev', 'hub')
mkdirSync(dataDir, { recursive: true })
const configFile = join(dataDir, 'config.json')
// On Windows the plugin's link is a port: this hub's is another than the one of the hub you use (4399).
const first = process.platform === 'win32' ? { appPorts: [], linkPort: 4389 } : { appPorts: [] }
if (!existsSync(configFile)) writeFileSync(configFile, `${JSON.stringify(first, null, 2)}\n`)
process.env.CI_DATA_DIR = dataDir
if (port !== undefined) process.env.CI_PORT = port
await import('./main.ts')
