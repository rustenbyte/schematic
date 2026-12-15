import { computed, effect, Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Chat, type Project } from './api';
import { Live } from './live';
import { addToDraft } from './drafts';

export type ProjectSummary = Project & { recent: Chat[] };

/** The projects and their current chats, kept up to date from the live stream; the sidebar and pages read them. */
@Injectable({ providedIn: 'root' })
export class Workspace {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  readonly projects = signal<Project[]>([]);
  /** The project a new chat is being started in, while it is. */
  readonly starting = signal<string | null>(null);
  /** Why the last new chat did not start; the project's page shows it. */
  readonly startError = signal('');
  private readonly loaded = signal<ReadonlyMap<string, Chat>>(new Map());
  readonly error = signal('');
  readonly ready = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Every chat that is not archived, as loaded and then as the stream tells. */
  readonly chats = computed(() => {
    const all = new Map(this.loaded());
    for (const chat of this.live.chats().values()) all.set(chat.id, chat);
    return [...all.values()].filter((chat) => !chat.archived).sort((a, b) => b.updatedAt - a.updatedAt);
  });

  /** The projects with their chats' counts worked out here, the busiest and latest first. */
  readonly summaries = computed<ProjectSummary[]>(() => {
    const chats = this.chats();
    return this.projects()
      .map((project) => {
        const own = chats.filter((chat) => chat.projectId === project.id);
        return {
          ...project,
          recent: own,
          chats: own.length,
          running: own.filter((chat) => chat.status !== 'stopped').length,
          waiting: own.filter((chat) => chat.status === 'waiting' || chat.asks.length > 0).length,
          updatedAt: Math.max(0, ...own.map((chat) => chat.updatedAt)),
        };
      })
      .sort((a, b) => b.waiting - a.waiting || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  });

  constructor() {
    void this.refresh();
    // A chat the stream tells of that is not loaded yet (made elsewhere) brings a refresh a moment later.
    effect(() => {
      const known = this.loaded();
      const unknown = [...this.live.chats().keys()].some((id) => !known.has(id));
      if (unknown) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.refresh(), 800);
      }
    });
  }

  async refresh(): Promise<void> {
    try {
      const [projects, chats] = await Promise.all([this.api.projects(), this.api.allChats()]);
      this.projects.set(projects);
      this.loaded.set(new Map(chats.map((chat) => [chat.id, chat])));
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.ready.set(true);
    }
  }

  /**
   * Starts a chat in the project and opens it, with nothing to fill in: its first message names it, and `/model`
   * and `/effort` set what it runs on. Claude starts while the first message is written.
   */
  /**
   * Starts a chat in the project with `draft` in its box to go on from, and opens it unless `open` is false (as
   * beside the map, where it opens in the panel): the chat, or null when it could not start.
   */
  async newChat(projectId: string, draft = '', open = true): Promise<Chat | null> {
    if (this.starting() !== null) return null;
    this.starting.set(projectId);
    this.startError.set('');
    try {
      const chat = await this.api.createChat(projectId);
      if (draft) addToDraft(chat.id, draft);
      this.live.remember(chat);
      if (open) await this.router.navigate(['/c', chat.id]);
      return chat;
    } catch (error) {
      this.startError.set((error as Error).message);
      if (open) await this.router.navigate(['/p', projectId]);
      return null;
    } finally {
      this.starting.set(null);
    }
  }

  project(id: string): Project | undefined {
    return this.projects().find((project) => project.id === id);
  }

  chat(id: string): Chat | undefined {
    return this.live.chats().get(id) ?? this.loaded().get(id);
  }
}
