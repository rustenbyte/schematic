import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Api } from '../api';
import type { ImageRef } from '../chat-model';
import { Icon } from '../icon';
import type { AttachedFile } from './attached';
import { Images } from './images';

/**
 * The files the person attached to a message, under it in the chat: the pictures as pictures (each opens full size, as
 * a screenshot does), any other file by its name, to download.
 */
@Component({
  selector: 'app-attached-files',
  imports: [Icon, Images],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (pictures().length) {
      <app-images [images]="pictures()" label="Attached picture" [end]="true" />
    }
    @if (others().length) {
      <ul class="others">
        @for (file of others(); track file.name) {
          <li>
            <a [href]="url(file.name)" [attr.download]="file.label" [title]="'Download ' + file.label"><app-icon name="file" [size]="13" /><span class="ellipsis">{{ file.label }}</span></a>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; align-items: flex-end; gap: var(--s2); max-width: min(85%, 620px); margin-top: var(--s2); }
    .others { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--s2); margin: 0; padding: 0; list-style: none; }
    a { display: inline-flex; align-items: center; gap: 6px; max-width: 260px; padding: 4px 10px; border: 1px solid var(--border); border-radius: var(--r); background: var(--surface); color: var(--text-strong); font-size: var(--fs-sm); text-decoration: none; transition: border-color var(--t-fast) var(--ease); }
    a:hover { border-color: var(--border-strong); }
    a app-icon { flex: none; color: var(--muted); }
  `,
})
export class AttachedFiles {
  readonly chatId = input.required<string>();
  readonly files = input.required<readonly AttachedFile[]>();
  private readonly api = inject(Api);

  protected readonly pictures = computed<ImageRef[]>(() =>
    this.files()
      .filter((file) => file.image)
      .map((file) => ({ id: file.name, type: '', src: this.url(file.name) })),
  );
  protected readonly others = computed(() => this.files().filter((file) => !file.image));

  protected url(name: string): string {
    return this.api.attachedUrl(this.chatId(), name);
  }
}
