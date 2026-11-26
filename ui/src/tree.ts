/** A sheet in the folder tree: its id, and the id of the sheet of the folder that holds it. */
export interface Node {
  readonly id: string;
  readonly parent: string | null;
}

/** The sheets each sheet holds, in the order given; the top sheet is held by `null`. */
export function childrenOf<T extends Node>(nodes: readonly T[]): Map<string | null, T[]> {
  const found = new Map<string | null, T[]>();
  for (const node of nodes) {
    found.set(node.parent, [...(found.get(node.parent) ?? []), node]);
  }
  return found;
}

/** The sheets from the top down to the one asked for, both included; empty for a sheet the tree does not have. */
export function pathTo<T extends Node>(nodes: readonly T[], id: string): T[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const path: T[] = [];
  const seen = new Set<string>();
  for (let node = byId.get(id); node !== undefined && !seen.has(node.id); node = node.parent === null ? undefined : byId.get(node.parent)) {
    seen.add(node.id);
    path.unshift(node);
  }
  return path;
}

/**
 * The sheet to open for an id: the sheet itself, else the nearest folder that holds it, as a flag may name a file
 * (`backend.vocabulary` opens `backend`), else the top sheet.
 */
export function nearestSheet(nodes: readonly Node[], id: string): string {
  const ids = new Set(nodes.map((node) => node.id));
  for (let name = id; name; name = name.slice(0, Math.max(0, name.lastIndexOf(".")))) {
    if (ids.has(name)) {
      return name;
    }
  }
  return nodes.find((node) => node.parent === null)?.id ?? id;
}

/** The sheet above, or null on the top sheet. */
export function parentOf(nodes: readonly Node[], id: string): string | null {
  return nodes.find((node) => node.id === id)?.parent ?? null;
}
