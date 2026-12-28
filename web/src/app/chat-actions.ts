import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Chat } from './api';
import { Together } from './app-surface/together';
import { copyText } from './clipboard';
import type { MenuEntry } from './context-menu';
import { needsYou } from './format';
import { Live } from './live';
import { inWords } from './pages/chain-order';
import { Voice } from './voice';

/** Where a chat's menu opens, and how it does what only that place can. */
export type ChatHere = {
  /** Runs an action, and shows what went wrong where the menu opened. */
  readonly act: (action: () => Promise<unknown>) => void;
  /** Renames the chat in place: in its header, or on its row. */
  readonly rename: () => void;
  /** Takes the place of the plain switch: the chat's own page keeps in sight what was. */
  readonly verbose?: () => void;
  /** Branches a side chat off from now, on the page that shows it beside. */
  readonly branchOff?: () => void;
  /** The chat's own page (its ⋯ button), rather than a row standing for it elsewhere. */
  readonly page?: boolean;
};

/** Workflows by their titles: the first three, and how many more. */
function named(chats: readonly Chat[]): string {
  const titles = chats.slice(0, 3).map((chat) => `"${chat.title}"`);
  if (chats.length > 3) titles.push(`${chats.length - 3} more`);
  return inWords(titles);
}

/** What archiving asks first: of several, it names those that are not done (work to accept, a question, Claude at work). */
export function archiveQuestion(chats: readonly Chat[]): string {
  const [only] = chats;
  if (only !== undefined && chats.length === 1) return `Archive "${only.title}"? Its claude session and its app stop; the history stays.`;
  const presented = chats.filter((chat) => (chat.review ?? null) !== null);
  const asking = chats.filter((chat) => needsYou(chat) && !presented.includes(chat));
  const working = chats.filter((chat) => (chat.status === 'busy' || chat.status === 'starting') && !needsYou(chat));
  return [
    `Archive ${chats.length} workflows? Their claude sessions and apps stop; the history stays.`,
    ...(presented.length > 0 ? [`With work you have not accepted: ${named(presented)}.`] : []),
    ...(asking.length > 0 ? [`Waiting for your answer: ${named(asking)}.`] : []),
    ...(working.length > 0 ? [`Claude is still working in ${named(working)}.`] : []),
  ].join('\n\n');
}

/** What can be done to a workflow from its menu: one list, on its row in the sidebar and under its chat's ⋯ button. */
@Injectable({ providedIn: 'root' })
export class ChatActions {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly voice = inject(Voice);
  private readonly together = inject(Together);

  menu(chat: Chat, here: ChatHere): MenuEntry[] {
    const entries: MenuEntry[] = [];
    if (!here.page) entries.push({ label: 'Open in new tab', icon: 'open', run: () => this.openInTab(chat.id) }, 'separator');
    if (here.branchOff !== undefined) entries.push({ label: 'Branch off a side chat', icon: 'branch', keys: '⌥B', disabled: !chat.launched, run: here.branchOff }, 'separator');
    entries.push(...this.session(chat, here), 'separator', { label: 'Archive', icon: 'archive', danger: true, run: () => here.act(() => this.archive(chat)) });
    return entries;
  }

  /** A side chat's menu, in its head: as a workflow's, without what is the workflow's alone. */
  sideMenu(chat: Chat, here: ChatHere): MenuEntry[] {
    return this.session(chat, here);
  }

  /** What any chat has: its session, its name, how it shows, and the ways to it in a terminal. */
  private session(chat: Chat, here: ChatHere): MenuEntry[] {
    return [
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
      // Not where it works in the project's own folder: it has no changes of its own to put in. A side chat's are its workflow's.
      ...(chat.branch != null && (chat.parent ?? null) === null ? [{ label: "Open in the project's app", icon: 'monitor' as const, run: () => here.act(() => this.openInApp(chat)) }] : []),
      'separator',
      { label: 'Copy resume command', icon: 'copy', run: () => void copyText(`claude --resume ${chat.sessionId}`) },
      { label: 'Copy terminal attach command', icon: 'terminal', run: () => void copyText(`tmux -L schematic attach -t ci-${chat.id}`) },
    ];
  }

  openInTab(chatId: string): void {
    window.open(this.router.serializeUrl(this.router.createUrlTree(['/c', chatId])), '_blank', 'noopener');
  }

  /** Puts the workflow in the project's own app, beside those in it already, and goes there with its chat open. */
  async openInApp(chat: Chat): Promise<void> {
    await this.together.take(chat.projectId, chat.id);
    await this.router.navigate(['/p', chat.projectId, 'app']);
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
    if (!confirm(archiveQuestion([chat]))) return;
    this.live.remember(await this.api.archive(chat.id));
    if (this.router.url.split(/[?#]/)[0] === `/c/${chat.id}`) await this.router.navigate(['/p', chat.projectId]);
  }

  /** Archives the workflows together, once confirmed, and says whether it did; throws where some could not be. */
  async archiveMany(chats: readonly Chat[]): Promise<boolean> {
    if (chats.length === 0 || !confirm(archiveQuestion(chats))) return false;
    const { archived, failed } = await this.api.archiveMany(chats.map((chat) => chat.id));
    for (const chat of archived) this.live.remember(chat);
    const [first] = failed;
    if (first !== undefined) {
      const not = chats.filter((chat) => failed.some((one) => one.id === chat.id));
      throw new Error(`Not archived: ${named(not)}. ${first.error}`);
    }
    return true;
  }
}
