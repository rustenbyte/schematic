import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, type ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Api } from '../api';
import type { ImageRef } from '../chat-model';
import { Icon } from '../icon';

/** How tall a picture is shown in the chat at most: one larger, several side by side smaller (as in the styles). */
const ONE = 360;
const SEVERAL = 180;

/**
 * The images a tool result held (screenshots, image files Claude read), as pictures in the chat. Each opens full size
 * in a dialog: arrow keys step through them, Escape or a click closes it.
 */
@Component({
  selector: 'app-images',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="strip" [class.several]="images().length > 1" [class.end]="end()">
      @for (image of images(); track image.id; let at = $index) {
        <button type="button" class="thumb" (click)="zoom.set(at)" [title]="'View ' + name(at)">
          <img
            [src]="url(image)"
            [alt]="name(at)"
            [attr.width]="image.width || null"
            [attr.height]="image.height || null"
            [style.width.px]="width(image)"
            decoding="async"
          />
        </button>
      }
    </div>
    @if (zoomed(); as z) {
      <dialog #dialog class="zoom" [attr.aria-label]="z.name" (close)="zoom.set(null)" (click)="close()" (keydown)="step($event)">
        <img [src]="z.url" [alt]="z.name" />
        <div class="bar">
          @if (images().length > 1) {
            <span class="count">{{ z.at + 1 }} / {{ images().length }}</span>
          }
          <button type="button" class="close" aria-label="Close" title="Close (Esc)" (click)="close()"><app-icon name="x" [size]="16" [stroke]="2.2" /></button>
        </div>
      </dialog>
    }
  `,
  styles: `
    :host { display: block; }
    .strip { display: flex; flex-wrap: wrap; gap: var(--s2); }
    .strip.end { justify-content: flex-end; }
    .thumb { display: block; flex: 0 1 auto; max-width: 100%; padding: 0; border: 1px solid var(--border); border-radius: var(--r-sm); background: repeating-conic-gradient(var(--surface-2) 0 25%, var(--surface) 0 50%) 0 0 / 16px 16px; overflow: hidden; cursor: zoom-in; transition: border-color var(--t-fast) var(--ease); }
    .thumb:hover { border-color: var(--border-strong); }
    .thumb img { display: block; max-width: 100%; height: auto; max-height: 360px; }
    .several .thumb img { max-height: 180px; }
    .zoom { box-sizing: border-box; width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: calc(var(--top) + 48px) var(--s3) calc(var(--bottom) + var(--s3)); border: 0; background: none; cursor: zoom-out; }
    .zoom[open] { display: flex; align-items: center; justify-content: center; }
    .zoom::backdrop { background: rgb(5 6 9 / 88%); }
    .zoom img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: var(--r-sm); box-shadow: var(--shadow-lg); }
    .bar { position: fixed; top: calc(var(--top) + var(--s2)); right: var(--s3); display: flex; align-items: center; gap: var(--s3); color: #e7e9ee; font-size: var(--fs-ui); font-variant-numeric: tabular-nums; }
    .close { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 0; border-radius: 50%; background: rgb(255 255 255 / 12%); color: inherit; }
    .close:hover { background: rgb(255 255 255 / 22%); }
  `,
})
export class Images {
  readonly images = input.required<readonly ImageRef[]>();
  /** What they are, for their alt text: the file read, or "Image". */
  readonly label = input('Image');
  /** Lined up at the end, under a message of the person's. */
  readonly end = input(false);
  private readonly api = inject(Api);
  protected readonly zoom = signal<number | null>(null);
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly zoomed = computed(() => {
    const at = this.zoom();
    const image = at === null ? undefined : this.images()[at];
    return at === null || image === undefined ? null : { at, url: this.url(image), name: this.name(at) };
  });

  constructor() {
    afterRenderEffect(() => {
      const dialog = this.dialog()?.nativeElement;
      if (dialog !== undefined && !dialog.open) dialog.showModal();
    });
  }

  protected url(image: ImageRef): string {
    return image.src ?? this.api.imageUrl(image.id);
  }

  protected name(at: number): string {
    const count = this.images().length;
    return count > 1 ? `${this.label()} ${at + 1} of ${count}` : this.label();
  }

  /** The width that shows it whole at its height in the chat, never larger than it is; the strip narrows it further. */
  protected width(image: ImageRef): number | null {
    const { width, height } = image;
    if (!width || !height) return null;
    const tall = this.images().length > 1 ? SEVERAL : ONE;
    return Math.round(Math.min(width, (tall * width) / height));
  }

  protected close(): void {
    this.dialog()?.nativeElement.close();
  }

  protected step(event: KeyboardEvent): void {
    const count = this.images().length;
    const at = this.zoom();
    if (at === null || count < 2) return;
    if (event.key === 'ArrowRight') this.zoom.set((at + 1) % count);
    else if (event.key === 'ArrowLeft') this.zoom.set((at - 1 + count) % count);
    else return;
    event.preventDefault();
  }
}
