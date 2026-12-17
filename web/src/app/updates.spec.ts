import { TestBed } from '@angular/core/testing';
import { SwUpdate, type VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type BroughtUp } from './api';
import { AppUpdates } from './updates';

describe('AppUpdates', () => {
  let shown: DocumentVisibilityState;
  let versions: Subject<VersionEvent>;
  let unrecoverable: Subject<unknown>;
  let checks: number;
  let check: () => Promise<boolean>;
  /** What the hub answers Reload newest, and when the hub that answers started. */
  let bringUp: () => Promise<BroughtUp>;
  let started: () => Promise<number>;

  beforeEach(() => {
    shown = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => shown);
    versions = new Subject();
    unrecoverable = new Subject();
    checks = 0;
    check = async () => false;
    bringUp = async () => ({ state: 'live', built: false, head: 'abc', started: 1 });
    started = async () => 1;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SwUpdate,
          useValue: { isEnabled: true, versionUpdates: versions, unrecoverable, checkForUpdate: () => (checks++, check()) },
        },
        { provide: Api, useValue: { bringUp: () => bringUp(), hubStarted: () => started() } },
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
    await vi.waitFor(() => expect(updates.step()).toBe('fetching'));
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
    updates.step.set(null);
    const asked = updates.reloadNewest();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(reload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    await asked;
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('reloads newest once the hub launchd starts again answers, where the hub restarts to run its folder', async () => {
    served(false);
    vi.useFakeTimers();
    bringUp = async () => ({ state: 'restarting', built: true, started: 1 });
    // The hub still answers as it stops, then not at all, then the next one does.
    const answers: (() => Promise<number>)[] = [async () => 1, () => Promise.reject(new Error('down')), async () => 2];
    started = () => (answers.shift() ?? (async () => 2))();
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    const asked = updates.reloadNewest();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.step()).toBe('restarting');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await asked;
    expect(reload).toHaveBeenCalledOnce();
    expect(updates.problem()).toBeNull();
  });

  it('says why and stays where the hub is not restarted or a step failed, and reloads where it cannot be asked', async () => {
    served(false);
    const updates = TestBed.inject(AppUpdates);
    const reload = vi.spyOn(updates, 'reload').mockImplementation(() => undefined);
    bringUp = async () => ({ state: 'manual', built: true, reason: 'the hub runs without launchd here, so restart it yourself', started: 1 });
    await updates.reloadNewest();
    expect(updates.problem()).toEqual({ text: 'schematic does not run the newest yet: the hub runs without launchd here, so restart it yourself.', failed: false });
    expect(updates.step()).toBeNull();
    bringUp = async () => ({ state: 'failed', error: 'npm run: ✘ [ERROR] TS2322', started: 1 });
    await updates.reloadNewest();
    expect(updates.problem()).toEqual({ text: 'schematic still runs what it ran before: npm run: ✘ [ERROR] TS2322', failed: true });
    expect(reload).not.toHaveBeenCalled();
    // An older hub, one that runs from no checkout, one not reached: the reload comes all the same.
    bringUp = () => Promise.reject(new Error('not found'));
    await updates.reloadNewest();
    expect(updates.problem()).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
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
