import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type AppShow, type AppView, type Shown } from '../api';
import { ContextMenuHost, MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Sight } from '../workbench/sight';
import { Workspace } from '../workspace';
import { AppPage } from './app-page';

const show: AppShow = {
  chatId: 'c1',
  path: null,
  selector: 'button.pay',
  note: 'The button moves',
  options: [
    { label: 'Right', css: '.bar { justify-content: flex-end }', component: null },
    { label: 'Wide', css: '.pay { width: 100% }', component: null },
  ],
  at: 7,
};
const view: AppView = { chatId: 'c1', workdir: '/w/c1', servers: [], error: 'No launch file', print: null, unconfirmed: null, run: null };

/**
 * The App view with what Claude showed on it. The workbench's frame, the docked chat and the dock's tabs are left
 * out: only the card and its options are looked at, with the app's one menu drawn beside them.
 */
async function mount(send: () => Promise<unknown> = () => Promise.resolve({})) {
  const api = { app: vi.fn(() => Promise.resolve(view)), send: vi.fn(send) };
  const shown = signal<Shown | null>(null);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: Api, useValue: api },
      { provide: Live, useValue: { apps: signal(new Map()), shown } },
      { provide: Workspace, useValue: { project: () => ({ id: 'p1', name: 'Shop', path: '/p/shop' }), chat: () => ({ id: 'c1', title: 'Cart' }), sending: vi.fn() } },
      { provide: Sight, useValue: { publish: vi.fn() } },
      { provide: Layout, useValue: { wide: signal(true), desktop: signal(true) } },
    ],
  });
  TestBed.overrideComponent(AppPage, { set: { imports: [Icon, MenuTrigger], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const fixture = TestBed.createComponent(AppPage);
  fixture.componentRef.setInput('projectId', 'p1');
  fixture.componentRef.setInput('chatId', 'c1');
  const host = TestBed.createComponent(ContextMenuHost);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element, host.nativeElement as HTMLElement);
  await fixture.whenStable();
  shown.set({ projectPath: '/p/shop', surface: 'app', show });
  await fixture.whenStable();

  const stable = async () => {
    await fixture.whenStable();
    await host.whenStable();
  };
  const box = () => (host.nativeElement as HTMLElement).querySelector<HTMLElement>('.context-menu');
  const items = () => Array.from(box()?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  const labels = () => items().map((item) => item.querySelector('.label')?.textContent);
  const rightClick = async (target: Element) => {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
    await stable();
  };
  const choose = async (label: string) => {
    items()
      .find((item) => item.querySelector('.label')?.textContent === label)!
      .click();
    await stable();
  };
  const card = () => element.querySelector<HTMLElement>('.pointer')!;
  const option = (index: number) => element.querySelectorAll<HTMLButtonElement>('.options .seg button')[index]!;
  return { fixture, api, page: fixture.componentInstance, rightClick, choose, labels, items, card, option, stable };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('what Claude showed on the app', () => {
  it('has a menu to like it, dislike it or comment on it, and the same for the option tried', async () => {
    const { rightClick, labels, card } = await mount();
    expect(card().textContent).toContain('The button moves');
    await rightClick(card().querySelector('.pointer-note')!);
    expect(labels()).toEqual(['Like', 'Dislike', 'Comment…', 'Like option A', 'Dislike option A', 'Comment on option A…', 'Clear']);
  });

  it('tells the workflow’s chat of a like at once, says so on the card, and does not tell it twice', async () => {
    const { rightClick, choose, items, card, api } = await mount();
    await rightClick(card());
    await choose('Like');
    expect(api.send).toHaveBeenCalledExactlyOnceWith('c1', 'I like what you showed on the app (“The button moves”, button.pay).');
    expect(card().querySelector('.pointer-from')?.textContent?.replace(/\s+/g, ' ')).toContain('You liked it');
    expect(card().querySelector('.reacted.like')).not.toBeNull();

    await rightClick(card());
    expect(items()[0]?.getAttribute('aria-checked')).toBe('true');
    await choose('Like');
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('gives each option a menu of its own, and marks the option the person disliked', async () => {
    const { rightClick, choose, labels, option, api } = await mount();
    await rightClick(option(1));
    expect(labels()).toEqual(['Like option B', 'Dislike option B', 'Comment on option B…', 'Build option B']);
    await choose('Dislike option B');
    expect(api.send).toHaveBeenCalledExactlyOnceWith('c1', 'I don’t like option B (“Wide”) of what you showed on the app.');
    expect(option(1).querySelector('.reacted.dislike')).not.toBeNull();
    expect(option(1).textContent).toContain('you disliked it');
    expect(option(0).querySelector('.reacted')).toBeNull();
  });

  it('says on the card when a like did not reach Claude, and takes it back', async () => {
    const { rightClick, choose, card } = await mount(() => Promise.reject(new Error('The hub could not be reached')));
    await rightClick(card());
    await choose('Like');
    expect(card().querySelector('.pointer-fault')?.textContent).toBe('The like did not reach Claude: The hub could not be reached');
    expect(card().querySelector('.reacted')).toBeNull();
  });

  it('puts what a comment is about into the box of the workflow’s chat', async () => {
    const { rightClick, choose, card, option, page, api } = await mount();
    const draft = vi.spyOn(page as unknown as { draft: (text: string) => void }, 'draft').mockImplementation(() => undefined);
    await rightClick(card());
    await choose('Comment…');
    expect(draft).toHaveBeenLastCalledWith('About what you showed on the app (“The button moves”, button.pay):');
    await rightClick(option(1));
    await choose('Comment on option B…');
    expect(draft).toHaveBeenLastCalledWith('About option B (“Wide”) of what you showed on the app:');
    expect(api.send).not.toHaveBeenCalled();
  });
});
