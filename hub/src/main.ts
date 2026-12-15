import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Acceptance } from './accept.ts'
import { Chats } from './chats.ts'
import { loadConfig } from './config.ts'
import { filesSurface, ProjectFiles } from './files.ts'
import { GitHub, githubSurface } from './github.ts'
import { serveLink } from './link.ts'
import { Maps, mapSurface } from './maps.ts'
import { Push } from './push.ts'
import { Store } from './store.ts'
import { Surfaces } from './surfaces.ts'
import { Tmux } from './tmux.ts'
import { Web } from './web.ts'

const config = loadConfig()
await mkdir(join(config.dataDir, 'run'), { recursive: true, mode: 0o700 })
const store = new Store(join(config.dataDir, 'hub.db'))
const chats = new Chats(store, new Tmux(config.tmuxBin), config)
await chats.open()
const maps = new Maps(store, config)
// The workbench's surfaces Claude points at and asks about: the map, and the project's files.
const surfaces = new Surfaces()
surfaces.register(mapSurface(maps))
surfaces.register(filesSurface(new ProjectFiles()))
const github = new GitHub(config)
surfaces.register(githubSurface(github))
// The gate a chat's finished work passes: the person accepts it (the hub merges it) or sends it back.
const acceptance = new Acceptance(store, chats, github, maps)
acceptance.open()
const link = await serveLink(chats, surfaces, acceptance)
const push = new Push(store, config.pushSubject)
push.listen(chats)
const site = new Web(chats, store, config, push, maps, surfaces, github, acceptance)
const web = await site.listen()
// GitHub in sight is read again after a turn and every two minutes: only while the app is open somewhere.
github.follow(chats, (path) => site.watched() && surfaces.open(path, 'github'))
console.log(`schematic hub on http://127.0.0.1:${config.port} (plugin link ${chats.socketPath})`)

// The chats keep running in tmux when the hub stops; the next hub finds them again.
const shutdown = () => {
  chats.close()
  maps.close()
  github.close()
  web.close()
  link.close()
  web.closeAllConnections()
  link.closeAllConnections()
  store.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
