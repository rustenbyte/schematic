import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { ATTACHMENTS, Attachments, attachedFolder, givenName, KEPT, safeName, tellAttached } from './attachments.ts'
import { shotsFolder } from './config.ts'
import { Markups, PICTURES } from './markup.ts'
import { png, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let web: Server | null = null

beforeEach(async () => {
  r = await rig()
})

afterEach(async () => {
  await new Promise<void>((resolve) => (web === null ? resolve() : web.close(() => resolve())))
  web = null
  await r.done()
})

test("a file's own name is made safe for a folder and a line of the message, its extension kept", () => {
  assert.equal(safeName('Screen Shot 2026-12-17 at 10.15.30.png'), 'Screen-Shot-2026-12-17-at-10.15.30.png')
  assert.equal(safeName('../../etc/passwd'), 'passwd')
  assert.equal(safeName('C:\\Users\\jo\\error log (2).txt'), 'error-log-2.txt')
  assert.equal(safeName('schéma.pdf'), 'schéma.pdf')
  assert.equal(safeName('.env'), 'env')
  assert.equal(safeName(''), 'file')
  assert.equal(safeName('...'), 'file')
  assert.equal(safeName('line\nbreak.txt'), 'line-break.txt')
  const long = safeName(`${'a'.repeat(200)}.jpeg`)
  assert.equal(long.length, 80)
  assert.ok(long.endsWith('a.jpeg'))
})

test('the message names each file on a line of its own, after the words', () => {
  assert.equal(tellAttached('  look at this ', ['/d/shots/c1/attached/a.png', '/d/shots/c1/attached/b.log']), 'look at this\n\nAttached: /d/shots/c1/attached/a.png\nAttached: /d/shots/c1/attached/b.log')
  assert.equal(tellAttached('', ['/d/a.png']), 'Attached: /d/a.png')
  assert.equal(tellAttached(' only words ', []), 'only words')
  assert.equal(givenName('20261217-101530-123-shot.png'), 'shot.png')
})

test("files are kept in the chat's folder claude may read, under when they came; a chat keeps its newest and none once it is gone", async () => {
  const attachments = new Attachments(r.dir)
  const folder = attachedFolder(r.dir, 'c1')
  assert.equal(folder.startsWith(shotsFolder(r.dir, 'c1')), true)
  await assert.rejects(attachments.keep('c1', 'empty.txt', Buffer.alloc(0)), /empty/)

  const at = Date.UTC(2026, 11, 17, 10, 15, 30, 123)
  const picture = await attachments.keep('c1', 'Shot 1.png', png(1280, 800), at)
  assert.deepEqual(picture, { name: '20261217-101530-123-Shot-1.png', size: png(1280, 800).length, image: { type: 'image/png', width: 1280, height: 800 } })
  // The same name in the same millisecond: a millisecond later, not over it.
  const again = await attachments.keep('c1', 'Shot 1.png', Buffer.from('other'), at)
  assert.equal(again.name, '20261217-101530-124-Shot-1.png')
  assert.equal(again.image, null)
  assert.deepEqual(await readFile(join(folder, picture.name)), png(1280, 800))

  assert.equal(await attachments.file('c1', picture.name), join(folder, picture.name))
  assert.equal(await attachments.file('c1', '../hub.db'), null)
  assert.equal(await attachments.file('c1', '20261217-101530-123-nothing.png'), null)
  assert.equal(await attachments.file('other', picture.name), null)
  assert.deepEqual(await attachments.files('c1', [picture.name, again.name, picture.name]), [join(folder, picture.name), join(folder, again.name)])
  assert.deepEqual(await attachments.files('c1', undefined), [])
  await assert.rejects(attachments.files('c1', 'a.png'), /list of names/)
  await assert.rejects(attachments.files('c1', ['20261217-101530-123-gone.png']), /gone\.png is not attached/)
  await assert.rejects(attachments.files('c1', Array.from({ length: ATTACHMENTS + 1 }, () => picture.name)), /at most 10 files/)
  assert.equal((await attachments.read('c1', picture.name))?.type, 'image/png')
  assert.equal((await attachments.read('c1', again.name))?.type, null)

  for (let index = 0; index < KEPT + 3; index++) await attachments.keep('c1', `n${index}.txt`, Buffer.from(`${index}`), Date.UTC(2026, 11, 17, 11, 0, index))
  const kept = (await readdir(folder)).sort()
  assert.equal(kept.length, KEPT)
  // The two from before and the oldest three of these went.
  assert.equal(kept[0], '20261217-110003-000-n3.txt')

  // The pictures of the markup beside them keep their own count, and leave the files' folder alone.
  const markups = new Markups(r.dir)
  const markup = { path: '/', title: '', frame: null, marks: [] }
  for (let index = 0; index < PICTURES + 2; index++) await markups.keep('c1', markup, png(10, 10), Date.UTC(2026, 11, 17, 12, 0, index))
  assert.equal((await readdir(folder)).length, KEPT)
  assert.equal((await readdir(shotsFolder(r.dir, 'c1'))).length, PICTURES + 1)

  await attachments.forget('c1')
  await assert.rejects(stat(folder), /ENOENT/)
})

/** Asks the test's hub, with a body of bytes or of JSON, as the app does. */
function call(method: string, path: string, body?: Buffer | object, headers: Record<string, string> = { 'x-ci': '1' }): Promise<{ status: number; headers: Record<string, unknown>; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const type = Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
    const sent = request({ host: '127.0.0.1', port: r.config.port, method, path, headers: { 'content-type': type, ...headers } }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, bytes: Buffer.concat(chunks) }))
    })
    sent.on('error', reject)
    sent.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body))
  })
}

const json = (answer: { bytes: Buffer }) => JSON.parse(answer.bytes.toString('utf8')) as Record<string, unknown>

test('a file attached goes to the hub at once, and the message that names it is typed with where it is, for Claude to read', async () => {
  web = await new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance).listen()
  const path = join(r.dir, 'projects', 'alpha')
  await mkdir(path, { recursive: true })
  const chat = await r.chats.create({ projectPath: path })

  // Only the app attaches.
  assert.equal((await call('POST', `/api/chats/${chat.id}/attached?name=shot.png`, png(640, 400), {})).status, 403)
  const shot = json(await call('POST', `/api/chats/${chat.id}/attached?name=${encodeURIComponent('My shot.png')}`, png(640, 400)))
  assert.match(String(shot.name), /^\d{8}-\d{6}-\d{3}-My-shot\.png$/)
  assert.deepEqual(shot.image, { type: 'image/png', width: 640, height: 400 })
  const log = json(await call('POST', `/api/chats/${chat.id}/attached?name=build.log`, Buffer.from('error: it broke\n')))
  assert.equal(log.image, null)
  assert.equal((await call('POST', `/api/chats/nope/attached?name=a.txt`, Buffer.from('a'))).status, 400)

  // Shown in the chat: a picture as itself, anything else only to download, and neither ever runs.
  const picture = await call('GET', `/api/chats/${chat.id}/attached?name=${shot.name}`)
  assert.equal(picture.status, 200)
  assert.equal(picture.headers['content-type'], 'image/png')
  assert.match(String(picture.headers['content-security-policy']), /sandbox/)
  const download = await call('GET', `/api/chats/${chat.id}/attached?name=${log.name}`)
  assert.equal(download.headers['content-type'], 'application/octet-stream')
  assert.equal(download.headers['content-disposition'], "attachment; filename*=UTF-8''build.log")
  assert.equal((await call('GET', `/api/chats/${chat.id}/attached?name=..%2Fhub.db`)).status, 404)

  // A name the chat keeps no file of, or files with a command, are refused; nothing is queued.
  assert.equal((await call('POST', `/api/chats/${chat.id}/send`, { text: 'look', files: ['20261217-101530-123-gone.png'] })).status, 400)
  assert.equal((await call('POST', `/api/chats/${chat.id}/send`, { text: '/review', files: [shot.name] })).status, 400)
  assert.equal(r.chats.get(chat.id).queue.length, 0)

  // Files alone name the workflow; the message names each where Claude may read it without asking.
  assert.equal((await call('POST', `/api/chats/${chat.id}/send`, { text: '', files: [shot.name, log.name] })).status, 200)
  const folder = attachedFolder(r.dir, chat.id)
  assert.deepEqual(r.chats.get(chat.id).queue, [`Attached: ${join(folder, String(shot.name))}\nAttached: ${join(folder, String(log.name))}`])
  assert.equal(r.chats.get(chat.id).title, 'My-shot.png, build.log')
  assert.equal((await call('POST', `/api/chats/${chat.id}/send`, { text: 'Why does it break?', files: [log.name] })).status, 200)
  assert.equal(r.chats.get(chat.id).queue[1], `Why does it break?\n\nAttached: ${join(folder, String(log.name))}`)

  // Archived: its files go with it.
  assert.equal((await call('POST', `/api/chats/${chat.id}/archive`)).status, 200)
  await assert.rejects(stat(folder), /ENOENT/)
})
