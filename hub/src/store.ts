import { DatabaseSync } from 'node:sqlite'
import type { Image, ImageType } from './images.ts'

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
  /** The chain the chat is a step of (chains.ts): it works unattended while that runs. Null for any other chat. */
  chain: string | null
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
}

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
  chain text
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
create table if not exists chains (
  id text primary key,
  project_path text not null,
  chat_id text not null,
  state text not null,
  at integer not null,
  data text not null
);
create index if not exists chains_project on chains (project_path, at);
`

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

/**
 * Where a chain stands: drafted by Claude and waiting for the person to start it, running its steps, paused for the
 * person (by them, or because it could not go on: `reason`), done, stopped, or drafted again (`superseded`).
 */
export type ChainState = 'draft' | 'running' | 'paused' | 'done' | 'stopped' | 'superseded'

/**
 * Where a chain's step stands: not started, its workflow at work, its work presented and waiting on its pull request's
 * checks, accepted (merged into the chain's branch), or dropped with the chain stopped before it.
 */
export type ChainStepState = 'waiting' | 'working' | 'checking' | 'accepted' | 'dropped'

/** One step of a chain: a workflow of its own, started with its brief, whose work the chain accepts. */
export type ChainStep = {
  title: string
  brief: string
  /** The GitHub issue the step is, where it is one. */
  issue: number | null
  state: ChainStepState
  /** Its workflow, once started. */
  chatId: string | null
  /** The work it presented last, its pull request, and Claude's summary of it: what the steps after it are told. */
  workId: string | null
  pull: WorkPull | null
  summary: string | null
  /** Since when its work waits on its checks; how often it was nudged to go on, and sent back by the chain. */
  checkingSince: number | null
  nudges: number
  sentBack: number
}

/**
 * A chain of workflows: steps run one after another, each in a workflow of its own on `base` (the release branch), its
 * work accepted into it once its checks pass. Drafted by Claude in a workflow (`chatId`), started by the person.
 */
export type ChainRecord = {
  id: string
  projectPath: string
  chatId: string
  state: ChainState
  title: string
  goal: string
  base: string
  /** Why it is paused, or stopped, where it was not the person's own doing. */
  reason: string | null
  /** When it goes on by itself: waiting for the account's usage limit to reset. */
  wakeAt: number | null
  steps: ChainStep[]
  createdAt: number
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
    chain: row.chain === null || row.chain === undefined ? null : String(row.chain),
  }
}

function chainOf(row: Row): ChainRecord {
  const data = JSON.parse(String(row.data)) as Omit<ChainRecord, 'id' | 'projectPath' | 'chatId' | 'state' | 'at'>
  return { ...data, id: String(row.id), projectPath: String(row.project_path), chatId: String(row.chat_id), state: String(row.state) as ChainState, at: Number(row.at) }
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
  chain: 'chain',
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
    if (!columns.has('chain')) this.db.exec('alter table chats add column chain text')
  }

  close(): void {
    this.db.close()
  }

  createChat(chat: ChatRecord): void {
    this.db
      .prepare(
        `insert into chats (id, project_path, title, session_id, launched, model, effort, permission_mode, secret,
           created_at, updated_at, last_text, archived, verbose, worktree, branch, base, base_chosen, chain)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        chat.chain,
      )
  }

  chat(id: string): ChatRecord | undefined {
    const row = this.db.prepare('select * from chats where id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : chatOf(row)
  }

  chats(options: { projectPath?: string; archived?: boolean } = {}): ChatRecord[] {
    const archived = options.archived ? 1 : 0
    const rows =
      options.projectPath === undefined
        ? this.db.prepare('select * from chats where archived = ? order by updated_at desc').all(archived)
        : this.db
            .prepare('select * from chats where project_path = ? and archived = ? order by updated_at desc')
            .all(options.projectPath, archived)
    return (rows as Row[]).map(chatOf)
  }

  /** Takes a chat away with everything kept of it: its events, turns and work. */
  removeChat(id: string): void {
    this.db.exec('begin')
    try {
      for (const table of ['events', 'turns', 'works']) this.db.prepare(`delete from ${table} where chat_id = ?`).run(id)
      this.db.prepare('delete from chats where id = ?').run(id)
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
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
    return rows.map((row) => ({
      seq: Number(row.seq),
      chatId: String(row.chat_id),
      at: Number(row.at),
      type: String(row.type),
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
    }))
  }

  addTurn(turn: TurnUsage): void {
    this.db
      .prepare(
        `insert or replace into turns (chat_id, turn_id, at, model, input_tokens, output_tokens, cache_read_tokens,
           cache_creation_tokens, duration_ms) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      )
  }

  /** Tokens and turns per day (local time) and project since `since`. */
  usageByDay(since: number): { day: string; projectPath: string; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }[] {
    const rows = this.db
      .prepare(
        `select date(t.at / 1000, 'unixepoch', 'localtime') as day, c.project_path as project_path, count(*) as turns,
           sum(t.input_tokens) as input_tokens, sum(t.output_tokens) as output_tokens,
           sum(t.cache_read_tokens) as cache_read_tokens, sum(t.cache_creation_tokens) as cache_creation_tokens
         from turns t join chats c on c.id = t.chat_id where t.at >= ? group by day, c.project_path order by day`,
      )
      .all(since) as Row[]
    return rows.map((row) => ({
      day: String(row.day),
      projectPath: String(row.project_path),
      turns: Number(row.turns),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheCreationTokens: Number(row.cache_creation_tokens),
    }))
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

  /** A chat's newest work, in whatever state. */
  latestWork(chatId: string): WorkRecord | undefined {
    const row = this.db.prepare('select * from works where chat_id = ? order by at desc limit 1').get(chatId) as Row | undefined
    return row === undefined ? undefined : workOf(row)
  }

  addChain(chain: ChainRecord): void {
    const { id, projectPath, chatId, state, at, ...data } = chain
    this.db.prepare('insert into chains (id, project_path, chat_id, state, at, data) values (?, ?, ?, ?, ?, ?)').run(id, projectPath, chatId, state, at, JSON.stringify(data))
  }

  chain(id: string): ChainRecord | undefined {
    const row = this.db.prepare('select * from chains where id = ?').get(id) as Row | undefined
    return row === undefined ? undefined : chainOf(row)
  }

  /** A project's chains, or every chain, newest first; those drafted again left out. */
  chains(projectPath?: string): ChainRecord[] {
    const rows =
      projectPath === undefined
        ? this.db.prepare(`select * from chains where state != 'superseded' order by at desc`).all()
        : this.db.prepare(`select * from chains where project_path = ? and state != 'superseded' order by at desc`).all(projectPath)
    return (rows as Row[]).map(chainOf)
  }

  /** The chains a chat planned, newest first, those drafted again included. */
  chainsPlannedIn(chatId: string): ChainRecord[] {
    const chains = (this.db.prepare('select * from chains where chat_id = ?').all(chatId) as Row[]).map(chainOf)
    return chains.sort((a, b) => b.createdAt - a.createdAt)
  }

  updateChain(id: string, patch: Partial<Omit<ChainRecord, 'id' | 'projectPath' | 'chatId'>>): ChainRecord | undefined {
    const chain = this.chain(id)
    if (chain === undefined) return undefined
    const next = { ...chain, ...patch, at: patch.at ?? Date.now() }
    const { id: _id, projectPath: _projectPath, chatId: _chatId, state, at, ...data } = next
    this.db.prepare('update chains set state = ?, at = ?, data = ? where id = ?').run(state, at, JSON.stringify(data), id)
    return next
  }

  get(key: string): string | undefined {
    const row = this.db.prepare('select value from kv where key = ?').get(key) as { value: string } | undefined
    return row?.value
  }

  set(key: string, value: string): void {
    this.db.prepare('insert or replace into kv (key, value) values (?, ?)').run(key, value)
  }
}
