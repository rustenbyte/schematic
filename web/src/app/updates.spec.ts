import { TestBed } from '@angular/core/testing';
import { SwUpdate, type VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppUpdates } from './updates';

describe('AppUpdates', () => {
  let shown: DocumentVisibilityState;
  let versions: Subject<VersionEvent>;
  let unrecoverable: Subject<unknown>;
  let checks: number;
  let check: () => Promise<boolean>;

  beforeEach(() => {
    shown = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => shown);
    versions = new Subject();
    unrecoverable = new Subject();
    checks = 0;
    check = async () => false;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SwUpdate,
          useValue: { isEnabled: true, versionUpdates: versions, unrecoverable, checkForUpdate: () => (checks++, check()) },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A page the worker serves, or one it does not. */
  const served = (controlled: boolean) => vi.stubGlobal('navigator', { serviceWorker: { controller: controlled ? {} : null } });

  const ready: VersionEvent = {
    type: 'VERSION_READY',
    currentVersion: { hash: 'a' },
    latestVersion: { hash: 'b' },
  };

  it('offers a new version while the app is in sight, and reloads into it once the app is left', () => {
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    updates.start();
    versions.next({ type: 'VERSION_DETECTED', version: { hash: 'b' } });
    expect(updates.ready()).toBe(false);
    versions.next(ready);
    expect(updates.ready()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    shown = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads at once when the app is out of sight, or when the worker cannot go on', () => {
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    updates.start();
    shown = 'hidden';
    versions.next(ready);
    expect(reload).toHaveBeenCalledOnce();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'gone' });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('asks for a newer version when the app comes back into sight', () => {
    const updates = TestBed.inject(AppUpdates);
    updates.start();
    shown = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(checks).toBe(1);
  });

  it('reloads newest once the hub has been asked for its newest version, and only once', async () => {
    served(true);
    let found!: (newer: boolean) => void;
    check = () => new Promise((done) => (found = done));
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    const asked = updates.reloadNewest();
    void updates.reloadNewest();
    expect(updates.fetching()).toBe(true);
    expect(checks).toBe(1);
    expect(reload).not.toHaveBeenCalled();
    found(true);
    await asked;
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads newest all the same when the hub fails or does not answer in time', async () => {
    served(true);
    check = async () => {
      throw new Error('offline');
    };
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    await updates.reloadNewest();
    expect(reload).toHaveBeenCalledOnce();

    vi.useFakeTimers();
    check = () => new Promise(() => undefined);
    updates.fetching.set(false);
    const asked = updates.reloadNewest();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(reload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    await asked;
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('reloads newest straight away from a page the worker does not serve', async () => {
    served(false);
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    await updates.reloadNewest();
    expect(checks).toBe(0);
    expect(reload).toHaveBeenCalledOnce();
  });
});
