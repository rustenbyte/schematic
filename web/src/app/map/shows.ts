import { Injectable, signal } from '@angular/core';
import type { MapShow } from '../api';

/** Where the chat beside a project's map is kept. */
export function besideChatKey(projectId: string): string {
  return `ci.map.chat.${projectId}`;
}

/**
 * A show to put on a project's map, asked for from a chat (its "Show on the map"): the map takes it as it opens, or
 * at once when it is open.
 */
@Injectable({ providedIn: 'root' })
export class Shows {
  readonly asked = signal<{ projectId: string; show: MapShow } | null>(null);
  /** A chat asked to be beside its project's map (its menu, its Map button): the map shows it in its panel. */
  readonly beside = signal<{ projectId: string; chatId: string } | null>(null);

  /** Puts the chat beside its project's map, from now on: at once when the map is open, else as it opens. */
  putBeside(projectId: string, chatId: string): void {
    localStorage.setItem(besideChatKey(projectId), chatId);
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
}
