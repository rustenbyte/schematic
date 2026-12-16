import { computed, effect, Injectable, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Api, type Chat, type Project } from './api';
import { Live } from './live';
import { addToDraft, draftKey } from './drafts';
import { needsYou } from './format';

export type ProjectSummary = Project & { recent: Chat[] };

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

/**
 * A row of a project's workflows, as the sidebar lists them: a workflow (`step`: a chain's, under the workflow that
 * planned it), or a chain's accepted steps folded into one line.
 */
export type WorkflowRow =
  | { kind: 'chat'; key: string; chat: Chat; step: number | null }
  | { kind: 'folded'; key: string; plannedIn: string; count: number; title: string };

/**
 * The workflows in their order, each chain's steps under the workflow that planned it, in the chain's order. Its
 * accepted steps fold into one line, so that the step at work and anything that needs the person stay in sight; the
 * workflow open (`open`) never folds. A step whose planner is not listed stays in its own place.
 */
export function withSteps(chats: readonly Chat[], open: string | null = null): WorkflowRow[] {
  const listed = new Set(chats.map((chat) => chat.id));
  const stepsOf = new Map<string, Chat[]>();
  for (const chat of chats) {
    const chain = chat.chain ?? null;
    if (chain === null || chain.step === null || chain.plannedIn === chat.id || !listed.has(chain.plannedIn)) continue;
    stepsOf.set(chain.plannedIn, [...(stepsOf.get(chain.plannedIn) ?? []), chat]);
  }
  const nested = new Set([...stepsOf.values()].flat().map((chat) => chat.id));
  const rows: WorkflowRow[] = [];
  for (const chat of chats) {
    if (nested.has(chat.id)) continue;
    rows.push({ kind: 'chat', key: chat.id, chat, step: null });
    const steps = stepsOf.get(chat.id) ?? [];
    for (const chainId of new Set(steps.map((step) => step.chain?.id ?? ''))) {
      const own = steps.filter((step) => step.chain?.id === chainId).sort((a, b) => (a.chain?.step ?? 0) - (b.chain?.step ?? 0));
      const folded = own.filter((step) => step.chain?.stepState === 'accepted' && step.id !== open && !needsYou(step));
      if (folded.length > 0) rows.push({ kind: 'folded', key: `folded:${chainId}`, plannedIn: chat.id, count: folded.length, title: folded[0]?.chain?.title ?? '' });
      for (const step of own) if (!folded.includes(step)) rows.push({ kind: 'chat', key: step.id, chat: step, step: step.chain?.step ?? null });
    }
  }
  return rows;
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
    return [...all.values()].filter((chat) => !chat.archived && !gone.has(chat.id)).sort((a, b) => b.updatedAt - a.updatedAt);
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
          waiting: own.filter(needsYou).length,
          updatedAt: Math.max(0, ...own.map((chat) => chat.updatedAt)),
        };
      })
      .sort((a, b) => b.waiting - a.waiting || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  });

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

  /** Notes that a message is being sent in the workflow: leaving it now must not discard it. */
  sending(chatId: string): void {
    this.sent.add(chatId);
  }

  /**
   * The person left a workflow: one as it was made goes. The hub takes it away only if nothing was sent in it
   * meanwhile, from another device too.
   */
  private left(chatId: string): void {
    const chat = this.chat(chatId);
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
