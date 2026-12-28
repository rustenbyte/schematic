import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { UserError } from './chats.ts'
import { shotsFolder } from './config.ts'
import { imageOf } from './images.ts'

/**
 * What the overlay in an app's page tells of its elements, and the person's markup of the page (the App surface's
 * Mark up): the marks they send, read and checked, told to Claude in the message they make, and kept by the hub for
 * `app_view` to tell one in full, with the picture a drawing comes with (a chat's newest twelve, gone with the chat).
 */

/** An Angular component an element belongs to, as the page tells it: its class, its source file and line, its host. */
export type AppComponent = { name: string; file: string | null; line: number | null; host: string }

/** An element the person selected in the app, as the overlay describes it. */
export type AppSelection = {
  tag: string
  id: string | null
  classes: string[]
  text: string
  selector: string
  box: { x: number; y: number; width: number; height: number }
  viewport: { width: number; height: number }
  /** Its layout as computed, and its parent's. */
  styles: Record<string, string>
  parent: Record<string, string>
  html: string
  /** The components it is in, the innermost first (Angular dev builds only). */
  components: AppComponent[]
}

/** What the person changed on a mark's elements, each from what it was to what they made it. */
export type MarkChanges = {
  text: { before: string; after: string } | null
  style: Record<string, { before: string; after: string }>
  move: { dx: number; dy: number; landing: string | null } | null
}

/** A mark of the person's on the app's page (web/src/overlay/overlay.ts has it whole, with what each part means). */
export type Mark = {
  id: string
  n: number
  kind: 'element' | 'area' | 'draw' | 'arrow'
  note: string
  targets: AppSelection[]
  changes: MarkChanges
  anchor: string
  points: number[]
  box: { x: number; y: number; width: number; height: number } | null
  shape: 'circle' | 'underline' | 'line' | 'scribble' | null
  path: string
}

/** What Claude marked on the page (app_show): an element by its selector, or one of the person's marks by its number. */
export type ClaudeMark = { selector: string | null; mark: number | null; note: string }

/** The marks the person sends, on the page they were made on, and the size of the frame the app was shown in. */
export type Markup = { path: string; title: string; frame: { width: number; height: number } | null; marks: Mark[] }

/**
 * Marks sent, as the hub keeps them: when, and the picture that came with them (its file and size): of the app's frame
 * as the browser took it, or a screenshot the person took themselves where their browser takes none (`screenshot`).
 */
export type Sent = Markup & { at: number; picture: { file: string; width: number; height: number; screenshot: boolean } | null }

/** The most marks one message has. */
export const MARKS = 20
/** The most of Claude's marks one show has. */
export const CLAUDE_MARKS = 8
/** The pictures of a chat that are kept: the newest. */
export const PICTURES = 12
/** The sends of a chat `app_view` can tell a mark of: the last. */
const SENDS = 5

const STYLES = 40

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function size(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
}

function styles(value: unknown, limit = STYLES): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => /^[a-z-]{1,40}$/.test(entry[0]) && typeof entry[1] === 'string')
      .slice(0, limit)
      .map(([key, found]) => [key, found.slice(0, 200)]),
  )
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** The element selected, as the app sends it: from the person's page, so checked and cut to size. */
export function readSelection(value: unknown): AppSelection | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const given = value as Record<string, unknown>
  const box = object(given.box)
  const viewport = object(given.viewport)
  const components = Array.isArray(given.components) ? given.components : []
  return {
    tag: text(given.tag, 40),
    id: typeof given.id === 'string' && given.id !== '' ? given.id.slice(0, 200) : null,
    classes: (Array.isArray(given.classes) ? given.classes : []).filter((name): name is string => typeof name === 'string').slice(0, 20).map((name) => name.slice(0, 100)),
    text: text(given.text, 200),
    selector: text(given.selector, 1000),
    box: { x: size(box.x), y: size(box.y), width: size(box.width), height: size(box.height) },
    viewport: { width: size(viewport.width), height: size(viewport.height) },
    styles: styles(given.styles),
    parent: styles(given.parent),
    html: text(given.html, 1200),
    components: components.slice(0, 20).map((item: unknown) => {
      const component = object(item)
      return {
        name: text(component.name, 200),
        file: typeof component.file === 'string' && component.file !== '' ? component.file.slice(0, 500) : null,
        line: Number.isInteger(component.line) && (component.line as number) > 0 ? (component.line as number) : null,
        host: text(component.host, 100),
      }
    }),
  }
}

/** An element, as Claude reads it: `<button#save.btn.primary> "Save"`. */
export function elementName(selection: Pick<AppSelection, 'tag' | 'id' | 'classes' | 'text'>): string {
  const name = `<${selection.tag}${selection.id === null ? '' : `#${selection.id}`}${selection.classes.map((found) => `.${found}`).join('')}>`
  const words = selection.text.replace(/\s+/g, ' ').trim()
  return words === '' ? name : `${name} "${words.length > 60 ? `${words.slice(0, 59)}…` : words}"`
}

function styleLine(found: Record<string, string>): string {
  return Object.entries(found)
    .map(([key, value]) => `${key}: ${value}`)
    .join('; ')
}

/** A component's file and line, as Claude reads them: `src/app/bar.ts:12`. */
function fileOf(component: AppComponent): string | null {
  return component.file === null ? null : component.line === null ? component.file : `${component.file}:${component.line}`
}

/** An element in full, for Claude: what it is, how it is found, the components it is in, its box, layout and HTML. */
export function tellSelection(selection: AppSelection): string[] {
  const lines = [`${elementName(selection)}, found by \`${selection.selector}\`.`]
  if (selection.components.length > 0) {
    const chain = selection.components.map((component) => `${component.name}${fileOf(component) === null ? '' : ` (${fileOf(component)})`}`)
    lines.push(`In: ${chain.join(' › ')}.`)
  }
  lines.push(`Box: ${selection.box.width}×${selection.box.height} at ${selection.box.x},${selection.box.y} in a ${selection.viewport.width}×${selection.viewport.height} viewport.`)
  if (Object.keys(selection.styles).length > 0) lines.push(`Its layout: ${styleLine(selection.styles)}.`)
  if (Object.keys(selection.parent).length > 0) lines.push(`Its parent's: ${styleLine(selection.parent)}.`)
  if (selection.html !== '') lines.push(`HTML: ${selection.html}`)
  return lines
}

function change(value: unknown): { before: string; after: string } | null {
  const given = object(value)
  return typeof given.after === 'string' ? { before: text(given.before, 500), after: given.after.slice(0, 500) } : null
}

/** A mark as the page sent it, checked and cut to size; a UserError says what is wrong with it. */
export function readMark(value: unknown): Mark {
  const given = object(value)
  const kind = given.kind
  if (kind !== 'element' && kind !== 'area' && kind !== 'draw' && kind !== 'arrow') throw new UserError('a mark is an element, an area, a drawing or an arrow')
  const n = given.n
  if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 999) throw new UserError('a mark has a number from 1')
  const changes = object(given.changes)
  const move = object(changes.move)
  const box = object(given.box)
  const shape = given.shape
  const targets = (Array.isArray(given.targets) ? given.targets : []).slice(0, 12).map(readSelection).filter((found): found is AppSelection => found !== null && found.tag !== '')
  const restyled: Record<string, { before: string; after: string }> = {}
  for (const [name, found] of Object.entries(object(changes.style)).slice(0, 24)) {
    const made = change(found)
    if (/^[a-z-]{1,40}$/.test(name) && made !== null) restyled[name] = made
  }
  return {
    id: text(given.id, 40),
    n: n as number,
    kind,
    note: text(given.note, 2000),
    targets,
    changes: {
      text: change(changes.text),
      style: restyled,
      move: changes.move === null || changes.move === undefined ? null : { dx: size(move.dx), dy: size(move.dy), landing: typeof move.landing === 'string' ? move.landing.slice(0, 300) : null },
    },
    anchor: text(given.anchor, 1000),
    points: (Array.isArray(given.points) ? given.points : []).slice(0, 200).map(size),
    box: given.box === null || given.box === undefined ? null : { x: size(box.x), y: size(box.y), width: size(box.width), height: size(box.height) },
    shape: shape === 'circle' || shape === 'underline' || shape === 'line' || shape === 'scribble' ? shape : null,
    path: text(given.path, 1000),
  }
}

/** The marks of a message, checked: one at least, at most `MARKS`. */
export function readMarks(value: unknown): Mark[] {
  if (!Array.isArray(value) || value.length === 0) throw new UserError('marks are a list of one mark or more')
  if (value.length > MARKS) throw new UserError(`at most ${MARKS} marks go in one message`)
  return value.map(readMark)
}

/** What the person sends: the marks, the page and the frame's size. */
export function readMarkup(given: Record<string, unknown>): Markup {
  const frame = object(given.frame)
  const width = size(frame.width)
  const height = size(frame.height)
  return {
    path: text(given.path, 1000) || '/',
    title: text(given.title, 300),
    frame: width > 0 && height > 0 ? { width, height } : null,
    marks: readMarks(given.marks),
  }
}

/** Claude's marks for the page (app_show), checked: each an element's selector or the number of a mark of the person's. */
export function readClaudeMarks(value: unknown): ClaudeMark[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > CLAUDE_MARKS) throw new UserError(`marks are a list of at most ${CLAUDE_MARKS}, each with a selector or a mark, and a note`)
  return value.map((item: unknown, index) => {
    const given = object(item)
    const selector = typeof given.selector === 'string' && given.selector.trim() !== '' ? given.selector.trim().slice(0, 1000) : null
    const mark = Number.isInteger(given.mark) && (given.mark as number) > 0 ? (given.mark as number) : null
    if (selector === null && mark === null) throw new UserError(`mark ${index + 1} needs a selector, or the number of one of the person's marks`)
    return { selector, mark, note: text(given.note, 300).trim() }
  })
}

/** An element briefly, in a mark's line: its tag, id and first two classes, and a few of its words. */
function briefName(target: AppSelection, words = true): string {
  return elementName({ tag: target.tag, id: target.id, classes: target.classes.slice(0, 2), text: words ? target.text.slice(0, 40) : '' })
}

/** Elements as a mark's line names them, with the component they are in: `<li.row> ×3 in CartList (src/cart.ts:9)`. */
function targetWords(targets: readonly AppSelection[]): string {
  if (targets.length === 0) return 'the page'
  const plain = targets.map((target) => briefName(target, false))
  const same = plain.every((name) => name === plain[0])
  const named =
    targets.length === 1
      ? briefName(targets[0] as AppSelection)
      : same
        ? `${plain[0]} ×${targets.length}`
        : `${targets
            .slice(0, 3)
            .map((target) => briefName(target))
            .join(', ')}${targets.length > 3 ? ` and ${targets.length - 3} more` : ''}`
  const component = targets.find((target) => target.components.length > 0)?.components[0]
  if (component === undefined) return named
  const file = fileOf(component)
  return `${named} in ${component.name}${file === null ? '' : ` (${file})`}`
}

/** What a mark changed, in words: `text "Your cart" → "Basket"`, `border-radius 4px → 12px`, `moved by 0,-180 px`. */
function changeWords(mark: Mark): string[] {
  const out: string[] = []
  const { text: words, style, move } = mark.changes
  if (words !== null) out.push(`text "${words.before}" → "${words.after}"`)
  for (const [name, found] of Object.entries(style)) out.push(`${name} ${found.before === '' ? '(none)' : found.before} → ${found.after}`)
  if (move !== null) {
    const parent = mark.targets[0]?.parent ?? {}
    const flow = [parent.display, parent['flex-direction'], parent.gap === undefined ? undefined : `gap ${parent.gap}`].filter((part) => part !== undefined && part !== '')
    const moved = move.dx === 0 && move.dy === 0 ? 'moved' : `moved by ${move.dx},${move.dy} px`
    out.push(`${moved}${move.landing === null ? '' : `, now ${move.landing}`}${move.landing !== null && flow.length > 0 ? ` (its parent: ${flow.join(', ')})` : ''}`)
  }
  return out
}

const DRAWN: Record<NonNullable<Mark['shape']>, string> = { circle: 'Circled', underline: 'Underlined', line: 'A line drawn over', scribble: 'Scribbled over' }

/** A mark as its line in the message: `3. <div.card> in ProductCard (src/card.ts:9): rounder; border-radius 4px → 12px`. */
export function markLine(mark: Mark, picture = false): string {
  const box = mark.box
  const subject =
    mark.kind === 'area'
      ? `Area${box === null ? '' : ` ${box.width}×${box.height} at ${box.x},${box.y}`} over ${targetWords(mark.targets)}`
      : mark.kind === 'draw'
        ? `${DRAWN[mark.shape ?? 'scribble']} ${targetWords(mark.targets)}${picture ? ' (in the picture)' : ''}`
        : mark.kind === 'arrow'
          ? `Arrow from ${targetWords(mark.targets.slice(0, 1))} to ${targetWords(mark.targets.slice(1, 2))}`
          : targetWords(mark.targets)
  const note = mark.note.replace(/\s*\n\s*/g, ' / ').trim()
  const changes = changeWords(mark)
  const said = [note, ...changes].filter((part) => part !== '')
  return `${mark.n}. ${subject}${said.length === 0 ? '' : `: ${said.join('; ')}`}`
}

/**
 * The message the person's marks make, typed into the workflow's chat as theirs. Marked on the project's own app,
 * `beside` names the other workflows whose changes ran in it too: what is marked may be theirs.
 */
export function tellMarkup(sent: Pick<Sent, 'path' | 'frame' | 'marks' | 'picture'>, beside: readonly string[] | null = null): string {
  const frame = sent.frame === null ? '' : ` (${sent.frame.width}×${sent.frame.height})`
  const picture = sent.picture
  const lines = [`Marked up on the app, ${sent.path}${frame}:`, ...sent.marks.map((mark) => markLine(mark, picture !== null && !picture.screenshot))]
  if (picture?.screenshot === true) {
    lines.push(`Screenshot: ${picture.file} (${picture.width}×${picture.height}, taken by the person: the boxes above are the frame's, not its own)`)
  } else if (picture !== null) {
    const same = sent.frame !== null && picture.width === sent.frame.width && picture.height === sent.frame.height
    lines.push(`Picture: ${picture.file} (${same ? 'a pixel for each CSS pixel: the boxes above are where they are in it' : `the frame scaled to ${picture.width}×${picture.height}`})`)
  } else if (sent.marks.some((mark) => mark.kind === 'draw' || mark.kind === 'arrow')) {
    // Their browser takes no picture (or they did not share the tab): Claude knows it has the words only.
    lines.push('No picture came with them: what was drawn is in words alone.')
  }
  if (beside !== null && beside.length > 0) {
    lines.push(`(Marked on the project's own app, which also ran the changes of ${beside.join(', ')}: what your worktree does not have is theirs.)`)
  }
  lines.push('(Moves and drawings are by hand: what they mean counts, not their pixels. app_view with mark: n tells one in full.)')
  return lines.join('\n')
}

function clock(at: number): string {
  return new Date(at).toTimeString().slice(0, 8)
}

/** One mark sent, in full: its line, then each of its elements as app_view tells a selection. */
export function tellMark(sent: Sent, mark: Mark): string {
  const lines = [`Mark ${mark.n} of the marks the person sent at ${clock(sent.at)}, on ${sent.path}:`, markLine(mark, sent.picture !== null)]
  mark.targets.forEach((target, index) => {
    lines.push(mark.targets.length === 1 ? 'Its element:' : `Element ${index + 1} of ${mark.targets.length}:`, ...tellSelection(target).map((line) => `  ${line}`))
  })
  if (mark.kind === 'area' || mark.kind === 'draw') {
    if (mark.box !== null) lines.push(`Its box when sent: ${mark.box.width}×${mark.box.height} at ${mark.box.x},${mark.box.y} in the frame.`)
  }
  if (sent.picture !== null) lines.push(`The ${sent.picture.screenshot ? 'screenshot' : 'picture'} that came with it: ${sent.picture.file}`)
  return lines.join('\n')
}

/** A file's name for a picture taken at `at`, in the order they were taken. */
function pictureName(at: number, type: string): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..*$/, '')
  return `${stamp}-${String(at % 1000).padStart(3, '0')}.${type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)}`
}

/**
 * The marks each chat's person sent lately, for app_view to tell one in full (in memory: a restart of the hub forgets
 * them), and the pictures that came with them, in a folder of the chat's own that its claude may read (`readRule` in `chats.ts`).
 */
export class Markups {
  private readonly dataDir: string
  private readonly sends = new Map<string, Sent[]>()

  /** The pictures are in the hub's data, a folder for each chat (`shotsFolder`). */
  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  /**
   * Keeps what a chat's person sent, and its picture (PNG, JPEG or WebP, by its bytes): of the frame, or a `screenshot`
   * of their own. Its file is in the message.
   */
  async keep(chatId: string, markup: Markup, bytes: Buffer | null, at = Date.now(), screenshot = false): Promise<Sent> {
    let picture: Sent['picture'] = null
    if (bytes !== null) {
      const image = imageOf(bytes)
      if (image === undefined || image.type === 'image/gif') throw new UserError('the picture is not a PNG, JPEG or WebP image')
      const folder = shotsFolder(this.dataDir, chatId)
      await mkdir(folder, { recursive: true })
      const file = join(folder, pictureName(at, image.type))
      await writeFile(file, bytes)
      await this.prune(folder)
      picture = { file, width: image.width, height: image.height, screenshot }
    }
    const sent: Sent = { ...markup, at, picture }
    const sends = [...(this.sends.get(chatId) ?? []), sent].slice(-SENDS)
    this.sends.set(chatId, sends)
    return sent
  }

  /** What the chat's person sent last. */
  last(chatId: string): Sent | null {
    return this.sends.get(chatId)?.at(-1) ?? null
  }

  /** A mark the chat's person sent, by its number: from what they sent last, else before. */
  find(chatId: string, n: number): { sent: Sent; mark: Mark } | null {
    for (const sent of [...(this.sends.get(chatId) ?? [])].reverse()) {
      const mark = sent.marks.find((found) => found.n === n)
      if (mark !== undefined) return { sent, mark }
    }
    return null
  }

  /** A chat archived or gone: what it sent, and its pictures, with it. */
  async forget(chatId: string): Promise<void> {
    this.sends.delete(chatId)
    await rm(shotsFolder(this.dataDir, chatId), { recursive: true, force: true })
  }

  /** The newest pictures stay: files only, not the folder of the files the person attached (`attachments.ts`). */
  private async prune(folder: string): Promise<void> {
    const names = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort()
    await Promise.all(names.slice(0, Math.max(0, names.length - PICTURES)).map((name) => rm(join(folder, name), { force: true })))
  }
}
