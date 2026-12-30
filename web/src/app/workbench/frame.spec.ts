import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { dockKey, dockWidth, dockWidthKey, openTab, Workbench } from './frame';

describe('openTab', () => {
  const tabs = ['chat', 'details', 'flows'];

  it('is the tab kept for the surface, while the surface has it', () => {
    expect(openTab('flows', tabs, 'chat')).toBe('flows');
    expect(openTab('console', tabs, 'chat')).toBe('chat');
  });

  it('is none for a dock kept closed', () => {
    expect(openTab('none', tabs, 'chat')).toBeNull();
  });

  it('is the first one the surface opens with, before any is kept', () => {
    expect(openTab(null, tabs, 'details')).toBe('details');
    expect(openTab(null, tabs, null)).toBeNull();
  });
});

describe('dockWidth', () => {
  it('keeps the dock wide enough to use and leaves the surface its room', () => {
    expect(dockWidth(460, 1600)).toBe(460);
    expect(dockWidth(120, 1600)).toBe(300);
    expect(dockWidth(1400, 1600)).toBe(960);
    expect(dockWidth(500, 800)).toBe(300);
  });
});

describe('dock keys', () => {
  it('keep each kind of surface apart', () => {
    expect(dockKey('map')).not.toBe(dockKey('chat'));
    expect(dockWidthKey('map')).not.toBe(dockKey('map'));
  });
});

describe('the workbench in full screen', () => {
  beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }));
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.replaceChildren();
  });

  function mount() {
    TestBed.configureTestingModule({ providers: [{ provide: Layout, useValue: { wide: signal(true), folded: signal(false), full: signal(null), bare: signal(false) } }] });
    TestBed.overrideComponent(Workbench, { set: { imports: [Icon], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    const fixture = TestBed.createComponent(Workbench);
    const set = (name: string, value: unknown) => {
      fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
    };
    for (const [name, value] of Object.entries({ projectId: 'p1', surface: 'app', surfaceLabel: 'App', surfaceIcon: 'monitor' })) fixture.componentRef.setInput(name, value);
    fixture.componentRef.setInput('tabs', [{ id: 'chat', label: 'Chat', icon: 'chat' }, { id: 'marks', label: 'Marks', icon: 'markup' }]);
    set('initial', 'chat');
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    return { fixture, bench: fixture.componentInstance, set, element };
  }
  const press = (target: EventTarget, init: KeyboardEventInit) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('starts with the view alone, and leaves the dock beside it as it was', () => {
    const { bench, set, element } = mount();
    bench.show('marks');
    expect(localStorage.getItem(dockKey('app'))).toBe('marks');
    set('full', true);
    expect(bench.shown()).toBeNull();
    expect(element.querySelector('.work')?.classList.contains('split')).toBe(false);

    bench.show('chat');
    expect([bench.shown(), bench.coverRight()]).toEqual(['chat', 440]);
    expect(localStorage.getItem(dockKey('app'))).toBe('marks');
    set('full', false);
    expect([bench.shown(), bench.coverRight()]).toEqual(['marks', 0]);
    set('full', true);
    expect(bench.shown()).toBeNull();
  });

  it('shows and hides the dock with ⌥] while typing too, and with ] only where nobody types', () => {
    const { bench, set } = mount();
    set('full', true);
    const box = document.createElement('textarea');
    document.body.append(box);
    press(box, { key: ']', code: 'BracketRight' });
    expect(bench.shown()).toBeNull();
    // As a Mac types it.
    press(box, { key: '‘', code: 'BracketRight', altKey: true });
    expect(bench.shown()).toBe('chat');
    press(document, { key: ']', code: 'BracketRight' });
    expect(bench.shown()).toBeNull();
    press(document, { key: ']', code: 'BracketRight', altKey: true, ctrlKey: true });
    expect(bench.shown()).toBeNull();
    // The chat again, whichever tab was open last.
    bench.show('marks');
    press(document, { key: '‘', code: 'BracketRight', altKey: true });
    press(document, { key: '‘', code: 'BracketRight', altKey: true });
    expect(bench.shown()).toBe('chat');
  });
});
