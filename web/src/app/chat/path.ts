import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { shortPath } from '../chat-model';

/**
 * A file's path on one line: its folder faint and cut from the front when there is no room, its name whole. The name
 * is what tells files apart, so it is the part that stays.
 */
@Component({
  selector: 'app-path',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.title]': 'path()' },
  template: `
    @if (dir()) {
      <span class="dir"><bdi>{{ dir() }}/</bdi></span>
    }
    <span class="base">{{ base() }}</span>
  `,
  styles: `
    :host { display: flex; min-width: 0; overflow: hidden; white-space: nowrap; }
    /* Right to left, the ellipsis falls at the front; the bdi keeps the path's own order, slashes included. */
    .dir { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; direction: rtl; color: var(--faint); font-weight: 400; }
    .base { flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  `,
})
export class PathLabel {
  readonly path = input.required<string>();
  /** The project's folder: a path inside it is shown from there. */
  readonly root = input('');

  private readonly short = computed(() => shortPath(this.path(), this.root()));
  protected readonly dir = computed(() => {
    const short = this.short();
    return short.includes('/') ? short.slice(0, short.lastIndexOf('/')) : '';
  });
  protected readonly base = computed(() => this.short().slice(this.short().lastIndexOf('/') + 1));
}
