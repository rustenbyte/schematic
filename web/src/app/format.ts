import type { Chat, Phase, RateLimit, Side } from './api';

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

type Standing = Pick<Chat, 'status' | 'phase'> & Partial<Pick<Chat, 'asks' | 'review' | 'lastText'>>;

/** Where a chat stands, as the hub says it; of a hub from before it did, as near as its status tells. */
export function phaseOf(chat: Standing): Phase {
  if (chat.phase !== undefined) return chat.phase;
  if (chat.status === 'waiting' || chat.asks?.length) return 'asking';
  if (chat.status === 'starting') return 'starting';
  if (chat.status === 'busy') return 'working';
  if ((chat.review ?? null) !== null) return 'presented';
  return chat.lastText === '' ? 'new' : 'answered';
}

/** Whether a workflow paused in its chain by itself, for the person; not one whose chain they paused. */
function pausedForYou(chat: Pick<Chat, 'status' | 'phase' | 'paused'>): boolean {
  return phaseOf(chat) === 'paused' && (chat.paused?.reason ?? null) !== null;
}

/** Whether a workflow waits for the person: a request, the terminal, work to accept, its chain paused there, or a side chat that does. */
export function needsYou(chat: Pick<Chat, 'status' | 'phase' | 'asks' | 'review' | 'sides' | 'paused'>): boolean {
  const phase = phaseOf(chat);
  return phase === 'asking' || phase === 'presented' || pausedForYou(chat) || openSides(chat).some((side) => side.waiting);
}

/** Whether Claude is at work in a workflow or a side chat of it, or left something running that it goes on after. */
export function atWork(chat: Pick<Chat, 'status' | 'phase' | 'asks' | 'review' | 'sides'>): boolean {
  return [chat, ...openSides(chat)].some((one) => ['starting', 'working', 'background'].includes(phaseOf(one)));
}

/** What a request asks of the person, in words; nothing where there is none. */
function askedIn(asking: Chat['asking']): string {
  if ((asking ?? null) === null) return '';
  const { tool, questions } = asking as { tool: string; questions: number };
  if (questions > 0) return questions === 1 ? 'Asks you a question' : `Asks you ${questions} questions`;
  return tool === 'ExitPlanMode' ? 'A plan to approve' : `Wants to use ${tool}`;
}

/** What a chat waits for from the person, in words: Claude's question, a tool it wants to use, work to accept, its chain's pause, or the terminal. */
export function waitsFor(chat: Pick<Chat, 'asks' | 'asking' | 'waitingFor' | 'review' | 'sides' | 'paused'> & Partial<Pick<Chat, 'status' | 'phase'>>): string {
  const asked = askedIn(chat.asking);
  if (asked !== '') return asked;
  if (chat.asks.length > 0) return 'Wants your permission';
  // Claude at work again, on what the person wrote since, has them wait: only a side chat can need them then.
  if ((chat.review ?? null) !== null && chat.status !== 'busy') return 'Work to accept';
  if (chat.status === 'starting' && chat.phase === 'asking') return 'Asks whether to trust its folder';
  const side = chat.status === 'waiting' ? undefined : openSides(chat).find((one) => one.waiting);
  if (side !== undefined) return `In a side chat: ${askedIn(side.asking) || (side.waitingFor ?? 'waiting in the terminal')}`;
  if (chat.phase === 'paused' && (chat.paused?.reason ?? null) !== null) return `Paused in its chain: ${plain(chat.paused?.reason ?? '')}`;
  return chat.waitingFor ?? 'Waiting in the terminal';
}

/** Each phase in a word or two, the look of its dot (`.dot` in styles.css), and what it means. */
export const PHASES: Record<Phase, { label: string; dot: string; title: string }> = {
  asking: { label: 'Needs you', dot: 'waiting', title: 'Claude waits for your answer' },
  presented: { label: 'Work to accept', dot: 'waiting', title: 'Claude finished the work: accept it or send it back' },
  starting: { label: 'Starting', dot: 'starting', title: 'Claude is starting' },
  working: { label: 'Working', dot: 'busy', title: 'Claude is working' },
  background: { label: 'In background', dot: 'background', title: 'Claude answered and left something running, which wakes it when it ends' },
  paused: { label: 'Paused', dot: 'stopped', title: 'You paused its chain: resume it there' },
  answered: { label: 'Answered', dot: 'idle', title: 'Claude answered: the next word is yours' },
  interrupted: { label: 'Interrupted', dot: 'stopped', title: 'The last turn was stopped before Claude was done' },
  failed: { label: 'Failed', dot: 'failed', title: 'The last turn ended on an error, or Claude did not start' },
  done: { label: 'Done', dot: 'done', title: 'Its work is accepted, and nothing was asked since' },
  new: { label: 'New', dot: 'blank', title: 'Nothing asked yet' },
};

export type State = { label: string; dot: string; title: string };

/** Where a workflow stands, its side chats with it: one that needs the person, or that Claude works in, goes first. */
export function stateOf(chat: Pick<Chat, 'status' | 'phase' | 'asks' | 'asking' | 'waitingFor' | 'review' | 'sides' | 'background' | 'paused'> & Partial<Pick<Chat, 'lastText'>>): State {
  const phase = phaseOf(chat);
  if (phase === 'presented') return PHASES.presented;
  if (pausedForYou(chat) && !openSides(chat).some((side) => side.waiting)) return { ...PHASES.paused, dot: 'waiting', title: waitsFor(chat) };
  if (needsYou(chat)) return { ...PHASES.asking, title: waitsFor(chat) };
  if (phase === 'starting' || phase === 'working') return PHASES[phase];
  if (openSides(chat).some((side) => phaseOf(side) === 'working')) return { ...PHASES.working, title: 'Claude is working in a side chat' };
  if (phase === 'background' && chat.background?.length) return { ...PHASES.background, title: `Claude answered, and left running: ${chat.background.join('; ')}` };
  return PHASES[phase];
}

/** Whether a workflow is done: its work accepted, nothing asked since, and nothing going on in its side chats. */
export function isDone(chat: Parameters<typeof stateOf>[0]): boolean {
  return stateOf(chat) === PHASES.done;
}

/** Where a side chat stands; one closed is archived. */
export function sideState(side: Side): State {
  if (side.closed) return { label: 'Archived', dot: 'stopped', title: 'Archived: a message brings it back' };
  return side.waiting ? PHASES.asking : PHASES[phaseOf(side)];
}

export const LIMIT_LABEL: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
};

export function limitLabel(limit: RateLimit): string {
  return LIMIT_LABEL[limit.kind] ?? limit.kind.replaceAll('_', ' ');
}
