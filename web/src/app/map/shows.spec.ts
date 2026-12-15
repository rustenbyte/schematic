import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { MapShow } from '../api';
import { Shows } from './shows';

const show: MapShow = {
  chatId: 'c1',
  state: 'working',
  sheet: 'hub',
  level: 'container',
  parts: ['hub.chats'],
  wires: [],
  note: 'Here',
  elements: [],
  at: 1,
};

describe('Shows', () => {
  it('gives a show asked for from a chat to its own project’s map, once', () => {
    const shows = TestBed.inject(Shows);
    shows.ask('p1', show);
    expect(shows.take('p2')).toBeNull();
    expect(shows.take('p1')).toBe(show);
    expect(shows.take('p1')).toBeNull();
  });
});
