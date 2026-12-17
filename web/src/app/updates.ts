import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { Api } from './api';
import { Icon } from './icon';

/** How often a page left open asks for a newer app: the phone's app can stay open for days. */
const EVERY = 30 * 60 * 1000;
/** How long Reload newest waits for the hub's newest version before it reloads all the same. */
const PATIENCE = 15 * 1000;
/** How long Reload newest waits for the hub launchd starts again, and how often it asks whether it is up. */
const RESTART_PATIENCE = 60 * 1000;
const RESTART_EVERY = 1000;

/** Where Reload newest is: the hub brought up to its folder, the hub starting again, the newest app fetched. */
export type ReloadStep = 'updating' | 'restarting' | 'fetching';

/**
 * Brings in a new version of the app once the hub serves one. The service worker fetches it in the background; a
 * page out of sight reloads into it at once, and a page in sight offers it (`ready`), so nothing changes under the
 * person's hands. Drafts are kept, so a reload loses nothing typed. Coming back to the app asks for a newer one, and
 * Reload newest asks at once, having the hub brought up to its folder first: a hub that runs older code than its
 * folder restarts, so what was merged runs, not only shows.
 */
@Injectable({ providedIn: 'root' })
export class AppUpdates {
  private readonly sw = inject(SwUpdate);
  private readonly api = inject(Api);
  private readonly destroyed = inject(DestroyRef);
  /** A new version is ready: the next load shows it. */
  readonly ready = signal(false);
  /** Where Reload newest is; null when it is not under way. */
  readonly step = signal<ReloadStep | null>(null);
  /** Why Reload newest did not reload: the hub is not restarted (the person restarts it), or a step failed. */
  readonly problem = signal<{ text: string; failed: boolean } | null>(null);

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
   * Reload newest: has the hub bring itself up to its folder (its web app built, the hub restarted where its code
   * changed), waits for the hub launchd starts again, then asks for the newest app and reloads into it, whether or not
   * one was offered. The worker fetches it first, so the reload shows it; a page the worker doesn't serve loads from the
   * hub anyway. A hub that cannot be brought up (not reached, an older one, one with no checkout) gets the reload all
   * the same, as does one that doesn't answer in time; one that is not restarted, or whose build failed, says why and
   * stays as it is.
   */
  async reloadNewest(): Promise<void> {
    if (this.step() !== null) return;
    this.problem.set(null);
    this.step.set('updating');
    const hub = await this.api.bringUp().catch(() => null);
    if (hub?.state === 'manual' || hub?.state === 'failed') {
      this.problem.set(
        hub.state === 'manual'
          ? { text: `schematic does not run the newest yet: ${hub.reason}.`, failed: false }
          : { text: `schematic still runs what it ran before: ${hub.error}`, failed: true },
      );
      this.step.set(null);
      return;
    }
    if (hub?.state === 'restarting') {
      this.step.set('restarting');
      await this.restarted(hub.started);
    }
    this.step.set('fetching');
    if (this.sw.isEnabled && navigator.serviceWorker?.controller) {
      let waited: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.check(), new Promise((done) => (waited = setTimeout(done, PATIENCE)))]);
      clearTimeout(waited);
    }
    this.reload();
  }

  /** Waits until another hub than the one that started at `started` answers: the one launchd started again. */
  private async restarted(started: number): Promise<void> {
    const until = Date.now() + RESTART_PATIENCE;
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, RESTART_EVERY));
      const now = await this.api.hubStarted().catch(() => started);
      if (now !== started) return;
    }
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

/** Reload newest, for the phone's Settings and the foot of the sidebar; where it is, in words, while under way. */
@Component({
  selector: 'app-reload-newest',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="btn small" [disabled]="updates.step() !== null" (click)="updates.reloadNewest()" title="Run the newest schematic in the hub's folder: the hub rebuilt and restarted where it changed, then this page reloaded">
      <app-icon name="refresh" [size]="13" />
      {{ label() }}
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
  protected readonly label = computed(() => {
    switch (this.updates.step()) {
      case 'updating':
        return 'Updating…';
      case 'restarting':
        return 'Restarting…';
      case 'fetching':
        return 'Fetching…';
      case null:
        return 'Reload newest';
    }
  });
}
