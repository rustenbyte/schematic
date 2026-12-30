import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Api, type Command } from '../api';
import { Layout } from '../layout';
import { Composer, engineOf } from './composer';

async function mount(commands: Command[] = []) {
  TestBed.configureTestingModule({
    imports: [Composer],
    providers: [
      { provide: Api, useValue: { commands: async () => commands } },
      { provide: Layout, useValue: { desktop: signal(true), wide: signal(true) } },
    ],
  });
  localStorage.clear();
  const fixture = TestBed.createComponent(Composer);
  fixture.componentRef.setInput('chatId', 'c');
  const sent: string[] = [];
  fixture.componentInstance.send.subscribe((message) => sent.push(message.text));
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const area = element.querySelector('textarea') as HTMLTextAreaElement;
  const type = async (text: string) => {
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const press = async (key: string) => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    await fixture.whenStable();
  };
  const listed = () => [...element.querySelectorAll('.suggest li')].map((item) => item.querySelector('.cmd')?.textContent?.trim());
  return { fixture, element, area, sent, type, press, listed };
}

const MODELS = ['opus', 'claude-opus-5-6', 'sonnet', 'claude-sonnet-5-6', 'haiku', 'claude-haiku-5-5', 'fable', 'claude-fable-5-2', 'default', 'auto'];

describe('Composer: /model and /effort', () => {
  it('lists them before claude has said its commands, as this chat’s own', async () => {
    const { type, listed, element } = await mount();
    await type('/');
    expect(listed()).toEqual(['/model', '/effort', 'What to use when']);
    expect(element.querySelector('.suggest li .desc')?.textContent).toContain("This chat's model");
  });

  it('keeps claude’s place for them but with what they do here, and still hides /login', async () => {
    const { type, listed, element } = await mount([
      { name: 'clear', description: 'Clear the conversation' },
      { name: 'model', description: 'Set the AI model for Claude Code' },
      { name: 'login', description: 'Sign in' },
    ]);
    await type('/');
    await new Promise((resolve) => setTimeout(resolve));
    await type('/');
    expect(listed()).toEqual(['/clear', '/model', '/effort', 'What to use when']);
    expect(element.querySelectorAll('.suggest li .desc')[1]?.textContent).toContain("This chat's model");
  });

  it('Tab on /model goes on to its values; Enter picks one, and the next Enter sends it', async () => {
    const { type, press, listed, area, sent } = await mount();
    await type('/mo');
    await press('Tab');
    expect(area.value).toBe('/model ');
    expect(listed()).toEqual(MODELS);
    await type('/model so');
    await press('Enter');
    expect(area.value).toBe('/model sonnet');
    expect(sent).toEqual([]);
    await press('Enter');
    expect(sent).toEqual(['/model sonnet']);
  });

  it('offers each family’s newest version in full, found by its name with or without claude-', async () => {
    const { type, press, listed, area } = await mount();
    await type('/model op');
    expect(listed()).toEqual(['opus', 'claude-opus-5-6']);
    await type('/model claude-s');
    expect(listed()).toEqual(['claude-sonnet-5-6']);
    await press('Enter');
    expect(area.value).toBe('/model claude-sonnet-5-6');
  });

  it('a value typed out in full is sent on the first Enter', async () => {
    const { type, press, sent } = await mount();
    await type('/effort max');
    await press('Enter');
    expect(sent).toEqual(['/effort max']);
  });

  it('insert() puts a command in the box with its values open', async () => {
    const { fixture, listed, area } = await mount();
    fixture.componentInstance.insert('/effort ');
    await fixture.whenStable();
    expect(area.value).toBe('/effort ');
    expect(listed()).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'default', 'auto']);
  });
});

describe('Composer: what the chat runs on', () => {
  it('says the model and effort at the end of the line under the box, beside the mode', async () => {
    const { fixture, element } = await mount();
    fixture.componentRef.setInput('mode', 'plan');
    fixture.componentRef.setInput('engine', { model: 'Opus 5.5', effort: 'high', own: true, title: 'Set for this chat' });
    await fixture.whenStable();
    const line = element.querySelector('.foot .line');
    expect(line?.querySelector('.mode')?.textContent).toContain('plan mode on');
    expect(line?.querySelector('.engine')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Opus 5.5 · high');
  });

  it('is chosen by the first message where the chat has it so, until it is', () => {
    const chat = { auto: true, model: null, effort: null, queue: [] as string[], reported: { model: 'claude-opus-5-6' } };
    expect(engineOf(chat).model).toBe('Model: auto');
    expect(engineOf({ ...chat, queue: ['Make the footer say 2027'] }).model).toBe('Choosing the model…');
    expect(engineOf({ ...chat, auto: false, model: 'sonnet', effort: 'medium', reported: {} })).toMatchObject({ model: 'Sonnet', effort: 'medium', own: true });
    expect(engineOf({ ...chat, auto: false })).toMatchObject({ model: 'Opus 5.6', effort: null, own: false });
  });

  it('says the branch under it, on the line of the keys', async () => {
    const { fixture, element } = await mount();
    fixture.componentRef.setInput('engine', { model: 'Opus 5.5', effort: null, own: false, title: 'Your defaults' });
    fixture.componentRef.setInput('branch', 'chat/fix-the-header');
    await fixture.whenStable();
    const lines = element.querySelectorAll('.foot .line');
    expect(lines[0]?.querySelector('.engine')).not.toBeNull();
    expect(lines[1]?.querySelector('.tips')).not.toBeNull();
    expect(lines[1]?.querySelector('.branch')?.textContent?.trim()).toBe('chat/fix-the-header');
  });

  it('a click on it asks for its menu, and leaves what is typed', async () => {
    const { fixture, element, area, type } = await mount();
    await type('Make the footer say 2027');
    fixture.componentRef.setInput('engine', { model: 'Default model', effort: null, own: false, title: 'Your defaults' });
    await fixture.whenStable();
    const asked: HTMLElement[] = [];
    fixture.componentInstance.pickEngine.subscribe((button) => asked.push(button));
    const button = element.querySelector('.engine') as HTMLButtonElement;
    button.click();
    await fixture.whenStable();
    expect(asked).toEqual([button]);
    expect(area.value).toBe('Make the footer say 2027');
  });
});
