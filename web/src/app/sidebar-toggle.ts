import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Icon } from './icon';
import { Layout } from './layout';

/** The way back to a folded sidebar, first in a page's top bar on a wide screen; `[` does the same. */
@Component({
  selector: 'app-sidebar-toggle',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (layout.wide() && layout.folded()) {
      <button type="button" class="icon-btn" (click)="layout.fold(false)" title="Show the sidebar ([)" aria-label="Show the sidebar">
        <app-icon name="sidebar" [size]="16" />
      </button>
    }
  `,
  styles: `
    :host { display: contents; }
  `,
})
export class SidebarToggle {
  protected readonly layout = inject(Layout);
}
