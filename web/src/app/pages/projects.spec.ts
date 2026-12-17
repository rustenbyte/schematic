import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../workspace';
import { dropSlot, ProjectList } from './projects';

describe('dropSlot', () => {
  it('reads cards row by row: what ends above the point, and what is left of it on its row, comes before it', () => {
    const card = (column: number, row: number) => ({ left: column * 300, width: 288, top: row * 75, bottom: row * 75 + 67 });
    const cards = [card(0, 0), card(1, 0), card(2, 0), card(0, 1), card(1, 1)];
    expect(dropSlot(cards, { x: 10, y: 30 })).toBe(0);
    expect(dropSlot(cards, { x: 500, y: 30 })).toBe(2);
    expect(dropSlot(cards, { x: 200, y: 100 })).toBe(4);
    // Below every row, at the left or the right: last.
    expect(dropSlot(cards, { x: 20, y: 190 })).toBe(5);
    expect(dropSlot(cards, { x: 800, y: 190 })).toBe(5);
  });
});

describe('ProjectList', () => {
  afterEach(() => TestBed.resetTestingModule());

  const summary = (id: string, column: number) => ({
    id,
    name: id,
    path: `/work/${id}`,
    branch: 'main',
    github: null,
    chats: 0,
    running: 0,
    waiting: 0,
    updatedAt: 0,
    place: null,
    recent: [],
    column,
  });

  /** A drag event as the browser gives one, which jsdom does not have. */
  function drag(type: string, init: { x?: number; y?: number; types?: string[] } = {}): Event {
    const data = new Map<string, string>();
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      clientX: init.x ?? 0,
      clientY: init.y ?? 0,
      relatedTarget: null,
      dataTransfer: {
        effectAllowed: 'all',
        dropEffect: 'none',
        types: init.types ?? [],
        setData: (kind: string, value: string) => data.set(kind, value),
        getData: (kind: string) => data.get(kind) ?? '',
      },
    });
    return event;
  }

  it('moves a dragged card to where it is dropped: below the others, it goes last', async () => {
    const projects = [summary('a', 0), summary('b', 1), summary('c', 2)];
    const workspace = {
      summaries: signal(projects),
      projects: signal(projects),
      ready: signal(true),
      error: signal(''),
      moveProject: vi.fn(async () => undefined),
      placeMenu: vi.fn(() => []),
      newChat: vi.fn(),
    };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Workspace, useValue: workspace }] });
    const fixture = TestBed.createComponent(ProjectList);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const cards = [...element.querySelectorAll<HTMLElement>('a.project')];
    expect(cards.map((card) => card.getAttribute('draggable'))).toEqual(['true', 'true', 'true']);
    cards.forEach((card, index) => {
      card.getBoundingClientRect = () => ({ left: index * 300, right: index * 300 + 288, width: 288, top: 0, bottom: 67, height: 67, x: index * 300, y: 0, toJSON: () => ({}) });
    });

    cards[0]?.dispatchEvent(drag('dragstart'));
    fixture.detectChanges();
    expect(cards[0]?.classList).toContain('dragging');
    const grid = element.querySelector('.grid') as HTMLElement;
    const over = drag('dragover', { x: 150, y: 120, types: ['application/x-schematic-project'] });
    grid.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    fixture.detectChanges();
    expect(element.querySelector('.drop-line')).not.toBeNull();
    grid.dispatchEvent(drag('drop', { x: 150, y: 120, types: ['application/x-schematic-project'] }));
    expect(workspace.moveProject).toHaveBeenCalledWith('a', 2);
    fixture.detectChanges();
    expect(element.querySelector('.drop-line')).toBeNull();
    expect(cards[0]?.classList).not.toContain('dragging');
  });

  it('takes no drag from elsewhere: a file or a link dropped on the list does nothing', async () => {
    const projects = [summary('a', 0)];
    const workspace = { summaries: signal(projects), projects: signal(projects), ready: signal(true), error: signal(''), moveProject: vi.fn(), placeMenu: vi.fn(() => []), newChat: vi.fn() };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Workspace, useValue: workspace }] });
    const fixture = TestBed.createComponent(ProjectList);
    fixture.detectChanges();
    const grid = (fixture.nativeElement as HTMLElement).querySelector('.grid') as HTMLElement;
    const over = drag('dragover', { types: ['Files'] });
    grid.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(false);
    grid.dispatchEvent(drag('drop', { types: ['Files'] }));
    expect(workspace.moveProject).not.toHaveBeenCalled();
  });
});
