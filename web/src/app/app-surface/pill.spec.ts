import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Layout } from '../layout';
import { AT_FIRST, keptPlace, Pill, pillKey, pillPlace, readKept } from './pill';

const room = { width: 1440, height: 900 };
const pill = { width: 280, height: 40 };

describe('where the pill goes', () => {
  it('starts at the foot, in the middle', () => {
    expect(pillPlace(AT_FIRST, room, pill)).toEqual({ left: 580, top: 848 });
  });

  it('stays in the window at any size, and in its corner', () => {
    const corner = keptPlace(5000, -5000, room, pill);
    expect(corner).toEqual({ x: 1, y: 0 });
    expect(pillPlace(corner, room, pill)).toEqual({ left: 1148, top: 12 });
    expect(pillPlace(corner, { width: 1000, height: 600 }, pill)).toEqual({ left: 708, top: 12 });
    // A pill grown wider by Mark up's tools too.
    expect(pillPlace(corner, room, { width: 600, height: 40 })).toEqual({ left: 828, top: 12 });
  });

  it('gives back the place it was let go at', () => {
    expect(pillPlace(keptPlace(300, 500, room, pill), room, pill)).toEqual({ left: 300, top: 500 });
  });

  it('moves clear of the dock, only where it is in its way', () => {
    expect(pillPlace({ x: 1, y: 1 }, room, pill, 440)).toEqual({ left: 708, top: 848 });
    expect(pillPlace({ x: 0, y: 1 }, room, pill, 440)).toEqual({ left: 12, top: 848 });
  });

  it('is read back checked', () => {
    expect(readKept('{"x":0.25,"y":7}')).toEqual({ x: 0.25, y: 1 });
    for (const wrong of [null, '', 'null', '{"x":"a"}', '{"x":0.5}']) expect(readKept(wrong)).toEqual(AT_FIRST);
  });
});

describe('the pill', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.replaceChildren();
  });

  async function mount() {
    TestBed.configureTestingModule({ providers: [{ provide: Layout, useValue: { bare: signal(false) } }] });
    const button = document.createElement('button');
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    const fixture = TestBed.createComponent(Pill, {});
    fixture.componentRef.setInput('projectId', 'p1');
    document.body.append(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    const box = (fixture.nativeElement as HTMLElement).querySelector('.pill') as HTMLElement;
    box.append(button);
    const inner = fixture.componentInstance as unknown as { room: { set: (size: typeof room) => void }; size: { set: (size: typeof pill) => void } };
    inner.room.set(room);
    inner.size.set(pill);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    /** A pointer on the button, or off the pill, on its layer over the app. */
    const point = (type: string, x: number, y: number, on: HTMLElement = button, buttons = type === 'pointerup' ? 0 : 1) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      on.dispatchEvent(event);
      fixture.detectChanges();
    };
    return { host, box, button, clicked, point };
  }

  it('is dragged by its buttons without pressing them, and keeps its place for the project', async () => {
    const { box, button, clicked, point } = await mount();
    expect([box.style.left, box.style.top]).toEqual(['580px', '848px']);
    point('pointerdown', 600, 860);
    point('pointermove', 320, 512);
    point('pointerup', 320, 512);
    button.click();
    expect(clicked).not.toHaveBeenCalled();
    expect([box.style.left, box.style.top]).toEqual(['300px', '500px']);
    expect(pillPlace(readKept(localStorage.getItem(pillKey('p1'))), room, pill)).toEqual({ left: 300, top: 500 });

    vi.runAllTimers();
    button.click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('is dragged by a pointer off it at once, over the app, which its layer keeps from taking it only while it is held', async () => {
    const { host, box, point } = await mount();
    expect(host.classList.contains('pressed')).toBe(false);
    point('pointerdown', 600, 860);
    expect(host.classList.contains('pressed')).toBe(true);
    point('pointermove', 100, 100, host);
    expect([box.style.left, box.style.top]).toEqual(['80px', '88px']);
    // Let go where nothing told of it: the next move, with no button down, is not a drag.
    point('pointermove', 900, 700, host, 0);
    expect(host.classList.contains('pressed')).toBe(false);
    expect([box.style.left, box.style.top]).toEqual(['80px', '88px']);
  });

  it('is clicked, not dragged, by a hand that shakes a little', async () => {
    const { button, clicked, point } = await mount();
    point('pointerdown', 600, 860);
    point('pointermove', 603, 862);
    point('pointerup', 603, 862);
    button.click();
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(pillKey('p1'))).toBeNull();
  });
});
