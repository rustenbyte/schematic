import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chat, ChatEvent } from './api';
import { BACK_QUIET_MS, Live, QUIET_MS, RETRY_MS } from './live';

/** A browser's EventSource that connects to nothing: the test says what it hears. */
class FakeSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  static get last(): FakeSource {
    return FakeSource.all.at(-1)!;
  }
  readyState = FakeSource.CONNECTING;
  readonly query: URLSearchParams;

  constructor(url: string) {
    super();
    this.query = new URL(url, 'http://hub').searchParams;
    FakeSource.all.push(this);
  }
  close(): void {
    this.readyState = FakeSource.CLOSED;
  }
  says(name: string, data: unknown = {}): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
  opens(chats: Chat[] = []): void {
    this.readyState = FakeSource.OPEN;
    this.dispatchEvent(new Event('open'));
    this.says('chats', { chats });
    this.says('ready');
  }
  fails(readyState: number): void {
    this.readyState = readyState;
    this.dispatchEvent(new Event('error'));
  }
}

const chat = (id: string, changes: Partial<Chat> = {}) => ({ id, archived: false, status: 'idle', ...changes }) as Chat;
const event = (seq: number) => ({ seq, chatId: 'c1' }) as ChatEvent;

describe('Live', () => {
  let live: Live;
  const heard: number[] = [];
  const listener = { onEvent: (event: ChatEvent) => heard.push(event.seq), onDelta: () => undefined };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeSource);
    FakeSource.all = [];
    heard.length = 0;
    live = TestBed.inject(Live);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks for the stream past the service worker, which would end it for good when it is idle or the hub is away', () => {
    live.open(null);
    expect(FakeSource.last.query.has('ngsw-bypass')).toBe(true);
    live.open('c1', 7, listener);
    expect(Object.fromEntries(FakeSource.last.query)).toEqual({ 'ngsw-bypass': '1', chat: 'c1', after: '7' });
  });

  it('opens a stream the browser gave up on again, after the last event heard, until the hub is back', () => {
    live.open('c1', 7, listener);
    FakeSource.last.opens();
    FakeSource.last.says('event', event(8));
    FakeSource.last.says('event', event(9));
    expect(live.connected()).toBe(true);
    FakeSource.last.fails(FakeSource.CLOSED);
    expect(live.connected()).toBe(false);
    vi.advanceTimersByTime(RETRY_MS);
    expect(FakeSource.all.length).toBe(2);
    FakeSource.last.fails(FakeSource.CLOSED);
    vi.advanceTimersByTime(RETRY_MS);
    expect(FakeSource.all.length).toBe(3);
    expect(FakeSource.last.query.get('after')).toBe('9');
    FakeSource.last.opens();
    FakeSource.last.says('event', event(10));
    expect([live.connected(), live.resumed(), heard]).toEqual([true, 1, [8, 9, 10]]);
  });

  it('follows a workflow and a side chat beside it on one stream, each after its own last event, and tells each its own', () => {
    const aside: number[] = [];
    const beside = { onEvent: (one: ChatEvent) => aside.push(one.seq), onDelta: () => undefined };
    live.open('c1', 7, listener);
    live.open('s1', 3, beside);
    const { query } = FakeSource.last;
    expect([query.getAll('chat'), query.getAll('after')]).toEqual([['c1', 's1'], ['7', '3']]);
    FakeSource.last.opens();
    FakeSource.last.says('event', { ...event(8), chatId: 'c1' });
    FakeSource.last.says('event', { ...event(9), chatId: 's1' });
    expect([heard, aside]).toEqual([[8], [9]]);
    // Another side chat in its place, and then none.
    live.open('s2', 5, beside);
    expect([FakeSource.last.query.getAll('chat'), FakeSource.last.query.getAll('after')]).toEqual([['c1', 's2'], ['8', '5']]);
    live.leave(beside);
    expect(FakeSource.last.query.getAll('chat')).toEqual(['c1']);
  });

  it('leaves it to the browser where that tries again by itself', () => {
    live.open(null);
    FakeSource.last.opens();
    FakeSource.last.fails(FakeSource.CONNECTING);
    vi.advanceTimersByTime(RETRY_MS * 3);
    expect(FakeSource.all.length).toBe(1);
    FakeSource.last.opens();
    expect(live.resumed()).toBe(1);
  });

  it('opens it again once it is silent for too long, and not while it pings', () => {
    live.open(null);
    FakeSource.last.opens();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(20_000);
      FakeSource.last.says('ping');
    }
    expect(FakeSource.all.length).toBe(1);
    vi.advanceTimersByTime(QUIET_MS + 10_000);
    expect(FakeSource.all.length).toBe(2);
    expect(live.connected()).toBe(false);
  });

  it('opens it again at once on coming back to the app after a missed ping, and when the device is online again', () => {
    live.open(null);
    FakeSource.last.opens();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSource.all.length).toBe(1);
    // A phone asleep: the time passes, and no timer runs.
    vi.setSystemTime(Date.now() + BACK_QUIET_MS + 1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSource.all.length).toBe(2);
    window.dispatchEvent(new Event('online'));
    expect(FakeSource.all.length).toBe(3);
  });

  it('takes the chats a stream opens with for what it held: a request answered or a chat archived meanwhile is gone', () => {
    live.open(null);
    FakeSource.last.opens([chat('c1', { status: 'waiting' }), chat('c2'), chat('c3')]);
    live.remember(chat('old', { archived: true }));
    live.forget('c3');
    FakeSource.last.fails(FakeSource.CLOSED);
    vi.advanceTimersByTime(RETRY_MS);
    FakeSource.last.opens([chat('c1', { status: 'busy' }), chat('c3')]);
    expect([...live.chats().values()].map((one) => [one.id, one.status])).toEqual([
      ['old', 'idle'],
      ['c1', 'busy'],
    ]);
  });
});
