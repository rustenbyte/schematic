import type { OutlineNode, Status } from './api';

/** What the tree says beside a node: a folder's files, or in a comparison its changes and what became of it. */
export interface Mark {
  readonly count: string;
  readonly status: Status;
}

/** A row of the schema's tree as it is shown: a node, how deep it stands, and whether what it holds is in sight. */
export interface TreeRow {
  readonly node: OutlineNode;
  readonly depth: number;
  /** Whether it holds other nodes: only then it opens and closes. */
  readonly holds: boolean;
  readonly open: boolean;
  readonly count: string;
  readonly status: Status;
}

/** The nodes each node holds, in the order given; the top node is held by `null`. */
function held(nodes: readonly OutlineNode[]): Map<string | null, OutlineNode[]> {
  const known = new Set(nodes.map((node) => node.key));
  const found = new Map<string | null, OutlineNode[]>();
  for (const node of nodes) {
    // A node whose holder the tree does not have stands at the top, rather than being lost.
    const holder = node.holder !== null && known.has(node.holder) ? node.holder : null;
    found.set(holder, [...(found.get(holder) ?? []), node]);
  }
  return found;
}

/**
 * The rows of the tree: every node whose holders are all open, each under the node that holds it, in the order the
 * outline gives them (a folder's subfolders before its files). The top folder is always open: it is the project.
 */
export function treeRows(
  nodes: readonly OutlineNode[],
  expanded: ReadonlySet<string>,
  marks: ReadonlyMap<string, Mark> = new Map(),
): TreeRow[] {
  const children = held(nodes);
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const visit = (holder: string | null, depth: number): void => {
    for (const node of children.get(holder) ?? []) {
      if (seen.has(node.key)) continue;
      seen.add(node.key);
      const holds = children.has(node.key);
      const open = holds && (depth === 0 || expanded.has(node.key));
      const mark = marks.get(node.key);
      rows.push({ node, depth, holds, open, count: mark?.count ?? '', status: mark?.status ?? 'same' });
      if (open) visit(node.key, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** The nodes that hold a node, from the top down; empty for the top node, or one the tree does not have. */
export function holdersOf(nodes: readonly OutlineNode[], key: string): string[] {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const path: string[] = [];
  const seen = new Set<string>([key]);
  for (let holder = byKey.get(key)?.holder ?? null; holder !== null && !seen.has(holder); holder = byKey.get(holder)?.holder ?? null) {
    if (!byKey.has(holder)) break;
    seen.add(holder);
    path.unshift(holder);
  }
  return path;
}

/**
 * The row that stands for an element selected on the drawing: its own (a file, a class), else none. A folder is
 * marked by the sheet that is open, not by what is selected on it.
 */
export function rowOf(nodes: readonly OutlineNode[], id: string | null): string | null {
  if (id === null) return null;
  return nodes.find((node) => node.kind !== 'folder' && node.key === id)?.key ?? nodes.find((node) => node.kind !== 'folder' && node.id === id)?.key ?? null;
}

/** What an arrow key does in the tree, from the row in focus. */
export type TreeStep = { readonly focus: string } | { readonly toggle: string } | null;

/**
 * The step a key takes in the tree, as a tree of files takes it: up and down by row, right opens a closed node or goes
 * to the first node it holds, left closes an open node or goes to the node that holds it, Home and End to the ends.
 */
export function treeStep(rows: readonly TreeRow[], focused: string | null, key: string): TreeStep {
  const index = rows.findIndex((row) => row.node.key === focused);
  const row = rows[index];
  const at = (to: number): TreeStep => {
    const target = rows[Math.max(0, Math.min(rows.length - 1, to))];
    return target === undefined ? null : { focus: target.node.key };
  };
  switch (key) {
    case 'ArrowDown':
      return at(index + 1);
    case 'ArrowUp':
      return at(index < 0 ? 0 : index - 1);
    case 'Home':
      return at(0);
    case 'End':
      return at(rows.length - 1);
    case 'ArrowRight':
      if (row === undefined || !row.holds) return null;
      // The top folder is always open: right goes into it.
      return row.open ? at(index + 1) : { toggle: row.node.key };
    case 'ArrowLeft': {
      if (row === undefined) return null;
      if (row.open && row.depth > 0) return { toggle: row.node.key };
      for (let n = index - 1; n >= 0; n--) {
        const above = rows[n];
        if (above !== undefined && above.depth === row.depth - 1) return { focus: above.node.key };
      }
      return null;
    }
    default:
      return null;
  }
}
