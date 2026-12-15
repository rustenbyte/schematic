import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { needsYou } from './format';
import { Icon, type IconName } from './icon';
import { Workspace } from './workspace';

export type PhoneTab = { readonly link: string; readonly label: string; readonly icon: IconName };

/** The phone's sections: what the desktop's sidebar holds, each a page of its own. */
export const PHONE_TABS: readonly PhoneTab[] = [
  { link: '/', label: 'Workflows', icon: 'chat' },
  { link: '/projects', label: 'Projects', icon: 'folder' },
  { link: '/usage', label: 'Usage', icon: 'gauge' },
  { link: '/settings', label: 'Settings', icon: 'settings' },
];

/** Whether an address is one of the phone's sections, which have the tab bar. A project, a workflow and the help stack on them, with a Back. */
export function isSection(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0] || '/';
  return PHONE_TABS.some((tab) => tab.link === path);
}

/** The phone's tab bar, at the foot of its sections: the way between them, and how many workflows wait for you (an answer, work to accept). */
@Component({
  selector: 'app-phone-tabs',
  imports: [RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="bar" aria-label="Sections">
      @for (tab of tabs; track tab.link) {
        <a
          [routerLink]="tab.link"
          routerLinkActive="on"
          [routerLinkActiveOptions]="{ exact: true }"
          ariaCurrentWhenActive="page"
          [attr.aria-label]="tab.link === '/' && waiting() ? tab.label + ', ' + waiting() + ' waiting for you' : null"
        >
          <span class="mark">
            <app-icon [name]="tab.icon" [size]="20" />
            @if (tab.link === '/' && waiting()) {
              <span class="badge waiting">{{ waiting() }}</span>
            }
          </span>
          <span class="label">{{ tab.label }}</span>
        </a>
      }
    </nav>
  `,
  styles: `
    :host { display: block; flex: none; }
    .bar { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 6px var(--s2) calc(6px + var(--bottom)); border-top: 1px solid var(--border); background: var(--bg); }
    a { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 2px 0; border-radius: var(--r); color: var(--muted); text-decoration: none; font-size: var(--fs-xs); font-weight: 500; -webkit-tap-highlight-color: transparent; }
    a:focus-visible { outline: none; }
    a:focus-visible .mark { box-shadow: 0 0 0 1px var(--accent); }
    /* The section open: a quiet fill behind its icon. */
    .mark { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 56px; height: 30px; border-radius: 999px; transition: background-color var(--t-fast) var(--ease); }
    a.on { color: var(--text-strong); }
    a.on .mark { background: var(--surface-3); }
    .badge { position: absolute; top: -2px; left: 34px; height: 16px; min-width: 16px; padding: 0 4px; justify-content: center; font-size: 10px; font-weight: 650; }
  `,
})
export class PhoneTabs {
  private readonly workspace = inject(Workspace);
  protected readonly tabs = PHONE_TABS;
  protected readonly waiting = computed(() => this.workspace.chats().filter(needsYou).length);
}
