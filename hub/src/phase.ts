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
  turn: LastTurn | undefined
}

const TRUST = /trust this folder/i
/** The launcher's last words where claude ended with an error. */
const EXITED = /^\s*claude exited with code \d+\s*$/m

export function phaseOf(chat: Standing): Phase {
  const { status, turn } = chat
  if (status === 'waiting' || chat.asks > 0) return 'asking'
  if (status === 'starting') {
    if (chat.hint !== undefined && EXITED.test(chat.hint)) return 'failed'
    return chat.hint !== undefined && TRUST.test(chat.hint) ? 'asking' : 'starting'
  }
  if (status === 'busy' || (status === 'idle' && chat.sending)) return 'working'
  if (chat.presented) return 'presented'
  if (chat.accepted) return 'done'
  if (turn === undefined) return 'new'
  // A turn without an end: claude ended in it. At rest, its end is only still to be heard.
  if (turn.ended === null) return status === 'stopped' ? 'interrupted' : 'answered'
  if (turn.ended === 'aborted') return 'interrupted'
  if (turn.ended !== 'answer') return 'failed'
  return chat.waits ? 'background' : 'answered'
}
