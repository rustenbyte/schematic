import { ChangeDetectionStrategy, Component, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { Icon } from './icon';

/** How often a page left open asks for a newer app: the phone's app can stay open for days. */
const EVERY = 30 * 60 * 1000;
/** How long Reload newest waits for the hub's newest version before it reloads all the same. */
const PATIENCE = 15 * 1000;

/**
 * Brings in a new version of the app once the hub serves one. The service worker fetches it in the background; a
 * page out of sight reloads into it at once, and a page in sight offers it (`ready`), so nothing changes under the
 * person's hands. Drafts are kept, so a reload loses nothing typed. Coming back to the app asks for a newer one, and
 * Reload newest asks at once.
 */
@Injectable({ providedIn: 'root' })
export class AppUpdates {
  private readonly sw = inject(SwUpdate);
  private readonly destroyed = inject(DestroyRef);
  /** A new version is ready: the next load shows it. */
  readonly ready = signal(false);
  /** Reload newest is fetching the hub's newest version. */
  readonly fetching = signal(false);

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

  /**
   * Reload newest: asks the hub for its newest version and reloads into it, whether or not one was offered. The worker
   * fetches it first, so the reload shows it; a page the worker doesn't serve loads from the hub anyway. A hub that
   * doesn't answer in time gets the reload all the same.
   */
  async reloadNewest(): Promise<void> {
    if (this.fetching()) return;
    this.fetching.set(true);
    if (this.sw.isEnabled && navigator.serviceWorker?.controller) {
      let waited: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.check(), new Promise((done) => (waited = setTimeout(done, PATIENCE)))]);
      clearTimeout(waited);
    }
    this.reload();
  }

  /** Asks the hub for a newer version now; one it has is offered as any other is. */
  async check(): Promise<void> {
    try {
      await this.sw.checkForUpdate();
    } catch {
      // Offline, or the hub is restarting: the next look asks again.
    }
  }
}

/** Reload newest, for the phone's Settings and the foot of the sidebar. */
@Component({
  selector: 'app-reload-newest',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="btn small" [disabled]="updates.fetching()" (click)="updates.reloadNewest()" title="Fetch the newest schematic from the hub and reload">
      <app-icon name="refresh" [size]="13" />
      {{ updates.fetching() ? 'Fetching…' : 'Reload newest' }}
    </button>
  `,
  styles: `
    :host { display: inline-flex; }
    .btn.small { height: 24px; box-shadow: none; }
    .btn:disabled { opacity: 0.6; }
    @media (pointer: coarse) { .btn.small { height: 32px; padding: 0 var(--s3) 0 10px; } }
  `,
})
export class ReloadNewest {
  protected readonly updates = inject(AppUpdates);
}
