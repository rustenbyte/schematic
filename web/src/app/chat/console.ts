import { ChangeDetectionStrategy, Component, effect, ElementRef, inject, input, OnDestroy, signal } from '@angular/core';
import { Api } from '../api';

const KEYS: { key: string; label: string }[] = [
  { key: 'Enter', label: 'Enter' },
  { key: 'Escape', label: 'Esc' },
  { key: 'Up', label: '↑' },
  { key: 'Down', label: '↓' },
  { key: 'Left', label: '←' },
  { key: 'Right', label: '→' },
  { key: 'Tab', label: 'Tab' },
  { key: 'BTab', label: '⇧Tab' },
  { key: 'Space', label: 'Space' },
  { key: '1', label: '1' },
  { key: '2', label: '2' },
  { key: '3', label: '3' },
  { key: 'y', label: 'y' },
  { key: 'n', label: 'n' },
  { key: 'C-c', label: 'Ctrl-C' },
];

/** The chat's terminal as it looks now, with the keys a dialog or panel needs. */
@Component({
  selector: 'app-console',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="keys">
      @for (key of keys; track key.key) {
        <button class="btn small" (click)="press(key.key)">{{ key.label }}</button>
      }
    </div>
    @if (error()) {
      <p class="error small">{{ error() }}</p>
    }
    <pre class="screen" [style.font-size.px]="fontSize()">{{ screen() || (running() ? '…' : 'The chat is stopped: nothing to show.') }}</pre>
    <p class="small muted note">The live terminal of this chat, as <code>tmux attach</code> shows it. Use it for what the chat view can't answer: the folder trust question, menus and panels.</p>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 8px; padding: 10px; min-height: 0; }
    .keys { display: flex; flex-wrap: wrap; gap: 6px; }
    .screen { margin: 0; padding: 10px; border-radius: 10px; background: #0f0f0e; color: #e6e6e1; font-family: var(--mono); line-height: 1.35; overflow: auto; white-space: pre; min-height: 200px; }
    .note { margin: 0; }
  `,
})
export class Console implements OnDestroy {
  readonly chatId = input.required<string>();
  readonly running = input(true);
  private readonly api = inject(Api);
  protected readonly keys = KEYS;
  protected readonly screen = signal('');
  protected readonly error = signal('');
  protected readonly fontSize = signal(11.5);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private alive = true;
  private readonly resize = new ResizeObserver(([entry]) => {
    // 120 columns, a monospace glyph about 0.6 of its size wide, inside 20px of padding
    const width = (entry?.contentRect.width ?? 600) - 22;
    this.fontSize.set(Math.max(8.5, Math.min(12.5, Math.floor((width / (120 * 0.602)) * 10) / 10)));
  });

  constructor() {
    this.resize.observe(inject(ElementRef).nativeElement as HTMLElement);
    effect(() => {
      this.chatId();
      this.running();
      this.screen.set('');
      clearTimeout(this.timer);
      void this.refresh();
    });
  }

  ngOnDestroy(): void {
    this.resize.disconnect();
    this.alive = false;
    clearTimeout(this.timer);
  }

  private async refresh(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.alive) return;
    const id = this.chatId();
    if (this.running()) {
      try {
        const { text } = await this.api.screen(id);
        if (id === this.chatId()) this.screen.set(text.replace(/\s+$/, ''));
        this.error.set('');
      } catch (error) {
        this.error.set((error as Error).message);
      }
    }
    if (this.alive) this.timer = setTimeout(() => void this.refresh(), document.hidden ? 5000 : 1000);
  }

  protected async press(key: string): Promise<void> {
    try {
      await this.api.keys(this.chatId(), [key]);
      setTimeout(() => void this.refresh(), 150);
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }
}
