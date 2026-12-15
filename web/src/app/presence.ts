import { inject, Injectable } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Api } from './api';
import { ChatAtHand } from './workbench/at-hand';

/** Without a key, click, touch or scroll for this long, nobody counts as using the window. */
export const IDLE_MS = 2 * 60_000;
/** How often the window renews its word with the hub, which lets it lapse after 45 s. */
const RENEW_MS = 20_000;

export type Seen = {
  path: string;
  /** The chat docked beside the surface in sight (the map, the files), if one is. */
  docked?: string | null;
  visible: boolean;
  focused: boolean;
  lastInput: number;
  now: number;
};

/** The chat someone is using in this window, on its own page or docked: shown, in front, and touched in the last two minutes. */
export function using(seen: Seen): string | null {
  const chat = /^\/c\/([\w-]+)/.exec(seen.path)?.[1] ?? seen.docked ?? null;
  return seen.visible && seen.focused && seen.now - seen.lastInput < IDLE_MS ? chat : null;
}

/**
 * Tells the hub which chat someone is using here, so that a turn ending in it sends no notification. Only a window in
 * front with recent input counts: a Mac left alone with a chat open still lets the phone hear.
 */
@Injectable({ providedIn: 'root' })
export class Presence {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly atHand = inject(ChatAtHand);
  private readonly client = crypto.randomUUID();
  private lastInput = Date.now();
  private said: string | null = null;
  private saidAt = 0;

  start(): void {
    const touched = () => (this.lastInput = Date.now());
    for (const name of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      window.addEventListener(
        name,
        () => {
          touched();
          this.check();
        },
        { capture: true, passive: true },
      );
    }
    // These come often: only noted, for the next check.
    window.addEventListener('pointermove', touched, { passive: true });
    window.addEventListener('scroll', touched, { capture: true, passive: true });
    for (const name of ['focus', 'blur', 'pageshow']) window.addEventListener(name, () => this.check());
    document.addEventListener('visibilitychange', () => this.check());
    window.addEventListener('pagehide', () => this.said !== null && this.say(null));
    this.router.events.subscribe((event) => event instanceof NavigationEnd && this.check());
    setInterval(() => this.check(), 10_000);
    this.check();
  }

  private check(): void {
    const now = Date.now();
    const chat = using({
      path: this.router.url,
      docked: this.atHand.docked(),
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      lastInput: this.lastInput,
      now,
    });
    if (chat === this.said && (chat === null || now - this.saidAt < RENEW_MS)) return;
    this.say(chat);
  }

  private say(chat: string | null): void {
    this.said = chat;
    this.saidAt = Date.now();
    this.api.presence(this.client, chat);
  }
}
