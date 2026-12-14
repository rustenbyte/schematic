import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat } from '../api';
import { ago, plain, STATUS_LABEL } from '../format';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Live } from '../live';
import { Workspace } from '../workspace';

@Component({
  selector: 'app-project',
  imports: [RouterLink, FormsModule, Limits],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="icon-btn" routerLink="/" aria-label="Projects">‹</a>
      }
      <span class="title" [style.padding-left.px]="layout.wide() ? 8 : 0">
        {{ project()?.name ?? '…' }}
        <span class="sub">{{ project()?.path }}{{ project()?.branch ? ' · ' + project()?.branch : '' }}</span>
      </span>
      @if (!layout.wide()) {
        <app-limits />
      }
    </header>
    <main class="page">
      <div class="actions">
        <button class="btn primary" (click)="creating.set(true)">New chat</button>
        <button class="btn small" (click)="toggleArchived()">{{ archived() ? 'Show current' : 'Show archived' }}</button>
      </div>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      <div class="list">
        @for (chat of shown(); track chat.id) {
          <a class="card row" [routerLink]="['/c', chat.id]">
            <span class="dot" [class]="chat.status"></span>
            <span class="grow">
              <span class="name ellipsis">{{ chat.title }}</span>
              <span class="small muted ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span>
            </span>
            <span class="side">
              @if (chat.asks.length || chat.status === 'waiting') {
                <span class="badge waiting">needs you</span>
              } @else {
                <span class="small muted">{{ label[chat.status] }}</span>
              }
              <span class="small muted">{{ ago(chat.updatedAt) }}</span>
            </span>
          </a>
        } @empty {
          <p class="muted">{{ archived() ? 'No archived chats.' : 'No chats yet: start one.' }}</p>
        }
      </div>
    </main>

    @if (creating()) {
      <div class="sheet-backdrop" (click)="creating.set(false)">
        <form class="sheet" (click)="$event.stopPropagation()" (ngSubmit)="create()">
          <h2>New chat in {{ project()?.name }}</h2>
          <div class="field">
            <label for="title">Title</label>
            <input id="title" name="title" [(ngModel)]="title" placeholder="What is it about?" autocomplete="off" autofocus />
          </div>
          <div class="two">
            <div class="field">
              <label for="model">Model</label>
              <select id="model" name="model" [(ngModel)]="model">
                <option value="">Your default</option>
                <option value="opus">Opus</option>
                <option value="sonnet">Sonnet</option>
                <option value="haiku">Haiku</option>
              </select>
            </div>
            <div class="field">
              <label for="mode">Permissions</label>
              <select id="mode" name="mode" [(ngModel)]="mode">
                <option value="">Your default</option>
                <option value="default">Ask before acting</option>
                <option value="acceptEdits">Accept edits, ask for the rest</option>
                <option value="auto">Auto mode</option>
                <option value="plan">Plan first</option>
              </select>
            </div>
          </div>
          <p class="small muted">Each chat is its own claude session in this project's folder. The model applies to this chat only.</p>
          @if (createError()) {
            <p class="error">{{ createError() }}</p>
          }
          <div class="actions">
            <button type="submit" class="btn primary" [disabled]="busy()">Start chat</button>
            <button type="button" class="btn" (click)="creating.set(false)">Cancel</button>
          </div>
        </form>
      </div>
    }
  `,
  styles: `
    .actions { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
    .grow { flex: 1; min-width: 0; }
    .grow > span { display: block; }
    .name { font-weight: 600; }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  `,
})
export class ProjectPage {
  readonly projectId = input.required<string>();
  /** `?new=1`: open the new chat form. */
  readonly new = input<string>();
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly archivedChats = signal<Chat[]>([]);
  protected readonly archived = signal(false);
  protected readonly creating = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly createError = signal('');
  protected readonly label = STATUS_LABEL;
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected title = '';
  protected model = '';
  protected mode = '';

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  protected readonly shown = computed(() =>
    this.archived() ? this.archivedChats() : this.workspace.chats().filter((chat) => chat.projectId === this.projectId()),
  );

  constructor() {
    effect(() => {
      const name = this.project()?.name;
      if (name) document.title = name;
    });
    effect(() => {
      if (this.new()) this.creating.set(true);
    });
  }

  protected async toggleArchived(): Promise<void> {
    this.archived.update((value) => !value);
    if (this.archived()) {
      try {
        this.archivedChats.set(await this.api.chats(this.projectId(), true));
      } catch (error) {
        this.error.set((error as Error).message);
      }
    }
  }

  protected async create(): Promise<void> {
    this.busy.set(true);
    try {
      const chat = await this.api.createChat(this.projectId(), {
        title: this.title || undefined,
        model: this.model || undefined,
        permissionMode: this.mode || undefined,
      });
      this.live.remember(chat);
      this.creating.set(false);
      await this.router.navigate(['/c', chat.id]);
    } catch (error) {
      this.createError.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
