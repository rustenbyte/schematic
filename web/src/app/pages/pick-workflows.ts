import { afterNextRender, ChangeDetectionStrategy, Component, computed, Directive, ElementRef, inject, Injector, input, output, signal, type Signal } from '@angular/core';
import type { Chat } from '../api';
import { ChatActions } from '../chat-actions';
import { isDone } from '../format';
import { Icon } from '../icon';
import { isTyping } from '../keys';

/** The workflows of a list being picked, to archive them together: `Select` starts it, and the rows then tick. */
export class Picking {
  private readonly list: Signal<readonly Chat[]>;
  /** The order the rows had when it started; null while nothing is being picked. */
  private readonly order = signal<readonly string[] | null>(null);
  private readonly picked = signal<ReadonlySet<string>>(new Set());
  /** The row ticked last: Shift+click goes from it. */
  private last: string | null = null;

  constructor(list: Signal<readonly Chat[]>) {
    this.list = list;
  }

  readonly on = computed(() => this.order() !== null);

  /** The list as it shows. While picking it keeps its order, so no row moves from under the pointer as Claude works. */
  readonly rows = computed<readonly Chat[]>(() => {
    const order = this.order();
    if (order === null) return this.list();
    const place = new Map(order.map((id, at) => [id, at]));
    const at = (chat: Chat) => place.get(chat.id) ?? order.length;
    return [...this.list()].sort((a, b) => at(a) - at(b));
  });

  /** What is ticked and still in the list. */
  readonly chosen = computed(() => this.rows().filter((chat) => this.picked().has(chat.id)));

  has(id: string): boolean {
    return this.picked().has(id);
  }

  start(): void {
    this.order.set(this.list().map((chat) => chat.id));
    this.clear();
  }

  stop(): void {
    this.order.set(null);
    this.clear();
  }

  /** Ticks a row, or unticks it; with `through`, every row from the one ticked last becomes as this one. */
  toggle(id: string, through = false): void {
    const ids = this.rows().map((chat) => chat.id);
    const from = through && this.last !== null ? ids.indexOf(this.last) : -1;
    const to = ids.indexOf(id);
    const reached = from === -1 ? [id] : ids.slice(Math.min(from, to), Math.max(from, to) + 1);
    const next = new Set(this.picked());
    const on = !next.has(id);
    for (const one of reached) {
      if (on) next.add(one);
      else next.delete(one);
    }
    this.picked.set(next);
    this.last = id;
  }

  all(): void {
    this.picked.set(new Set(this.rows().map((chat) => chat.id)));
  }

  clear(): void {
    this.picked.set(new Set());
    this.last = null;
  }
}

/** Archives every workflow of a list that is done, once confirmed: beside `Select`, and only there while one is. */
@Component({
  selector: 'app-archive-done',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (done().length) {
      <button type="button" class="btn small" [disabled]="busy()" (click)="archive()" title="Archive the workflows whose work is accepted">
        <app-icon name="archive" [size]="14" /> {{ busy() ? 'Archiving…' : 'Archive ' + done().length + ' done' }}
      </button>
    }
  `,
  styles: `
    :host { display: contents; }
    .btn { padding: 0 10px; white-space: nowrap; }
  `,
})
export class ArchiveDone {
  readonly chats = input.required<readonly Chat[]>();
  /** Why some could not be archived; empty as it starts again. */
  readonly failed = output<string>();
  private readonly actions = inject(ChatActions);
  protected readonly busy = signal(false);
  protected readonly done = computed(() => this.chats().filter(isDone));

  protected async archive(): Promise<void> {
    this.busy.set(true);
    this.failed.emit('');
    try {
      await this.actions.archiveMany(this.done());
    } catch (error) {
      this.failed.emit((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}

/** What a workflow's row holds, written once for the link it is and the box it is while picking: `let-chat` is the workflow. */
@Directive({ selector: 'ng-template[appRowOf]' })
export class RowOf {
  static ngTemplateContextGuard(_: RowOf, context: unknown): context is { $implicit: Chat } {
    return true;
  }
}

/** A workflow's row while picking: its content after a box that ticks. Space ticks it, ↑ and ↓ go to the next. */
@Component({
  selector: 'button[appPickRow]',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    type: 'button',
    role: 'checkbox',
    '[class.on]': 'picked()',
    '[attr.aria-checked]': 'picked()',
    '(click)': 'pick.emit($event.shiftKey)',
    '(keydown.arrowdown)': 'move($event, 1)',
    '(keydown.arrowup)': 'move($event, -1)',
  },
  template: `
    <span class="box">
      @if (picked()) {
        <app-icon name="check" [size]="11" [stroke]="3" />
      }
    </span>
    <ng-content />
  `,
  styles: `
    :host { width: 100%; border: 0; background: none; text-align: left; -webkit-user-select: none; user-select: none; }
    :host(.on), :host(.on:hover) { background: var(--accent-soft); }
    /* A finger leaves the row it tapped hovered: unticked, it must not look picked. */
    @media (hover: none) { :host(:hover:not(.on)) { background: none; } }
    :host(:focus-visible) { outline-offset: -2px; }
    .box { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; border-radius: 4px; border: 1.5px solid var(--border-strong); background: var(--surface); color: var(--accent-text); }
    :host(.on) .box { border-color: var(--accent); background: var(--accent); }
  `,
})
export class PickRow {
  readonly picked = input.required<boolean>();
  /** The row was ticked or unticked; true with Shift held. */
  readonly pick = output<boolean>();
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  protected move(event: Event, by: 1 | -1): void {
    const row = this.host.nativeElement;
    const next = by === 1 ? row.nextElementSibling : row.previousElementSibling;
    event.preventDefault();
    if (next instanceof HTMLElement) next.focus();
  }
}

/**
 * The bar over a list being picked, in place of its own: how many, all or none, and Archive. It stays in sight as the
 * list scrolls, and closes once they are archived. Esc closes it, ⌘A (Ctrl+A) picks all.
 */
@Component({
  selector: 'app-pick-bar',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="bar" role="group" aria-label="Archive workflows">
      <span class="n" role="status">{{ count() ? count() + ' selected' : 'None selected' }}</span>
      <button type="button" class="btn small ghost" [disabled]="busy()" (click)="allOrNone()">{{ every() ? 'Select none' : 'Select all' }}</button>
      <span class="end">
        <button type="button" class="btn small ghost" [disabled]="busy()" (click)="picking().stop()" title="Cancel (Esc)">Cancel</button>
        <button type="button" class="btn small danger" [disabled]="!count() || busy()" (click)="archive()">
          <app-icon name="archive" [size]="14" /> {{ busy() ? 'Archiving…' : count() ? 'Archive ' + count() : 'Archive' }}
        </button>
      </span>
    </div>
    @if (error()) {
      <p class="error" role="alert"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
    }
  `,
  styles: `
    :host { display: block; position: sticky; top: var(--pick-top, 0px); z-index: 5; margin: calc(-1 * var(--s2)) 0 var(--s1); padding: var(--s2) 0; background: var(--bg); }
    .bar { display: flex; align-items: center; gap: var(--s2); min-height: 32px; }
    .n { font-size: var(--fs-ui); font-weight: 550; color: var(--text-strong); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .end { display: flex; gap: var(--s2); margin-left: auto; }
    .error { margin: 0; padding-bottom: 0; }
  `,
})
export class PickBar {
  readonly picking = input.required<Picking>();
  private readonly actions = inject(ChatActions);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly count = computed(() => this.picking().chosen().length);
  protected readonly every = computed(() => this.count() > 0 && this.count() === this.picking().rows().length);

  constructor() {
    // From the keyboard, the first row is next.
    const injector = inject(Injector);
    const host: ElementRef<HTMLElement> = inject(ElementRef);
    afterNextRender(() => host.nativeElement.parentElement?.querySelector<HTMLElement>('button[appPickRow]')?.focus({ preventScroll: true }), { injector });
  }

  protected allOrNone(): void {
    if (this.every()) this.picking().clear();
    else this.picking().all();
  }

  /** Archives what is ticked, once confirmed. What could not be archived stays in the list, ticked, with why. */
  protected async archive(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      if (await this.actions.archiveMany(this.picking().chosen())) this.picking().stop();
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || this.busy() || isTyping(event.target)) return;
    if (event.key === 'Escape') this.picking().stop();
    else if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') this.picking().all();
    else return;
    event.preventDefault();
  }
}
