import type { MenuEntry } from './context-menu';
import { computed, effect, Injectable, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Api, type Chat, type Project } from './api';
import { Live } from './live';
import { addToDraft, draftKey } from './drafts';
import { needsYou } from './format';

export type ProjectSummary = Project & { recent: Chat[] };

/** Where a project goes among the others: where the person put it, else after all they placed. */
function placeOf(project: Project): number {
  return project.place ?? Number.MAX_SAFE_INTEGER;
}

/** The names a workflow has until its first message names it (the hub's, now and before). */
const UNTITLED = ['New workflow', 'New chat'];

/** The workflow an address is of, if it is of one: `/c/:chatId` at any of its views. */
export function workflowOf(url: string): string | null {
  return /^\/c\/([\w-]+)/.exec(url)?.[1] ?? null;
}

/**
 * Whether a workflow is as it was made: nothing sent in it (no message, none waiting, Claude not at work, no name or
 * model of its own) and nothing in its box. One left so is not kept.
 */
export function untouched(chat: Chat, draft: string): boolean {
  return (
    !chat.launched &&
    UNTITLED.includes(chat.title) &&
    chat.model === null &&
    chat.effort === null &&
    chat.queue.length === 0 &&
    chat.lastText === '' &&
    chat.status !== 'busy' &&
    chat.status !== 'waiting' &&
    draft.trim() === ''
  );
}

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
  /** Whether New project is open, over the whole app. */
  readonly addingProject = signal(false);
  private readonly loaded = signal<ReadonlyMap<string, Chat>>(new Map());
  readonly error = signal('');
  readonly ready = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The workflow open in this window, at any of its views. */
  private open: string | null;
  /** The workflows a message was sent in from here: one may be on its way while its workflow is left. */
  private readonly sent = new Set<string>();

  /** Every chat that is not archived, as loaded and then as the stream tells. */
  readonly chats = computed(() => {
    const all = new Map(this.loaded());
    for (const chat of this.live.chats().values()) all.set(chat.id, chat);
    const gone = this.live.gone();
    // A side chat is its workflow's to show: no list has it.
    return [...all.values()].filter((chat) => !chat.archived && !chat.parent && !gone.has(chat.id)).sort((a, b) => b.updatedAt - a.updatedAt);
  });

  /**
   * The projects with their chats' counts worked out here: in the order the person put them in, and any they have not
   * placed after those, the busiest and latest first.
   */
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
          waiting: own.filter(needsYou).length,
          updatedAt: Math.max(0, ...own.map((chat) => chat.updatedAt)),
        };
      })
      .sort((a, b) => placeOf(a) - placeOf(b) || b.waiting - a.waiting || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  });

  /** Move earlier and Move later, for a project's menu: where it is among the projects as they show. */
  placeMenu(id: string): MenuEntry[] {
    const projects = this.summaries();
    const at = projects.findIndex((project) => project.id === id);
    return [
      { label: 'Move earlier', icon: 'arrow-up', disabled: at <= 0, run: () => void this.moveProject(id, at - 1) },
      { label: 'Move later', icon: 'arrow-down', disabled: at === -1 || at >= projects.length - 1, run: () => void this.moveProject(id, at + 1) },
    ];
  }

  /**
   * Moves a project to `index` among the others as they show (0 first), and keeps that order on the hub, for every
   * device: what shows changes at once, and back again where the hub does not keep it.
   */
  async moveProject(id: string, index: number): Promise<void> {
    const ids = this.summaries()
      .map((project) => project.id)
      .filter((one) => one !== id);
    const at = Math.max(0, Math.min(index, ids.length));
    if (this.summaries()[at]?.id === id) return;
    ids.splice(at, 0, id);
    const before = this.projects();
    this.projects.update((projects) => projects.map((project) => ({ ...project, place: ids.indexOf(project.id) })));
    try {
      await this.api.projectOrder(ids);
    } catch (error) {
      this.projects.set(before);
      this.error.set(`The projects' order was not kept: ${(error as Error).message}`);
    }
  }

  constructor() {
    void this.refresh();
    // A new workflow left with nothing sent in it is not kept.
    this.open = workflowOf(this.router.url);
    this.router.events.subscribe((event) => {
      if (!(event instanceof NavigationEnd)) return;
      const open = workflowOf(event.urlAfterRedirects);
      if (this.open !== null && this.open !== open) this.left(this.open);
      this.open = open;
    });
    // A chat the stream tells of that is not loaded yet (made elsewhere) brings a refresh a moment later.
    effect(() => {
      const known = this.loaded();
      const unknown = [...this.live.chats().values()].some((chat) => !chat.archived && !chat.parent && !known.has(chat.id));
      clearTimeout(this.timer);
      if (unknown) this.timer = setTimeout(() => void this.refresh(), 800);
    });
    // The stream came back after it was lost: a chat archived or a project added meanwhile, it does not tell again.
    effect(() => {
      if (this.live.resumed() > 0) untracked(() => void this.refresh());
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
   * Starts a chat in the project with `draft` in its box to go on from, and opens it unless `open` is false (as
   * beside the map, where it opens in the panel): the chat, or null when it could not start. Its first message names
   * it, and `/model` and `/effort` set what it runs on; Claude starts while that is written. Beside the project's own
   * app more is settled: `base` is the branch it builds on, and with `auto` its first message chooses its model and
   * effort.
   */
  async newChat(projectId: string, draft = '', open = true, settled: { base?: string; auto?: boolean } = {}): Promise<Chat | null> {
    if (this.starting() !== null) return null;
    this.starting.set(projectId);
    this.startError.set('');
    try {
      const chat = await this.api.createChat(projectId, settled);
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

  /** Notes that a message is being sent in the workflow: leaving it now must not discard it. */
  sending(chatId: string): void {
    this.sent.add(chatId);
  }

  /**
   * The person left a workflow: one as it was made goes. The hub takes it away only if nothing was sent in it
   * meanwhile, from another device too.
   */
  left(chatId: string): void {
    const chat = this.chat(chatId);
    if (workflowOf(this.router.url) === chatId) return;
    if (chat === undefined || this.sent.has(chatId) || !untouched(chat, localStorage.getItem(draftKey(chatId)) ?? '')) return;
    this.api.discard(chatId).then(
      ({ discarded }) => discarded && this.live.forget(chatId),
      () => undefined,
    );
  }

  project(id: string): Project | undefined {
    return this.projects().find((project) => project.id === id);
  }

  chat(id: string): Chat | undefined {
    if (this.live.gone().has(id)) return undefined;
    return this.live.chats().get(id) ?? this.loaded().get(id);
  }
}
