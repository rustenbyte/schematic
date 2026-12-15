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
  it('gives a show asked for from a chat to its own workflow’s schema, once', () => {
    const shows = TestBed.inject(Shows);
    shows.ask(show);
    expect(shows.take('c2')).toBeNull();
    expect(shows.take('c1')).toBe(show);
    expect(shows.take('c1')).toBeNull();
  });
});

describe('Shows on GitHub', () => {
  it('gives a show asked for from a chat to its own workflow’s GitHub, once', () => {
    const shows = TestBed.inject(Shows);
    const github = { chatId: 'c1', view: 'issues', milestone: null, project: null, lit: [], where: 'the issues and pull requests', note: '', at: 1 } as const;
    shows.askGitHub({ ...github, lit: [] });
    expect(shows.takeGitHub('c2')).toBeNull();
    expect(shows.takeGitHub('c1')?.view).toBe('issues');
    expect(shows.takeGitHub('c1')).toBeNull();
  });
});
