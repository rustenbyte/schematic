import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mark } from '../../overlay/overlay';
import { MarksList } from './marks-list';
import { Markup } from './marks';

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

const circle: Mark = {
  id: 'm1',
  n: 1,
  kind: 'draw',
  note: 'why is the underline so weird?',
  targets: [],
  changes: { text: null, style: {}, move: null },
  anchor: 'a',
  points: [0, 0],
  box: null,
  shape: 'circle',
  path: '/',
};

async function mount(canPicture: boolean, touch = false) {
  const markup = new Markup();
  markup.load('c1');
  markup.add(circle);
  const fixture = TestBed.createComponent(MarksList);
  fixture.componentRef.setInput('markup', markup);
  fixture.componentRef.setInput('canPicture', canPicture);
  fixture.componentRef.setInput('touch', touch);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await fixture.whenStable();
  return { fixture, markup, element };
}

/** A paste of `files` on `target`, as the browser makes it (jsdom has no ClipboardEvent with data). */
function paste(target: Element, files: File[]): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, items: [] } });
  target.dispatchEvent(event);
  return event;
}

const png = () => new File([new Uint8Array([1, 2, 3])], 'Screenshot.png', { type: 'image/png' });
const settle = () => new Promise((done) => setTimeout(done, 20));

describe('the Marks tab where the browser takes no picture of the page', () => {
  it('says a drawing goes in words, and takes a screenshot pasted into its box', async () => {
    const { fixture, markup, element } = await mount(false);
    expect(element.querySelector('.shot-drop')?.textContent).toContain('This browser takes no picture of the page: your drawing goes in words.');
    const box = element.querySelector<HTMLElement>('.paste')!;
    expect(box.getAttribute('contenteditable')).toBe('true');
    const event = paste(box, [png()]);
    expect(event.defaultPrevented).toBe(true);
    // The picture is read first, which takes as long as it takes.
    await vi.waitFor(() => expect(markup.screenshot()?.name).toBe('Screenshot.png'));
    await fixture.whenStable();
    expect(element.querySelector<HTMLImageElement>('.shot img')?.src.startsWith('data:image/png;base64,')).toBe(true);
    expect(element.querySelector('.shot')?.textContent).toContain('Your screenshot goes with this mark');

    element.querySelector<HTMLButtonElement>('.shot .icon-btn')!.click();
    await fixture.whenStable();
    expect(markup.screenshot()).toBeNull();
    expect(element.querySelector('.paste')).not.toBeNull();
  });

  it('leaves a paste into another field alone, and says so when the box gets no picture', async () => {
    const { fixture, markup, element } = await mount(false);
    const field = document.createElement('textarea');
    document.body.append(field);
    expect(paste(field, [png()]).defaultPrevented).toBe(false);
    await settle();
    expect(markup.screenshot()).toBeNull();

    expect(paste(element.querySelector('.paste')!, []).defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(element.querySelector('.fault')?.textContent).toContain('copy a part of the screen first');
  });

  it('offers a picked screenshot on a phone, where there is no paste box', async () => {
    const { element } = await mount(false, true);
    expect(element.querySelector('.paste')).toBeNull();
    expect(element.querySelector('.shot-drop button')?.textContent?.trim()).toBe('Add a screenshot');
  });
});

describe('the Marks tab where the browser takes the picture itself', () => {
  it('has its camera, and no box for a screenshot', async () => {
    const { markup, element } = await mount(true);
    expect(element.querySelector('[aria-label="With a picture"]')).not.toBeNull();
    expect(element.querySelector('.shot-drop')).toBeNull();
    paste(document.body, [png()]);
    await settle();
    expect(markup.screenshot()).toBeNull();
  });
});
