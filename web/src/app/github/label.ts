import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { GitHubLabel } from '../api';
import { labelColor } from './model';

/**
 * A GitHub label in the app's own look: its name on a quiet chip, and its colour as a dot. GitHub's colours are loud
 * as fills and clash with the app's (and turn glaring in the dark), so only the dot keeps them; the name says it.
 */
@Component({
  selector: 'app-gh-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--label]': 'color()', '[attr.title]': 'label().name' },
  template: `<span class="name">{{ label().name }}</span>`,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 5px; flex: 0 1 auto; min-width: 0; max-width: 160px; height: 20px; padding: 0 8px 0 6px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--muted); font-size: var(--fs-xs); font-weight: 520; line-height: 1; white-space: nowrap; }
    :host::before { content: ''; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--label); box-shadow: inset 0 0 0 1px light-dark(rgb(28 42 53 / 18%), rgb(255 255 255 / 22%)); }
    .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  `,
})
export class GitHubLabelChip {
  readonly label = input.required<GitHubLabel>();
  protected readonly color = computed(() => labelColor(this.label().color));
}
