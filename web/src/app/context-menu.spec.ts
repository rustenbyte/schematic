import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { ContextMenu, ContextMenuHost, MenuTrigger, place, type MenuEntry } from './context-menu';
import { Layout } from './layout';

@Component({
  imports: [ContextMenuHost, MenuTrigger],
  template: `
    <button id="elsewhere" type="button">Elsewhere</button>
    <a id="row" href="#" [appMenu]="items()">Row</a>
    <a id="bare" href="#" [appMenu]="[]">Bare</a>
    <button id="more" type="button">⋯</button>
    <app-context-menu />
  `,
})
class Harness {
  readonly items = signal<readonly MenuEntry[]>([]);
}

async function mount(items: (ran: string[]) => readonly MenuEntry[], desktop = true) {
  TestBed.configureTestingModule({
    imports: [Harness],
    providers: [provideRouter([]), { provide: Layout, useValue: { wide: signal(desktop), desktop: signal(desktop) } }],
  });
  const fixture = TestBed.createComponent(Harness);
  const ran: string[] = [];
  fixture.componentInstance.items.set(items(ran));
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  const menu = TestBed.inject(ContextMenu);
  const find = (selector: string) => element.querySelector(selector) as HTMLElement;
  const box = () => element.querySelector<HTMLElement>('.context-menu');
  const labels = () => Array.from(box()?.querySelectorAll('button .label') ?? []).map((label) => label.textContent);
  const focused = () => (document.activeElement as HTMLElement | null)?.querySelector('.label')?.textContent ?? null;
  const rightClick = async (target: HTMLElement, init: MouseEventInit = {}) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50, ...init });
    target.dispatchEvent(event);
    await fixture.whenStable();
    return event;
  };
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const target = document.activeElement ?? element;
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    await fixture.whenStable();
    return event;
  };
  return { fixture, element, menu, ran, find, box, labels, focused, rightClick, press };
}

const actions = (ran: string[]): readonly MenuEntry[] => [
  { label: 'Open', icon: 'open', run: () => ran.push('open') },
  { label: 'Locked', disabled: true, run: () => ran.push('locked') },
  'separator',
  { label: 'Verbose', checked: true, run: () => ran.push('verbose') },
  { label: 'Archive', danger: true, run: () => ran.push('archive') },
];

afterEach(() => document.body.replaceChildren());

describe('where a menu goes', () => {
  const at = { x: 100, y: 100, flipY: 100, end: false };

  it('stands at the point when it fits', () => {
    expect(place(at, 200, 150, 1000, 800)).toEqual({ left: 100, top: 100 });
  });

  it('turns left and up at the window’s edges, as the system’s menus do', () => {
    expect(place({ ...at, x: 900 }, 200, 150, 1000, 800)).toEqual({ left: 700, top: 100 });
    expect(place({ ...at, y: 700, flipY: 700 }, 200, 150, 1000, 800)).toEqual({ left: 100, top: 550 });
  });

  it('under a button, ends at its right edge, and goes above it when there is no room below', () => {
    expect(place({ x: 980, y: 46, flipY: 34, end: true }, 200, 150, 1000, 800)).toEqual({ left: 780, top: 46 });
    expect(place({ x: 500, y: 790, flipY: 760, end: false }, 200, 150, 1000, 800)).toEqual({ left: 500, top: 610 });
  });

  it('never leaves the window', () => {
    expect(place({ ...at, x: 10, y: 10, flipY: 10 }, 300, 900, 200, 800)).toEqual({ left: 4, top: 4 });
  });
});

describe('the app’s menu', () => {
  it('opens on a right-click, at the pointer, with its items, and marks what it belongs to', async () => {
    const { find, box, labels, rightClick } = await mount(actions);
    const event = await rightClick(find('#row'));
    expect(event.defaultPrevented).toBe(true);
    expect(box()?.getAttribute('role')).toBe('menu');
    expect(labels()).toEqual(['Open', 'Locked', 'Verbose', 'Archive']);
    expect(box()?.querySelectorAll('hr').length).toBe(1);
    const buttons = Array.from(box()?.querySelectorAll('button') ?? []);
    expect(buttons.map((button) => button.getAttribute('role'))).toEqual(['menuitem', 'menuitem', 'menuitemcheckbox', 'menuitem']);
    expect(buttons[2]?.getAttribute('aria-checked')).toBe('true');
    expect(buttons[2]?.querySelector('.tick')).not.toBeNull();
    expect(buttons[1]?.disabled).toBe(true);
    expect(buttons[3]?.classList.contains('danger')).toBe(true);
    expect(find('#row').classList.contains('menu-open')).toBe(true);
  });

  it('leaves the browser its own menu on a Shift+right-click, and where there is nothing to offer', async () => {
    const { find, box, rightClick } = await mount(actions);
    expect((await rightClick(find('#row'), { shiftKey: true })).defaultPrevented).toBe(false);
    expect(box()).toBeNull();
    expect((await rightClick(find('#bare'))).defaultPrevented).toBe(false);
    expect(box()).toBeNull();
  });

  it('opens from the keyboard too: Shift+F10 or the menu key, on what has the focus', async () => {
    const { find, box, focused, press } = await mount(actions);
    find('#row').focus();
    await press('F10', { shiftKey: true });
    expect(box()).not.toBeNull();
    expect(focused()).toBe('Open');
    await press('Escape');
    find('#row').focus();
    await press('ContextMenu');
    expect(box()).not.toBeNull();
  });

  it('moves with the arrows, round the ends and past what is off', async () => {
    const { find, focused, press, rightClick } = await mount(actions);
    await rightClick(find('#row'));
    expect(focused()).toBe('Open');
    await press('ArrowDown');
    expect(focused()).toBe('Verbose');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(focused()).toBe('Open');
    await press('ArrowUp');
    expect(focused()).toBe('Archive');
    await press('Home');
    expect(focused()).toBe('Open');
    await press('End');
    expect(focused()).toBe('Archive');
  });

  it('closes on Escape and gives the focus back to what had it', async () => {
    const { find, box, press, rightClick } = await mount(actions);
    find('#row').focus();
    await rightClick(find('#row'));
    expect(document.activeElement).not.toBe(find('#row'));
    await press('Escape');
    expect(box()).toBeNull();
    expect(document.activeElement).toBe(find('#row'));
    expect(find('#row').classList.contains('menu-open')).toBe(false);
  });

  it('runs an item once closed, so that the item can take the focus', async () => {
    let service: ContextMenu | null = null;
    const { find, box, menu, ran, rightClick, fixture } = await mount((ran) => [{ label: 'Rename', run: () => ran.push(service?.shown() === null ? 'closed' : 'open') }]);
    service = menu;
    await rightClick(find('#row'));
    (box()?.querySelector('button') as HTMLButtonElement).click();
    expect(ran).toEqual(['closed']);
    await fixture.whenStable();
    expect(box()).toBeNull();
  });

  it('closes on a press elsewhere, and not on one in it', async () => {
    const { find, box, rightClick, fixture } = await mount(actions);
    await rightClick(find('#row'));
    box()?.querySelector('button')?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    expect(box()).not.toBeNull();
    find('#elsewhere').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    expect(box()).toBeNull();
  });

  it('keeps its keys from the page under it', async () => {
    const { find, press, rightClick } = await mount(actions);
    const reached: string[] = [];
    const listen = (event: KeyboardEvent) => reached.push(event.key);
    document.addEventListener('keydown', listen);
    try {
      await rightClick(find('#row'));
      await press('a');
      await press('Escape');
      expect(reached).toEqual([]);
    } finally {
      document.removeEventListener('keydown', listen);
    }
  });

  it('under a button, closes again on a second click of it', async () => {
    const { find, box, menu, ran, fixture } = await mount(actions);
    const more = find('#more');
    menu.toggle(actions(ran), more);
    await fixture.whenStable();
    expect(box()).not.toBeNull();
    expect(menu.isFrom(more)).toBe(true);
    // The press on the button is the button's: it does not close the menu first, for its click to open it again.
    more.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    expect(box()).not.toBeNull();
    menu.toggle(actions(ran), more);
    await fixture.whenStable();
    expect(box()).toBeNull();
  });

  it('shows an item’s keys only where there is a keyboard', async () => {
    const keyed = (): readonly MenuEntry[] => [{ label: 'Ask about this', keys: 'A', run: () => undefined }];
    const desk = await mount(keyed);
    await desk.rightClick(desk.find('#row'));
    expect(desk.box()?.querySelector('kbd')?.textContent).toBe('A');
    desk.fixture.destroy();
    TestBed.resetTestingModule();
    const phone = await mount(keyed, false);
    await phone.rightClick(phone.find('#row'));
    expect(phone.labels()).toEqual(['Ask about this']);
    expect(phone.box()?.querySelector('kbd')).toBeNull();
  });
});
