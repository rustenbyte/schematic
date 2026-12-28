import { Injectable, signal, type WritableSignal } from '@angular/core';
import type { AppShow, GitHubShow, MapShow } from '../api';

/** Two commits to compare on a workflow's schema, opened at a sheet: the change of a work Claude presented. */
export type Comparison = { chatId: string; base: string; head: string; sheet: string };

/**
 * A show asked for again from a chat (a click on its card), for that workflow's view: the view takes it as it opens,
 * or at once when it is open. Each show names its chat, and only that workflow's view takes it.
 */
@Injectable({ providedIn: 'root' })
export class Shows {
  readonly asked = signal<MapShow | null>(null);
  readonly askedGitHub = signal<GitHubShow | null>(null);
  readonly askedApp = signal<AppShow | null>(null);
  readonly askedComparison = signal<Comparison | null>(null);

  ask(show: MapShow): void {
    this.asked.set(show);
  }

  /** The show asked for on this workflow's schema, once: null when none is. */
  take(chatId: string): MapShow | null {
    return once(this.asked, chatId);
  }

  askGitHub(show: GitHubShow): void {
    this.askedGitHub.set(show);
  }

  /** The show asked for on this workflow's GitHub view, once. */
  takeGitHub(chatId: string): GitHubShow | null {
    return once(this.askedGitHub, chatId);
  }

  askApp(show: AppShow): void {
    this.askedApp.set(show);
  }

  /** The show asked for on this workflow's app, once. */
  takeApp(chatId: string): AppShow | null {
    return this.askedApp()?.shared ? null : once(this.askedApp, chatId);
  }

  /** The show asked for on a project's own app, once: one a workflow of the project's (`own`) showed there. */
  takeSharedApp(own: (chatId: string) => boolean): AppShow | null {
    const show = this.askedApp();
    return show?.shared && own(show.chatId) ? once(this.askedApp, show.chatId) : null;
  }

  /** Asks the workflow's schema to compare two commits: a work's card. */
  askComparison(comparison: Comparison): void {
    this.askedComparison.set(comparison);
  }

  /** The comparison asked for on this workflow's schema, once. */
  takeComparison(chatId: string): Comparison | null {
    return once(this.askedComparison, chatId);
  }
}

function once<T extends { chatId: string }>(asked: WritableSignal<T | null>, chatId: string): T | null {
  const show = asked();
  if (show === null || show.chatId !== chatId) return null;
  asked.set(null);
  return show;
}
