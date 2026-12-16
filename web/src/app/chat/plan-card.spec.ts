import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Answer } from '../api';
import type { Item, ToolItem } from '../chat-model';
import { outcomeOf, PlanCard, titled } from './plan-card';

type PlanItem = Extract<Item, { kind: 'plan' }>;

const shown: ToolItem = {
  kind: 'tool',
  key: 'tool:s1',
  id: 's1',
  tool: 'mcp__hub-link__map_show',
  input: { note: 'Step 1, the plugin.' },
  result: { ok: true, text: 'Shown', show: { chatId: 'c', state: 'working', sheet: 'hub', level: 'container', parts: ['hub.chats'], wires: [], note: 'Step 1, the plugin.', elements: [], at: 0 } },
  agent: false,
};

const planned = (changes: Partial<PlanItem> = {}): PlanItem => ({
  kind: 'plan',
  auto: false,
  key: 'tool:p1',
  id: 'p1',
  askId: 'k1',
  ask: 'open',
  plan: '# Plans on the map\n\n## Context\n\nWhy it is made.',
  steps: [shown],
  note: null,
  done: false,
  failed: false,
  agent: false,
  ...changes,
});

async function mount(item: PlanItem, keys = true) {
  const fixture = TestBed.createComponent(PlanCard);
  fixture.componentRef.setInput('item', item);
  fixture.componentRef.setInput('keys', keys);
  fixture.componentRef.setInput('projectId', 'p');
  const sent: Answer[] = [];
  fixture.componentInstance.answer.subscribe((answer) => sent.push(answer));
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const press = async (key: string, target: EventTarget = document.body) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>('button.btn')].find((found) => found.textContent?.includes(label));
  return { fixture, element, sent, press, button };
}

beforeEach(() => {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
});

describe('a plan’s words', () => {
  it('takes the first heading as its title, and shows the rest below it', () => {
    expect(titled('\n# Plans on the map\n\n## Context\nWhy.')).toEqual({ title: 'Plans on the map', body: '## Context\nWhy.' });
    expect(titled('Just do it.')).toEqual({ title: "Claude's plan", body: 'Just do it.' });
  });

  it('says how it ended: approved or sent back, here or in the terminal', () => {
    const base = { done: false, failed: false, note: null };
    expect(outcomeOf({ ...base, ask: 'allowed' }).label).toBe('Approved');
    expect(outcomeOf({ ...base, ask: 'denied', note: 'More' }).label).toBe('Sent back to planning:');
    expect(outcomeOf({ ...base, ask: 'closed' }).label).toBe('Answered in the terminal');
    expect(outcomeOf({ ...base, ask: 'closed', done: true }).label).toBe('Approved in the terminal');
    expect(outcomeOf({ ...base, ask: null, done: true, failed: true }).label).toBe('Sent back to planning in the terminal');
    expect(outcomeOf({ ...base, ask: null }).label).toBe('Waiting for your answer in the terminal');
    expect(outcomeOf({ ...base, ask: 'left' }).label).toBe('The app restarted: answer it in the terminal');
    expect(outcomeOf({ ...base, ask: 'ended' }).label).toBe('Ended without an answer');
  });
});

describe('PlanCard', () => {
  it('shows the plan, and what Claude showed on the schema while planning', async () => {
    const { element } = await mount(planned());
    expect(element.querySelector('.title')?.textContent).toBe('Plans on the map');
    expect(element.querySelector('.plan h2')?.textContent).toBe('Context');
    expect(element.querySelectorAll('app-show-card')).toHaveLength(1);
    expect(element.querySelector('app-show-card')?.textContent).toContain('Step 1, the plugin.');
    const bare = await mount(planned({ steps: [] }));
    expect(bare.element.querySelector('.none')?.textContent).toContain('Not walked on the schema');
  });

  it('approves with a click, or sends it back with the person’s note', async () => {
    const { sent, button } = await mount(planned(), false);
    button('Approve')!.click();
    expect(sent).toEqual([{ allow: true }]);
    const again = await mount(planned(), false);
    again.button('Keep planning')!.click();
    await again.fixture.whenStable();
    const note = again.element.querySelector<HTMLInputElement>('[data-plan-note]')!;
    note.value = '  Walk it on the map first. ';
    note.dispatchEvent(new Event('input'));
    await again.fixture.whenStable();
    again.button('Send back')!.click();
    expect(again.sent).toEqual([{ allow: false, message: 'Walk it on the map first.' }]);
  });

  it('on a keyboard, Y approves and N opens the note, where Enter sends it back; even from an empty composer', async () => {
    const composer = document.body.appendChild(document.createElement('textarea'));
    composer.dataset['composer'] = '';
    const { sent, press, element } = await mount(planned());
    await press('n', composer);
    const note = element.querySelector<HTMLInputElement>('[data-plan-note]')!;
    expect(document.activeElement).toBe(note);
    await press('Enter', note);
    expect(sent).toEqual([{ allow: false }]);
    const other = await mount(planned());
    await other.press('y', composer);
    expect(other.sent).toEqual([{ allow: true }]);
    // Once something is typed in the composer, the keys are the composer's.
    composer.value = 'y';
    const typing = await mount(planned());
    await typing.press('y', composer);
    expect(typing.sent).toEqual([]);
    composer.remove();
  });

  it('takes no keys without `keys`, and none once answered', async () => {
    const quiet = await mount(planned(), false);
    await quiet.press('y');
    expect(quiet.sent).toEqual([]);
    const settled = await mount(planned({ ask: 'denied', note: 'More detail on the engine.', done: true, failed: true }));
    await settled.press('y');
    expect(settled.sent).toEqual([]);
    expect(settled.element.querySelector('.outcome')?.textContent).toContain('Sent back to planning:');
    expect(settled.element.querySelector('.said')?.textContent).toBe('More detail on the engine.');
    expect(settled.button('Approve')).toBeUndefined();
  });

  it('says on the card when an answer did not go through', async () => {
    const { fixture, element } = await mount(planned());
    fixture.componentRef.setInput('error', 'that request was already answered');
    await fixture.whenStable();
    expect(element.querySelector('.error')?.textContent).toContain("Couldn't answer: that request was already answered");
  });
});
