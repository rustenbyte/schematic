import { inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { Project } from '../api';
import { Workspace } from '../workspace';

/** What a link on github.com points at that the GitHub surface shows: an issue or pull request, or a milestone. */
export type GitHubTarget = { repo: string; item: number } | { repo: string; milestone: number };

const LINK = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/(issues|pull|milestone)\/(\d+)(?:[/?#]|$)/i;

/**
 * What a link to github.com points at, when the GitHub surface can show it: an issue or a pull request (its files,
 * commits or a comment included), or a milestone. The repository is lower case, as GitHub takes it either way.
 */
export function gitHubTarget(href: string): GitHubTarget | null {
  const found = LINK.exec(href);
  if (found === null) return null;
  const [, owner, name, kind, digits] = found as unknown as [string, string, string, string, string];
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const repo = `${owner}/${name.replace(/\.git$/i, '')}`.toLowerCase();
  return kind.toLowerCase() === 'milestone' ? { repo, milestone: number } : { repo, item: number };
}

/** The project a link to `repo` opens in: the one in sight when it is on that repository, else the first that is. */
export function projectFor(projects: readonly Project[], repo: string, current: string | null): Project | null {
  const on = projects.filter((project) => project.github?.toLowerCase() === repo);
  return on.find((project) => project.id === current) ?? on[0] ?? null;
}

/**
 * Links to a project's own GitHub, as Claude writes them in a chat or GitHub has them in an item: they open on the
 * project's GitHub surface, an issue or pull request in its Item tab, rather than on github.com.
 */
@Injectable({ providedIn: 'root' })
export class GitHubLinks {
  private readonly workspace = inject(Workspace);
  private readonly router = inject(Router);
  /** The item a link asked for, for the project's GitHub surface to bring its Item tab into sight, once. */
  readonly asked = signal<{ projectId: string; number: number } | null>(null);

  /** Opens a link on the project's GitHub surface: false when it is not one of a project's (it opens on github.com). */
  open(href: string): boolean {
    const target = gitHubTarget(href);
    if (target === null) return false;
    const project = projectFor(this.workspace.projects(), target.repo, this.current());
    if (project === null) return false;
    // Already there, the view stays as the person has it; from elsewhere the surface opens as it would.
    const here = this.router.url.split(/[?#]/)[0] === `/p/${project.id}/github`;
    if ('item' in target) {
      this.asked.set({ projectId: project.id, number: target.item });
      void this.router.navigate(['/p', project.id, 'github'], { queryParams: { item: target.item }, ...(here ? { queryParamsHandling: 'merge' } : {}) });
    } else {
      void this.router.navigate(['/p', project.id, 'github'], { queryParams: { view: 'milestones', milestone: target.milestone }, ...(here ? { queryParamsHandling: 'merge' } : {}) });
    }
    return true;
  }

  /** The item a link asked for on this project's GitHub, once: null when none was. */
  take(projectId: string): number | null {
    const asked = this.asked();
    if (asked === null || asked.projectId !== projectId) return null;
    this.asked.set(null);
    return asked.number;
  }

  /** The project of the page in sight: a surface of it, or one of its chats. */
  private current(): string | null {
    const [, kind, id] = (this.router.url.split(/[?#]/)[0] ?? '').split('/');
    if (id === undefined || id === '') return null;
    if (kind === 'p') return decodeURIComponent(id);
    if (kind === 'c') return this.workspace.chat(decodeURIComponent(id))?.projectId ?? null;
    return null;
  }
}
