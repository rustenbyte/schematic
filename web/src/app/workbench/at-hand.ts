import { Injectable, signal } from '@angular/core';

/** Where the chat at hand in a project is kept. */
export function atHandKey(projectId: string): string {
  return `ci.chat.${projectId}`;
}

/** Where the map kept the chat beside it, before the workbench: read once, as the first chat at hand. */
function legacyKey(projectId: string): string {
  return `ci.map.chat.${projectId}`;
}

/** The chat at hand among a project's chats, the latest first: the one chosen, while it is there; else the latest. */
export function atHand<T extends { id: string }>(chats: readonly T[], chosen: string | null): T | null {
  return chats.find((chat) => chat.id === chosen) ?? chats[0] ?? null;
}

/**
 * The chat at hand in each project: the one docked beside every surface of it (the map, the files), so it goes along
 * from one to the next. It is the chat last opened in the project, or picked in the dock, or whose card was clicked.
 */
@Injectable({ providedIn: 'root' })
export class ChatAtHand {
  private readonly chosenIds = signal<ReadonlyMap<string, string>>(new Map());
  /** The chat shown in a dock right now, if one is: someone looking at it is using it, as on its own page. */
  readonly docked = signal<string | null>(null);

  /** The chat chosen in a project; null when none was. */
  chosen(projectId: string): string | null {
    return this.chosenIds().get(projectId) ?? localStorage.getItem(atHandKey(projectId)) ?? localStorage.getItem(legacyKey(projectId));
  }

  set(projectId: string, chatId: string): void {
    if (this.chosenIds().get(projectId) === chatId) return;
    localStorage.setItem(atHandKey(projectId), chatId);
    localStorage.removeItem(legacyKey(projectId));
    this.chosenIds.update((chosen) => new Map(chosen).set(projectId, chatId));
  }
}
