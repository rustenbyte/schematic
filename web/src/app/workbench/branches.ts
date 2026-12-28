import { inject, Injectable, signal } from '@angular/core';
import { Api, type Branch, type BranchList } from '../api';
import { Workspace } from '../workspace';

/** A branch a project's page looks at in place of its folder: its name, git's name of it, its remote, the commit read. */
export type Viewed = Pick<Branch, 'name' | 'ref' | 'remote' | 'sha'>;

/** Where this tab keeps the branch each project's page looks at, by the project's id. */
export const VIEWED_KEY = 'ci.branch.';

/** The branches whose name holds every word typed, case ignored, in the order given. */
export function filterBranches(branches: readonly Branch[], query: string): Branch[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return branches.filter((branch) => words.every((word) => branch.name.toLowerCase().includes(word)));
}

/** Whether a branch is the one the folder has checked out: looking at it is looking at the folder. */
export function isCheckedOut(list: Pick<BranchList, 'current'> | undefined, ref: string): boolean {
  return list?.current != null && ref === `refs/heads/${list.current}`;
}

/** The branch of the folder's own that switching to a branch checks out: itself, or one named as the remote's. */
export function localName(branch: Pick<Branch, 'name' | 'remote'>): string {
  return branch.remote === null ? branch.name : branch.name.slice(branch.remote.length + 1);
}

/** What a branch's row says of it beside its name: checked out, or how it stands against the remote's it follows. */
export function branchNote(branch: Branch, list: Pick<BranchList, 'current'> | undefined): string {
  if (isCheckedOut(list, branch.ref)) return 'checked out';
  const ahead = branch.ahead ? `${branch.ahead} ahead` : '';
  const behind = branch.behind ? `${branch.behind} behind` : '';
  return [ahead, behind].filter(Boolean).join(', ');
}

/**
 * The branch a project's own app is on, being chosen: one of `remote`'s, `base` now. `workflows` counts those that
 * build on each, which can be in the app once it is there.
 */
export type AppBranch = {
  readonly remote: string;
  readonly base: string | null;
  readonly workflows: ReadonlyMap<string, number>;
  readonly choose: (name: string) => void;
};

/** The branches a project's own app can be on, by the name workflows build on them by: those with workflows first. */
export function appBranches(branches: readonly Branch[], app: Pick<AppBranch, 'remote' | 'workflows'>): Branch[] {
  const all = branches.filter((branch) => branch.remote === app.remote).map((branch) => ({ ...branch, name: localName(branch) }));
  return [...all.filter((branch) => app.workflows.has(branch.name)), ...all.filter((branch) => !app.workflows.has(branch.name))];
}

/** What such a branch's row says beside its name: how many workflows build on it, and whether the folder is on it. */
export function appBranchNote(branch: Pick<Branch, 'name'>, app: Pick<AppBranch, 'workflows'>, list: Pick<BranchList, 'current'> | undefined): string {
  const count = app.workflows.get(branch.name) ?? 0;
  return [count === 0 ? '' : count === 1 ? '1 workflow' : `${count} workflows`, list?.current === branch.name ? "the folder's" : ''].filter(Boolean).join(', ');
}

/** Each commit's branch name, for the schema's states: the one looked at first, then the folder's own, then a remote's. */
export function namesOf(branches: readonly Branch[], viewed: Viewed | null): Map<string, string> {
  const names = new Map<string, string>();
  for (const branch of [...branches].sort((a, b) => Number(a.remote !== null) - Number(b.remote !== null))) {
    if (!names.has(branch.sha)) names.set(branch.sha, branch.name);
  }
  if (viewed !== null) names.set(viewed.sha, viewed.name);
  return names;
}

function stored(): Map<string, Viewed> {
  const found = new Map<string, Viewed>();
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (key === null || !key.startsWith(VIEWED_KEY)) continue;
      const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Viewed> | null;
      if (typeof value?.name === 'string' && typeof value.ref === 'string' && typeof value.sha === 'string') {
        const remote = typeof value.remote === 'string' ? value.remote : null;
        found.set(key.slice(VIEWED_KEY.length), { name: value.name, ref: value.ref, remote, sha: value.sha });
      }
    }
  } catch {
    // Nothing kept, or nothing readable: each page looks at its folder.
  }
  return found;
}

/**
 * The branch each project's page looks at: its folder as it is (none chosen), or another branch as git has it, which
 * its Schema and Files show without switching the folder. Kept for this tab, so a reload keeps it. A project's
 * folder can be switched to a branch too, where the hub allows it.
 */
@Injectable({ providedIn: 'root' })
export class ProjectBranches {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  /** Each project's branches, as last read. */
  readonly lists = signal<ReadonlyMap<string, BranchList>>(new Map());
  /**
   * The project whose branch picker is open, over the whole app (a top bar would hold it in): for the branch its page
   * looks at, or with `app` the one its own app is on.
   */
  readonly picking = signal<{ readonly projectId: string; readonly app?: AppBranch } | null>(null);
  private readonly chosen = signal<ReadonlyMap<string, Viewed>>(stored());

  /** The branch a project's page looks at; null for its folder as it is. */
  viewed(projectId: string): Viewed | null {
    return this.chosen().get(projectId) ?? null;
  }

  /** Reads the project's branches, `fetch` fetching its remotes first. A branch looked at that moved is followed. */
  async load(projectId: string, fetch = false): Promise<BranchList> {
    const list = await this.api.branches(projectId, fetch);
    this.lists.update((lists) => new Map(lists).set(projectId, list));
    const viewed = this.viewed(projectId);
    if (viewed !== null) {
      const now = list.branches.find((branch) => branch.ref === viewed.ref);
      if (isCheckedOut(list, viewed.ref)) this.keep(projectId, null);
      else if (now !== undefined && now.sha !== viewed.sha) this.keep(projectId, { ...viewed, sha: now.sha });
    }
    return list;
  }

  /** Looks at a branch on the project's page; the one its folder has checked out, or null, is the folder itself. */
  choose(projectId: string, branch: Branch | null): void {
    const list = this.lists().get(projectId);
    this.keep(projectId, branch === null || isCheckedOut(list, branch.ref) ? null : { name: branch.name, ref: branch.ref, remote: branch.remote, sha: branch.sha });
  }

  /** Checks out a branch in the project's folder; the page then looks at the folder, on it. */
  async switchTo(projectId: string, ref: string): Promise<void> {
    await this.api.switchBranch(projectId, ref);
    this.keep(projectId, null);
    await Promise.all([this.workspace.refresh(), this.load(projectId).catch(() => undefined)]);
  }

  private keep(projectId: string, viewed: Viewed | null): void {
    const next = new Map(this.chosen());
    if (viewed === null) next.delete(projectId);
    else next.set(projectId, viewed);
    this.chosen.set(next);
    try {
      if (viewed === null) sessionStorage.removeItem(VIEWED_KEY + projectId);
      else sessionStorage.setItem(VIEWED_KEY + projectId, JSON.stringify(viewed));
    } catch {
      // Not kept past a reload; it is still looked at now.
    }
  }
}
