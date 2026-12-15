import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { OverlaySelection } from '../../overlay/overlay';
import { AppElement } from './element';

const selection: OverlaySelection = {
  tag: 'button',
  id: 'pay',
  classes: ['btn'],
  text: 'Pay now',
  selector: '#pay',
  box: { x: 10, y: 20, width: 120, height: 32 },
  viewport: { width: 1280, height: 800 },
  styles: {},
  parent: {},
  html: '',
  components: [],
};

async function mount(picked: OverlaySelection | null, touch: boolean): Promise<HTMLElement> {
  const fixture = TestBed.createComponent(AppElement);
  fixture.componentRef.setInput('selection', picked);
  fixture.componentRef.setInput('touch', touch);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('the element selected in the app', () => {
  it('with a keyboard: Alt+click selects, and A asks', async () => {
    const empty = await mount(null, false);
    expect(empty.textContent).toContain('Alt+click');
    expect(empty.querySelector('kbd')?.textContent).toBe('A');
    const picked = await mount(selection, false);
    expect(picked.querySelector('button.btn:last-of-type kbd')?.textContent).toBe('A');
  });

  it('on a phone: no keys, only the button to tap', async () => {
    const empty = await mount(null, true);
    expect(empty.textContent).toContain('Turn on Select');
    expect(empty.textContent).toContain('Ask about it asks');
    expect(empty.querySelector('kbd')).toBeNull();
    const picked = await mount(selection, true);
    expect(picked.querySelector('kbd')).toBeNull();
    expect(Array.from(picked.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Ask about it')).toBe(true);
  });
});
