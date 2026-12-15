import { describe, expect, it } from 'vitest';
import type { MapShow } from '../api';
import { isPlanned, marksLine, marksOf } from './proposal';

const show: MapShow = {
  chatId: 'c',
  state: 'working',
  sheet: 'shop',
  level: 'component',
  parts: [],
  wires: [],
  note: '',
  elements: [
    { id: 'shop.store.Store', title: 'Store', kind: 'class', path: 'shop/store.py' },
    { id: 'shop.app', title: 'app', kind: 'module', path: 'shop/app.py' },
  ],
  proposal: {
    added: [
      {
        name: 'notes.py',
        id: 'shop.notes',
        title: 'notes',
        kind: 'module',
        holder: 'shop',
        path: 'shop/notes.py',
      },
    ],
    changed: ['shop.store.Store'],
    removed: ['shop.app'],
    members: [{ part: 'shop.store.Store', name: 'remove', status: 'added' }],
    calls: [
      {
        source: 'shop.notes',
        source_method: '',
        target: 'shop.store.Store',
        target_method: 'remove',
        status: 'added',
      },
      {
        source: 'shop.app',
        source_method: 'main',
        target: 'shop.store.Store',
        target_method: 'add',
        status: 'removed',
      },
    ],
  },
  at: 1,
};

describe('a proposal on the map', () => {
  it('names what the plan adds, changes and removes, functions by their part, and counts the calls', () => {
    const marks = marksOf(show)!;
    expect(marks).toEqual({
      added: ['notes', 'Store.remove()'],
      changed: ['Store'],
      removed: ['app'],
      calls: '+1 −1 calls',
    });
    expect(marksLine(marks)).toBe('+ notes, + Store.remove(), Δ Store, − app · +1 −1 calls');
    expect(marksLine({ added: [], changed: [], removed: [], calls: '+1 call' })).toBe('+1 call');
  });

  it('is no proposal for a plain show, or one from before proposals', () => {
    expect(marksOf({ ...show, proposal: null })).toBeNull();
    const { proposal: _proposal, ...older } = show;
    expect(marksOf(older)).toBeNull();
  });

  it('tells a planned part from a scanned one', () => {
    expect(isPlanned(show.proposal ?? null, 'shop.notes')).toBe(true);
    expect(isPlanned(show.proposal ?? null, 'shop.app')).toBe(false);
    expect(isPlanned(null, 'shop.notes')).toBe(false);
  });
});
