import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../app.routes';
import { Layout } from '../layout';
import { Live } from '../live';
import { Workspace } from '../workspace';
import { keepView, views, ViewsBar, workflowLink } from './views';

@Component({ template: '' })
class Blank {}

afterEach(() => localStorage.clear());

describe('views', () => {
  it('of a workflow: its chat, app, schema, files and GitHub, ⌥1 to ⌥5 by place', () => {
    expect(views('p1', 'c1', true).map((view) => [view.label, view.link.join('/'), view.key])).toEqual([
      ['Chat', '/c/c1', 1],
      ['App', '/c/c1/app', 2],
      ['Schema', '/c/c1/schema', 3],
      ['Files', '/c/c1/files', 4],
      ['GitHub', '/c/c1/github', 5],
    ]);
  });

  it('of a project: its workflows, and its own app, schema, files and GitHub, the app at ⌥2 as in a workflow; no GitHub without a remote', () => {
    expect(views('p1', null, true).map((view) => [view.link.join('/'), view.key])).toEqual([
      ['/p/p1', 1],
      ['/p/p1/app', 2],
      ['/p/p1/schema', 3],
      ['/p/p1/files', 4],
      ['/p/p1/github', 5],
    ]);
    expect(views('p1', null, false).map((view) => view.label)).toEqual(['Workflows', 'App', 'Schema', 'Files']);
    expect(views('p1', 'c1', false).map((view) => view.label)).not.toContain('GitHub');
  });
});

describe('a workflow’s view, kept', () => {
  it('opens the workflow where it was left, and at its chat the first time', () => {
    expect(workflowLink('c1')).toEqual(['/c', 'c1']);
    keepView('c1', 'app');
    expect(workflowLink('c1')).toEqual(['/c', 'c1', 'app']);
    keepView('c1', 'map');
    expect(workflowLink('c1')).toEqual(['/c', 'c1', 'schema']);
    keepView('c1', 'chat');
    expect(workflowLink('c1')).toEqual(['/c', 'c1']);
    expect(workflowLink('c2')).toEqual(['/c', 'c2']);
  });
});

describe('the views bar', () => {
  function mount(current: 'chat' | 'app' | 'map') {
    const lastShows = signal<ReadonlyMap<string, number>>(new Map());
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        { provide: Live, useValue: { lastShows } },
        { provide: Workspace, useValue: { project: () => ({ github: 'me/app' }) } },
        { provide: Layout, useValue: { wide: signal(true), desktop: signal(true) } },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(ViewsBar);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('chatId', 'c1');
    fixture.componentRef.setInput('current', current);
    fixture.detectChanges();
    return { fixture, navigate, lastShows, element: fixture.nativeElement as HTMLElement };
  }
  const key = (code: string, changes: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { code, key: '¡', altKey: true, bubbles: true, cancelable: true, ...changes });
    document.dispatchEvent(event);
    return event;
  };

  it('marks the view open, and keeps it for the workflow', () => {
    const { element } = mount('app');
    expect(element.querySelector('a.on')?.textContent?.trim()).toBe('App');
    expect(element.querySelector('a.on')?.getAttribute('title')).toBe('App (⌥2)');
    expect(workflowLink('c1')).toEqual(['/c', 'c1', 'app']);
  });

  it('switches by place with ⌥ and a digit, as a Mac types them, and leaves other keys alone', () => {
    const { navigate } = mount('chat');
    expect(key('Digit3').defaultPrevented).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith(['/c', 'c1', 'schema']);
    expect(key('Digit9').defaultPrevented).toBe(false);
    expect(key('Digit2', { metaKey: true }).defaultPrevented).toBe(false);
    expect(key('Digit2', { altKey: false }).defaultPrevented).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('puts a dot on a view Claude showed something on since it was last open, never on the one open', () => {
    const { fixture, lastShows, element } = mount('chat');
    const dots = () => [...element.querySelectorAll('a')].filter((link) => link.querySelector('.unseen')).map((link) => link.textContent?.trim());
    expect(dots()).toEqual([]);
    lastShows.set(new Map([['c1 map', Date.now() + 1], ['c1 chat', Date.now() + 1], ['c2 app', Date.now() + 1]]));
    fixture.detectChanges();
    expect(dots()).toEqual(['Schema']);
  });
});

describe('old addresses', () => {
  it('lead to the schema; the project’s App is a view of its own', () => {
    const redirect = (path: string) => routes.find((route) => route.path === path)?.redirectTo;
    expect(redirect('p/:projectId/map')).toBe('p/:projectId/schema');
    expect(redirect('p/:projectId/app')).toBeUndefined();
  });
});
