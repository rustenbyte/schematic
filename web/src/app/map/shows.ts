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
