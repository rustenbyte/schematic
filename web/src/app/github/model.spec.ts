import { describe, expect, it } from 'vitest';
import type { GitHubItem, GitHubProject, GitHubView } from '../api';
import { aboutItem, applyEdit, boardStep, columns, due, filterItems, initials, labelColor, labelInk, moveStatus, progress, since, step } from './model';

function item(number: number, extra: Partial<GitHubItem> = {}): GitHubItem {
  return {
    number,
    kind: 'issue',
    title: `Item ${number}`,
    state: 'open',
    draft: false,
    url: `https://github.com/acme/shop/issues/${number}`,
    author: 'ann',
    labels: [],
    assignees: [],
    milestone: null,
    updatedAt: `2026-12-0${number}T10:00:00Z`,
    projects: [],
    ...extra,
  };
}

const project: GitHubProject = {
  id: 'P1',
  number: 3,
  title: 'Shop',
  url: '',
  closed: false,
  statusField: 'F1',
  statuses: [
    { id: 'o1', name: 'Todo', color: 'GREEN' },
    { id: 'o2', name: 'Done', color: 'PURPLE' },
  ],
};

describe('filterItems', () => {
  const items = [
    item(1, { title: 'Checkout fails', labels: [{ name: 'bug', color: 'd73a4a' }], milestone: 1 }),
    item(2, { kind: 'pr', title: 'Pay with a card', assignees: ['bob'] }),
    item(3, { state: 'closed', title: 'Old cart', milestone: 1 }),
    item(4, { state: 'merged', kind: 'pr', title: 'Faster cart' }),
  ];
  const numbers = (found: GitHubItem[]) => found.map((one) => one.number);
  const all = { state: 'all', kind: 'all', milestone: null, query: '' } as const;

  it('keeps the open, the closed (merged too), or all', () => {
    expect(numbers(filterItems(items, { ...all, state: 'open' }))).toEqual([1, 2]);
    expect(numbers(filterItems(items, { ...all, state: 'closed' }))).toEqual([3, 4]);
    expect(numbers(filterItems(items, all))).toEqual([1, 2, 3, 4]);
  });

  it('keeps a kind, and a milestone', () => {
    expect(numbers(filterItems(items, { ...all, kind: 'pr' }))).toEqual([2, 4]);
    expect(numbers(filterItems(items, { ...all, milestone: 1 }))).toEqual([1, 3]);
  });

  it('finds by number, and by every word in the title, a label or a person', () => {
    expect(numbers(filterItems(items, { ...all, query: '#3' }))).toEqual([3]);
    expect(numbers(filterItems(items, { ...all, query: '2' }))).toEqual([2]);
    expect(numbers(filterItems(items, { ...all, query: 'cart' }))).toEqual([3, 4]);
    expect(numbers(filterItems(items, { ...all, query: 'BUG checkout' }))).toEqual([1]);
    expect(numbers(filterItems(items, { ...all, query: 'bob' }))).toEqual([2]);
  });
});

describe('columns', () => {
  it("is a column for each Status in the project's order, the open first, then those with no status", () => {
    const items = [
      item(1, { projects: [{ project: 3, item: 'I1', status: 'Done' }], state: 'closed' }),
      item(2, { projects: [{ project: 3, item: 'I2', status: 'Todo' }] }),
      item(3, { projects: [{ project: 3, item: 'I3', status: 'Done' }] }),
      item(4, { projects: [{ project: 3, item: 'I4', status: null }] }),
      item(5, { projects: [{ project: 9, item: 'I5', status: 'Todo' }] }),
      item(6),
    ];
    expect(columns(project, items).map((column) => [column.status, column.tone, column.items.map((one) => one.number)])).toEqual([
      ['Todo', 'green', [2]],
      ['Done', 'purple', [3, 1]],
      [null, 'gray', [4]],
    ]);
  });

  it('leaves out the column of no status when it is empty, and keeps an empty Status', () => {
    expect(columns(project, []).map((column) => column.status)).toEqual(['Todo', 'Done']);
  });
});

describe('milestones', () => {
  it('say how much is done', () => {
    expect(progress({ open: 3, closed: 1 })).toBe(0.25);
    expect(progress({ open: 0, closed: 0 })).toBe(0);
  });

  it('say when they are due, and when they are late', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(due(null, now, true)).toBeNull();
    expect(due('2026-12-20T00:00:00Z', now, true)).toEqual({ text: 'Due 20 Dec', late: false });
    expect(due('2027-01-15T00:00:00Z', now, true)).toEqual({ text: 'Due 15 Jan 2027', late: false });
    expect(due('2026-12-01T00:00:00Z', now, true)).toEqual({ text: 'Overdue since 1 Dec', late: true });
    expect(due('2026-12-01T00:00:00Z', now, false)).toEqual({ text: 'Was due 1 Dec', late: false });
    // Due today is not late yet.
    expect(due('2026-12-15T00:00:00Z', now, true)?.late).toBe(false);
  });
});

describe('people, labels and questions', () => {
  it('shows people by two letters', () => {
    expect([initials('rustenbyte'), initials('mick-r'), initials('a_b_c'), initials('x')]).toEqual(['RU', 'MR', 'AB', 'X']);
  });

  it("writes a label in a colour that reads on it, and takes nothing but a colour from GitHub", () => {
    expect(labelInk('ffffff')).toBe('#1f2328');
    expect(labelInk('d73a4a')).toBe('#ffffff');
    expect(labelColor('d73a4a')).toBe('#d73a4a');
    expect(labelColor('red;background:url(x)')).toBe('#888888');
  });

  it('starts a question about an item', () => {
    expect(aboutItem({ number: 12, title: 'Checkout fails', kind: 'issue' })).toBe('About issue #12 “Checkout fails”:');
    expect(aboutItem({ number: 5, title: 'Pay', kind: 'pr' })).toBe('About pull request #5 “Pay”:');
  });
});

describe('moving and time', () => {
  it('steps through a list, from its ends when nothing is selected', () => {
    expect(step([4, 7, 9], null, 1)).toBe(4);
    expect(step([4, 7, 9], null, -1)).toBe(9);
    expect(step([4, 7, 9], 7, 1)).toBe(9);
    expect(step([4, 7, 9], 9, 1)).toBe(9);
    expect(step([4, 7, 9], 4, -1)).toBe(4);
    expect(step([], 4, 1)).toBeNull();
  });

  it('moves on a board along a column, and across to the next column with cards at the same height', () => {
    const board = [[1, 2, 3], [], [4], [5, 6]];
    expect(boardStep(board, null, 'ArrowDown')).toBe(1);
    expect(boardStep(board, 1, 'ArrowDown')).toBe(2);
    expect(boardStep(board, 1, 'ArrowUp')).toBe(1);
    expect(boardStep(board, 3, 'ArrowRight')).toBe(4);
    expect(boardStep(board, 4, 'ArrowRight')).toBe(5);
    expect(boardStep(board, 6, 'ArrowRight')).toBe(6);
    expect(boardStep(board, 6, 'ArrowLeft')).toBe(4);
    expect(boardStep(board, 2, 'ArrowLeft')).toBe(2);
    expect(boardStep([[], []], null, 'ArrowDown')).toBeNull();
  });

  it('says how long ago', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(since('2026-12-15T11:59:30Z', now)).toBe('now');
    expect(since('2026-12-15T11:00:00Z', now)).toBe('1 h ago');
    expect(since('2026-12-15T11:55:00Z', now)).toBe('5 min ago');
    expect(since('2026-12-12T12:00:00Z', now)).toBe('3 d ago');
    expect(since('2026-10-01T12:00:00Z', now)).toBe('1 Oct 2026');
  });
});

describe('changes on the surface', () => {
  const view: GitHubView = {
    enabled: true,
    repo: 'acme/shop',
    url: '',
    fetchedAt: 1,
    error: null,
    refreshing: false,
    milestones: [
      { number: 1, title: 'Checkout', state: 'open', dueOn: null, description: '', url: '', open: 2, closed: 1 },
      { number: 2, title: 'Later', state: 'open', dueOn: null, description: '', url: '', open: 0, closed: 0 },
    ],
    items: [
      item(1, { milestone: 1, projects: [{ project: 3, item: 'I1', status: 'Todo' }] }),
      item(2, { milestone: 1 }),
      item(3, { milestone: 1, state: 'closed' }),
      item(4, { kind: 'pr', state: 'merged' }),
    ],
    projects: [project],
  };
  const counts = (shown: GitHubView) => shown.milestones.map((milestone) => [milestone.number, milestone.open, milestone.closed]);

  it('moves a card to another Status, and only on a board it is on', () => {
    const moved = applyEdit(view, 1, { project: 3, status: 'Done' });
    expect(moved.items[0]!.projects).toEqual([{ project: 3, item: 'I1', status: 'Done' }]);
    expect(applyEdit(view, 1, { project: 3, status: null }).items[0]!.projects[0]!.status).toBeNull();
    expect(applyEdit(view, 2, { project: 3, status: 'Done' })).toBe(view);
    expect(view.items[0]!.projects[0]!.status).toBe('Todo');
  });

  it('moves an item between milestones, and closes or reopens it, keeping the counts', () => {
    expect(counts(applyEdit(view, 2, { milestone: 2 }))).toEqual([
      [1, 1, 1],
      [2, 1, 0],
    ]);
    expect(counts(applyEdit(view, 2, { milestone: null }))).toEqual([
      [1, 1, 1],
      [2, 0, 0],
    ]);
    const closed = applyEdit(view, 1, { state: 'closed' });
    expect(closed.items[0]!.state).toBe('closed');
    expect(counts(closed)).toEqual([
      [1, 1, 2],
      [2, 0, 0],
    ]);
    expect(counts(applyEdit(view, 3, { state: 'open' }))).toEqual([
      [1, 3, 0],
      [2, 0, 0],
    ]);
  });

  it('leaves a merged pull request, and an item not there, as they are', () => {
    expect(applyEdit(view, 4, { state: 'open' })).toBe(view);
    expect(applyEdit(view, 99, { milestone: 2 })).toBe(view);
  });

  it('moves a card a column with Shift and an arrow, from no status to the first', () => {
    const statuses = ['Todo', 'In progress', 'Done'];
    expect(moveStatus(statuses, 'Todo', 1)).toBe('In progress');
    expect(moveStatus(statuses, 'Done', 1)).toBeUndefined();
    expect(moveStatus(statuses, 'Todo', -1)).toBeUndefined();
    expect(moveStatus(statuses, null, 1)).toBe('Todo');
    expect(moveStatus(statuses, null, -1)).toBeUndefined();
  });
});
