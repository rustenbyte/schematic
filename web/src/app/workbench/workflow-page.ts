import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Chat } from '../api';
import { AppPage } from '../app-surface/app-page';
import { GitHubPage } from '../github/github-page';
import { Live } from '../live';
import { MapPage } from '../map/map-page';
import { ChatPage } from '../pages/chat';
import { FilesPage } from '../pages/files';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';

/** The views of a workflow beside its chat, by their part of the address. */
const VIEWS = ['app', 'schema', 'files', 'github'] as const;

/**
 * A workflow (`/c/:chatId`, `/c/:chatId/app`, `…/schema`, `…/files`, `…/github`): its chat in the middle, or one of
 * its other views with its chat docked beside it. Every view is this workflow's: its app, its worktree's files, what
 * its Claude shows.
 */
@Component({
  selector: 'app-workflow',
  imports: [ChatPage, AppPage, MapPage, FilesPage, GitHubPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view() === null) {
      <app-chat [chatId]="chatId()" />
    } @else if (chat(); as c) {
      @switch (view()) {
        @case ('app') {
          <app-app-page [projectId]="c.projectId" [chatId]="c.id" />
        }
        @case ('schema') {
          <app-map [projectId]="c.projectId" [chatId]="c.id" />
        }
        @case ('files') {
          <app-files-page [projectId]="c.projectId" [chatId]="c.id" />
        }
        @case ('github') {
          <app-github-page [projectId]="c.projectId" [chatId]="c.id" />
        }
      }
    } @else if (error()) {
      <div class="empty-state">
        <h2>No such workflow</h2>
        <p>{{ error() }}</p>
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; }
    :host > * { flex: 1; min-height: 0; }
    .empty-state { padding: var(--s6) var(--s4); }
  `,
})
export class WorkflowPage {
  private readonly workspace = inject(Workspace);
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  readonly chatId = input.required<string>();
  /** The view's part of the address: none for the chat. */
  readonly at = input<string | undefined>(undefined, { alias: 'view' });
  /** A side chat to bring into sight (`?side=`), as a notification of it opens. */
  readonly side = input<string | undefined>(undefined);
  private readonly sides = inject(SideChats);

  protected readonly view = computed(() => {
    const at = this.at();
    return (VIEWS as readonly string[]).includes(at ?? '') ? (at as (typeof VIEWS)[number]) : null;
  });
  private readonly fetched = signal<Chat | null>(null);
  protected readonly error = signal('');
  /** The workflow's chat: as the app knows it, or fetched (an archived one is not among the project's). */
  protected readonly chat = computed(() => this.workspace.chat(this.chatId()) ?? (this.fetched()?.id === this.chatId() ? this.fetched() : null));

  constructor() {
    // A side chat has no page of its own: its address opens its workflow, with it in sight.
    effect(() => {
      const id = this.chatId();
      const parent = this.chat()?.parent ?? null;
      if (parent !== null) untracked(() => void this.router.navigate(['/c', parent], { queryParams: { side: id }, replaceUrl: true }));
    });
    effect(() => {
      const side = this.side();
      const workflow = this.chatId();
      if (side === undefined) return;
      untracked(() => {
        if (this.view() === null) this.sides.show(workflow, side);
        else this.sides.dock(workflow, side);
        void this.router.navigate([], { queryParams: { side: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
    // An address with a view it does not have opens the chat.
    effect(() => {
      const at = this.at();
      if (at !== undefined && this.view() === null) untracked(() => void this.router.navigate(['/c', this.chatId()], { replaceUrl: true }));
    });
    effect(() => {
      const id = this.chatId();
      if (this.view() === null || this.workspace.chat(id) !== undefined) return;
      untracked(() => {
        this.error.set('');
        this.api.chat(id).then(
          (chat) => {
            this.live.remember(chat);
            this.fetched.set(chat);
          },
          (error: Error) => this.error.set(error.message),
        );
      });
    });
  }
}
