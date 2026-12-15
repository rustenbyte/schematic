import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';

/** How often a page left open asks for a newer app: the phone's app can stay open for days. */
const EVERY = 30 * 60 * 1000;

/**
 * Brings in a new version of the app once the hub serves one. The service worker fetches it in the background; a
 * page out of sight reloads into it at once, and a page in sight offers it (`ready`), so nothing changes under the
 * person's hands. Drafts are kept, so a reload loses nothing typed. Coming back to the app asks for a newer one.
 */
@Injectable({ providedIn: 'root' })
export class AppUpdates {
  private readonly sw = inject(SwUpdate);
  private readonly destroyed = inject(DestroyRef);
  /** A new version is ready: the next load shows it. */
  readonly ready = signal(false);

  start(): void {
    if (!this.sw.isEnabled) return;
    const updates = this.sw.versionUpdates.subscribe((event) => {
      if (event.type !== 'VERSION_READY') return;
      if (document.visibilityState === 'hidden') this.reload();
      else this.ready.set(true);
    });
    // The worker lost files of the version this page runs: only a reload mends it.
    const broken = this.sw.unrecoverable.subscribe(() => this.reload());
    const seen = () => {
      if (document.visibilityState === 'visible') void this.check();
      else if (this.ready()) this.reload();
    };
    document.addEventListener('visibilitychange', seen);
    const timer = setInterval(() => void this.check(), EVERY);
    this.destroyed.onDestroy(() => {
      updates.unsubscribe();
      broken.unsubscribe();
      document.removeEventListener('visibilitychange', seen);
      clearInterval(timer);
    });
  }

  reload(): void {
    document.location.reload();
  }

  private async check(): Promise<void> {
    try {
      await this.sw.checkForUpdate();
    } catch {
      // Offline, or the hub is restarting: the next look asks again.
    }
  }
}
