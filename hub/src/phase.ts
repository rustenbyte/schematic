/**
 * Where a chat stands, as the lists say it: what became of its work, not whether its claude runs. That is `status`: a
 * chat stopped after an hour without use is still answered, or done, and one just resumed is no further than it was.
 */
import type { ChatStatus } from './chats.ts'

export type Phase =
  /** Nothing was asked in it yet. */
  | 'new'
  | 'starting'
  | 'working'
  /** Its turn ended with something left running that wakes it again (`waits`). */
  | 'background'
  /** It waits for the person: a request, or its terminal. */
  | 'asking'
  /** Its work waits for the person to accept it. */
  | 'presented'
  /** It is a chain's step that paused there, or whose chain the person paused (`Paused`). */
  | 'paused'
  /** Claude answered, and the next word is the person's. */
  | 'answered'
  /** The person stopped its turn, or its claude ended in the middle of one. */
  | 'interrupted'
  /** Its turn ended on an error, or its claude did not start. */
  | 'failed'
  /** Its work was accepted, and nothing was asked since. */
  | 'done'

/** The main loop's last turn: still open (no end was heard), or how it ended, and what it left running. */
export type LastTurn = { seq: number; at: number; ended: string | null; waits: string[] }

/** A chain's step at rest that goes no further: `reason` is why it paused by itself, for the person; null where they paused the chain. */
export type Paused = { reason: string | null }

export type Standing = {
  status: ChatStatus
  /** Requests open. */
  asks: number
  /** What the terminal shows while claude starts, where that takes long. */
  hint?: string
  /** A message is on its way to claude: queued, or typed and not taken yet. */
  sending: boolean
  /** What its last turn left running, while that still runs. */
  waits: boolean
  /** Work waits for the person. */
  presented: boolean
  /** Its work was accepted after the last message in it. */
  accepted: boolean
  /** How it is paused in its chain, where it is. */
  paused?: Paused
  turn: LastTurn | undefined
}

const TRUST = /trust this folder/i
/** The launcher's last words where claude ended with an error. */
const EXITED = /^\s*claude exited with code \d+\s*$/m

export function phaseOf(chat: Standing): Phase {
  const { status } = chat
  if (status === 'waiting' || chat.asks > 0) return 'asking'
  if (status === 'starting') {
    if (chat.hint !== undefined && EXITED.test(chat.hint)) return 'failed'
    return chat.hint !== undefined && TRUST.test(chat.hint) ? 'asking' : 'starting'
  }
  if (status === 'busy' || (status === 'idle' && chat.sending)) return 'working'
  if (chat.presented) return 'presented'
  if (chat.accepted) return 'done'
  // Paused for the person, whatever its last turn came to. One whose chain they paused is so once it has nothing to go on
  // with, and still says that it failed.
  if (chat.paused !== undefined && chat.paused.reason !== null) return 'paused'
  const phase = endedAs(chat)
  return chat.paused !== undefined && phase !== 'failed' && phase !== 'background' ? 'paused' : phase
}

/** Where a chat at rest stands by its last turn. */
function endedAs({ status, turn, waits }: Standing): Phase {
  if (turn === undefined) return 'new'
  // A turn without an end: claude ended in it. At rest, its end is only still to be heard.
  if (turn.ended === null) return status === 'stopped' ? 'interrupted' : 'answered'
  if (turn.ended === 'aborted') return 'interrupted'
  if (turn.ended !== 'answer') return 'failed'
  return waits ? 'background' : 'answered'
}
