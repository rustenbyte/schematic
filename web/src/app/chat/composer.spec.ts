import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { Router } from '@angular/router';
import { Api, type Command } from '../api';
import { Layout } from '../layout';
import { Composer } from './composer';

async function mount(mode: string | null, commands: Command[] = []) {
  TestBed.configureTestingModule({
    imports: [Composer],
    providers: [
      { provide: Api, useValue: { commands: async () => commands } },
      { provide: Layout, useValue: { desktop: signal(true), wide: signal(true) } },
    ],
  });
  // A draft another spec left for this chat would be in the box: its specs share the storage.
  localStorage.clear();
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

  it('fits its height to the text at once, back to one line when a long message is sent', async () => {
    const { element, fixture } = await mount('default');
    const area = element.querySelector('textarea') as HTMLTextAreaElement;
    // jsdom lays nothing out: a line is 24 high here.
    Object.defineProperty(area, 'scrollHeight', { get: () => area.value.split('\n').length * 24 });
    area.value = 'one\ntwo\nthree';
    area.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(area.style.height).toBe('72px');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await fixture.whenStable();
    expect(area.value).toBe('');
    expect(area.style.height).toBe('24px');
  });

  it('lists skills with the hub’s lines in its order, and last the way to the Skills page', async () => {
    const { element, fixture } = await mount('default', [
      { name: 'code-review', description: 'Review the current diff…', when: 'You want bugs found.', group: 'check' },
      { name: 'model', description: 'Switch model (currently Opus)', when: 'Switches the model.', group: 'other' },
      { name: 'theme', description: 'Change the theme' },
    ]);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const area = element.querySelector('textarea') as HTMLTextAreaElement;
    const type = async (text: string) => {
      area.value = text;
      area.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      return [...element.querySelectorAll('.suggest li')].map((row) => [row.querySelector('.cmd')?.textContent, row.querySelector('.desc')?.textContent]);
    };
    const all = await type('/');
    expect(all[0]).toEqual(['/code-review', 'You want bugs found.']);
    // /model is the hub's own here: it says what it does here.
    expect(all[1]?.[1]).toContain("This chat's model");
    expect(all[2]).toEqual(['/theme', 'Change the theme']);
    expect(all.at(-1)?.[0]).toBe('What to use when');
    // What names no command, a path say, lists nothing.
    expect(await type('/nothing-like-it')).toEqual([]);
    await type('/');
    // One up from the first is the last: Enter goes to the page, and leaves the box empty.
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith(['/skills']);
    expect(localStorage.length).toBe(0);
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
    fixture.componentInstance.send.subscribe((message) => sent.push(message.text));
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
