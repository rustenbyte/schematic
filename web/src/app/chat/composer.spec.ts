import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Api } from '../api';
import { Layout } from '../layout';
import { Composer } from './composer';

async function mount(mode: string | null) {
  // The box opens with the chat's draft: one that another file's test left for this chat would be typed here already.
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

  it('sends the queue now from its first row, or by Enter in an empty box, while Claude works', async () => {
    const { element, fixture } = await mount(null);
    let now = 0;
    const sent: string[] = [];
    fixture.componentInstance.sendNow.subscribe(() => now++);
    fixture.componentInstance.send.subscribe((text) => sent.push(text));
    const area = element.querySelector('textarea') as HTMLTextAreaElement;
    const enter = () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    fixture.componentRef.setInput('queue', ['look at the toolbar instead']);
    await fixture.whenStable();
    // Claude is not at work: nothing to send now, and an empty Enter does nothing.
    expect(element.querySelector('button.now')).toBeNull();
    enter();
    expect(now).toBe(0);
    fixture.componentRef.setInput('busy', true);
    await fixture.whenStable();
    expect(element.querySelector('button.now')?.textContent?.trim()).toBe('Send now');
    enter();
    expect(now).toBe(1);
    // Several queued: one button, on the first, for them all.
    fixture.componentRef.setInput('queue', ['look at the toolbar instead', 'the one on the map']);
    await fixture.whenStable();
    const buttons = element.querySelectorAll<HTMLButtonElement>('button.now');
    expect(buttons.length).toBe(1);
    expect(buttons[0]?.textContent?.trim()).toBe('Send all now');
    buttons[0]?.click();
    expect(now).toBe(2);
    // A slash command keeps a turn of its own: only what comes before it goes now, and with it first, nothing does.
    fixture.componentRef.setInput('queue', ['look at the toolbar instead', 'the one on the map', '/compact']);
    await fixture.whenStable();
    expect(element.querySelector('button.now')?.textContent?.trim()).toBe('Send 2 now');
    fixture.componentRef.setInput('queue', ['/compact', 'the one on the map']);
    await fixture.whenStable();
    expect(element.querySelector('button.now')).toBeNull();
    enter();
    expect(now).toBe(2);
    // Something in the box: Enter queues it, as before.
    area.value = 'and the footer';
    area.dispatchEvent(new Event('input'));
    enter();
    expect(sent).toEqual(['and the footer']);
    expect(now).toBe(2);
  });
});
