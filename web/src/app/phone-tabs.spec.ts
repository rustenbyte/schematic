import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';
import type { Chat } from './api';
import { routes } from './app.routes';
import { isSection, PHONE_TABS, PhoneTabs } from './phone-tabs';
import { Workspace } from './workspace';

@Component({ template: '<app-phone-tabs />', imports: [PhoneTabs] })
class Section {}

describe('the phone sections', () => {
  it('are the tab bar’s pages, whatever their query or fragment', () => {
    expect(['/', '/projects', '/usage', '/settings', '/?from=push', '/settings#voice'].filter(isSection)).toHaveLength(6);
  });

  it('leave out what opens over them, with a Back', () => {
    expect(['/p/abc', '/p/abc/schema', '/c/abc', '/c/abc/app', '/help', '/help#keys', '/projectsx'].filter(isSection)).toEqual([]);
  });

  it('each have a page', () => {
    const paths = routes.map((route) => `/${route.path}`);
    expect(PHONE_TABS.map((tab) => tab.link).filter((link) => !paths.includes(link))).toEqual([]);
  });
});

describe('the tab bar', () => {
  async function open(url: string, chats: Partial<Chat>[]) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(PHONE_TABS.map((tab) => ({ path: tab.link.slice(1), component: Section }))),
        { provide: Workspace, useValue: { chats: signal(chats) } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  }

  it('marks the section open, and only that one', async () => {
    const element = await open('/usage', []);
    const on = [...element.querySelectorAll('a.on')];
    expect(on.map((link) => link.textContent?.trim())).toEqual(['Usage']);
    expect(on[0]?.getAttribute('aria-current')).toBe('page');
  });

  it('counts the workflows waiting for you on Workflows', async () => {
    const element = await open('/settings', [
      { status: 'waiting', asks: [] },
      { status: 'busy', asks: [{} as Chat['asks'][number]] },
      { status: 'idle', asks: [] },
    ]);
    const workflows = element.querySelector('a[href="/"]');
    expect(workflows?.querySelector('.badge')?.textContent?.trim()).toBe('2');
    expect(workflows?.getAttribute('aria-label')).toBe('Workflows, 2 waiting for you');
  });

  it('shows no count when nothing waits', async () => {
    const element = await open('/', [{ status: 'idle', asks: [] }]);
    expect(element.querySelector('.badge')).toBeNull();
    expect(element.querySelector('a[href="/"]')?.getAttribute('aria-label')).toBeNull();
  });
});
