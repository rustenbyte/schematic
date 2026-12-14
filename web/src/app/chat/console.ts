import { ChangeDetectionStrategy, Component, effect, ElementRef, inject, input, OnDestroy, signal } from '@angular/core';
import { Api } from '../api';
import { Icon } from '../icon';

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
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="keys" role="toolbar" aria-label="Keys to send to the terminal">
      @for (key of keys; track key.key) {
        <button class="key" (click)="press(key.key)" [attr.aria-label]="'Send ' + key.label">{{ key.label }}</button>
      }
    </div>
    @if (error()) {
      <p class="error small"><app-icon name="x-circle" [size]="14" /> {{ error() }}</p>
    }
    <div class="term">
      <div class="term-bar" aria-hidden="true">
        <span class="lights"><i></i><i></i><i></i></span>
        <span class="term-title">tmux · ci-{{ chatId() }}</span>
        <span class="live" [class.on]="running()">{{ running() ? 'live' : 'stopped' }}</span>
      </div>
      <pre class="screen" [style.font-size.px]="fontSize()">{{ screen() || (running() ? '…' : 'The chat is stopped: nothing to show.') }}</pre>
    </div>
    <p class="note">The live terminal of this chat, as <code>tmux attach</code> shows it. Use it for what the chat view can't answer: the folder trust question, menus and panels.</p>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: var(--s3); padding: var(--s3); min-height: 0; }
    .keys { display: flex; flex-wrap: wrap; gap: 6px; }
    .key { min-width: 34px; height: 30px; padding: 0 10px; border: 1px solid var(--border-strong); border-bottom-width: 2px; border-radius: var(--r-sm); background: var(--surface); color: var(--text); font: 500 var(--fs-sm) var(--mono); transition: background-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease); }
    .key:hover { background: var(--surface-2); }
    .key:active { transform: translateY(1px); border-bottom-width: 1px; margin-bottom: 1px; }
    @media (pointer: coarse) { .key { min-width: 44px; height: 40px; } }
    .term { border-radius: var(--r-lg); overflow: hidden; background: var(--screen-bg); border: 1px solid var(--border-strong); box-shadow: var(--shadow-md); }
    .term-bar { display: flex; align-items: center; gap: 10px; height: 30px; padding: 0 var(--s3); border-bottom: 1px solid rgb(255 255 255 / 7%); color: rgb(255 255 255 / 45%); font: var(--fs-xs) var(--mono); }
    .lights { display: inline-flex; gap: 5px; }
    .lights i { width: 9px; height: 9px; border-radius: 50%; background: rgb(255 255 255 / 14%); }
    .term-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .live { text-transform: uppercase; letter-spacing: 0.06em; font-size: 10px; }
    .live.on { color: #34d399; }
    .screen { margin: 0; padding: var(--s3); color: var(--screen-text); font-family: var(--mono); line-height: 1.35; overflow: auto; white-space: pre; min-height: 220px; }
    .note { margin: 0; font-size: var(--fs-sm); color: var(--faint); line-height: 1.5; }
    .note code { color: var(--muted); }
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
    // 120 columns, a monospace glyph about 0.6 of its size wide, inside the panel's and the screen's padding
    const width = (entry?.contentRect.width ?? 600) - 26;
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
