import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Chat } from './api';
import { copyText } from './clipboard';
import type { MenuEntry } from './context-menu';
import { Live } from './live';
import { Shows } from './map/shows';
import { Voice } from './voice';

/** Where a chat's menu opens, and how it does what only that place can. */
export type ChatHere = {
  /** Runs an action, and shows what went wrong where the menu opened. */
  readonly act: (action: () => Promise<unknown>) => void;
  /** Renames the chat in place: in its header, or on its row. */
  readonly rename: () => void;
  /** Takes the place of the plain switch: the chat's own page keeps in sight what was. */
  readonly verbose?: () => void;
  /** The chat's own page (its ⋯ button), rather than a row standing for it elsewhere. */
  readonly page?: boolean;
};

/** What can be done to a chat from its menu: one list, on its row in the sidebar and under its ⋯ button. */
@Injectable({ providedIn: 'root' })
export class ChatActions {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly shows = inject(Shows);
  private readonly voice = inject(Voice);

  menu(chat: Chat, here: ChatHere): MenuEntry[] {
    const entries: MenuEntry[] = [];
    if (!here.page) entries.push({ label: 'Open in new tab', icon: 'open', run: () => this.openInTab(chat.id) });
    entries.push(
      { label: 'Open beside the map', icon: 'sheet', run: () => void this.besideMap(chat) },
      'separator',
      chat.status === 'stopped'
        ? { label: 'Start session', icon: 'play', run: () => here.act(() => this.start(chat.id)) }
        : { label: 'Stop session', icon: 'power', run: () => here.act(() => this.stop(chat.id)) },
      { label: 'Rename', icon: 'pencil', run: here.rename },
      {
        label: 'Verbose mode',
        icon: 'list',
        checked: chat.verbose,
        ...(here.page ? { keys: 'Ctrl+O' } : {}),
        run: here.verbose ?? (() => here.act(() => this.setVerbose(chat.id, !chat.verbose))),
      },
      ...(this.voice.supported
        ? [{ label: 'Voice mode', icon: 'mic' as const, checked: this.voice.on(chat.id), run: () => this.voice.set(chat.id, !this.voice.on(chat.id)) }]
        : []),
      'separator',
      { label: 'Copy resume command', icon: 'copy', run: () => void copyText(`claude --resume ${chat.sessionId}`) },
      { label: 'Copy terminal attach command', icon: 'terminal', run: () => void copyText(`tmux -L schematic attach -t ci-${chat.id}`) },
      'separator',
      { label: 'Archive', icon: 'archive', danger: true, run: () => here.act(() => this.archive(chat)) },
    );
    return entries;
  }

  openInTab(chatId: string): void {
    window.open(this.router.serializeUrl(this.router.createUrlTree(['/c', chatId])), '_blank', 'noopener');
  }

  /** Opens the project's map with this chat beside it. */
  async besideMap(chat: Chat): Promise<void> {
    this.shows.putBeside(chat.projectId, chat.id);
    await this.router.navigate(['/p', chat.projectId, 'map']);
  }

  async start(chatId: string): Promise<void> {
    this.live.remember(await this.api.start(chatId));
  }

  async stop(chatId: string): Promise<void> {
    this.live.remember(await this.api.stop(chatId));
  }

  async setVerbose(chatId: string, verbose: boolean): Promise<void> {
    this.live.remember(await this.api.setVerbose(chatId, verbose));
  }

  /** Archives the chat once confirmed; when it is the chat open, its project's page opens in its place. */
  async archive(chat: Chat): Promise<void> {
    if (!confirm(`Archive "${chat.title}"? Its claude session stops; the history stays.`)) return;
    this.live.remember(await this.api.archive(chat.id));
    if (this.router.url.split(/[?#]/)[0] === `/c/${chat.id}`) await this.router.navigate(['/p', chat.projectId]);
  }
}
