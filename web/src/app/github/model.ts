import type { GitHubItem, GitHubMilestone, GitHubProject } from '../api';

export type GitHubViewName = 'milestones' | 'board' | 'issues';
export const VIEWS: readonly { id: GitHubViewName; label: string; icon: 'milestone' | 'board' | 'issue' }[] = [
  { id: 'milestones', label: 'Milestones', icon: 'milestone' },
  { id: 'board', label: 'Board', icon: 'board' },
  { id: 'issues', label: 'Issues & PRs', icon: 'issue' },
];

export function isView(value: string | undefined): value is GitHubViewName {
  return value === 'milestones' || value === 'board' || value === 'issues';
}

export type ItemFilter = {
  state: 'open' | 'closed' | 'all';
  kind: 'all' | 'issue' | 'pr';
  /** A milestone's number, or null for any. */
  milestone: number | null;
  query: string;
};

/**
 * The items a filter keeps. The text matches `#12` or `12` by number, and otherwise each of its words must be in the
 * title, a label, an assignee or the author.
 */
export function filterItems(items: readonly GitHubItem[], filter: ItemFilter): GitHubItem[] {
  const query = filter.query.trim().toLowerCase();
  const number = /^#?(\d+)$/.exec(query);
  const words = query.split(/\s+/).filter((word) => word !== '');
  return items.filter((item) => {
    if (filter.state === 'open' && item.state !== 'open') return false;
    if (filter.state === 'closed' && item.state === 'open') return false;
    if (filter.kind !== 'all' && item.kind !== filter.kind) return false;
    if (filter.milestone !== null && item.milestone !== filter.milestone) return false;
    if (number !== null) return item.number === Number(number[1]);
    if (words.length === 0) return true;
    const text = [item.title, ...item.labels.map((label) => label.name), ...item.assignees, item.author ?? ''].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export type Column = { status: string | null; tone: string; items: GitHubItem[] };

/**
 * A Project's board: a column for each Status, in the project's order, then one for the items it has none for. Only
 * this repository's items are on it; the open first in each column, then the most recently changed.
 */
export function columns(project: GitHubProject, items: readonly GitHubItem[]): Column[] {
  const by = new Map<string | null, GitHubItem[]>([...project.statuses.map((status): [string, GitHubItem[]] => [status.name, []]), [null, []]]);
  for (const item of items) {
    const placed = item.projects.find((found) => found.project === project.number);
    if (placed === undefined) continue;
    const status = placed.status !== null && by.has(placed.status) ? placed.status : null;
    by.get(status)?.push(item);
  }
  const tone = new Map(project.statuses.map((status) => [status.name, status.color.toLowerCase()]));
  return [...by]
    .filter(([status, found]) => status !== null || found.length > 0)
    .map(([status, found]) => ({
      status,
      tone: status === null ? 'gray' : (tone.get(status) ?? 'gray'),
      items: [...found].sort((a, b) => (a.state === 'open') !== (b.state === 'open') ? (a.state === 'open' ? -1 : 1) : b.updatedAt.localeCompare(a.updatedAt)),
    }));
}

/** How much of a milestone is done, from 0 to 1; 0 for an empty one. */
export function progress(milestone: Pick<GitHubMilestone, 'open' | 'closed'>): number {
  const all = milestone.open + milestone.closed;
  return all === 0 ? 0 : milestone.closed / all;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a milestone is due, for the person: late once the day has passed while it is open. */
export function due(dueOn: string | null, now: number, open: boolean): { text: string; late: boolean } | null {
  if (dueOn === null) return null;
  const date = new Date(dueOn);
  const day = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${date.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${date.getUTCFullYear()}`}`;
  const late = open && date.getTime() + 24 * 3600 * 1000 <= now;
  return { text: late ? `Overdue since ${day}` : open ? `Due ${day}` : `Was due ${day}`, late };
}

/** A login as two letters, for a person shown without a picture: `mick-r` → MR, `rustenbyte` → RU. */
export function initials(login: string): string {
  const parts = login.split(/[-_.]/).filter((part) => part !== '');
  const letters = parts.length > 1 ? (parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '') : login.slice(0, 2);
  return letters.toUpperCase();
}

/** Text that reads on a label's colour (GitHub's hex, without `#`): dark on light, light on dark. */
export function labelInk(color: string): string {
  const hex = /^[0-9a-f]{6}$/i.test(color) ? color : '888888';
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return light > 0.55 ? '#1f2328' : '#ffffff';
}

/** A label's colour as CSS: the hex GitHub keeps, checked, so nothing but a colour reaches the style. */
export function labelColor(color: string): string {
  return /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : '#888888';
}

/** How a question about an item starts, as A puts it in the chat's box. */
export function aboutItem(item: Pick<GitHubItem, 'number' | 'title' | 'kind'>): string {
  return `About ${item.kind === 'pr' ? 'pull request' : 'issue'} #${item.number} “${item.title}”:`;
}

/** The next in a list from `current`, `delta` along; the first or the last when none is current. */
export function step(numbers: readonly number[], current: number | null, delta: number): number | null {
  if (numbers.length === 0) return null;
  const at = current === null ? -1 : numbers.indexOf(current);
  if (at === -1) return delta > 0 ? (numbers[0] ?? null) : (numbers.at(-1) ?? null);
  return numbers[Math.min(numbers.length - 1, Math.max(0, at + delta))] ?? null;
}

/**
 * The card an arrow key goes to on a board, given its columns' cards in order: ↑ ↓ along the column, ← → to the next
 * column with cards, at the same height or its last. With none selected, the first card.
 */
export function boardStep(columns: readonly (readonly number[])[], current: number | null, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): number | null {
  const full = columns.filter((column) => column.length > 0);
  const at = full.findIndex((column) => current !== null && column.includes(current));
  if (at === -1) return full[0]?.[0] ?? null;
  const column = full[at]!;
  if (key === 'ArrowUp' || key === 'ArrowDown') return step(column, current, key === 'ArrowUp' ? -1 : 1);
  const next = full[Math.min(full.length - 1, Math.max(0, at + (key === 'ArrowLeft' ? -1 : 1)))]!;
  return next[Math.min(column.indexOf(current!), next.length - 1)] ?? null;
}

/** When something happened, from now: "now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function since(iso: string, now: number): string {
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)} d ago`;
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
