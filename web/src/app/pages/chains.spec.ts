import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chain, type ChainStep } from '../api';
import { ContextMenu, type MenuItem } from '../context-menu';
import { Chains, headOf, progressOf, stepStatus } from './chains';

const step = (changes: Partial<ChainStep> = {}): ChainStep => ({ title: '', brief: 'Do it.', after: [], chatId: null, accepted: null, reason: null, state: 'waiting', ...changes });

const chain = (changes: Partial<Chain> = {}): Chain => ({
  id: 'k1',
  projectId: 'p',
  chatId: 'planner',
  title: 'Milestone 1',
  goal: 'Passkeys for the shop.',
  base: 'release/1',
  state: 'draft',
  steps: [step({ title: 'Passkeys', brief: 'Add passkeys.' }), step({ title: 'Settings', brief: 'Name them.', after: [1] })],
  atOnce: 3,
  archived: false,
  at: 1,
  ...changes,
});

describe('a chain’s words', () => {
  it('says each step’s state, and how far the chain came', () => {
    expect(stepStatus({ state: 'accepted', accepted: { pull: 7, summary: '' } }).label).toBe('Accepted #7');
    expect(stepStatus({ state: 'asking', accepted: null })).toEqual({ label: 'Needs you', dot: 'waiting' });
    expect(stepStatus({ state: 'presented', accepted: null }).label).toBe('Waiting on its checks');
    expect(stepStatus({ state: 'due', accepted: null })).toEqual({ label: 'Accepted in about a minute', dot: 'busy' });
    expect(stepStatus({ state: 'working', accepted: null }, 'paused')).toEqual({ label: 'Paused', dot: 'waiting' });
    expect(stepStatus({ state: 'paused', accepted: null })).toEqual({ label: 'Paused here', dot: 'waiting' });
    expect(stepStatus({ state: 'waiting', accepted: null }, 'running', [2, 3]).label).toBe('After 2 and 3');
    expect(stepStatus({ state: 'waiting', accepted: null }, 'running').label).toBe('Next');
    expect(stepStatus({ state: 'working', accepted: null }, 'stopped').label).toBe('Left to its workflow');
    const running = chain({ state: 'running' });
    running.steps[0] = { ...running.steps[0]!, state: 'accepted', accepted: { pull: 7, summary: '' } };
    expect(progressOf(running)).toBe('1 of 2');
    running.steps[1] = { ...running.steps[1]!, state: 'paused' };
    expect(headOf(running)).toBe('1 of 2 · 1 needs you');
    expect(headOf({ ...running, state: 'paused' })).toBe('1 of 2');
  });
});

describe('the chains in a project’s Workflows', () => {
  let listed: Chain[];
  let calls: unknown[][];

  beforeEach(() => {
    calls = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: Api,
          useValue: {
            chains: async (_id: string, archived = false) => listed.filter((found) => found.archived === archived),
            editChain: async (id: string, patch: Partial<Chain>) => {
              calls.push(['edit', id, patch]);
              return { ...chain(), ...patch };
            },
            chainAction: async (id: string, action: string) => {
              calls.push([action, id]);
              if (action === 'archive' || action === 'restore') return { ...listed.find((found) => found.id === id)!, archived: action === 'archive' };
              return chain({ state: action === 'start' ? 'running' : action === 'pause' ? 'paused' : action === 'discard' ? 'draft' : 'stopped' });
            },
          },
        },
      ],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function mount(archived = false) {
    const fixture = TestBed.createComponent(Chains);
    fixture.componentRef.setInput('projectId', 'p');
    fixture.componentRef.setInput('archived', archived);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...element.querySelectorAll('button')].find((found) => found.textContent?.trim() === label || found.getAttribute('aria-label') === label) as HTMLButtonElement;
    const click = async (label: string) => {
      button(label).click();
      await fixture.whenStable();
    };
    /** Opens the chain's ⋯ menu: its items, and running one. */
    const more = () => {
      (element.querySelector('.top .icon-btn') as HTMLButtonElement).click();
      return (TestBed.inject(ContextMenu).shown()?.items ?? []).filter((entry): entry is MenuItem => entry !== 'separator');
    };
    const choose = async (label: string) => {
      more().find((item) => item.label === label)!.run();
      TestBed.inject(ContextMenu).close();
      await fixture.whenStable();
    };
    return { fixture, element, button, click, more, choose };
  }

  it('shows nothing where the project has no chain', async () => {
    listed = [];
    const { element } = await mount();
    expect(element.textContent?.trim()).toBe('');
  });

  it('lets the person change a draft, its steps in another order, and start it: saved first', async () => {
    listed = [chain()];
    const { element, button, click } = await mount();
    expect(element.textContent).toContain('onto release/1');
    expect(element.textContent).toContain('Draft · 0 of 2');
    expect(button('Save').disabled).toBe(true);
    const title = element.querySelector('input[aria-label="Step 1 title"]') as HTMLInputElement;
    title.value = 'Passkeys first';
    title.dispatchEvent(new Event('input'));
    await click('Move step 1 down');
    expect((element.querySelector('input[aria-label="Step 2 title"]') as HTMLInputElement).value).toBe('Passkeys first');
    await click('Start chain');
    expect(calls).toEqual([
      ['edit', 'k1', { title: 'Milestone 1', goal: 'Passkeys for the shop.', steps: [{ title: 'Settings', brief: 'Name them.', after: [] }, { title: 'Passkeys first', brief: 'Add passkeys.', after: [1] }], atOnce: 3 }],
      ['start', 'k1'],
    ]);
  });

  it('shows a running chain’s steps with their workflows, and pauses it', async () => {
    const running = chain({ state: 'running' });
    running.steps[0] = { ...running.steps[0]!, chatId: 's1', state: 'working' };
    listed = [running];
    const { element, click } = await mount();
    expect(element.textContent).toContain('Running · 0 of 2');
    expect(element.textContent).toContain('Working');
    expect(element.querySelector('a[aria-label="Open step 1"]')?.getAttribute('href')).toBe('/c/s1');
    await click('Pause');
    expect(calls).toEqual([['pause', 'k1']]);
  });

  it('asks before it stops a chain, and says why it paused by itself', async () => {
    listed = [chain({ state: 'paused' })];
    listed[0]!.steps[0] = step({ title: 'Passkeys', chatId: 's1', state: 'paused', reason: 'step 1 ended its turn without presenting its work' });
    const { element, click } = await mount();
    expect(element.textContent).toContain('step 1 ended its turn without presenting its work');
    await click('Stop');
    expect(element.textContent).toContain('Stop the chain?');
    expect(calls).toEqual([]);
    await click('Stop chain');
    expect(calls).toEqual([['stop', 'k1']]);
  });

  it('draws steps side by side, says what waits for what, and keeps both Pause and Resume where one step paused', async () => {
    const running = chain({ state: 'running' });
    running.steps = [
      step({ title: 'A', chatId: 's1', state: 'accepted', accepted: { pull: 1, summary: '' } }),
      step({ title: 'B', after: [1], chatId: 's2', state: 'paused', reason: 'step 2 ended its turn without presenting its work' }),
      step({ title: 'C', after: [1], chatId: 's3', state: 'working' }),
      step({ title: 'D', after: [1, 2, 3] }),
    ];
    listed = [running];
    const { element, button, click } = await mount();
    expect([...element.querySelectorAll('.steps .side')].map((side) => side.textContent?.trim())).toEqual(['Accepted #1', 'Paused here', 'Working', 'After 2 and 3']);
    expect([...element.querySelectorAll('app-chain-rail .dot')].map((dot) => dot.className)).toEqual(['dot idle', 'dot waiting', 'dot busy', 'dot none']);
    expect(element.querySelector('.head .side')?.textContent?.trim()).toBe('Running · 1 of 4 · 1 needs you');
    expect(element.textContent).toContain('step 2 ended its turn without presenting its work');
    expect(button('Pause')).toBeDefined();
    const once = element.querySelector('.once select') as HTMLSelectElement;
    expect(once.value).toBe('3');
    once.value = '1';
    once.dispatchEvent(new Event('change'));
    await click('Resume paused steps');
    expect(calls).toEqual([['edit', 'k1', { atOnce: 1 }], ['resume', 'k1']]);
  });

  it('lets the person say what a draft’s step comes after, and then how many run at the same time', async () => {
    listed = [chain()];
    listed[0]!.steps.push(step({ title: 'Docs', after: [2] }));
    const { fixture, element, click } = await mount();
    expect(element.querySelector('.once')).toBeNull();
    const docs = element.querySelectorAll('.steps li')[2] as HTMLElement;
    const press = async (selector: string) => {
      (docs.querySelector(selector) as HTMLButtonElement).click();
      await fixture.whenStable();
    };
    await press('button.said');
    await press('.choices button:nth-child(2)');
    expect(docs.querySelector('.said')?.textContent).toContain('starts at once');
    await press('.choices button:nth-child(1)');
    expect(docs.querySelector('.said')?.textContent).toContain('after 1');
    expect(element.querySelector('.once')).not.toBeNull();
    await click('Save');
    expect((calls[0]?.[2] as Chain).steps.map((found) => found.after)).toEqual([[], [1], [1]]);
  });

  it('shows a chain of a milestone’s packages running, with no workflow it was drafted in', async () => {
    const running = chain({ state: 'running', chatId: null, title: '0.3.2', base: 'release/0.3.2' });
    running.steps = running.steps.map((step, at) => ({ ...step, issue: 783 + at }));
    listed = [running];
    const { element } = await mount();
    expect(element.textContent).toContain('onto release/0.3.2');
    expect(element.querySelector('.side')?.textContent?.trim()).toBe('Running · 0 of 2');
    expect(element.textContent).not.toContain('Drafted in its workflow');
    expect(element.textContent).toContain('Pause');
  });

  it('discards a draft once asked', async () => {
    listed = [chain()];
    const { element, click } = await mount();
    await click('Discard');
    expect(element.textContent).toContain('Discard this draft?');
    await click('Keep it');
    expect(element.textContent).toContain('Start chain');
    await click('Discard');
    await click('Discard draft');
    expect(calls).toEqual([['discard', 'k1']]);
  });

  it('archives a chain that is over from its menu, and it leaves the list', async () => {
    listed = [chain({ state: 'done', title: '0.3.2' })];
    const { element, more, choose } = await mount();
    expect(more().map((item) => item.label)).toEqual(['Archive']);
    TestBed.inject(ContextMenu).close();
    await choose('Archive');
    expect(calls).toEqual([['archive', 'k1']]);
    expect(element.textContent?.trim()).toBe('');
  });

  it('archives a draft with what the person changed in it, or discards it once asked', async () => {
    listed = [chain()];
    const asked = vi.fn((_question: string) => false);
    vi.stubGlobal('confirm', asked);
    const { element, choose } = await mount();
    await choose('Discard draft');
    expect(asked.mock.calls[0]?.[0]).toContain('Discard "Milestone 1"? Its 2 steps are gone for good');
    expect(calls).toEqual([]);
    const title = element.querySelector('input[aria-label="Step 1 title"]') as HTMLInputElement;
    title.value = 'Passkeys first';
    title.dispatchEvent(new Event('input'));
    await choose('Archive');
    expect(calls.map(([action]) => action)).toEqual(['edit', 'archive']);
    expect(element.textContent?.trim()).toBe('');
  });

  it('shows the archived chains folded, and restores one', async () => {
    listed = [chain({ archived: true }), chain({ id: 'k2', title: 'In sight' })];
    const { element, more, choose } = await mount(true);
    expect(element.textContent).toContain('Milestone 1');
    expect(element.textContent).not.toContain('In sight');
    expect(element.querySelector('.steps')).toBeNull();
    expect(more().map((item) => item.label)).toEqual(['Restore', 'Discard draft']);
    TestBed.inject(ContextMenu).close();
    await choose('Restore');
    expect(calls).toEqual([['restore', 'k1']]);
    expect(element.textContent?.trim()).toBe('');
  });

  it('offers no Archive while a chain runs: it is stopped first, once asked', async () => {
    listed = [chain({ state: 'running' })];
    vi.stubGlobal('confirm', () => true);
    const { more, choose } = await mount();
    expect(more().map((item) => item.label)).toEqual(['Pause', 'Stop']);
    TestBed.inject(ContextMenu).close();
    await choose('Stop');
    expect(calls).toEqual([['stop', 'k1']]);
  });

  it('folds a chain that is over', async () => {
    listed = [chain({ state: 'done' })];
    const { fixture, element } = await mount();
    expect(element.querySelector('.steps')).toBeNull();
    (element.querySelector('button.head') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(element.querySelector('.steps')).not.toBeNull();
  });
});
