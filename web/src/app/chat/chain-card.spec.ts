import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api, type Chain, type ChainAction, type ChainEdit, type ChainStep, type Chat } from '../api';
import { Live } from '../live';
import { Workspace } from '../workspace';
import { briefLine, ChainCard, chainKicker, draftOf, moveStep, progressOf, sameDraft, stepStatus } from './chain-card';

const step = (changes: Partial<ChainStep> = {}): ChainStep => ({
  title: 'Passkeys',
  brief: '## Passkeys\n\nAdd them to sign-in.',
  issue: null,
  state: 'waiting',
  chatId: null,
  workId: null,
  pull: null,
  summary: null,
  checkingSince: null,
  nudges: 0,
  sentBack: 0,
  ...changes,
});

const chainOf = (changes: Partial<Chain> = {}): Chain => ({
  id: 'k1',
  projectId: 'p',
  projectPath: '/dev/shop',
  chatId: 'planner',
  state: 'draft',
  title: 'Milestone 1',
  goal: 'Passkeys for everyone.',
  base: 'release/1',
  reason: null,
  wakeAt: null,
  steps: [step(), step({ title: 'Settings', brief: 'Name them.', issue: 12 }), step({ title: 'Docs', brief: 'Write it up.' })],
  createdAt: 1,
  at: 1,
  ...changes,
});

describe('chain card helpers', () => {
  it('says how a chain stands, and how far it came', () => {
    expect(chainKicker({ state: 'draft' })).toBe('Chain to start');
    expect(chainKicker({ state: 'superseded' })).toBe('Drafted again below');
    expect(progressOf(chainOf({ steps: [step({ state: 'accepted' }), step({ state: 'working' }), step()] }))).toBe('1 of 3 accepted');
  });

  it("says where a step stands: its workflow asking the person needs them, the step a paused chain stopped at says so", () => {
    const idle = { status: 'idle' as const, asks: [] };
    expect(stepStatus(step(), undefined, 'running')).toEqual({ label: 'Waiting', icon: null, tone: 'faint' });
    expect(stepStatus(step({ state: 'working' }), idle, 'running').label).toBe('Working');
    expect(stepStatus(step({ state: 'checking' }), idle, 'running')).toEqual({ label: 'Checks running', icon: 'refresh', tone: 'busy' });
    expect(stepStatus(step({ state: 'working' }), { status: 'busy', asks: ['a1'] }, 'running')).toEqual({ label: 'Needs you', icon: 'alert', tone: 'wait' });
    expect(stepStatus(step({ state: 'working' }), { status: 'waiting', asks: [] }, 'running').label).toBe('Needs you');
    expect(stepStatus(step({ state: 'working' }), idle, 'paused').label).toBe('Paused here');
    expect(stepStatus(step({ state: 'working' }), idle, 'stopped').label).toBe('Left as it was');
    expect(stepStatus(step({ state: 'accepted' }), idle, 'done')).toEqual({ label: 'Accepted', icon: 'check-circle', tone: 'ok' });
    expect(stepStatus(step({ state: 'dropped' }), undefined, 'stopped').label).toBe('Dropped');
  });

  it('moves a step, and leaves the steps as they were where it cannot', () => {
    expect(moveStep(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveStep(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveStep(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveStep(['a', 'b', 'c'], 2, 3)).toEqual(['a', 'b', 'c']);
  });

  it("keeps the person's copy while it says what the chain does", () => {
    const chain = chainOf();
    const draft = draftOf(chain);
    expect(new Set(draft.steps.map((found) => found.key)).size).toBe(3);
    expect(sameDraft(draft, chain)).toBe(true);
    expect(sameDraft({ ...draft, title: 'Other' }, chain)).toBe(false);
    expect(sameDraft({ ...draft, steps: moveStep(draft.steps, 0, 1) }, chain)).toBe(false);
  });

  it("shows a brief's first words on one line", () => {
    expect(briefLine('## Passkeys\n\nAdd them.')).toBe('Passkeys');
    expect(briefLine('\n- first thing\n')).toBe('first thing');
    expect(briefLine('x'.repeat(200))).toHaveLength(120);
  });
});

describe('ChainCard', () => {
  let chain: Chain;
  let edits: ChainEdit[];
  let actions: ChainAction[];
  let chats: Map<string, Chat>;

  beforeEach(() => {
    chain = chainOf();
    edits = [];
    actions = [];
    chats = new Map();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: Workspace, useValue: { chat: (id: string) => chats.get(id) } },
        {
          provide: Api,
          useValue: {
            chain: async () => chain,
            editChain: async (_id: string, edit: ChainEdit) => {
              edits.push(edit);
              chain = { ...chain, ...edit, steps: (edit.steps ?? chain.steps).map((found) => step(found)), at: chain.at + 1 };
              return chain;
            },
            chainAction: async (_id: string, action: ChainAction) => {
              actions.push(action);
              const state = action === 'start' || action === 'resume' ? 'running' : action === 'pause' ? 'paused' : 'stopped';
              chain = { ...chain, state, at: chain.at + 1, steps: chain.steps.map((found, at) => (action === 'start' && at === 0 ? { ...found, state: 'working', chatId: 's1' } : found)) };
              return chain;
            },
          },
        },
      ],
    });
  });

  async function mount() {
    const fixture = TestBed.createComponent(ChainCard);
    fixture.componentRef.setInput('chainId', 'k1');
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };
    await settle();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>('button')].find((found) => found.textContent?.includes(label));
    const titles = () => [...element.querySelectorAll<HTMLInputElement>('[data-field="title"]')].map((input) => input.value);
    return { fixture, element, button, settle, titles };
  }

  it('puts a draft to the person to change: title, goal, steps moved with Alt+arrows and taken out, then saved', async () => {
    const { element, button, settle, titles } = await mount();
    expect(element.querySelector('.kicker')?.textContent).toBe('Chain to start');
    expect(element.querySelector('.facts')?.textContent).toContain('into release/1');
    expect(element.querySelector('.facts')?.textContent).toContain('3 steps');
    expect(titles()).toEqual(['Passkeys', 'Settings', 'Docs']);
    expect(element.querySelector('.issue')?.textContent).toBe('#12');

    const second = element.querySelectorAll<HTMLInputElement>('[data-field="title"]')[1]!;
    second.focus();
    second.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(titles()).toEqual(['Settings', 'Passkeys', 'Docs']);
    expect(edits.at(-1)?.steps?.map((found) => found.title)).toEqual(['Settings', 'Passkeys', 'Docs']);
    // The moved step keeps the focus, in its new place.
    expect(document.activeElement).toBe(element.querySelectorAll('[data-field="title"]')[0]);
    expect(edits.at(-1)?.steps?.[0]?.issue).toBe(12);

    const title = element.querySelector<HTMLInputElement>('[data-chain-title]')!;
    title.value = 'Milestone one';
    title.dispatchEvent(new Event('input'));
    title.dispatchEvent(new Event('change'));
    await settle();
    expect(edits.at(-1)?.title).toBe('Milestone one');

    element.querySelector<HTMLButtonElement>('[aria-label="Take step 3 out"]')!.click();
    await settle();
    expect(titles()).toEqual(['Settings', 'Passkeys']);
    expect(edits.at(-1)?.steps).toHaveLength(2);
    expect(button('Start chain')?.disabled).toBe(false);
  });

  it('starts with what the person typed last, and then follows the chain: its steps, Pause, and Stop that asks first', async () => {
    const { element, button, settle } = await mount();
    const brief = element.querySelectorAll<HTMLTextAreaElement>('[data-field="brief"]')[0]!;
    brief.value = 'Add them, with a fallback.';
    brief.dispatchEvent(new Event('input'));
    button('Start chain')!.click();
    await settle();
    expect(edits.at(-1)?.steps?.[0]?.brief).toBe('Add them, with a fallback.');
    expect(actions).toEqual(['start']);
    expect(element.querySelector('.kicker')?.textContent).toBe('Chain running');
    expect(element.querySelector('[data-chain-title]')).toBeNull();
    const rows = [...element.querySelectorAll('.step')].map((row) => [row.querySelector('.step-title')?.textContent?.trim(), row.querySelector('.state')?.textContent]);
    expect(rows).toEqual([
      ['Passkeys', 'Working'],
      ['Settings', 'Waiting'],
      ['Docs', 'Waiting'],
    ]);
    expect(element.querySelector('a.step-title')?.getAttribute('href')).toBe('/c/s1');
    expect(element.querySelector('.facts')?.textContent).toContain('0 of 3 accepted');

    button('Pause')!.click();
    await settle();
    expect(actions).toEqual(['start', 'pause']);
    expect(element.querySelector('.kicker')?.textContent).toBe('Chain paused');
    expect(element.querySelector('.step .state')?.textContent).toBe('Paused here');

    button('Stop')!.click();
    await settle();
    expect(actions).toEqual(['start', 'pause']);
    expect(element.querySelector('.ask')?.textContent).toContain('The steps not started are dropped');
    button('Stop chain')!.click();
    await settle();
    expect(actions).toEqual(['start', 'pause', 'stop']);
    expect(element.querySelector('.kicker')?.textContent).toBe('Chain stopped');
    expect(button('Resume')).toBeUndefined();
  });

  it('says a step needs the person when its workflow asks, why the chain paused, and when a paused chain goes on', async () => {
    chain = chainOf({ state: 'running', wakeAt: new Date(2026, 11, 16, 14, 5).getTime(), steps: [step({ state: 'accepted', pull: { number: 7, url: 'https://github.com/acme/shop/pull/7', title: 'x' } }), step({ state: 'working', chatId: 's2' })] });
    chats.set('s2', { id: 's2', status: 'waiting', asks: ['a1'] } as Chat);
    const { element, fixture, settle } = await mount();
    expect([...element.querySelectorAll('.step .state')].map((found) => found.textContent)).toEqual(['Accepted', 'Needs you']);
    expect(element.querySelector('.step .pull')?.textContent).toBe('#7');
    expect(element.querySelector('.facts')?.textContent).toContain('Goes on at 14:05');
    TestBed.inject(Live).rememberChain({ ...chain, state: 'paused', reason: 'Step 2 is blocked: The brief wants SQLite.', at: 5 });
    fixture.detectChanges();
    await settle();
    expect(element.querySelector('.warn')?.textContent).toContain('The brief wants SQLite.');
    expect(element.querySelector('.facts')?.textContent).not.toContain('Goes on at');
  });

  it('says a draft drafted again is below, with nothing to do', async () => {
    chain = chainOf({ state: 'superseded' });
    const { element, button } = await mount();
    expect(element.querySelector('.kicker')?.textContent).toBe('Drafted again below');
    expect(element.querySelector('.steps')).toBeNull();
    expect(button('Start chain')).toBeUndefined();
  });
});
