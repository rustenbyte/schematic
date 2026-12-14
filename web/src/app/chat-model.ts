import type { ChatEvent, Delta, MapShow } from './api';

export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

export type ToolResult = {
  ok: boolean;
  text: string;
  filePath?: string;
  kind?: 'create' | 'edit' | 'overwrite';
  patch?: Hunk[];
  content?: string;
  truncated?: boolean;
  /** What map_show showed on the map. */
  show?: MapShow;
};

export type AskState = 'open' | 'allowed' | 'denied' | 'closed' | 'expired';

/** One thing the chat view shows. */
export type Item =
  | { kind: 'prompt'; key: string; text: string; command: boolean; origin: string; at: number }
  | { kind: 'text'; key: string; text: string; streaming: boolean; agent: boolean }
  | { kind: 'thinking'; key: string; text: string; agent: boolean }
  | { kind: 'tool'; key: string; id: string; tool: string; input: Record<string, unknown>; result?: ToolResult; agent: boolean }
  | { kind: 'ask'; key: string; askId: string; tool: string; input: Record<string, unknown>; canAlways: boolean; state: AskState; always: boolean }
  | { kind: 'end'; key: string; reason: string; durationMs: number; outputTokens: number }
  | { kind: 'cleared'; key: string }
  | { kind: 'notice'; key: string; text: string; level: string };

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function blockKey(data: { turnId?: unknown; step?: unknown; index?: unknown }): string {
  return `${str(data.turnId)}:${String(data.step ?? 0)}:${String(data.index ?? 0)}`;
}

/**
 * The chat as a list of items, built from its stored events in order, with the text still streaming in from deltas.
 * Pure: it keeps its items and returns new arrays, so a view can hold them in a signal.
 */
export class ChatModel {
  private list: Item[] = [];
  private lastSeq = 0;

  get items(): readonly Item[] {
    return this.list;
  }

  get after(): number {
    return this.lastSeq;
  }

  /** Adds stored events (older ones are ignored). */
  apply(events: readonly ChatEvent[]): readonly Item[] {
    const list = [...this.list];
    for (const event of events) {
      if (event.seq <= this.lastSeq) continue;
      this.lastSeq = event.seq;
      this.applyOne(list, event);
    }
    this.list = list;
    return list;
  }

  /** Adds streaming text to the block it belongs to. */
  stream(delta: Delta): readonly Item[] {
    const key = blockKey(delta);
    const list = [...this.list];
    const at = list.findIndex((item) => item.key === key);
    if (at === -1) {
      list.push({ kind: 'text', key, text: delta.text, streaming: true, agent: false });
    } else {
      const item = list[at];
      if (item.kind !== 'text' || !item.streaming) return this.list; // the whole block is in already
      list[at] = { ...item, text: item.text + delta.text };
    }
    this.list = list;
    return list;
  }

  private update(list: Item[], key: string, change: (item: Item) => Item): void {
    const at = list.findIndex((item) => item.key === key);
    if (at !== -1) list[at] = change(list[at]);
  }

  private applyOne(list: Item[], event: ChatEvent): void {
    const data = event.data;
    const agent = data['agentId'] !== undefined && data['agentId'] !== null;
    switch (event.type) {
      case 'prompt': {
        const text = str(data['text']);
        const origin = str((data['origin'] as { kind?: string } | null)?.kind) || 'composer';
        list.push({ kind: 'prompt', key: `p${event.seq}`, text, command: text.startsWith('/'), origin, at: event.at });
        return;
      }
      case 'text': {
        const key = blockKey(data);
        const item: Item = { kind: 'text', key, text: str(data['text']), streaming: false, agent };
        const at = list.findIndex((found) => found.key === key);
        if (at === -1) list.push(item);
        else list[at] = item;
        return;
      }
      case 'thinking':
        list.push({ kind: 'thinking', key: `${blockKey(data)}:t`, text: str(data['text']), agent });
        return;
      case 'tool': {
        const id = str(data['id']);
        const input = (data['input'] ?? {}) as Record<string, unknown>;
        list.push({ kind: 'tool', key: `tool:${id}`, id, tool: str(data['tool']), input, agent });
        return;
      }
      case 'tool.result': {
        const { id, tool: _tool, agentId: _agentId, ...result } = data;
        this.update(list, `tool:${str(id)}`, (item) => (item.kind === 'tool' ? { ...item, result: result as unknown as ToolResult } : item));
        return;
      }
      case 'permission.ask':
        list.push({
          kind: 'ask',
          key: `ask:${str(data['askId'])}`,
          askId: str(data['askId']),
          tool: str(data['tool']),
          input: (data['input'] ?? {}) as Record<string, unknown>,
          canAlways: data['canAlways'] === true,
          state: 'open',
          always: false,
        });
        return;
      case 'permission.answer':
        this.update(list, `ask:${str(data['askId'])}`, (item) =>
          item.kind === 'ask' ? { ...item, state: data['allow'] === true ? 'allowed' : 'denied', always: data['always'] === true } : item,
        );
        return;
      case 'permission.closed':
      case 'permission.expired':
        this.update(list, `ask:${str(data['askId'])}`, (item) =>
          item.kind === 'ask' && item.state === 'open' ? { ...item, state: event.type === 'permission.closed' ? 'closed' : 'expired' } : item,
        );
        return;
      case 'turn.end': {
        if (agent) return;
        // Text still marked as streaming in this turn was cut off (an interrupt): it stays as it got.
        const turn = str(data['turnId']);
        for (let at = 0; at < list.length; at++) {
          const item = list[at];
          if (item.kind === 'text' && item.streaming && item.key.startsWith(`${turn}:`)) list[at] = { ...item, streaming: false };
        }
        const usage = (data['usage'] ?? {}) as { output_tokens?: number };
        list.push({
          kind: 'end',
          key: `end${event.seq}`,
          reason: str(data['reason']),
          durationMs: Number(data['durationMs'] ?? 0),
          outputTokens: usage.output_tokens ?? 0,
        });
        return;
      }
      case 'cleared':
        list.push({ kind: 'cleared', key: `c${event.seq}` });
        return;
      case 'notice':
        list.push({ kind: 'notice', key: `n${event.seq}`, text: str(data['text']), level: str(data['level']) });
        return;
      default:
        return;
    }
  }
}

/** A run of steps folded into one line, in their place: what a quiet chat shows of its work. */
export type Steps = {
  kind: 'steps';
  key: string;
  /** The steps in order, with the text Claude wrote between them. */
  items: readonly Item[];
  /** What they did, in a few words: "3 commands · 2 files edited". */
  summary: string;
  /** Unfolded: its items follow it in the list. */
  open: boolean;
  /** The steps of the turn that is running, with nothing said after them yet. */
  live: boolean;
};

/** One thing a chat shows: an item, or a run of them folded away. */
export type Entry = Item | Steps;

/** Tools that are Claude talking to you, not working: a question, a plan. They stay in sight. */
const SAYING = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** Whether a tool is map_show: Claude showing you something on the map, which is said to you, not work. */
export function isMapShow(tool: string): boolean {
  return /(^|__)map_show$/.test(tool);
}

/** Whether a quiet chat folds the item away: the work, not what Claude says to you or asks of you. */
export function isStep(item: Item): boolean {
  switch (item.kind) {
    case 'thinking':
      return true;
    case 'tool':
      return !SAYING.has(item.tool) && !isMapShow(item.tool);
    case 'text':
      return item.agent; // a subagent's text is its own work, never the answer
    case 'ask':
      return item.state !== 'open';
    default:
      return false;
  }
}

function lastIndex<T>(list: readonly T[], test: (value: T) => boolean): number {
  for (let at = list.length - 1; at >= 0; at--) if (test(list[at])) return at;
  return -1;
}

/**
 * The chat with its work folded away: each run of tool calls, thinking and settled permission requests, with the text
 * Claude wrote between them, becomes one `Steps` line, which `open` (a set of their keys) unfolds in place. Prompts,
 * open requests, notices and what Claude says last in a turn stay. While a turn runs, its newest text is in sight
 * until a step follows it. The items are the model's own, so nothing about them is lost: only how they show.
 */
export function quiet(items: readonly Item[], open: ReadonlySet<string> = new Set(), busy = false): Entry[] {
  const shown: Entry[] = [];
  const fold = (steps: readonly Item[], live = false) => {
    if (steps.length === 0) return;
    const key = `steps:${steps[0].key}`;
    const unfolded = open.has(key);
    shown.push({ kind: 'steps', key, items: steps, summary: summarize(steps), open: unfolded, live });
    if (unfolded) shown.push(...steps);
  };
  let run: Item[] = [];
  const flush = (next: Item | undefined) => {
    const last = lastIndex(run, isStep);
    const said = lastIndex(run, (item) => item.kind === 'text' && !isStep(item));
    if (next?.kind === 'end' && last === run.length - 1 && said !== -1) {
      // The turn ended on a step: what it said last is still its answer, between the steps before and after it.
      fold(run.slice(0, said));
      shown.push(run[said]);
      fold(run.slice(said + 1));
    } else {
      fold(run.slice(0, last + 1), busy && next === undefined && last === run.length - 1);
      shown.push(...run.slice(last + 1));
    }
    run = [];
  };
  for (const item of items) {
    if (isStep(item) || item.kind === 'text') {
      run.push(item);
    } else {
      flush(item);
      shown.push(item);
    }
  }
  flush(undefined);
  return shown;
}

/** How each kind of step counts in a summary, in this order. */
const KINDS: readonly { kind: string; one: string; many: string }[] = [
  { kind: 'command', one: 'command', many: 'commands' },
  { kind: 'read', one: 'file read', many: 'files read' },
  { kind: 'edit', one: 'file edited', many: 'files edited' },
  { kind: 'search', one: 'search', many: 'searches' },
  { kind: 'fetch', one: 'page fetched', many: 'pages fetched' },
  { kind: 'agent', one: 'agent', many: 'agents' },
  { kind: 'other', one: 'other step', many: 'other steps' },
];

function stepKind(tool: string): string {
  switch (tool) {
    case 'Bash':
      return 'command';
    case 'Read':
      return 'read';
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'edit';
    case 'Grep':
    case 'Glob':
    case 'WebSearch':
      return 'search';
    case 'WebFetch':
      return 'fetch';
    case 'Agent':
    case 'Task':
      return 'agent';
    default:
      return 'other';
  }
}

/** What a run of steps did, in a few words: "3 commands · 2 files edited". A file read or edited twice counts once. */
export function summarize(steps: readonly Item[]): string {
  const counts = new Map<string, number>();
  const files = new Set<string>();
  let thinking = false;
  for (const item of steps) {
    if (item.kind === 'thinking') thinking = true;
    if (item.kind !== 'tool' || item.agent) continue; // a subagent's tools are the agent's: it counts once
    const kind = stepKind(item.tool);
    const file = str(item.input['file_path'] ?? item.input['notebook_path']);
    if ((kind === 'read' || kind === 'edit') && file) {
      if (files.has(`${kind}:${file}`)) continue;
      files.add(`${kind}:${file}`);
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  if (counts.size === 0) return thinking ? 'Thinking' : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  return KINDS.filter(({ kind }) => counts.has(kind))
    .map(({ kind, one, many }) => {
      const count = counts.get(kind) ?? 0;
      // Alone, "other" says nothing: they are just steps.
      if (kind === 'other' && counts.size === 1) return `${count} ${count === 1 ? 'step' : 'steps'}`;
      return `${count} ${count === 1 ? one : many}`;
    })
    .join(' · ');
}

/** What a tool call did, in a few words: the command, the file, the pattern. */
export function toolSummary(tool: string, input: Record<string, unknown>, root: string): string {
  const path = (value: unknown) => {
    const text = str(value);
    return root && text.startsWith(`${root}/`) ? text.slice(root.length + 1) : text;
  };
  switch (tool) {
    case 'Bash':
      return root ? str(input['command']).replaceAll(`${root}/`, '') : str(input['command']);
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return path(input['file_path'] ?? input['notebook_path']);
    case 'Grep':
      return `${str(input['pattern'])}${input['path'] ? ` in ${path(input['path'])}` : ''}`;
    case 'Glob':
      return str(input['pattern']);
    case 'WebFetch':
      return str(input['url']);
    case 'WebSearch':
      return str(input['query']);
    case 'Agent':
    case 'Task':
      return str(input['description']) || str(input['prompt']).slice(0, 80);
    case 'TodoWrite':
      return 'todo list';
    default: {
      const text = JSON.stringify(input);
      return text.length > 100 ? `${text.slice(0, 99)}…` : text;
    }
  }
}

export function shortPath(path: string, root: string): string {
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}
