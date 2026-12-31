import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { type Chats, type Command, REFUSED } from './chats.ts'
import { projectId } from './projects.ts'
import type { Store } from './store.ts'

/**
 * The moments skills are for, as the Skills page groups them, in its order. `means` is what the model that sorts them
 * is told. `other` is what is no skill: a command that sets something or opens something in the terminal.
 */
export const SKILL_GROUPS = [
  { id: 'before', label: 'Before you build', means: 'thinking first: researching, exploring, planning, choosing an approach or a design' },
  { id: 'build', label: 'While you build', means: 'making or changing software: writing code, running or driving the app, using an API or a tool while coding' },
  { id: 'check', label: 'Checking the work', means: 'finding out whether work is right: review, tests, security, debugging, cleaning up code that is done' },
  { id: 'ship', label: 'Shipping it', means: 'commits, pull requests, releases, deploys, and watching over them or over running work' },
  { id: 'make', label: 'Documents, pictures and the web', means: 'making or reading things that are not code: documents, spreadsheets, slides, PDFs, charts, web pages to share, browsing, mail' },
  { id: 'setup', label: 'Setting up Claude', means: 'Claude works on its own setup: it writes or checks its settings, skills, plugins, hooks or schedules for the person' },
  { id: 'other', label: 'Other commands', means: 'no work of Claude: it opens a menu, a panel or a file, shows a list or a status, flips a setting, connects an account, or manages the session or the terminal' },
] as const
export type SkillGroup = (typeof SKILL_GROUPS)[number]['id']

/** Where a skill comes from: Claude Code itself, the person's claude.ai account, their own files, a plugin, a project, an MCP server. */
export type SkillOrigin = 'claude' | 'account' | 'yours' | 'plugin' | 'project' | 'server'

/** A skill as a session last listed it. */
type Listed = { name: string; description: string; from: SkillOrigin; plugin?: string }

/** What a model said of a skill: when to use it. None where it gave nothing usable: it is asked again a day later. */
type Kept = { hash: string; at: number; line: Line | null }
export type Line = { group: SkillGroup; when: string; example: string | null }

/** Something to write a line for: a skill the person has (by its name), a plugin they could add (`plugin:<id>`) or a repository (`repo:<owner/name>`). */
export type Subject = { key: string; name: string; description: string }

export type SkillView = {
  name: string
  /** Its moment; null while no line is written for it. */
  group: SkillGroup | null
  /** When to use it: the model's line, else the first sentence of its own description. */
  when: string
  /** What to type, where the model gave an example. */
  example: string | null
  description: string
  from: SkillOrigin
  /** The plugin it comes with, or the project it is of. */
  plugin: string | null
  project: { id: string; name: string } | null
  uses: number
  lastUsed: number | null
}

export type SkillsView = {
  groups: { id: SkillGroup; label: string }[]
  skills: SkillView[]
  /** When a workflow's claude last said which it has; null before any did. */
  listedAt: number | null
  /** Lines are being written now: the page looks again in a moment. */
  writing: boolean
}

const HAVE = 'skills.have'
const PROJECTS = 'skills.projects'
const LINES = 'skills.lines'
const TYPED = 'skills.typed'

/** How many skills one request to the model names. */
const BATCH = 25
/** The most of a description the model reads: what a skill is for stands first in it. */
const DESCRIPTION_SENT = 500
/** A line is written again at most once a day: some descriptions say how things stand (`currently Opus 5.6`). */
const AGAIN_MS = 24 * 60 * 60 * 1000
/** A request nobody answered in this time is lost: its chat stopped, say. */
const LOST_MS = 3 * 60 * 1000
/** After a request the model did not answer, none is made for this long. */
const REST_MS = 10 * 60 * 1000
/** A chat that let a request get lost is not asked again for this long. */
const SILENT_MS = 60 * 60 * 1000
/** Opening the page asks a running claude for its commands again, at most this often. */
const RELIST_MS = 30 * 1000
const WHEN_LIMIT = 160
const EXAMPLE_LIMIT = 120

function hashOf(subject: Subject): string {
  return createHash('sha256').update(`${subject.name}\0${subject.description}`).digest('hex').slice(0, 16)
}

/** One line of plain text, without the quotes or backticks a model may put round it; null when empty or too long. */
function plain(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null
  const line = value
    .replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
    .replace(/^["'“”`]+|["'“”`]+$/g, '')
    .trim()
  return line === '' || line.length > limit ? null : line
}

/** A line as the page says it, under its "what to use when": the situation, without the "Use it when" each starts with. */
function situation(line: string): string {
  const said = line.replace(/^use (?:it|this) (?:when|if) /i, '')
  return said.charAt(0).toUpperCase() + said.slice(1)
}

/** The first sentence of a description, cut at a word near `limit`: what a row says until its line is written. */
export function firstSentence(description: string, limit = 140): string {
  const text = description.replaceAll(/\s+/g, ' ').trim()
  const sentence = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text
  if (sentence.length <= limit) return sentence
  const cut = sentence.slice(0, limit)
  const space = cut.lastIndexOf(' ')
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`
}

/** A skill's name without the plugin or the account it comes with: `anthropic-skills:pdf` is `pdf`. */
function bare(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1)
}

/**
 * The lines in a model's answer about `asked`, by their place in it: only of what was asked, in a group there is, as
 * one short line of plain text, and with an example only where it types that skill.
 */
export function readLines(text: string, asked: readonly Subject[]): Map<string, Line> {
  const found = new Map<string, Line>()
  let answer: unknown
  try {
    answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
  } catch {
    return found
  }
  const lines = (answer as { lines?: unknown } | null)?.lines
  if (!Array.isArray(lines)) return found
  for (const line of lines as ({ n?: unknown; group?: unknown; when?: unknown; example?: unknown } | null)[]) {
    const subject = typeof line?.n === 'number' ? asked[line.n - 1] : undefined
    const group = SKILL_GROUPS.find((known) => known.id === line?.group)?.id
    const when = plain(line?.when, WHEN_LIMIT)
    if (subject === undefined || group === undefined || when === null) continue
    const example = plain(line?.example, EXAMPLE_LIMIT)
    const types = example !== null && (example === `/${subject.name}` || example.startsWith(`/${subject.name} `))
    found.set(subject.key, { group, when: situation(when), example: types ? example : null })
  }
  return found
}

/**
 * What to use when: the skills each workflow's claude says it has, with a plain line for each that says when a person
 * would use it. Nobody keeps it up: a session lists its commands as it connects, a small model writes the lines of
 * those that are new or changed (through that session's own client, as workflows are named), and what is gone from the
 * list is gone from here.
 */
export class Skills {
  private readonly store: Store
  private readonly chats: Chats
  private readonly claudeDir: string
  /** The request under way: at most one, in one chat. */
  private pending: { ask: string; subjects: Subject[]; at: number; chatId: string } | null = null
  /**
   * The chats that never answered one, by when: a session from before schematic could ask this knows nothing of it.
   * Another is asked instead, and these again after `SILENT_MS`: they may have started anew by then.
   */
  private readonly silent = new Map<string, number>()
  private restUntil = 0
  private relistedAt = 0
  /** What the person could add (`plugins.ts`, `popular.ts`), by who named it: written after the lines of what they have. */
  private readonly more = new Map<string, readonly Subject[]>()

  constructor(store: Store, chats: Chats, claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')) {
    this.store = store
    this.chats = chats
    this.claudeDir = claudeDir
  }

  /** Hears each chat's commands, the model's lines, and the commands the person sends. */
  follow(): void {
    this.chats.on('commands', (chatId, list) => {
      this.listed(chatId, list)
      // A new session is a new try, whatever the last one came to.
      this.restUntil = 0
      this.write(chatId)
    })
    this.chats.on('lines', (chatId, { ask, text }) => this.written(chatId, ask, text))
    this.chats.on('typed', (name) => this.typed(name))
  }

  view(): SkillsView {
    if (Date.now() - this.relistedAt > RELIST_MS && this.chats.relist()) this.relistedAt = Date.now()
    this.write()
    const have = this.have()
    const lines = this.lines()
    const all: { skill: Listed; project: SkillView['project'] }[] = have.list.map((skill) => ({ skill, project: null }))
    for (const [path, list] of Object.entries(this.projects())) {
      for (const skill of list) all.push({ skill, project: { id: projectId(path), name: basename(path) } })
    }
    const uses = this.uses(all.map(({ skill }) => skill.name))
    return {
      groups: SKILL_GROUPS.map(({ id, label }) => ({ id, label })),
      skills: all.map(({ skill, project }) => {
        const line = lines[skill.name]?.line ?? null
        const used = uses.get(skill.name)
        return {
          name: skill.name,
          group: line?.group ?? null,
          when: line?.when ?? firstSentence(skill.description),
          example: line?.example ?? null,
          description: skill.description,
          from: skill.from,
          plugin: skill.plugin ?? null,
          project,
          uses: used?.count ?? 0,
          lastUsed: used?.last ?? null,
        }
      }),
      listedAt: have.at,
      writing: this.busy(),
    }
  }

  /**
   * A chat's commands as its message box lists them: each with its line where there is one, skills before the
   * terminal's own commands, and those used before first among them.
   */
  describe(list: readonly Command[]): (Command & { when?: string; group?: SkillGroup })[] {
    const lines = this.lines()
    const uses = this.uses(list.map((command) => command.name))
    const place = (command: Command) => (lines[command.name]?.line?.group === 'other' ? 2 : (uses.get(command.name)?.count ?? 0) > 0 ? 0 : 1)
    return list
      .map((command) => {
        const line = lines[command.name]?.line
        return line ? { ...command, when: line.when, group: line.group } : command
      })
      .sort((a, b) => place(a) - place(b))
  }

  /** Whether lines are being written now. */
  busy(): boolean {
    return this.pending !== null
  }

  /** The line written for something the person could add, if one is. */
  lineOf(key: string): Line | null {
    return this.lines()[key]?.line ?? null
  }

  /** What the person could add, for their lines to be written too, once they have looked at it. */
  also(of: 'plugins' | 'popular', subjects: readonly Subject[]): void {
    this.more.set(of, subjects)
    this.write()
  }

  /** A chat's claude says which commands it has: a project's own are kept with the project, the rest for all. */
  private listed(chatId: string, list: readonly Command[]): void {
    const chat = this.chats.get(chatId)
    const folders = [...new Set([chat.workdir, chat.projectPath])]
    const all = list
      .filter((command) => typeof command.name === 'string' && typeof command.description === 'string' && REFUSED[command.name] === undefined && !command.name.startsWith('__'))
      .map((command): Listed => ({
        name: command.name,
        description: command.description,
        from: this.origin(command, folders),
        ...(typeof command.plugin === 'string' ? { plugin: command.plugin } : {}),
      }))
    if (all.length === 0) return
    this.store.set(HAVE, JSON.stringify({ at: Date.now(), list: all.filter((skill) => skill.from !== 'project') }))
    const { [chat.projectPath]: _before, ...projects } = this.projects()
    const own = all.filter((skill) => skill.from === 'project')
    this.store.set(PROJECTS, JSON.stringify(own.length === 0 ? projects : { ...projects, [chat.projectPath]: own }))
  }

  /**
   * Where a command comes from. Claude Code says `user` of the person's own files, their account's and the project's
   * alike: the folders tell them apart, in the order it takes them itself (the person's before the project's).
   */
  private origin(command: Command, folders: readonly string[]): SkillOrigin {
    if (command.source === 'builtin') return 'claude'
    if (command.source === 'plugin') return 'plugin'
    if (command.source === 'mcp') return 'server'
    const name = bare(command.name)
    const at = (claude: string) => existsSync(join(claude, 'skills', name, 'SKILL.md')) || existsSync(join(claude, 'commands', `${name}.md`))
    if (!/^[\w.-]+$/.test(name)) return 'yours'
    if (at(this.claudeDir)) return 'yours'
    if (this.synced().has(name)) return 'account'
    return folders.some((folder) => at(join(folder, '.claude'))) ? 'project' : 'yours'
  }

  /** The skills Claude Code keeps from the person's claude.ai account, by name. */
  private synced(): Set<string> {
    const root = join(this.claudeDir, 'skills', 'synced')
    try {
      return new Set(
        readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) => readdirSync(join(root, entry.name))),
      )
    } catch {
      return new Set()
    }
  }

  /** What has no line, or one of another description, and may be asked about now. */
  private wanting(): Subject[] {
    const lines = this.lines()
    const now = Date.now()
    const have = [...this.have().list, ...Object.values(this.projects()).flat()].map((skill) => ({ key: skill.name, name: skill.name, description: skill.description }))
    const seen = new Set<string>()
    return [...have, ...[...this.more.values()].flat()].filter((subject) => {
      if (seen.has(subject.key)) return false
      seen.add(subject.key)
      const kept = lines[subject.key]
      if (kept === undefined) return true
      return (kept.line === null || kept.hash !== hashOf(subject)) && now - kept.at > AGAIN_MS
    })
  }

  /** Has a running claude's model write the next lines, unless it is at it or nothing wants one. */
  private write(chatId?: string): void {
    const now = Date.now()
    if (this.pending !== null) {
      if (now - this.pending.at < LOST_MS) return
      this.silent.set(this.pending.chatId, now)
      this.pending = null
    }
    if (now < this.restUntil) return
    const subjects = this.wanting().slice(0, BATCH)
    if (subjects.length === 0) return
    const ask = randomBytes(6).toString('base64url')
    for (const [id, at] of this.silent) if (now - at >= SILENT_MS) this.silent.delete(id)
    const asked = this.chats.askLines(
      {
        ask,
        groups: SKILL_GROUPS.map(({ id, means }) => ({ id, means })),
        // A command goes with its slash; a plugin has none, and is not typed.
        list: subjects.map(({ key, name, description }) => ({ name: key === name ? `/${name}` : name, description: description.slice(0, DESCRIPTION_SENT) })),
      },
      chatId,
      new Set(this.silent.keys()),
    )
    if (asked !== null) this.pending = { ask, subjects, at: now, chatId: asked }
  }

  /** The model's answer: its lines kept, and the next asked for. What it left out is asked again a day later. */
  private written(chatId: string, ask: string, text: string | null): void {
    if (this.pending?.ask !== ask) return
    const { subjects } = this.pending
    this.pending = null
    const found = text === null ? new Map<string, Line>() : readLines(text, subjects)
    if (found.size === 0) {
      this.restUntil = Date.now() + REST_MS
      return
    }
    const lines = this.lines()
    const at = Date.now()
    for (const subject of subjects) {
      // A line there was stands where the new answer has none.
      lines[subject.key] = { hash: hashOf(subject), at, line: found.get(subject.key) ?? lines[subject.key]?.line ?? null }
    }
    this.store.set(LINES, JSON.stringify(lines))
    this.write(chatId)
  }

  /** A command the person sent from the app: the session's history does not say which were typed. */
  private typed(name: string): void {
    const known = [...this.have().list, ...Object.values(this.projects()).flat()].some((skill) => skill.name === name)
    if (!known) return
    const typed = this.read<Record<string, { count: number; last: number }>>(TYPED, {})
    typed[name] = { count: (typed[name]?.count ?? 0) + 1, last: Date.now() }
    this.store.set(TYPED, JSON.stringify(typed))
  }

  /** How often each of `names` was used, by Claude or by the person, and when last. */
  private uses(names: readonly string[]): Map<string, { count: number; last: number }> {
    const known = new Set(names)
    const uses = new Map<string, { count: number; last: number }>()
    const add = (name: string, count: number, last: number) => {
      // Claude may call a skill by its full name where the list has it short.
      const listed = known.has(name) ? name : known.has(bare(name)) ? bare(name) : null
      if (listed === null) return
      const before = uses.get(listed)
      uses.set(listed, { count: (before?.count ?? 0) + count, last: Math.max(before?.last ?? 0, last) })
    }
    for (const { skill, count, last } of this.store.skillUses()) add(skill, count, last)
    for (const [name, { count, last }] of Object.entries(this.read<Record<string, { count: number; last: number }>>(TYPED, {}))) add(name, count, last)
    return uses
  }

  private have(): { at: number | null; list: Listed[] } {
    return this.read(HAVE, { at: null, list: [] })
  }

  /** Each project's own skills, by its path. */
  private projects(): Record<string, Listed[]> {
    return this.read(PROJECTS, {})
  }

  private lines(): Record<string, Kept> {
    return this.read(LINES, {})
  }

  private read<T>(key: string, none: T): T {
    try {
      return JSON.parse(this.store.get(key) ?? 'null') ?? none
    } catch {
      return none
    }
  }
}
