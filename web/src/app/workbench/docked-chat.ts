import { ChangeDetectionStrategy, Component, computed, effect, inject, input, OnDestroy, output, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { addToDraft } from '../drafts';
import { Icon, type IconName } from '../icon';
import { ChatPage } from '../pages/chat';
import { Workspace } from '../workspace';
import { atHand, ChatAtHand } from './at-hand';

/** What the dock says of a chat beside its surface while there is nothing in it yet. */
export type DockIntro = { icon: IconName; title: string; text: string; hint?: string };

/**
 * The chat at hand, docked beside a surface: which chat it is (any of the project's, or a new one), what is selected
 * on the surface with Ask about it, and the conversation filling the rest.
 */
@Component({
  selector: 'app-docked-chat',
  imports: [RouterLink, Icon, ChatPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      @if (chat(); as c) {
        <span [class]="'dot ' + c.status" aria-hidden="true"></span>
        <select class="inline-select pick" aria-label="The chat at hand" (change)="choose($any($event.target).value)">
          @for (one of chats(); track one.id) {
            <option [value]="one.id" [selected]="one.id === c.id">{{ one.title || 'New chat' }}</option>
          }
        </select>
        <a class="icon-btn" [routerLink]="['/c', c.id]" title="Open the chat on its own" aria-label="Open the chat on its own"><app-icon name="open" [size]="15" /></a>
      } @else {
        <span class="title">Chat</span>
      }
      <button type="button" class="icon-btn" (click)="start()" [disabled]="workspace.starting() !== null" title="A new chat" aria-label="A new chat">
        <app-icon name="plus" [size]="16" />
      </button>
    </div>
    @if (selection(); as picked) {
      <div class="context">
        <span class="ellipsis">
          @if (seen()) {
            Claude sees <b>{{ picked }}</b> selected
          } @else {
            <b>{{ picked }}</b>
          }
        </span>
        <button type="button" class="btn small ghost" (click)="ask.emit()">Ask about it <kbd>A</kbd></button>
      </div>
    }
    @if (chat(); as c) {
      <app-chat [chatId]="c.id" [embedded]="true" [intro]="intro()" />
    } @else {
      <div class="empty empty-state">
        <span class="glyph"><app-icon [name]="intro().icon" [size]="20" /></span>
        <h2>{{ intro().title }}</h2>
        <p>{{ intro().text }}</p>
        <button type="button" class="btn primary" (click)="start()" [disabled]="workspace.starting() !== null">
          <app-icon name="plus" [size]="15" /> Start a chat
        </button>
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; font-size: var(--fs-md); line-height: 1.5; }
    .head { flex: none; display: flex; align-items: center; gap: 6px; height: 44px; padding: 0 var(--s2) 0 var(--s3); border-bottom: 1px solid var(--border); }
    .head .dot { flex: none; }
    .pick { flex: 1; min-width: 0; max-width: none; height: 28px; padding: 0 2px; border: 0; border-radius: var(--r-sm); background: none; color: var(--text); font-size: var(--fs-ui); font-weight: 600; cursor: pointer; }
    .pick:hover { background: var(--surface-2); }
    .title { flex: 1; font-weight: 600; font-size: var(--fs-ui); }
    .head .icon-btn { flex: none; width: 30px; height: 30px; }
    .context { flex: none; display: flex; align-items: center; gap: var(--s2); padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--border); background: var(--current-soft); color: var(--muted); font-size: var(--fs-sm); }
    .context .ellipsis { flex: 1; min-width: 0; }
    .context b { color: var(--text); font-weight: 620; }
    .context kbd { margin-left: 4px; }
    app-chat { flex: 1; min-height: 0; }
    .empty { flex: 1; padding: var(--s6) var(--s4); }
    .empty .btn { margin-top: var(--s3); }
  `,
})
export class DockedChat implements OnDestroy {
  readonly projectId = input.required<string>();
  /** What is selected on the surface, by name; null for nothing. */
  readonly selection = input<string | null>(null);
  /** Whether Claude sees the selection (the surface tells the hub of it), or it is only for Ask about it. */
  readonly seen = input(true);
  readonly intro = input.required<DockIntro>();
  /** Ask about it: the surface puts what is selected into the box. */
  readonly ask = output<void>();
  /** A new chat did not start, and why. */
  readonly failed = output<string>();

  protected readonly workspace = inject(Workspace);
  private readonly atHand = inject(ChatAtHand);
  private readonly page = viewChild(ChatPage);

  /** The project's chats, the latest first. */
  protected readonly chats = computed(() => this.workspace.chats().filter((chat) => chat.projectId === this.projectId()));
  readonly chat = computed(() => atHand(this.chats(), this.atHand.chosen(this.projectId())));

  constructor() {
    // The chat in the dock counts as in use, as on its own page.
    effect(() => {
      const id = this.chat()?.id ?? null;
      untracked(() => this.atHand.docked.set(id));
    });
  }

  ngOnDestroy(): void {
    if (this.atHand.docked() === this.chat()?.id) this.atHand.docked.set(null);
  }

  protected choose(id: string): void {
    this.atHand.set(this.projectId(), id);
  }

  /** Starts a chat at hand, with `draft` in its box. */
  async start(draft = ''): Promise<void> {
    const chat = await this.workspace.newChat(this.projectId(), draft, false);
    if (chat === null) {
      this.failed.emit(this.workspace.startError() || 'The chat could not start.');
      return;
    }
    this.atHand.set(this.projectId(), chat.id);
    // The stream may bring the new chat, its box empty, before its draft is kept: the box shows the draft then.
    const page = this.page();
    if (draft && page?.chatId() === chat.id) page.reloadDraft();
  }

  /** Puts `text` into the box of the chat at hand, starting one with it when there is none. */
  draft(text: string): void {
    const chat = this.chat();
    if (chat === null) {
      void this.start(text);
      return;
    }
    const page = this.page();
    if (page !== undefined && page.chatId() === chat.id) page.draft(text);
    else addToDraft(chat.id, text);
  }

  /** Whether a key is the chat's: y, a or n while it asks for a permission. */
  wantsKey(event: KeyboardEvent): boolean {
    return this.page()?.wantsKey(event) ?? false;
  }
}
