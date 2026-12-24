import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat, type WorkStatus } from '../api';
import type { WorkItem } from '../chat-model';
import { AppUpdates } from '../updates';
import { blockedBy, changedSheets, checksOf, conflictOf, goingLiveOf, kickerOf, lineCounts, sheetChange, WorkCard } from './work-card';

const work = (changes: Partial<WorkItem> = {}): WorkItem => ({
  kind: 'work',
  key: 'work:w1',
  workId: 'w1',
  toolId: 'u1',
  title: 'Passkeys',
  summary: 'Adds **passkeys** to sign-in.',
  branch: 'chat/passkeys',
  into: 'main',
  base: 'b'.repeat(40),
  head: 'h'.repeat(40),
  pull: { number: 7, url: 'https://github.com/acme/shop/pull/7', title: 'Passkeys' },
  commits: [{ sha: 'h'.repeat(40), subject: 'Add passkeys' }],
  files: [
    { path: 'src/sign-in.ts', status: 'modified', added: 30, removed: 4 },
    { path: 'logo.png', status: 'added', added: null, removed: null },
  ],
  more: { commits: 0, files: 0 },
  steps: [],
  map: { base: 'b'.repeat(40), head: 'h'.repeat(40), top: 'shop', focus: 'shop.cart', sheets: [
    { id: 'shop', title: 'shop', parent: null, status: 'changed', changes: 1 },
    { id: 'shop.cart', title: 'cart', parent: 'shop', status: 'changed', changes: 2 },
    { id: 'shop.pay', title: 'pay', parent: 'shop', status: 'same', changes: 0 },
  ] },
  state: 'open',
  merged: null,
  deleted: false,
  checkout: null,
  live: null,
  note: null,
  conflicts: null,
  error: '',
  ...changes,
});

const clean: WorkStatus = { state: 'open', checks: 'passing', mergeable: 'yes', draft: false, moved: false };

describe('a work’s words', () => {
  it('says how it stands, and how its checks do', () => {
    expect(kickerOf({ state: 'open', conflicts: null })).toBe('Work to accept');
    expect(kickerOf({ state: 'superseded', conflicts: null })).toBe('Presented again below');
    expect(checksOf({ checks: 'failing' })?.label).toBe('Checks fail');
    expect(checksOf({ checks: 'none' })).toBeNull();
  });

  it('holds Accept back while it cannot go through: moved, closed, conflicting', () => {
    expect(blockedBy(null, 'main')).toBe('');
    expect(blockedBy(clean, 'main')).toBe('');
    expect(blockedBy({ ...clean, moved: true }, 'main')).toContain('moved since it was presented');
    expect(blockedBy({ ...clean, mergeable: 'conflicts' }, 'main')).toContain('conflicts with main');
    expect(blockedBy({ ...clean, state: 'closed' }, 'main')).toContain('closed on GitHub');
    // Merged on GitHub meanwhile: accepting it records that.
    expect(blockedBy({ ...clean, state: 'merged', moved: true }, 'main')).toBe('');
  });

  it('names the first files that conflict, and counts the rest', () => {
    expect(conflictOf({ into: 'main', conflicts: [] })).toBe('It conflicts with main. schematic asked Claude to merge main in, resolve that and present it again.');
    expect(conflictOf({ into: 'main', conflicts: ['a.ts', 'b.ts'] })).toContain('conflicts with main in a.ts, b.ts. schematic');
    expect(conflictOf({ into: 'main', conflicts: ['a', 'b', 'c', 'd', 'e'] })).toContain('in a, b, c and 2 more.');
  });

  it('counts the lines, and lists the sheets that changed', () => {
    expect(lineCounts(work().files)).toEqual({ added: 30, removed: 4 });
    expect(changedSheets(work().map).map((sheet) => sheet.id)).toEqual(['shop', 'shop.cart']);
    expect(changedSheets({ error: 'no map' })).toEqual([]);
    expect(sheetChange({ status: 'changed', changes: 1 })).toBe('1 change');
    expect(sheetChange({ status: 'added', changes: 3 })).toBe('new');
  });
});

describe('WorkCard', () => {
  let accepted: string[];
  let returned: string[];
  let status: WorkStatus;
  /** How often the app asked the hub for a newer version of itself. */
  let checked: number;
  const updates = { provide: AppUpdates, useValue: { check: async () => void checked++ } };

  beforeEach(() => {
    accepted = [];
    returned = [];
    status = clean;
    checked = 0;
    const chat = { id: 'c', projectId: 'p', title: 'Passkeys' } as Chat;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        updates,
        {
          provide: Api,
          useValue: {
            workStatus: async () => status,
            acceptWork: async (_chat: string, workId: string) => (accepted.push(workId), chat),
            returnWork: async (_chat: string, workId: string, note: string) => (returned.push(`${workId}: ${note}`), chat),
          },
        },
      ],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function mount(item: WorkItem, keys = true) {
    const fixture = TestBed.createComponent(WorkCard);
    fixture.componentRef.setInput('item', item);
    fixture.componentRef.setInput('chatId', 'c');
    fixture.componentRef.setInput('projectId', 'p');
    fixture.componentRef.setInput('keys', keys);
    await fixture.whenStable();
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };
    await settle();
    const element = fixture.nativeElement as HTMLElement;
    const press = async (key: string, target: EventTarget = document.body) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await settle();
    };
    const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>('button')].find((found) => found.textContent?.includes(label));
    return { fixture, element, press, button, settle };
  }

  it('puts the work to the person: summary, pull request, checks, the change on the schema, and Accept changes', async () => {
    const { element, button } = await mount(work());
    expect(element.querySelector('.kicker')?.textContent).toBe('Work to accept');
    expect(element.querySelector('.title')?.textContent).toBe('Passkeys');
    expect(element.querySelector('.summary strong')?.textContent).toBe('passkeys');
    const facts = element.querySelector('.facts')?.textContent ?? '';
    expect(facts).toContain('chat/passkeys');
    expect(facts).toContain('#7');
    expect(facts).toContain('1 commit');
    expect(facts).toContain('2 files');
    expect(facts).toContain('Checks pass');
    expect([...element.querySelectorAll('.sheets li')].map((li) => [li.querySelector('.ellipsis')?.textContent, li.querySelector('.faint')?.textContent])).toEqual([
      ['shop', '1 change'],
      ['cart', '2 changes'],
    ]);
    expect(button('Show the change on the schema')).toBeTruthy();
    expect(button('Accept changes')?.disabled).toBe(false);
    expect(element.textContent).toContain('Accepting merges pull request #7 into main.');
  });

  it('accepts with the button only: no letter accepts it', async () => {
    const { press, button } = await mount(work());
    for (const key of ['y', 'a', 'Enter']) await press(key);
    expect(accepted).toEqual([]);
    button('Accept changes')?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(accepted).toEqual(['w1']);
  });

  it('holds Accept back while the branch moved, and says why', async () => {
    status = { ...clean, moved: true };
    const { element, button } = await mount(work());
    expect(button('Accept changes')?.disabled).toBe(true);
    expect(element.querySelector('.warn')?.textContent).toContain('moved since it was presented');
  });

  it('sends it back with a note, which N opens: Enter sends it, an empty note does not', async () => {
    const { element, press, button } = await mount(work());
    await press('n');
    const field = element.querySelector<HTMLInputElement>('[data-work-note]');
    expect(field).toBeTruthy();
    expect(button('Send back')?.disabled).toBe(true);
    await press('Enter', field!);
    expect(returned).toEqual([]);
    field!.value = 'Rename the button';
    field!.dispatchEvent(new Event('input'));
    await press('Enter', field!);
    expect(returned).toEqual(['w1: Rename the button']);
  });

  it('says while scanning, and why there is no comparison', async () => {
    let { element } = await mount(work({ map: null }));
    expect(element.textContent).toContain('Scanning main and the branch');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([]), updates, { provide: Api, useValue: { workStatus: async () => clean } }] });
    ({ element } = await mount(work({ map: { error: 'this project has no map yet' } })));
    expect(element.textContent).toContain('No comparison on the schema: this project has no map yet');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([]), updates, { provide: Api, useValue: { workStatus: async () => clean } }] });
    const same = { base: 'b', head: 'h', top: 'shop', focus: 'shop', sheets: [{ id: 'shop', title: 'shop', parent: null, status: 'same' as const, changes: 0 }] };
    const mounted = await mount(work({ map: same }));
    expect(mounted.element.textContent).toContain('None of the changed files are on the schema');
    expect(mounted.button('Show the change on the schema')).toBeUndefined();
  });

  it('says what accepting did, once it did', async () => {
    const { element, button } = await mount(work({ state: 'accepted', merged: 'abcdef1234', deleted: true, checkout: { updated: false, reason: 'it is on experiment, not main' } }));
    expect(element.querySelector('.kicker')?.textContent).toBe('Accepted');
    const outcome = element.querySelector('.outcome')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(outcome).toContain('Merged into main as abcdef1');
    expect(outcome).toContain('The project folder was left as it is: it is on experiment, not main.');
    expect(button('Accept changes')).toBeUndefined();
    expect(element.querySelector('.summary')).toBeNull();
  });

  it('says how far schematic came with its own work, and asks for its new version once it runs it', async () => {
    const merged = { state: 'accepted', merged: 'abcdef1234', deleted: true, checkout: { updated: true, head: 'abcdef1234' } } as const;
    let { element } = await mount(work({ ...merged, live: { state: 'restarting', built: true } }));
    const said = () => element.querySelector('.outcome.live')?.textContent?.trim();
    expect(said()).toBe('schematic built its web app and is restarting to run it…');
    expect(element.querySelector('.outcome.live .spin')).not.toBeNull();
    expect(checked).toBe(0);

    ({ element } = await mount(work({ ...merged, live: { state: 'live', built: false, head: 'l'.repeat(40) } })));
    expect(said()).toBe('schematic runs it now.');
    expect(checked).toBe(1);
    // The same version on another card, or the card again: asked for once.
    await mount(work({ ...merged, live: { state: 'live', built: false, head: 'l'.repeat(40) } }));
    expect(checked).toBe(1);

    ({ element } = await mount(work({ ...merged, live: { state: 'failed', error: 'npm run: ✘ [ERROR] TS2322' } })));
    expect(said()).toBe('schematic still runs what it ran before: npm run: ✘ [ERROR] TS2322');
    expect(element.querySelector('.outcome.live.failed')).not.toBeNull();
    // Another project's work goes no further than its folder.
    ({ element } = await mount(work({ ...merged })));
    expect(element.querySelector('.outcome.live')).toBeNull();
  });

  it('says each step of going live in words', () => {
    expect(goingLiveOf({ state: 'building' })).toMatchObject({ text: 'schematic is building its web app…', waiting: true });
    expect(goingLiveOf({ state: 'restarting', built: false }).text).toBe('schematic is restarting to run it…');
    expect(goingLiveOf({ state: 'live', built: true, head: 'h' }).text).toBe('schematic runs it now, its web app rebuilt.');
    expect(goingLiveOf({ state: 'manual', built: false, reason: 'the hub runs without launchd here, so restart it yourself' })).toMatchObject({
      text: 'schematic does not run it yet: the hub runs without launchd here, so restart it yourself.',
      mark: 'info',
      failed: false,
    });
  });

  it('says that schematic sent it back for its conflicts, not the person', async () => {
    const { element, button } = await mount(work({ state: 'returned', note: 'pull request #7 conflicts with main…', conflicts: ['src/sign-in.ts'] }));
    expect(element.querySelector('.kicker')?.textContent).toBe('Sent back for its conflicts');
    expect(element.querySelector('.said')?.textContent).toBe('It conflicts with main in src/sign-in.ts. schematic asked Claude to merge main in, resolve that and present it again.');
    expect(element.textContent).not.toContain('Sent back:');
    expect(button('Accept changes')).toBeUndefined();
  });

  it('shows a work sent back with its note, and one presented again as only its title', async () => {
    let { element } = await mount(work({ state: 'returned', note: 'Rename the button' }));
    expect(element.querySelector('.said')?.textContent).toBe('Rename the button');
    expect(element.querySelector('.summary')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([]), updates, { provide: Api, useValue: { workStatus: async () => clean } }] });
    ({ element } = await mount(work({ state: 'superseded' })));
    expect(element.querySelector('.kicker')?.textContent).toBe('Presented again below');
    expect(element.querySelector('.facts')).toBeNull();
  });
});
