import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Acceptance } from './accept.ts'
import { AppProxy } from './app-proxy.ts'
import { Apps, appSurface, ownInSight } from './apps.ts'
import { Markups } from './markup.ts'
import { Chains } from './chains.ts'
import { Chats } from './chats.ts'
import { loadConfig, useClaudeConfigDir } from './config.ts'
import { filesSurface, ProjectFiles } from './files.ts'
import { GitHub, githubSurface } from './github.ts'
import { serveLink } from './link.ts'
import { keptAlive, Live } from './live.ts'
import { Maps, mapSurface } from './maps.ts'
import { Push } from './push.ts'
import { Sides } from './sides.ts'
import { Skills } from './skills.ts'
import { Speech } from './speech.ts'
import { Store } from './store.ts'
import { Surfaces } from './surfaces.ts'
import { Tmux } from './tmux.ts'
import { Together } from './together.ts'
import { Web } from './web.ts'

const config = loadConfig()
// Before anything starts a claude, or reads its folder.
useClaudeConfigDir(config)
await mkdir(join(config.dataDir, 'run'), { recursive: true, mode: 0o700 })
const store = new Store(join(config.dataDir, 'hub.db'))
// Windows has no tmux: there each chat's terminal is a pseudoconsole. Its code is loaded there only.
const terminal = process.platform === 'win32' ? new (await import('./conpty.ts')).ConPty(config.pythonBin, join(config.dataDir, 'run')) : new Tmux(config.tmuxBin)
const chats = new Chats(store, terminal, config)
// Side chats, branched off a workflow's conversation: there before the chats still running say which session they are in.
const sides = new Sides(store, chats)
await chats.open()
const maps = new Maps(store, config)
// The workbench's surfaces Claude points at and asks about: the map, the project's files, its GitHub, its app.
const surfaces = new Surfaces()
surfaces.register(mapSurface(maps))
surfaces.register(filesSurface(new ProjectFiles()))
const github = new GitHub(config)
surfaces.register(githubSurface(github))
// A first message that only names an issue ("Do #12") is judged by what that says.
chats.readIssue = async (path, number) => {
  const { title, body } = await github.detail(path, number)
  return `${title}\n${body}`
}
// Each chat's app, run in its worktree and shown on a port of its own (never the hub's origin).
// A project has one of its own too, of several workflows' changes together, in a worktree nobody works in.
const together = new Together(chats, store)
const apps = new Apps((id) => chats.get(id), store, new Markups(config.dataDir), together)
// The projects' own take their workflows' changes in while they run, and stop once nobody has them in sight.
const ownSeen = (path: string) => site.watched() && ownInSight(surfaces.seen(path, 'app'))
apps.follow(chats, ownSeen)
together.follow(chats, (path) => apps.runsOwn(path), ownSeen)
surfaces.register(appSurface(apps))
const proxy = new AppProxy(config, apps)
apps.useSlots(await proxy.listen())
// schematic's own accepted work goes live, and so does Reload newest: the web app built, the hub restarted where its code
// changed, for launchd to start again, or on Windows ops\hub.ps1. Its code is loaded there only.
const supervised = process.platform === 'win32' ? (await import('./kept-windows.ts')).keptByScript() : keptAlive()
const live = new Live(store, chats, { repo: resolve(import.meta.dirname, '../..'), supervised, restart: () => shutdown() })
await live.open()
// The gate a chat's finished work passes: the person accepts it (the hub merges it) or sends it back.
const acceptance = new Acceptance(store, chats, github, maps, live)
const push = new Push(store, config.pushSubject)
// Chains of workflows, run unattended: a step's turns tell nobody, the chain tells what needs the person.
const chains = new Chains(store, chats, acceptance, { github, notify: (notice) => void push.notify(notice) })
push.listen(chats, (chatId) => chains.unattended(chatId))
// A step waiting on its background work (a gate, say) is not stopped as idle: that would end the work it waits on.
chats.keepWaiting = (chatId) => chains.unattended(chatId)
const link = await serveLink(chats, surfaces, acceptance, chains)
const speech = new Speech(config)
// What to use when: the skills each workflow's claude has, with a plain line for each that a small model writes.
const skills = new Skills(store, chats)
skills.follow()
const site = new Web(chats, store, config, push, maps, surfaces, github, speech, apps, acceptance, chains, live, sides, skills)
const web = await site.listen()
// GitHub in sight is read again after a turn and every two minutes: only while the app is open somewhere.
github.follow(chats, (path) => site.watched() && surfaces.open(path, 'github'))
chains.open()
acceptance.open()
console.log(`schematic hub on http://127.0.0.1:${config.port} (plugin link ${chats.socketPath})`)

// The chats keep running in tmux when the hub stops; the next hub finds them again.
const shutdown = () => {
  acceptance.close()
  void chains.close()
  void chats.close()
  maps.close()
  speech.close()
  github.close()
  together.close()
  apps.close()
  proxy.close()
  web.close()
  link.close()
  web.closeAllConnections()
  link.closeAllConnections()
  store.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
