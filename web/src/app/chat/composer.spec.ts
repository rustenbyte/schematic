import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Api } from '../api';
import { Layout } from '../layout';
import { Composer } from './composer';

async function mount(mode: string | null) {
  // Another file's tests may have left a draft for this chat: the box starts empty here.
  localStorage.clear();
  TestBed.configureTestingModule({
    imports: [Composer],
    providers: [
      { provide: Api, useValue: { commands: async () => [] } },
      { provide: Layout, useValue: { desktop: signal(true), wide: signal(true) } },
    ],
  });
  const fixture = TestBed.createComponent(Composer);
  fixture.componentRef.setInput('chatId', 'c');
  fixture.componentRef.setInput('mode', mode);
  let cycled = 0;
  fixture.componentInstance.cycleMode.subscribe(() => cycled++);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  return { fixture, element, cycled: () => cycled };
}

describe('Composer', () => {
  it('Shift+Tab in the box asks for the next permission mode, and keeps the focus there', async () => {
    const { element, cycled } = await mount('default');
    const area = element.querySelector('textarea') as HTMLTextAreaElement;
    const press = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    area.dispatchEvent(press);
    expect(cycled()).toBe(1);
    expect(press.defaultPrevented).toBe(true);
    // A plain Tab still moves on.
    const tab = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    area.dispatchEvent(tab);
    expect(cycled()).toBe(1);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('shows the mode as the terminal footer does, and steps it on a click', async () => {
    const { element, fixture, cycled } = await mount('plan');
    const line = element.querySelector('button.mode') as HTMLButtonElement;
    expect(line.dataset['mode']).toBe('plan');
    expect(line.querySelector('.on')?.textContent).toBe('⏸\uFE0E plan mode on');
    expect(line.querySelector('.hint')?.textContent).toBe(' (shift+tab to cycle)');
    line.click();
    expect(cycled()).toBe(1);
    // Manual mode is the one the terminal shows without the hint.
    fixture.componentRef.setInput('mode', 'default');
    await fixture.whenStable();
    expect(element.querySelector('button.mode .on')?.textContent).toBe('⏸\uFE0E manual mode on');
    expect(element.querySelector('button.mode .hint')).toBeNull();
    fixture.componentRef.setInput('mode', 'acceptEdits');
    await fixture.whenStable();
    expect(element.querySelector('button.mode .on')?.textContent).toBe('⏵⏵ accept edits on');
  });

  it('shows no mode before claude has said its mode', async () => {
    const { element } = await mount(null);
    expect(element.querySelector('button.mode')).toBeNull();
  });
});
