import { describe, expect, it } from 'vitest';
import { isHelpKey, isWriting } from './keys';

function press(key: string, target: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  let seen: KeyboardEvent | null = null;
  target.addEventListener('keydown', (event) => (seen = event as KeyboardEvent), { once: true });
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  return seen as unknown as KeyboardEvent;
}

describe('the help key', () => {
  it('is ? outside a text field', () => {
    const div = document.createElement('div');
    document.body.append(div);
    expect(isHelpKey(press('?', div, { shiftKey: true }))).toBe(true);
    expect(isHelpKey(press('/', div))).toBe(false);
    expect(isHelpKey(press('?', div, { metaKey: true }))).toBe(false);
    div.remove();
  });

  it('is only a character where one is being typed', () => {
    for (const tag of ['input', 'textarea', 'select']) {
      const field = document.createElement(tag);
      document.body.append(field);
      expect(isHelpKey(press('?', field))).toBe(false);
      field.remove();
    }
  });
});

describe('writing', () => {
  it('is any field, but the composer only once something is typed in it', () => {
    const input = document.createElement('input');
    const composer = document.createElement('textarea');
    composer.dataset['composer'] = '';
    const other = document.createElement('textarea');
    expect(isWriting(input)).toBe(true);
    expect(isWriting(other)).toBe(true);
    expect(isWriting(composer)).toBe(false);
    composer.value = 'y';
    expect(isWriting(composer)).toBe(true);
    expect(isWriting(document.createElement('div'))).toBe(false);
  });
});
