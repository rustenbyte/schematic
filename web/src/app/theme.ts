import { ChangeDetectionStrategy, Component, inject, Injectable, input, signal } from '@angular/core';
import { Icon, IconName } from './icon';

export type ThemeMode = 'system' | 'light' | 'dark';

/** Also read by `public/theme-init.js`, which index.html loads to pin the theme before the first paint. */
const KEY = 'ci.theme';

function parse(value: string | null): ThemeMode {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/**
 * Light, dark, or whatever the system uses (the default). Kept per device, so the phone and the Mac can differ.
 * A pinned theme is data-theme on <html>, which sets the root's color-scheme; styles.css does the rest.
 */
@Injectable({ providedIn: 'root' })
export class Theme {
  readonly mode = signal<ThemeMode>(parse(localStorage.getItem(KEY)));

  constructor() {
    this.apply();
    // Another tab changed it.
    window.addEventListener('storage', (event) => {
      if (event.key !== KEY) return;
      this.mode.set(parse(event.newValue));
      this.apply();
    });
  }

  set(mode: ThemeMode): void {
    this.mode.set(mode);
    if (mode === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
    this.apply();
  }

  private apply(): void {
    const mode = this.mode();
    const root = document.documentElement;
    if (mode === 'system') delete root.dataset['theme'];
    else root.dataset['theme'] = mode;

    // The browser's bar: index.html has a theme-color per scheme. Pinned, both take the pinned scheme's colour.
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    for (const meta of metas) meta.dataset['own'] ??= meta.content;
    const pinned = metas.find((meta) => meta.getAttribute('media')?.includes(mode))?.dataset['own'];
    for (const meta of metas) meta.content = pinned ?? meta.dataset['own'] ?? meta.content;
  }
}

const OPTIONS: readonly { mode: ThemeMode; icon: IconName; label: string; title: string }[] = [
  { mode: 'system', icon: 'monitor', label: 'System', title: 'Match the system' },
  { mode: 'light', icon: 'sun', label: 'Paper', title: 'Paper: dark lines on light film' },
  { mode: 'dark', icon: 'moon', label: 'Blueprint', title: 'Blueprint: light lines on deep blue' },
];

/** System, light or dark, as a row of three. */
@Component({
  selector: 'app-theme-switch',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="seg" role="group" aria-label="Theme">
      @for (option of options; track option.mode) {
        <button type="button" [class.on]="theme.mode() === option.mode" [attr.aria-pressed]="theme.mode() === option.mode" [title]="option.title" [attr.aria-label]="labelled() ? null : option.title" (click)="theme.set(option.mode)">
          <app-icon [name]="option.icon" [size]="14" />
          @if (labelled()) {
            {{ option.label }}
          }
        </button>
      }
    </div>
  `,
  styles: `
    :host { display: inline-flex; }
    .seg button { height: 24px; padding: 0 7px; }
    :host(.labelled) .seg button { padding: 0 10px 0 8px; }
    @media (pointer: coarse) { .seg button { height: 32px; padding: 0 10px; } }
  `,
  host: { '[class.labelled]': 'labelled()' },
})
export class ThemeSwitch {
  protected readonly theme = inject(Theme);
  /** Words beside the icons, where there is room. */
  readonly labelled = input(false);
  protected readonly options = OPTIONS;
}
