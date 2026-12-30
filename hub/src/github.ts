import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { type Chats, UserError } from './chats.ts'
import { commandOf } from './command.ts'
import type { Config } from './config.ts'
import { githubRepo } from './projects.ts'
import type { Surface } from './surfaces.ts'

export type GitHubLabel = { name: string; color: string }
/** Where an item stands on a GitHub Project (v2): the project, its item there, and its Status. */
export type GitHubPlacement = { project: number; item: string; status: string | null }
export type GitHubItem = {
  number: number
  kind: 'issue' | 'pr'
  title: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  url: string
  author: string | null
  labels: GitHubLabel[]
  assignees: string[]
  milestone: number | null
  updatedAt: string
  projects: GitHubPlacement[]
}
export type GitHubMilestone = {
  number: number
  title: string
  state: 'open' | 'closed'
  dueOn: string | null
  description: string
  url: string
  /** Its issues and pull requests, open and done. */
  open: number
  closed: number
}
/** A GitHub Project (v2) this repository's items are on: its Status field orders the board's columns. */
export type GitHubProject = {
  id: string
  number: number
  title: string
  url: string
  closed: boolean
  statusField: string | null
  statuses: { id: string; name: string; color: string }[]
}
/** An issue of a milestone as a chain reads it: what it says, and the issues GitHub says block it. */
export type MilestoneIssue = {
  number: number
  title: string
  state: 'open' | 'closed'
  url: string
  labels: string[]
  body: string
  blockedBy: number[]
}
/** A milestone with its issues, open and closed, for a chain of its packages. */
export type MilestoneIssues = { number: number; title: string; description: string; state: 'open' | 'closed'; issues: MilestoneIssue[] }
/** A project's GitHub as the app shows it: its milestones, its open items and the recently done, its Projects. */
export type GitHubView = {
  enabled: boolean
  /** Why there is none: no GitHub repository, or gh not set up. */
  reason?: string
  repo: string | null
  url: string | null
  fetchedAt: number | null
  /** The last refresh failed: what gh said. What was fetched before stays. */
  error: string | null
  refreshing: boolean
  milestones: GitHubMilestone[]
  items: GitHubItem[]
  projects: GitHubProject[]
}
/** One issue or pull request in full, for its tab: what it says, its comments, and the items it links. */
export type GitHubDetail = {
  /** The item as the list has it: for one that is not among the open and recently closed read (a link to it). */
  item: GitHubItem
  number: number
  kind: 'issue' | 'pr'
  title: string
  body: string
  createdAt: string
  author: string | null
  stateReason: string | null
  comments: { author: string | null; body: string; createdAt: string; url: string }[]
  commentCount: number
  /** For an issue the pull requests that close it; for a pull request the issues it closes. */
  linked: { number: number; title: string; state: string; url: string }[]
  /** A pull request's branches and size. */
  head?: string
  base?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  reviewDecision?: string | null
}
export type GitHubEvent = { kind: 'github'; projectPath: string; github: GitHubView }

/** What the person has in sight on the GitHub surface, as the app last told the hub. */
export type GitHubSight = {
  view: 'milestones' | 'board' | 'issues'
  milestone: { number: number; title: string } | null
  project: { number: number; title: string } | null
  query: string
  selected: { number: number; title: string; kind: string; state: string } | null
  /** The items in sight, the first of them; `state` when it is not open (closed, merged). */
  visible: { number: number; title: string; state?: string }[]
  at: number
}
/** What a chat's Claude showed the person on the GitHub surface: a view, and the items lit there. */
export type GitHubShow = {
  chatId: string
  view: 'milestones' | 'board' | 'issues'
  milestone: number | null
  project: number | null
  /** The items lit, with their titles as they were. */
  lit: { number: number; title: string }[]
  /** Where, for the person: the board of “Shop”, the milestone “Checkout”, the issues and pull requests. */
  where: string
  note: string
  at: number
}

const VIEWS = ['milestones', 'board', 'issues'] as const
/** Refreshed once older than this while the surface is in sight. */
const IN_SIGHT_MS = 120_000
/** Opening the surface reads GitHub again once what it has is older than this. */
const FRESH_MS = 30_000
const OPEN_PAGES = 10
const SIGHT_ITEMS = 100
/** The most of a milestone's items a show names. */
const HOLDS_ITEMS = 30
const SHOWN_ITEMS = 40

const PROJECT = `id number title url closed field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name color } } }`
const PLACED = `projectItems(first: 5) { nodes { id project { ${PROJECT} } status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } }`
const COMMON = `number title state url updatedAt author { login } labels(first: 10) { nodes { name color } } assignees(first: 5) { nodes { login } } milestone { number } ${PLACED}`
const ISSUE = `fragment Issue on Issue { ${COMMON} }`
const PULL = `fragment Pull on PullRequest { ${COMMON} isDraft }`
const PAGE = 'pageInfo { hasNextPage endCursor }'

const REPOSITORY_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner url
    milestones(first: 100, states: [OPEN, CLOSED], orderBy: { field: DUE_DATE, direction: ASC }) {
      nodes {
        number title state dueOn description url
        openIssues: issues(states: OPEN) { totalCount }
        closedIssues: issues(states: CLOSED) { totalCount }
        openPulls: pullRequests(states: OPEN) { totalCount }
        closedPulls: pullRequests(states: [CLOSED, MERGED]) { totalCount }
      }
    }
    projectsV2(first: 20) { nodes { ${PROJECT} } }
  }
}`

const ITEMS_QUERY = `query($owner: String!, $name: String!, $issues: String, $pulls: String, $more: Boolean!) {
  repository(owner: $owner, name: $name) {
    openIssues: issues(first: 100, after: $issues, states: OPEN) { ${PAGE} nodes { ...Issue } }
    openPulls: pullRequests(first: 100, after: $pulls, states: OPEN) { ${PAGE} nodes { ...Pull } }
    closedIssues: issues(first: 50, states: CLOSED, orderBy: { field: UPDATED_AT, direction: DESC }) @skip(if: $more) { nodes { ...Issue } }
    closedPulls: pullRequests(first: 50, states: [CLOSED, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) @skip(if: $more) { nodes { ...Pull } }
  }
}
${ISSUE}
${PULL}`

const DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) {
      __typename
      ...Issue
      ...Pull
      ... on Issue {
        body createdAt stateReason
        comments(last: 30) { totalCount nodes { author { login } body createdAt url } }
        closedByPullRequestsReferences(first: 10) { nodes { number title state url } }
      }
      ... on PullRequest {
        body createdAt headRefName baseRefName additions deletions changedFiles reviewDecision
        comments(last: 30) { totalCount nodes { author { login } body createdAt url } }
        closingIssuesReferences(first: 10) { nodes { number title state url } }
      }
    }
  }
}
${ISSUE}
${PULL}`

/** A milestone's issues, the first 100; with the issues that block each, where this GitHub knows issue dependencies. */
const milestoneQuery = (blocked: boolean): string => `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    milestone(number: $number) {
      number title description state
      issues(first: 100, orderBy: { field: CREATED_AT, direction: ASC }) {
        nodes { number title state url body labels(first: 10) { nodes { name } }${blocked ? ' blockedBy(first: 20) { nodes { number } }' : ''} }
      }
    }
  }
}`

type Connection<T> = { nodes: T[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } }
type RawPlaced = { id: string; project: RawProject; status: { name?: string } | null }
type RawProject = { id: string; number: number; title: string; url: string; closed: boolean; field: { id?: string; options?: { id: string; name: string; color: string }[] } | null }
type RawItem = {
  number: number
  title: string
  state: string
  url: string
  updatedAt: string
  isDraft?: boolean
  author: { login: string } | null
  labels: Connection<GitHubLabel>
  assignees: Connection<{ login: string }>
  milestone: { number: number } | null
  projectItems: Connection<RawPlaced>
}

function project(raw: RawProject): GitHubProject {
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    closed: raw.closed,
    statusField: raw.field?.id ?? null,
    statuses: raw.field?.options ?? [],
  }
}

function item(raw: RawItem, kind: 'issue' | 'pr'): GitHubItem {
  return {
    number: raw.number,
    kind,
    title: raw.title,
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'OPEN' ? 'open' : 'closed',
    draft: raw.isDraft === true,
    url: raw.url,
    author: raw.author?.login ?? null,
    labels: raw.labels.nodes.map(({ name, color }) => ({ name, color })),
    assignees: raw.assignees.nodes.map((person) => person.login),
    milestone: raw.milestone?.number ?? null,
    updatedAt: raw.updatedAt,
    projects: raw.projectItems.nodes.map((placed) => ({ project: placed.project.number, item: placed.id, status: placed.status?.name ?? null })),
  }
}

/**
 * What the hub holds of a project's GitHub. `writes` counts the edits made: a read that began before the last of them
 * is dropped and made again, so an older read never undoes a change the person just saw.
 */
type Cached = { repo: string; view: GitHubView; running?: Promise<GitHubView>; writes: number; settle?: ReturnType<typeof setTimeout> }

/**
 * A change the person makes on the GitHub surface, one of a short list: an item's Status on a Project's board (null
 * for none), its milestone (null for none), open or closed. Nothing else is written.
 */
export type GitHubEdit = { project: number; status: string | null } | { milestone: number | null } | { state: 'open' | 'closed' }

/** A change as the app sends it, checked for its shape; `edit` checks it against what was read. */
export function readGitHubEdit(given: Record<string, unknown>): GitHubEdit {
  const keys = Object.keys(given).sort().join(',')
  if (keys === 'project,status') {
    if (!Number.isInteger(given.project)) throw new UserError('project is the number of a GitHub Project')
    if (given.status !== null && typeof given.status !== 'string') throw new UserError('status is the name of one, or null for none')
    return { project: given.project as number, status: given.status as string | null }
  }
  if (keys === 'milestone') {
    if (given.milestone !== null && !Number.isInteger(given.milestone)) throw new UserError('milestone is a number, or null for none')
    return { milestone: given.milestone as number | null }
  }
  if (keys === 'state') {
    if (given.state !== 'open' && given.state !== 'closed') throw new UserError('state is open or closed')
    return { state: given.state }
  }
  throw new UserError('a change is {project, status}, {milestone} or {state}')
}

const SET_STATUS = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } }
}`
const CLEAR_STATUS = `mutation($project: ID!, $item: ID!, $field: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { projectV2Item { id } }
}`
/** How long GitHub is given to settle after a change before it is read again. */
const SETTLE_MS = 1500

/**
 * A pull request as the gate needs it: where its branch is (`head`, a commit), what it goes into, whether it can be
 * merged and how its checks went. `merged` is the commit merging it made, once it is merged.
 */
export type PullState = {
  id: string
  number: number
  title: string
  url: string
  head: string
  into: string
  draft: boolean
  state: 'open' | 'closed' | 'merged'
  mergeable: 'yes' | 'conflicts' | 'unknown'
  checks: 'passing' | 'failing' | 'running' | 'none'
  merged: string | null
}

const PULL_FIELDS = `id number title url headRefOid baseRefName isDraft state mergeable mergeCommit { oid } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`
const PULL_FOR_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 5, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${PULL_FIELDS} } }
  }
}`
const PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PULL_FIELDS} } }
}`
/** What tells whether a repository checks its pull requests: workflows of GitHub Actions, or checks of any kind lately. */
const RUNS_CHECKS_QUERY = `query($owner: String!, $name: String!, $head: GitObjectID!, $into: String!, $headFlows: String!, $intoFlows: String!) {
  repository(owner: $owner, name: $name) {
    head: object(oid: $head) { ... on Commit { checkSuites(first: 1) { totalCount } } }
    into: ref(qualifiedName: $into) { target { ... on Commit { history(first: 10) { nodes { statusCheckRollup { state } } } } } }
    headFlows: object(expression: $headFlows) { __typename }
    intoFlows: object(expression: $intoFlows) { __typename }
  }
}`
const ISSUE_STATE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { state } }
}`
const READY_MUTATION = `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } } }`

type RawPull = {
  id: string
  number: number
  title: string
  url: string
  headRefOid: string
  baseRefName: string
  isDraft: boolean
  state: string
  mergeable: string
  mergeCommit: { oid: string } | null
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

/** What RUNS_CHECKS_QUERY answers: null for what GitHub does not have. */
type RawRunsChecks = {
  head: { checkSuites?: { totalCount: number } } | null
  into: { target: { history?: { nodes: { statusCheckRollup: { state: string } | null }[] } } | null } | null
  headFlows: object | null
  intoFlows: object | null
}

function pullState(raw: RawPull): PullState {
  const rollup = raw.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    head: raw.headRefOid,
    into: raw.baseRefName,
    draft: raw.isDraft,
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'OPEN' ? 'open' : 'closed',
    mergeable: raw.mergeable === 'MERGEABLE' ? 'yes' : raw.mergeable === 'CONFLICTING' ? 'conflicts' : 'unknown',
    checks: rollup === null ? 'none' : rollup === 'SUCCESS' ? 'passing' : rollup === 'FAILURE' || rollup === 'ERROR' ? 'failing' : 'running',
    merged: raw.mergeCommit?.oid ?? null,
  }
}

/**
 * Each project's GitHub, read with `gh` (the person's own login) and kept a while. It is read when the surface
 * opens, when asked, when a chat of the project ends a turn while the surface is in sight, and every two minutes while
 * it is. Webhooks cannot reach a hub on the tailnet. No avatar or other picture of GitHub's is fetched.
 */
/** A milestone's counts after an item changed: out of the old milestone or state, into the new. */
export function recount(milestones: readonly GitHubMilestone[], before: GitHubItem, after: GitHubItem): GitHubMilestone[] {
  const side = (item: GitHubItem) => (item.state === 'open' ? 'open' : 'closed')
  return milestones.map((milestone) => {
    let { open, closed } = milestone
    if (before.milestone === milestone.number) side(before) === 'open' ? open-- : closed--
    if (after.milestone === milestone.number) side(after) === 'open' ? open++ : closed++
    return open === milestone.open && closed === milestone.closed ? milestone : { ...milestone, open: Math.max(0, open), closed: Math.max(0, closed) }
  })
}

export class GitHub extends EventEmitter<{ github: [GitHubEvent] }> {
  private readonly config: Config
  private readonly cache = new Map<string, Cached>()
  private ticking: ReturnType<typeof setInterval> | undefined

  constructor(config: Config) {
    super()
    this.config = config
  }

  /**
   * Keeps what the person has in sight fresh (`inSight` says, by project): read again every so often, and when a chat
   * of the project ends a turn, since Claude may have changed GitHub with gh.
   */
  follow(chats: Chats, inSight: (projectPath: string) => boolean, everyMs = 30_000): void {
    chats.on('hub', (hub) => {
      if (hub.kind !== 'event' || hub.event.type !== 'turn.end') return
      const path = chats.get(hub.event.chatId).projectPath
      if (inSight(path) && this.cache.has(path)) void this.refresh(path).catch(() => undefined)
    })
    clearInterval(this.ticking)
    this.ticking = setInterval(() => {
      for (const [path, cached] of this.cache) {
        if (inSight(path) && Date.now() - (cached.view.fetchedAt ?? 0) > IN_SIGHT_MS) void this.refresh(path).catch(() => undefined)
      }
    }, everyMs)
    this.ticking.unref?.()
  }

  /** The project's GitHub as last read; read now when it never was, or `fresh` asks and it is older than a moment. */
  async view(projectPath: string, fresh = false): Promise<GitHubView> {
    const off = await this.unavailable(projectPath)
    if (off !== null) return off
    const cached = this.cache.get(projectPath)
    if (cached === undefined || cached.view.fetchedAt === null) return this.refresh(projectPath)
    if (fresh && Date.now() - cached.view.fetchedAt > FRESH_MS) void this.refresh(projectPath).catch(() => undefined)
    return cached.view
  }

  /** Reads the project's GitHub again: one read at a time, the others wait for it. The stream tells the app. */
  async refresh(projectPath: string): Promise<GitHubView> {
    const off = await this.unavailable(projectPath)
    if (off !== null) return off
    const repo = (await githubRepo(projectPath)) as string
    let cached = this.cache.get(projectPath)
    if (cached === undefined || cached.repo !== repo) {
      cached = { repo, view: empty(repo), writes: 0 }
      this.cache.set(projectPath, cached)
    }
    if (cached.running !== undefined) return cached.running
    const entry = cached
    const writes = entry.writes
    entry.view = { ...entry.view, refreshing: true }
    this.emit('github', { kind: 'github', projectPath, github: entry.view })
    entry.running = this.read(repo)
      .then(
        (read) => ({ ...read, refreshing: false }),
        (error: unknown) => ({ ...entry.view, refreshing: false, error: (error as Error).message }),
      )
      .then((view) => {
        if (entry.writes !== writes) {
          // Read before a change the person made meanwhile: it would undo it on the surface. Read again.
          entry.running = undefined
          return this.refresh(projectPath)
        }
        entry.view = view
        entry.running = undefined
        this.emit('github', { kind: 'github', projectPath, github: view })
        return view
      })
    return entry.running
  }

  /**
   * Changes an issue or pull request as the person asks on the surface: only the changes `GitHubEdit` lists, each
   * checked against what was read (the board, its Status, the milestone must be there). What GitHub refuses comes back
   * as it says it. The change shows at once, and GitHub is read again a moment later.
   */
  async edit(projectPath: string, number: number, change: GitHubEdit): Promise<GitHubView> {
    const view = await this.view(projectPath)
    if (!view.enabled) throw new UserError(view.reason ?? 'there is no GitHub here')
    const entry = this.cache.get(projectPath) as Cached
    const item = view.items.find((found) => found.number === number)
    if (item === undefined) throw new UserError(`#${number} is not among the open or recently closed items`)
    const [owner, name] = entry.repo.split('/') as [string, string]
    let changed: GitHubItem
    if ('status' in change) {
      const project = view.projects.find((found) => found.number === change.project && !found.closed)
      if (project === undefined || project.statusField === null) throw new UserError(`there is no board ${change.project} with a Status`)
      const placed = item.projects.find((found) => found.project === project.number)
      if (placed === undefined) throw new UserError(`#${number} is not on the board “${project.title}”`)
      const option = change.status === null ? null : project.statuses.find((found) => found.name === change.status)
      if (option === undefined) throw new UserError(`“${project.title}” has no status “${change.status}”: ${project.statuses.map((found) => found.name).join(', ')}`)
      if (placed.status === change.status) return view
      const field = project.statusField
      await this.write(() =>
        option === null
          ? this.graphql(CLEAR_STATUS, { project: project.id, item: placed.item, field })
          : this.graphql(SET_STATUS, { project: project.id, item: placed.item, field, option: option.id }),
      )
      changed = { ...item, projects: item.projects.map((found) => (found.project === project.number ? { ...found, status: change.status } : found)) }
    } else if ('milestone' in change) {
      if (change.milestone !== null && !view.milestones.some((found) => found.number === change.milestone)) throw new UserError(`there is no milestone ${change.milestone}`)
      if (item.milestone === change.milestone) return view
      await this.write(() => this.rest('PATCH', `repos/${owner}/${name}/issues/${number}`, { milestone: change.milestone }))
      changed = { ...item, milestone: change.milestone }
    } else {
      if (item.state === 'merged') throw new UserError(`#${number} is merged, and stays so`)
      if (item.state === change.state) return view
      await this.write(() => this.rest('PATCH', `repos/${owner}/${name}/${item.kind === 'pr' ? 'pulls' : 'issues'}/${number}`, { state: change.state }))
      changed = { ...item, state: change.state }
    }
    entry.writes++
    entry.view = { ...entry.view, items: entry.view.items.map((found) => (found.number === number ? changed : found)), milestones: recount(entry.view.milestones, item, changed) }
    this.emit('github', { kind: 'github', projectPath, github: entry.view })
    clearTimeout(entry.settle)
    entry.settle = setTimeout(() => void this.refresh(projectPath).catch(() => undefined), SETTLE_MS)
    return entry.view
  }

  /** Runs a change on GitHub: what it refuses is the person's to read. */
  private async write(change: () => Promise<unknown>): Promise<void> {
    try {
      await change()
    } catch (error) {
      throw new UserError(`GitHub refused it: ${(error as Error).message.replace(/^gh: /, '')}`)
    }
  }

  /** One issue or pull request in full. */
  async detail(projectPath: string, number: number): Promise<GitHubDetail> {
    const off = await this.unavailable(projectPath)
    if (off !== null) throw new UserError(off.reason ?? 'no GitHub here')
    const [owner, name] = ((await githubRepo(projectPath)) as string).split('/') as [string, string]
    const data = await this.graphql<{ repository: { issueOrPullRequest: Record<string, unknown> | null } }>(DETAIL_QUERY, { owner, name, number })
    const found = data.repository.issueOrPullRequest
    if (found === null) throw new UserError(`#${number} is not in ${owner}/${name}`)
    const comments = found.comments as { totalCount: number; nodes: { author: { login: string } | null; body: string; createdAt: string; url: string }[] }
    const pull = found.__typename === 'PullRequest'
    const linked = ((pull ? found.closingIssuesReferences : found.closedByPullRequestsReferences) as Connection<{ number: number; title: string; state: string; url: string }> | undefined)?.nodes ?? []
    return {
      item: item(found as unknown as RawItem, pull ? 'pr' : 'issue'),
      number: found.number as number,
      kind: pull ? 'pr' : 'issue',
      title: found.title as string,
      body: (found.body as string) ?? '',
      createdAt: found.createdAt as string,
      author: (found.author as { login: string } | null)?.login ?? null,
      stateReason: (found.stateReason as string | undefined) ?? null,
      comments: comments.nodes.map((comment) => ({ author: comment.author?.login ?? null, body: comment.body, createdAt: comment.createdAt, url: comment.url })),
      commentCount: comments.totalCount,
      linked: linked.map(({ number, title, state, url }) => ({ number, title, state: state.toLowerCase(), url })),
      ...(pull
        ? {
            head: found.headRefName as string,
            base: found.baseRefName as string,
            additions: found.additions as number,
            deletions: found.deletions as number,
            changedFiles: found.changedFiles as number,
            reviewDecision: (found.reviewDecision as string | null) ?? null,
          }
        : {}),
    }
  }

  /** A milestone and its issues, open and closed, as they say now: a chain of its packages is made from them. */
  async milestoneIssues(projectPath: string, number: number): Promise<MilestoneIssues> {
    const [owner, name] = await this.repoOf(projectPath)
    type RawIssue = { number: number; title: string; state: string; url: string; body: string | null; labels: Connection<{ name: string }>; blockedBy?: Connection<{ number: number }> }
    type RawMilestone = { number: number; title: string; description: string | null; state: string; issues: Connection<RawIssue> }
    const read = (blocked: boolean) => this.graphql<{ repository: { milestone: RawMilestone | null } }>(milestoneQuery(blocked), { owner, name, number })
    // Issue dependencies are newer than the rest: a GitHub that does not know them is read without.
    const data = await read(true).catch((error: unknown) => (/blockedBy/.test((error as Error).message) ? read(false) : Promise.reject(error)))
    const found = data.repository.milestone
    if (found === null) throw new UserError(`${owner}/${name} has no milestone ${number}`)
    return {
      number: found.number,
      title: found.title,
      description: found.description ?? '',
      state: found.state === 'OPEN' ? 'open' : 'closed',
      issues: found.issues.nodes.map((raw) => ({
        number: raw.number,
        title: raw.title,
        state: raw.state === 'OPEN' ? 'open' : 'closed',
        url: raw.url,
        labels: raw.labels.nodes.map((label) => label.name),
        body: raw.body ?? '',
        blockedBy: (raw.blockedBy?.nodes ?? []).map((blocking) => blocking.number),
      })),
    }
  }

  /** The open pull request of a branch, the newest when there are more; null when it has none. */
  async pullFor(projectPath: string, branch: string): Promise<PullState | null> {
    const [owner, name] = await this.repoOf(projectPath)
    const data = await this.graphql<{ repository: { pullRequests: { nodes: RawPull[] } } }>(PULL_FOR_QUERY, { owner, name, branch })
    const found = data.repository.pullRequests.nodes[0]
    return found === undefined ? null : pullState(found)
  }

  /** One pull request as it is now. */
  async pull(projectPath: string, number: number): Promise<PullState> {
    const [owner, name] = await this.repoOf(projectPath)
    const data = await this.graphql<{ repository: { pullRequest: RawPull | null } }>(PULL_QUERY, { owner, name, number })
    if (data.repository.pullRequest === null) throw new UserError(`#${number} is not a pull request of ${owner}/${name}`)
    return pullState(data.repository.pullRequest)
  }

  /**
   * Whether checks may come for a pull request that has none yet, its branch at `head`: the branch or the one it goes
   * into has workflows of GitHub Actions, an app of GitHub's took the commit up, or the last commits of the branch it
   * goes into had checks (another CI, which GitHub knows only by what it reports). What GitHub does not know may come.
   */
  async runsChecks(projectPath: string, head: string, into: string): Promise<boolean> {
    const [owner, name] = await this.repoOf(projectPath)
    const branch = `refs/heads/${into}`
    const { repository } = await this.graphql<{ repository: RawRunsChecks }>(RUNS_CHECKS_QUERY, {
      owner,
      name,
      head,
      into: branch,
      headFlows: `${head}:.github/workflows`,
      intoFlows: `${branch}:.github/workflows`,
    })
    const suites = repository.head?.checkSuites?.totalCount
    const before = repository.into?.target?.history?.nodes
    if (suites === undefined || before === undefined) return true
    return repository.headFlows !== null || repository.intoFlows !== null || suites > 0 || before.some((commit) => commit.statusCheckRollup !== null)
  }

  /**
   * Merges a pull request with a merge commit, only while its branch is still at `head`: a branch that moved since is
   * not what the person accepted. A draft is marked ready first. Answers the merge commit.
   */
  async merge(projectPath: string, pull: Pick<PullState, 'id' | 'number' | 'draft'>, head: string): Promise<string> {
    const [owner, name] = await this.repoOf(projectPath)
    if (pull.draft) await this.write(() => this.graphql(READY_MUTATION, { id: pull.id }))
    let merged: { sha?: unknown }
    try {
      merged = (await this.rest('PUT', `repos/${owner}/${name}/pulls/${pull.number}/merge`, { sha: head, merge_method: 'merge' })) as { sha?: unknown }
    } catch (error) {
      const said = (error as Error).message
      if (/head branch was modified/i.test(said)) throw new UserError('the branch moved since it was presented: ask Claude to present it again')
      throw new UserError(`GitHub did not merge it: ${said.replace(/^gh: /, '')}`)
    }
    if (typeof merged.sha !== 'string') throw new UserError('GitHub did not say which commit merged it')
    void this.refresh(projectPath).catch(() => undefined)
    return merged.sha
  }

  /** Closes an issue as completed. One closed already stays as it was closed, not planned say. */
  async closeIssue(projectPath: string, number: number): Promise<void> {
    const [owner, name] = await this.repoOf(projectPath)
    const { repository } = await this.graphql<{ repository: { issue: { state: string } | null } }>(ISSUE_STATE_QUERY, { owner, name, number })
    if (repository.issue === null) throw new UserError(`#${number} is not an issue of ${owner}/${name}`)
    if (repository.issue.state === 'CLOSED') return
    await this.write(() => this.rest('PATCH', `repos/${owner}/${name}/issues/${number}`, { state: 'closed', state_reason: 'completed' }))
    void this.refresh(projectPath).catch(() => undefined)
  }

  private async repoOf(projectPath: string): Promise<[string, string]> {
    const off = await this.unavailable(projectPath)
    if (off !== null) throw new UserError(off.reason ?? 'no GitHub here')
    return ((await githubRepo(projectPath)) as string).split('/') as [string, string]
  }

  /** What the project has of GitHub, as last read, without reading it: for a show. */
  cached(projectPath: string): GitHubView | undefined {
    return this.cache.get(projectPath)?.view
  }

  close(): void {
    clearInterval(this.ticking)
    for (const entry of this.cache.values()) clearTimeout(entry.settle)
  }

  private async unavailable(projectPath: string): Promise<GitHubView | null> {
    if (!this.config.ghBin) return { ...empty(null), enabled: false, reason: 'gh is not set up for the hub: set ghBin in its config.' }
    const repo = await githubRepo(projectPath)
    if (repo === null) return { ...empty(null), enabled: false, reason: 'This project has no GitHub repository among its git remotes.' }
    return null
  }

  private async read(repo: string): Promise<GitHubView> {
    const [owner, name] = repo.split('/') as [string, string]
    type Repository = {
      nameWithOwner: string
      url: string
      milestones: Connection<{
        number: number
        title: string
        state: string
        dueOn: string | null
        description: string | null
        url: string
        openIssues: { totalCount: number }
        closedIssues: { totalCount: number }
        openPulls: { totalCount: number }
        closedPulls: { totalCount: number }
      }>
      projectsV2: Connection<RawProject>
    }
    const { repository } = await this.graphql<{ repository: Repository }>(REPOSITORY_QUERY, { owner, name })
    const items: GitHubItem[] = []
    const projects = new Map(repository.projectsV2.nodes.map((raw) => [raw.number, project(raw)]))
    type Page = { openIssues: Connection<RawItem>; openPulls: Connection<RawItem>; closedIssues?: Connection<RawItem>; closedPulls?: Connection<RawItem> }
    let cursors: { issues: string | null; pulls: string | null } = { issues: null, pulls: null }
    let more = { issues: true, pulls: true }
    for (let page = 0; page < OPEN_PAGES && (more.issues || more.pulls); page++) {
      const variables: Record<string, string | number | boolean> = { owner, name, more: page > 0 }
      if (cursors.issues !== null) variables.issues = cursors.issues
      if (cursors.pulls !== null) variables.pulls = cursors.pulls
      const read = (await this.graphql<{ repository: Page }>(ITEMS_QUERY, variables)).repository
      const raw: [RawItem, 'issue' | 'pr'][] = [
        ...(more.issues ? read.openIssues.nodes.map((found): [RawItem, 'issue'] => [found, 'issue']) : []),
        ...(more.pulls ? read.openPulls.nodes.map((found): [RawItem, 'pr'] => [found, 'pr']) : []),
        ...(read.closedIssues?.nodes ?? []).map((found): [RawItem, 'issue'] => [found, 'issue']),
        ...(read.closedPulls?.nodes ?? []).map((found): [RawItem, 'pr'] => [found, 'pr']),
      ]
      for (const [found, kind] of raw) {
        items.push(item(found, kind))
        for (const placed of found.projectItems.nodes) if (!projects.has(placed.project.number)) projects.set(placed.project.number, project(placed.project))
      }
      more = { issues: more.issues && read.openIssues.pageInfo?.hasNextPage === true, pulls: more.pulls && read.openPulls.pageInfo?.hasNextPage === true }
      cursors = { issues: read.openIssues.pageInfo?.endCursor ?? null, pulls: read.openPulls.pageInfo?.endCursor ?? null }
    }
    const milestones = repository.milestones.nodes
      .map(
        (raw): GitHubMilestone => ({
          number: raw.number,
          title: raw.title,
          state: raw.state === 'OPEN' ? 'open' : 'closed',
          dueOn: raw.dueOn,
          description: raw.description ?? '',
          url: raw.url,
          open: raw.openIssues.totalCount + raw.openPulls.totalCount,
          closed: raw.closedIssues.totalCount + raw.closedPulls.totalCount,
        }),
      )
      // The open first, the soonest due first and those with no date after them; then the closed.
      .sort((a, b) => {
        if (a.state !== b.state) return a.state === 'open' ? -1 : 1
        if (a.dueOn !== b.dueOn) return a.dueOn === null ? 1 : b.dueOn === null ? -1 : a.dueOn.localeCompare(b.dueOn)
        return a.number - b.number
      })
    const unique = new Map<string, GitHubItem>()
    for (const found of items) unique.set(`${found.kind}${found.number}`, found)
    return {
      enabled: true,
      repo: repository.nameWithOwner,
      url: repository.url,
      fetchedAt: Date.now(),
      error: null,
      refreshing: false,
      milestones,
      items: [...unique.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      projects: [...projects.values()].filter((found) => !found.closed),
    }
  }

  /** A REST call through gh (`gh api -X <method> <path>`), its fields as JSON: numbers, null, text. */
  private rest(method: 'PATCH' | 'PUT', path: string, fields: Record<string, string | number | null>): Promise<unknown> {
    const args = ['api', '-X', method, path]
    for (const [key, value] of Object.entries(fields)) args.push(typeof value === 'string' ? '-f' : '-F', `${key}=${value === null ? 'null' : value}`)
    return new Promise((resolvePromise, reject) => {
      execFile(...commandOf(this.config.ghBin, args), { timeout: 60_000, windowsHide: true }, (error, stdout, stderr) => {
        if (error === null) return resolvePromise(stdout === '' ? null : JSON.parse(stdout))
        let said = ''
        try {
          said = (JSON.parse(stdout) as { message?: string }).message ?? ''
        } catch {
          said = ''
        }
        reject(new Error(said || stderr.trim().split('\n').at(-1) || error.message))
      })
    })
  }

  /** One GraphQL request through `gh api graphql`: no shell, the query and variables as arguments. */
  private graphql<T>(query: string, variables: Record<string, string | number | boolean>): Promise<T> {
    const args = ['api', 'graphql', '-f', `query=${query}`]
    for (const [key, value] of Object.entries(variables)) args.push(typeof value === 'string' ? '-f' : '-F', `${key}=${value}`)
    return new Promise((resolvePromise, reject) => {
      execFile(...commandOf(this.config.ghBin, args), { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        let parsed: { data?: T; errors?: { message: string }[] } | undefined
        try {
          parsed = JSON.parse(stdout) as { data?: T; errors?: { message: string }[] }
        } catch {
          parsed = undefined
        }
        if (parsed?.data !== undefined && parsed.data !== null && (parsed.errors === undefined || parsed.errors.length === 0)) return resolvePromise(parsed.data)
        const said = parsed?.errors?.map((found) => found.message).join('; ') || stderr.trim().split('\n').at(-1) || (error as Error | null)?.message || 'no answer'
        reject(new Error(`gh: ${said}`))
      })
    })
  }
}

function empty(repo: string | null): GitHubView {
  return {
    enabled: true,
    repo,
    url: repo === null ? null : `https://github.com/${repo}`,
    fetchedAt: null,
    error: null,
    refreshing: false,
    milestones: [],
    items: [],
    projects: [],
  }
}

/** GitHub as a surface of the workbench: Claude lights issues and pull requests there, and asks what is in sight. */
export function githubSurface(github: GitHub): Surface<GitHubSight, GitHubShow> {
  return {
    name: 'github',
    title: "the project's GitHub (its milestones, board, issues and pull requests)",
    readSight: readGitHubSight,
    tell: tellGitHubSight,
    async show(projectPath, chatId, asked, open) {
      const view = await github.view(projectPath)
      if (!view.enabled) throw new UserError(view.reason ?? 'no GitHub here')
      if (asked.view !== undefined && !VIEWS.includes(asked.view as (typeof VIEWS)[number])) throw new UserError(`view is one of ${VIEWS.join(', ')}`)
      const numbers = asked.items === undefined ? [] : asked.items
      if (!Array.isArray(numbers) || numbers.some((found) => !Number.isInteger(found))) throw new UserError('items is a list of issue and pull request numbers')
      const wanted = [...new Set(numbers as number[])].slice(0, SHOWN_ITEMS)
      const milestone = findMilestone(view, asked.milestone)
      const board = findProject(view, asked.project)
      const known = new Map(view.items.map((found) => [found.number, found]))
      const items = wanted.filter((number) => known.has(number))
      const missing = wanted.filter((number) => !known.has(number))
      const shown: GitHubShow['view'] =
        (asked.view as GitHubShow['view'] | undefined) ?? (board !== null ? 'board' : milestone !== null ? 'milestones' : 'issues')
      const project = shown === 'board' ? (board ?? view.projects.find((found) => items.some((number) => known.get(number)?.projects.some((placed) => placed.project === found.number))) ?? view.projects[0] ?? null) : null
      if (shown === 'board' && project === null) throw new UserError(`no GitHub Project holds the items of ${view.repo}: show them in the issues view`)
      if (items.length === 0 && milestone === null && asked.view === undefined && board === null) {
        throw new UserError(missing.length > 0 ? `${missing.map((number) => `#${number}`).join(', ')}: not among the open or recently closed items` : 'name items, a milestone, a project or a view to show')
      }
      const where =
        shown === 'board' ? `the board of “${project?.title}”` : shown === 'milestones' ? (milestone === null ? 'the milestones' : `the milestone “${milestone.title}”`) : 'the issues and pull requests'
      const show: GitHubShow = {
        chatId,
        view: shown,
        milestone: milestone?.number ?? null,
        project: project?.number ?? null,
        lit: items.map((number) => ({ number, title: known.get(number)?.title ?? '' })),
        where,
        note: typeof asked.note === 'string' ? asked.note.slice(0, 500) : '',
        at: Date.now(),
      }
      const lit = show.lit.map((item) => `#${item.number} “${item.title}”`)
      // What is there, so Claude need not ask: the milestone's items, or the board's columns.
      let holds = ''
      if (shown === 'milestones' && milestone !== null) {
        const held = view.items.filter((found) => found.milestone === milestone.number).sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || b.number - a.number)
        const listed = held.slice(0, HOLDS_ITEMS).map((found) => `#${found.number} “${found.title}” (${found.kind === 'pr' ? 'pull request, ' : ''}${found.state})`)
        const more = held.length - listed.length
        const older = milestone.closed - held.filter((found) => found.state !== 'open').length
        holds = `\nIt holds ${milestone.open} open and ${milestone.closed} closed${listed.length > 0 ? `: ${listed.join(', ')}${more > 0 ? `, and ${more} more` : ''}` : ''}${older > 0 ? ` (${older} closed earlier are not listed)` : ''}.`
      } else if (shown === 'board' && project !== null) {
        const count = new Map<string, number>()
        for (const found of view.items) {
          const placed = found.projects.find((one) => one.project === project.number)
          if (placed !== undefined) count.set(placed.status ?? 'No status', (count.get(placed.status ?? 'No status') ?? 0) + 1)
        }
        const columns = [...project.statuses.map((status) => status.name), 'No status'].filter((name) => name !== 'No status' || count.has(name))
        holds = `\nIts columns: ${columns.map((name) => `${name} ${count.get(name) ?? 0}`).join(', ')}.`
      }
      const notFound = missing.length === 0 ? '' : `\nNot among the open or recently closed items, so not shown: ${missing.map((number) => `#${number}`).join(', ')}.`
      const closed = open ? '' : '\nThe GitHub surface is not open now: the person sees this when they open it from your message.'
      return { text: `Shown on GitHub: ${where}${lit.length > 0 ? `, with ${lit.join(', ')} lit` : ''}.${holds}${notFound}${closed}`, show }
    },
  }
}

function findMilestone(view: GitHubView, asked: unknown): GitHubMilestone | null {
  if (asked === undefined || asked === null) return null
  const found =
    typeof asked === 'number'
      ? view.milestones.find((milestone) => milestone.number === asked)
      : typeof asked === 'string'
        ? view.milestones.find((milestone) => milestone.title.toLowerCase() === asked.trim().toLowerCase())
        : undefined
  if (found === undefined) throw new UserError(`no milestone ${JSON.stringify(asked)}: ${view.milestones.map((milestone) => `${milestone.number} “${milestone.title}”`).join(', ') || 'there are none'}`)
  return found
}

function findProject(view: GitHubView, asked: unknown): GitHubProject | null {
  if (asked === undefined || asked === null) return null
  const found =
    typeof asked === 'number'
      ? view.projects.find((project) => project.number === asked)
      : typeof asked === 'string'
        ? view.projects.find((project) => project.title.toLowerCase() === asked.trim().toLowerCase())
        : undefined
  if (found === undefined) throw new UserError(`no project ${JSON.stringify(asked)}: ${view.projects.map((project) => `${project.number} “${project.title}”`).join(', ') || 'there are none'}`)
  return found
}

/** What the person has in sight on the GitHub surface, told for Claude. */
export function tellGitHubSight(sight: GitHubSight): string {
  const where =
    sight.view === 'board'
      ? `the board of the project “${sight.project?.title ?? '?'}” (number ${sight.project?.number ?? '?'})`
      : sight.view === 'milestones'
        ? sight.milestone === null
          ? 'the milestones'
          : `the milestone “${sight.milestone.title}” (number ${sight.milestone.number})`
        : `the issues and pull requests${sight.milestone === null ? '' : ` of the milestone “${sight.milestone.title}”`}`
  const lines = [`The person is looking at ${where} on the GitHub surface${sight.query ? `, filtered by “${sight.query}”` : ''}.`]
  lines.push(sight.selected === null ? 'Nothing is selected.' : `Selected: #${sight.selected.number} “${sight.selected.title}” (${sight.selected.kind}, ${sight.selected.state}).`)
  if (sight.visible.length > 0) lines.push(`In sight: ${sight.visible.map((found) => `#${found.number} “${found.title}”${found.state ? ` (${found.state})` : ''}`).join(', ')}.`)
  return lines.join('\n')
}

/** A sight of the GitHub surface as the app sends it, checked. */
export function readGitHubSight(given: Record<string, unknown>): GitHubSight {
  if (!VIEWS.includes(given.view as (typeof VIEWS)[number])) throw new UserError(`view is one of ${VIEWS.join(', ')}`)
  const named = (value: unknown, what: string): { number: number; title: string } | null => {
    if (value === null || value === undefined) return null
    const found = value as Record<string, unknown>
    if (!Number.isInteger(found.number) || typeof found.title !== 'string') throw new UserError(`${what} is { number, title }`)
    return { number: found.number as number, title: (found.title as string).slice(0, 300) }
  }
  const selected = named(given.selected, 'selected')
  const raw = (given.selected ?? {}) as Record<string, unknown>
  const visible = Array.isArray(given.visible)
    ? given.visible.slice(0, SIGHT_ITEMS).flatMap((found: Record<string, unknown>) => {
        const item = named(found, 'each item in sight')
        if (item === null) return []
        return [found.state === 'closed' || found.state === 'merged' ? { ...item, state: found.state } : item]
      })
    : []
  return {
    view: given.view as GitHubSight['view'],
    milestone: named(given.milestone, 'milestone'),
    project: named(given.project, 'project'),
    query: typeof given.query === 'string' ? given.query.slice(0, 200) : '',
    selected: selected === null ? null : { ...selected, kind: raw.kind === 'pr' ? 'pull request' : 'issue', state: typeof raw.state === 'string' ? raw.state.slice(0, 20) : '' },
    visible,
    at: Date.now(),
  }
}
