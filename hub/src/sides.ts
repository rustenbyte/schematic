import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, sep } from 'node:path'
import { type Chats, type ChatView, keepPoint, newChatId, type Place, type Point, TimedOut, titleFrom, unpasted, type Usage, UserError } from './chats.ts'
import type { ChatEvent, ChatRecord, Store } from './store.ts'

/** What waits to be moved out of a main chat, kept until its claude is in its new session: a hub restart loses nothing. */
type Move = {
  /** The side chat it becomes. */
  side: string
  /** The session that holds it: the side chat's, once the main chat is out of it. */
  session: string
  /** The turn's end the main chat goes on from, by its event. */
  turn: number
  /** How full that session's context window was. */
  context?: Usage['context']
}

/** The conclusion Claude drafts for a side chat, for the person to change, and the files it changed. */
export type Conclusion = { text: string; files: string[] }

/** The most of a side chat's exchange its plugin is given to conclude from, where the session itself cannot be asked. */
const EXCHANGE_LIMIT = 40_000
const CONCLUDE_MS = 150_000
const MOVE_MS = 60_000
/** The most of a conclusion's files that are named; the rest are counted. */
const FILES_NAMED = 20
const CONCLUSION_LIMIT = 20_000

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The end of a turn of the chat's own (not of an agent's). */
const isTurnEnd = (event: ChatEvent) => event.type === 'turn.end' && event.data.agentId === undefined

/** What the person said in a prompt event, not Claude Code telling that a background task ended. */
const said = (event: ChatEvent) => event.type === 'prompt' && (event.data.origin as { kind?: unknown } | null)?.kind !== 'task-notification'

/**
 * Words as they are compared with a transcript's: without the marks of a paste (older events have them), their spaces
 * evened out, and the first of them. The plugin's `words`.
 */
const words = (text: unknown) =>
  str(text)
    .replaceAll(/<\/?pasted_content id="[\w-]+">/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 300)

/** What stands around the end of a turn whose row is not known, for the plugin to find it by; null where nothing does. */
export function placeOf(events: readonly ChatEvent[], seq: number): Place | null {
  const told = events.filter((event) => event.type === 'prompt' || isTurnEnd(event))
  /** Each turn's answer, and the message right after it: none where another turn came first, or nothing did. */
  const turns = told.flatMap((event, at) => {
    const next = told[at + 1]
    return isTurnEnd(event) ? [{ seq: event.seq, answer: words(event.data.answer), said: next?.type === 'prompt' ? words(next.data.text) : undefined }] : []
  })
  const turn = turns.find((one) => one.seq === seq)
  if (turn === undefined || (turn.answer === '' && !turn.said)) return null
  const { answer, said } = turn
  // Without an answer (it was stopped) it is found by the message after it, wherever that was said.
  const later =
    answer === ''
      ? told.filter((event) => event.type === 'prompt' && event.seq > seq && words(event.data.text) === said).length - 1
      : turns.filter((one) => one.seq > seq && one.answer === answer && (said === undefined || one.said === said)).length
  return { answer, ...(said === undefined ? {} : { said }), later }
}

/** The files a chat's Claude changed with its edit tools, in the order they were first changed, from its folder. */
export function changedFiles(events: readonly ChatEvent[], folder: string): string[] {
  const files = new Set<string>()
  for (const { type, data } of events) {
    if (type !== 'tool.result' || data.ok !== true || typeof data.filePath !== 'string' || data.kind === undefined) continue
    const inside = relative(folder, data.filePath)
    files.add(inside === '' || inside.startsWith('..') || isAbsolute(inside) ? data.filePath : inside.split(sep).join('/'))
  }
  return [...files]
}

/**
 * A side chat's conclusion as the main chat gets it: a message of the person's, which the app shows as a card
 * (`web/src/app/chat/side-note.ts` reads it back: change the two together).
 */
export function tellConclusion(side: { id: string; title: string }, conclusion: string, files: readonly string[]): string {
  const more = files.length > FILES_NAMED ? `, and ${files.length - FILES_NAMED} more` : ''
  const changed = files.length === 0 ? '' : `\n\nFiles it changed: ${files.slice(0, FILES_NAMED).map((file) => `\`${file}\``).join(', ')}${more}`
  return `Conclusion of the side chat “${side.title.replaceAll(/\s+/g, ' ')}” (${side.id}):\n\n${conclusion.trim()}${changed}`
}

/** What a side chat's Claude is asked as the person closes it. */
export function askConclusion(files: readonly string[]): string {
  return (
    'The person is closing this side chat. Write the conclusion that goes back to the main chat, whose Claude knows ' +
    'what was said before the two parted and nothing of this side chat. Say what was decided and why, what was done, ' +
    'and what is still open; leave out how you got there. Write it as the person telling the main chat, in the language ' +
    'they speak here, in at most 150 words: a short paragraph or a few bullets, with no heading and no preamble. ' +
    (files.length === 0 ? '' : `The files changed with the edit tools are listed under it already (${files.slice(0, FILES_NAMED).join(', ')}). `) +
    'Name files changed in another way (by a command), and say it when nothing was settled. Reply with the conclusion alone.'
  )
}

/** What was said in a side chat, for a model that was not there: the newest of it, up to `limit`. */
export function exchange(events: readonly ChatEvent[], limit = EXCHANGE_LIMIT): string {
  const parts = events.flatMap((event) => {
    if (said(event)) return [`<person>\n${str(event.data.text)}\n</person>`]
    if (isTurnEnd(event) && str(event.data.answer) !== '') return [`<claude>\n${str(event.data.answer)}\n</claude>`]
    return []
  })
  const kept: string[] = []
  let left = limit
  for (const part of parts.reverse()) {
    if (part.length > left) break
    left -= part.length
    kept.unshift(part)
  }
  return kept.join('\n\n')
}

/**
 * A workflow's side chats: a second conversation beside the main chat, in the same worktree, which starts with all
 * that was said up to a turn, and closes with a conclusion for the main chat. A side chat is a chat like any other
 * (`chats.ts`: its own claude, terminal and events) with a `parent`. It is made in two ways: branched off, as a fork of the
 * main chat's session, or moved out, where what followed a turn leaves the main chat to become the side chat's.
 */
export class Sides {
  private readonly store: Store
  private readonly chats: Chats
  /** The moves whose plugin is being asked now, by the main chat. */
  private readonly asking = new Set<string>()

  constructor(store: Store, chats: Chats) {
    this.store = store
    this.chats = chats
    chats.onSession = (id, before, now) => this.inSession(id, before, now)
  }

  /** The workflow a side chat may be made of. */
  private main(id: string): ChatRecord {
    this.chats.get(id)
    const chat = this.store.chat(id) as ChatRecord
    if (chat.parent !== null) throw new UserError('a side chat has no side chats of its own: branch off from the main chat')
    return chat
  }

  private side(id: string): ChatRecord & { parent: string } {
    this.chats.get(id)
    const chat = this.store.chat(id) as ChatRecord
    if (chat.parent === null) throw new UserError('this is a main chat, not a side chat')
    return chat as ChatRecord & { parent: string }
  }

  /** The turns' ends and what cut the conversation off from what came before it: a /clear, a summary. */
  private marks(id: string): { ends: ChatEvent[]; cut: ChatEvent | undefined } {
    const marks = this.store.eventsOf(id, ['turn.end', 'cleared', 'compacted'])
    const at = marks.findLastIndex((event) => event.type !== 'turn.end')
    return { ends: marks.slice(at + 1).filter(isTurnEnd), cut: marks[at] }
  }

  /** The turn's end the person picked, while the chat's session still holds it as it was. */
  private turn(id: string, seq: number): { point: Point; turn: ChatEvent } {
    const { ends, cut } = this.marks(id)
    const turn = ends.find((event) => event.seq === seq)
    if (turn === undefined) {
      if (cut !== undefined && seq < cut.seq) {
        throw new UserError(cut.type === 'cleared' ? 'that was before the /clear: Claude does not have it any more' : 'Claude summarized the conversation since: it cannot go back to before that')
      }
      throw new UserError('no turn of this chat ended there')
    }
    const row = str(turn.data.row)
    if (row !== '') return { point: { row }, turn }
    const place = placeOf(this.store.eventsOf(id, ['prompt', 'turn.end'], cut?.seq ?? 0), seq)
    if (place === null) throw new UserError('that turn ended without an answer, and nothing tells where: branch off from another one')
    return { point: { place }, turn }
  }

  /** What the person said that began a turn, in a few words. */
  private askedBefore(id: string, seq: number): string {
    const prompt = this.store.eventsOf(id, ['prompt']).findLast((event) => event.seq < seq && said(event))
    return titleFrom(unpasted(str(prompt?.data.text)), 60)
  }

  /**
   * Branches a side chat off: at the end of a turn, or from now (the last turn that ended). The main chat goes on as it
   * was. The side chat's claude starts as a fork of the main chat's session, and its plugin takes it back to the turn.
   */
  async branchOff(id: string, at?: number): Promise<ChatView> {
    const main = this.main(id)
    if (!main.launched) throw new UserError('nothing was said here yet to branch off from')
    const { ends, cut } = this.marks(id)
    const last = ends.at(-1)
    let from: { point: Point | null; turn: ChatEvent | undefined }
    if (at !== undefined) from = this.turn(id, at)
    else if (last !== undefined && str(last.data.row) !== '') from = this.turn(id, last.seq)
    else {
      const { status } = this.chats.get(id)
      if (last === undefined && cut?.type === 'cleared') throw new UserError('nothing was said here since the /clear to branch off from')
      const place = last === undefined ? null : placeOf(this.store.eventsOf(id, ['prompt', 'turn.end'], cut?.seq ?? 0), last.seq)
      if (status !== 'busy' && status !== 'waiting') from = { point: null, turn: last }
      // Claude is at the next message already: the turn before it is told by that.
      else if (place?.said !== undefined) from = { point: { place }, turn: last }
      else throw new UserError('wait until Claude finished this turn, then branch off')
    }
    const side = this.chats.addSide(id, { sessionId: randomUUID(), launched: false, forkSession: main.sessionId, forkPoint: from.point === null ? null : keepPoint(from.point) })
    if (from.turn !== undefined) this.chats.addEvent(id, 'side', { side: side.id, turn: from.turn.seq, how: 'branched' })
    const asked = from.turn === undefined ? '' : this.askedBefore(id, from.turn.seq)
    this.chats.addEvent(side.id, 'notice', {
      text: `Branched off the main chat${asked === '' ? '' : ` after “${asked}”`}: Claude knows what was said there up to that point.`,
      level: 'info',
    })
    this.chats.touch(side.id)
    await this.chats.start(side.id)
    return this.chats.get(side.id)
  }

  /**
   * Moves what followed a turn out of the main chat, into a side chat: a detour, taken already. The main chat's claude
   * goes on in a new session that ends at that turn; the session it leaves, whole, is the side chat's from then on. Only
   * once it did is anything here changed.
   */
  async moveOut(id: string, at: number): Promise<ChatView> {
    const main = this.main(id)
    const { point, turn } = this.turn(id, at)
    const after = this.store.events(id, turn.seq)
    if (!after.some(said)) throw new UserError('nothing was said after that turn')
    if (after.some((event) => event.type.startsWith('work.'))) {
      throw new UserError('Claude put work to you to accept after that turn: it belongs to the main chat, so branch off there instead')
    }
    if (this.asking.has(id)) throw new UserError('something is being moved out of this chat already')
    this.free(id)
    this.asking.add(id)
    this.chats.holdBack(id, true)
    try {
      await this.chats.readyToGoBack(id)
      this.free(id)
      const move: Move = { side: newChatId(), session: main.sessionId, turn: turn.seq, context: this.chats.get(id).usage?.context }
      const files = changedFiles(after, main.worktree ?? main.projectPath)
      this.store.set(moveKey(id), JSON.stringify(move))
      let answer: Record<string, unknown>
      try {
        answer = await this.chats.request(id, { type: 'branch', ...point, note: noteLeft(files) }, MOVE_MS)
      } catch (error) {
        // It may still happen: then its claude says so (`inSession`).
        if (!(error instanceof TimedOut)) this.store.unset(moveKey(id))
        throw error
      }
      if (typeof answer.sessionId !== 'string') {
        this.store.unset(moveKey(id))
        throw new UserError(`it could not be moved out, and the main chat is as it was: ${str(answer.error) || 'Claude Code refused'}`)
      }
      this.finish(id, answer.sessionId)
      return this.chats.get(move.side)
    } finally {
      this.asking.delete(id)
      this.chats.holdBack(id, false)
    }
  }

  /** Refuses to move anything while the main chat is at work, or will be at once. */
  private free(id: string): void {
    const { status, queue, asks } = this.chats.get(id)
    if (status === 'busy' || status === 'waiting' || asks.length > 0) throw new UserError('wait until Claude is done in the main chat, then move it out')
    if (queue.length > 0) throw new UserError('messages wait in the main chat: send them or take them back first')
  }

  /** The main chat's claude said which session it is in: a move it made is finished here, however long ago it was asked. */
  private inSession(id: string, before: string, now: string): void {
    const move = this.pending(id)
    if (move === undefined || before !== move.session) return
    if (now !== move.session) this.finish(id, now)
    else if (!this.asking.has(id)) this.store.unset(moveKey(id))
  }

  private pending(id: string): Move | undefined {
    const kept = this.store.get(moveKey(id))
    return kept === undefined ? undefined : (JSON.parse(kept) as Move)
  }

  /** The main chat is out of the session it was in: that session, and what was said in it after the turn, is the side chat's. */
  private finish(id: string, session: string): void {
    const move = this.pending(id)
    if (move === undefined) return
    const moved = this.store.events(id, move.turn)
    const ends = moved.filter(isTurnEnd)
    const stays = this.store.eventsOf(id, ['turn.end']).findLast((event) => event.seq <= move.turn && isTurnEnd(event))
    const answer = (event: ChatEvent | undefined) => str(event?.data.answer).replaceAll(/\s+/g, ' ').trim().slice(0, 240)
    this.store.together(() => {
      this.store.unset(moveKey(id))
      this.chats.addSide(id, { id: move.side, sessionId: move.session, launched: true, forkSession: null, forkPoint: null, lastText: answer(ends.at(-1)) })
      this.store.moveEvents(id, move.side, move.turn)
      this.store.updateChat(id, { sessionId: session, lastText: answer(stays) })
    })
    if (move.context !== undefined) this.chats.setContext(move.side, move.context)
    this.chats.addEvent(move.side, 'notice', { text: 'Moved out of the main chat, which goes on from before this. Your next message goes on here.', level: 'info' })
    this.chats.addEvent(id, 'side', { side: move.side, turn: move.turn, how: 'moved', turns: ends.length })
    this.chats.nameMoved(move.side, unpasted(str(moved.find(said)?.data.text)))
    this.chats.touch(move.side)
  }

  /** Has the side chat's Claude draft its conclusion for the main chat. */
  async draft(id: string): Promise<Conclusion> {
    const side = this.side(id)
    const events = this.store.events(id)
    if (!events.some(said)) throw new UserError('nothing was said in this side chat yet')
    this.quiet(id)
    const files = changedFiles(events, side.worktree ?? side.projectPath)
    await this.chats.ready(id)
    this.quiet(id)
    const answer = await this.chats.request(id, { type: 'conclude', prompt: askConclusion(files), exchange: exchange(events) }, CONCLUDE_MS)
    const text = str(answer.text).trim().slice(0, CONCLUSION_LIMIT)
    if (text === '') throw new UserError(`Claude could not draft it${str(answer.error) === '' ? '' : ` (${str(answer.error)})`}: write it yourself, or close without one`)
    return { text, files }
  }

  private quiet(id: string): void {
    const { status, asks } = this.chats.get(id)
    if (status === 'busy' || status === 'waiting' || asks.length > 0) throw new UserError('Claude is still at work in this side chat: wait until it is done, or stop it')
  }

  /**
   * Closes a side chat: its claude stops and it leaves the open ones, but stays to be read, and a message opens it again.
   * With a conclusion, that goes to the main chat as the person's message (in the queue while Claude works there). One
   * nothing was ever said in goes altogether. Answers its workflow.
   */
  async close(id: string, conclusion?: unknown): Promise<ChatView> {
    const side = this.side(id)
    const words = str(conclusion).trim()
    if (words.length > CONCLUSION_LIMIT) throw new UserError(`the conclusion may have at most ${CONCLUSION_LIMIT} characters`)
    if (words === '' && this.chats.leftUnused(id) && (await this.chats.discard(id))) return this.chats.get(side.parent)
    if (words !== '') await this.chats.send(side.parent, tellConclusion(side, words, changedFiles(this.store.events(id), side.worktree ?? side.projectPath)))
    await this.chats.archive(id)
    return this.chats.get(side.parent)
  }
}

function moveKey(id: string): string {
  return `side.move:${id}`
}

/** What the main chat's Claude is told of a detour that left it: only that files changed, which it would not know. */
function noteLeft(files: readonly string[]): string | null {
  if (files.length === 0) return null
  const more = files.length > FILES_NAMED ? ` and ${files.length - FILES_NAMED} more` : ''
  return (
    `From schematic, the app this chat is in: the person moved what was said here after this point to a side chat. It changed ${plural(files.length, 'file')} ` +
    `in this folder, which are as it left them: ${files.slice(0, FILES_NAMED).join(', ')}${more}. Read them again before you rely on them. No answer is needed.`
  )
}
