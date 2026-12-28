import { NgTemplateOutlet } from '@angular/common';
import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, forwardRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Api, type Chat, type Side } from '../api';
import { ChatActions } from '../chat-actions';
import { ContextMenu, type MenuEntry, MenuTrigger } from '../context-menu';
import { ago, openSides, plain, sideState } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { ChatPage } from '../pages/chat';
import { SideChats } from '../side-chats';
import type { DockIntro } from '../workbench/docked-chat';
import { ConclusionCard } from './conclusion-card';
import { ContextMeter } from './context-meter';

/**
 * The side chats open at the same time, as tabs to go between them: each says when it needs the person. Docked beside a
 * view, the main chat is the first of them.
 */
@Component({
  selector: 'app-side-tabs',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tabs" role="group" aria-label="Chats of this workflow">
      @if (main()) {
        <button type="button" [class.on]="current() === null" [attr.aria-pressed]="current() === null" (click)="chosen.emit(null)">
          <app-icon name="chat" [size]="13" /> <span class="ellipsis">Main chat</span>
        </button>
      }
      @for (side of listed(); track side.id) {
        <button type="button" [class.on]="current() === side.id" [attr.aria-pressed]="current() === side.id" (click)="chosen.emit(side.id)" [title]="side.title + ' · ' + stateOf(side)">
          <span class="dot" [class]="side.closed ? 'stopped' : side.status" [class.waiting]="side.waiting"></span>
          <span class="ellipsis">{{ side.title }}</span>
        </button>
      }
    </div>
  `,
  styles: `
    :host { display: block; flex: none; border-bottom: 1px solid var(--border); }
    .tabs { display: flex; gap: 2px; padding: var(--s1) var(--s2); overflow-x: auto; scrollbar-width: none; }
    button { flex: 0 1 auto; display: inline-flex; align-items: center; gap: 6px; min-width: 120px; max-width: 200px; height: 30px; padding: 0 10px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    button:hover { background: var(--surface-2); color: var(--text); }
    button.on { flex-shrink: 0; background: var(--surface-3); color: var(--text-strong); font-weight: 550; }
    button:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent); }
    app-icon, .dot { flex: none; }
    @media (hover: none) { button { height: 36px; } }
  `,
})
export class SideTabs {
  /** The workflow. */
  readonly chat = input.required<Chat>();
  /** The side chat in sight; null for the main chat, or none. */
  readonly current = input<string | null>(null);
  /** Whether the main chat is one of them. */
  readonly main = input(false);
  readonly chosen = output<string | null>();

  protected readonly stateOf = sideState;
  /** Those open, and the one in sight where it is closed. */
  protected readonly listed = computed(() => {
    const open = openSides(this.chat());
    const current = this.chat().sides?.find((side) => side.id === this.current());
    return current === undefined || open.includes(current) ? open : [...open, current];
  });
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  constructor() {
    // More of them than fit scroll along: the one in sight stays in it.
    afterRenderEffect(() => {
      this.current();
      this.listed().length;
      this.host.nativeElement.querySelector('.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }
}

/** One side chat, whole: its head, which closes it with a conclusion for the main chat, and its conversation. */
@Component({
  selector: 'app-side-chat',
  imports: [forwardRef(() => ChatPage), ConclusionCard, ContextMeter, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      @if (list()) {
        <button type="button" class="icon-btn" (click)="left.emit()" aria-label="All side chats" title="All side chats"><app-icon name="chevron-left" [size]="16" /></button>
      }
      @if (renaming()) {
        <input #name class="name" [value]="side().title" aria-label="Side chat title" (keydown.enter)="rename(name.value)" (keydown.escape)="renaming.set(false)" (blur)="rename(name.value)" />
      } @else {
        <span class="title ellipsis" [title]="side().title" (dblclick)="renaming.set(true)">{{ side().title }}</span>
      }
      <app-context-meter [usage]="usage()" />
      @if (side().closed) {
        <span class="state">Archived</span>
        <button type="button" class="btn small" (click)="reopen()">Restore</button>
      } @else if (!concluding()) {
        <button type="button" class="btn small" (click)="conclude()">Close side chat</button>
      }
      <button #more type="button" class="icon-btn" [class.on]="menu.isFrom(more)" (click)="openMore(more)" aria-label="More" aria-haspopup="menu" [attr.aria-expanded]="menu.isFrom(more)">
        <app-icon name="more" [size]="16" />
      </button>
    </div>
    @if (error()) {
      <p class="error" role="alert"><app-icon name="alert" [size]="13" /> {{ error() }}</p>
    }
    <app-chat [chatId]="side().id" [embedded]="true" [intro]="intro" [boxed]="!concluding()" [focused]="sides.holder() === side().id" />
    @if (concluding()) {
      <app-conclusion [side]="side()" (kept)="concludes.set(null)" (closed)="concludes.set(null)" />
    }
  `,
  styles: `
    :host { flex: 1; display: flex; flex-direction: column; min-height: 0; font-size: var(--fs-md); line-height: 1.5; }
    .head { flex: none; display: flex; align-items: center; gap: var(--s2); min-height: 44px; padding: 0 var(--s2) 0 var(--s3); border-bottom: 1px solid var(--border); }
    .head:has(> .icon-btn:first-child) { padding-left: var(--s1); }
    app-context-meter { --meter-width: 36px; }
    /* Narrow, as on a phone: the title needs the room, and the percentage says it. */
    .head { container-type: inline-size; }
    @container (max-width: 420px) { app-context-meter { --meter-display: none; --percent-width: 0; } }
    .title { flex: 1; min-width: 0; font-size: var(--fs-ui); font-weight: 600; color: var(--text-strong); }
    .name { flex: 1; min-width: 0; height: 30px; padding: 0 var(--s2); border: 1px solid var(--accent); border-radius: var(--r-sm); background: var(--surface); color: var(--text); font: inherit; font-size: var(--fs-ui); }
    .state { flex: none; font-size: var(--fs-sm); color: var(--muted); }
    app-chat { flex: 1; min-height: 0; }
    .error { display: flex; align-items: center; gap: 6px; flex: none; margin: 0; padding: var(--s2) var(--s3); color: var(--danger); font-size: var(--fs-sm); }
  `,
})
export class SideChatView {
  readonly side = input.required<Side>();
  /** Whether it goes back to the list of side chats. */
  readonly list = input(false);
  readonly left = output<void>();

  protected readonly sides = inject(SideChats);
  protected readonly menu = inject(ContextMenu);
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly actions = inject(ChatActions);
  private readonly nameBox = viewChild<ElementRef<HTMLInputElement>>('name');
  /** Its conversation, for a view beside it that puts words in its box. */
  readonly page = viewChild<ChatPage>(forwardRef(() => ChatPage));

  protected readonly intro: DockIntro = {
    icon: 'branch',
    title: 'New side chat',
    text: 'Claude knows what was said in the main chat up to here. Your first message names it.',
  };
  /** The side chat being closed: its conclusion is in the place of its box. */
  protected readonly concludes = signal<string | null>(null);
  protected readonly concluding = computed(() => this.concludes() === this.side().id && !this.side().closed);
  protected readonly renaming = signal(false);
  protected readonly error = signal('');
  /** Its own context window's, not the main chat's. */
  protected readonly usage = computed(() => this.live.chats().get(this.side().id)?.usage);

  constructor() {
    // Another side chat in its place: what went wrong in the one before is not said over it.
    const id = computed(() => this.side().id);
    effect(() => {
      id();
      untracked(() => {
        this.error.set('');
        this.renaming.set(false);
      });
    });
    effect(() => {
      const box = this.nameBox()?.nativeElement;
      box?.focus();
      box?.select();
    });
  }

  /** Closes it with a conclusion; one nothing was said in just goes. */
  protected conclude(): void {
    const side = this.side();
    if (this.live.chats().get(side.id)?.launched === false && side.lastText === '') void this.tried(() => this.sides.close(side.id));
    else this.concludes.set(side.id);
  }

  protected reopen(): void {
    void this.tried(async () => this.live.remember(await this.api.start(this.side().id)));
  }

  protected rename(title: string): void {
    if (!this.renaming()) return;
    this.renaming.set(false);
    const side = this.side();
    if (title.trim() !== '' && title.trim() !== side.title) void this.tried(async () => this.live.remember(await this.api.rename(side.id, title.trim())));
  }

  protected openMore(button: HTMLElement): void {
    const chat = this.live.chats().get(this.side().id);
    if (chat === undefined) return;
    const entries = this.actions.sideMenu(chat, { act: (action) => void this.tried(action), rename: () => this.renaming.set(true), page: true });
    const side = this.side();
    if (!side.closed) entries.push('separator', { label: 'Archive', icon: 'archive', danger: true, run: () => void this.tried(() => this.sides.archive(side)) });
    this.menu.toggle(entries, button);
  }

  private async tried(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }
}

/** A workflow's side chats, in the dock beside its main chat: the list of them, those archived folded away, or the one in sight with tabs to the others. */
@Component({
  selector: 'app-side-chats',
  imports: [SideChatView, SideTabs, Icon, MenuTrigger, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (side(); as shown) {
      @if (several()) {
        <app-side-tabs [chat]="chat()" [current]="shown.id" (chosen)="choose($event)" />
      }
      <app-side-chat [side]="shown" [list]="true" (left)="sides.leave(chat().id)" />
    } @else {
      <div class="list">
        @if (error()) {
          <p class="error" role="alert"><app-icon name="alert" [size]="13" /> {{ error() }}</p>
        }
        @if (open().length === 0) {
          <div class="empty-state">
            <span class="glyph"><app-icon name="branch" [size]="20" /></span>
            <h2>{{ archived().length === 0 ? 'No side chats' : 'No open side chats' }}</h2>
            <p>Branch off to work something out beside this chat, as often as you like. A side chat starts with all that was said here, and closes with a conclusion for this one.</p>
            <button type="button" class="btn primary" (click)="branchOff()" [disabled]="!chat().launched || branching()">
              <app-icon name="branch" [size]="14" /> Branch off from now
              @if (layout.desktop()) {
                <kbd>⌥B</kbd>
              }
            </button>
          </div>
        } @else {
          @for (one of open(); track one.id) {
            <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: one }" />
          }
          <button type="button" class="btn more" (click)="branchOff()" [disabled]="!chat().launched || branching()">
            <app-icon name="branch" [size]="14" /> Branch off from now
            @if (layout.desktop()) {
              <kbd>⌥B</kbd>
            }
          </button>
        }
        @if (archived().length > 0) {
          <button type="button" class="fold" (click)="unfolded.set(!unfolded())" [attr.aria-expanded]="unfolded()">
            <app-icon class="chev" [class.open]="unfolded()" name="chevron-right" [size]="12" [stroke]="2.2" /> Archived <span class="n">{{ archived().length }}</span>
          </button>
          @if (unfolded()) {
            @for (one of archived(); track one.id) {
              <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: one }" />
            }
          }
        }
      </div>
    }
    <ng-template #row let-one>
      <div class="item" [appMenu]="rowMenu(one)">
        <button type="button" class="row" (click)="sides.show(chat().id, one.id)">
          <span class="dot" [class]="one.closed ? 'stopped' : one.status" [class.waiting]="one.waiting"></span>
          <span class="grow">
            <span class="ellipsis what">{{ one.title }}</span>
            <span class="ellipsis said">{{ plain(one.lastText) || 'Nothing said yet' }}</span>
          </span>
          <span class="end">
            @if (one.waiting) {
              <span class="badge waiting">Needs you</span>
            } @else if (!one.closed) {
              <span class="state">{{ stateOf(one) }}</span>
            }
            <span class="when">{{ ago(one.updatedAt) }}</span>
          </span>
        </button>
        @if (one.closed) {
          <button type="button" class="icon-btn put" (click)="reopen(one)" [attr.aria-label]="'Restore ' + one.title" title="Restore"><app-icon name="refresh" [size]="15" /></button>
        } @else {
          <button type="button" class="icon-btn put" (click)="archive(one)" [attr.aria-label]="'Archive ' + one.title" title="Archive"><app-icon name="archive" [size]="15" /></button>
        }
      </div>
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; font-size: var(--fs-md); line-height: 1.5; }
    .list { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s2); display: flex; flex-direction: column; gap: 2px; }
    .empty-state { padding: var(--s6) var(--s4); }
    .empty-state .btn { margin-top: var(--s4); }
    .item { flex: none; display: flex; align-items: center; border-radius: var(--r); }
    .item:hover { background: var(--surface-2); }
    .row { flex: 1; display: flex; align-items: center; gap: var(--s3); min-width: 0; padding: 10px var(--s1) 10px var(--s3); border: 0; border-radius: var(--r); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
    .put { flex: none; margin-right: var(--s1); }
    /* With a pointer the button comes with it, and with the keyboard; a finger has nothing to hover with. */
    @media (hover: hover) { .item:not(:hover, :focus-within, .menu-open) .put { opacity: 0; } }
    .fold { flex: none; align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; margin: var(--s2) var(--s2); height: 30px; padding: 0 var(--s2); border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    .fold:hover { background: var(--surface-2); color: var(--text); }
    .fold:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .fold .n { color: var(--faint); font-variant-numeric: tabular-nums; }
    .chev { transition: transform var(--t) var(--ease); }
    .chev.open { transform: rotate(90deg); }
    .row:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .what { font-size: var(--fs-ui); font-weight: 550; color: var(--text-strong); }
    .said { font-size: var(--fs-sm); color: var(--muted); }
    .end { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
    .state { flex: none; font-size: var(--fs-sm); color: var(--muted); }
    .when { font-size: var(--fs-xs); color: var(--faint); }
    .btn.more { flex: none; align-self: flex-start; margin: var(--s3) var(--s3); }
    .error { display: flex; align-items: center; gap: 6px; flex: none; margin: 0; padding: var(--s2) var(--s3); color: var(--danger); font-size: var(--fs-sm); }
  `,
})
export class SideChatsPanel {
  /** The workflow. */
  readonly chat = input.required<Chat>();

  protected readonly sides = inject(SideChats);
  protected readonly layout = inject(Layout);

  protected readonly plain = plain;
  protected readonly ago = ago;
  protected readonly stateOf = sideState;
  protected readonly side = computed(() => this.sides.openBeside(this.chat()));
  /** Whether there is another to go to than the one in sight. */
  protected readonly several = computed(() => openSides(this.chat()).some((side) => side.id !== this.side()?.id));
  /** Those open, and those archived, which are folded away; the latest first. */
  protected readonly open = computed(() => this.listed(false));
  protected readonly archived = computed(() => this.listed(true));
  protected readonly unfolded = signal(false);
  protected readonly branching = signal(false);
  protected readonly error = signal('');

  private readonly api = inject(Api);
  private readonly live = inject(Live);

  private listed(closed: boolean): Side[] {
    return (this.chat().sides ?? []).filter((side) => side.closed === closed).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  protected rowMenu(side: Side): MenuEntry[] {
    return [
      { label: 'Open', icon: 'open', run: () => this.sides.show(this.chat().id, side.id) },
      'separator',
      side.closed
        ? { label: 'Restore', icon: 'refresh', run: () => void this.reopen(side) }
        : { label: 'Archive', icon: 'archive', danger: true, run: () => void this.archive(side) },
    ];
  }

  protected archive(side: Side): Promise<void> {
    return this.tried(() => this.sides.archive(side));
  }

  protected reopen(side: Side): Promise<void> {
    return this.tried(async () => {
      this.live.remember(await this.api.start(side.id));
      this.sides.show(this.chat().id, side.id);
    });
  }

  private async tried(action: () => Promise<unknown>): Promise<void> {
    this.error.set('');
    try {
      await action();
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }

  protected choose(side: string | null): void {
    if (side !== null) this.sides.show(this.chat().id, side);
  }

  protected async branchOff(): Promise<void> {
    this.branching.set(true);
    await this.tried(async () => this.sides.show(this.chat().id, (await this.sides.branchOff(this.chat().id)).id));
    this.branching.set(false);
  }
}
