import type { AppShow, ChatEvent, Checkout, Delta, FilesShow, GitHubShow, GoingLive, MapShow, SurfaceName, WorkCommit, WorkFile, WorkMap } from './api';
import { type AttachedFile, splitAttached } from './chat/attached';
import { type SideConclusion, splitConclusion } from './chat/side-note';

export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/** An image a tool result held, as the hub keeps it: a screenshot, an image file Claude read. */
export type ImageRef = { id: string; type: string; width?: number; height?: number; /** Where it is, where not among the hub's images (a file attached). */ src?: string };

export type ToolResult = {
  ok: boolean;
  text: string;
  /** What the chat shows of it; `GET /api/images/:id` has the bytes. */
  images?: ImageRef[];
  filePath?: string;
  kind?: 'create' | 'edit' | 'overwrite';
  patch?: Hunk[];
  content?: string;
  truncated?: boolean;
  /** What a `_show` tool showed: on the map (map_show), in the files (files_show), on GitHub, on the app. */
  show?: MapShow | FilesShow | GitHubShow | AppShow;
};

/**
 * Where a request stands: open here, answered here, answered in the terminal (`closed`), left to the terminal when
 * the app restarted (`left`) or, in chats from before requests waited, when nobody answered here in time (`expired`),
 * or ended with no answer anywhere (`ended`: Claude stopped, or its turn ended).
 */
export type AskState = 'open' | 'allowed' | 'denied' | 'closed' | 'expired' | 'left' | 'ended';

/** Claude's question tool: a dialog in the terminal, a form in the chat. */
export const QUESTION_TOOL = 'AskUserQuestion';
/** Claude's plan, put to the person as it leaves plan mode: a dialog in the terminal, a plan card in the chat. */
export const PLAN_TOOL = 'ExitPlanMode';
/** Claude's finished work, put to the person to accept: a work card in the chat. */
export const WORK_TOOL = /(?:^|__)work_ready$/;

export type QuestionOption = { label: string; description: string; preview: string };

/** One of Claude's questions, as AskUserQuestion asks it: options to pick (Other is always there), or a box to fill. */
export type Question = {
  question: string;
  header: string;
  description: string;
  options: QuestionOption[];
  multiSelect: boolean;
  /** Asked for words or a number rather than a choice. */
  free: 'text' | 'number' | null;
  placeholder: string;
  min?: number;
  max?: number;
  step?: number;
  unit: string;
};

/** A tool call, with its result once it comes. */
export type ToolItem = { kind: 'tool'; key: string; id: string; tool: string; input: Record<string, unknown>; result?: ToolResult; agent: boolean };

/** One thing the chat view shows. */
export type Item =
  /**
   * The person's message: its own words, the files it names as attached (their lines taken out of the words), and the
   * conclusion of a side chat it brings.
   */
  | { kind: 'prompt'; key: string; text: string; command: boolean; origin: string; at: number; spoken: boolean; files: AttachedFile[]; conclusion: SideConclusion | null }
  | { kind: 'text'; key: string; text: string; streaming: boolean; agent: boolean }
  | { kind: 'thinking'; key: string; text: string; agent: boolean }
  | ToolItem
  | { kind: 'ask'; key: string; askId: string; tool: string; input: Record<string, unknown>; canAlways: boolean; state: AskState; always: boolean }
  | {
      /** Claude's questions: the AskUserQuestion call, the chat's request to answer them, and what was answered. */
      kind: 'question';
      key: string;
      /** The tool call's id; '' where only the request came. */
      id: string;
      /** The chat's request, while there is one to answer here; null where the terminal alone asks. */
      askId: string | null;
      ask: AskState | null;
      questions: Question[];
      /** One per question, in order (null: left unanswered), once known: from the chat's answer or the call's result. */
      answers: readonly (string | null)[] | null;
      /** The call has its result: answered, or declined (`failed`). */
      done: boolean;
      failed: boolean;
      /** What the call told Claude. */
      text: string;
      agent: boolean;
    }
  | {
      /** Claude's plan to approve (ExitPlanMode): the call, the chat's request to approve it, and how it went. */
      kind: 'plan';
      key: string;
      /** The tool call's id; '' where only the request came. */
      id: string;
      /** The chat's request, while there is one to answer here; null where the terminal alone asks. */
      askId: string | null;
      ask: AskState | null;
      /** The plan, in Markdown: whole from the request, cut short from the call alone. */
      plan: string;
      /** What Claude showed the person while planning (the shows since the plan before): its walk on the map. */
      steps: readonly ToolItem[];
      /** What the person sent the plan back with, from the chat. */
      note: string | null;
      /** The call has its result: approved, or sent back (`failed`). */
      done: boolean;
      failed: boolean;
      agent: boolean;
    }
  | WorkItem
  | {
      /** A turn's end: a side chat may branch off there. */
      kind: 'end';
      key: string;
      /** The turn's last event, which it is known by. */
      seq: number;
      reason: string;
      durationMs: number;
      outputTokens: number;
      /** Claude can go back to it: the session still holds the conversation as it was then. */
      holds: boolean;
      /** The side chats that branched off here, or took what followed (`moved`, and how many turns that was). */
      sides: readonly SideMark[];
    }
  /** Claude does not have what is above as it was: cleared, or gone on from a summary of it. */
  | { kind: 'cleared'; key: string; summary: boolean }
  | { kind: 'notice'; key: string; text: string; level: string };

/**
 * A message's own words, without the marks Claude Code puts around a longer paste (`<pasted_content id="…">`): all the
 * hub types comes in as a paste. The hub takes them off now; the messages it kept before have them still.
 */
export function unpasted(text: string): string {
  const words = text.replace(/\n*<pasted_content id="([\w-]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n*/g, (_, _id, pasted: string) => `\n\n${pasted}\n\n`);
  return words === text ? text : words.trim();
}

/**
 * Where a side chat branches off for an item of the chat: for the person's message the turn's end right before it
 * (`before`), else the end of the turn it is in. Null where Claude does not have that any more, or the turn still runs.
 */
export function branchAt(items: readonly Item[], key: string): { end: Extract<Item, { kind: 'end' }>; before: boolean } | null {
  const at = items.findIndex((item) => item.key === key);
  const item = items[at];
  if (item === undefined) return null;
  if (item.kind === 'prompt') {
    // What was sent while Claude worked is in the turn of the message before it: nothing ended between them.
    const before = items[lastIndex(items.slice(0, at), (one) => one.kind === 'end' || one.kind === 'prompt' || one.kind === 'cleared')];
    if (before?.kind === 'end' && before.holds) return { end: before, before: true };
  }
  const end = items.slice(at).find((one) => one.kind === 'end' || one.kind === 'cleared');
  return end?.kind === 'end' && end.holds ? { end, before: false } : null;
}

/** A side chat at the turn it branched off, or that what followed was moved out after. */
export type SideMark = { id: string; how: 'branched' | 'moved'; turns: number };

/** Where a work Claude presented stands: waiting for the person, accepted (merged), sent back, or presented again. */
export type WorkState = 'open' | 'accepted' | 'returned' | 'superseded';

/** Claude's finished work, put to the person (work_ready): what it is, what it changed, and how the person decided. */
export type WorkItem = {
  kind: 'work';
  key: string;
  workId: string;
  /** The work_ready call it came from; '' where the hub did not say. */
  toolId: string;
  title: string;
  /** Claude's summary, in Markdown. */
  summary: string;
  branch: string;
  into: string;
  /** Where the branch left the default branch, and the commit presented: what is accepted. */
  base: string;
  head: string;
  pull: { number: number; url: string; title: string };
  commits: readonly WorkCommit[];
  files: readonly WorkFile[];
  /** How many commits and files there are beyond those listed. */
  more: { commits: number; files: number };
  /** What Claude showed the person while finishing it, since the person last wrote: its walk. */
  steps: readonly ToolItem[];
  /** The change on the schema; null while the two commits are being scanned. */
  map: WorkMap | null;
  state: WorkState;
  /** Once accepted: the merge commit, whether the branch was taken off the remote, the project folder brought up. */
  merged: string | null;
  deleted: boolean;
  checkout: Checkout | null;
  /** Once accepted, where the work is schematic's own: how far schematic came with it. */
  live: GoingLive | null;
  /** What the person sent it back with. */
  note: string | null;
  /** Sent back by schematic, not the person, as it conflicts with the branch it goes into: the files, where git named them. */
  conflicts: readonly string[] | null;
  /** Why accepting it failed, last time: it stays open. */
  error: string;
};

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function blockKey(data: { turnId?: unknown; step?: unknown; index?: unknown }): string {
  return `${str(data.turnId)}:${String(data.step ?? 0)}:${String(data.index ?? 0)}`;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** AskUserQuestion's questions, from the call's input. */
export function questionsOf(input: Record<string, unknown>): Question[] {
  const list = Array.isArray(input['questions']) ? (input['questions'] as unknown[]) : [];
  return list.map((raw) => {
    const asked = (raw ?? {}) as Record<string, unknown>;
    const free = asked['kind'] === 'text' || asked['kind'] === 'number' ? asked['kind'] : null;
    const options = Array.isArray(asked['options']) ? (asked['options'] as Record<string, unknown>[]) : [];
    return {
      question: str(asked['question']),
      header: str(asked['header']),
      description: str(asked['description']),
      options: free !== null ? [] : options.map((option) => ({ label: str(option?.['label']), description: str(option?.['description']), preview: str(option?.['preview']) })).filter((option) => option.label !== ''),
      multiSelect: asked['multiSelect'] === true,
      free,
      placeholder: str(asked['placeholder']),
      min: num(asked['min']),
      max: num(asked['max']),
      step: num(asked['step']),
      unit: str(asked['unit']),
    };
  });
}

function answerList(value: unknown): (string | null)[] | null {
  return Array.isArray(value) ? value.map((answer) => (typeof answer === 'string' ? answer : null)) : null;
}

/**
 * The chat as a list of items, built from its stored events in order, with the text still streaming in from deltas.
 * Pure: it keeps its items and returns new arrays, so a view can hold them in a signal.
 */
export class ChatModel {
  private list: Item[] = [];
  private lastSeq = 0;
  /** Which item each request for Claude's questions, or to approve its plan, is shown in, by its id. */
  private readonly joinedAsks = new Map<string, string>();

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

  /**
   * Claude put its finished work to the person: the card takes the place of the work_ready call that presented it,
   * whose result then has nowhere to go (the card says it all). A call refused stays a step, its reason in it.
   */
  private presented(list: Item[], data: Record<string, unknown>): void {
    const toolId = str(data['toolUseId']);
    const at = toolId ? list.findIndex((item) => item.key === `tool:${toolId}`) : -1;
    const pull = (data['pull'] ?? {}) as Partial<WorkItem['pull']>;
    const more = (data['more'] ?? {}) as Partial<WorkItem['more']>;
    const item: WorkItem = {
      kind: 'work',
      key: `work:${str(data['workId'])}`,
      workId: str(data['workId']),
      toolId,
      title: str(data['title']),
      summary: str(data['summary']),
      branch: str(data['branch']),
      into: str(data['into']),
      base: str(data['base']),
      head: str(data['head']),
      pull: { number: num(pull.number) ?? 0, url: str(pull.url), title: str(pull.title) },
      commits: Array.isArray(data['commits']) ? (data['commits'] as WorkCommit[]) : [],
      files: Array.isArray(data['files']) ? (data['files'] as WorkFile[]) : [],
      more: { commits: num(more.commits) ?? 0, files: num(more.files) ?? 0 },
      steps: walked(list, at === -1 ? list.length : at, true),
      map: null,
      state: 'open',
      merged: null,
      deleted: false,
      checkout: null,
      live: null,
      note: null,
      conflicts: null,
      error: '',
    };
    if (at === -1) list.push(item);
    else list[at] = item;
  }

  /**
   * The chat's request to answer Claude's questions joins the call that asks them: the one it names, else the newest
   * still waiting. One with no call in sight (an earlier part of the chat not loaded) is shown on its own.
   */
  private askQuestion(list: Item[], data: Record<string, unknown>): boolean {
    const askId = str(data['askId']);
    const named = str(data['toolUseId']);
    let at = named ? list.findIndex((item) => item.kind === 'question' && item.id === named) : -1;
    if (at === -1) {
      for (let index = list.length - 1; index >= 0 && at === -1; index--) {
        const item = list[index];
        if (item.kind === 'question' && item.askId === null && !item.done) at = index;
      }
    }
    if (at === -1) {
      const input = (data['input'] ?? {}) as Record<string, unknown>;
      list.push({ kind: 'question', key: `ask:${askId}`, id: '', askId, ask: 'open', questions: questionsOf(input), answers: null, done: false, failed: false, text: '', agent: false });
      this.joinedAsks.set(askId, `ask:${askId}`);
      return true;
    }
    const item = list[at];
    if (item.kind !== 'question') return false;
    list[at] = { ...item, askId, ask: 'open' };
    this.joinedAsks.set(askId, item.key);
    return true;
  }

  /**
   * The chat's request to approve Claude's plan joins the call that brings it: the one it names, else the newest still
   * waiting. It carries the plan whole, where the call's input was cut short. One with no call in sight stands alone.
   */
  private askPlan(list: Item[], data: Record<string, unknown>): void {
    const askId = str(data['askId']);
    const named = str(data['toolUseId']);
    const plan = str(((data['input'] ?? {}) as Record<string, unknown>)['plan']);
    let at = named ? list.findIndex((item) => item.kind === 'plan' && item.id === named) : -1;
    for (let index = list.length - 1; index >= 0 && at === -1; index--) {
      const item = list[index];
      if (item.kind === 'plan' && item.askId === null && !item.done) at = index;
    }
    const item = list[at];
    if (item?.kind !== 'plan') {
      list.push({ kind: 'plan', key: `ask:${askId}`, id: '', askId, ask: 'open', plan, steps: walked(list, list.length), note: null, done: false, failed: false, agent: false });
      this.joinedAsks.set(askId, `ask:${askId}`);
      return;
    }
    list[at] = { ...item, askId, ask: 'open', plan: plan || item.plan };
    this.joinedAsks.set(askId, item.key);
  }

  private applyOne(list: Item[], event: ChatEvent): void {
    const data = event.data;
    const agent = data['agentId'] !== undefined && data['agentId'] !== null;
    switch (event.type) {
      case 'prompt': {
        const text = unpasted(str(data['text']));
        const origin = str((data['origin'] as { kind?: string } | null)?.kind) || 'composer';
        // Claude Code telling Claude that a background task ended, in a message of the person's: not theirs, and
        // nothing said to them.
        if (origin === 'task-notification') return;
        const { text: words, conclusion } = splitConclusion(text);
        const { text: said, files } = splitAttached(words);
        list.push({ kind: 'prompt', key: `p${event.seq}`, text: said, command: text.startsWith('/'), origin, at: event.at, spoken: data['spoken'] === true, files, conclusion });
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
        const tool = str(data['tool']);
        if (tool === QUESTION_TOOL) {
          list.push({ kind: 'question', key: `tool:${id}`, id, askId: null, ask: null, questions: questionsOf(input), answers: null, done: false, failed: false, text: '', agent });
          return;
        }
        if (tool === PLAN_TOOL) {
          list.push({ kind: 'plan', key: `tool:${id}`, id, askId: null, ask: null, plan: str(input['plan']), steps: walked(list, list.length), note: null, done: false, failed: false, agent });
          return;
        }
        list.push({ kind: 'tool', key: `tool:${id}`, id, tool, input, agent });
        return;
      }
      case 'tool.result': {
        const { id, tool: _tool, agentId: _agentId, ...result } = data;
        this.update(list, `tool:${str(id)}`, (item) => {
          if (item.kind === 'question') {
            const answers = answerList(data['answers']) ?? item.answers;
            return { ...item, done: true, failed: data['ok'] === false, answers, text: str(data['text']) };
          }
          if (item.kind === 'plan') return { ...item, done: true, failed: data['ok'] === false };
          return item.kind === 'tool' ? { ...item, result: result as unknown as ToolResult } : item;
        });
        return;
      }
      case 'permission.ask':
        if (str(data['tool']) === QUESTION_TOOL && this.askQuestion(list, data)) return;
        if (str(data['tool']) === PLAN_TOOL) return this.askPlan(list, data);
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
      case 'permission.answer': {
        const askId = str(data['askId']);
        this.update(list, this.joinedAsks.get(askId) ?? `ask:${askId}`, (item) => {
          const state = data['allow'] === true ? 'allowed' : 'denied';
          if (item.kind === 'question') return { ...item, ask: state, answers: answerList(data['answers']) ?? item.answers };
          if (item.kind === 'plan') return { ...item, ask: state, note: str(data['message']) || null };
          return item.kind === 'ask' ? { ...item, state, always: data['always'] === true } : item;
        });
        return;
      }
      case 'permission.closed':
      case 'permission.expired': {
        const askId = str(data['askId']);
        const reason = data['reason'];
        const state: AskState = event.type === 'permission.expired' ? 'expired' : reason === 'ended' ? 'ended' : reason === 'restart' ? 'left' : 'closed';
        this.update(list, this.joinedAsks.get(askId) ?? `ask:${askId}`, (item) => {
          if (item.kind === 'question' || item.kind === 'plan') return item.ask === 'open' ? { ...item, ask: state } : item;
          return item.kind === 'ask' && item.state === 'open' ? { ...item, state } : item;
        });
        return;
      }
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
          seq: event.seq,
          reason: str(data['reason']),
          durationMs: Number(data['durationMs'] ?? 0),
          outputTokens: usage.output_tokens ?? 0,
          holds: true,
          sides: [],
        });
        return;
      }
      case 'side': {
        const mark: SideMark = { id: str(data['side']), how: data['how'] === 'moved' ? 'moved' : 'branched', turns: num(data['turns']) ?? 0 };
        return this.update(list, `end${String(data['turn'])}`, (item) => (item.kind === 'end' ? { ...item, sides: [...item.sides, mark] } : item));
      }
      case 'work.ready':
        return this.presented(list, data);
      case 'work.map': {
        const { workId, ...map } = data;
        return this.update(list, `work:${str(workId)}`, (item) => (item.kind === 'work' ? { ...item, map: map as WorkMap } : item));
      }
      case 'work.accepted':
        return this.update(list, `work:${str(data['workId'])}`, (item) =>
          item.kind === 'work'
            ? { ...item, state: 'accepted', merged: str(data['merged']) || null, deleted: data['deleted'] === true, checkout: (data['checkout'] ?? null) as Checkout | null, error: '' }
            : item,
        );
      case 'work.live': {
        const { workId, ...live } = data;
        return this.update(list, `work:${str(workId)}`, (item) => (item.kind === 'work' ? { ...item, live: live as GoingLive } : item));
      }
      case 'work.failed':
        return this.update(list, `work:${str(data['workId'])}`, (item) => (item.kind === 'work' ? { ...item, error: str(data['error']) } : item));
      case 'work.returned':
        return this.update(list, `work:${str(data['workId'])}`, (item) =>
          item.kind === 'work'
            ? { ...item, state: 'returned', note: str(data['note']) || null, conflicts: Array.isArray(data['conflicts']) ? (data['conflicts'] as unknown[]).map(str) : null }
            : item,
        );
      case 'work.superseded':
        return this.update(list, `work:${str(data['workId'])}`, (item) => (item.kind === 'work' && item.state === 'open' ? { ...item, state: 'superseded' } : item));
      case 'cleared':
      case 'compacted':
        for (let at = 0; at < list.length; at++) {
          const item = list[at];
          if (item.kind === 'end' && item.holds) list[at] = { ...item, holds: false };
        }
        list.push({ kind: 'cleared', key: `c${event.seq}`, summary: event.type === 'compacted' });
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
const SAYING = new Set([QUESTION_TOOL, PLAN_TOOL]);

/**
 * What Claude showed the person on the workbench before `at` and since its plan before that: the walk a plan's card
 * lists, each step a show that came back. A work's walk (`work`) starts after the person last wrote, or the work before.
 */
function walked(list: readonly Item[], at: number, work = false): ToolItem[] {
  const steps: ToolItem[] = [];
  for (let index = at - 1; index >= 0; index--) {
    const item = list[index];
    if (item.kind === 'plan' || item.kind === 'work') break;
    if (work && item.kind === 'prompt') break;
    if (item.kind === 'tool' && !item.agent && isShow(item.tool) !== null && item.result?.ok === true) steps.unshift(item);
  }
  return steps;
}

/** The images a tool call's result holds: screenshots, image files read. */
export function imagesOf(item: Item): readonly ImageRef[] {
  return item.kind === 'tool' ? (item.result?.images ?? []) : [];
}

/**
 * The surface a tool shows you something on (map_show: the map, files_show: the files), or null: what Claude shows
 * you is said to you, not work.
 */
export function isShow(tool: string): SurfaceName | null {
  const match = /(?:^|__)(map|files|github|app)_show$/.exec(tool);
  return match === null ? null : (match[1] as SurfaceName);
}

/**
 * Whether a quiet chat folds the item away: the work, not what Claude says to you or asks of you. A tool that brought
 * back a picture (a screenshot, an image file read) is something to see: it stays too.
 */
export function isStep(item: Item): boolean {
  switch (item.kind) {
    case 'thinking':
      return true;
    case 'tool':
      return !SAYING.has(item.tool) && isShow(item.tool) === null && imagesOf(item).length === 0;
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
