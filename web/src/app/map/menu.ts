/** One action of a menu. */
export interface MenuItem {
  readonly label: string;
  readonly run: () => void;
}

/** The menu a right-click opens at the pointer; it closes when an item runs, on Escape, or on a click elsewhere. */
export class Menu {
  private readonly box = document.createElement('div');
  private readonly listening = new AbortController();

  constructor(parent: HTMLElement) {
    const signal = this.listening.signal;
    this.box.className = 'toolbar map-menu';
    this.box.setAttribute('role', 'menu');
    this.box.hidden = true;
    parent.append(this.box);
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (
          !this.box.hidden &&
          !(event.target instanceof Node && this.box.contains(event.target))
        ) {
          this.close();
        }
      },
      { capture: true, signal },
    );
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape' && !this.box.hidden) {
          // Escape closes the menu only; the selection it was opened on stays.
          event.stopImmediatePropagation();
          this.close();
        }
      },
      { signal },
    );
    window.addEventListener('blur', () => this.close(), { signal });
    window.addEventListener('resize', () => this.close(), { signal });
    document.addEventListener('wheel', () => this.close(), {
      passive: true,
      capture: true,
      signal,
    });
  }

  /** Takes the menu away with what it listens to, as its page goes. */
  dispose(): void {
    this.listening.abort();
    this.box.remove();
  }

  get open(): boolean {
    return !this.box.hidden;
  }

  /** Show the items at a point of the window; nothing shows when there are none. */
  show(items: readonly MenuItem[], x: number, y: number): void {
    if (items.length === 0) {
      this.close();
      return;
    }
    const buttons = items.map((item) => {
      const button = document.createElement('button');
      button.className = 'tool';
      button.setAttribute('role', 'menuitem');
      button.textContent = item.label;
      button.addEventListener('click', () => {
        this.close();
        item.run();
      });
      return button;
    });
    this.box.replaceChildren(...buttons);
    this.box.hidden = false;
    const { width, height } = this.box.getBoundingClientRect();
    this.box.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
    this.box.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
    buttons[0]?.focus();
  }

  close(): void {
    this.box.hidden = true;
  }
}
