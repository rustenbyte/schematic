import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { shotsFolder } from './config.ts'
import { type AppSelection, type Mark, Markups, PICTURES, readClaudeMarks, readMarks, readMarkup, tellMark, tellMarkup } from './markup.ts'
import { readRule } from './chats.ts'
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

const element = (given: Partial<AppSelection> = {}): AppSelection => ({
  tag: 'button',
  id: null,
  classes: ['pay', 'btn', 'primary'],
  text: 'Pay now',
  selector: 'app-cart > button.pay',
  box: { x: 40, y: 600, width: 200, height: 44 },
  viewport: { width: 1280, height: 800 },
  styles: { display: 'block', width: '200px' },
  parent: { display: 'flex', 'flex-direction': 'column', gap: '24px' },
  html: '<button class="pay btn primary">Pay now</button>',
  components: [{ name: 'CartSummary', file: 'src/app/cart/summary.ts', line: 12, host: 'app-cart' }],
  ...given,
})

const mark = (given: Partial<Mark> = {}): Mark => ({
  id: 'm1',
  n: 1,
  kind: 'element',
  note: '',
  targets: [element()],
  changes: { text: null, style: {}, move: null },
  anchor: 'app-cart > button.pay',
  points: [200, 0],
  box: null,
  shape: null,
  path: '/cart',
  ...given,
})

const marks: Mark[] = [
  mark({ note: 'make it full width\nand calmer' }),
  mark({
    id: 'm2',
    n: 2,
    targets: [element({ tag: 'h2', classes: ['title'], text: 'Your cart', components: [{ name: 'CartPage', file: 'src/app/cart/page.ts', line: 5, host: 'app-cart' }] })],
    changes: { text: { before: 'Your cart', after: 'Winkelwagen' }, style: { 'border-radius': { before: '4px', after: '12px' }, 'border-style': { before: '', after: 'solid' } }, move: null },
  }),
  mark({ id: 'm3', n: 3, changes: { text: null, style: {}, move: { dx: 0, dy: -180, landing: 'before <ul.items>' } } }),
  mark({ id: 'm4', n: 4, kind: 'area', note: 'more air between these', targets: [element({ tag: 'li', classes: ['row'], text: 'a' }), element({ tag: 'li', classes: ['row'], text: 'b' }), element({ tag: 'li', classes: ['row'], text: 'c' })], box: { x: 24, y: 300, width: 400, height: 120 } }),
  mark({ id: 'm5', n: 5, kind: 'draw', shape: 'circle', note: '', targets: [element({ tag: 'span', classes: ['badge'], text: '3', components: [] })], box: { x: 900, y: 20, width: 40, height: 40 } }),
  mark({ id: 'm6', n: 6, kind: 'arrow', note: 'up here', targets: [element({ tag: 'span', classes: ['badge'], text: '', components: [] }), element({ tag: 'header', classes: ['bar'], text: '', components: [] })] }),
]

test("the person's marks become one message of theirs, a line for each, in exact values", () => {
  const message = tellMarkup({ path: '/cart', frame: { width: 1280, height: 800 }, marks, picture: { file: '/data/shots/c1/a.webp', width: 1280, height: 800, screenshot: false } })
  assert.equal(
    message,
    [
      'Marked up on the app, /cart (1280×800):',
      '1. <button.pay.btn> "Pay now" in CartSummary (src/app/cart/summary.ts:12): make it full width / and calmer',
      '2. <h2.title> "Your cart" in CartPage (src/app/cart/page.ts:5): text "Your cart" → "Winkelwagen"; border-radius 4px → 12px; border-style (none) → solid',
      '3. <button.pay.btn> "Pay now" in CartSummary (src/app/cart/summary.ts:12): moved by 0,-180 px, now before <ul.items> (its parent: flex, column, gap 24px)',
      '4. Area 400×120 at 24,300 over <li.row> ×3 in CartSummary (src/app/cart/summary.ts:12): more air between these',
      '5. Circled <span.badge> "3" (in the picture)',
      '6. Arrow from <span.badge> to <header.bar>: up here',
      'Picture: /data/shots/c1/a.webp (a pixel for each CSS pixel: the boxes above are where they are in it)',
      '(Moves and drawings are by hand: what they mean counts, not their pixels. app_view with mark: n tells one in full.)',
    ].join('\n'),
  )
  // Without a picture a drawing is told in words alone, and Claude is told there is none; a picture scaled down says so.
  const words = tellMarkup({ path: '/', frame: null, marks, picture: null })
  assert.doesNotMatch(words, /in the picture|Picture:/)
  assert.match(words, /\n6\. Arrow .*\nNo picture came with them: what was drawn is in words alone\.\n\(Moves/)
  assert.doesNotMatch(tellMarkup({ path: '/', frame: null, marks: marks.slice(0, 4), picture: null }), /No picture/)
  assert.match(tellMarkup({ path: '/', frame: { width: 2000, height: 1000 }, marks, picture: { file: 'p.webp', width: 1568, height: 784, screenshot: false } }), /the frame scaled to 1568×784/)

  // A screenshot the person took, where their browser takes no picture: named as theirs, its boxes not the frame's.
  const theirs = tellMarkup({ path: '/', frame: { width: 1199, height: 775 }, marks, picture: { file: '/data/shots/c1/b.png', width: 2398, height: 1550, screenshot: true } })
  assert.match(theirs, /\n5\. Circled <span\.badge> "3"\n/)
  assert.match(theirs, /\nScreenshot: \/data\/shots\/c1\/b\.png \(2398×1550, taken by the person: the boxes above are the frame's, not its own\)\n/)
  assert.doesNotMatch(theirs, /Picture:|No picture/)
})

test('one mark in full tells its elements as a selection is told: selector, components, box, layout, HTML', () => {
  const sent = { path: '/cart', title: 'Cart', frame: null, marks, at: Date.UTC(2026, 11, 16, 14, 15, 2), picture: null }
  const told = tellMark(sent, marks[3] as Mark)
  assert.match(tellMark({ ...sent, picture: { file: 's.png', width: 10, height: 10, screenshot: true } }, marks[4] as Mark), /\nThe screenshot that came with it: s\.png$/)
  assert.match(told, /^Mark 4 of the marks the person sent at \d\d:\d\d:\d\d, on \/cart:\n4\. Area 400×120/)
  assert.match(told, /Element 1 of 3:\n {2}<li\.row> "a", found by `app-cart > button\.pay`\.\n {2}In: CartSummary \(src\/app\/cart\/summary\.ts:12\)\./)
  assert.match(told, /Its box when sent: 400×120 at 24,300 in the frame\./)
  assert.match(tellMark(sent, marks[0] as Mark), /Its element:\n.*\n.*\n {2}Box: 200×44 at 40,600 in a 1280×800 viewport\.\n {2}Its layout: display: block; width: 200px\.\n {2}Its parent's: display: flex; flex-direction: column; gap: 24px\.\n {2}HTML: <button/)
})

test('marks from the page are checked and capped; so are the marks Claude puts on it', () => {
  assert.throws(() => readMarks([]), /mark/)
  assert.throws(() => readMarks(Array.from({ length: 21 }, (_, index) => mark({ id: `m${index}`, n: index + 1 }))), /20/)
  assert.throws(() => readMarks([{ ...mark(), kind: 'circle' }]), /an element, an area, a drawing or an arrow/)
  assert.throws(() => readMarks([{ ...mark(), n: 0 }]), /number/)
  const [read] = readMarks([{ ...mark(), note: 'x'.repeat(5000), targets: [{ ...element(), html: 'h'.repeat(5000) }], extra: 1 }])
  assert.equal(read?.note.length, 2000)
  assert.equal(read?.targets[0]?.html.length, 1200)
  assert.ok(!('extra' in (read as object)))
  assert.deepEqual(readMarkup({ path: '', frame: { width: 0 }, marks: [mark()] }).frame, null)

  assert.deepEqual(readClaudeMarks(undefined), [])
  assert.deepEqual(readClaudeMarks([{ selector: ' button.pay ', note: 'This one' }, { mark: 3, note: 'Rounder now' }]), [
    { selector: 'button.pay', mark: null, note: 'This one' },
    { selector: null, mark: 3, note: 'Rounder now' },
  ])
  assert.throws(() => readClaudeMarks([{ note: 'where?' }]), /selector, or the number/)
  assert.throws(() => readClaudeMarks(Array.from({ length: 9 }, () => ({ selector: 'a', note: '' }))), /at most 8/)
})

test('a folder claude may read is a rule in the form Claude Code matches, on each platform', () => {
  assert.equal(readRule('/Users/dev/.schematic/shots/c1', 'darwin'), 'Read(//Users/dev/.schematic/shots/c1/**)')
  assert.equal(readRule('C:\\Users\\Jo Ann\\.schematic\\shots\\c1', 'win32'), 'Read(//c/Users/Jo Ann/.schematic/shots/c1/**)')
})

test('pictures are known by their bytes, a chat keeps its newest twelve, and none once it is gone', async () => {
  const markups = new Markups(r.dir)
  const folder = shotsFolder(r.dir, 'c1')
  const markup = { path: '/cart', title: 'Cart', frame: { width: 1280, height: 800 }, marks }
  await assert.rejects(markups.keep('c1', markup, Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')), /PNG, JPEG or WebP/)
  await assert.rejects(markups.keep('c1', markup, Buffer.from('not an image')), /PNG, JPEG or WebP/)
  let last = null
  for (let index = 0; index < PICTURES + 3; index++) last = await markups.keep('c1', markup, png(1280, 800), Date.UTC(2026, 11, 16, 14, 0, index))
  const kept = (await readdir(folder)).sort()
  assert.equal(kept.length, PICTURES)
  assert.equal(kept[0], '20261216-140003-000.png')
  assert.deepEqual(last?.picture, { file: join(folder, '20261216-140014-000.png'), width: 1280, height: 800, screenshot: false })
  assert.deepEqual(await readFile(last?.picture?.file ?? ''), png(1280, 800))
  const theirs = await markups.keep('c1', markup, png(2560, 1600), Date.UTC(2026, 11, 16, 14, 0, 30), true)
  assert.deepEqual(theirs.picture, { file: join(folder, '20261216-140030-000.png'), width: 2560, height: 1600, screenshot: true })

  // A mark by its number: from the last message that has it.
  await markups.keep('c1', { ...markup, marks: [mark({ n: 7, note: 'newest' })] }, null, Date.UTC(2026, 11, 16, 15))
  assert.equal(markups.find('c1', 7)?.mark.note, 'newest')
  assert.equal(markups.find('c1', 4)?.mark.kind, 'area')
  assert.equal(markups.find('c1', 99), null)
  assert.equal(markups.find('other', 1), null)
  assert.equal(markups.last('c1')?.picture, null)

  await markups.forget('c1')
  assert.equal(markups.last('c1'), null)
  await assert.rejects(stat(folder), /ENOENT/)
})

function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: r.config.port, method, path, headers: { 'content-type': 'application/json', 'x-ci': '1' } }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
    })
    sent.on('error', reject)
    sent.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test("Send types the marks into the chat as the person's message; Claude reads the picture and asks for a mark in full", async () => {
  web = await new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance).listen()
  const path = join(r.dir, 'projects', 'alpha')
  await mkdir(path, { recursive: true })
  const chat = await r.chats.create({ projectPath: path })
  // Its claude may read the pictures without asking, by a rule (a folder added would ask to be trusted at each start).
  const script = await readFile(r.terminal.started[0]?.script ?? '', 'utf8')
  assert.ok(script.includes(`,${readRule(shotsFolder(r.dir, chat.id))}'`))
  assert.doesNotMatch(script, /--add-dir/)

  const picture = png(1280, 800).toString('base64')
  const refused = await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', marks: [{ kind: 'scribble' }] })
  assert.equal(refused.status, 400)
  const sent = await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', title: 'Cart', frame: { width: 1280, height: 800 }, marks, picture })
  assert.equal(sent.status, 200)
  const queued = r.chats.get(chat.id).queue
  assert.equal(queued.length, 1)
  assert.match(queued[0] ?? '', /^Marked up on the app, \/cart \(1280×800\):\n1\. <button\.pay\.btn> "Pay now"/)
  const file = /Picture: (\S+)/.exec(queued[0] ?? '')?.[1] ?? ''
  assert.equal((await stat(file)).isFile(), true)
  assert.equal(file.startsWith(shotsFolder(r.dir, chat.id)), true)

  // A side chat docked beside the app gets them in the main chat's place; the picture stays with the workflow. No other chat does.
  r.store.updateChat(chat.id, { launched: true })
  const side = r.chats.addSide(chat.id, { title: 'Aside', sessionId: 'aside', launched: true, forkSession: null, forkPoint: null })
  const aside = await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', title: 'Cart', frame: null, marks, picture, to: side.id })
  assert.equal(aside.status, 200)
  assert.deepEqual([r.chats.get(chat.id).queue.length, r.chats.get(side.id).queue.length], [1, 1])
  assert.ok(r.chats.get(side.id).queue[0]?.includes(shotsFolder(r.dir, chat.id)))
  const other = await r.chats.create({ projectPath: path })
  assert.equal((await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', title: 'Cart', frame: null, marks, to: other.id })).status, 400)

  // Where the browser takes no picture, a screenshot of the person's own goes instead (not both).
  const both = await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', title: 'Cart', frame: null, marks, picture, screenshot: picture })
  assert.equal(both.status, 400)
  assert.equal((await call('POST', `/api/chats/${chat.id}/markup`, { path: '/cart', title: 'Cart', frame: null, marks, screenshot: png(2400, 1600).toString('base64') })).status, 200)
  assert.match(r.chats.get(chat.id).queue[1] ?? '', /\nScreenshot: \S+\.png \(2400×1600, taken by the person/)

  // app_view with a mark tells it in full, whether or not the app is open; the sight says what was sent last.
  assert.match(r.surfaces.sight(path, 'app', chat.id, { mark: '2' }).text, /^Mark 2 of the marks the person sent at .*\n2\. <h2\.title>/)
  assert.match(r.surfaces.sight(path, 'app', chat.id, { mark: '12' }).text, /sent no mark 12/)
  assert.throws(() => r.surfaces.sight(path, 'app', chat.id, { mark: 'two' }), /mark is the number/)
  r.surfaces.setSight(path, 'app', { chatId: chat.id, server: 'web', path: '/cart', title: '', selection: null, frame: null, marks: [mark({ id: 'm9', n: 9, note: 'not yet' })] })
  const sight = r.surfaces.sight(path, 'app', chat.id).text
  assert.match(sight, /Marked up on the page, not sent yet .*:\n {2}9\. <button\.pay\.btn> "Pay now" in CartSummary \(src\/app\/cart\/summary\.ts:12\): not yet/)
  assert.match(sight, /They last sent marks 1, 2, 3, 4, 5, 6 at \d\d:\d\d:\d\d, on \/cart: app_view with mark: n tells one in full\./)

  // Archived: its pictures go with it.
  assert.equal((await call('POST', `/api/chats/${chat.id}/archive`)).status, 200)
  await assert.rejects(stat(file), /ENOENT/)
})

test("Claude's marks go with its show of the app, and its answer says what it marked", async () => {
  const path = join(r.dir, 'projects', 'alpha')
  await mkdir(join(path, '.claude'), { recursive: true })
  await writeFile(join(path, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', program: 'server.js' }] }))
  const chat = await r.chats.create({ projectPath: path })
  const answer = await r.surfaces.show(path, chat.id, 'app', { marks: [{ selector: 'button.pay', note: 'Full width now' }, { mark: 3, note: 'Moved' }] })
  assert.match(answer.text, /2 marks of yours on the page \(`button\.pay`, on their mark 3\)/)
  await assert.rejects(r.surfaces.show(path, chat.id, 'app', { marks: [{ note: 'where?' }] }), /selector, or the number/)
})
