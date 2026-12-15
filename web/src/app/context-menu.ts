import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  Directive,
  ElementRef,
  inject,
  Injectable,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';
import { Icon, type IconName } from './icon';
import { Layout } from './layout';

/** One action of a menu. */
export interface MenuItem {
  readonly label: string;
  readonly run: () => void;
  readonly icon?: IconName;
  /** The keys that do the same where the menu opened, shown at its right. */
  readonly keys?: string;
  /** A setting that is on or off: a tick shows when it is on. */
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

/** An item, or a line between two groups of them. */
export type MenuEntry = MenuItem | 'separator';

/** Where a menu opens: at a point of the window (a right-click), or under an element (a button, a focused row). */
export type MenuAt = { readonly x: number; readonly y: number } | { readonly below: Element; readonly align?: 'start' | 'end' };

/**
 * An open menu. It stands at `x`, `y`, or ends at `x` when `end`; with no room below it goes up to end at `flipY`.
 * `owner` is the element it belongs to, `restore` what had the focus before it opened.
 */
export type OpenMenu = {
  readonly items: readonly MenuEntry[];
  readonly x: number;
  readonly y: number;
  readonly flipY: number;
  readonly end: boolean;
  readonly owner: Element | null;
  readonly restore: HTMLElement | null;
  /** Opened by a click on its owner, which closes it again. */
  readonly toggles: boolean;
};

const MARGIN = 4;

/** Where a menu of this size goes in a window of that size: where it was asked for, else turned back into the window. */
export function place(menu: Pick<OpenMenu, 'x' | 'y' | 'flipY' | 'end'>, width: number, height: number, windowWidth: number, windowHeight: number): { left: number; top: number } {
  let left = menu.end ? menu.x - width : menu.x;
  if (!menu.end && left + width > windowWidth - MARGIN) left = menu.x - width;
  let top = menu.y;
  if (top + height > windowHeight - MARGIN) top = menu.flipY - height;
  return {
    left: Math.max(MARGIN, Math.min(left, windowWidth - width - MARGIN)),
    top: Math.max(MARGIN, Math.min(top, windowHeight - height - MARGIN)),
  };
}

/** The keys that open an element's menu from the keyboard, as a right-click does. */
export function isMenuKey(event: KeyboardEvent): boolean {
  return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey);
}

/**
 * The app's one menu, which a right-click, a menu key or a ⋯ button opens: on a chat, a project, a part of the map. It
 * shows one at a time; `<app-context-menu>` draws it.
 */
@Injectable({ providedIn: 'root' })
export class ContextMenu {
  private readonly state = signal<OpenMenu | null>(null);
  readonly shown = this.state.asReadonly();

  /** Opens `items` at a point or under an element; a menu with no items does not open. */
  open(items: readonly MenuEntry[], at: MenuAt, owner: Element | null = null, toggles = false): void {
    if (!items.some((entry) => entry !== 'separator')) {
      this.close();
      return;
    }
    const active = document.activeElement;
    const previous = this.state();
    // A menu opened from within the open one gives the focus back to where that one would.
    const restore =
      previous !== null && active?.closest('.context-menu') ? previous.restore : active instanceof HTMLElement && active !== document.body ? active : null;
    let where: Pick<OpenMenu, 'x' | 'y' | 'flipY' | 'end'>;
    if ('below' in at) {
      const box = at.below.getBoundingClientRect();
      const end = at.align === 'end';
      where = { x: end ? box.right : box.left, y: box.bottom + (end ? 6 : 2), flipY: box.top - (end ? 6 : 2), end };
    } else {
      where = { x: at.x, y: at.y, flipY: at.y, end: false };
    }
    this.state.set({ items, ...where, owner, restore, toggles });
  }

  /** For a button: opens its menu under it, or closes it when it is open. */
  toggle(items: readonly MenuEntry[], button: Element): void {
    if (this.isFrom(button)) this.close(true);
    else this.open(items, { below: button, align: 'end' }, button, true);
  }

  /** Whether the open menu is this element's. */
  isFrom(element: Element): boolean {
    return this.state()?.owner === element;
  }

  /** Closes the menu; `refocus` gives the focus back to what had it, when the keyboard closed it. */
  close(refocus = false): void {
    const shown = this.state();
    if (shown === null) return;
    this.state.set(null);
    if (refocus && shown.restore?.isConnected) shown.restore.focus({ preventScroll: true });
  }
}

/**
 * The open menu, at the pointer or under what it belongs to. Arrows move through it; Enter runs an item; Escape and Tab
 * close it. It closes on a press anywhere else, a scroll, a resize, leaving the window, and on going to another page.
 */
@Component({
  selector: 'app-context-menu',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (menu.shown(); as shown) {
      <div #box class="menu context-menu" role="menu" (keydown)="key($event)" (contextmenu)="$event.preventDefault()">
        @for (entry of shown.items; track $index) {
          @if (entry === 'separator') {
            <hr role="separator" />
          } @else {
            <button
              type="button"
              tabindex="-1"
              [attr.role]="entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'"
              [attr.aria-checked]="entry.checked ?? null"
              [class.danger]="entry.danger"
              [disabled]="entry.disabled"
              (click)="run(entry)"
            >
              @if (entry.icon) {
                <app-icon [name]="entry.icon" />
              }
              <span class="label">{{ entry.label }}</span>
              @if (entry.checked) {
                <app-icon class="tick" name="check" [stroke]="2.4" />
              }
              @if (entry.keys && layout.desktop()) {
                <kbd>{{ entry.keys }}</kbd>
              }
            </button>
          }
        }
      </div>
    }
  `,
})
export class ContextMenuHost {
  protected readonly menu = inject(ContextMenu);
  /** Keys are shown only where there is a keyboard at hand. */
  protected readonly layout = inject(Layout);
  private readonly box = viewChild<ElementRef<HTMLElement>>('box');

  constructor() {
    const listening = new AbortController();
    inject(DestroyRef).onDestroy(() => listening.abort());
    const signal = listening.signal;
    // Elsewhere: a press closes the menu and goes on to do what it does there. A press on the button that opened it
    // is the button's, which closes it.
    document.addEventListener(
      'pointerdown',
      (event) => {
        const shown = this.menu.shown();
        if (shown === null || this.inMenu(event.target)) return;
        if (shown.toggles && event.target instanceof Node && shown.owner?.contains(event.target)) return;
        this.menu.close();
      },
      { capture: true, signal },
    );
    document.addEventListener(
      'wheel',
      (event) => {
        if (this.menu.shown() !== null && !this.inMenu(event.target)) this.menu.close();
      },
      { capture: true, passive: true, signal },
    );
    window.addEventListener('resize', () => this.menu.close(), { signal });
    window.addEventListener('blur', () => this.menu.close(), { signal });
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationStart),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.menu.close());
    // Once drawn, the menu stands where it fits, and its first item has the focus, for the arrows.
    afterRenderEffect(() => {
      const shown = this.menu.shown();
      const box = this.box()?.nativeElement;
      if (shown === null || box === undefined) return;
      const { width, height } = box.getBoundingClientRect();
      const { left, top } = place(shown, width, height, window.innerWidth, window.innerHeight);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.visibility = 'visible';
      this.buttons()[0]?.focus({ preventScroll: true });
    });
  }

  private inMenu(target: EventTarget | null): boolean {
    return target instanceof Node && this.box()?.nativeElement.contains(target) === true;
  }

  private buttons(): HTMLButtonElement[] {
    return Array.from(this.box()?.nativeElement.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  }

  /** The menu's keys are its own: none of them reaches the page under it (Escape there stops Claude, `a` asks). */
  protected key(event: KeyboardEvent): void {
    event.stopPropagation();
    const buttons = this.buttons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => {
      event.preventDefault();
      buttons[(index + buttons.length) % buttons.length]?.focus();
    };
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1);
        break;
      case 'ArrowUp':
        move(at < 0 ? -1 : at - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(-1);
        break;
      case 'Escape':
      case 'Tab':
        event.preventDefault();
        this.menu.close(true);
        break;
    }
  }

  /** Closes the menu, gives the focus back, then runs the item: an item that takes the focus elsewhere keeps it. */
  protected run(item: MenuItem): void {
    this.menu.close(true);
    item.run();
  }
}

/**
 * Gives an element a menu: a right-click opens it at the pointer, the menu key or Shift+F10 under the element. A
 * Shift+right-click keeps the browser's own menu (to copy a link, or inspect). While its menu is open the element
 * carries `menu-open`.
 */
@Directive({
  selector: '[appMenu]',
  host: {
    '(contextmenu)': 'onContextMenu($event)',
    '(keydown)': 'onKey($event)',
    '[class.menu-open]': 'open()',
  },
})
export class MenuTrigger {
  readonly appMenu = input.required<readonly MenuEntry[]>();
  private readonly menu = inject(ContextMenu);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly open = computed(() => this.menu.shown()?.owner === this.host.nativeElement);

  protected onContextMenu(event: MouseEvent): void {
    if (event.shiftKey || this.appMenu().length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.menu.open(this.appMenu(), { x: event.clientX, y: event.clientY }, this.host.nativeElement);
  }

  protected onKey(event: KeyboardEvent): void {
    if (!isMenuKey(event) || this.appMenu().length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.menu.open(this.appMenu(), { below: this.host.nativeElement }, this.host.nativeElement);
  }
}
