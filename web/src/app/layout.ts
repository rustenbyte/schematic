import { Injectable, signal } from '@angular/core';

const FOLDED_KEY = 'ci.sidebar.folded';

/** Whether the screen is wide enough for the workspace (sidebar, chat and side panel) or gets stacked pages. */
@Injectable({ providedIn: 'root' })
export class Layout {
  private readonly query = matchMedia('(min-width: 1000px)');
  readonly wide = signal(this.query.matches);
  /** A pointer that can hover and a keyboard at hand: Enter sends, rather than adding a line. */
  readonly desktop = signal(matchMedia('(hover: hover) and (pointer: fine)').matches);
  /** The sidebar folded away (`[`), to give the page the whole width: remembered on this device. */
  readonly folded = signal(localStorage.getItem(FOLDED_KEY) === '1');
  /**
   * The page that has the whole window, without the sidebar and the bars: the App view's full screen, by the workflow or
   * project whose app it is. Null for none. The page itself remembers it, and gives the window back as it is left.
   */
  readonly full = signal<string | null>(null);
  /** A picture of the view is being taken: what lies over it is out of sight for that moment. */
  readonly bare = signal(false);

  constructor() {
    this.query.addEventListener('change', (event) => this.wide.set(event.matches));
  }

  /** Folds the sidebar away, or shows it again. */
  fold(folded = !this.folded()): void {
    this.folded.set(folded);
    localStorage.setItem(FOLDED_KEY, folded ? '1' : '0');
  }
}
