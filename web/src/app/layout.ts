import { Injectable, signal } from '@angular/core';

/** Whether the screen is wide enough for the workspace (sidebar, chat and side panel) or gets stacked pages. */
@Injectable({ providedIn: 'root' })
export class Layout {
  private readonly query = matchMedia('(min-width: 1000px)');
  readonly wide = signal(this.query.matches);
  /** A pointer that can hover and a keyboard at hand: Enter sends, rather than adding a line. */
  readonly desktop = signal(matchMedia('(hover: hover) and (pointer: fine)').matches);

  constructor() {
    this.query.addEventListener('change', (event) => this.wide.set(event.matches));
  }
}
