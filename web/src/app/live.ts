import { Injectable, signal } from '@angular/core';
import type { AppView, Chain, Chat, ChatEvent, Delta, GitHubView, Limits, MapView, Shown } from './api';

type Listener = { onEvent: (event: ChatEvent) => void; onDelta: (delta: Delta) => void };

/**
 * The hub's live stream: one EventSource, for every chat's changes and the account's limits, and for one chat's
 * events and streaming text while a chat is open. The browser reconnects by itself and says the last event it had.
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
  /** The latest of each chain the stream told of, by its id: drafted, edited, a step on, paused, done. */
  readonly chains = signal<ReadonlyMap<string, Chain>>(new Map());
  /** The latest thing a chat's Claude showed on a surface of a project (its map, its files), with the project's folder. */
  readonly shown = signal<Shown | null>(null);
  /** When each chat's Claude last showed something on each surface (`chatId surface`), as this device heard it. */
  readonly lastShows = signal<ReadonlyMap<string, number>>(new Map());
  readonly connected = signal(false);

  private source: EventSource | null = null;
  private chatId: string | null = null;
  private listener: Listener | null = null;

  /** Streams everything, and `chatId`'s events after `after` to `listener`. */
  open(chatId: string | null = null, after = 0, listener: Listener | null = null): void {
    if (this.source !== null && this.chatId === chatId && this.listener === listener) return;
    this.source?.close();
    this.chatId = chatId;
    this.listener = listener;
    const query = new URLSearchParams();
    if (chatId !== null) {
      query.set('chat', chatId);
      query.set('after', String(after));
    }
    const source = new EventSource(`/api/stream?${query}`);
    this.source = source;
    source.addEventListener('open', () => this.connected.set(true));
    source.addEventListener('error', () => this.connected.set(false));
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
      const { chatId, app } = JSON.parse((message as MessageEvent).data) as { chatId: string; app: AppView };
      this.apps.update((all) => new Map(all).set(chatId, app));
    });
    source.addEventListener('chain', (message) => {
      this.rememberChain((JSON.parse((message as MessageEvent).data) as { chain: Chain }).chain);
    });
    source.addEventListener('show', (message) => {
      const { projectPath, surface, show } = JSON.parse((message as MessageEvent).data) as Shown;
      this.shown.set({ projectPath, surface, show } as Shown);
      this.lastShows.update((last) => new Map(last).set(`${show.chatId} ${surface}`, Date.now()));
    });
    source.addEventListener('event', (message) => {
      if (this.source === source) this.listener?.onEvent(JSON.parse((message as MessageEvent).data) as ChatEvent);
    });
    source.addEventListener('delta', (message) => {
      if (this.source === source) this.listener?.onDelta(JSON.parse((message as MessageEvent).data) as Delta);
    });
  }

  /** Stops streaming a chat's events, keeping the rest. */
  leave(listener: Listener): void {
    if (this.listener === listener) this.open(null);
  }

  remember(chat: Chat): void {
    if (this.gone().has(chat.id)) return;
    this.chats.update((chats) => new Map(chats).set(chat.id, chat));
  }

  /** A chain as the hub has it now, from the stream or an answer: the newest of the two stays. */
  rememberChain(chain: Chain): void {
    const known = this.chains().get(chain.id);
    if (known !== undefined && known.at > chain.at) return;
    this.chains.update((chains) => new Map(chains).set(chain.id, chain));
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
