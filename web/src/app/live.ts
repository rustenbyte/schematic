import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { AppView, Chain, Chat, ChatEvent, Delta, GitHubView, Limits, MapView, Shown } from './api';

type Listener = { onEvent: (event: ChatEvent) => void; onDelta: (delta: Delta) => void };

/** The hub says something every 20 s (its `ping`): silence for this long is a connection lost without a word. */
export const QUIET_MS = 50_000;
/** On coming back to the app (a phone woken, a tab returned to), one ping missed is enough to open it again. */
export const BACK_QUIET_MS = 25_000;
/** How long a stream that was refused waits before it is asked for again: as the hub's own `retry` has the browser do. */
export const RETRY_MS = 2_000;
const LOOK_MS = 10_000;

/**
 * The hub's live stream: one EventSource, for every chat's changes and the account's limits, and for the events and
 * streaming text of the chats open: a workflow's, and a side chat beside it. The browser reconnects by itself where a connection breaks, but gives
 * up for good on an answer that is an error (a proxy's while the hub restarts), and hears nothing of one that is lost
 * silently (a phone asleep, another network). Those are opened again here, after the last event heard.
 */
@Injectable({ providedIn: 'root' })
export class Live {
  /** The latest of each chat the stream told of. */
  readonly chats = signal<ReadonlyMap<string, Chat>>(new Map());
  /** The chats taken away since the app opened: new workflows left with nothing sent. */
  readonly gone = signal<ReadonlySet<string>>(new Set());
  readonly limits = signal<Limits | null>(null);
  /** The latest of each project's map the stream told of, by the project's folder. */
  readonly maps = signal<ReadonlyMap<string, MapView>>(new Map());
  /** The latest of each project's GitHub the stream told of (as gh read it), by the project's folder. */
  readonly github = signal<ReadonlyMap<string, GitHubView>>(new Map());
  /** The latest of each chat's app the stream told of: its servers starting, running, stopping, their output. */
  readonly apps = signal<ReadonlyMap<string, AppView>>(new Map());
  /** The latest thing a chat's Claude showed on a surface of a project (its map, its files), with the project's folder. */
  readonly shown = signal<Shown | null>(null);
  /** When each chat's Claude last showed something on each surface (`chatId surface`), as this device heard it. */
  readonly lastShows = signal<ReadonlyMap<string, number>>(new Map());
  /** The chain the stream told of last: as it stands now, or a draft another took the place of. */
  readonly chain = signal<Chain | null>(null);
  readonly connected = signal(false);
  /** How often the stream came back after it was lost: what it does not tell again is worth asking for then. */
  readonly resumed = signal(0);

  private readonly destroyed = inject(DestroyRef);
  private source: EventSource | null = null;
  /** The chats open, by who listens: each with the last of its events heard, which a stream opened again goes on after. */
  private readonly following = new Map<Listener, { chatId: string; after: number }>();
  private heardAt = 0;
  private lost = false;
  private watching = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  /** Streams everything, and `chatId`'s events after `after` to `listener`, in the place of what that one heard. */
  open(chatId: string | null = null, after = 0, listener: Listener | null = null): void {
    if (chatId === null || listener === null) {
      if (this.source !== null) return;
    } else {
      if (this.source !== null && this.following.get(listener)?.chatId === chatId) return;
      this.following.set(listener, { chatId, after });
    }
    this.connect();
    this.watch();
  }

  /** Opens the stream, in the place of the one there is. */
  private connect(): void {
    clearTimeout(this.retry);
    this.source?.close();
    // Past Angular's service worker. Firefox stops a worker left idle for 30 s, and a stream that came through it ends
    // with it; and the worker answers 504 while the hub is away. After either the browser never tries again.
    const query = new URLSearchParams({ 'ngsw-bypass': '1' });
    for (const { chatId, after } of this.following.values()) {
      query.append('chat', chatId);
      query.append('after', String(after));
    }
    const source = new EventSource(`/api/stream?${query}`);
    this.source = source;
    this.heardAt = Date.now();
    const heard = () => (this.heardAt = Date.now());
    for (const name of ['open', 'ping', 'ready', 'chats', 'chat', 'event', 'delta']) source.addEventListener(name, heard);
    source.addEventListener('open', () => this.connected.set(true));
    source.addEventListener('error', () => {
      if (this.source !== source) return;
      this.connected.set(false);
      this.lost = true;
      if (source.readyState !== EventSource.CLOSED) return; // the browser tries again
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), RETRY_MS);
    });
    source.addEventListener('ready', () => {
      if (!this.lost) return;
      this.lost = false;
      this.resumed.update((times) => times + 1);
    });
    source.addEventListener('chats', (message) => {
      this.stand((JSON.parse((message as MessageEvent).data) as { chats: Chat[] }).chats);
    });
    source.addEventListener('chat', (message) => {
      this.remember((JSON.parse((message as MessageEvent).data) as { chat: Chat }).chat);
    });
    source.addEventListener('gone', (message) => {
      const { chatId } = JSON.parse((message as MessageEvent).data) as { chatId: string };
      this.forget(chatId);
    });
    source.addEventListener('limits', (message) => {
      const { rateLimits, at } = JSON.parse((message as MessageEvent).data) as Limits;
      this.limits.set({ rateLimits, at });
    });
    source.addEventListener('map', (message) => {
      const { projectPath, map } = JSON.parse((message as MessageEvent).data) as { projectPath: string; map: MapView };
      this.maps.update((maps) => new Map(maps).set(projectPath, map));
    });
    source.addEventListener('github', (message) => {
      const { projectPath, github } = JSON.parse((message as MessageEvent).data) as { projectPath: string; github: GitHubView };
      this.github.update((all) => new Map(all).set(projectPath, github));
    });
    source.addEventListener('app', (message) => {
      const { projectPath, chatId, app } = JSON.parse((message as MessageEvent).data) as { projectPath: string; chatId: string | null; app: AppView };
      this.apps.update((all) => new Map(all).set(chatId ?? projectPath, app));
    });
    source.addEventListener('chain', (message) => {
      this.chain.set((JSON.parse((message as MessageEvent).data) as { chain: Chain }).chain);
    });
    source.addEventListener('show', (message) => {
      const { projectPath, surface, show } = JSON.parse((message as MessageEvent).data) as Shown;
      this.shown.set({ projectPath, surface, show } as Shown);
      // Shown on the project's own app, it is not in the workflow's App view: that one gets no dot for it.
      if (surface === 'app' && show.shared) return;
      this.lastShows.update((last) => new Map(last).set(`${show.chatId} ${surface}`, Date.now()));
    });
    source.addEventListener('event', (message) => {
      if (this.source !== source) return;
      const event = JSON.parse((message as MessageEvent).data) as ChatEvent;
      for (const [listener, chat] of this.following) {
        if (chat.chatId !== event.chatId) continue;
        chat.after = Math.max(chat.after, event.seq);
        listener.onEvent(event);
      }
    });
    source.addEventListener('delta', (message) => {
      if (this.source !== source) return;
      const delta = JSON.parse((message as MessageEvent).data) as Delta;
      for (const [listener, chat] of this.following) if (chat.chatId === delta.chatId) listener.onDelta(delta);
    });
  }

  /** Looks after the stream from its first opening on: silent for too long, or back at the app, it is opened again. */
  private watch(): void {
    if (this.watching) return;
    this.watching = true;
    const back = () => document.visibilityState === 'visible' && this.check(BACK_QUIET_MS);
    const online = () => this.reopen();
    const timer = setInterval(() => this.check(QUIET_MS), LOOK_MS);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    window.addEventListener('online', online);
    this.destroyed.onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.retry);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
      window.removeEventListener('online', online);
      this.source?.close();
    });
  }

  private check(quiet: number): void {
    if (this.source?.readyState === EventSource.CLOSED || Date.now() - this.heardAt > quiet) this.reopen();
  }

  private reopen(): void {
    this.connected.set(false);
    this.lost = true;
    this.connect();
  }

  /** Stops streaming a chat's events, keeping the rest. */
  leave(listener: Listener): void {
    if (this.following.delete(listener)) this.connect();
  }

  remember(chat: Chat): void {
    if (this.gone().has(chat.id)) return;
    this.chats.update((chats) => new Map(chats).set(chat.id, chat));
  }

  /** Every current chat as it stands, which each stream opens with: what was heard before gives way to it. */
  private stand(current: readonly Chat[]): void {
    const gone = this.gone();
    this.chats.update((held) => {
      const chats = new Map([...held].filter(([, chat]) => chat.archived));
      for (const chat of current) if (!gone.has(chat.id)) chats.set(chat.id, chat);
      return chats;
    });
  }

  /** A chat taken away: no list shows it any more. */
  forget(chatId: string): void {
    if (this.gone().has(chatId)) return;
    this.gone.update((gone) => new Set(gone).add(chatId));
    this.chats.update((chats) => {
      const left = new Map(chats);
      left.delete(chatId);
      return left;
    });
  }
}
