import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api, type Branch, type Chain, type ChainAsk, type GitHubMilestone } from '../api';
import { chainAsk, chainBases, NewChain } from './new-chain';

const branch = (name: string, remote: string | null): Branch => ({ name, ref: '', remote, sha: 'a', date: 0, subject: '' });
const milestone = (number: number, title: string, state: 'open' | 'closed' = 'open'): GitHubMilestone => ({ number, title, state, dueOn: null, description: '', url: '', open: 3, closed: 1 });

describe('New chain’s choices', () => {
  it('offers the remotes’ branches, each once, without the workflows’ own', () => {
    expect(chainBases([branch('main', null), branch('origin/release/2', 'origin'), branch('origin/main', 'origin'), branch('origin/chat/x1', 'origin'), branch('fork/main', 'fork')])).toEqual([
      'release/2',
      'main',
    ]);
  });

  it('sends the milestone, what was written and the branch; none for Claude to choose', () => {
    expect(chainAsk(milestone(2, 'Agent interface'), '  Passkeys first. ', '')).toEqual({ milestone: { number: 2, title: 'Agent interface' }, request: 'Passkeys first.', base: null });
    expect(chainAsk(null, 'Do it', 'release/2')).toEqual({ milestone: null, request: 'Do it', base: 'release/2' });
  });
});

describe('New chain', () => {
  let asked: [string, ChainAsk][];
  let milestones: GitHubMilestone[];
  let refuse: string | null;

  beforeEach(() => {
    asked = [];
    milestones = [milestone(1, 'Rust beside Angular'), milestone(2, 'Agent interface'), milestone(5, 'Old', 'closed')];
    refuse = null;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: Api,
          useValue: {
            github: async () => ({ enabled: true, milestones }),
            branches: async () => ({ current: 'main', head: 'a', branches: [branch('origin/main', 'origin'), branch('origin/release/2', 'origin')] }),
            planChain: async (projectId: string, ask: ChainAsk) => {
              if (refuse !== null) throw new Error(refuse);
              asked.push([projectId, ask]);
              return { id: 'k1', state: 'planning' } as Chain;
            },
          },
        },
      ],
    });
  });

  async function mount() {
    const fixture = TestBed.createComponent(NewChain);
    fixture.componentRef.setInput('projectId', 'p');
    const events: string[] = [];
    fixture.componentInstance.planned.subscribe((chain) => events.push(`planned ${chain.id}`));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const choose = async (selector: string, value: string) => {
      const select = element.querySelector(selector) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await fixture.whenStable();
    };
    const write = async (text: string) => {
      const box = element.querySelector('textarea') as HTMLTextAreaElement;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const submit = () => element.querySelector('button[type="submit"]') as HTMLButtonElement;
    return { fixture, element, choose, write, submit, events };
  }

  it('plans a milestone onto a branch, and closes', async () => {
    const { element, choose, submit, events, fixture } = await mount();
    const options = [...element.querySelectorAll('#new-chain-milestone option')].map((option) => option.textContent?.trim());
    expect(options).toEqual(['None', 'Rust beside Angular · 3 open', 'Agent interface · 3 open']);
    expect([...element.querySelectorAll('#new-chain-base option')].map((option) => option.textContent?.trim())).toEqual(['Claude chooses', 'main', 'release/2']);
    expect(element.querySelector('label[for="new-chain-request"]')?.textContent).toContain('What should it deliver?');
    expect(submit().disabled).toBe(true);
    await choose('#new-chain-milestone', '2');
    expect(element.querySelector('label[for="new-chain-request"]')?.textContent).toContain('Anything Claude should know');
    await choose('#new-chain-base', 'release/2');
    submit().click();
    await fixture.whenStable();
    expect(asked).toEqual([['p', { milestone: { number: 2, title: 'Agent interface' }, request: '', base: 'release/2' }]]);
    expect(events).toEqual(['planned k1', 'closed']);
  });

  it('plans what was written, without a milestone, with ⌘Enter; says why the hub refused', async () => {
    milestones = [];
    const { element, write, events, fixture } = await mount();
    expect(element.querySelector('#new-chain-milestone')).toBeNull();
    await write('Passkeys, then their settings.');
    refuse = "the project has no remote: a chain's steps go in as pull requests";
    const dialog = element.querySelector('.dialog') as HTMLElement;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await fixture.whenStable();
    expect(element.textContent).toContain('the project has no remote');
    expect(events).toEqual([]);
    refuse = null;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await fixture.whenStable();
    expect(asked).toEqual([['p', { milestone: null, request: 'Passkeys, then their settings.', base: null }]]);
    expect(events).toEqual(['planned k1', 'closed']);
  });

  it('closes with Esc', async () => {
    const { element, events } = await mount();
    (element.querySelector('.dialog') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(events).toEqual(['closed']);
  });
});
