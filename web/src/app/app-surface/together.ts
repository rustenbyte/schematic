import { inject, Injectable, signal } from '@angular/core';
import { Api, type AppView, type Chat, type InApp, type TogetherView } from '../api';
import { Live } from '../live';
import { Workspace } from '../workspace';

/** Where the workflow whose chat is open beside a project's own app is kept, for the tab. */
const KEPT = 'schematic.beside.';
/** The most conflicting files the hub tells of (its `FILES_TOLD`). */
const FILES_TOLD = 20;

/** The workflows the person put in the app, in their order. */
export function chosenIn(together: TogetherView | null): string[] {
  return (together?.members ?? []).filter((member) => member.chosen).map((member) => member.chatId);
}

/** The workflows in the app with `chatId` right before `other`, which it conflicts with: that one gives way to it. */
export function insteadOf(chosen: readonly string[], chatId: string, other: string): string[] {
  const left = chosen.filter((id) => id !== chatId);
  const at = Math.max(0, left.indexOf(other));
  return [...left.slice(0, at), chatId, ...left.slice(at)];
}

/** How a workflow is in the app whose branch is `base`, in words; `title` names another workflow. */
export function memberWords(member: InApp, base: string | null, title: (chatId: string) => string): string {
  switch (member.state) {
    case 'in':
      return 'In the app';
    case 'conflicts': {
      const [first, ...more] = member.files.map((file) => file.slice(file.lastIndexOf('/') + 1));
      const others = more.length === 0 ? '' : member.files.length < FILES_TOLD ? ` and ${more.length} more` : ' and more';
      const other = member.several ? 'the others together' : member.with !== null ? `“${title(member.with)}”` : (base ?? "the project's folder");
      return `Conflicts with ${other}${first === undefined ? '' : ` in ${first}${others}`}: left out`;
    }
    case 'elsewhere':
      return `Builds on ${member.base ?? 'another branch'}${base === null ? '' : `, the app is on ${base}`}${member.chosen ? ': left out' : ''}`;
    case 'away':
      return 'Its worktree is not there to read: left out';
    case 'folder':
      return "Works in the project's own folder: it has no changes of its own to put in";
    default:
      return 'Not in the app';
  }
}

/**
 * The projects' own apps, each of several workflows' changes together: which workflows are in one, as the hub last told,
 * and the one whose chat is open beside it.
 */
@Injectable({ providedIn: 'root' })
export class Together {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  private readonly opened = signal<ReadonlyMap<string, string>>(new Map());
  /** The workflow whose chat is in sight beside a project's own app, in this window; null where none is. */
  readonly inSight = signal<string | null>(null);

  /** The workflows started beside a project's own app since it was opened: one left as it was made is not kept. */
  private readonly fresh = new Set<string>();

  view(projectId: string): TogetherView | null {
    const path = this.workspace.project(projectId)?.path;
    return path === undefined ? null : (this.live.apps().get(path)?.together ?? null);
  }

  /** The workflows the person put in the project's app, as their chats. */
  chats(projectId: string): Chat[] {
    return chosenIn(this.view(projectId)).flatMap((id) => this.workspace.chat(id) ?? []);
  }

  /** The workflow whose chat is beside the project's app: the one opened last while it is in it, else the first. */
  beside(projectId: string): string | null {
    const ids = this.chats(projectId).map((chat) => chat.id);
    const opened = this.opened().get(projectId) ?? sessionStorage.getItem(KEPT + projectId);
    return opened !== null && ids.includes(opened) ? opened : (ids[0] ?? null);
  }

  open(projectId: string, chatId: string): void {
    this.opened.update((opened) => new Map(opened).set(projectId, chatId));
    try {
      sessionStorage.setItem(KEPT + projectId, chatId);
    } catch {
      // Storage refused: it is kept as long as the page.
    }
  }

  /** Changes which workflows are in the project's app, in their order, or the branch it is on. */
  async choose(projectId: string, change: { base?: string; workflows?: readonly string[] }): Promise<void> {
    this.heard(projectId, await this.api.setAppWorkflows(projectId, change));
  }

  /** Puts a workflow in the project's app, after those in it already, and opens its chat beside it. */
  async take(projectId: string, chatId: string): Promise<void> {
    if (this.view(projectId) === null) this.heard(projectId, await this.api.app(projectId, null));
    const view = this.view(projectId);
    if (view === null) {
      const path = this.workspace.project(projectId)?.path ?? '';
      throw new Error(this.live.apps().get(path)?.error ?? 'This project has no app of its own.');
    }
    const chosen = chosenIn(view);
    if (!chosen.includes(chatId)) await this.choose(projectId, { workflows: [...chosen, chatId] });
    this.open(projectId, chatId);
  }

  /**
   * Starts a workflow on the app's branch, with `draft` in its box, and puts it in. Its first message chooses its model
   * and effort: what is asked beside an app goes from a word to change to a feature, several at once.
   */
  async start(projectId: string, draft = ''): Promise<Chat> {
    const base = this.view(projectId)?.base;
    const chat = await this.workspace.newChat(projectId, draft, false, { ...(base ? { base } : {}), auto: true });
    if (chat === null) throw new Error(this.workspace.startError() || 'The workflow could not start.');
    this.fresh.add(chat.id);
    await this.take(projectId, chat.id);
    return chat;
  }

  /** The person left the app: the workflows started there that nothing was sent in go, as one opened and left does. */
  leave(): void {
    this.inSight.set(null);
    for (const id of this.fresh) this.workspace.left(id);
    this.fresh.clear();
  }

  /** The project's own app, as the hub answered it. */
  heard(projectId: string, app: AppView): void {
    const path = this.workspace.project(projectId)?.path;
    if (path !== undefined) this.live.apps.update((all) => new Map(all).set(path, app));
  }
}
