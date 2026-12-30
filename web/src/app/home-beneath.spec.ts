import { Location, LocationStrategy, PlatformLocation } from '@angular/common';
import { MockPlatformLocation } from '@angular/common/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBeneath } from './home-beneath';
import { Layout } from './layout';

@Component({ template: '' })
class Blank {}

describe('the browser’s Back', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  async function open(start: string, wide = false) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(['', 'projects', 'p/:id', 'c/:id', 'c/:id/:view'].map((path) => ({ path, component: Blank }))),
        { provide: PlatformLocation, useFactory: () => new MockPlatformLocation({ startUrl: `http://hub${start}`, appBaseHref: '/' }) },
        { provide: LocationStrategy, useClass: HomeBeneath },
        { provide: Layout, useValue: { wide: signal(wide) } },
      ],
    });
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    router.initialNavigation();
    await settle();
    const go = async (url: string) => {
      await router.navigateByUrl(url);
      await settle();
    };
    const step = async (by: number) => {
      location.historyGo(by);
      await settle();
      expect(location.path(true) || '/').toBe(router.url);
      return router.url;
    };
    return { router, go, step };
  }

  it('goes home on a phone, however many pages were opened since', async () => {
    const { go, step } = await open('/');
    for (const url of ['/projects', '/p/a', '/c/b', '/c/b/schema?at=1', '/c/c']) await go(url);
    expect(await step(-1)).toBe('/');
    // And Forward is the page left.
    expect(await step(1)).toBe('/c/c');
    expect(await step(-1)).toBe('/');
  });

  it('goes home from the page the app was opened on, a notification’s say', async () => {
    const { router, step } = await open('/c/b/schema?at=1#sheet=x');
    expect(router.url).toBe('/c/b/schema?at=1#sheet=x');
    expect(await step(-1)).toBe('/');
  });

  it('leaves one home in the history when you go there by a link', async () => {
    const { router, go, step } = await open('/');
    await go('/projects');
    await go('/');
    expect(router.url).toBe('/');
    expect(TestBed.inject(Location).path()).toBe('');
    // Forward is the page left: home was gone back to, not put on top.
    expect(await step(1)).toBe('/projects');
  });

  it('goes on to home past entries the app did not make, a frame’s say', async () => {
    const { go, step } = await open('/');
    await go('/c/b/app');
    const platform = TestBed.inject(PlatformLocation);
    platform.pushState(platform.getState(), '', '/c/b/app');
    platform.pushState(platform.getState(), '', '/c/b/app');
    await go('/c/b/files');
    expect(await step(-1)).toBe('/');
  });

  it('goes home where it lands on a page of an earlier load, and stays on one the browser restored', async () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'back_forward' } as unknown as PerformanceEntry]);
    sessionStorage.setItem('ci.load', 'a later one');
    expect((await open('/c/b')).router.url).toBe('/');
    TestBed.resetTestingModule();
    sessionStorage.clear();
    expect((await open('/c/b')).router.url).toBe('/c/b');
  });

  it('walks the pages on a wide screen', async () => {
    const wide = await open('/c/a', true);
    await wide.go('/c/b');
    await wide.go('/p/a');
    expect(await wide.step(-1)).toBe('/c/b');
    expect(await wide.step(-1)).toBe('/c/a');
  });
});
