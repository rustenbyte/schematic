import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { atHand, atHandKey, ChatAtHand } from './at-hand';

describe('atHand', () => {
  const chats = [{ id: 'new' }, { id: 'old' }];

  it('is the chat chosen while it is there, else the latest', () => {
    expect(atHand(chats, 'old')?.id).toBe('old');
    expect(atHand(chats, 'archived')?.id).toBe('new');
    expect(atHand(chats, null)?.id).toBe('new');
    expect(atHand([], 'old')).toBeNull();
  });
});

describe('ChatAtHand', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the chat chosen in each project apart, across reloads', () => {
    const hand = TestBed.inject(ChatAtHand);
    hand.set('p1', 'c1');
    hand.set('p2', 'c2');
    expect(hand.chosen('p1')).toBe('c1');
    expect(hand.chosen('p2')).toBe('c2');
    expect(localStorage.getItem(atHandKey('p1'))).toBe('c1');
  });

  it('takes the chat the map kept beside it before, as the first at hand', () => {
    localStorage.setItem('ci.map.chat.p1', 'beside');
    const hand = TestBed.inject(ChatAtHand);
    expect(hand.chosen('p1')).toBe('beside');
    hand.set('p1', 'c1');
    expect(localStorage.getItem('ci.map.chat.p1')).toBeNull();
    expect(hand.chosen('p1')).toBe('c1');
  });
});
