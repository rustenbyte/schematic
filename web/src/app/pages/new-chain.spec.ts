import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api, type Branch, type Chain, type ChainPackage, type ChainRun, type GitHubMilestone } from '../api';
import { baseFor, chainBases, NewChain, stepsChosen, waitsOn } from './new-chain';

const branch = (name: string, remote: string | null): Branch => ({ name, ref: '', remote, sha: 'a', date: 0, subject: '' });
const milestone = (number: number, title: string, state: 'open' | 'closed' = 'open'): GitHubMilestone => ({ number, title, state, dueOn: null, description: '', url: '', open: 4, closed: 1 });
const pkg = (number: number, title: string, after: ChainPackage['after'] = [], more: Partial<ChainPackage> = {}): ChainPackage => ({
  number,
  name: /^m\S+/.exec(title)?.[0] ?? `#${number}`,
  title,
  url: '',
  labels: [],
  after,
  says: after.length > 0,
  picked: true,
  ...more,
});

/** Milestone 0.3.2's open issues, in the order the hub gives them. */
const PACKAGES = [
  pkg(782, 'm3.2-o2 The outcome tests', [], { says: true }),
  pkg(783, 'm3.2-b3 Roles from alignment', [{ number: 782, name: 'm3.2-o2', open: true }]),
  pkg(784, 'm3.2-b4 Ontology imports as jobs', [{ number: 783, name: 'm3.2-b3', open: true }]),
  pkg(654, 'm3.2-a1 The acceptance', [{ number: 653, name: 'm3.2-p1', open: false }]),
  pkg(768, 'Does a link keep its graph?', [], { picked: false }),
];

/** What they start as: a line, and the acceptance, which names only what is done, beside it. */
const LINE = [
  { issue: 782, after: [] },
  { issue: 783, after: [782] },
  { issue: 784, after: [783] },
  { issue: 654, after: [] },
];

const before = (number: number, name: string, open = true) => ({ number, name, open });
/** B and C both build on A, D on both; E does not say. */
const DIAMOND = [
  pkg(1, 'm1-a The store', [], { says: true }),
  pkg(2, 'm1-b The page', [before(1, 'm1-a')]),
  pkg(3, 'm1-c The export', [before(1, 'm1-a')]),
  pkg(4, 'm1-d The page offers the export', [before(1, 'm1-a'), before(2, 'm1-b'), before(3, 'm1-c')]),
  pkg(5, 'm1-e Docs'),
];

describe('New chain’s choices', () => {
  it('offers the remotes’ branches, each once, without the workflows’ own', () => {
    expect(chainBases([branch('main', null), branch('origin/release/2', 'origin'), branch('origin/main', 'origin'), branch('origin/chat/x1', 'origin'), branch('fork/main', 'fork')])).toEqual([
      'release/2',
      'main',
    ]);
  });

  it('goes onto the branch named after the milestone, else main', () => {
    expect(baseFor(['main', 'release/0.3.1', 'release/0.3.2'], '0.3.2')).toBe('release/0.3.2');
    expect(baseFor(['main', 'release-0.4'], '0.4')).toBe('release-0.4');
    expect(baseFor(['develop', 'main'], 'Agent interface')).toBe('main');
    expect(baseFor(['develop'], 'Agent interface')).toBe('develop');
    expect(baseFor([], 'Agent interface')).toBe('');
  });

  it('says which packages a step comes after that are not done and not before it', () => {
    expect(waitsOn(PACKAGES, [782, 783, 784], 784)).toEqual([]);
    expect(waitsOn(PACKAGES, [782, 784], 784)).toEqual(['m3.2-b3']);
    expect(waitsOn(PACKAGES, [784, 783], 784)).toEqual(['m3.2-b3']);
    // What is done is no wait.
    expect(waitsOn(PACKAGES, [654], 654)).toEqual([]);
  });

  it('puts each step after those its issue names; one that names none, after the step before it', () => {
    const all = new Set([1, 2, 3, 4, 5]);
    const after = (picked: ReadonlySet<number>, packages = DIAMOND, changed = new Map<number, number[]>()) => stepsChosen(packages, picked, changed).map((step) => [step.issue, ...step.after]);
    expect(after(all)).toEqual([[1], [2, 1], [3, 1], [4, 1, 2, 3], [5, 4]]);
    // One left out passes on what it comes after itself.
    expect(after(new Set([1, 3, 4]), [pkg(1, 'm1-a'), DIAMOND[2]!, pkg(4, 'm1-d', [before(3, 'm1-c')])])).toEqual([[1], [3, 1], [4, 3]]);
    expect(after(new Set([1, 4]), [DIAMOND[0]!, DIAMOND[2]!, pkg(4, 'm1-d', [before(3, 'm1-c')])])).toEqual([[1], [4, 1]]);
    // Only what stands before it counts, and what the person said takes the place of the issue's.
    expect(after(all, [DIAMOND[1]!, DIAMOND[0]!])).toEqual([[2], [1]]);
    expect(after(all, DIAMOND, new Map([[3, []], [5, [1]]]))).toEqual([[1], [2, 1], [3], [4, 1, 2, 3], [5, 1]]);
  });
});

describe('New chain', () => {
  let ran: [string, ChainRun][];
  let milestones: GitHubMilestone[];
  let refuse: string | null;

  beforeEach(() => {
    ran = [];
    milestones = [milestone(13, '0.3.2'), milestone(2, 'Agent interface'), milestone(4, 'Shop'), milestone(5, 'Old', 'closed')];
    refuse = null;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: Api,
          useValue: {
            github: async () => ({ enabled: true, milestones }),
            branches: async () => ({ current: 'main', head: 'a', branches: [branch('origin/main', 'origin'), branch('origin/release/0.3.2', 'origin')] }),
            chainPackages: async (_projectId: string, number: number) => ({ milestone: { number, title: '0.3.2' }, packages: number === 13 ? PACKAGES : number === 4 ? DIAMOND : [] }),
            runChain: async (projectId: string, run: ChainRun) => {
              if (refuse !== null) throw new Error(refuse);
              ran.push([projectId, run]);
              return { id: 'k1', state: 'running' } as Chain;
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
    fixture.componentInstance.started.subscribe((chain) => events.push(`started ${chain.id}`));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    fixture.detectChanges();
    const settle = async () => {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };
    await settle();
    const element = fixture.nativeElement as HTMLElement;
    const choose = async (selector: string, value: string) => {
      const select = element.querySelector(selector) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle();
    };
    const rows = () => [...element.querySelectorAll('.packages li')].map((row) => [row.querySelector('.at')?.textContent?.trim(), row.querySelector('.title')?.textContent?.trim()]);
    const box = (number: number) => element.querySelector(`#new-chain-${number}`) as HTMLInputElement;
    const submit = () => element.querySelector('button[type="submit"]') as HTMLButtonElement;
    const key = async (target: HTMLElement, init: KeyboardEventInit) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
      await settle();
    };
    return { fixture, element, choose, rows, box, submit, key, settle, events };
  }

  it('lists a milestone’s packages in order, questions left out, onto the branch named after it; started as chosen', async () => {
    const { element, choose, rows, box, submit, settle, key, events } = await mount();
    expect([...element.querySelectorAll('#new-chain-milestone option')].map((option) => option.textContent?.trim())).toEqual(['Choose a milestone', '0.3.2 · 4 open', 'Agent interface · 4 open', 'Shop · 4 open']);
    expect(submit().disabled).toBe(true);
    await choose('#new-chain-milestone', '13');
    expect(rows()).toEqual([
      ['1', 'm3.2-o2 The outcome tests'],
      ['2', 'm3.2-b3 Roles from alignment'],
      ['3', 'm3.2-b4 Ontology imports as jobs'],
      ['4', 'm3.2-a1 The acceptance'],
      ['', 'Does a link keep its graph?'],
    ]);
    expect(element.querySelector('.count')?.textContent?.trim()).toBe('4 of 5');
    expect((element.querySelector('#new-chain-base') as HTMLSelectElement).value).toBe('release/0.3.2');
    expect(element.textContent).toContain('after m3.2-p1 (done)');

    // Left out, a package the next one comes after says so there.
    box(783).click();
    await settle();
    expect(element.textContent).toContain('after m3.2-b3: not done, and not before it');
    box(783).click();
    await settle();
    expect(element.textContent).not.toContain('not done, and not before it');

    // Alt+↑ moves the acceptance up, and it keeps the focus; the button moves it back down.
    await key(box(654), { key: 'ArrowUp', altKey: true });
    expect(rows()[2]).toEqual(['3', 'm3.2-a1 The acceptance']);
    (element.querySelector('button[aria-label="Move #654 down"]') as HTMLButtonElement).click();
    await settle();
    expect(rows()[3]).toEqual(['4', 'm3.2-a1 The acceptance']);

    submit().click();
    await settle();
    expect(ran).toEqual([['p', { milestone: 13, steps: LINE, atOnce: 3, base: 'release/0.3.2' }]]);
    expect(events).toEqual(['started k1', 'closed']);
  });

  it('starts with ⌘Enter onto the branch chosen, and says why the hub refused', async () => {
    const { element, choose, key, events } = await mount();
    await choose('#new-chain-milestone', '13');
    await choose('#new-chain-base', 'main');
    await choose('#new-chain-milestone', '2');
    expect(element.textContent).toContain('This milestone has no open issues.');
    await choose('#new-chain-milestone', '13');
    expect((element.querySelector('#new-chain-base') as HTMLSelectElement).value).toBe('main');
    refuse = 'a chain runs onto main already: let it finish, or stop it first';
    const dialog = element.querySelector('.dialog') as HTMLElement;
    await key(dialog, { key: 'Enter', metaKey: true });
    expect(element.textContent).toContain('a chain runs onto main already');
    expect(events).toEqual([]);
    refuse = null;
    await key(dialog, { key: 'Enter', ctrlKey: true });
    expect(ran).toEqual([['p', { milestone: 13, steps: LINE, atOnce: 3, base: 'main' }]]);
    expect(events).toEqual(['started k1', 'closed']);
  });

  it('shows what each step comes after and lets the person change it, and how many run at the same time', async () => {
    const { element, choose, settle, submit } = await mount();
    await choose('#new-chain-milestone', '4');
    const words = () => [...element.querySelectorAll('.packages .said')].map((said) => said.textContent?.trim());
    expect(words()).toEqual(['starts at once', 'after m1-a', 'after m1-a', 'after m1-b and m1-c', 'after m1-d, the step before it: it names none']);
    // Two lanes beside each other, one dot for each step.
    expect(element.querySelectorAll('app-chain-rail .dot').length).toBe(5);
    expect(element.querySelector('#new-chain-once')).not.toBeNull();

    // The docs need the page only: not the step before them.
    const docs = element.querySelectorAll('.packages li')[4] as HTMLElement;
    (docs.querySelector('button.said') as HTMLButtonElement).click();
    await settle();
    const choice = (label: string) => [...docs.querySelectorAll('.choices button')].find((found) => found.textContent?.trim() === label) as HTMLButtonElement;
    expect(choice('m1-d').getAttribute('aria-pressed')).toBe('true');
    expect(choice('m1-a').disabled).toBe(true);
    choice('m1-d').click();
    await settle();
    expect(words()[4]).toBe('starts at once');
    choice('m1-b').click();
    await settle();
    expect(words()[4]).toBe('after m1-b');
    await choose('#new-chain-once', '2');
    submit().click();
    await settle();
    expect(ran[0]?.[1]).toEqual({
      milestone: 4,
      steps: [
        { issue: 1, after: [] },
        { issue: 2, after: [1] },
        { issue: 3, after: [1] },
        { issue: 4, after: [1, 2, 3] },
        { issue: 5, after: [2] },
      ],
      atOnce: 2,
      base: 'main',
    });
  });

  it('says so where the project has no open milestone on GitHub', async () => {
    milestones = [milestone(5, 'Old', 'closed')];
    const { element, submit } = await mount();
    expect(element.querySelector('#new-chain-milestone')).toBeNull();
    expect(element.textContent).toContain('no open milestone there');
    expect(submit().disabled).toBe(true);
  });

  it('closes with Esc', async () => {
    const { element, events } = await mount();
    (element.querySelector('.dialog') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(events).toEqual(['closed']);
  });
});
