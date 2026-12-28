import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, type ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import type { AppShow, Chat, InApp } from '../api';
import { asksYou, needsYou } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { Workspace } from '../workspace';
import { showWhat } from './model';
import { chosenIn, insteadOf, memberWords, Together } from './together';

/**
 * Beside a project's own app: the workflows whose changes it runs together. A strip switches between their chats, and
 * All lists the project's workflows, to put in the app or leave out, each with how it is in it. What a workflow whose
 * chat is not open showed on the app waits here (`offers`), so that none takes the page from another.
 */
@Component({
  selector: 'app-beside',
  imports: [Icon, DockedChat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (chosen().length) {
      <div class="strip">
        <div #strip class="chats" role="group" aria-label="The workflows in the app">
          @for (one of chosen(); track one.chat.id) {
            <button
              type="button"
              class="chat"
              [class.on]="!listed() && one.chat.id === open()"
              [attr.aria-pressed]="!listed() && one.chat.id === open()"
              (click)="pick(one.chat.id)"
              [title]="(one.chat.title || 'New workflow') + ': ' + words(one.member)"
            >
              <span class="dot" [class]="one.chat.status" [class.waiting]="asksYou(one.chat)"></span>
              <span class="ellipsis">{{ one.chat.title || 'New workflow' }}</span>&ngsp;
              @if (needsYou(one.chat)) {
                <span class="needs">Needs you</span>
              } @else if (one.member.state !== 'in') {
                <span class="out">left out</span>
              }
              @if (offers().has(one.chat.id)) {
                <span class="showed" role="img" aria-label="Claude showed you something" title="Claude showed you something"></span>
              }
            </button>
          }
        </div>
        <button type="button" class="btn small ghost all" [class.on]="listed()" [attr.aria-pressed]="listed()" (click)="listing.set(!listed())" title="The project's workflows, to put in the app or leave out">
          All
        </button>
      </div>
    }
    @if (offer(); as o) {
      <div class="offer" role="status">
        <app-icon name="monitor" [size]="14" />
        <span class="offer-text"><b>{{ o.from }}</b> showed you something on the app{{ o.what ? ': ' + o.what : '' }}</span>
        <button type="button" class="btn small" (click)="shown.emit(o.chatId)">Show it</button>
        <button type="button" class="icon-btn" (click)="dismissed.emit(o.chatId)" aria-label="Leave it" title="Leave it: it stays in its chat"><app-icon name="x" [size]="13" /></button>
      </div>
    }
    @if (!listed() && open(); as id) {
      <app-docked-chat [projectId]="projectId()" [chatId]="id" view="app" [selection]="selection()" [intro]="intro()" (ask)="ask.emit()" />
    } @else {
      <div class="list">
        @if (selection() && open() === null) {
          <p class="about">
            <span class="ellipsis"><b>{{ selection() }}</b></span>
            <button type="button" class="btn small ghost" (click)="ask.emit()">Start a workflow about it @if (layout.desktop()) {<kbd>A</kbd>}</button>
          </p>
        }
        <p class="lead">
          The app runs the changes of the workflows you put in it together{{ base() ? ', on ' : '' }}@if (base(); as b) {<code>{{ b }}</code>}, as their Claude makes them.
        </p>
        @if (rows().length) {
          <ul>
            @for (row of rows(); track row.chat.id) {
              <li>
                <label [class.off]="row.member.state === 'folder'">
                  <input type="checkbox" [checked]="row.member.chosen" [disabled]="saving() || row.member.state === 'folder'" (change)="toggle(row.chat.id)" />
                  <span class="body">
                    <span class="name ellipsis">{{ row.chat.title || 'New workflow' }}</span>
                    <span class="how">
                      @if (row.member.state === 'conflicts') {
                        <app-icon class="conflict" name="alert" [size]="12" />
                      }
                      {{ words(row.member) }}
                    </span>
                  </span>
                </label>
                @if (row.member.state === 'conflicts' && row.member.with) {
                  <button type="button" class="btn small" [disabled]="saving()" (click)="instead(row.member)" title="Put this one in, and leave out what it conflicts with">Show this one instead</button>
                }
                @if (row.member.chosen) {
                  <button type="button" class="icon-btn" (click)="pick(row.chat.id)" aria-label="Open its chat" title="Open its chat"><app-icon name="chat" [size]="14" /></button>
                }
              </li>
            }
          </ul>
        } @else {
          <p class="none">The project has no workflows yet.</p>
        }
        @if (fault()) {
          <p class="fault">{{ fault() }}</p>
        }
        <button type="button" class="btn" [disabled]="workspace.starting() !== null" (click)="start()" title="A workflow of its own on the app's branch, put in the app">
          <app-icon name="plus" [size]="14" /> New workflow
        </button>
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; font-size: var(--fs-ui); line-height: 1.45; }
    .strip { flex: none; display: flex; align-items: center; gap: var(--s2); padding: 6px var(--s2) 6px var(--s2); border-bottom: 1px solid var(--border); }
    .chats { flex: 1; min-width: 0; display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none; }
    .chat { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; max-width: 14rem; height: 28px; padding: 0 9px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    .chat:hover { color: var(--text); background: var(--surface-2); }
    .chat.on { background: var(--surface-2); color: var(--text-strong); font-weight: 560; }
    .chat:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent); }
    .needs { flex: none; color: var(--waiting); font-size: var(--fs-xs); font-weight: 560; }
    .out { flex: none; color: var(--faint); font-size: var(--fs-xs); font-weight: 400; }
    .showed { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
    .all { flex: none; }
    .all.on { background: var(--surface-2); color: var(--text); }
    .offer { flex: none; display: flex; align-items: center; gap: var(--s2); padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); color: var(--muted); font-size: var(--fs-sm); }
    .offer app-icon { flex: none; }
    .offer-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .offer b { color: var(--text); font-weight: 600; }
    .icon-btn { flex: none; width: 26px; height: 26px; }
    app-docked-chat { flex: 1; min-height: 0; }
    .list { flex: 1; min-height: 0; overflow-y: auto; padding: var(--s3); }
    .list > .btn { margin-top: var(--s3); }
    .about { display: flex; align-items: center; gap: var(--s2); margin: 0 0 var(--s3); color: var(--muted); font-size: var(--fs-sm); }
    .about .ellipsis { flex: 1; min-width: 0; }
    .about b { color: var(--text); }
    .lead { margin: 0 0 var(--s3); color: var(--muted); font-size: var(--fs-sm); }
    .lead code { font-size: var(--fs-xs); }
    ul { margin: 0; padding: 0; list-style: none; }
    li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); padding: 7px 0; border-top: 1px solid var(--border); }
    li:last-child { border-bottom: 1px solid var(--border); }
    label { flex: 1 1 12rem; min-width: 0; display: flex; align-items: flex-start; gap: var(--s2); cursor: pointer; }
    label.off { cursor: default; }
    label input { flex: none; margin: 3px 0 0; accent-color: var(--accent); }
    .body { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .name { color: var(--text); font-weight: 550; }
    .off .name { color: var(--muted); }
    .how { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .how .conflict { color: var(--waiting); vertical-align: -2px; }
    .none { color: var(--muted); }
    .fault { margin: var(--s3) 0 0; color: var(--fault); font-size: var(--fs-sm); }
    kbd { margin-left: 4px; }
  `,
})
export class Beside {
  readonly projectId = input.required<string>();
  /** What is selected on the app, by name; null for nothing. */
  readonly selection = input<string | null>(null);
  readonly intro = input.required<DockIntro>();
  /** What workflows whose chat is not open showed on the app, not looked at yet. */
  readonly offers = input<ReadonlyMap<string, AppShow>>(new Map());
  /** Ask about what is selected: the page puts it into the box of the chat open. */
  readonly ask = output<void>();
  /** The person wants to see what this workflow showed. */
  readonly shown = output<string>();
  readonly dismissed = output<string>();

  private readonly together = inject(Together);
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  /** The chat docked here, for the page to put words into. */
  readonly docked = viewChild(DockedChat);
  private readonly strip = viewChild<ElementRef<HTMLElement>>('strip');
  protected readonly asksYou = asksYou;
  protected readonly needsYou = needsYou;
  /** Whether All is open in the chat's place. */
  readonly listing = signal(false);
  protected readonly saving = signal(false);
  protected readonly fault = signal('');

  protected readonly base = computed(() => this.together.view(this.projectId())?.base ?? null);
  readonly open = computed(() => this.together.beside(this.projectId()));
  protected readonly listed = computed(() => this.listing() || this.open() === null);
  protected readonly rows = computed(() =>
    (this.together.view(this.projectId())?.members ?? []).flatMap((member): { member: InApp; chat: Chat }[] => {
      const chat = this.workspace.chat(member.chatId);
      return chat === undefined ? [] : [{ member, chat }];
    }),
  );
  protected readonly chosen = computed(() => this.rows().filter((row) => row.member.chosen));
  /** The show to offer: of the chat open where it has one, else the latest. */
  protected readonly offer = computed(() => {
    const offers = this.offers();
    const show = offers.get(this.open() ?? '') ?? [...offers.values()].at(-1);
    return show === undefined ? null : { chatId: show.chatId, from: this.title(show.chatId), what: show.note || showWhat(show) };
  });

  constructor() {
    // The chat open is in sight on the strip, however many there are.
    afterRenderEffect(() => {
      this.open();
      this.listed();
      const strip = this.strip()?.nativeElement;
      const on = strip?.querySelector<HTMLElement>('.chat.on');
      if (strip === undefined || on == null) return;
      const [left, right] = [on.offsetLeft - strip.offsetLeft, on.offsetLeft - strip.offsetLeft + on.offsetWidth];
      if (left < strip.scrollLeft) strip.scrollLeft = left;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    });
  }

  private title(chatId: string): string {
    return this.workspace.chat(chatId)?.title || 'New workflow';
  }

  protected words(member: InApp): string {
    return memberWords(member, this.base(), (chatId) => this.title(chatId));
  }

  /** Opens a workflow's chat here. */
  pick(chatId: string): void {
    this.listing.set(false);
    this.together.open(this.projectId(), chatId);
  }

  /** The chat of the next workflow in the app (1), or of the one before (-1). */
  step(by: 1 | -1): void {
    const ids = this.chosen().map((row) => row.chat.id);
    if (ids.length === 0) return;
    const at = this.listed() ? (by === 1 ? -1 : ids.length) : ids.indexOf(this.open() ?? '');
    this.pick(ids[(at + by + ids.length) % ids.length] as string);
  }

  protected toggle(chatId: string): void {
    const chosen = chosenIn(this.together.view(this.projectId()));
    this.choose(chosen.includes(chatId) ? chosen.filter((id) => id !== chatId) : [...chosen, chatId]);
  }

  protected instead(member: InApp): void {
    if (member.with !== null) this.choose(insteadOf(chosenIn(this.together.view(this.projectId())), member.chatId, member.with));
  }

  private choose(workflows: string[]): void {
    // The list stays open as the first is ticked: more may follow.
    this.listing.set(true);
    void this.act(() => this.together.choose(this.projectId(), { workflows }));
  }

  protected start(): void {
    void this.act(async () => {
      await this.together.start(this.projectId());
      this.listing.set(false);
    });
  }

  private async act(change: () => Promise<unknown>): Promise<void> {
    this.saving.set(true);
    this.fault.set('');
    try {
      await change();
    } catch (error) {
      this.fault.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.saving.set(false);
    }
  }
}
