import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { questionsOf, type Item, type Question } from '../chat-model';
import { answerOf, pickOption, QuestionCard, typeOther, type Choice } from './question-card';

const question = (multiSelect: boolean, free: Question['free'] = null): Question => ({
  question: 'Which?',
  header: 'Pick',
  description: '',
  options: free ? [] : [{ label: 'Lint', description: '', preview: '' }, { label: 'Tests', description: '', preview: '' }, { label: 'Build', description: '', preview: '' }],
  multiSelect,
  free,
  placeholder: '',
  unit: '',
});

const none: Choice = { picked: [], other: null };

describe('answers to Claude’s questions', () => {
  it('a single choice is the label picked, or the person’s own words in its place', () => {
    const single = question(false);
    let choice = pickOption(single, none, 1);
    expect(answerOf(single, choice)).toBe('Tests');
    choice = pickOption(single, choice, 0);
    expect(choice.picked).toEqual([0]);
    choice = typeOther(single, choice, 'Neither, ship it');
    expect(choice.picked).toEqual([]);
    expect(answerOf(single, choice)).toBe('Neither, ship it');
    // Picking again leaves the words out.
    expect(answerOf(single, pickOption(single, choice, 2))).toBe('Build');
  });

  it('several choices are the labels in their order, then the person’s own, comma-joined', () => {
    const many = question(true);
    let choice = pickOption(many, none, 2);
    choice = pickOption(many, choice, 0);
    choice = typeOther(many, choice, ' Types ');
    expect(answerOf(many, choice)).toBe('Lint, Build, Types');
    choice = pickOption(many, choice, 2);
    expect(answerOf(many, choice)).toBe('Lint, Types');
  });

  it('nothing chosen, or only spaces typed, is no answer', () => {
    expect(answerOf(question(false), none)).toBe('');
    expect(answerOf(question(true), typeOther(question(true), none, '   '))).toBe('');
    expect(answerOf(question(false, 'number'), typeOther(question(false, 'number'), none, '4'))).toBe('4');
  });
});

type QuestionItem = Extract<Item, { kind: 'question' }>;

const asked = (changes: Partial<QuestionItem> = {}): QuestionItem => ({
  kind: 'question',
  key: 'tool:q1',
  id: 'q1',
  askId: 'k1',
  ask: 'open',
  questions: questionsOf({
    questions: [
      { question: 'Which color?', header: 'Color', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }], multiSelect: false },
      { question: 'Which fruits?', header: 'Fruits', options: [{ label: 'Apple' }, { label: 'Pear' }, { label: 'Plum' }], multiSelect: true },
    ],
  }),
  answers: null,
  done: false,
  failed: false,
  text: '',
  agent: false,
  ...changes,
});

async function mount(item: QuestionItem, keys = true) {
  const fixture = TestBed.createComponent(QuestionCard);
  fixture.componentRef.setInput('item', item);
  fixture.componentRef.setInput('keys', keys);
  const sent: { allow: boolean; answers?: string[] }[] = [];
  let consoles = 0;
  fixture.componentInstance.answer.subscribe((answer) => sent.push(answer));
  fixture.componentInstance.openConsole.subscribe(() => consoles++);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const press = async (key: string, target: EventTarget = document.body) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await fixture.whenStable();
  };
  const send = () => [...element.querySelectorAll<HTMLButtonElement>('.buttons .btn')].find((button) => button.textContent?.includes('Send'))!;
  return { fixture, element, sent, press, send, consoles: () => consoles };
}

describe('QuestionCard', () => {
  it('sends an answer per question once each has one: clicks, several picks, the person’s own words', async () => {
    const { element, fixture, sent, send } = await mount(asked(), false);
    const options = () => [...element.querySelectorAll<HTMLButtonElement>('button.option')];
    expect(options().map((option) => option.querySelector('.label')?.textContent)).toEqual(['Red', 'Blue', 'Apple', 'Pear', 'Plum']);
    expect(send().disabled).toBe(true);
    options()[1].click();
    await fixture.whenStable();
    expect(send().disabled).toBe(true);
    expect(element.querySelector('.left')?.textContent).toContain('One question left');
    options()[4].click();
    options()[2].click();
    await fixture.whenStable();
    const own = element.querySelectorAll<HTMLInputElement>('input.own')[1];
    own.value = 'Fig';
    own.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(options()[1].getAttribute('aria-checked')).toBe('true');
    expect(send().disabled).toBe(false);
    send().click();
    expect(sent).toEqual([{ allow: true, answers: ['Blue', 'Apple, Plum, Fig'] }]);
  });

  it('on a keyboard, digits pick in the question in focus, the next one after a single pick, and Enter sends', async () => {
    const { element, sent, press } = await mount(asked());
    await press('2');
    await press('1');
    await press('3');
    expect([...element.querySelectorAll('button.option.on .label')].map((label) => label.textContent)).toEqual(['Blue', 'Apple', 'Plum']);
    // The number past the options goes to the box for the person's own words.
    await press('4');
    expect(document.activeElement).toBe(element.querySelectorAll('input.own')[1]);
    await press('Enter', document.activeElement!);
    expect(sent).toEqual([{ allow: true, answers: ['Blue', 'Apple, Plum'] }]);
  });

  it('leaves keys typed elsewhere alone, and without keys takes none', async () => {
    const { sent, press } = await mount(asked());
    const box = document.body.appendChild(document.createElement('textarea'));
    await press('1', box);
    await press('Enter', box);
    box.remove();
    expect(sent).toEqual([]);
    const quiet = await mount(asked(), false);
    await quiet.press('1');
    expect(quiet.element.querySelector('button.option.on')).toBeNull();
  });

  it('takes its digits from an empty composer, which keeps the focus in a chat', async () => {
    const { element, press } = await mount(asked());
    const composer = document.body.appendChild(document.createElement('textarea'));
    composer.dataset['composer'] = '';
    await press('2', composer);
    expect([...element.querySelectorAll('button.option.on .label')].map((label) => label.textContent)).toEqual(['Blue']);
    composer.remove();
  });

  it('declines', async () => {
    const { element, sent } = await mount(asked());
    [...element.querySelectorAll<HTMLButtonElement>('.buttons .btn')].find((button) => button.textContent?.includes('Decline'))!.click();
    expect(sent).toEqual([{ allow: false }]);
  });

  it('shows what was answered, and where; one only the terminal asks points to the Console', async () => {
    const answered = await mount(asked({ ask: 'closed', done: true, answers: ['Red', null] }));
    expect(answered.element.querySelector('.said-line')?.textContent).toContain('Answered in the terminal');
    expect([...answered.element.querySelectorAll('.answer')].map((answer) => answer.textContent)).toEqual(['Red']);
    expect(answered.element.querySelector('button.option')).toBeNull();
    const declined = await mount(asked({ ask: 'denied', done: true, failed: true }));
    expect(declined.element.querySelector('.said-line')?.textContent).toContain('You declined to answer');
    const waiting = await mount(asked({ askId: null, ask: null }));
    expect(waiting.element.querySelector('.said-line')?.textContent).toContain('Claude asks in the terminal');
    expect([...waiting.element.querySelectorAll('.listed li')].map((li) => li.textContent)).toEqual(['Red', 'Blue', 'Apple', 'Pear', 'Plum']);
    (waiting.element.querySelector('.said-line .btn') as HTMLButtonElement).click();
    expect(waiting.consoles()).toBe(1);
  });
});
