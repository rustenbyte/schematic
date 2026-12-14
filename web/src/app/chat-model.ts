import type { ChatEvent, Delta } from './api';

export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

export type ToolResult = {
  ok: boolean;
  text: string;
  filePath?: string;
  kind?: 'create' | 'edit' | 'overwrite';
  patch?: Hunk[];
  content?: string;
  truncated?: boolean;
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
