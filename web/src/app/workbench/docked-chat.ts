import { ChangeDetectionStrategy, Component, computed, inject, input, output, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { addToDraft } from '../drafts';
import { SideChatView, SideTabs } from '../chat/side-chats';
import { openSides } from '../format';
import { Icon, type IconName } from '../icon';
import { Layout } from '../layout';
import { ChatPage } from '../pages/chat';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';
import { type ViewId, views } from './views';

/** What the dock says of a chat beside its view while there is nothing in it yet. */
export type DockIntro = { icon: IconName; title: string; text: string; hint?: string };

/**
 * The workflow's chat, docked beside one of its views: what is selected on the view with Ask about it, and the
 * conversation filling the rest: the main chat, or one of its side chats, with tabs between them while any are open. Beside a project's own view there is no chat: asking starts a new workflow, which
 * opens at that view with the question in its box.
 */
@Component({
  selector: 'app-docked-chat',
  imports: [Icon, ChatPage, SideChatView, SideTabs],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (selection(); as picked) {
      <div class="context">
        <span class="ellipsis">
          @if (seen() && chat() !== null) {
            Claude sees <b>{{ picked }}</b> selected
          } @else {
            <b>{{ picked }}</b>
          }
        </span>
        <button type="button" class="btn small ghost" (click)="ask.emit()">
          {{ chat() === null ? 'Start a workflow about it' : 'Ask about it' }}
          @if (layout.desktop()) {
            <kbd>A</kbd>
          }
        </button>
      </div>
    }
    @if (chat(); as c) {
      @if (side() !== null || openSides(c).length > 0) {
        <app-side-tabs [chat]="c" [current]="side()?.id ?? null" [main]="true" (chosen)="sides.dock(c.id, $event)" />
      }
      @if (side(); as docked) {
        <app-side-chat [side]="docked" />
      } @else {
        <app-chat [chatId]="c.id" [embedded]="true" [intro]="intro()" />
      }
    } @else {
      <div class="empty empty-state">
        <span class="glyph"><app-icon [name]="intro().icon" [size]="20" /></span>
        <h2>{{ intro().title }}</h2>
        <p>{{ intro().text }}</p>
        <button type="button" class="btn primary" (click)="start()" [disabled]="workspace.starting() !== null">
          <app-icon name="plus" [size]="15" /> New workflow
        </button>
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; font-size: var(--fs-md); line-height: 1.5; }
    .context { flex: none; display: flex; align-items: center; gap: var(--s2); padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--border); color: var(--muted); font-size: var(--fs-sm); }
    .context .ellipsis { flex: 1; min-width: 0; }
    .context b { color: var(--text); font-weight: 620; }
    .context kbd { margin-left: 4px; }
    app-chat { flex: 1; min-height: 0; }
    .empty { flex: 1; padding: var(--s6) var(--s4); }
    .empty .btn { margin-top: var(--s3); }
  `,
})
export class DockedChat {
  readonly projectId = input.required<string>();
  /** The workflow's chat; null beside a project's own view. */
  readonly chatId = input<string | null>(null);
  /** The view it is docked beside: a workflow started here opens at it. */
  readonly view = input.required<ViewId>();
  /** What is selected on the view, by name; null for nothing. */
  readonly selection = input<string | null>(null);
  /** Whether Claude sees the selection (the view tells the hub of it), or it is only for Ask about it. */
  readonly seen = input(true);
  readonly intro = input.required<DockIntro>();
  /** Ask about it: the view puts what is selected into the box. */
  readonly ask = output<void>();
  /** A new workflow did not start, and why. */
  readonly failed = output<string>();

  protected readonly workspace = inject(Workspace);
  /** A keyboard at hand: A asks. Without one the button says it alone. */
  protected readonly layout = inject(Layout);
  private readonly router = inject(Router);
  protected readonly sides = inject(SideChats);
  protected readonly openSides = openSides;
  private readonly main = viewChild(ChatPage);
  private readonly aside = viewChild(SideChatView);
  /** The chat in sight here: the main chat, or a side chat in its place. */
  private readonly page = computed(() => this.main() ?? this.aside()?.page());

  readonly chat = computed(() => {
    const id = this.chatId();
    return id === null ? null : (this.workspace.chat(id) ?? null);
  });

  /** The side chat docked in the main chat's place; null for the main chat. */
  protected readonly side = computed(() => this.sides.docked(this.chat()));

  /** Starts a workflow with `draft` in its box, and opens it at this view. */
  async start(draft = ''): Promise<void> {
    const chat = await this.workspace.newChat(this.projectId(), draft, false);
    if (chat === null) {
      this.failed.emit(this.workspace.startError() || 'The workflow could not start.');
      return;
    }
    const at = views(this.projectId(), chat.id, true).find((view) => view.id === this.view());
    void this.router.navigate(at?.link ?? ['/c', chat.id]);
  }

  /** Puts `text` into the box of the workflow's chat in sight here; beside a project's own view, starts a workflow with it. */
  draft(text: string): void {
    const chat = this.chat();
    if (chat === null) {
      void this.start(text);
      return;
    }
    const page = this.page();
    const id = this.side()?.id ?? chat.id;
    if (page !== undefined && page.chatId() === id) page.draft(text);
    else addToDraft(id, text);
  }

  /** Whether a key is the chat's: y, a or n while it asks for a permission. */
  wantsKey(event: KeyboardEvent): boolean {
    return this.page()?.wantsKey(event) ?? false;
  }
}
