import { describe, expect, it } from 'vitest';
import { markAsked, whereOf } from './find';

describe('what a search of the schema found', () => {
  it('marks what was asked for in a name, whatever its case', () => {
    expect(markAsked('GraphStore', 'store')).toEqual([
      { text: 'Graph', hit: false },
      { text: 'Store', hit: true },
    ]);
    expect(markAsked('store.py', 'STORE')).toEqual([
      { text: 'store', hit: true },
      { text: '.py', hit: false },
    ]);
  });

  it('marks the last word asked: the words before it only say where', () => {
    expect(markAsked('place_order', 'backend  order ')).toEqual([
      { text: 'place_', hit: false },
      { text: 'order', hit: true },
    ]);
  });

  it('marks the last step of a path or of a full name', () => {
    expect(markAsked('store.py', 'services/store.py')).toEqual([{ text: 'store.py', hit: true }]);
    expect(markAsked('store.py', 'services\\store')).toEqual([
      { text: 'store', hit: true },
      { text: '.py', hit: false },
    ]);
    expect(markAsked('Store.add', 'services.store.Store.add')).toEqual([
      { text: 'Store.', hit: false },
      { text: 'add', hit: true },
    ]);
  });

  it('marks nothing in a name that was found by where it is', () => {
    expect(markAsked('Symptom', 'ledger')).toEqual([{ text: 'Symptom', hit: false }]);
    expect(markAsked('Symptom', '')).toEqual([{ text: 'Symptom', hit: false }]);
  });

  it('shows a path below the folder the schema is of, with / between its folders', () => {
    expect(whereOf('/code/shop/src/shop/store.py', '/code/shop/src')).toBe('shop/store.py');
    expect(whereOf('\\\\server\\dev\\shop\\src\\shop\\store.py', '\\\\server\\dev\\shop\\src')).toBe('shop/store.py');
    expect(whereOf('/elsewhere/clock.py', '/code/shop/src')).toBe('/elsewhere/clock.py');
    expect(whereOf('/code/shop/src/store.py', '')).toBe('/code/shop/src/store.py');
  });
});
