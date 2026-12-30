import { APP_BASE_HREF, PathLocationStrategy, PlatformLocation } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Layout } from './layout';

/** In a history entry's state: the entry right under this one is home. */
const OVER_HOME = 'overHome';

const isHome = (url: string): boolean => (url.split(/[?#]/, 1)[0] || '/') === '/';

/**
 * On a phone, the swipe from the left edge (the browser's Back) goes home, to Workflows, wherever you are. The gesture
 * is the system's and walks the browser's history, so the history is kept two deep: home, and the page over it. A page
 * opened from another takes its place, and one the app starts on (a notification's workflow) gets home put under it.
 * On a wide screen the history is the browser's own, page by page.
 */
@Injectable()
export class HomeBeneath extends PathLocationStrategy {
  private readonly layout = inject(Layout);

  constructor() {
    super(inject(PlatformLocation), inject(APP_BASE_HREF, { optional: true }) ?? undefined);
    const url = this.path(true);
    if (this.layout.wide() || isHome(url) || this.overHome()) return;
    const state = this.getState();
    super.replaceState(null, '', '/', '');
    super.pushState({ ...(state as object | null), [OVER_HOME]: true }, '', url, '');
  }

  override pushState(state: unknown, title: string, url: string, query: string): void {
    if (this.layout.wide()) return super.pushState(state, title, url, query);
    if (isHome(this.path())) {
      if (isHome(url)) super.replaceState(state, title, url, query);
      else super.pushState({ ...(state as object | null), [OVER_HOME]: true }, title, url, query);
    } else if (isHome(url) && this.overHome()) {
      // Home is there already: back to it, rather than a second one on top.
      this.back();
    } else {
      this.replaceState(state, title, url, query);
    }
  }

  /** The entry stays where it is in the history, so it keeps what it knows of the one under it. */
  override replaceState(state: unknown, title: string, url: string, query: string): void {
    super.replaceState(this.overHome() ? { ...(state as object | null), [OVER_HOME]: true } : state, title, url, query);
  }

  private overHome(): boolean {
    return (this.getState() as Record<string, unknown> | null)?.[OVER_HOME] === true;
  }
}
