import { DatabaseSync } from 'node:sqlite'
import type { Image, ImageType } from './images.ts'
import type { LastTurn } from './phase.ts'

/** A chat as kept: one claude conversation in one project folder. */
export type ChatRecord = {
  id: string
  projectPath: string
  title: string
  /** The claude session the chat continues; a /clear moves it to a new one. */
  sessionId: string
  /** Whether the session has a conversation to resume (a turn ran in it); until then each start creates it anew. */
  launched: boolean
  /** The chat's own model and effort, passed at launch (`--model`, `--effort`); null takes the user's default. */
  model: string | null
  effort: string | null
  /** Whether they are chosen from its first message (auto-model.ts), which is still to come; the person's own settle it. */
  auto: boolean
  permissionMode: string | null
  /** The plugin's key for this chat's link. */
  secret: string
  createdAt: number
  updatedAt: number
  /** The latest thing said in the chat, for the chat list. */
  lastText: string
  archived: boolean
  /** Whether the app shows every step Claude takes in this chat, or folds them away behind what it says. */
  verbose: boolean
  /** The chat's own git worktree of the project, where its claude runs; null runs it in the project folder itself. */
  worktree: string | null
  /** The branch the hub made for the worktree. */
  branch: string | null
  /**
   * The branch on the remote its work builds on, and its pull request goes into, as `main` or `release/2.0.0`; null
   * where none is known (no remote, or made before workflows chose one): the remote's default branch.
   */
  base: string | null
  /**
   * Whether the chat chose `base` for its work (`workflow_base`). A new workflow starts on the remote's default branch
   * until it does.
   */
  baseChosen: boolean
  /** The workflow's main chat, where this is a side chat of it (sides.ts); null for a workflow. */
  parent: string | null
  /**
   * Where a side chat forks from until its first turn, which gives it a conversation of its own to resume: the main
   * chat's session, and the last row it keeps of that (`row` of the turn's end); null keeps all.
   */
  forkSession: string | null
  forkPoint: string | null
}

/** One stored event of a chat, in order. */
export type ChatEvent = {
  seq: number
  chatId: string
  at: number
  type: string
  data: Record<string, unknown>
}

export type TurnUsage = {
  chatId: string
  turnId: string
  at: number
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  durationMs: number
  /** Whether a subagent took it, beside the turn that started it. */
  agent: boolean
}

/**
 * What turns add up to. `turns` and `durationMs` leave out subagents', which run within a turn; the tokens are
 * everyone's. `durationMs` is the time Claude had: what a turn waited for the person's answer is not in it.
 */
export type UsageSums = { turns: number; durationMs: number; outputTokens: number }

/** One project's turns on one day (local time) with one model. */
export type UsageDay = UsageSums & {
  day: string
  projectPath: string
  model: string
  inputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  agentTurns: number
  agentOutputTokens: number
}

/** The turns that started in one hour of one day of the week (0 is Sunday), local time. */
export type UsageHour = UsageSums & { weekday: number; hour: number }

/** A workflow's turns, its side chats' among them. */
export type UsageWorkflow = UsageSums & { id: string; title: string; projectPath: string }

export type UsageTotals = UsageSums & { waitedMs: number; workflows: number; accepted: number }

const SCHEMA = `
create table if not exists chats (
  id text primary key,
  project_path text not null,
  title text not null,
  session_id text not null,
  launched integer not null default 0,
  model text,
  effort text,
  permission_mode text,
  secret text not null,
  created_at integer not null,
  updated_at integer not null,
  last_text text not null default '',
  archived integer not null default 0,
  verbose integer not null default 0,
  worktree text,
  branch text,
  base text,
  base_chosen integer not null default 1,
  parent text,
  fork_session text,
  fork_point text,
  auto integer not null default 0
);
create index if not exists chats_project on chats (project_path, updated_at);
create table if not exists events (
  seq integer primary key autoincrement,
  chat_id text not null,
  at integer not null,
  type text not null,
  data text not null
);
create index if not exists events_chat on events (chat_id, seq);
create table if not exists turns (
  chat_id text not null,
  turn_id text not null,
  at integer not null,
  model text not null,
  input_tokens integer not null,
  output_tokens integer not null,
  cache_read_tokens integer not null,
  cache_creation_tokens integer not null,
  duration_ms integer not null,
  agent integer not null default 0,
  waited_ms integer not null default 0,
  primary key (chat_id, turn_id)
);
create table if not exists kv (key text primary key, value text not null);
create table if not exists images (
  id text primary key,
  type text not null,
  width integer not null,
  height integer not null,
  bytes blob not null,
  created_at integer not null
);
create table if not exists push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  created_at integer not null
);
create table if not exists maps (
  project_path text primary key,
  packages text not null default '[]',
  last_scan text
);
create table if not exists works (
  id text primary key,
  chat_id text not null,
  state text not null,
  at integer not null,
  data text not null
);
create index if not exists works_chat on works (chat_id, at);
`

/** Turns in a time and a project (`:since`, `:until`, `:project`; null is every project), and what they add up to. */
const TURNS = `(select * from turns where at >= :since and at < :until) t
  join chats c on c.id = t.chat_id and (:project is null or c.project_path = :project)`
const SUMS = `sum(1 - t.agent) as turns, sum(iif(t.agent, 0, t.duration_ms - t.waited_ms)) as duration_ms, sum(t.output_tokens) as output_tokens`
/** The workflow a turn counts for: a side chat's is the one it is beside. */
const WORKFLOW = 'coalesce((select p.id from chats p where p.id = c.parent), c.id)'
const FOREVER = Number.MAX_SAFE_INTEGER

type Wait = { from: number; to: number | null }

/** How long of a turn some request waited: those that waited at the same time count once. */
function waitedIn(waits: readonly Wait[], start: number, end: number): number {
  let waited = 0
  let counted = start
  for (const { from, to } of waits) {
    const until = Math.min(end, to ?? end)
    waited += Math.max(0, until - Math.max(counted, from))
    counted = Math.max(counted, until)
  }
  return waited
}

function sumsOf(row: Row): UsageSums {
  return { turns: Number(row.turns ?? 0), durationMs: Number(row.duration_ms ?? 0), outputTokens: Number(row.output_tokens ?? 0) }
}

/** Where a chat's work stands at the gate: waiting for the person, accepted (merged), sent back, or presented again. */
export type WorkState = 'open' | 'accepted' | 'returned' | 'superseded'

/** A pull request as the gate keeps it. */
export type WorkPull = { number: number; url: string; title: string }

/**
 * Work a chat's Claude put to the person to accept (`work_ready`): its branch at the commit presented (`head`), the
 * commit it starts from on the branch it goes into (`base`), and its pull request. `map` says whether the map compared the
 * two yet; `merged` is the commit accepting made.
 */
export type WorkRecord = {
  id: string
  chatId: string
  projectPath: string
  state: WorkState
  title: string
  branch: string
  /** The branch it goes into: the pull request's base, as `main`. */
  into: string
  remote: string
  base: string
  head: string
  pull: WorkPull
  map: 'pending' | 'done'
  merged: string | null
  at: number
}

/** One run of `schematic scan` on a project. */
export type ScanRun = {
  startedAt: number
  /** null while it runs. */
  finishedAt: number | null
  /** null while it runs; false when it failed or was stopped. */
  ok: boolean | null
  /** What it said last, up to a few hundred lines. */
  output: string[]
}

/** A project's map: how it is scanned, and its last scan. */
export type MapRecord = {
  projectPath: string
  /** What `schematic scan` is given as `--package`; none lets schematic find the packages. */
  packages: string[]
  lastScan: ScanRun | null
}

type Row = Record<string, string | number | null>

function chatOf(row: Row): ChatRecord {
  return {
    id: String(row.id),
    projectPath: String(row.project_path),
    title: String(row.title),
    sessionId: String(row.session_id),
    launched: row.launched === 1,
    model: row.model === null ? null : String(row.model),
    effort: row.effort === null || row.effort === undefined ? null : String(row.effort),
    auto: row.auto === 1,
    permissionMode: row.permission_mode === null ? null : String(row.permission_mode),
    secret: String(row.secret),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastText: String(row.last_text),
    archived: row.archived === 1,
    verbose: row.verbose === 1,
    worktree: row.worktree === null || row.worktree === undefined ? null : String(row.worktree),
    branch: row.branch === null || row.branch === undefined ? null : String(row.branch),
    base: row.base === null || row.base === undefined ? null : String(row.base),
    baseChosen: row.base_chosen !== 0,
    parent: row.parent === null || row.parent === undefined ? null : String(row.parent),
    forkSession: row.fork_session === null || row.fork_session === undefined ? null : String(row.fork_session),
    forkPoint: row.fork_point === null || row.fork_point === undefined ? null : String(row.fork_point),
  }
}

function eventOf(row: Row): ChatEvent {
  return {
    seq: Number(row.seq),
    chatId: String(row.chat_id),
    at: Number(row.at),
    type: String(row.type),
    data: JSON.parse(String(row.data)) as Record<string, unknown>,
  }
}

function workOf(row: Row): WorkRecord {
  const data = JSON.parse(String(row.data)) as Omit<WorkRecord, 'id' | 'chatId' | 'state' | 'at'>
  return { ...data, id: String(row.id), chatId: String(row.chat_id), state: String(row.state) as WorkState, at: Number(row.at) }
}

const COLUMNS: Record<keyof Omit<ChatRecord, 'id'>, string> = {
  projectPath: 'project_path',
  title: 'title',
  sessionId: 'session_id',
  launched: 'launched',
  model: 'model',
  effort: 'effort',
  auto: 'auto',
  permissionMode: 'permission_mode',
  secret: 'secret',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  lastText: 'last_text',
  archived: 'archived',
  verbose: 'verbose',
  worktree: 'worktree',
  branch: 'branch',
  base: 'base',
  baseChosen: 'base_chosen',
  parent: 'parent',
  forkSession: 'fork_session',
  forkPoint: 'fork_point',
}

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === null || typeof value === 'string' || typeof value === 'number') return value
  throw new TypeError(`not a column value: ${String(value)}`)
}

export class Store {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('pragma journal_mode = wal; pragma foreign_keys = on;')
    this.db.exec(SCHEMA)
    // Columns added since the first release.
    const columns = new Set((this.db.prepare('pragma table_info(chats)').all() as Row[]).map((row) => String(row.name)))
    if (!columns.has('effort')) this.db.exec('alter table chats add column effort text')
    if (!columns.has('verbose')) this.db.exec('alter table chats add column verbose integer not null default 0')
    if (!columns.has('worktree')) this.db.exec('alter table chats add column worktree text')
    if (!columns.has('branch')) this.db.exec('alter table chats add column branch text')
    // Chats from before workflows chose their base build on the remote's default branch, as chosen.
    if (!columns.has('base')) this.db.exec('alter table chats add column base text')
    if (!columns.has('base_chosen')) this.db.exec('alter table chats add column base_chosen integer not null default 1')
    if (!columns.has('auto')) this.db.exec('alter table chats add column auto integer not null default 0')
    for (const column of ['parent', 'fork_session', 'fork_point']) if (!columns.has(column)) this.db.exec(`alter table chats add column ${column} text`)
    this.db.exec('create index if not exists chats_parent on chats (parent, created_at)')
    // Turns kept before a subagent's were told apart, and their waiting: their events say whose they were, and the requests.
    if (!(this.db.prepare('pragma table_info(turns)').all() as Row[]).some((row) => row.name === 'agent')) {
      this.db.exec(`begin;
        alter table turns add column agent integer not null default 0;
        alter table turns add column waited_ms integer not null default 0;
        update turns set agent = 1 where (chat_id, turn_id) in (
          select chat_id, json_extract(data, '$.turnId') from events where type = 'turn.end' and json_extract(data, '$.agentId') is not null);`)
      const set = this.db.prepare('update turns set waited_ms = ? where chat_id = ? and turn_id = ?')
      const asked = this.db.prepare(`select distinct chat_id from events where type = 'permission.ask'`).all() as Row[]
      for (const { chat_id: chatId } of asked) {
        const waits = this.waitsOf(String(chatId))
        const turns = this.db.prepare('select turn_id, at, duration_ms from turns where chat_id = ? and agent = 0').all(chatId ?? null) as Row[]
        for (const turn of turns) set.run(waitedIn(waits, Number(turn.at) - Number(turn.duration_ms), Number(turn.at)), chatId ?? null, turn.turn_id ?? null)
      }
      this.db.exec('commit')
    }
  }

  close(): void {
    this.db.close()
  }

  createChat(chat: ChatRecord): void {
    this.db
      .prepare(
        `insert into chats (id, project_path, title, session_id, launched, model, effort, permission_mode, secret,
           created_at, updated_at, last_text, archived, verbose, worktree, branch, base, base_chosen,
           parent, fork_session, fork_point, auto)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        chat.id,
        chat.projectPath,
        chat.title,
        chat.sessionId,
        chat.launched ? 1 : 0,
        chat.model,
        chat.effort,
        chat.permissionMode,
        chat.secret,
        chat.createdAt,
        chat.updatedAt,
        chat.lastText,
        chat.archived ? 1 : 0,
        chat.verbose ? 1 : 0,
        chat.worktree,
        chat.branch,
        chat.base,
        chat.baseChosen ? 1 : 0,
        chat.parent,
        chat.forkSession,
        chat.forkPoint,
        chat.auto ? 1 : 0,
      )
  }

  chat(id: string): ChatRecord | undefined {
    const row = this.db.prepare('select * from chats where id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : chatOf(row)
  }

  /** The workflows, the latest used first; their side chats too with `sides`. */
  chats(options: { projectPath?: string; archived?: boolean; sides?: boolean } = {}): ChatRecord[] {
    const archived = options.archived ? 1 : 0
    const which = options.sides ? '' : ' and parent is null'
    const rows =
      options.projectPath === undefined
        ? this.db.prepare(`select * from chats where archived = ?${which} order by updated_at desc`).all(archived)
        : this.db
            .prepare(`select * from chats where project_path = ? and archived = ?${which} order by updated_at desc`)
            .all(options.projectPath, archived)
    return (rows as Row[]).map(chatOf)
  }

  /** A workflow's side chats, open and closed (archived), in the order they were branched off. */
  sides(parent: string): ChatRecord[] {
    return (this.db.prepare('select * from chats where parent = ? order by created_at, rowid').all(parent) as Row[]).map(chatOf)
  }

  /** Takes a chat away with everything kept of it: its events, turns and work. */
  removeChat(id: string): void {
    this.together(() => {
      for (const table of ['events', 'turns', 'works']) this.db.prepare(`delete from ${table} where chat_id = ?`).run(id)
      this.db.prepare('delete from chats where id = ?').run(id)
    })
  }

  /** Whether a chat has an event of this type. */
  hasEvent(chatId: string, type: string): boolean {
    return this.db.prepare('select 1 from events where chat_id = ? and type = ? limit 1').get(chatId, type) !== undefined
  }

  updateChat(id: string, patch: Partial<Omit<ChatRecord, 'id'>>): void {
    const entries = Object.entries(patch) as [keyof typeof COLUMNS, unknown][]
    if (entries.length === 0) return
    const sets = entries.map(([key]) => `${COLUMNS[key]} = ?`).join(', ')
    this.db.prepare(`update chats set ${sets} where id = ?`).run(...entries.map(([, value]) => sqlValue(value)), id)
  }

  addEvent(chatId: string, type: string, data: Record<string, unknown>, at = Date.now()): ChatEvent {
    const row = this.db
      .prepare('insert into events (chat_id, at, type, data) values (?, ?, ?, ?) returning seq')
      .get(chatId, at, type, JSON.stringify(data)) as { seq: number }
    return { seq: row.seq, chatId, at, type, data }
  }

  /**
   * Gives a side chat what its main chat's conversation holds after the turn that ended at `after`: a detour moved out.
   * Where side chats branched off a turn that stays is the main chat's to tell. An event keeps its `seq`, which is the
   * same count for every chat, so each conversation stays in order.
   */
  moveEvents(from: string, to: string, after: number): void {
    this.db
      .prepare(`update events set chat_id = ? where chat_id = ? and seq > ? and not (type = 'side' and json_extract(data, '$.turn') <= ?)`)
      .run(to, from, after, after)
  }

  /** Does all of `work` or, where it throws, none of it. */
  together(work: () => void): void {
    this.db.exec('begin')
    try {
      work()
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

  /** The permission requests asked and never answered, closed or expired, oldest first. */
  unsettledAsks(): { chatId: string; askId: string }[] {
    const rows = this.db
      .prepare(
        `select chat_id, json_extract(data, '$.askId') as ask_id from events where type = 'permission.ask'
           and json_extract(data, '$.askId') not in (
             select json_extract(data, '$.askId') from events
             where type in ('permission.answer', 'permission.closed', 'permission.expired')
               and json_extract(data, '$.askId') is not null)
         order by seq`,
      )
      .all() as { chat_id: string; ask_id: string | null }[]
    return rows.filter((row) => row.ask_id !== null).map((row) => ({ chatId: String(row.chat_id), askId: String(row.ask_id) }))
  }

  /** A chat's events after `after`, oldest first; with `last`, only the newest `last` of them. */
  events(chatId: string, after = 0, last?: number): ChatEvent[] {
    const rows = (
      last === undefined
        ? this.db.prepare('select * from events where chat_id = ? and seq > ? order by seq').all(chatId, after)
        : this.db
            .prepare('select * from (select * from events where chat_id = ? and seq > ? order by seq desc limit ?) order by seq')
            .all(chatId, after, last)
    ) as Row[]
    return rows.map(eventOf)
  }

  /** A chat's events of these types after `after`, oldest first. */
  eventsOf(chatId: string, types: readonly string[], after = 0): ChatEvent[] {
    const rows = this.db
      .prepare(`select * from events where chat_id = ? and seq > ? and type in (${types.map(() => '?').join(', ')}) order by seq`)
      .all(chatId, after, ...types) as Row[]
    return rows.map(eventOf)
  }

  /** The main loop's last turn in a chat, and how it ended; none before its first. A subagent's are not it. */
  lastTurn(chatId: string): LastTurn | undefined {
    const row = this.db
      .prepare(
        `select seq, at, type, json_extract(data, '$.reason') as reason, json_extract(data, '$.waits') as waits from events
         where chat_id = ? and type in ('turn.start', 'turn.end') and json_extract(data, '$.agentId') is null order by seq desc limit 1`,
      )
      .get(chatId) as Row | undefined
    if (row === undefined) return undefined
    const ended = row.type === 'turn.end' ? String(row.reason ?? 'answer') : null
    const waits: unknown = row.waits === null ? [] : JSON.parse(String(row.waits))
    return { seq: Number(row.seq), at: Number(row.at), ended, waits: Array.isArray(waits) ? waits.filter((line): line is string => typeof line === 'string') : [] }
  }

  /** Whether a chat's work was accepted and no message came after: Claude Code's word of a background task is none. */
  acceptedLast(chatId: string): boolean {
    const row = this.db
      .prepare(
        `select type from events where chat_id = ? and (type = 'work.accepted' or (type = 'prompt'
           and coalesce(json_extract(data, '$.origin.kind'), '') <> 'task-notification')) order by seq desc limit 1`,
      )
      .get(chatId) as Row | undefined
    return row?.type === 'work.accepted'
  }

  /** When a chat's requests waited for the person, oldest first: from each asked to what settled it (null: nothing yet). */
  private waitsOf(chatId: string): Wait[] {
    const waits = new Map<unknown, Wait>()
    for (const { type, at, data } of this.eventsOf(chatId, ['permission.ask', 'permission.answer', 'permission.closed', 'permission.expired'])) {
      const wait = waits.get(data.askId)
      if (type === 'permission.ask') waits.set(data.askId, { from: at, to: null })
      else if (wait !== undefined) wait.to ??= at
    }
    return [...waits.values()]
  }

  addTurn(turn: TurnUsage): void {
    const waited = turn.agent ? 0 : waitedIn(this.waitsOf(turn.chatId), turn.at - turn.durationMs, turn.at)
    this.db
      .prepare(
        `insert or replace into turns (chat_id, turn_id, at, model, input_tokens, output_tokens, cache_read_tokens,
           cache_creation_tokens, duration_ms, agent, waited_ms) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        turn.chatId,
        turn.turnId,
        turn.at,
        turn.model,
        turn.inputTokens,
        turn.outputTokens,
        turn.cacheReadTokens,
        turn.cacheCreationTokens,
        turn.durationMs,
        turn.agent ? 1 : 0,
        waited,
      )
  }

  /** The turns since `since`, of one project or all: by day, project and model. */
  usageByDay(since: number, projectPath: string | null = null): UsageDay[] {
    const rows = this.db
      .prepare(
        `select date(t.at / 1000, 'unixepoch', 'localtime') as day, c.project_path as project_path, t.model as model, ${SUMS},
           sum(t.input_tokens) as input_tokens, sum(t.cache_read_tokens) as cache_read_tokens,
           sum(t.cache_creation_tokens) as cache_creation_tokens, sum(t.agent) as agent_turns,
           sum(iif(t.agent, t.output_tokens, 0)) as agent_output_tokens
         from ${TURNS} group by day, c.project_path, t.model order by day`,
      )
      .all({ since, until: FOREVER, project: projectPath }) as Row[]
    return rows.map((row) => ({
      day: String(row.day),
      projectPath: String(row.project_path),
      model: String(row.model),
      ...sumsOf(row),
      inputTokens: Number(row.input_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheCreationTokens: Number(row.cache_creation_tokens),
      agentTurns: Number(row.agent_turns),
      agentOutputTokens: Number(row.agent_output_tokens),
    }))
  }

  /** The same turns by the hour of the week they started in. */
  usageByHour(since: number, projectPath: string | null = null): UsageHour[] {
    const start = `(t.at - t.duration_ms) / 1000, 'unixepoch', 'localtime'`
    const rows = this.db
      .prepare(
        `select cast(strftime('%w', ${start}) as integer) as weekday, cast(strftime('%H', ${start}) as integer) as hour, ${SUMS}
         from ${TURNS} group by weekday, hour order by weekday, hour`,
      )
      .all({ since, until: FOREVER, project: projectPath }) as Row[]
    return rows.map((row) => ({ weekday: Number(row.weekday), hour: Number(row.hour), ...sumsOf(row) }))
  }

  /** The workflows that took the most: the first `count` by each of the sums, so the page can order them by any. */
  usageByWorkflow(since: number, projectPath: string | null = null, count = 10): UsageWorkflow[] {
    const rows = this.db
      .prepare(
        `select w.id as id, w.title as title, w.project_path as project_path, ${SUMS}
         from ${TURNS} join chats w on w.id = ${WORKFLOW} group by w.id`,
      )
      .all({ since, until: FOREVER, project: projectPath }) as Row[]
    const all = rows.map((row) => ({ id: String(row.id), title: String(row.title), projectPath: String(row.project_path), ...sumsOf(row) }))
    const most = (by: keyof UsageSums) => all.toSorted((a, b) => b[by] - a[by]).slice(0, count)
    return [...new Set([...most('outputTokens'), ...most('turns'), ...most('durationMs')])]
  }

  /** What the turns from `since` up to `until` add up to, with the work accepted then. */
  usageTotals(since: number, until: number, projectPath: string | null = null): UsageTotals {
    const during = { since, until, project: projectPath }
    const row = this.db.prepare(`select ${SUMS}, sum(t.waited_ms) as waited_ms, count(distinct ${WORKFLOW}) as workflows from ${TURNS}`).get(during) as Row
    const accepted = this.db
      .prepare(
        `select count(*) as n from works w join chats c on c.id = w.chat_id
         where w.state = 'accepted' and w.at >= :since and w.at < :until and (:project is null or c.project_path = :project)`,
      )
      .get(during) as Row
    return { ...sumsOf(row), waitedMs: Number(row.waited_ms ?? 0), workflows: Number(row.workflows), accepted: Number(accepted.n) }
  }

  /** The projects with turns since `since`. */
  usageProjects(since: number): string[] {
    const rows = this.db.prepare(`select distinct c.project_path as path from ${TURNS} order by path`).all({ since, until: FOREVER, project: null }) as Row[]
    return rows.map((row) => String(row.path))
  }

  /** When the first turn kept ended; null without any. */
  firstTurnAt(): number | null {
    const at = (this.db.prepare('select min(at) as at from turns').get() as Row).at
    return at === null ? null : Number(at)
  }

  /** The devices that get notifications: each browser's push subscription. */
  pushSubscriptions(): { endpoint: string; keys: { p256dh: string; auth: string } }[] {
    const rows = this.db.prepare('select endpoint, p256dh, auth from push_subscriptions order by created_at').all() as Row[]
    return rows.map((row) => ({ endpoint: String(row.endpoint), keys: { p256dh: String(row.p256dh), auth: String(row.auth) } }))
  }

  addPushSubscription(device: { endpoint: string; keys: { p256dh: string; auth: string } }, at = Date.now()): void {
    this.db
      .prepare(
        `insert into push_subscriptions (endpoint, p256dh, auth, created_at) values (?, ?, ?, ?)
           on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run(device.endpoint, device.keys.p256dh, device.keys.auth, at)
  }

  removePushSubscription(endpoint: string): void {
    this.db.prepare('delete from push_subscriptions where endpoint = ?').run(endpoint)
  }

  /** Keeps an image a tool result held; the same bytes again are kept once. */
  addImage(image: Image, at = Date.now()): void {
    this.db
      .prepare('insert or ignore into images (id, type, width, height, bytes, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(image.id, image.type, image.width, image.height, image.bytes, at)
  }

  image(id: string): Image | undefined {
    const row = this.db.prepare('select id, type, width, height, bytes from images where id = ?').get(id) as
      | { id: string; type: string; width: number; height: number; bytes: Uint8Array }
      | undefined
    if (row === undefined) return undefined
    return { id: row.id, type: row.type as ImageType, width: row.width, height: row.height, bytes: Buffer.from(row.bytes) }
  }

  map(projectPath: string): MapRecord {
    const row = this.db.prepare('select * from maps where project_path = ?').get(projectPath) as Row | undefined
    return {
      projectPath,
      packages: row === undefined ? [] : (JSON.parse(String(row.packages)) as string[]),
      lastScan: row?.last_scan == null ? null : (JSON.parse(String(row.last_scan)) as ScanRun),
    }
  }

  saveMap(map: MapRecord): void {
    this.db
      .prepare('insert or replace into maps (project_path, packages, last_scan) values (?, ?, ?)')
      .run(map.projectPath, JSON.stringify(map.packages), map.lastScan === null ? null : JSON.stringify(map.lastScan))
  }

  /** Scans that were running when the hub last stopped, ended as failed: their processes went with it. */
  endInterruptedScans(at: number): void {
    for (const row of this.db.prepare('select * from maps where last_scan is not null').all() as Row[]) {
      const scan = JSON.parse(String(row.last_scan)) as ScanRun
      if (scan.finishedAt !== null) continue
      const ended: ScanRun = { ...scan, finishedAt: at, ok: false, output: [...scan.output, 'stopped: the hub restarted'] }
      this.db.prepare('update maps set last_scan = ? where project_path = ?').run(JSON.stringify(ended), String(row.project_path))
    }
  }

  addWork(work: WorkRecord): void {
    const { id, chatId, state, at, ...data } = work
    this.db.prepare('insert into works (id, chat_id, state, at, data) values (?, ?, ?, ?, ?)').run(id, chatId, state, at, JSON.stringify(data))
  }

  work(id: string): WorkRecord | undefined {
    const row = this.db.prepare('select * from works where id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : workOf(row)
  }

  /** The work of a chat waiting for the person, the newest: there is one at most. */
  openWork(chatId: string): WorkRecord | undefined {
    const row = this.db.prepare(`select * from works where chat_id = ? and state = 'open' order by at desc limit 1`).get(chatId) as Row | undefined
    return row === undefined ? undefined : workOf(row)
  }

  /** Every work waiting for the person, in any chat. */
  openWorks(): WorkRecord[] {
    return (this.db.prepare(`select * from works where state = 'open' order by at`).all() as Row[]).map(workOf)
  }

  updateWork(id: string, patch: Partial<Omit<WorkRecord, 'id' | 'chatId'>>): void {
    const work = this.work(id)
    if (work === undefined) return
    const { id: _id, chatId: _chatId, state, at, ...data } = { ...work, ...patch }
    this.db.prepare('update works set state = ?, at = ?, data = ? where id = ?').run(state, at, JSON.stringify(data), id)
  }

  /** How often Claude used each skill, and when last, as its calls name them. */
  skillUses(): { skill: string; count: number; last: number }[] {
    return this.db
      .prepare(
        `select json_extract(data, '$.input.skill') as skill, count(*) as count, max(at) as last from events
         where type = 'tool' and instr(data, '"tool":"Skill"') > 0 and json_type(data, '$.input.skill') = 'text' group by skill`,
      )
      .all() as { skill: string; count: number; last: number }[]
  }

  get(key: string): string | undefined {
    const row = this.db.prepare('select value from kv where key = ?').get(key) as { value: string } | undefined
    return row?.value
  }

  set(key: string, value: string): void {
    this.db.prepare('insert or replace into kv (key, value) values (?, ?)').run(key, value)
  }

  unset(key: string): void {
    this.db.prepare('delete from kv where key = ?').run(key)
  }
}
