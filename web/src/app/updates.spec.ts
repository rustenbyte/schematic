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

  beforeEach(() => {
    shown = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => shown);
    versions = new Subject();
    unrecoverable = new Subject();
    checks = 0;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SwUpdate,
          useValue: { isEnabled: true, versionUpdates: versions, unrecoverable, checkForUpdate: async () => (checks++, false) },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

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
});
