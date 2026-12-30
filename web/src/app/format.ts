import type { Chat, ChatStatus, RateLimit, Side } from './api';

export function ago(at: number, now = Date.now()): string {
  if (!at) return '';
  const seconds = Math.round((now - at) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function until(iso: string | undefined, now = Date.now()): string {
  if (iso === undefined) return '';
  const minutes = Math.max(0, Math.round((Date.parse(iso) - now) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export function tokens(count: number): string {
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function seconds(ms: number): string {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** A long time, by the minute: `<1 min`, `42 min`, `3 h 5 min`, `186 h`. */
export function hours(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes === 0 && ms > 0) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  if (minutes >= 6000) return `${Math.round(minutes / 60).toLocaleString('en')} h`;
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A line of markdown as plain text, for a list. */
export function plain(text: string): string {
  return text.replace(/`+|\*\*|__|^#+\s*/gm, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

/** A model as people say it: `claude-opus-5-5[1m]` is Opus 5.5 (1M), `sonnet` is Sonnet. Others stay as given. */
export function modelName(model: string): string {
  const match = /^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?(\[1m\])?$/i.exec(model);
  if (match === null) return model;
  const [, family = '', major, minor, wide] = match;
  const version = major === undefined ? '' : ` ${major}${minor === undefined ? '' : `.${minor}`}`;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)}${version}${wide ? ' (1M)' : ''}`;
}

/** The side chats of a workflow that are open. */
export function openSides(chat: Pick<Chat, 'sides'> | null | undefined): Side[] {
  return (chat?.sides ?? []).filter((side) => !side.closed);
}

/** Whether a workflow waits for the person: an answer to a request, the terminal, work to accept, or a side chat that does. */
export function needsYou(chat: Pick<Chat, 'status' | 'asks' | 'review' | 'sides'>): boolean {
  return chat.status === 'waiting' || chat.asks.length > 0 || (chat.review ?? null) !== null || openSides(chat).some((side) => side.waiting);
}

/** Whether a workflow waits for the person here, in the app: a request to answer, or work to accept (not the terminal). */
export function asksYou(chat: Pick<Chat, 'asks' | 'review' | 'sides'>): boolean {
  return chat.asks.length > 0 || (chat.review ?? null) !== null || openSides(chat).some((side) => side.asking !== null);
}

/** What a request asks of the person, in words; nothing where there is none. */
function askedIn(asking: Chat['asking']): string {
  if ((asking ?? null) === null) return '';
  const { tool, questions } = asking as { tool: string; questions: number };
  if (questions > 0) return questions === 1 ? 'Asks you a question' : `Asks you ${questions} questions`;
  return tool === 'ExitPlanMode' ? 'A plan to approve' : `Wants to use ${tool}`;
}

/** What a side chat is doing, in a word or two: archived (closed), or as any chat. */
export function sideState(side: Side): string {
  if (side.closed) return 'Archived';
  return side.waiting ? 'Needs you' : STATUS_LABEL[side.status];
}

/** What a chat waits for from the person, in words: Claude's question, a tool it wants to use, work to accept, or the terminal. */
export function waitsFor(chat: Pick<Chat, 'asks' | 'asking' | 'waitingFor' | 'review' | 'sides'> & { status?: ChatStatus }): string {
  const asked = askedIn(chat.asking);
  if (asked !== '') return asked;
  if (chat.asks.length > 0) return 'Wants your permission';
  if ((chat.review ?? null) !== null) return 'Work to accept';
  const side = chat.status === 'waiting' ? undefined : openSides(chat).find((one) => one.waiting);
  if (side !== undefined) return `In a side chat: ${askedIn(side.asking) || (side.waitingFor ?? 'waiting in the terminal')}`;
  return chat.waitingFor ?? 'Waiting in the terminal';
}

export const STATUS_LABEL: Record<ChatStatus, string> = {
  stopped: 'Stopped',
  starting: 'Starting',
  idle: 'Ready',
  busy: 'Working',
  waiting: 'Needs you',
};

export const LIMIT_LABEL: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
};

export function limitLabel(limit: RateLimit): string {
  return LIMIT_LABEL[limit.kind] ?? limit.kind.replaceAll('_', ' ');
}
