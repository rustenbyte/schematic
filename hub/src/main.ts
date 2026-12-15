import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Chats } from './chats.ts'
import { loadConfig } from './config.ts'
import { serveLink } from './link.ts'
import { Maps } from './maps.ts'
import { Push } from './push.ts'
import { Store } from './store.ts'
import { Tmux } from './tmux.ts'
import { Web } from './web.ts'

const config = loadConfig()
await mkdir(join(config.dataDir, 'run'), { recursive: true, mode: 0o700 })
const store = new Store(join(config.dataDir, 'hub.db'))
const chats = new Chats(store, new Tmux(config.tmuxBin), config)
await chats.open()
const maps = new Maps(store, config)
const link = await serveLink(chats, maps)
const push = new Push(store, config.pushSubject)
push.listen(chats)
const web = await new Web(chats, store, config, push, maps).listen()
console.log(`claude-interface hub on http://127.0.0.1:${config.port} (plugin link ${chats.socketPath})`)

// The chats keep running in tmux when the hub stops; the next hub finds them again.
const shutdown = () => {
  chats.close()
  maps.close()
  web.close()
  link.close()
  web.closeAllConnections()
  link.closeAllConnections()
  store.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
