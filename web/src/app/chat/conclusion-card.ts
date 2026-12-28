import { afterNextRender, ChangeDetectionStrategy, Component, computed, type ElementRef, inject, input, OnInit, output, signal, viewChild } from '@angular/core';
import { Api, type Side } from '../api';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { SideChats } from '../side-chats';

/**
 * Closing a side chat: Claude drafts what it came to, the person changes it, and it goes back to the main chat as their
 * message. Or the side chat closes without one, or goes on. ⌘Enter brings it back, Escape goes on.
 */
@Component({
  selector: 'app-conclusion',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKey($event)' },
  template: `
    <div class="closing" role="group" aria-labelledby="conclusion-title">
      <h3 id="conclusion-title">Conclusion for the main chat</h3>
      <textarea
        #area
        rows="5"
        [value]="text()"
        (input)="typed(area.value)"
        [disabled]="closing()"
        [placeholder]="drafting() ? 'Claude is writing it. You can also write it yourself.' : 'What was decided, why, and what is still open'"
        aria-labelledby="conclusion-title"
      ></textarea>
      @if (drafting()) {
        <p class="line" role="status"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> Claude is writing the conclusion</p>
      } @else if (waiting()) {
        <p class="line">
          <span class="grow">Claude's own is ready too.</span>
          <button type="button" class="btn small" (click)="take()">Use Claude's</button>
        </p>
      } @else if (failed()) {
        <p class="line">
          <app-icon name="info" [size]="13" /> <span class="grow">{{ failed() }}</span>
          <button type="button" class="btn small" (click)="ask()">Try again</button>
        </p>
      } @else if (files().length) {
        <p class="line" [title]="files().join('\\n')"><app-icon name="diff" [size]="13" /> <span class="grow ellipsis">Named under it: {{ files().join(', ') }}</span></p>
      }
      @if (error()) {
        <p class="line error" role="alert"><app-icon name="alert" [size]="13" /> <span class="grow">{{ error() }}</span></p>
      }
      <div class="buttons">
        <button type="button" class="btn primary" (click)="bring()" [disabled]="closing() || text().trim() === ''">
          Bring back to main
          @if (layout.desktop()) {
            <kbd>⌘Enter</kbd>
          }
        </button>
        <button type="button" class="btn" (click)="close('')" [disabled]="closing()">Close without</button>
        <button type="button" class="btn ghost" (click)="goOn()" [disabled]="closing()">
          Keep going
          @if (layout.desktop()) {
            <kbd>Esc</kbd>
          }
        </button>
      </div>
    </div>
  `,
  styles: `
    :host { display: block; flex: none; padding: var(--s3); border-top: 1px solid var(--border); background: var(--bg); }
    .closing { max-width: var(--measure); margin: 0 auto; animation: rise var(--t) var(--ease-out); }
    h3 { margin: 0 0 var(--s2); font-size: var(--fs-ui); font-weight: 600; color: var(--text-strong); }
    textarea { display: block; width: 100%; min-height: 7em; max-height: 32vh; padding: 10px var(--s3); border: 1px solid var(--border-strong); border-radius: var(--r); background: var(--surface); color: var(--text); font: inherit; font-size: var(--fs-md); line-height: 1.5; resize: vertical; field-sizing: content; }
    textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    @media (max-width: 640px) { textarea { font-size: 16px; } }
    .line { display: flex; align-items: center; gap: var(--s2); min-height: 28px; margin: var(--s2) 0 0; color: var(--muted); font-size: var(--fs-sm); }
    .line app-icon { flex: none; }
    .line.error { color: var(--danger); }
    .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); margin-top: var(--s3); }
    .dots { display: inline-flex; gap: 3px; }
    .dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--accent); animation: blink 1.2s infinite ease-in-out both; }
    .dots i:nth-child(2) { animation-delay: 0.15s; }
    .dots i:nth-child(3) { animation-delay: 0.3s; }
    @keyframes blink { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
  `,
})
export class ConclusionCard implements OnInit {
  readonly side = input.required<Side>();
  /** The side chat goes on: nothing was closed. */
  readonly kept = output<void>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly sides = inject(SideChats);
  protected readonly layout = inject(Layout);
  private readonly area = viewChild.required<ElementRef<HTMLTextAreaElement>>('area');

  protected readonly text = signal('');
  protected readonly files = signal<readonly string[]>([]);
  protected readonly drafting = signal(false);
  protected readonly closing = signal(false);
  /** Why Claude did not draft it, or why it did not close. */
  protected readonly failed = signal('');
  protected readonly error = signal('');
  /** Claude's draft, where the person had written their own by the time it came. */
  private readonly drafted = signal('');
  protected readonly waiting = computed(() => this.drafted() !== '' && this.drafted() !== this.text());

  constructor() {
    afterNextRender(() => {
      if (this.layout.desktop()) this.area().nativeElement.focus();
    });
  }

  ngOnInit(): void {
    const kept = this.sides.draft(this.side());
    if (kept === null) return void this.ask();
    this.text.set(kept.text);
    this.files.set(kept.files);
  }

  protected async ask(): Promise<void> {
    const side = this.side().id;
    this.failed.set('');
    this.drafting.set(true);
    try {
      const { text, files } = await this.api.conclusion(side);
      this.files.set(files);
      this.drafted.set(text);
      if (this.text().trim() === '') this.take();
    } catch (error) {
      this.failed.set((error as Error).message);
    } finally {
      this.drafting.set(false);
    }
  }

  protected take(): void {
    this.text.set(this.drafted());
    this.sides.keep(this.side(), this.text(), this.files());
  }

  protected typed(text: string): void {
    this.text.set(text);
    this.sides.keep(this.side(), text, this.files());
  }

  protected bring(): void {
    if (this.text().trim() !== '') void this.close(this.text().trim());
  }

  protected goOn(): void {
    this.kept.emit();
  }

  protected async close(conclusion: string): Promise<void> {
    if (this.closing()) return;
    this.closing.set(true);
    this.error.set('');
    try {
      await this.sides.close(this.side().id, conclusion);
      this.closed.emit();
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.closing.set(false);
    }
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      this.bring();
    } else if (event.key === 'Escape' && !this.closing()) {
      event.preventDefault();
      event.stopPropagation();
      this.goOn();
    }
  }
}
