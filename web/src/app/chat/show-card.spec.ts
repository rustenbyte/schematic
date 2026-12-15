import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import type { GitHubShow } from '../api';
import type { Item } from '../chat-model';
import { Shows } from '../map/shows';
import { ChatAtHand } from '../workbench/at-hand';
import { linesOf, ShowCard } from './show-card';

describe('linesOf', () => {
  it('says the lines a show of the files marks', () => {
    expect(linesOf({ line: null, end: null })).toBe('');
    expect(linesOf({ line: 7, end: null })).toBe('line 7');
    expect(linesOf({ line: 7, end: 12 })).toBe('lines 7–12');
  });
});

describe('a show on GitHub', () => {
  const show: GitHubShow = {
    chatId: 'c1',
    view: 'board',
    milestone: null,
    project: 3,
    lit: [
      { number: 1, title: 'Checkout fails' },
      { number: 2, title: 'Totals round wrong' },
    ],
    where: 'the board of “Shop”',
    note: 'These two block checkout',
    at: 1,
  };
  const item = {
    kind: 'tool',
    id: 'u1',
    tool: 'mcp__hub-link__github_show',
    input: { items: [1, 2], view: 'board', note: 'These two block checkout' },
    agent: false,
    result: { ok: true, text: 'Shown on GitHub', show },
  } as unknown as Extract<Item, { kind: 'tool' }>;

  it('says where and what Claude lit, and opens the project’s GitHub with this chat at hand', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(ShowCard);
    fixture.componentRef.setInput('item', item);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('surface', 'github');
    fixture.detectChanges();
    const card = fixture.nativeElement as HTMLElement;
    expect(card.querySelector('.note')?.textContent).toBe('These two block checkout');
    expect(card.querySelector('.what')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'On GitHub: the board of “Shop” — #1 Checkout fails, #2 Totals round wrong',
    );
    card.querySelector<HTMLButtonElement>('button.show')!.click();
    expect(TestBed.inject(ChatAtHand).chosen('p1')).toBe('c1');
    expect(TestBed.inject(Shows).takeGitHub('p1')).toBe(show);
    expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'github']);
  });
});
