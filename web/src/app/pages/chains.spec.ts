import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api, type Chain, type Chat } from '../api';
import { Workspace } from '../workspace';
import { Chains, plannerStatus, progressOf, stepStatus } from './chains';

const chain = (changes: Partial<Chain> = {}): Chain => ({
  id: 'k1',
  projectId: 'p',
  chatId: 'planner',
  title: 'Milestone 1',
  goal: 'Passkeys for the shop.',
  base: 'release/1',
  state: 'draft',
  reason: null,
  steps: [
    { title: 'Passkeys', brief: 'Add passkeys.', chatId: null, accepted: null, state: 'waiting' },
    { title: 'Settings', brief: 'Name them.', chatId: null, accepted: null, state: 'waiting' },
  ],
  at: 1,
  ...changes,
});

describe('a chain’s words', () => {
  it('says each step’s state, and how far the chain came', () => {
    expect(stepStatus({ state: 'accepted', accepted: { pull: 7, summary: '' } }).label).toBe('Accepted #7');
    expect(stepStatus({ state: 'asking', accepted: null })).toEqual({ label: 'Needs you', dot: 'waiting' });
    expect(stepStatus({ state: 'presented', accepted: null }).label).toBe('Waiting on its checks');
    expect(stepStatus({ state: 'working', accepted: null }, 'paused')).toEqual({ label: 'Paused here', dot: 'waiting' });
    expect(stepStatus({ state: 'working', accepted: null }, 'stopped').label).toBe('Left to its workflow');
    const running = chain({ state: 'running' });
    running.steps[0] = { ...running.steps[0]!, state: 'accepted', accepted: { pull: 7, summary: '' } };
    expect(progressOf(running)).toBe('1 of 2');
  });

  it('says where the workflow planning a chain stands', () => {
    const chat = { status: 'busy', asks: [], review: null, queue: [] } as unknown as Chat;
    expect(plannerStatus(chat)).toEqual({ label: 'Claude is reading the work and cutting it into steps. Its draft shows here.', dot: 'busy' });
    expect(plannerStatus({ ...chat, status: 'idle', queue: ['Plan it'] }).dot).toBe('busy');
    expect(plannerStatus({ ...chat, status: 'idle' }).label).toBe('Claude stopped without drafting the steps: answer it in its workflow.');
    expect(plannerStatus({ ...chat, status: 'waiting' }).label).toBe('Claude needs you in its workflow before it drafts the steps.');
    expect(plannerStatus(undefined).dot).toBe('busy');
  });
});

describe('the chains in a project’s Workflows', () => {
  let listed: Chain[];
  let calls: unknown[][];
  let planner: Chat | undefined;

  beforeEach(() => {
    calls = [];
    planner = undefined;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: Workspace, useValue: { chat: () => planner } },
        {
          provide: Api,
          useValue: {
            chains: async () => listed,
            editChain: async (id: string, patch: Partial<Chain>) => {
              calls.push(['edit', id, patch]);
              return { ...chain(), ...patch };
            },
            chainAction: async (id: string, action: string) => {
              calls.push([action, id]);
              return chain({ state: action === 'start' ? 'running' : action === 'pause' ? 'paused' : action === 'discard' ? 'draft' : 'stopped' });
            },
          },
        },
      ],
    });
  });

  async function mount() {
    const fixture = TestBed.createComponent(Chains);
    fixture.componentRef.setInput('projectId', 'p');
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...element.querySelectorAll('button')].find((found) => found.textContent?.trim() === label || found.getAttribute('aria-label') === label) as HTMLButtonElement;
    const click = async (label: string) => {
      button(label).click();
      await fixture.whenStable();
    };
    return { fixture, element, button, click };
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
      ['edit', 'k1', { title: 'Milestone 1', goal: 'Passkeys for the shop.', steps: [{ title: 'Settings', brief: 'Name them.' }, { title: 'Passkeys first', brief: 'Add passkeys.' }] }],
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
    listed = [chain({ state: 'paused', reason: 'step 1 ended its turn without presenting its work' })];
    const { element, click } = await mount();
    expect(element.textContent).toContain('step 1 ended its turn without presenting its work');
    await click('Stop');
    expect(element.textContent).toContain('Stop the chain?');
    expect(calls).toEqual([]);
    await click('Stop chain');
    expect(calls).toEqual([['stop', 'k1']]);
  });

  it('shows a chain New chain asked for while Claude plans it, with its workflow, and discards it once asked', async () => {
    listed = [chain({ state: 'planning', title: 'Agent interface', base: '', goal: '', steps: [] })];
    planner = { status: 'busy', asks: [], review: null, queue: [] } as unknown as Chat;
    const { element, click } = await mount();
    expect(element.textContent).toContain('Agent interface');
    expect(element.textContent).toContain('onto the branch Claude chooses');
    expect(element.querySelector('.side')?.textContent?.trim()).toBe('Planning');
    expect(element.textContent).toContain('Claude is reading the work and cutting it into steps.');
    expect(element.querySelector('a.btn')?.getAttribute('href')).toBe('/c/planner');
    expect(element.textContent).not.toContain('Start chain');
    await click('Discard');
    expect(element.textContent).toContain('Discard this chain?');
    expect(calls).toEqual([]);
    await click('Discard chain');
    expect(calls).toEqual([['discard', 'k1']]);
    expect(element.textContent?.trim()).toBe('');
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

  it('folds a chain that is over', async () => {
    listed = [chain({ state: 'done' })];
    const { fixture, element } = await mount();
    expect(element.querySelector('.steps')).toBeNull();
    (element.querySelector('button.head') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(element.querySelector('.steps')).not.toBeNull();
  });
});
