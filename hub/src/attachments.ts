import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { UserError } from './chats.ts'
import { shotsFolder } from './config.ts'
import { imageOf } from './images.ts'

/**
 * The files the person attaches to a message (a screenshot pasted, a log dropped, a photo picked on the phone): kept in
 * the chat's own folder in the hub's data, which its claude may read without asking (`readRule` in `chats.ts`), and
 * named in the message, a line for each (`Attached: <file>`), for Claude to read. A chat keeps its newest; they go with
 * the chat.
 */

/** The most one file may hold. */
export const ATTACHMENT_LIMIT = 25 * 1024 * 1024
/** The most files one message names. */
export const ATTACHMENTS = 10
/** The files of a chat that are kept: the newest. */
export const KEPT = 50

/** A file kept: its name in the folder (a time and the name it came with), its size, and its picture's size if it is one. */
export type Attached = { name: string; size: number; image: { type: string; width: number; height: number } | null }

/** The folder a chat's attached files are in: in its own (`shotsFolder`), which its claude may read. */
export function attachedFolder(dataDir: string, chatId: string): string {
  return join(shotsFolder(dataDir, chatId), 'attached')
}

/** What a file kept is called: when it came (`20261217-101530-123-`), then the name it came with. */
const KEPT_NAME = /^\d{8}-\d{6}-\d{3}-[^/\\]+$/

/**
 * A file's own name, safe in a folder and in a line of the message: no folders, letters, digits, `.`, `_` and `-`
 * only, a dot never first, at most 80 characters with its extension kept; `file` where nothing is left.
 */
export function safeName(given: string): string {
  const name = (given.split(/[/\\]/).pop() ?? '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/-(?=\.)/g, '')
    .replace(/^[.-]+|[.-]+$/g, '')
  if (name === '') return 'file'
  if (name.length <= 80) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
  return `${name.slice(0, 80 - extension.length).replace(/[.-]+$/, '')}${extension}`
}

/** A time as the start of a kept file's name, in the order they came. */
function stamp(at: number): string {
  const time = new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..*$/, '')
  return `${time}-${String(at % 1000).padStart(3, '0')}`
}

/** The message a person's words and their files make: the words, then a line for each file, as Claude reads it. */
export function tellAttached(text: string, files: readonly string[]): string {
  const words = text.trim()
  if (files.length === 0) return words
  const lines = files.map((file) => `Attached: ${file}`)
  return words === '' ? lines.join('\n') : `${words}\n\n${lines.join('\n')}`
}

/** The name a kept file came with, without the time before it: `20261217-101530-123-shot.png` is `shot.png`. */
export function givenName(name: string): string {
  return name.replace(/^\d{8}-\d{6}-\d{3}-/, '')
}

/** Each chat's attached files, in its own folder in the hub's data (`attachedFolder`). */
export class Attachments {
  private readonly dataDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  /** Keeps a file the chat's person attached, under the name it came with (made safe), and says what it is. */
  async keep(chatId: string, given: string, bytes: Buffer, at = Date.now()): Promise<Attached> {
    if (bytes.length === 0) throw new UserError('the file is empty')
    if (bytes.length > ATTACHMENT_LIMIT) throw new UserError(`the file is too large: ${ATTACHMENT_LIMIT / 1024 / 1024} MiB at most`)
    const folder = attachedFolder(this.dataDir, chatId)
    await mkdir(folder, { recursive: true })
    const own = safeName(given)
    // Two files of the same name in the same millisecond: the second is a millisecond later.
    for (let tries = 0; ; tries++) {
      const name = `${stamp(at + tries)}-${own}`
      try {
        await writeFile(join(folder, name), bytes, { flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST' && tries < 100) continue
        throw error
      }
      await this.prune(folder)
      const image = imageOf(bytes)
      return { name, size: bytes.length, image: image === undefined ? null : { type: image.type, width: image.width, height: image.height } }
    }
  }

  /** A file the chat's person attached, by its name: where it is, or null where the chat keeps none of that name. */
  async file(chatId: string, name: string): Promise<string | null> {
    if (!KEPT_NAME.test(name) || basename(name) !== name) return null
    const file = join(attachedFolder(this.dataDir, chatId), name)
    const found = await stat(file).catch(() => null)
    return found?.isFile() === true ? file : null
  }

  /** The files a message names, by their names, as Claude reads them: where each is. A name the chat keeps no file of is refused. */
  async files(chatId: string, names: unknown): Promise<string[]> {
    if (names === undefined) return []
    if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) throw new UserError('files must be a list of names')
    if (names.length > ATTACHMENTS) throw new UserError(`at most ${ATTACHMENTS} files go with one message`)
    const files: string[] = []
    for (const name of names as string[]) {
      const file = await this.file(chatId, name)
      if (file === null) throw new UserError(`${givenName(name)} is not attached to this workflow: attach it again`)
      if (!files.includes(file)) files.push(file)
    }
    return files
  }

  /** A file the chat keeps, read: its bytes, and its picture's type if it is one by its bytes. */
  async read(chatId: string, name: string): Promise<{ bytes: Buffer; type: string | null } | null> {
    const file = await this.file(chatId, name)
    if (file === null) return null
    const bytes = await readFile(file)
    return { bytes, type: imageOf(bytes)?.type ?? null }
  }

  /** A chat archived or gone: its files with it. */
  async forget(chatId: string): Promise<void> {
    await rm(attachedFolder(this.dataDir, chatId), { recursive: true, force: true })
  }

  private async prune(folder: string): Promise<void> {
    const names = (await readdir(folder)).filter((name) => KEPT_NAME.test(name)).sort()
    await Promise.all(names.slice(0, Math.max(0, names.length - KEPT)).map((name) => rm(join(folder, name), { force: true })))
  }
}
