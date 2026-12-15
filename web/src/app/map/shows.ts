import { inject, Injectable, signal } from '@angular/core';
import type { AppShow, GitHubShow, MapShow } from '../api';
import { ChatAtHand } from '../workbench/at-hand';

/**
 * A show to put on a project's map, asked for from a chat (a click on its map card): the map takes it as it opens, or
 * at once when it is open.
 */
@Injectable({ providedIn: 'root' })
export class Shows {
  readonly asked = signal<{ projectId: string; show: MapShow } | null>(null);
  private readonly atHand = inject(ChatAtHand);
  /** A chat asked to be beside its project's map (its menu, its Map button): the map shows it in its dock. */
  readonly beside = signal<{ projectId: string; chatId: string } | null>(null);

  /** Makes the chat the one at hand in its project, and shows it in the map's dock: at once when open, else as it opens. */
  putBeside(projectId: string, chatId: string): void {
    this.atHand.set(projectId, chatId);
    this.beside.set({ projectId, chatId });
  }

  ask(projectId: string, show: MapShow): void {
    this.asked.set({ projectId, show });
  }

  /** The show asked for on this project's map, once: null when none is. */
  take(projectId: string): MapShow | null {
    const asked = this.asked();
    if (asked === null || asked.projectId !== projectId) return null;
    this.asked.set(null);
    return asked.show;
  }

  /** A show to put on a project's GitHub surface, asked for from a chat (a click on its card). */
  readonly askedGitHub = signal<{ projectId: string; show: GitHubShow } | null>(null);

  askGitHub(projectId: string, show: GitHubShow): void {
    this.askedGitHub.set({ projectId, show });
  }

  /** The show asked for on this project's GitHub surface, once: null when none is. */
  takeGitHub(projectId: string): GitHubShow | null {
    const asked = this.askedGitHub();
    if (asked === null || asked.projectId !== projectId) return null;
    this.askedGitHub.set(null);
    return asked.show;
  }

  /** A show to put on a chat's app, asked for from the chat (a click on its card). */
  readonly askedApp = signal<{ projectId: string; show: AppShow } | null>(null);

  askApp(projectId: string, show: AppShow): void {
    this.askedApp.set({ projectId, show });
  }

  /** The show asked for on this project's app, once: null when none is. */
  takeApp(projectId: string): AppShow | null {
    const asked = this.askedApp();
    if (asked === null || asked.projectId !== projectId) return null;
    this.askedApp.set(null);
    return asked.show;
  }
}
