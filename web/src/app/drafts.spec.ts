import { beforeEach, describe, expect, it } from 'vitest';
import { addToDraft, draftKey } from './drafts';

describe('addToDraft', () => {
  beforeEach(() => localStorage.clear());

  it('starts a draft, with a space for what is typed next', () => {
    addToDraft('c1', 'About `hub.chats`:');
    expect(localStorage.getItem(draftKey('c1'))).toBe('About `hub.chats`: ');
  });

  it('goes on after a blank line from what is there', () => {
    localStorage.setItem(draftKey('c1'), 'Why is this slow?  \n');
    addToDraft('c1', 'About `hub.chats`:');
    expect(localStorage.getItem(draftKey('c1'))).toBe('Why is this slow?\n\nAbout `hub.chats`: ');
  });

  it('keeps each chat to its own draft', () => {
    addToDraft('c1', 'one');
    addToDraft('c2', 'two');
    expect([localStorage.getItem(draftKey('c1')), localStorage.getItem(draftKey('c2'))]).toEqual(['one ', 'two ']);
  });
});
