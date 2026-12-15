import { Injectable, signal, type WritableSignal } from '@angular/core';
import type { AppShow, GitHubShow, MapShow } from '../api';

/**
 * A show asked for again from a chat (a click on its card), for that workflow's view: the view takes it as it opens,
 * or at once when it is open. Each show names its chat, and only that workflow's view takes it.
 */
@Injectable({ providedIn: 'root' })
export class Shows {
  readonly asked = signal<MapShow | null>(null);
  readonly askedGitHub = signal<GitHubShow | null>(null);
  readonly askedApp = signal<AppShow | null>(null);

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
    return once(this.askedApp, chatId);
  }
}

function once<T extends { chatId: string }>(asked: WritableSignal<T | null>, chatId: string): T | null {
  const show = asked();
  if (show === null || show.chatId !== chatId) return null;
  asked.set(null);
  return show;
}
