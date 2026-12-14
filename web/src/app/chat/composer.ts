import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Api, type Command } from '../api';
import { Layout } from '../layout';

/** Commands the hub refuses: /model would change the default of every new session. */
const HIDDEN = new Set(['model', 'login', 'logout']);

const DRAFT = (chatId: string) => `ci.draft.${chatId}`;

/** The message box: Enter sends on a keyboard, `/` lists the chat's commands, Esc stops Claude. */
@Component({
  selector: 'app-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="composer">
      @if (queue().length) {
        <div class="queue">
          @for (queued of queue(); track $index) {
            <div class="queued">
              <span class="small muted">Queued</span>
              <span class="ellipsis grow">{{ queued }}</span>
              <button class="icon-btn small-x" (click)="unqueue.emit($index)" aria-label="Remove from the queue">×</button>
            </div>
          }
        </div>
      }
      @if (suggestions().length) {
        <ul class="suggest" role="listbox">
          @for (command of suggestions(); track command.name) {
            <li role="option" [class.active]="$index === picked()" [attr.aria-selected]="$index === picked()" (mousedown)="$event.preventDefault(); pick(command)">
              <span class="cmd">/{{ command.name }}</span>
              <span class="desc ellipsis">{{ command.description }}</span>
            </li>
          }
        </ul>
      }
      <div class="box">
        <textarea
          #area
          rows="1"
          [value]="text()"
          [placeholder]="placeholder()"
          (input)="onInput()"
          (keydown)="onKey($event)"
          enterkeyhint="send"
          aria-label="Message"
        ></textarea>
        @if (busy()) {
          <button class="btn small stop" (click)="interrupt.emit()" title="Stop (Esc)">Stop</button>
        }
        <button class="send" [disabled]="!text().trim()" (click)="submit()" aria-label="Send">↑</button>
      </div>
      @if (layout.desktop()) {
        <div class="tips small muted">Enter sends · Shift+Enter new line · / commands · Esc stops</div>
      }
    </div>
  `,
  styles: `
    .composer { position: relative; padding: 8px 12px calc(10px + var(--bottom)); max-width: 820px; margin: 0 auto; width: 100%; }
    .box { display: flex; align-items: flex-end; gap: 6px; padding: 6px 6px 6px 12px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
    .box:focus-within { border-color: color-mix(in srgb, var(--accent) 60%, var(--border)); }
    textarea { flex: 1; resize: none; border: 0; outline: 0; background: transparent; padding: 6px 0; max-height: 40vh; line-height: 1.45; }
    .send { flex: none; width: 34px; height: 34px; border-radius: 10px; border: 0; background: var(--accent); color: var(--accent-text); font-size: 18px; font-weight: 700; }
    .send:disabled { opacity: 0.35; cursor: default; }
    .stop { flex: none; }
    .tips { padding: 4px 4px 0; font-size: 11.5px; }
    .queue { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
    .queued { display: flex; align-items: center; gap: 8px; padding: 2px 4px 2px 10px; border-radius: 8px; background: var(--surface-2); font-size: 13px; }
    .grow { flex: 1; min-width: 0; }
    .small-x { width: 28px; height: 28px; font-size: 16px; }
    .suggest { position: absolute; left: 12px; right: 12px; bottom: 100%; margin: 0 0 -4px; padding: 4px; list-style: none; max-height: 300px; overflow-y: auto; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 8px 28px rgb(0 0 0 / 16%); z-index: 5; }
    .suggest li { display: flex; gap: 10px; align-items: baseline; padding: 6px 10px; border-radius: 8px; cursor: pointer; }
    .suggest li.active { background: var(--accent-soft); }
    .cmd { font-family: var(--mono); font-size: 13px; flex: none; }
    .desc { color: var(--muted); font-size: 12.5px; min-width: 0; }
  `,
})
export class Composer {
  readonly chatId = input.required<string>();
  readonly busy = input(false);
  readonly queue = input<readonly string[]>([]);
  readonly placeholder = input('Message Claude');
  readonly send = output<string>();
  readonly interrupt = output<void>();
  readonly unqueue = output<number>();

  private readonly api = inject(Api);
  protected readonly layout = inject(Layout);
  private readonly area = viewChild.required<ElementRef<HTMLTextAreaElement>>('area');
  protected readonly text = signal('');
  private readonly commands = signal<Command[]>([]);
  private commandsFor = '';
  protected readonly picked = signal(0);
  private readonly dismissed = signal(false);

  /** While the box holds only `/word`, the commands that start with it, or else hold it. */
  protected readonly suggestions = computed(() => {
    const match = /^\/(\S*)$/.exec(this.text());
    if (match === null || this.dismissed()) return [];
    const query = (match[1] ?? '').toLowerCase();
    const shown = this.commands().filter((command) => !HIDDEN.has(command.name));
    const starts = shown.filter((command) => command.name.toLowerCase().startsWith(query));
    const contains = shown.filter((command) => !command.name.toLowerCase().startsWith(query) && command.name.toLowerCase().includes(query));
    return [...starts, ...contains].slice(0, 40);
  });

  constructor() {
    // Another chat: its own draft, and its own commands.
    effect(() => {
      const id = this.chatId();
      this.text.set(localStorage.getItem(DRAFT(id)) ?? '');
      this.commands.set([]);
      this.commandsFor = '';
      queueMicrotask(() => {
        this.resize();
        if (this.layout.desktop()) this.area().nativeElement.focus();
      });
    });
  }

  focus(): void {
    this.area().nativeElement.focus();
  }

  protected onInput(): void {
    this.setText(this.area().nativeElement.value);
  }

  private setText(value: string): void {
    this.text.set(value);
    this.picked.set(0);
    this.dismissed.set(false);
    if (value === '') localStorage.removeItem(DRAFT(this.chatId()));
    else localStorage.setItem(DRAFT(this.chatId()), value);
    if (value.startsWith('/')) void this.loadCommands();
    this.resize();
  }

  private async loadCommands(): Promise<void> {
    const id = this.chatId();
    if (this.commandsFor === id && this.commands().length > 0) return;
    this.commandsFor = id;
    try {
      const commands = await this.api.commands(id);
      if (this.chatId() === id) this.commands.set(commands.map((command) => ({ ...command, name: command.name.replace(/^\//, '') })));
    } catch {
      this.commandsFor = '';
    }
  }

  private resize(): void {
    const area = this.area().nativeElement;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
  }

  protected pick(command: Command): void {
    this.setText(`/${command.name} `);
    this.dismissed.set(true);
    this.area().nativeElement.focus();
  }

  protected onKey(event: KeyboardEvent): void {
    const suggestions = this.suggestions();
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.picked.set((this.picked() + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        const command = suggestions[this.picked()];
        // Enter on a command typed out in full sends it; otherwise it completes the name first.
        if (command !== undefined && (event.key === 'Tab' || this.text() !== `/${command.name}`)) {
          event.preventDefault();
          this.pick(command);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.dismissed.set(true);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && (this.layout.desktop() || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.submit();
    }
  }

  protected submit(): void {
    const text = this.text().trim();
    if (!text) return;
    this.send.emit(text);
    this.setText('');
  }
}
