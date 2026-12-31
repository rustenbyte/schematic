import { Injectable } from '@angular/core';
import type { ClaudeMark, Mark, OverlaySelection } from '../overlay/overlay';

export type ChatStatus = 'stopped' | 'starting' | 'idle' | 'busy' | 'waiting';
/** Where a chat stands, whether or not its claude runs (the hub's `phase.ts` says what each means). */
export type Phase = 'new' | 'starting' | 'working' | 'background' | 'asking' | 'presented' | 'paused' | 'answered' | 'interrupted' | 'failed' | 'done';

export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string };

export type Usage = {
  startedAt?: number;
  context?: { tokens?: number; window: number; percent?: number };
  rateLimits?: RateLimit[];
  cost?: { usd: number; hasUnknownPrice?: true };
};

export type Chat = {
  id: string;
  projectId: string;
  projectPath: string;
  title: string;
  sessionId: string;
  launched: boolean;
  /** The chat's own model and effort (`/model`, `/effort`); null takes the user's default. */
  model: string | null;
  effort: string | null;
  /** Whether they are chosen from its first message, which is still to come. */
  auto?: boolean;
  permissionMode: string | null;
  createdAt: number;
  updatedAt: number;
  lastText: string;
  archived: boolean;
  /** Shows every step of a turn; otherwise they fold into one line each and only what Claude says stays. */
  verbose: boolean;
  /** Whether its claude runs, and what it does. */
  status: ChatStatus;
  /** Where it stands, which the lists say; a hub from before it says none. */
  phase?: Phase;
  /** How it is paused in its chain: why it paused there by itself, for the person; no reason where they paused the chain. */
  paused?: { reason: string | null } | null;
  /** What its last turn left running that wakes it again, a few words each. */
  background?: string[];
  waitingFor?: string;
  hint?: string;
  queue: string[];
  usage?: Usage;
  asks: string[];
  /** The first of them: the tool it is for, and how many questions it asks (0 for a permission). */
  asking?: { tool: string; questions: number } | null;
  /** The model and effort the running claude reports, defaults resolved. */
  reported?: { model?: string; effort?: string };
  /** Its own git worktree of the project and the branch checked out there; null works in the project folder. */
  worktree: string | null;
  branch: string | null;
  /**
   * The branch on the remote its work builds on, and its pull request goes into (`release/2.0.0`); null where none is
   * known. Until it is chosen (`baseChosen`), a new workflow is on the remote's default branch for a start.
   */
  base: string | null;
  baseChosen: boolean;
  /** The folder its claude works in (the worktree, or the project's), and the id its files are read by. */
  workdir: string;
  workdirId: string;
  /** Work its Claude put to the person to accept, while it waits for them. */
  review?: { workId: string; title: string; at: number } | null;
  /** The workflow's main chat, where this is a side chat of it; null for a workflow. */
  parent?: string | null;
  /** A workflow's side chats, open and closed, in the order they were branched off. */
  sides?: Side[];
};

/** A side chat as its workflow lists it: a second conversation beside the main chat, in the same worktree. */
export type Side = {
  id: string;
  title: string;
  status: ChatStatus;
  phase?: Phase;
  /** Closed, so archived: it stays to be read, and a message or a start opens it again. */
  closed: boolean;
  /** It waits for the person: a request to answer, or its terminal. */
  waiting: boolean;
  waitingFor?: string;
  asking: { tool: string; questions: number } | null;
  lastText: string;
  createdAt: number;
  updatedAt: number;
};

/** The conclusion Claude drafts of a side chat, for the person to change, and the files the side chat changed. */
export type Conclusion = { text: string; files: string[] };

export type Project = {
  id: string;
  name: string;
  path: string;
  branch: string | null;
  /** Its GitHub repository (`owner/name`), from its git remotes; null when none is on GitHub. */
  github: string | null;
  chats: number;
  running: number;
  waiting: number;
  updatedAt: number;
  /** Where the person put it among the projects (0 first), or null where they have not; a hub before the order has none. */
  place?: number | null;
};

/** Where new projects go: the hub's roots (`label` as the person reads it), and why GitHub is off (null when it is on). */
export type ProjectPlaces = { roots: { path: string; label: string }[]; github: string | null };

/** A repository on GitHub the person can clone; `project` is the project that is its clone here already. */
export type Repository = { name: string; description: string; private: boolean; archived: boolean; pushedAt: string | null; project: string | null };

/** A new project: a clone of a repository on GitHub, or one from scratch (on GitHub too with `github`). `root` by its place. */
export type ProjectRequest = { from: 'github'; repo: string; root: number } | { from: 'new'; name: string; description: string; github: boolean; root: number };

/** A branch of a project: one of its folder's own (`remote` null), or a remote's as last fetched. */
export type Branch = {
  name: string;
  ref: string;
  remote: string | null;
  sha: string;
  date: number;
  subject: string;
  /** One of the folder's own that follows a remote's: how many commits it has that one lacks, and lacks of it. */
  ahead?: number;
  behind?: number;
};

export type BranchList = {
  /** The branch the folder has checked out, and its commit. */
  current: string | null;
  head: string | null;
  branches: Branch[];
  /** Why the remotes could not be fetched just now. */
  fetchError?: string;
  /** Why the folder is not switched from here (schematic's own, which the hub runs from). */
  fixed?: string;
};

export type ChatEvent = {
  seq: number;
  chatId: string;
  at: number;
  type: string;
  data: Record<string, unknown>;
};

export type Delta = { chatId: string; turnId: string; step: number; index: number; text: string };

/** A command of a chat's claude; `when` and `group` once the hub has a plain line for it (`Skill`). */
export type Command = { name: string; description: string; source?: string; when?: string; group?: SkillGroup };

/** The moments skills are for; `other` is what is no skill: a command that sets or opens something. */
export type SkillGroup = 'before' | 'build' | 'check' | 'ship' | 'make' | 'setup' | 'other';

/** A skill Claude has, and when to use it. */
export type Skill = {
  name: string;
  /** Its moment; null while no line is written for it, and `when` is then its description's first sentence. */
  group: SkillGroup | null;
  when: string;
  /** What to type. */
  example: string | null;
  description: string;
  from: 'claude' | 'account' | 'yours' | 'plugin' | 'project' | 'server';
  plugin: string | null;
  project: { id: string; name: string } | null;
  uses: number;
  lastUsed: number | null;
};

export type SkillsView = {
  groups: { id: SkillGroup; label: string }[];
  skills: Skill[];
  /** When a workflow's claude last said which it has; null before any did. */
  listedAt: number | null;
  /** Lines are being written now. */
  writing: boolean;
};

/** A plugin with skills the person could add. */
export type Addable = {
  id: string;
  name: string;
  when: string;
  /** Its moment; null while no line is written for it. */
  group: SkillGroup | null;
  description: string;
  /** The source it is from, by name. */
  source: string;
  installs: number | null;
};

/** A plugin the person added; `newer` is the version its source has now, where that is another. */
export type Added = { id: string; name: string; source: string; version: string | null; newer: string | null; enabled: boolean };

export type AddView = {
  /** The marketplaces: Anthropic's own list, and the repositories the person added (`own`). */
  sources: { name: string; repo: string | null; own: boolean; plugins: number }[];
  plugins: Addable[];
  installed: Added[];
  writing: boolean;
};

/** A repository on GitHub with plugins, and the stars it got in the last 30 days (`gained`). */
export type PopularRepo = {
  repo: string;
  when: string;
  description: string;
  gained: number;
  stars: number;
  /** How many plugins it has, and the first of them. */
  count: number;
  plugins: { name: string; what: string }[];
  /** The source it is already, by name. */
  source: string | null;
};

export type PopularView = {
  repos: PopularRepo[];
  /** When GitHub was asked; null before it ever was. */
  at: number | null;
  /** GitHub is being asked now. */
  looking: boolean;
  error: string | null;
  writing: boolean;
};

/** What is in a plugin, shown before it is installed; Install names what was shown by its `print`. */
export type PluginContents = {
  id: string;
  version: string | null;
  repo: string | null;
  commit: string | null;
  url: string | null;
  skills: { name: string; what: string }[];
  commands: { name: string; what: string }[];
  agents: { name: string; what: string }[];
  hooks: string[] | null;
  servers: { name: string; what: string }[];
  languages: string[];
  scripts: number;
  print: string;
};

export type Limits = { rateLimits: RateLimit[]; at: number };

/** What turns add up to; `turns` and `durationMs` leave out subagents', the tokens are everyone's. `durationMs` has no waiting for the person in it. */
export type UsageSums = { turns: number; durationMs: number; outputTokens: number };

export type UsageDay = UsageSums & {
  day: string;
  projectPath: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  agentTurns: number;
  agentOutputTokens: number;
};

/** The turns that started in one hour of one day of the week (0 is Sunday). */
export type UsageHour = UsageSums & { weekday: number; hour: number };
export type UsageWorkflow = UsageSums & { id: string; title: string; projectPath: string };
export type UsageTotals = UsageSums & { waitedMs: number; workflows: number; accepted: number };

export type UsageReport = {
  limits: Limits | null;
  dates: string[];
  days: UsageDay[];
  hours: UsageHour[];
  workflows: UsageWorkflow[];
  totals: UsageTotals;
  /** The same number of days before; null where not all of them were kept. */
  before: UsageTotals | null;
  projects: string[];
};

export type TreeEntry = { name: string; kind: 'dir' | 'file'; link?: true; ignored?: true };

/** A folder of a project; `path` is relative to the project, `''` for the project itself. */
export type Listing = { path: string; entries: TreeEntry[]; truncated?: true };

export type FileText = {
  path: string;
  size: number;
  modifiedAt: number;
  kind: 'text' | 'binary' | 'image';
  text?: string;
  /** Only the first MiB came. */
  truncated?: true;
};

/** A file Go to file found, and where its letters matched the query. */
export type Found = { path: string; positions: number[] };

export type GrepMatch = { path: string; line: number; text: string };

/** One run of a project's scan: `finishedAt` and `ok` are null while it runs. */
export type ScanRun = { startedAt: number; finishedAt: number | null; ok: boolean | null; output: string[] };

/** A project's map: whether schematic is set up, how it scans, its last scan, and what changed since. */
export type MapView = {
  enabled: boolean;
  reason?: string;
  packages: string[];
  scan: ScanRun | null;
  /** When the scan the sheets come from was written; null before the first. */
  scannedAt: number | null;
  changed: { count: number; files: string[] };
};

/** An element of a project's sheets: a folder, file, class or library. */
export type MapElement = { id: string; title: string; kind: string; path: string };

/** What a chat's Claude showed the person on the project's map: a sheet, and the parts and calls it lit there. */
export type MapShow = {
  chatId: string;
  state: string;
  sheet: string;
  level: string;
  parts: string[];
  wires: [string, string][];
  note: string;
  elements: MapElement[];
  /** What Claude's plan would add, change and remove, drawn on the sheet as a comparison; null (or absent) for none. */
  proposal?: Proposal | null;
  at: number;
};

/**
 * A plan placed on a project's sheets: the parts it adds, with the ids a scan would give them, the scanned parts it
 * changes and removes, the functions it touches, and the calls.
 */
export type Proposal = {
  added: { name: string; id: string; title: string; kind: string; holder: string; path: string }[];
  changed: string[];
  removed: string[];
  members: { part: string; name: string; status: 'added' | 'changed' | 'removed' }[];
  calls: { source: string; source_method: string; target: string; target_method: string; status: 'added' | 'changed' | 'removed' }[];
};

/** What the person has in sight on a project's map, for Claude to ask about. */
export type MapSight = {
  state: string;
  base: string | null;
  sheet: string;
  sheetTitle: string;
  level: string;
  selected: MapElement[];
  parts: MapElement[];
  flow: string | null;
};

/** The surfaces of the workbench Claude shows the person things on, and asks what they have in sight there. */
export type SurfaceName = 'map' | 'files' | 'github' | 'app';

export type GitHubLabel = { name: string; color: string };
/** Where an item stands on a GitHub Project: the project's number, its item there, its Status. */
export type GitHubPlacement = { project: number; item: string; status: string | null };
export type GitHubItem = {
  number: number;
  kind: 'issue' | 'pr';
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  url: string;
  author: string | null;
  labels: GitHubLabel[];
  assignees: string[];
  milestone: number | null;
  updatedAt: string;
  projects: GitHubPlacement[];
};
export type GitHubMilestone = { number: number; title: string; state: 'open' | 'closed'; dueOn: string | null; description: string; url: string; open: number; closed: number };
export type GitHubProject = { id: string; number: number; title: string; url: string; closed: boolean; statusField: string | null; statuses: { id: string; name: string; color: string }[] };
/** A project's GitHub, as the hub last read it with gh: milestones, the open items and the recently closed, the Projects they are on. */
export type GitHubView = {
  enabled: boolean;
  reason?: string;
  repo: string | null;
  url: string | null;
  fetchedAt: number | null;
  error: string | null;
  refreshing: boolean;
  milestones: GitHubMilestone[];
  items: GitHubItem[];
  projects: GitHubProject[];
};
/** A change the person makes on the GitHub surface: a Status on a board (null for none), a milestone, open or closed. */
export type GitHubEdit = { project: number; status: string | null } | { milestone: number | null } | { state: 'open' | 'closed' };
/** One issue or pull request in full, for the Item tab. */
export type GitHubDetail = {
  /** The item as the list has it: for one that is not among those read. */
  item: GitHubItem;
  number: number;
  kind: 'issue' | 'pr';
  title: string;
  body: string;
  createdAt: string;
  author: string | null;
  stateReason: string | null;
  comments: { author: string | null; body: string; createdAt: string; url: string }[];
  commentCount: number;
  linked: { number: number; title: string; state: string; url: string }[];
  head?: string;
  base?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  reviewDecision?: string | null;
};
/** What a chat's Claude showed on the GitHub surface: a view, and the items lit there. */
export type GitHubShow = {
  chatId: string;
  view: 'milestones' | 'board' | 'issues';
  milestone: number | null;
  project: number | null;
  /** The items lit, with their titles as they were. */
  lit: { number: number; title: string }[];
  /** Where, for the person: the board of “Shop”, the milestone “Checkout”. */
  where: string;
  note: string;
  at: number;
};
/** What the person has in sight on the GitHub surface, for Claude to ask about. */
export type GitHubSight = {
  view: 'milestones' | 'board' | 'issues';
  milestone: { number: number; title: string } | null;
  project: { number: number; title: string } | null;
  query: string;
  selected: { number: number; title: string; kind: string; state: string } | null;
  /** The items in sight, with their state (the hub tells Claude the closed and merged). */
  visible: { number: number; title: string; state: string }[];
};

/** What a chat's Claude showed the person in the project's files: a file, and the lines it marked there. */
export type FilesShow = { chatId: string; path: string; line: number | null; end: number | null; note: string; at: number };

/** What the person has in sight in a project's files, for Claude to ask about: the file open, its marked lines, the lines in sight. */
export type FilesSight = { path: string | null; line: number | null; end: number | null; visible: [number, number] | null };

export type AppServerState = 'installing' | 'starting' | 'running' | 'exited';
/** One server of a chat's app, as its launch file names it: its port, how it is doing, its last lines. */
export type AppServer = { name: string; cwd: string; port: number; state: AppServerState; code: number | null; output: string[] };
/** Something that went wrong in the app: a console error in its page, or a request its server failed. */
export type AppProblem = { at: number; kind: 'console' | 'request'; text: string };
/** A chat's app while it runs: its servers, the one shown, and the hub's port it is shown on (null: none free). */
export type AppRun = { servers: AppServer[]; shown: string; slot: number | null; problems: AppProblem[]; startedAt: number };
/** How a workflow is in a project's own app (the hub's `Member`): whether the person chose it, and why its changes are not in it. */
export type InApp = {
  chatId: string;
  state: 'in' | 'out' | 'conflicts' | 'elsewhere' | 'away' | 'folder';
  chosen: boolean;
  /** The branch it builds on. */
  base: string | null;
  /** Where it conflicts, and with which workflow: null for the branch itself, or (`several`) for the others together. */
  files: string[];
  with: string | null;
  several?: true;
};
/** A project's own app as its workflows make it: the branch it is on, those it could be on, and each workflow, the chosen first. */
export type TogetherView = { base: string | null; remote: string | null; members: InApp[] };
/**
 * A chat's app, or with `chatId` null the project's own, which runs its workflows' changes together (`together`; none
 * where the project cannot have one): the servers its `.claude/launch.json` names (or why it names none), and its run. `unconfirmed` lists
 * the launch file's commands while the person has not started them in this project before, and `print` names them:
 * such commands start only when the person asks with their print, from where they are shown.
 */
export type AppView = {
  chatId: string | null;
  together?: TogetherView;
  workdir: string;
  servers: string[];
  error: string | null;
  print: string | null;
  unconfirmed: string[] | null;
  run: AppRun | null;
};
/** CSS Claude offers to try on the app's page; `component` scopes it to that Angular component's elements. */
export type AppOption = { label: string; css: string; component: string | null };
/**
 * What a chat's Claude showed on its app: a page to open, an element to outline, marks of its own (none in a show
 * from before there were), options to try; `shared` where it showed it on the project's own app.
 */
export type AppShow = { chatId: string; shared?: true; path: string | null; selector: string | null; note: string; marks?: ClaudeMark[]; options: AppOption[]; at: number };
/**
 * What the person has in sight on the app, for Claude: whose app, which server and page, the element selected, and
 * the frame's size in CSS pixels (the width the app lays itself out for). On a project's own app (`chatId` null)
 * `beside` is the workflow whose chat is open beside it, and each mark says who it is for (`to`).
 */
export type AppSight = {
  chatId: string | null;
  beside: string | null;
  server: string;
  path: string;
  title: string;
  selection: OverlaySelection | null;
  frame: { width: number; height: number } | null;
  /** The person's marks not sent yet, their elements told briefly. */
  marks: Mark[];
};
/** The person's marks, sent: the page, the frame's size, and the picture of a drawing (WebP or PNG, in base 64). */
/** Marks to send (`shared`: made on the project's own app), with a picture of the page the browser took, or where it takes none a screenshot of the person's own. */
export type MarkupSend = { path: string; title: string; frame: { width: number; height: number } | null; marks: Mark[]; picture?: string; screenshot?: string; shared?: true };

/** What a chat's Claude showed, as the stream tells it: on which surface, in which project. */
export type Shown = { projectPath: string } & (
  | { surface: 'map'; show: MapShow }
  | { surface: 'files'; show: FilesShow }
  | { surface: 'github'; show: GitHubShow }
  | { surface: 'app'; show: AppShow }
);

export class ApiError extends Error {}

/** A file attached to a chat, as the hub keeps it: its name there, its size, and its picture's size if it is one. */
export type Attached = { name: string; size: number; image: { type: string; width: number; height: number } | null };

/** An answer to a waiting request: `answers` for Claude's questions, `message` with a refusal (a plan sent back). */
/** A commit of a work, and a file it changed: added and removed lines, null for a binary file. */
export type WorkCommit = { sha: string; subject: string };
export type WorkFile = { path: string; from?: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; added: number | null; removed: number | null };
/** A sheet of the schema a work changed: new, gone or changed, and how many of its parts changed. */
export type WorkSheet = { id: string; title: string; parent: string | null; status: 'same' | 'added' | 'removed' | 'changed'; changes: number };
/** What the schema shows of a work: the default branch and the work's branch compared; or why it cannot. */
export type WorkMap = { base: string; head: string; top: string; focus: string; sheets: WorkSheet[] } | { error: string };
/** Where a work's pull request stands on GitHub now. */
export type WorkStatus = {
  state: 'open' | 'closed' | 'merged';
  checks: 'passing' | 'failing' | 'running' | 'none';
  mergeable: 'yes' | 'conflicts' | 'unknown';
  draft: boolean;
  /** Its branch moved since it was presented: what is accepted is no longer what was shown. */
  moved: boolean;
};
/** Where the project's own folder stands after a work was accepted: brought up to the merge, or why not. */
export type Checkout = { updated: true; head: string } | { updated: false; reason: string };
/**
 * How far schematic came with an accepted work of its own (`work.live`): its web app being built, the hub restarting,
 * running it now, waiting for the person to restart it, or not taken because a step failed.
 */
export type GoingLive =
  | { state: 'building' }
  | { state: 'restarting'; built: boolean }
  | { state: 'live'; built: boolean; head: string }
  | { state: 'manual'; built: boolean; reason: string }
  | { state: 'failed'; error: string };
/** Reload newest's answer: where the hub stands, brought up to its folder, and when the hub that answers started. */
export type BroughtUp = Exclude<GoingLive, { state: 'building' }> & { started: number };

export type Answer = { allow: boolean; always?: boolean; answers?: string[]; message?: string };

/**
 * A chain of workflows (the hub's `chains.ts`): a milestone's packages, made and started in New chain, or Claude's draft
 * the person starts; then running its steps onto one branch (`base`), each once those it comes after are accepted and at
 * most `atOnce` at the same time; paused (by them, or as every step that could go on waits for them), done or stopped.
 */
export type ChainState = 'draft' | 'running' | 'paused' | 'done' | 'stopped';
export type ChainAction = 'start' | 'pause' | 'resume' | 'stop' | 'archive' | 'restore' | 'discard';
/**
 * Where a step stands: not started, at work, asking the person, its work presented, presented without checks and accepted
 * shortly unless some start (`due`), paused by itself, accepted, or left out.
 */
export type ChainStepState = 'waiting' | 'working' | 'asking' | 'presented' | 'due' | 'paused' | 'accepted' | 'dropped';
export type ChainStep = {
  title: string;
  brief: string;
  /** The issue it does, for a package of a milestone. */
  issue?: number;
  /** The steps it comes after, by number (1 is the first): it starts once they are accepted. */
  after: number[];
  chatId: string | null;
  accepted: { pull: number; summary: string } | null;
  /** Why it paused by itself; the rest of the chain goes on. */
  reason: string | null;
  state: ChainStepState;
};
export type Chain = {
  id: string;
  projectId: string;
  /** The workflow Claude drafted it in; null for one made of a milestone's packages. */
  chatId: string | null;
  title: string;
  /** What it delivers as a whole: every step reads it. */
  goal: string;
  /** The branch every step builds on and goes into. */
  base: string;
  state: ChainState;
  steps: ChainStep[];
  /** How many of its steps run at the same time, at most. */
  atOnce: number;
  /** Put away by the person, under Archived: never one that runs or is paused. */
  archived: boolean;
  at: number;
};

/** An open issue of a milestone, offered in New chain as a step, where it comes in the order the issues give. */
export type ChainPackage = {
  number: number;
  /** What the packages after it name it by: `m3.2-b3`, else `#12`. */
  name: string;
  title: string;
  url: string;
  labels: string[];
  /** The issues of the milestone it comes after; `open`: not done yet. */
  after: { number: number; name: string; open: boolean }[];
  /** Whether it says what it comes after; one that does not follows the step before it. */
  says: boolean;
  /** Offered as work: a package, no question. */
  picked: boolean;
};
export type ChainPackages = { milestone: { number: number; title: string }; packages: ChainPackage[] };
/** What New chain starts: the milestone's issues chosen, each after others of them, onto a branch. */
export type ChainRun = { milestone: number; steps: { issue: number; after: number[] }[]; atOnce: number; base: string };

/** What shows a project's files on the machine the hub runs on. */
export type FileManager = 'Finder' | 'Explorer';

/** A commit to read the files at, as the address gives it: none for the folder as it is. */
function atParam(at: string | null): string {
  return at ? `&at=${encodeURIComponent(at)}` : '';
}

/** The hub's API. Every change carries `X-CI`, which another site's page cannot send. */
@Injectable({ providedIn: 'root' })
export class Api {
  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(path, {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-ci': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as unknown) : null;
    if (!response.ok) {
      const message = (parsed as { error?: string } | null)?.error ?? `${response.status} ${response.statusText}`;
      throw new ApiError(message);
    }
    return parsed as T;
  }

  /** Who asks, and what this device has: speech on the Mac, and the hub's own file manager where the page is on its machine. */
  me() {
    return this.call<{ login: string | null; limits: Limits | null; speech?: boolean; fileManager?: FileManager | null }>('GET', '/api/me');
  }
  /** Reload newest: the hub brought up to its folder, its web app built and itself restarted where they changed. */
  bringUp() {
    return this.call<BroughtUp>('POST', '/api/live', {});
  }
  /** When the hub that answers started: one launchd started again answers another. */
  hubStarted() {
    return this.call<{ started: number }>('GET', '/api/live').then((hub) => hub.started);
  }
  /** What was said in a recording (a 16 kHz mono WAV), transcribed on the Mac; `project` adds its name to the words expected. */
  async transcribe(recording: Blob, project?: string): Promise<string> {
    const query = project === undefined ? '' : `?project=${encodeURIComponent(project)}`;
    const response = await fetch(`/api/speech${query}`, { method: 'POST', headers: { 'content-type': 'audio/wav', 'x-ci': '1' }, body: recording });
    const text = await response.text();
    const parsed = (text ? JSON.parse(text) : null) as { text?: string; error?: string } | null;
    if (!response.ok) throw new ApiError(parsed?.error ?? `${response.status} ${response.statusText}`);
    return parsed?.text ?? '';
  }
  /** Has the Mac load Whisper while a recording is under way. */
  warmSpeech() {
    return this.call<object>('POST', '/api/speech/warm');
  }
  projects() {
    return this.call<Project[]>('GET', '/api/projects');
  }
  /** Where a new project may go, and whether GitHub can be used. */
  projectPlaces() {
    return this.call<ProjectPlaces>('GET', '/api/projects/new');
  }
  /** The person's repositories on GitHub, pushed to last first. */
  repositories() {
    return this.call<{ repos: Repository[] }>('GET', '/api/projects/new/repos').then((answer) => answer.repos);
  }
  /** Makes a project, cloned or from scratch: it answers once the project is whole (a clone may take a while). */
  addProject(request: ProjectRequest) {
    return this.call<Project>('POST', '/api/projects', request);
  }
  /** The order of the projects the person put them in, first to last, kept on the hub for every device. */
  projectOrder(ids: readonly string[]) {
    return this.call<{ ids: string[] }>('PUT', '/api/projects/order', { ids });
  }
  project(id: string) {
    return this.call<Project>('GET', `/api/projects/${id}`);
  }
  /** The project's branches; `fetch` fetches its remotes first. */
  branches(projectId: string, fetch = false) {
    return this.call<BranchList>('GET', `/api/projects/${projectId}/branches${fetch ? '?fetch=1' : ''}`);
  }
  /** Checks out a branch in the project's folder (`ref`: git's full name of it). */
  switchBranch(projectId: string, ref: string) {
    return this.call<{ branch: string; created: boolean; project: Project }>('POST', `/api/projects/${projectId}/switch`, { ref });
  }
  /** Scans a commit of the project for its schema, unless it was; answers once it is. */
  scanCommit(projectId: string, sha: string) {
    return this.call<{ sha: string }>('POST', `/api/projects/${projectId}/map/commit`, { sha });
  }
  map(projectId: string) {
    return this.call<MapView>('GET', `/api/projects/${projectId}/map`);
  }
  setPackages(projectId: string, packages: string[]) {
    return this.call<MapView>('PATCH', `/api/projects/${projectId}/map`, { packages });
  }
  scan(projectId: string) {
    return this.call<MapView>('POST', `/api/projects/${projectId}/map/scan`, {});
  }
  stopScan(projectId: string) {
    return this.call<MapView>('POST', `/api/projects/${projectId}/map/scan/stop`, {});
  }
  /** Tells the hub what the person has in sight on a surface (the map, the files); null once they leave it. */
  setSight(projectId: string, surface: SurfaceName, sight: MapSight | FilesSight | GitHubSight | AppSight | null) {
    return sight === null
      ? this.call<object>('DELETE', `/api/projects/${projectId}/${surface}/sight`)
      : this.call<object>('PUT', `/api/projects/${projectId}/${surface}/sight`, sight);
  }
  /** The project's GitHub as the hub last read it; `fresh` reads it again when it is a while old (the stream brings it). */
  github(projectId: string, fresh = false) {
    return this.call<GitHubView>('GET', `/api/projects/${projectId}/github${fresh ? '?fresh=1' : ''}`);
  }
  refreshGitHub(projectId: string) {
    return this.call<GitHubView>('POST', `/api/projects/${projectId}/github/refresh`, {});
  }
  githubItem(projectId: string, number: number) {
    return this.call<GitHubDetail>('GET', `/api/projects/${projectId}/github/items/${number}`);
  }
  /** Changes an item on GitHub, as the person asks on the surface: answers the project's GitHub with the change. */
  editGitHub(projectId: string, number: number, change: GitHubEdit) {
    return this.call<GitHubView>('POST', `/api/projects/${projectId}/github/items/${number}`, change);
  }
  /** A chat's app, or the project's own (`chatId` null): what its launch file names, and how its servers are doing (the stream brings the changes). */
  app(projectId: string, chatId: string | null) {
    return this.call<AppView>('GET', `/api/projects/${projectId}/app${chatId === null ? '' : `?chat=${encodeURIComponent(chatId)}`}`);
  }
  /** Sets the workflows whose changes the project's own app runs, in their order, or the branch it is on. */
  setAppWorkflows(projectId: string, change: { base?: string; workflows?: readonly string[] }) {
    return this.call<AppView>('PUT', `/api/projects/${projectId}/app/workflows`, change);
  }
  /** Starts the app. Commands the person has not started before start only with `print`: they read them first. */
  startApp(projectId: string, chatId: string | null, print?: string) {
    return this.call<AppView>('POST', `/api/projects/${projectId}/app/start`, { chat: chatId, print });
  }
  restartApp(projectId: string, chatId: string | null, print?: string) {
    return this.call<AppView>('POST', `/api/projects/${projectId}/app/restart`, { chat: chatId, print });
  }
  stopApp(projectId: string, chatId: string | null) {
    return this.call<AppView>('POST', `/api/projects/${projectId}/app/stop`, { chat: chatId });
  }
  /** Sends the person's marks on the app to the workflow's chat, or a side chat of it, as their message (the hub words it). */
  sendMarkup(chatId: string, markup: MarkupSend, to = chatId) {
    return this.call<Chat>('POST', `/api/chats/${chatId}/markup`, to === chatId ? markup : { ...markup, to });
  }
  /** Shows another of the app's servers. */
  showServer(projectId: string, chatId: string | null, server: string) {
    return this.call<AppView>('POST', `/api/projects/${projectId}/app/server`, { chat: chatId, server });
  }
  chats(projectId: string, archived = false) {
    return this.call<Chat[]>('GET', `/api/projects/${projectId}/chats${archived ? '?archived=1' : ''}`);
  }
  createChat(projectId: string, input: { title?: string; model?: string; effort?: string; auto?: boolean; permissionMode?: string; base?: string } = {}) {
    return this.call<Chat>('POST', `/api/projects/${projectId}/chats`, input);
  }
  allChats(archived = false) {
    return this.call<Chat[]>('GET', `/api/chats${archived ? '?archived=1' : ''}`);
  }
  chat(id: string) {
    return this.call<Chat>('GET', `/api/chats/${id}`);
  }
  rename(id: string, title: string) {
    return this.call<Chat>('PATCH', `/api/chats/${id}`, { title });
  }
  setVerbose(id: string, verbose: boolean) {
    return this.call<Chat>('PATCH', `/api/chats/${id}`, { verbose });
  }
  events(id: string, options: { after?: number; last?: number } = {}) {
    const query = new URLSearchParams();
    if (options.after !== undefined) query.set('after', String(options.after));
    if (options.last !== undefined) query.set('last', String(options.last));
    return this.call<ChatEvent[]>('GET', `/api/chats/${id}/events?${query}`);
  }
  commands(id: string) {
    return this.call<Command[]>('GET', `/api/chats/${id}/commands`);
  }
  /** What to use when: every skill, with a plain line for each. */
  skills() {
    return this.call<SkillsView>('GET', '/api/skills');
  }
  /** What the person could add, and what they added. */
  addable() {
    return this.call<AddView>('GET', '/api/skills/more');
  }
  /** What got the most stars on GitHub lately, of what could be a source. */
  popularSkills() {
    return this.call<PopularView>('GET', '/api/skills/popular');
  }
  /** What is in a plugin, before it is installed. */
  lookInto(id: string) {
    return this.call<PluginContents>('GET', `/api/skills/more/look?id=${encodeURIComponent(id)}`);
  }
  /** Installs a plugin as it was shown (`print`), for all the person's projects. */
  addPlugin(id: string, print: string) {
    return this.call<AddView>('POST', '/api/skills/more/install', { id, print });
  }
  updatePlugin(id: string) {
    return this.call<AddView>('POST', '/api/skills/more/update', { id });
  }
  removePlugin(id: string) {
    return this.call<AddView>('POST', '/api/skills/more/remove', { id });
  }
  /** Adds a repository on GitHub as a source of plugins. */
  addSource(repo: string) {
    return this.call<AddView>('POST', '/api/skills/more/sources', { repo });
  }
  removeSource(name: string) {
    return this.call<AddView>('POST', '/api/skills/more/sources/remove', { name });
  }
  screen(id: string) {
    return this.call<{ text: string }>('GET', `/api/chats/${id}/screen`);
  }
  /**
   * Sends a message, or queues it while Claude works; `spoken` when the person said it in voice mode, `files` the names
   * of files attached to the chat (`attach`), which the message names for Claude to read.
   */
  send(id: string, text: string, spoken = false, files: readonly string[] = []) {
    return this.call<Chat>('POST', `/api/chats/${id}/send`, { text, ...(spoken ? { spoken } : {}), ...(files.length > 0 ? { files } : {}) });
  }
  /**
   * Attaches a file to the chat, for a message to name: the hub keeps it where the chat's Claude may read it. Its bytes
   * are read here and go past Angular's service worker: a worker is handed a picked file by reference, which a phone's
   * may not be able to read, and it answers any failure with a bare 504.
   */
  async attach(id: string, file: Blob, name: string): Promise<Attached> {
    const response = await fetch(`/api/chats/${id}/attached?name=${encodeURIComponent(name)}&ngsw-bypass=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-ci': '1' },
      body: await file.arrayBuffer(),
    });
    const text = await response.text();
    const parsed = (text ? JSON.parse(text) : null) as (Attached & { error?: string }) | null;
    if (!response.ok || parsed === null) throw new ApiError(parsed?.error ?? `${response.status} ${response.statusText}`);
    return parsed;
  }
  /** A file attached to the chat: a picture for an `<img>`, anything else to download. */
  attachedUrl(id: string, name: string): string {
    return `/api/chats/${encodeURIComponent(id)}/attached?name=${encodeURIComponent(name)}`;
  }
  unqueue(id: string, index: number) {
    return this.call<Chat>('POST', `/api/chats/${id}/unqueue`, { index });
  }
  /** Sends what is queued now, as Ctrl+X Ctrl+S does at the terminal: Claude stops, and the queue goes as one message. */
  sendNow(id: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/send-now`, {});
  }
  interrupt(id: string) {
    return this.call<null>('POST', `/api/chats/${id}/interrupt`, {});
  }
  keys(id: string, keys: string[]) {
    return this.call<null>('POST', `/api/chats/${id}/keys`, { keys });
  }
  /** Shift+Tab in the chat's terminal: the next permission mode. The chat's `permissionMode` follows. */
  cycleMode(id: string) {
    return this.call<null>('POST', `/api/chats/${id}/mode`, {});
  }
  start(id: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/start`, {});
  }
  stop(id: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/stop`, {});
  }
  archive(id: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/archive`, {});
  }
  /** Archives many at once, answered once they are out of the lists: those that could not be are told with why. */
  archiveMany(ids: readonly string[]) {
    return this.call<{ archived: Chat[]; failed: { id: string; error: string }[] }>('POST', '/api/chats/archive', { ids });
  }
  /**
   * Branches a side chat off a workflow's main chat: at the end of a turn (`turn`, its event), or from now. With `move`,
   * what followed that turn leaves the main chat and is the side chat's.
   */
  branchOff(id: string, options: { turn?: number; move?: boolean } = {}) {
    return this.call<Chat>('POST', `/api/chats/${id}/sides`, options);
  }
  /** Has a side chat's Claude draft its conclusion for the main chat. */
  conclusion(id: string) {
    return this.call<Conclusion>('POST', `/api/chats/${id}/conclusion`, {});
  }
  /** Closes a side chat, its conclusion going to the main chat as a message where there is one: its workflow, after. */
  closeSide(id: string, conclusion = '') {
    return this.call<Chat>('POST', `/api/chats/${id}/close`, conclusion === '' ? {} : { conclusion });
  }
  /** Takes away a new workflow left with nothing sent in it; the hub keeps one used in any way, and says which. */
  discard(id: string) {
    return this.call<{ discarded: boolean }>('POST', `/api/chats/${id}/discard`, {});
  }
  /** Answers a permission request (`allow`, `always`), or Claude's questions: `answers` in their order, or a decline. */
  /** Answers a request: a permission, Claude's questions (`answers`), or its plan; a refusal may say why (`message`). */
  /** Where the pull request of a work Claude presented stands now. */
  workStatus(id: string, workId: string) {
    return this.call<WorkStatus>('GET', `/api/chats/${id}/works/${workId}`);
  }
  /** Accepts a work: the hub merges its pull request. */
  acceptWork(id: string, workId: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/works/${workId}/accept`, {});
  }
  /** Sends a work back, the note going to Claude as the person's message. */
  returnWork(id: string, workId: string, note: string) {
    return this.call<Chat>('POST', `/api/chats/${id}/works/${workId}/return`, { note });
  }
  /** A project's chains, newest first: those in sight, or those archived. */
  chains(projectId: string, archived = false) {
    return this.call<Chain[]>('GET', `/api/projects/${projectId}/chains${archived ? '?archived=1' : ''}`);
  }
  /** Changes a draft: its title, goal and steps, in their order. */
  editChain(id: string, patch: { title?: string; goal?: string; steps?: { title: string; brief: string; after: number[] }[]; atOnce?: number }) {
    return this.call<Chain>('PATCH', `/api/chains/${id}`, patch);
  }
  /** New chain: a milestone's open issues as packages, in the order they come after each other. */
  chainPackages(projectId: string, milestone: number) {
    return this.call<ChainPackages>('GET', `/api/projects/${projectId}/chains/milestones/${milestone}`);
  }
  /** New chain: the packages chosen run onto the branch, each after those it needs, starting now. */
  runChain(projectId: string, run: ChainRun) {
    return this.call<Chain>('POST', `/api/projects/${projectId}/chains`, run);
  }
  chainAction(id: string, action: ChainAction) {
    return this.call<Chain>('POST', `/api/chains/${id}/${action}`, {});
  }
  answer(id: string, askId: string, answer: Answer) {
    return this.call<null>('POST', `/api/chats/${id}/asks/${askId}`, {
      allow: answer.allow,
      always: answer.always === true,
      ...(answer.answers ? { answers: answer.answers } : {}),
      ...(answer.message ? { message: answer.message } : {}),
    });
  }
  /** A folder of the project: as it is, or `at` a commit (a branch looked at), as git has it there. */
  tree(projectId: string, path: string, at: string | null = null) {
    return this.call<Listing>('GET', `/api/projects/${projectId}/tree?path=${encodeURIComponent(path)}${atParam(at)}`);
  }
  file(projectId: string, path: string, at: string | null = null) {
    return this.call<FileText>('GET', `/api/projects/${projectId}/file?path=${encodeURIComponent(path)}${atParam(at)}`);
  }
  /** A file opened in its app on the hub's machine, or a file or folder shown in its folder there (`reveal`). */
  openFile(projectId: string, path: string, reveal: boolean) {
    return this.call<{ way: 'open' | 'text' | 'reveal' }>('POST', `/api/projects/${projectId}/open`, { path, reveal });
  }
  /** An image of the project, as it is (or `at` a commit), for an `<img>`. */
  rawUrl(projectId: string, path: string, at: string | null = null): string {
    return `/api/projects/${projectId}/raw?path=${encodeURIComponent(path)}${atParam(at)}`;
  }
  /** An image a tool result held (a screenshot), for an `<img>`. No file extension: the service worker keeps none of it. */
  imageUrl(id: string): string {
    return `/api/images/${encodeURIComponent(id)}`;
  }
  /** Go to file: fuzzy matches on the path, the best first; `total` counts the project's files. */
  find(projectId: string, query: string, limit = 50, at: string | null = null) {
    return this.call<{ files: Found[]; total: number }>('GET', `/api/projects/${projectId}/find?q=${encodeURIComponent(query)}&limit=${limit}${atParam(at)}`);
  }
  /** Search the project's files for a line; aborting the signal stops the search on the Mac too. */
  grep(projectId: string, query: string, options: { regex?: boolean; caseSensitive?: boolean; at?: string | null } = {}, signal?: AbortSignal) {
    const search = new URLSearchParams({ q: query });
    if (options.regex) search.set('regex', '1');
    if (options.caseSensitive) search.set('case', '1');
    if (options.at) search.set('at', options.at);
    return this.call<{ matches: GrepMatch[]; truncated?: true }>('GET', `/api/projects/${projectId}/grep?${search}`, undefined, signal);
  }
  /** The turns of the last days, of one project (by its path) or of all. */
  usage(days: number, project: string | null = null) {
    return this.call<UsageReport>('GET', `/api/usage?days=${days}${project === null ? '' : `&project=${encodeURIComponent(project)}`}`);
  }
  /** The hub's key, which a push subscription is made with (VAPID). */
  pushKey() {
    return this.call<{ publicKey: string }>('GET', '/api/push');
  }
  /** Notifications on this device. A new one gets a first notification at once, or the push service's refusal. */
  subscribePush(subscription: PushSubscriptionJSON) {
    return this.call<null>('POST', '/api/push/subscribe', subscription);
  }
  unsubscribePush(endpoint: string) {
    return this.call<null>('POST', '/api/push/unsubscribe', { endpoint });
  }
  /**
   * Which chat someone is using in this window, or null. Sent with keepalive, so that the last word still goes as the
   * page hides; if it is lost, a notification comes that was not needed.
   */
  presence(client: string, chat: string | null): void {
    fetch('/api/presence', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ci': '1' },
      body: JSON.stringify({ client, chat }),
      keepalive: true,
    }).catch(() => undefined);
  }
}
