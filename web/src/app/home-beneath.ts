import { APP_BASE_HREF, type LocationChangeListener, PathLocationStrategy, PlatformLocation } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Layout } from './layout';

/** In a history entry's state: the entry right under this one is home. */
const OVER_HOME = 'overHome';
/** In a history entry's state, and in the tab's storage: the load of the app that made it, and the one in sight last. */
const LOAD = 'load';
const LAST_LOAD = 'ci.load';

const isHome = (url: string): boolean => (url.split(/[?#]/, 1)[0] || '/') === '/';

/**
 * On a phone, the swipe from the left edge (the browser's Back) goes home, to Workflows, wherever you are. The gesture
 * is the system's and walks the browser's history, so the history is kept two deep: home, and the page over it. A page
 * opened from another takes its place, and one the app starts on (a notification's workflow) gets home put under it.
 *
 * Other entries can still lie under a page, and Back can land on one: WebKit's Back passes over an entry made without a
 * tap, as the home put under a page is, onto what was open before a notification loaded that page; and a frame (the App
 * view's) leaves entries of its own. Landing on any page but home from another page therefore goes on to home.
 *
 * On a wide screen the history is the browser's own, page by page.
 */
@Injectable()
export class HomeBeneath extends PathLocationStrategy {
  private readonly layout = inject(Layout);
  private readonly load = crypto.getRandomValues(new Uint32Array(2)).join('-');
  /** Home was in sight last: a page the history then lands on is Forward's, and stays. */
  private atHome = false;
  /** On the way home through entries that are not. */
  private leaving = false;

  constructor() {
    super(inject(PlatformLocation), inject(APP_BASE_HREF, { optional: true }) ?? undefined);
    const last = sessionStorage.getItem(LAST_LOAD);
    sessionStorage.setItem(LAST_LOAD, this.load);
    addEventListener('pageshow', this.shown);
    if (!this.layout.wide()) this.start(last);
    this.atHome = isHome(this.path());
  }

  override ngOnDestroy(): void {
    removeEventListener('pageshow', this.shown);
    super.ngOnDestroy();
  }

  override onPopState(fn: LocationChangeListener): void {
    super.onPopState((event) => {
      const home = isHome(this.path());
      if (this.layout.wide() || home || this.atHome) {
        this.leaving = false;
        this.atHome = home;
        fn(event);
      } else if (event.type === 'popstate') {
        this.leaving = true;
        this.back();
      } else if (!this.leaving) {
        fn(event);
      }
    });
  }

  override pushState(state: unknown, title: string, url: string, query: string): void {
    if (this.layout.wide()) {
      super.pushState(state, title, url, query);
    } else if (isHome(this.path()) && !isHome(url)) {
      super.pushState(this.marked(state, true), title, url, query);
    } else if (!isHome(this.path()) && isHome(url) && this.overHome()) {
      // Home is there already: back to it, rather than a second one on top.
      this.back();
      return;
    } else {
      this.replaceState(state, title, url, query);
    }
    this.atHome = isHome(url);
  }

  /** The entry stays where it is in the history, so it keeps what it knows of the one under it. */
  override replaceState(state: unknown, title: string, url: string, query: string): void {
    super.replaceState(this.marked(state, this.overHome()), title, url, query);
    this.atHome = isHome(url);
  }

  /** The app loads on a page: home goes under it, or in its place where Back came to it from a later load of the app. */
  private start(last: string | null): void {
    const url = this.path(true);
    if (isHome(url)) return;
    const [timing] = performance.getEntriesByType?.('navigation') ?? [];
    const walked = (timing as PerformanceNavigationTiming | undefined)?.type === 'back_forward';
    // The load in sight last, loaded again: the browser restored it, or Back came from a page that is not the app's.
    if (walked && last !== null && this.read(LOAD) !== last) {
      super.replaceState(null, '', '/', '');
    } else if (!this.overHome()) {
      const state = this.getState();
      super.replaceState(null, '', '/', '');
      super.pushState(this.marked(state, true), '', url, '');
    } else {
      this.replaceState(this.getState(), '', url, '');
    }
  }

  /** Back brought this load of the app back as it was left, from a later one. */
  private readonly shown = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    const later = sessionStorage.getItem(LAST_LOAD) !== this.load;
    sessionStorage.setItem(LAST_LOAD, this.load);
    if (later && !this.layout.wide() && !isHome(this.path())) this.back();
  };

  private marked(state: unknown, overHome: boolean): object {
    return { ...(state as object | null), [LOAD]: this.load, ...(overHome ? { [OVER_HOME]: true } : {}) };
  }

  private overHome(): boolean {
    return this.read(OVER_HOME) === true;
  }

  private read(key: string): unknown {
    return (this.getState() as Record<string, unknown> | null)?.[key];
  }
}
