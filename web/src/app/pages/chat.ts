import { NgTemplateOutlet } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Answer, type Chat, type ChatEvent, type Delta, type Side } from '../api';
import { AskCard } from '../chat/ask-card';
import { AttachedFiles } from '../chat/attached-files';
import { QuestionCard } from '../chat/question-card';
import { PlanCard } from '../chat/plan-card';
import { WorkCard } from '../chat/work-card';
import { Changes, fileChanges } from '../chat/changes';
import { Composer, type Engine } from '../chat/composer';
import { Console } from '../chat/console';
import { isGoToFile, isSearchFiles } from '../files/browser';
import { FileOpener } from '../files/opener';
import { inProject } from '../files/paths';
import { StepsLine } from '../chat/steps';
import { TerminalWait } from '../chat/terminal-wait';
import { Icon } from '../icon';
import { ToolRow } from '../chat/tool-row';
import { ShowCard } from '../chat/show-card';
import { SideChatsPanel } from '../chat/side-chats';
import { SideNoteCard } from '../chat/side-note-card';
import { branchAt, ChatModel, isShow, quiet, type Entry, type Item } from '../chat-model';
import { copyText } from '../clipboard';
import { ChatActions } from '../chat-actions';
import { ContextMenu, type MenuEntry } from '../context-menu';
import { addToDraft, draftKey } from '../drafts';
import { TitleEdit } from '../workbench/views';
import type { DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { modelName, openSides, seconds, sideState, tokens } from '../format';
import { isDictateKey, isWriting } from '../keys';
import { readFor, Voice } from '../voice';
import { Layout } from '../layout';
import { Live } from '../live';
import { Markdown } from '../markdown';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';

type Panel = 'changes' | 'side' | 'console';
type EndItem = Extract<Item, { kind: 'end' }>;

/** How many of a chat's latest events open with it; the rest on request. */
const FIRST_EVENTS = 800;


@Component({
  selector: 'app-chat',
  imports: [NgTemplateOutlet, Workbench, DockTabBody, Markdown, ToolRow, ShowCard, AskCard, QuestionCard, PlanCard, WorkCard, Composer, AttachedFiles, SideNoteCard, SideChatsPanel, Changes, Console, StepsLine, TerminalWait, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown)': 'onKey($event)',
    '(document:keyup)': 'onKeyUp($event)',
    '(pointerdown)': 'touched($event)',
    '(focusin)': 'touched($event)',
    '[class.embedded]': 'embedded()',
  },
  providers: [FileOpener],
  template: `
    @if (embedded()) {
      <ng-container [ngTemplateOutlet]="conversation" />
    } @else {
    <app-workbench surface="chat" surfaceLabel="Chat" surfaceIcon="chat" initial="changes" [defaultWidth]="460" [projectId]="chat()?.projectId ?? ''" [chatId]="chatId()" [tabs]="tabs()" [back]="chat() ? ['/p', chat()!.projectId] : ['/']">
      <ng-container ngProjectAs="[workbenchEnd]">
      @if (context(); as ctx) {
        <span class="ctx" [title]="ctx.title" role="meter" [attr.aria-valuenow]="ctx.percent" aria-valuemin="0" aria-valuemax="100" aria-label="Context used">
          @if (layout.wide()) {
            <span class="ctx-label">Context</span>
          }
          <span class="meter" [class.hot]="ctx.percent >= 80"><span [style.width.%]="ctx.percent"></span></span>
          <span class="ctx-pct">{{ ctx.percent }}%</span>
        </span>
      }
      @if (layout.wide()) {
        @if (cost(); as usd) {
          <span class="cost" title="What this session would cost on the API. Your subscription covers it.">{{ usd }}</span>
        }
        <button
          class="icon-btn"
          [class.on]="verbose()"
          [attr.aria-pressed]="verbose()"
          (click)="toggleVerbose()"
          aria-label="Verbose mode"
          [title]="verbose() ? 'Verbose: every step shows. Ctrl+O folds them away' : 'Quiet: steps fold into one line. Ctrl+O shows them all'"
        >
          <app-icon name="list" [size]="16" />
        </button>
      }
      <button
        #more
        type="button"
        class="icon-btn"
        [class.on]="contextMenu.isFrom(more)"
        (click)="openMore(more)"
        aria-label="More"
        aria-haspopup="menu"
        [attr.aria-expanded]="contextMenu.isFrom(more)"
      >
        <app-icon name="more" [size]="18" />
      </button>
      </ng-container>
      <ng-container [ngTemplateOutlet]="conversation" />
      <ng-template dockTab="changes"><app-changes [items]="items()" [root]="root()" /></ng-template>
      <ng-template dockTab="side" fill>
        @if (chat(); as workflow) {
          <app-side-chats [chat]="workflow" />
        }
      </ng-template>
      <ng-template dockTab="console"><app-console [chatId]="chatId()" [running]="running()" /></ng-template>
    </app-workbench>
    }

    <ng-template #conversation>
      <section
        class="conversation"
        (dragover)="dragOver($event)"
        (dragleave)="dragLeave($event)"
        (drop)="dropped($event)"
      >
        @if (dropping()) {
          <div class="drop" aria-hidden="true"><app-icon name="paperclip" [size]="18" [stroke]="2" /> Drop to attach to your message</div>
        }
        <div class="scroller" #scroller (scroll)="onScroll()">
          <div class="items" [attr.aria-busy]="!loaded()" (pointerdown)="pressed($event)" (contextmenu)="openAt($event)">
            @if (partial()) {
              <button class="btn small earlier" (click)="loadAll()"><app-icon name="chevron-down" [size]="14" /> Show earlier messages</button>
            }
            @for (item of shown(); track item.key) {
              @if (item.kind === 'steps') {
                <app-steps [attr.data-item]="item.items[0]?.key" [steps]="item" (toggled)="toggleSteps(item.key)" />
              } @else if (item.kind === 'prompt') {
                <div class="prompt" [class.command]="item.command" [attr.data-anchor]="item.key" [attr.data-item]="item.key">
                  @if (item.command) {
                    <div class="bubble"><app-icon name="terminal" [size]="13" /> {{ item.text }}</div>
                  } @else if (item.text) {
                    <div class="bubble">{{ item.text }}</div>
                  }
                  @if (item.conclusion; as conclusion) {
                    <app-side-note [conclusion]="conclusion" [known]="sideOf(conclusion.side) !== null" (opened)="showSideChat(conclusion.side)" />
                  }
                  @if (item.files.length) {
                    <app-attached-files [chatId]="chatId()" [files]="item.files" />
                  }
                  @if (item.spoken) {
                    <span class="origin spoken"><app-icon name="mic" [size]="11" [stroke]="2" /> spoken</span>
                  }
                  @if (item.origin !== 'composer') {
                    <span class="origin">from {{ item.origin }}</span>
                  }
                </div>
              } @else if (item.kind === 'text') {
                <div class="answer" [attr.data-item]="item.key" [class.agent]="item.agent" [class.streaming]="item.streaming"><app-markdown [text]="item.text" /></div>
              } @else if (item.kind === 'thinking') {
                <details class="thinking" [attr.data-item]="item.key" [class.agent]="item.agent">
                  <summary><app-icon name="sparkle" [size]="14" /> Thinking <app-icon class="chev" name="chevron-right" [size]="12" [stroke]="2.2" /></summary>
                  <div class="think-text">{{ item.text }}</div>
                </details>
              } @else if (item.kind === 'tool') {
                @if (isShow(item.tool); as surface) {
                  <app-show-card [attr.data-item]="item.key" [item]="item" [surface]="surface" [projectId]="chat()?.projectId ?? ''" />
                } @else {
                  <app-tool [attr.data-item]="item.key" [item]="item" [root]="root()" />
                }
              } @else if (item.kind === 'ask') {
                <app-ask [item]="item" [root]="root()" [keys]="keysHere() && item.askId === openAsk()?.askId" [error]="answerError(item.askId)" (answer)="answer(item.askId, $event)" />
              } @else if (item.kind === 'question') {
                <app-question
                  [item]="item"
                  [keys]="keysHere() && item.askId !== null && item.askId === openAsk()?.askId"
                  [error]="answerError(item.askId)"
                  (answer)="item.askId !== null && answer(item.askId, $event)"
                  (openConsole)="showConsole()"
                />
              } @else if (item.kind === 'plan') {
                <app-plan-card
                  [item]="item"
                  [projectId]="chat()?.projectId ?? ''"
                  [keys]="keysHere() && item.askId !== null && item.askId === openAsk()?.askId"
                  [error]="answerError(item.askId)"
                  (answer)="item.askId !== null && answer(item.askId, $event)"
                />
              } @else if (item.kind === 'work') {
                <app-work-card
                  [item]="item"
                  [chatId]="chatId()"
                  [projectId]="chat()?.projectId ?? ''"
                  [keys]="keysHere() && item.workId === openAsk()?.askId"
                />
              } @else if (item.kind === 'end') {
                <div class="end" [class.stopped]="item.reason === 'aborted'" [attr.data-anchor]="item.key" [attr.data-item]="item.key">
                  <app-icon [name]="item.reason === 'aborted' ? 'stop' : 'check'" [size]="12" [stroke]="2.2" />
                  {{ endLabel(item) }}
                  @if (item.holds && main()) {
                    <button #turn type="button" class="turn-more" [class.on]="contextMenu.isFrom(turn)" (click)="openTurn(turn, item)" aria-label="Branch off here" title="Branch off here" aria-haspopup="menu" [attr.aria-expanded]="contextMenu.isFrom(turn)">
                      <app-icon name="branch" [size]="13" />
                    </button>
                  }
                </div>
                @for (mark of item.sides; track mark.id) {
                  @if (sideOf(mark.id); as side) {
                    <button type="button" class="mark" (click)="showSideChat(side.id)">
                      <app-icon name="branch" [size]="13" />
                      <span class="ellipsis">
                        @if (mark.how === 'moved') {
                          {{ mark.turns }} {{ mark.turns === 1 ? 'turn' : 'turns' }} moved to the side chat <b>{{ side.title }}</b>
                        } @else {
                          Side chat <b>{{ side.title }}</b>
                        }
                      </span>&ngsp;
                      <span class="mark-state" [class.waiting]="side.waiting">{{ sideState(side) }}</span>
                    </button>
                  }
                }
              } @else if (item.kind === 'cleared') {
                <div class="divider" role="separator"><span>{{ item.summary ? 'Summarized: Claude goes on from a summary of the above' : 'Context cleared' }}</span></div>
              } @else if (item.kind === 'notice') {
                <div class="notice" [class.warn]="item.level === 'warning' || item.level === 'error'">
                  <app-icon [name]="item.level === 'warning' || item.level === 'error' ? 'alert' : 'info'" [size]="13" />
                  {{ item.text }}
                </div>
              }
            } @empty {
              @if (loaded() && embedded()) {
                <div class="empty-state intro beside">
                  <span class="glyph"><app-icon [name]="intro()?.icon ?? 'chat'" [size]="20" /></span>
                  <h2>{{ intro()?.title ?? 'New workflow' }}</h2>
                  <p>{{ intro()?.text }}</p>
                  @if (intro()?.hint; as hint) {
                    <p class="hint">{{ hint }}</p>
                  }
                </div>
              } @else if (loaded()) {
                <div class="empty-state intro">
                  <span class="glyph"><app-icon name="chat" [size]="20" /></span>
                  <h2>New workflow in {{ projectName() }}</h2>
                  <p>Its own claude session, in <code>{{ root() }}</code>.</p>
                  <p class="hint">Your first message names the workflow. Its worktree, branch and app are its own. <code>/model</code> and <code>/effort</code> set its model and effort; <kbd>/</kbd> lists every command.</p>
                </div>
              } @else {
                <div class="skeleton" aria-hidden="true">
                  <span class="line r w40"></span>
                  <span class="line w90"></span>
                  <span class="line w75"></span>
                  <span class="line w60"></span>
                </div>
              }
            }
            @if (working()) {
              <div class="working" role="status"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> Working</div>
            }
          </div>
        </div>

        <div class="dock">
          @if (waiting(); as wait) {
            <app-terminal-wait class="wait" [chatId]="wait.id" [folder]="wait.folder" [hint]="wait.hint" (openConsole)="showConsole()" (failed)="error.set($event)" />
          }
          @if (banner(); as b) {
            <div class="banner" [class.warn]="b.warn" role="status">
              <app-icon [name]="b.warn ? 'alert' : 'info'" [size]="15" />
              <span class="grow">{{ b.text }}</span>
              @if (b.console) {
                <button class="btn small" (click)="showConsole()"><app-icon name="terminal" [size]="13" /> Open Console</button>
              }
              @if (b.start) {
                <button class="btn small" (click)="start()"><app-icon name="play" [size]="12" /> Start now</button>
              }
            </div>
          }
          @if (error()) {
            <div class="banner error-banner" role="alert">
              <app-icon name="x-circle" [size]="15" />
              <span class="grow">{{ error() }}</span>
              <button class="icon-btn small-x" (click)="error.set('')" aria-label="Dismiss"><app-icon name="x" [size]="14" /></button>
            </div>
          }
          @if (boxed()) {
            <app-composer
              [chatId]="chatId()"
              [focused]="focused()"
              [busy]="chat()?.status === 'busy'"
              [queue]="chat()?.queue ?? []"
              [placeholder]="chat()?.status === 'busy' ? 'Queue a message' : 'Message Claude'"
              (send)="send($event.text, false, $event.files)"
              (said)="send($event, true)"
              [voiceMode]="voiceOn()"
              (voiceOff)="voice.set(chatId(), false)"
              [mode]="chat()?.permissionMode ?? null"
              [engine]="engine()"
              [branch]="main() ? (chat()?.branch ?? null) : null"
              [base]="main() && chat()?.baseChosen ? (chat()?.base ?? null) : null"
              [projectId]="chat()?.projectId ?? null"
              (failed)="error.set($event)"
              (interrupt)="interrupt()"
              (unqueue)="unqueue($event)"
              (sendNow)="sendNow()"
              (cycleMode)="cycleMode()"
            />
          }
        </div>
      </section>

    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    :host(.embedded) { height: auto; flex: 1; min-height: 0; }
    .intro.beside { padding-top: 6vh; }
    .ctx { display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-sm); color: var(--muted); }
    .ctx .meter { width: 56px; height: 5px; }
    .ctx-label { color: var(--faint); }
    .ctx-pct { font-variant-numeric: tabular-nums; min-width: 28px; }
    .cost { font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; padding: 0 var(--s1); }
    .conversation { position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    /* Files dragged over the conversation: a quiet sheet over it says where they go. */
    .drop { position: absolute; inset: var(--s3); z-index: 6; display: flex; align-items: center; justify-content: center; gap: var(--s2); border: 1.5px dashed var(--border-strong); border-radius: var(--r-xl); background: color-mix(in srgb, var(--surface) 88%, transparent); color: var(--text-strong); font-size: var(--fs-ui); pointer-events: none; animation: rise var(--t) var(--ease-out); }
    .scroller { flex: 1; overflow-y: auto; overscroll-behavior: contain; scroll-padding-bottom: var(--s6); }
    .items { max-width: var(--measure); margin: 0 auto; padding: var(--s6) var(--s5) var(--s4); display: flex; flex-direction: column; gap: var(--s3); font-size: var(--fs-body); line-height: 1.65; }
    @media (max-width: 640px) { .items { padding: var(--s4) var(--s3) var(--s3); } }
    .earlier { align-self: center; margin-bottom: var(--s2); }
    .prompt { display: flex; flex-direction: column; align-items: flex-end; margin-top: var(--s4); }
    .prompt:first-child, .earlier + .prompt { margin-top: 0; }
    .bubble { max-width: min(85%, 620px); padding: 10px var(--s4); border-radius: var(--r-xl) var(--r-xl) var(--r-sm) var(--r-xl); background: var(--surface-2); border: 1px solid var(--border); color: var(--text-strong); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; animation: rise var(--t) var(--ease-out); }
    .prompt.command .bubble { display: inline-flex; align-items: center; gap: var(--s2); padding: 6px var(--s3); font-family: var(--mono); font-size: var(--fs-ui); color: var(--muted); background: transparent; border-style: dashed; border-radius: var(--r); }
    .origin { margin-top: var(--s1); font-size: var(--fs-xs); color: var(--faint); }
    .origin.spoken { display: inline-flex; align-items: center; gap: 4px; }
    .answer { color: var(--text); }
    .answer.agent, .thinking.agent { margin-left: var(--s5); padding-left: var(--s3); border-left: 2px solid var(--border-strong); font-size: var(--fs-md); }
    .answer.streaming ::ng-deep .md > :last-child::after { content: ''; display: inline-block; width: 7px; height: 1em; margin-left: 3px; border-radius: 1px; background: var(--accent); vertical-align: -0.15em; animation: pulse 1s infinite; }
    .thinking { color: var(--muted); font-size: var(--fs-ui); }
    .thinking summary { display: inline-flex; align-items: center; gap: 6px; padding: 2px var(--s2) 2px 6px; margin-left: -6px; border-radius: var(--r-sm); cursor: pointer; list-style: none; color: var(--muted); user-select: none; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
    .thinking summary::-webkit-details-marker { display: none; }
    .thinking summary:hover { background: var(--surface-2); color: var(--text); }
    .thinking .chev { color: var(--faint); transition: transform var(--t) var(--ease); }
    .thinking[open] .chev { transform: rotate(90deg); }
    .think-text { white-space: pre-wrap; margin: var(--s1) 0 0 7px; padding: var(--s1) 0 var(--s1) var(--s3); border-left: 2px solid var(--border); line-height: 1.6; font-style: italic; }
    .end { display: flex; align-items: center; gap: 6px; font-size: var(--fs-xs); color: var(--faint); font-variant-numeric: tabular-nums; margin-top: calc(var(--s1) * -1); }
    .end app-icon { color: var(--idle); }
    .end.stopped app-icon { color: var(--faint); }
    /* What branches off a turn's end: quiet until the pointer is there, and always there for a finger. */
    .turn-more { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 22px; margin: -4px 0; padding: 0; border: 0; border-radius: var(--r-sm); background: none; cursor: pointer; opacity: 0; transition: opacity var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
    .turn-more app-icon, .end.stopped .turn-more app-icon { color: var(--muted); }
    .end:hover .turn-more, .turn-more:focus-visible, .turn-more.on { opacity: 1; }
    .turn-more:hover, .turn-more.on { background: var(--surface-2); }
    @media (hover: none) { .turn-more { width: 36px; height: 32px; margin: -9px 0; opacity: 1; } }
    .mark { align-self: flex-start; display: flex; align-items: center; gap: var(--s2); max-width: 100%; margin-top: calc(var(--s1) * -1); padding: 5px 10px; border: 1px solid var(--border); border-radius: var(--r); background: var(--surface); color: var(--muted); font: inherit; font-size: var(--fs-sm); line-height: 1.5; text-align: left; cursor: pointer; transition: background-color var(--t-fast) var(--ease); }
    .mark:hover { background: var(--surface-2); }
    .mark:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .mark b { font-weight: 600; color: var(--text); }
    .mark-state { flex: none; color: var(--faint); }
    .mark-state.waiting { color: var(--waiting); }
    .divider { display: flex; align-items: center; gap: var(--s3); color: var(--faint); font-size: var(--fs-xs); font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; margin: var(--s3) 0; }
    .divider::before, .divider::after { content: ''; flex: 1; border-top: 1px dashed var(--border-strong); }
    /* What happened to the chat, said quietly between the turns; a warning gets a box of its own. */
    .notice { align-self: center; max-width: min(100%, 60ch); padding: 2px var(--s2); color: var(--muted); font-size: var(--fs-sm); line-height: 1.5; text-align: center; text-wrap: balance; }
    .notice app-icon { display: inline-flex; vertical-align: -2px; margin-right: 6px; }
    .notice.warn { padding: 6px var(--s3); border: 1px solid var(--waiting-line); border-radius: var(--r); background: var(--waiting-soft); color: var(--waiting); text-align: left; }
    .working { display: flex; align-items: center; gap: 10px; font-size: var(--fs-ui); color: var(--muted); }
    .dots { display: inline-flex; gap: 3px; }
    .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); animation: blink 1.2s infinite ease-in-out both; }
    .dots i:nth-child(2) { animation-delay: 0.15s; }
    .dots i:nth-child(3) { animation-delay: 0.3s; }
    @keyframes blink { 0%, 80%, 100% { opacity: 0.25; transform: scale(0.8); } 40% { opacity: 1; transform: scale(1); } }
    .intro { padding-top: 12vh; }
    .intro code { font-size: var(--fs-sm); }
    .intro .hint { margin-top: var(--s2); color: var(--faint); }
    .skeleton { display: flex; flex-direction: column; gap: var(--s3); padding-top: var(--s2); }
    .skeleton .line { height: 12px; border-radius: 6px; background: linear-gradient(90deg, var(--surface-2), var(--surface-3), var(--surface-2)); background-size: 200% 100%; animation: shimmer 1.4s linear infinite; }
    .skeleton .r { align-self: flex-end; height: 36px; border-radius: var(--r-xl); }
    .w40 { width: 40%; } .w60 { width: 60%; } .w75 { width: 75%; } .w90 { width: 90%; }
    @keyframes shimmer { to { background-position: -200% 0; } }
    .dock { flex: none; }
    /* As wide as the messages and the box under it: the measure less their padding. */
    .banner { display: flex; align-items: center; gap: 10px; max-width: calc(var(--measure) - 2 * var(--s5)); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); padding: 6px 6px 6px var(--s3); border-radius: var(--r-lg); background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); font-size: var(--fs-ui); animation: rise var(--t) var(--ease-out); }
    .banner app-icon { flex: none; }
    .banner.warn { background: var(--waiting-soft); border-color: var(--waiting-line); color: var(--waiting); }
    .error-banner { background: var(--danger-soft); border-color: color-mix(in srgb, var(--danger) 35%, transparent); color: var(--danger); }
    .small-x { width: 28px; height: 28px; color: inherit; }
    .wait { display: block; max-width: calc(var(--measure) - 2 * var(--s5)); width: calc(100% - 2 * var(--s5)); margin: 0 auto var(--s2); }
    @media (max-width: 640px) { .banner, .wait { width: calc(100% - 2 * var(--s3)); } }
    .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  `,
})
export class ChatPage implements OnDestroy {
  readonly chatId = input.required<string>();
  /** Beside the map, in its panel: no header or panel of its own, and Esc stops Claude only from within it. */
  readonly embedded = input(false);
  /** What the empty chat says when docked beside a surface. */
  readonly intro = input<DockIntro | null>(null);
  /** Whether it has its box: not while a side chat is being closed, whose conclusion is in its place. */
  readonly boxed = input(true);
  /** Whether its box takes the keyboard as it opens. */
  readonly focused = input(true);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly isShow = isShow;
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  protected readonly sides = inject(SideChats);
  private readonly actions = inject(ChatActions);
  protected readonly voice = inject(Voice);
  /** Voice mode, for this chat on this device. */
  protected readonly voiceOn = computed(() => this.voice.on(this.chatId()));
  protected readonly contextMenu = inject(ContextMenu);
  private readonly titleEdit = inject(TitleEdit);
  protected readonly layout = inject(Layout);
  private readonly bench = viewChild(Workbench);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly composer = viewChild(Composer);

  private model = new ChatModel();
  protected readonly items = signal<readonly Item[]>([]);
  private readonly fetched = signal<Chat | null>(null);
  protected readonly loaded = signal(false);
  protected readonly partial = signal(false);
  protected readonly error = signal('');
  /** The dock tab in sight: beside the chat, or on a phone in its place. */
  protected readonly side = computed(() => this.bench()?.shown() ?? null);
  /** The folded runs of steps unfolded here, by key. */
  protected readonly unfolded = signal<ReadonlySet<string>>(new Set());

  private stick = true;
  private sized: ResizeObserver | undefined;
  /** What was in sight when verbose mode was asked to change, to keep in sight once it has. */
  private anchor: { key: string; offset: number; verbose: boolean } | null = null;
  private pending: ChatEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Every event the stream brought since the chat opened, to apply again over a full reload. */
  private streamed: ChatEvent[] = [];
  private readonly listener = {
    onEvent: (event: ChatEvent) => this.onEvent(event),
    onDelta: (delta: Delta) => this.onDelta(delta),
  };

  protected readonly chat = computed(() => this.live.chats().get(this.chatId()) ?? this.fetched());
  /** Where its paths are read from: the chat's own worktree, or the project's folder. */
  protected readonly root = computed(() => this.chat()?.workdir ?? '');
  protected readonly projectName = computed(() => {
    const chat = this.chat();
    return chat === null ? '' : (this.workspace.project(chat.projectId)?.name ?? chat.projectPath.split('/').pop() ?? '');
  });
  protected readonly running = computed(() => (this.chat()?.status ?? 'stopped') !== 'stopped');
  /** The model and effort the chat runs on: as claude reports them, else as the chat sets them, else the defaults. */
  protected readonly engine = computed<Engine | null>(() => {
    const chat = this.chat();
    if (chat === null) return null;
    const model = chat.reported?.model ?? chat.model;
    const effort = chat.reported?.effort ?? chat.effort;
    const own = chat.model !== null || chat.effort !== null;
    return {
      model: model ? modelName(model) : 'Default model',
      effort,
      own,
      title: `${own ? 'Set for this chat' : 'Your defaults'}. /model and /effort change them for this chat alone.`,
    };
  });
  protected readonly changeCount = computed(() => fileChanges(this.items()).length);
  /** The dock beside the chat: what it did, its changes and its terminal. Its files are a view of their own. */
  protected readonly tabs = computed<DockTab[]>(() => [
    { id: 'side', label: 'Side chats', icon: 'branch', count: openSides(this.chat()).length },
    { id: 'changes', label: 'Changes', icon: 'diff', count: this.changeCount() },
    { id: 'console', label: 'Console', icon: 'terminal' },
  ]);
  /**
   * The newest request open in the chat, which the keys answer: a permission (Y, A, N, taken here), Claude's questions,
   * its plan or its work to accept (their cards take their own keys; a work's is its id).
   */
  protected readonly openAsk = computed<{ askId: string; kind: 'ask' | 'question' | 'plan' | 'work' } | null>(() => {
    for (const item of [...this.items()].reverse()) {
      if (item.kind === 'ask' && item.state === 'open') return { askId: item.askId, kind: 'ask' };
      if (item.kind === 'work' && item.state === 'open') return { askId: item.workId, kind: 'work' };
      if ((item.kind === 'question' || item.kind === 'plan') && item.ask === 'open' && item.askId !== null) return { askId: item.askId, kind: item.kind };
    }
    return null;
  });
  protected readonly sideState = sideState;
  /** A workflow's main chat, which side chats branch off; not a side chat itself. */
  protected readonly main = computed(() => (this.chat()?.parent ?? null) === null);
  /** The workflow this chat is of, whose views, files and app it shares. */
  private readonly workflow = computed(() => this.chat()?.parent ?? this.chatId());
  /** Whether the keys are for this chat: at a keyboard, and not for another chat in sight beside it. */
  protected readonly keysHere = computed(() => this.layout.desktop() && this.sides.holder() === this.chatId());
  /** Why an answer did not go through, by its request: said on the request's card. */
  private readonly answerErrors = signal<ReadonlyMap<string, string>>(new Map());

  protected readonly context = computed(() => {
    const context = this.chat()?.usage?.context;
    if (context?.percent === undefined) return null;
    const used = context.tokens === undefined ? '' : `${tokens(context.tokens)} of `;
    return { percent: Math.round(context.percent), title: `Context: ${used}${tokens(context.window)} tokens` };
  });
  protected readonly cost = computed(() => {
    const usd = this.chat()?.usage?.cost?.usd;
    if (usd === undefined || usd === 0) return null;
    return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
  });

  private readonly busy = computed(() => this.chat()?.status === 'busy');
  /** A setting of the chat (so the phone and the Mac agree): every step in sight, or only what Claude says. */
  protected readonly verbose = computed(() => this.chat()?.verbose === true);
  /** What the conversation shows: every item when verbose, otherwise each run of steps folded into one line. */
  protected readonly shown = computed<readonly Entry[]>(() =>
    this.verbose() ? this.items() : quiet(this.items(), this.unfolded(), this.busy()),
  );

  protected readonly working = computed(() => {
    if (!this.busy()) return false;
    const shown = this.shown();
    // A folded turn that is running says so on its own line.
    if (shown.some((entry) => entry.kind === 'steps' && entry.live)) return false;
    const last = shown.at(-1);
    return (
      !(last?.kind === 'text' && last.streaming) &&
      !(last?.kind === 'tool' && last.result === undefined) &&
      last?.kind !== 'ask' &&
      !(last?.kind === 'question' && !last.done) &&
      !(last?.kind === 'plan' && !last.done)
    );
  });

  /** A claude that waits in its terminal before connecting (the folder trust question, or it exited). */
  protected readonly waiting = computed(() => {
    const chat = this.chat();
    return chat?.status === 'starting' && chat.hint ? { id: chat.id, folder: chat.workdir, hint: chat.hint } : null;
  });

  protected readonly banner = computed<{ text: string; warn?: boolean; console?: boolean; start?: boolean } | null>(() => {
    const chat = this.chat();
    if (chat === null) return null;
    if (this.sides.moving() === chat.id) return { text: 'Moving what followed to a side chat…' };
    if (chat.status === 'stopped' && !this.main() && chat.archived) return { text: 'This side chat is closed. Your next message opens it again.' };
    if (chat.status === 'stopped') {
      return { text: `This chat is stopped. Your next message ${chat.launched ? 'resumes' : 'starts'} it.`, start: true };
    }
    // What the terminal shows while claude waits there is the job of the card above.
    if (chat.status === 'starting') return chat.hint ? null : { text: 'Claude is starting…' };
    if (chat.status === 'waiting' && chat.asks.length === 0) {
      return { text: `Claude is waiting in the terminal${chat.waitingFor ? `: ${chat.waitingFor}` : ''}.`, warn: true, console: true };
    }
    return null;
  });

  constructor() {
    // A file the chat names opens in the workflow's Files view, at its lines.
    inject(FileOpener).handle((path, line, end) => {
      const chat = this.chat();
      const relative = chat === null ? null : inProject(path, chat.workdir);
      if (chat === null || relative === null) return;
      void this.router.navigate(['/c', this.workflow(), 'files'], { queryParams: { path: relative, line, end } });
    });
    effect(() => {
      const id = this.chatId();
      untracked(() => {
        this.sides.mount(this, id);
        void this.open(id);
      });
    });
    // A side chat branched off, or opened from elsewhere (a notification): the dock comes with it.
    effect(() => {
      const wanted = this.sides.wanted();
      const bench = this.bench();
      if (wanted === null || bench === undefined || wanted !== this.chatId()) return;
      untracked(() => {
        this.sides.brought();
        bench.show('side', 'full');
      });
    });
    effect(() => {
      const title = this.chat()?.title;
      if (title && !this.embedded()) document.title = title;
    });
    // Stay at the bottom while the conversation grows, unless scrolled up to read. Read where verbose mode changed,
    // and what was in sight stays where it was.
    afterRenderEffect(() => {
      this.shown();
      this.side();
      const element = this.scroller()?.nativeElement;
      if (element === undefined) return;
      const anchor = this.anchor;
      if (anchor !== null && anchor.verbose === this.verbose()) {
        this.anchor = null;
        const target = element.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(anchor.key)}"]`);
        if (!this.stick && target !== null) {
          element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
          return;
        }
      }
      if (this.stick) element.scrollTop = element.scrollHeight;
    });
    // Less room for it (a side chat's conclusion opens under it, the window gets smaller): its end stays in sight.
    effect(() => {
      const element = this.scroller()?.nativeElement;
      this.sized?.disconnect();
      if (element === undefined || typeof ResizeObserver === 'undefined') return;
      this.sized = new ResizeObserver(() => {
        if (this.stick) element.scrollTop = element.scrollHeight;
      });
      this.sized.observe(element);
    });
  }

  ngOnDestroy(): void {
    this.sized?.disconnect();
    clearTimeout(this.flushTimer);
    this.live.leave(this.listener);
    this.sides.unmount(this);
    this.voice.stop();
  }

  private async open(id: string, all = false): Promise<void> {
    this.model = new ChatModel();
    this.items.set([]);
    this.pending = [];
    this.streamed = [];
    this.stick = true;
    this.anchor = null;
    this.loaded.set(false);
    this.error.set('');
    if (!all) {
      this.bench()?.showSurface();
      this.unfolded.set(new Set());
    }
    const known = this.workspace.chat(id);
    this.fetched.set(known ?? null);
    try {
      const [chat, events] = await Promise.all([this.api.chat(id), this.api.events(id, all ? {} : { last: FIRST_EVENTS })]);
      if (id !== this.chatId()) return;
      this.fetched.set(chat);
      this.live.remember(chat);
      this.items.set(this.model.apply(events));
      this.partial.set(!all && events.length >= FIRST_EVENTS);
      this.loaded.set(true);
      this.live.open(id, this.model.after, this.listener);
    } catch (error) {
      if (id === this.chatId()) this.error.set((error as Error).message);
    }
  }

  /** Reads the chat again in place: part of it was moved out to a side chat. */
  private async again(): Promise<void> {
    const id = this.chatId();
    // What the stream brings while they are read is told once more after them.
    this.streamed = [];
    try {
      const events = await this.api.events(id, this.partial() ? { last: FIRST_EVENTS } : {});
      if (id !== this.chatId()) return;
      this.model = new ChatModel();
      this.pending = [];
      this.model.apply(events);
      this.items.set(this.model.apply(this.streamed));
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }

  protected async loadAll(): Promise<void> {
    const streamed = this.streamed;
    await this.open(this.chatId(), true);
    this.items.set(this.model.apply(streamed));
  }

  private onEvent(event: ChatEvent): void {
    if (event.chatId !== this.chatId()) return;
    if (event.type === 'side' && event.data['how'] === 'moved') return void this.again();
    this.streamed.push(event);
    this.voiced(event);
    this.pending.push(event);
    // Events come in bursts (a catch-up, a turn's end): one update for a burst.
    if (this.flushTimer === undefined) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        const events = this.pending;
        this.pending = [];
        this.items.set(this.model.apply(events));
      }, 30);
    }
  }

  private onDelta(delta: Delta): void {
    if (delta.chatId === this.chatId()) this.items.set(this.model.stream(delta));
  }

  protected onScroll(): void {
    const element = this.scroller()?.nativeElement;
    if (element !== undefined) this.stick = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  }

  /** The person is in this chat: the keys are for it. A side chat within the page says so for itself. */
  protected touched(event: Event): void {
    const inside = (event.target as Element | null)?.closest?.('app-chat');
    if (inside === this.host.nativeElement) this.sides.touch(this.chatId());
  }

  protected onKey(event: KeyboardEvent): void {
    // ⌥B branches a side chat off the main chat from now, wherever the keys are. By the key, as Option types a sign.
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === 'KeyB' && this.main()) {
      event.preventDefault();
      if (!event.repeat) this.branchOff();
      return;
    }
    if (this.sides.holder() !== this.chatId() && !((isGoToFile(event) || isSearchFiles(event)) && !this.embedded())) return;
    // ⌘P goes to a file, ⇧⌘F searches the files: in the workflow's Files view, opened for it. They work while typing.
    // Docked beside another view, that view has the keys.
    if ((isGoToFile(event) || isSearchFiles(event)) && !this.embedded()) {
      event.preventDefault();
      void this.router.navigate(['/c', this.chatId(), 'files'], { state: { find: isGoToFile(event) ? 'file' : 'search' } });
      return;
    }
    // Ctrl+O, as in Claude Code's own terminal: every step, or only what Claude says. It works while typing too.
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      this.toggleVerbose();
      return;
    }
    // Ctrl+M dictates into the box: held to talk, or tapped to start and stop. It works while typing too.
    if (isDictateKey(event)) {
      this.composer()?.dictateKeyDown(event);
      return;
    }
    // Esc while dictating drops the recording, and while an answer is read it stops the reading: neither stops Claude.
    if (event.key === 'Escape' && this.composer()?.dictating()) {
      event.preventDefault();
      this.composer()?.cancelDictation();
      return;
    }
    if (event.key === 'Escape' && this.voice.speaking()) {
      event.preventDefault();
      this.voice.stop();
      return;
    }
    if (event.key === 'Escape') {
      // Beside the map, Esc there is the map's.
      if (this.embedded() && !this.host.nativeElement.contains(event.target as Node | null)) return;
      if (this.chat()?.status === 'busy' && !event.defaultPrevented) {
        event.preventDefault();
        this.interrupt();
      }
      return;
    }
    // y, a or n answer the newest open permission request, when nothing is being written (an empty composer is not).
    // Claude's questions take their own keys (digits and Enter, in the question card).
    const ask = this.openAsk();
    if (ask?.kind === 'ask' && !isWriting(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'y' || key === 'a' || key === 'n') {
        event.preventDefault();
        void this.answer(ask.askId, { allow: key !== 'n', always: key === 'a' });
      }
    }
  }

  /** A key let go: Ctrl or M ends a dictation held down with Ctrl+M. */
  protected onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Control' || event.key.toLowerCase() === 'm') this.composer()?.dictateKeyUp();
  }

  /**
   * Whether a key is this chat's to take while a request waits and no text field has the keys: y, a or n for a
   * permission, y or n for a plan, n for work to accept (never a key to accept it), a digit for Claude's questions.
   */
  wantsKey(event: KeyboardEvent): boolean {
    const ask = this.openAsk();
    if (ask === null || isWriting(event.target)) return false;
    const key = event.key.toLowerCase();
    if (ask.kind === 'work') return key === 'n';
    return ask.kind === 'ask' ? ['y', 'a', 'n'].includes(key) : ask.kind === 'plan' ? ['y', 'n'].includes(key) : /^[1-9]$/.test(key);
  }

  /** Adds `text` to what is in the chat's box, as "Ask about this" on the map does, with the caret at its end. */
  draft(text: string): void {
    addToDraft(this.chatId(), text);
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? text);
  }

  /** The ⋯ button: the chat's menu, the same as on its row in the sidebar. */
  protected openMore(button: HTMLElement): void {
    const chat = this.chat();
    if (chat === null) return;
    const items = this.actions.menu(chat, {
      page: true,
      act: (action) => void this.act(action),
      rename: () => this.titleEdit.start(chat.id),
      branchOff: () => this.branchOff(),
      verbose: () => this.toggleVerbose(),
    });
    this.contextMenu.toggle(items, button);
  }

  /** Shows the chat's draft as kept, after it was written elsewhere (a chat started with one). */
  reloadDraft(): void {
    this.composer()?.insert(localStorage.getItem(draftKey(this.chatId())) ?? '');
  }

  protected async send(text: string, spoken = false, files: readonly string[] = []): Promise<void> {
    this.stick = true;
    this.workspace.sending(this.chatId());
    await this.act(() => this.api.send(this.chatId(), text, spoken, files));
  }

  /** The side chat of the workflow with this id, while there is one. */
  protected sideOf(id: string): Side | null {
    const workflow = this.main() ? this.chat() : this.workspace.chat(this.workflow());
    return workflow?.sides?.find((side) => side.id === id) ?? null;
  }

  /** Brings a side chat into sight: beside the main chat, or in its place where that is docked beside a view. */
  protected showSideChat(id: string): void {
    if (this.embedded()) this.sides.dock(this.workflow(), id);
    else this.sides.show(this.workflow(), id);
  }

  /** Branches a side chat off at the end of a turn, or from now; docked beside a view it takes the main chat's place. */
  protected branchOff(turn?: number): void {
    void this.act(async () => this.showSideChat((await this.sides.branchOff(this.chatId(), turn)).id));
  }

  private moveOut(turn: number): void {
    void this.act(async () => this.showSideChat((await this.sides.moveOut(this.chatId(), turn)).id));
  }

  /**
   * What can be done where a turn ended: a side chat from there, or what followed moved to one. Said as it is for what
   * the menu opened on (`of`): the person's message after it, something of the turn, or its end itself.
   */
  private turnMenu(end: EndItem, of: 'before' | 'answer' | 'end' = 'end'): MenuEntry[] {
    const rest = this.items().slice(this.items().indexOf(end) + 1);
    const followed = rest.some((one) => one.kind === 'prompt');
    const last = !rest.some((one) => one.kind === 'end' || one.kind === 'prompt');
    return [
      {
        label: { before: 'Branch off before this message', answer: 'Branch off after this answer', end: 'Branch off here' }[of],
        icon: 'branch',
        ...(last ? { keys: '⌥B' } : {}),
        run: () => this.branchOff(end.seq),
      },
      {
        label: of === 'before' ? 'Move this and what follows to a side chat' : 'Move what follows to a side chat',
        icon: 'goto',
        disabled: !followed || this.chat()?.status === 'busy',
        run: () => this.moveOut(end.seq),
      },
    ];
  }

  /** How the button that opens a menu was pressed: with what, and whether text was selected there before it. */
  private press = { touch: false, selected: false };

  protected pressed(event: PointerEvent): void {
    const selection = getSelection();
    const selected = selection !== null && !selection.isCollapsed && event.target instanceof Node && selection.getRangeAt(0).intersectsNode(event.target);
    this.press = { touch: event.pointerType === 'touch', selected };
  }

  /**
   * A right-click on a message or an answer: where to branch off, there. The browser keeps its own menu for text that was
   * selected, a link, a picture or a control, with Shift, and for a finger held down (which selects text).
   */
  protected openAt(event: MouseEvent): void {
    const target = event.target;
    if (event.shiftKey || event.defaultPrevented || this.press.touch || this.press.selected || !this.main() || !(target instanceof Element)) return;
    if (target.closest('a, button, input, textarea, img, .mark') !== null) return;
    const key = target.closest('[data-item]')?.getAttribute('data-item');
    const found = key == null ? null : branchAt(this.items(), key);
    if (found === null) return;
    event.preventDefault();
    // A Mac's browser selects the word under a right-click, for the menu this one takes the place of.
    getSelection()?.removeAllRanges();
    const item = this.items().find((one) => one.key === key);
    const copied = item?.kind === 'prompt' || item?.kind === 'text' ? item.text : '';
    this.contextMenu.open(
      [
        ...this.turnMenu(found.end, item?.kind === 'end' ? 'end' : found.before ? 'before' : 'answer'),
        ...(copied === '' ? [] : ['separator' as const, { label: item?.kind === 'prompt' ? 'Copy message' : 'Copy answer', icon: 'copy' as const, run: () => void copyText(copied) }]),
      ],
      { x: event.clientX, y: event.clientY },
    );
  }

  protected openTurn(button: HTMLElement, item: EndItem): void {
    this.contextMenu.toggle(this.turnMenu(item), button);
  }

  /** Files dragged over the conversation: dropped anywhere on it, they are attached to the message in the box. */
  protected readonly dropping = signal(false);

  protected dragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    this.dropping.set(true);
  }

  protected dragLeave(event: DragEvent): void {
    const section = event.currentTarget as HTMLElement;
    if (!(event.relatedTarget instanceof Node && section.contains(event.relatedTarget))) this.dropping.set(false);
  }

  protected dropped(event: DragEvent): void {
    this.dropping.set(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    this.composer()?.attach(files);
  }

  /** In voice mode, reads aloud what the stream brings for the person to hear: an answer, or that Claude waits. */
  private voiced(event: ChatEvent): void {
    if (!this.voiceOn()) return;
    const pieces = readFor(event);
    if (pieces.length > 0) this.voice.say(pieces);
  }

  protected interrupt(): void {
    void this.act(() => this.api.interrupt(this.chatId()));
  }

  /** Shift+Tab in the terminal; the chat's mode changes once claude says where it landed. */
  protected cycleMode(): void {
    void this.act(() => this.api.cycleMode(this.chatId()));
  }

  protected unqueue(index: number): void {
    void this.act(() => this.api.unqueue(this.chatId(), index));
  }

  /** Claude stops, and the queued messages go to it now, together. */
  protected sendNow(): void {
    this.stick = true;
    void this.act(() => this.api.sendNow(this.chatId()));
  }

  protected start(): void {
    void this.act(() => this.api.start(this.chatId()));
  }

  /**
   * Answers a permission request, Claude's questions (`answers`, one per question; `allow: false` declines them), or its
   * plan (`allow: false` sends it back, with the person's `message`). What goes wrong is said on the request's card.
   */
  protected async answer(askId: string, answer: Answer): Promise<void> {
    let failed = '';
    try {
      await this.api.answer(this.chatId(), askId, answer);
    } catch (error) {
      failed = (error as Error).message || 'the hub did not take the answer';
    }
    this.answerErrors.update((errors) => {
      const next = new Map(errors);
      if (failed) next.set(askId, failed);
      else next.delete(askId);
      return next;
    });
    this.composer()?.focus();
  }

  protected answerError(askId: string | null): string {
    return askId === null ? '' : (this.answerErrors().get(askId) ?? '');
  }

  /** Shows or folds away every step in this chat, on each device it is open on. What is in sight stays in sight. */
  protected toggleVerbose(): void {
    const chat = this.chat();
    if (chat === null) return;
    this.anchor = this.inSight(!chat.verbose);
    void this.act(() => this.api.setVerbose(chat.id, !chat.verbose));
  }

  /** The first prompt or turn end in sight, and how far down: both show in either mode, so the view can keep to it. */
  private inSight(verbose: boolean): { key: string; offset: number; verbose: boolean } | null {
    const element = this.scroller()?.nativeElement;
    if (element === undefined) return null;
    const top = element.getBoundingClientRect().top;
    for (const found of Array.from(element.querySelectorAll<HTMLElement>('[data-anchor]'))) {
      const box = found.getBoundingClientRect();
      if (box.bottom > top) return { key: found.dataset['anchor'] ?? '', offset: box.top - top, verbose };
    }
    return null;
  }

  /** Unfolds a run of steps in place, or folds it again. The view stays put: the steps open below their line. */
  protected toggleSteps(key: string): void {
    const unfolded = new Set(this.unfolded());
    if (unfolded.delete(key)) {
      this.unfolded.set(unfolded);
      return;
    }
    unfolded.add(key);
    this.stick = false;
    this.unfolded.set(unfolded);
  }

  protected showConsole(): void {
    this.showSide('console');
  }

  private showSide(panel: Panel): void {
    this.bench()?.show(panel);
  }

  protected endLabel(item: EndItem): string {
    const parts = [item.reason === 'aborted' ? 'Stopped' : item.reason === 'answer' ? 'Done' : item.reason];
    if (item.durationMs) parts.push(seconds(item.durationMs));
    if (item.outputTokens) parts.push(`${tokens(item.outputTokens)} tokens out`);
    return parts.join(' · ');
  }

  private async act<T>(action: () => Promise<T>): Promise<void> {
    try {
      const result = await action();
      if (result !== null && typeof result === 'object' && 'status' in result) this.live.remember(result as unknown as Chat);
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }
}
