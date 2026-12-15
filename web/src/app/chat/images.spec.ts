import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api } from '../api';
import type { Item } from '../chat-model';
import { ToolRow } from './tool-row';

type ToolItem = Extract<Item, { kind: 'tool' }>;

const shot = (id: string, width = 1280, height = 800) => ({ id, type: 'image/png', width, height });

async function mount(item: ToolItem) {
  TestBed.configureTestingModule({ imports: [ToolRow], providers: [{ provide: Api, useValue: { imageUrl: (id: string) => `/api/images/${id}` } }] });
  const fixture = TestBed.createComponent(ToolRow);
  fixture.componentRef.setInput('item', item);
  await fixture.whenStable();
  return fixture;
}

describe('a tool row with pictures', () => {
  beforeEach(() => {
    // jsdom has dialogs without their methods.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  it('opens by itself to the screenshot, sized before it loads, with no "(no output)"', async () => {
    const fixture = await mount({
      kind: 'tool',
      key: 'tool:r',
      id: 'r',
      tool: 'Read',
      input: { file_path: '/tmp/shots/home.png' },
      result: { ok: true, text: '', images: [shot('abc')] },
      agent: false,
    });
    const element = fixture.nativeElement as HTMLElement;
    const img = element.querySelector<HTMLImageElement>('.thumb img');
    expect(img?.getAttribute('src')).toBe('/api/images/abc');
    expect(img?.getAttribute('alt')).toBe('home.png');
    expect([img?.getAttribute('width'), img?.getAttribute('height')]).toEqual(['1280', '800']);
    expect(img?.style.width).toBe('576px'); // 360 high at most
    expect(element.textContent).not.toContain('(no output)');
  });

  it('shows several side by side, with the text the tool said, and one opens full size', async () => {
    const fixture = await mount({
      kind: 'tool',
      key: 'tool:s',
      id: 's',
      tool: 'mcp__browser__screenshot',
      input: {},
      result: { ok: true, text: 'Captured 2 screenshots', images: [shot('one'), shot('two', 390, 844)] },
      agent: false,
    });
    const element = fixture.nativeElement as HTMLElement;
    const thumbs = element.querySelectorAll<HTMLButtonElement>('.thumb');
    expect(thumbs).toHaveLength(2);
    expect(thumbs[1]?.querySelector('img')?.style.width).toBe('83px'); // a phone screenshot, 180 high
    expect(element.querySelector('.out')?.textContent).toBe('Captured 2 screenshots');

    thumbs[1]?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.hasAttribute('open')).toBe(true);
    expect(dialog?.querySelector('img')?.getAttribute('src')).toBe('/api/images/two');
    expect(dialog?.textContent).toContain('2 / 2');
    dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await fixture.whenStable();
    expect(element.querySelector('dialog img')?.getAttribute('src')).toBe('/api/images/one');
    (element.querySelector('dialog .close') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(element.querySelector('dialog')).toBeNull();
  });

  it('stays a closed line for a tool without pictures', async () => {
    const fixture = await mount({ kind: 'tool', key: 'tool:b', id: 'b', tool: 'Bash', input: { command: 'ls' }, result: { ok: true, text: 'a' }, agent: false });
    expect((fixture.nativeElement as HTMLElement).querySelector('.body')).toBeNull();
  });
});
