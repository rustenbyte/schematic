import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat } from '../api';
import { ago, plain, STATUS_LABEL } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Live } from '../live';
import { Workspace } from '../workspace';

@Component({
  selector: 'app-project',
  imports: [RouterLink, FormsModule, Limits, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closeSheet()' },
  template: `
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="back" routerLink="/"><app-icon name="chevron-left" [size]="20" /> Overview</a>
      }
      @if (layout.wide()) {
        <nav class="crumbs title pad" aria-label="Breadcrumb">
          <a routerLink="/">Overview</a>
          <app-icon name="chevron-right" [size]="12" />
          <span aria-current="page">{{ project()?.name ?? '…' }}</span>
        </nav>
      } @else {
        <span class="title"></span>
      }
      @if (!layout.wide()) {
        <app-limits />
      }
    </header>
    <main class="page">
      <div class="page-head">
        <span class="folder"><app-icon name="folder" [size]="20" /></span>
        <div class="grow">
          <h1>{{ project()?.name ?? '…' }}</h1>
          <p>
            @if (project()?.branch) {
              <span class="branch"><app-icon name="branch" [size]="12" /> {{ project()?.branch }}</span>
            }
            <span class="path">{{ project()?.path }}</span>
          </p>
        </div>
        <a class="btn" [routerLink]="['/p', projectId(), 'map']"><app-icon name="grid" [size]="15" /> Map</a>
        <button class="btn primary" (click)="creating.set(true)"><app-icon name="plus" [size]="15" [stroke]="2.2" /> New chat</button>
      </div>
      <div class="toolbar">
        <div class="seg" role="group" aria-label="Which chats">
          <button [class.on]="!archived()" [attr.aria-pressed]="!archived()" (click)="archived() && toggleArchived()">Current</button>
          <button [class.on]="archived()" [attr.aria-pressed]="archived()" (click)="!archived() && toggleArchived()"><app-icon name="archive" [size]="13" /> Archived</button>
        </div>
        <span class="n">{{ shown().length }} {{ shown().length === 1 ? 'chat' : 'chats' }}</span>
      </div>
      @if (error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
      }
      @if (shown().length) {
        <div class="rows">
          @for (chat of shown(); track chat.id) {
            <a class="row" [routerLink]="['/c', chat.id]">
              <span class="dot" [class]="chat.status" [class.waiting]="chat.asks.length > 0"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="meta ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span>
              </span>
              <span class="side">
                @if (chat.asks.length || chat.status === 'waiting') {
                  <span class="badge waiting">Needs you</span>
                } @else {
                  <span class="state" [class]="chat.status">{{ label[chat.status] }}</span>
                }
                <span class="when">{{ ago(chat.updatedAt) }}</span>
              </span>
            </a>
          }
        </div>
      } @else {
        <div class="empty-state">
          <span class="glyph"><app-icon [name]="archived() ? 'archive' : 'chat'" [size]="20" /></span>
          @if (archived()) {
            <h2>No archived chats</h2>
            <p>Chats you archive keep their history here.</p>
          } @else {
            <h2>No chats yet</h2>
            <p>Each chat is its own claude session in this project's folder.</p>
            <button class="btn primary" (click)="creating.set(true)"><app-icon name="plus" [size]="15" [stroke]="2.2" /> Start a chat</button>
          }
        </div>
      }
    </main>

    @if (creating()) {
      <div class="sheet-backdrop" (click)="closeSheet()">
        <form class="sheet" role="dialog" aria-modal="true" aria-labelledby="new-chat-title" (click)="$event.stopPropagation()" (ngSubmit)="create()">
          <h2 id="new-chat-title">New chat</h2>
          <p class="lead">In <b>{{ project()?.name }}</b>. Each chat is its own claude session in this project's folder.</p>
          <div class="field">
            <label for="title">Title</label>
            <input id="title" name="title" [(ngModel)]="title" placeholder="What is it about?" autocomplete="off" #titleInput />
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
          <p class="note">The model applies to this chat only, never to your other sessions.</p>
          @if (createError()) {
            <p class="error"><app-icon name="x-circle" [size]="15" /> {{ createError() }}</p>
          }
          <div class="actions">
            <button type="button" class="btn ghost" (click)="closeSheet()">Cancel</button>
            <button type="submit" class="btn primary" [disabled]="busy()">
              @if (busy()) {
                <span class="spin" aria-hidden="true"></span> Starting…
              } @else {
                Start chat <kbd>↵</kbd>
              }
            </button>
          </div>
        </form>
      </div>
    }
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .back { display: inline-flex; align-items: center; gap: 2px; height: 40px; padding: 0 var(--s2) 0 2px; border-radius: var(--r); color: var(--accent); text-decoration: none; font-size: var(--fs-md); font-weight: 500; }
    .crumbs { display: flex; align-items: center; gap: 6px; font-weight: 500; }
    .crumbs a { color: var(--muted); text-decoration: none; border-radius: var(--r-sm); }
    .crumbs a:hover { color: var(--text); }
    .crumbs app-icon { color: var(--faint); }
    .page-head { align-items: center; gap: var(--s4); }
    .page-head .grow { flex: 1; min-width: 0; }
    .page-head p { display: flex; align-items: center; gap: var(--s3); min-width: 0; }
    .folder { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 44px; height: 44px; border-radius: var(--r-lg); background: var(--surface-2); border: 1px solid var(--border); color: var(--accent); }
    .branch { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 0 7px; height: 20px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); font: var(--fs-xs) var(--mono); color: var(--muted); }
    .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--fs-sm) var(--mono); color: var(--faint); }
    @media (max-width: 640px) { .page-head { flex-wrap: wrap; } .page-head .btn { width: 100%; } .page-head .folder { display: none; } }
    .toolbar { display: flex; align-items: center; gap: var(--s3); margin-bottom: var(--s3); }
    .toolbar .n { font-size: var(--fs-sm); color: var(--faint); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { font-size: var(--fs-sm); color: var(--muted); }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; font-size: var(--fs-sm); }
    .state { color: var(--muted); }
    .state.busy, .state.starting { color: var(--accent); }
    .state.idle { color: var(--idle); }
    .when { color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .empty-state .btn { margin-top: var(--s3); }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s3); }
    @media (max-width: 480px) { .two { grid-template-columns: 1fr; } }
    .note { margin: 0; font-size: var(--fs-sm); color: var(--faint); }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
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
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');
  /** What had focus before the sheet opened, to give it back on close. */
  private opener: HTMLElement | null = null;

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
    // \`autofocus\` only works on page load, not in content Angular adds later: focus the title by hand, so Esc and
    // Enter reach the sheet rather than the button behind it.
    afterRenderEffect(() => {
      const input = this.titleInput()?.nativeElement;
      if (!input) return;
      this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      input.focus();
    });
  }

  protected closeSheet(): void {
    if (!this.creating() || this.busy()) return;
    this.creating.set(false);
    this.opener?.focus();
    this.opener = null;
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
