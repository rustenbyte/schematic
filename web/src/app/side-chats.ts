import { computed, inject, Injectable, signal } from '@angular/core';
import { Api, type Chat, type Side } from './api';
import { Live } from './live';

/** What the person made of a side chat's conclusion before they went on in it: kept while nothing more was said there. */
type Draft = { text: string; files: readonly string[]; at: number };

/**
 * The side chats as this window shows them: which one is open beside each workflow's main chat, which chat has the keys
 * where two are in sight, and what is done with them (branched off, moved out, closed), which the hub does (sides.ts).
 */
@Injectable({ providedIn: 'root' })
export class SideChats {
  private readonly api = inject(Api);
  private readonly live = inject(Live);

  /** The side chat open beside each workflow's main chat, by the workflow. */
  private readonly beside = signal<ReadonlyMap<string, string>>(new Map());
  /** The side chat docked in the main chat's place beside each workflow's other views, by the workflow. */
  private readonly inPlace = signal<ReadonlyMap<string, string>>(new Map());
  /** A workflow whose side chat is to come into sight: its page brings it, and says it did (`brought`). */
  readonly wanted = signal<string | null>(null);
  /** The workflow whose detour is being moved out now, which takes a moment. */
  readonly moving = signal<string | null>(null);

  private readonly mounted = signal<ReadonlyMap<object, string>>(new Map());
  private readonly touched = signal<string | null>(null);
  /** The chat the keys are for: of those in sight the one touched last, or the first, the main chat. */
  readonly holder = computed(() => {
    const chats = [...this.mounted().values()];
    const touched = this.touched();
    return touched !== null && chats.includes(touched) ? touched : (chats[0] ?? null);
  });
  private readonly drafts = new Map<string, Draft>();

  /** A chat came into sight (`page` is the view that shows it), or another in its place. */
  mount(page: object, chatId: string): void {
    this.mounted.update((mounted) => new Map(mounted).set(page, chatId));
  }

  unmount(page: object): void {
    this.mounted.update((mounted) => new Map([...mounted].filter(([one]) => one !== page)));
  }

  /** The person clicked or typed in a chat: the keys are for it from now on. */
  touch(chatId: string): void {
    this.touched.set(chatId);
  }

  /** The side chat open beside a workflow's main chat, while there is one. */
  openBeside(chat: Chat | null | undefined): Side | null {
    return this.find(chat, this.beside());
  }

  /** The side chat docked beside a workflow's other views in the main chat's place, while there is one. */
  docked(chat: Chat | null | undefined): Side | null {
    return this.find(chat, this.inPlace());
  }

  private find(chat: Chat | null | undefined, chosen: ReadonlyMap<string, string>): Side | null {
    const id = chat == null ? undefined : chosen.get(chat.id);
    return chat?.sides?.find((side) => side.id === id) ?? null;
  }

  /** Opens a side chat beside its workflow's main chat, and brings it into sight. */
  show(workflow: string, side: string): void {
    this.beside.update((beside) => new Map(beside).set(workflow, side));
    this.touch(side);
    this.wanted.set(workflow);
  }

  brought(): void {
    this.wanted.set(null);
  }

  /** Back to the list of a workflow's side chats. */
  leave(workflow: string): void {
    this.beside.update((beside) => new Map([...beside].filter(([one]) => one !== workflow)));
  }

  /** Docks a side chat beside a workflow's other views, or its main chat again. */
  dock(workflow: string, side: string | null): void {
    this.inPlace.update((docked) => {
      const next = new Map(docked);
      if (side === null) next.delete(workflow);
      else next.set(workflow, side);
      return next;
    });
    this.touch(side ?? workflow);
  }

  /** Branches a side chat off a workflow's main chat, at the end of a turn or from now. */
  async branchOff(workflow: string, turn?: number): Promise<Chat> {
    return this.made(workflow, await this.api.branchOff(workflow, turn === undefined ? {} : { turn }));
  }

  /** Moves what followed a turn out of a workflow's main chat into a side chat. */
  async moveOut(workflow: string, turn: number): Promise<Chat> {
    this.moving.set(workflow);
    try {
      return await this.made(workflow, await this.api.branchOff(workflow, { turn, move: true }));
    } finally {
      this.moving.set(null);
    }
  }

  private async made(workflow: string, side: Chat): Promise<Chat> {
    this.live.remember(side);
    // The stream tells the workflow lists it; asked for too, for a page whose stream is away.
    this.live.remember(await this.api.chat(workflow));
    return side;
  }

  /** Closes a side chat, which archives it, with the conclusion for the main chat or without one. */
  async close(side: string, conclusion = ''): Promise<void> {
    const workflow = await this.api.closeSide(side, conclusion);
    this.live.remember(workflow);
    this.drafts.delete(side);
    // Another one in sight stays there.
    if (this.beside().get(workflow.id) === side) this.leave(workflow.id);
    if (this.inPlace().get(workflow.id) === side) this.dock(workflow.id, null);
  }

  /** Archives a side chat that is not needed any more: at once, or asked first where Claude is still at something in it. */
  async archive(side: Side): Promise<void> {
    const still = side.waiting ? 'It waits for your answer' : side.status === 'busy' || side.status === 'starting' ? 'Claude is still working in it' : null;
    if (still !== null && !confirm(`Archive "${side.title}"? ${still}, and stops. What was said stays.`)) return;
    await this.close(side.id);
  }

  /** The conclusion as the person left it, while the side chat stands as it did then. */
  draft(side: Side): Draft | null {
    const draft = this.drafts.get(side.id);
    return draft !== undefined && draft.at === side.updatedAt ? draft : null;
  }

  keep(side: Side, text: string, files: readonly string[]): void {
    this.drafts.set(side.id, { text, files, at: side.updatedAt });
  }
}
